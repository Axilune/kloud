/** Executed only by the disposable build-helper image, never by the connector. */
import { secretOutput } from './secret-output.js'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { buildInputsSchema } from '@kloud/protocol/platform'
import {
  deploymentJobSchema,
  type DeploymentJob,
  type SourceAuth,
} from '@kloud/protocol'
import { dockerfileArguments } from '@kloud/protocol/dockerfiles'
import {
  composeArguments,
  composeAsks,
  composeVariables,
  ignoredMessage,
  ignoredVariables,
} from './build-variables.js'
import {
  repositoryFile,
  repositoryPath,
  runCommand,
} from './deployment-process.js'
import { staticDockerfile, staticIgnore } from './static-site.js'

export function imageTag(job: DeploymentJob, index?: number) {
  return `kloud/${job.deployment_id}:${job.commit}${index === undefined ? '' : `-${index}`}`
}

export function runtimeCompose(
  model: any,
  job: DeploymentJob,
  tags: Record<string, string>,
) {
  const result = structuredClone(model)
  for (const [name, service] of Object.entries(result.services ?? {}) as [
    string,
    any,
  ][]) {
    // All host-side operations consume an image-only runtime manifest.
    delete service.build
    delete service.develop
    if (tags[name]) {
      service.image = tags[name]
      service.pull_policy = 'never'
    }
    service.labels = {
      ...service.labels,
      'kloud.project': job.project,
      'kloud.application': job.application,
    }
  }
  return result
}

export function changedPaths(diff: string): string[] | null {
  // runCommand returns a bounded suffix. A potentially truncated diff cannot exclude work.
  if (Buffer.byteLength(diff) >= 2 * 1024 * 1024 - 4 || diff.includes('\uFFFD'))
    return null
  const tokens = diff.split('\0')
  if (tokens.pop() !== '') return null
  const paths = new Set<string>()
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++]!
    if (!/^[ACDMRTUXB][0-9]*$/.test(status)) return null
    const path = tokens[i++]
    if (!path) return null
    paths.add(path)
    if (/^[RC]/.test(status)) {
      const renamed = tokens[i++]
      if (!renamed) return null
      paths.add(renamed)
    }
  }
  return [...paths]
}

/** What a deployment wants to know about this commit before it is built. */
async function inspect(
  job: DeploymentJob,
  root: string,
  project: string,
  run: (args: string[], cwd?: string, quiet?: boolean) => Promise<string>,
) {
  const { config } = job
  const read = async (path: string) =>
    readFile(await repositoryPath(root, path), 'utf8')
  const names: string[] = []
  let compose: any
  const files: Record<string, boolean> = {}
  if (config.kind === 'dockerfile')
    names.push(
      ...dockerfileArguments(
        config.dockerfile ?? (await read(config.build_file)),
      ),
    )
  else if (config.kind === 'compose') {
    const context = await repositoryPath(root, config.context)
    const model = JSON.parse(
      await run(
        [
          'compose',
          '--project-name',
          project,
          '--project-directory',
          context,
          '--file',
          await repositoryPath(root, config.build_file),
          'config',
          '--no-interpolate',
          '--no-env-resolution',
          '--format',
          'json',
        ],
        root,
        true,
      ),
    )
    compose = runtimeCompose(model, job, {})
    for (const [name, service] of Object.entries(model.services ?? {}) as [
      string,
      any,
    ][]) {
      if (service.build) compose.services[name].image ??= 'built'
      for (const item of [service.env_file ?? []].flat()) {
        const path = relative(root, resolve(root, item.path ?? item))
        files[path] = await repositoryFile(root, path).then(
          (file) => !!file,
          () => false,
        )
      }
      const build = service.build
      if (!build || (!config.managed && name !== config.service)) continue
      // One from elsewhere cannot be read here. The others still count.
      const text: string =
        build.dockerfile_inline ??
        (await read(
          resolve(
            context,
            build.context ?? '.',
            build.dockerfile ?? 'Dockerfile',
          ),
        ).catch(() => ''))
      names.push(...composeAsks(build.args, text))
    }
  }
  return {
    names: [...new Set(names)]
      .filter((name) => name.length <= 200)
      .slice(0, 200),
    compose,
    files,
  }
}

export async function buildHelper() {
  const job = deploymentJobSchema.parse(
    JSON.parse(process.env.DEPLOYMENT_JOB ?? ''),
  )
  const sourceAuth = process.env.DEPLOYMENT_SOURCE_AUTH
    ? (JSON.parse(process.env.DEPLOYMENT_SOURCE_AUTH) as SourceAuth)
    : undefined
  const token = sourceAuth?.token ?? process.env.DEPLOYMENT_GITHUB_TOKEN
  const buildInputs = process.env.DEPLOYMENT_BUILD_INPUTS
    ? buildInputsSchema.parse(JSON.parse(process.env.DEPLOYMENT_BUILD_INPUTS))
    : undefined
  const phase = process.env.DEPLOYMENT_PHASE ?? 'build'
  if (phase === 'checkout' && buildInputs)
    throw new Error('Build credentials must not be supplied to source checkout')
  if (phase !== 'checkout' && token)
    throw new Error(
      'Source credentials must not be supplied to the build phase',
    )
  const project = process.env.COMPOSE_PROJECT_NAME!
  // Child processes receive only the helper's tools and per-build settings.
  // In particular: no connector API token, host Docker configuration or Git token.
  const path = process.env.PATH
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, {
    PATH: path,
    HOME: '/tmp',
    DOCKER_CONFIG: '/tmp/docker',
    GIT_TERMINAL_PROMPT: '0',
    COMPOSE_PROJECT_NAME: project,
  })
  const signal = AbortSignal.timeout(29 * 60 * 1000)
  const root = '/workspace/repository',
    output = '/workspace/output'
  await mkdir(root, { recursive: true })
  await mkdir(output, { recursive: true })
  const username = sourceAuth?.username ?? 'x-access-token'
  const sensitive = [
    ...(token
      ? [token, Buffer.from(`${username}:${token}`).toString('base64')]
      : []),
    ...Object.values(buildInputs?.secrets ?? {}),
    ...(buildInputs?.registries ?? []).flatMap((registry) => [
      registry.password,
      Buffer.from(`${registry.username}:${registry.password}`).toString(
        'base64',
      ),
    ]),
  ]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  const outputLog = secretOutput(sensitive, (text) =>
    process.stdout.write(text),
  )
  const log = (text: string) => outputLog.write(text)
  const run = (
    args: string[],
    cwd = root,
    quiet = false,
    variables?: Record<string, string>,
  ) =>
    runCommand(
      'docker',
      args,
      cwd,
      signal,
      quiet ? () => {} : log,
      variables && { environment: { ...variables, ...process.env } },
    )
  if (phase === 'checkout') {
    console.log(`Checking out ${job.config.repository} at ${job.commit}.`)
    const sourceUrl =
      sourceAuth?.url ?? `https://github.com/${job.config.repository}.git`
    const parsedUrl = new URL(sourceUrl)
    const ssh = parsedUrl.protocol === 'ssh:'
    if (
      (ssh
        ? !token || !sourceAuth?.known_hosts
        : parsedUrl.protocol !== 'https:' || parsedUrl.username) ||
      parsedUrl.password ||
      parsedUrl.search ||
      parsedUrl.hash ||
      parsedUrl.pathname !== `/${job.config.repository}.git`
    )
      throw new Error('Invalid canonical source URL')
    // Environment-only Git settings never persist the credential in a checkout.
    process.env.GIT_CONFIG_COUNT = token ? '3' : '2'
    process.env.GIT_CONFIG_KEY_0 = 'core.hooksPath'
    process.env.GIT_CONFIG_VALUE_0 = '/dev/null'
    process.env.GIT_CONFIG_KEY_1 = 'http.followRedirects'
    process.env.GIT_CONFIG_VALUE_1 = 'false'
    if (ssh) {
      // /tmp is in memory and disappears with this container.
      await writeFile('/tmp/source-key', token!, { mode: 0o600 })
      await writeFile('/tmp/source-hosts', sourceAuth!.known_hosts!)
      process.env.GIT_CONFIG_KEY_2 = 'core.sshCommand'
      process.env.GIT_CONFIG_VALUE_2 =
        'ssh -F /dev/null -i /tmp/source-key -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/tmp/source-hosts -o HostKeyAlias=kloud'
    } else if (token) {
      process.env.GIT_CONFIG_KEY_0 = 'core.hooksPath'
      process.env.GIT_CONFIG_VALUE_0 = '/dev/null'
      process.env.GIT_CONFIG_KEY_2 = `http.${sourceUrl}.extraheader`
      process.env.GIT_CONFIG_VALUE_2 = `AUTHORIZATION: basic ${Buffer.from(`${username}:${token}`).toString('base64')}`
    }
    await runCommand('git', ['init', '--quiet'], root, signal, log)
    await runCommand(
      'git',
      [
        'fetch',
        job.watch_baselines ? '--depth=1000' : '--depth=1',
        '--no-tags',
        sourceUrl,
        job.commit,
      ],
      root,
      signal,
      log,
    )
    await runCommand(
      'git',
      ['-c', 'advice.detachedHead=false', 'checkout', '--detach', 'FETCH_HEAD'],
      root,
      signal,
      log,
    )
    const changes: Record<string, string[] | null> = {}
    for (const [service, baseline] of Object.entries(
      job.watch_baselines ?? {},
    )) {
      changes[service] = null
      try {
        await runCommand(
          'git',
          ['fetch', '--depth=1000', '--no-tags', sourceUrl, baseline],
          root,
          signal,
          () => {},
        )
        await runCommand(
          'git',
          ['merge-base', '--is-ancestor', baseline, job.commit],
          root,
          signal,
          () => {},
        )
        const diff = await runCommand(
          'git',
          [
            'diff',
            '--name-status',
            '-z',
            '-M',
            '--no-ext-diff',
            '--no-textconv',
            baseline,
            job.commit,
            '--',
          ],
          root,
          signal,
          () => {},
        )
        changes[service] = changedPaths(diff)
      } catch {
        signal.throwIfAborted()
        // Missing/rewritten history is conservatively treated as all paths changed.
      }
    }
    await writeFile(join(output, 'changes.json'), JSON.stringify(changes))
    outputLog.flush()
    console.log('Source checkout completed.')
    return
  }
  if (phase === 'inspect') {
    // No value is here yet. Those wait until a Dockerfile asks for one.
    await writeFile(
      join(output, 'inspected.json'),
      JSON.stringify(await inspect(job, root, project, run)),
    )
    return
  }
  const appRoot = await repositoryPath(root, job.config.app_root ?? '.')
  if (!(await stat(appRoot)).isDirectory())
    throw new Error(
      'Application root must be a directory inside the repository',
    )
  const isStatic = job.config.kind === 'static'
  const buildsSite = isStatic && !!job.config.static?.build_command
  let file: string
  if (isStatic) {
    // Kloud supplies this definition, so the repository needs only its files.
    file = '/workspace/static/Dockerfile'
    await mkdir('/workspace/static', { recursive: true })
    await writeFile(file, staticDockerfile(job.config))
    await writeFile(`${file}.dockerignore`, staticIgnore(job.config))
  } else if (job.config.kind === 'dockerfile' && job.config.dockerfile) {
    // Written in the dashboard for a repository that has no Dockerfile.
    file = '/workspace/provided/Dockerfile'
    await mkdir('/workspace/provided', { recursive: true })
    await writeFile(file, job.config.dockerfile)
    const ignored = await repositoryPath(
      root,
      `${job.config.context}/.dockerignore`,
    ).catch(() => null)
    if (!ignored)
      await writeFile(`${file}.dockerignore`, '**/.git\n**/node_modules\n')
  } else
    try {
      file = await repositoryPath(root, job.config.build_file)
    } catch {
      throw new Error(
        `Commit ${job.commit} is missing the configured build file ${job.config.build_file}, or it escapes the repository. Commit the Dockerfile/Compose definition before deploying.`,
      )
    }
  // A build command creates the published folder later, inside the builder.
  const context = await repositoryPath(
    root,
    buildsSite ? '.' : job.config.context,
  ).catch(() => {
    throw new Error(
      `The folder ${job.config.context} is missing at commit ${job.commit}, or it escapes the repository.`,
    )
  })
  if (isStatic && !buildsSite) {
    const index = await repositoryPath(context, 'index.html').catch(() => null)
    if (!index || !(await stat(index)).isFile())
      throw new Error(
        `${job.config.context === '.' ? 'The site' : `The folder ${job.config.context}`} has no index.html. Choose the folder to publish, or set a build command that creates it.`,
      )
  }
  if (!(await stat(file)).isFile() || !(await stat(context)).isDirectory())
    throw new Error('Invalid build file or context')
  await run(
    [
      'buildx',
      'create',
      '--name',
      'isolated',
      '--driver',
      'remote',
      'tcp://buildkit:1234',
    ],
    root,
    true,
  )
  let ready = false
  for (let i = 0; i < 30; i++) {
    try {
      await run(['buildx', 'inspect', 'isolated', '--bootstrap'], root, true)
      ready = true
      break
    } catch {
      await delay(1000, undefined, { signal })
    }
  }
  if (!ready)
    throw new Error(
      'Rootless BuildKit could not start; this host must support unprivileged user namespaces',
    )
  if (buildInputs?.registries.length) {
    await mkdir('/tmp/docker', { mode: 0o700, recursive: true })
    await writeFile(
      '/tmp/docker/config.json',
      JSON.stringify({
        auths: Object.fromEntries(
          buildInputs.registries.map((registry) => [
            registry.server,
            {
              auth: Buffer.from(
                `${registry.username}:${registry.password}`,
              ).toString('base64'),
            },
          ]),
        ),
      }),
      { mode: 0o600 },
    )
  }
  const secretFlags: string[] = []
  await mkdir('/tmp/build-secrets', { mode: 0o700, recursive: true })
  for (const [key, value] of Object.entries(buildInputs?.secrets ?? {})) {
    const path = `/tmp/build-secrets/${key}`
    await writeFile(path, value, { mode: 0o600 })
    secretFlags.push('--secret', `id=${key},src=${path}`)
  }
  const buildValues = job.config.build_arguments ?? {}
  // Said after the build, where people look first, also when it failed.
  const tellIgnored = (dockerfiles: string[]) => {
    for (const line of ignoredMessage(
      ignoredVariables(
        dockerfiles,
        Object.keys(buildValues),
        Object.keys(buildInputs?.secrets ?? {}),
      ),
      isStatic,
    ))
      console.log(line)
  }
  const images: { tag: string; file: string }[] = []
  if (job.config.kind !== 'compose') {
    const tag = imageTag(job),
      artifact = 'image-0.tar'
    console.log(
      isStatic
        ? 'Building static site inside rootless BuildKit.'
        : 'Building Dockerfile inside rootless BuildKit.',
    )
    const dockerfile = await readFile(file, 'utf8')
    await run([
      'buildx',
      'build',
      '--builder',
      'isolated',
      '--progress',
      'plain',
      '--file',
      file,
      ...Object.entries(buildValues).flatMap(([key, value]) => [
        '--build-arg',
        `${key}=${value}`,
      ]),
      ...secretFlags,
      '--tag',
      tag,
      '--output',
      `type=docker,dest=${join(output, artifact)}`,
      context,
    ]).finally(() => {
      outputLog.flush()
      tellIgnored([dockerfile])
    })
    images.push({ tag, file: artifact })
  } else {
    const args = [
      'compose',
      '--project-name',
      project,
      '--project-directory',
      context,
      '--file',
      file,
    ]
    const model = JSON.parse(
      await run(
        [
          ...args,
          'config',
          '--no-interpolate',
          '--no-env-resolution',
          '--format',
          'json',
        ],
        root,
        true,
      ),
    )
    const services = Object.entries(model.services ?? {}) as [string, any][]
    if (!services.length) throw new Error('Compose file must define services')
    if (!job.config.managed && !model.services[job.config.service]?.build)
      throw new Error('The configured Compose service must declare a build')
    const tags: Record<string, string> = {}
    const buildModel = {
      secrets: {
        ...(model.secrets ?? {}),
        ...Object.fromEntries(
          Object.keys(buildInputs?.secrets ?? {}).map((key) => [
            key,
            { file: `/tmp/build-secrets/${key}` },
          ]),
        ),
      },
      services: Object.fromEntries(
        services
          .filter(([, s]) => s.build)
          .map(([name, s], i) => {
            tags[name] = imageTag(job, i)
            const build = { ...s.build }
            if (Object.keys(buildValues).length)
              build.args = composeArguments(build.args, buildValues)
            const existingSecrets = build.secrets ?? []
            build.secrets = [
              ...existingSecrets,
              ...Object.keys(buildInputs?.secrets ?? {})
                .filter(
                  (key) =>
                    !existingSecrets.some(
                      (secret: any) =>
                        (typeof secret === 'string'
                          ? secret
                          : secret.source) === key,
                    ),
                )
                .map((key) => ({ source: key, target: key })),
            ]
            // Export and cache policy belong to the worker, not a repository extension.
            delete build['x-bake']
            delete build.cache_to
            delete build.tags
            return [
              name,
              { build, ...(s.platform ? { platform: s.platform } : {}) },
            ]
          }),
      ),
    }
    // Bake recognizes YAML as Compose; .json would be parsed as Bake's own JSON format.
    const buildFile = '/workspace/compose.yaml'
    await writeFile(buildFile, JSON.stringify(buildModel))
    // A Dockerfile from elsewhere cannot be read here, so nothing is said then.
    const dockerfiles = await Promise.all(
      services
        .filter(([, s]) => s.build)
        .map(async ([, s]) => {
          const args = JSON.stringify(s.build.args ?? {})
          const text =
            s.build.dockerfile_inline ??
            (await readFile(
              resolve(
                context,
                s.build.context ?? '.',
                s.build.dockerfile ?? 'Dockerfile',
              ),
              'utf8',
            ))
          // Used as ${NAME} for an argument with another name.
          return [
            text,
            ...Object.keys(buildValues)
              .filter((name) => new RegExp(`\\$\\{?${name}\\b`).test(args))
              .map((name) => `ARG ${name}`),
          ].join('\n')
        }),
    ).catch(() => null)
    for (const [name, tag] of Object.entries(tags)) {
      if (!job.config.managed && name !== job.config.service) continue
      const artifact = `image-${images.length}.tar`
      console.log(`Building Compose service ${name} inside rootless BuildKit.`)
      await run(
        [
          'buildx',
          'bake',
          '--allow',
          'fs.read=/workspace/repository',
          ...(secretFlags.length
            ? ['--allow', 'fs.read=/tmp/build-secrets']
            : []),
          '--allow',
          `fs.write=${output}`,
          '--builder',
          'isolated',
          '--progress',
          'plain',
          '--file',
          buildFile,
          '--set',
          `${name}.tags=${tag}`,
          '--set',
          `${name}.output=type=docker,dest=${join(output, artifact)}`,
          name,
        ],
        context,
        false,
        composeVariables(buildValues),
      ).catch((error) => {
        outputLog.flush()
        if (dockerfiles) tellIgnored(dockerfiles)
        throw error
      })
      images.push({ tag, file: artifact })
    }
    outputLog.flush()
    if (dockerfiles) tellIgnored(dockerfiles)
    // Resolve build inputs above without runtime credentials. Preserve runtime
    // interpolation for the host's isolated .env evaluation after artifacts exist.
    const runtimeModel = JSON.parse(
      await run(
        [
          ...args,
          'config',
          '--no-interpolate',
          '--no-env-resolution',
          '--format',
          'json',
        ],
        root,
        true,
      ),
    )
    await writeFile(
      join(output, 'compose.json'),
      JSON.stringify(runtimeCompose(runtimeModel, job, tags)),
    )
  }
  await writeFile(join(output, 'manifest.json'), JSON.stringify({ images }))
  outputLog.flush()
  console.log('Build finished; artifacts are ready for deployment.')
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  buildHelper().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Build failed')
    process.exitCode = 1
  })
}
