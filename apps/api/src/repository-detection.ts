import type { DeploymentConfig } from '@kloud/protocol'
import { dockerfileArguments } from '@kloud/protocol/dockerfiles'

export interface DeploymentOption {
  kind: DeploymentConfig['kind']
  build_file: string
  context: string
  app_root: string
  static?: { spa: boolean; build_command?: string }
  reason: string
  /** Where the app listens, when its Dockerfile says so. */
  port?: number
  /** What its Dockerfile asks for with ARG, if that was read. */
  arguments?: string[]
}
const usable = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/
const skipped =
  /(?:^|\/)(?:node_modules|vendor|\.git|\.github|test|tests|fixtures|examples?)(?:\/|$)/
const publishFolders = ['.', 'public', 'site', 'www', 'docs', 'dist', 'build']
// Frameworks that need a running server unless the project is set up otherwise.
const serverFrameworks = [
  'next',
  'nuxt',
  '@sveltejs/kit',
  '@remix-run/node',
  '@react-router/node',
  '@tanstack/react-start',
]
const generators: [string, string, boolean][] = [
  ['astro', 'dist', false],
  ['@docusaurus/core', 'build', false],
  ['@11ty/eleventy', '_site', false],
  ['gatsby', 'public', false],
  ['react-scripts', 'build', true],
  ['vite', 'dist', true],
]
const folder = (path: string) =>
  path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
/** The last stage is the one that runs. */
function exposedPort(dockerfile: string | null | undefined) {
  const last = [...(dockerfile ?? '').matchAll(/^\s*EXPOSE\s+(\d+)/gim)].at(-1)
  const port = Number(last?.[1])
  return port > 0 && port < 65536 ? { port } : {}
}
const depth = (path: string) => path.split('/').length

/** Lists what a repository can deploy as, most complete definition first. */
export function detectDeployments(
  paths: string[],
  files: Record<string, string | null>,
  appRoot = '.',
): DeploymentOption[] {
  const known = paths
    .filter((path) => usable.test(path) && !skipped.test(path))
    .filter((path) => depth(path) <= 4)
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))
  const name = (path: string) => path.slice(path.lastIndexOf('/') + 1)
  const options: DeploymentOption[] = []
  for (const path of known.filter((path) =>
    /^(?:docker-)?compose\.ya?ml$/.test(name(path)),
  ))
    options.push({
      kind: 'compose',
      build_file: path,
      context: folder(path),
      app_root: folder(path),
      reason: `${path} defines a Compose stack.`,
    })
  for (const path of known.filter((path) =>
    /^(?:Dockerfile(?:\.[A-Za-z0-9_-]+)?|[A-Za-z0-9_-]+\.Dockerfile)$/.test(
      name(path),
    ),
  ))
    options.push({
      kind: 'dockerfile',
      build_file: path,
      context: folder(path),
      app_root: folder(path),
      reason: `${path} builds a container.`,
      ...exposedPort(files[path]),
      ...(files[path] ? { arguments: dockerfileArguments(files[path]) } : {}),
    })

  const prefix = appRoot === '.' ? '' : `${appRoot}/`
  let pkg: {
    packageManager?: string
    scripts?: Record<string, string>
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  } = {}
  try {
    pkg = JSON.parse(files[`${prefix}package.json`] ?? '{}') ?? {}
  } catch {
    /* An unreadable package.json only rules out a suggested build. */
  }
  const dependencies = { ...pkg.dependencies, ...pkg.devDependencies }
  const generator = generators.find(([key]) => dependencies[key])
  const builds =
    !!pkg.scripts?.build &&
    !!generator &&
    !serverFrameworks.some((key) => dependencies[key])
  if (builds) {
    const has = (file: string) =>
      files[file] != null ||
      paths.includes(file) ||
      paths.includes(prefix + file)
    const install =
      pkg.packageManager?.startsWith('pnpm@') || has('pnpm-lock.yaml')
        ? ['pnpm install --frozen-lockfile', 'pnpm run build']
        : pkg.packageManager?.startsWith('yarn@') || has('yarn.lock')
          ? [
              'yarn install --immutable || yarn install --frozen-lockfile',
              'yarn build',
            ]
          : [
              has('package-lock.json') ? 'npm ci' : 'npm install',
              'npm run build',
            ]
    options.push({
      kind: 'static',
      build_file: 'Dockerfile',
      context: prefix + generator[1],
      app_root: appRoot,
      static: {
        spa: generator[2],
        build_command: `(${install[0]}) && ${install[1]}`,
      },
      reason: `${generator[0]} builds a static site into ${prefix}${generator[1]}.`,
    })
  }
  for (const base of publishFolders) {
    const context =
      base === '.' ? appRoot : appRoot === '.' ? base : `${appRoot}/${base}`
    const index = context === '.' ? 'index.html' : `${context}/index.html`
    // With a build tool, index.html is usually its input, not the site itself.
    if (generator && base !== 'dist' && base !== 'build') continue
    if (paths.includes(index))
      options.push({
        kind: 'static',
        build_file: 'Dockerfile',
        context,
        app_root: appRoot,
        static: { spa: false },
        reason: `${index} can be served as it is.`,
      })
  }
  return options.slice(0, 20)
}
