/** A short list of Dockerfiles to start from. Each one is plain and editable. */
export const dockerfileFrameworks = {
  next: { label: 'Next.js', port: 3000 },
  svelte: { label: 'SvelteKit', port: 3000 },
  vite: { label: 'Vite', port: 80 },
  node: { label: 'Node.js app or Discord bot', port: null },
}
export const packageManagers = ['pnpm', 'npm']

/** The names a Dockerfile asks for with ARG. */
export function dockerfileArguments(text) {
  const names = new Set()
  const joined = text
    .replace(/^[ \t]*#.*$/gm, '')
    .replace(/\\[ \t]*\r?\n(?:[ \t]*\r?\n)*/g, ' ')
  for (const [, list] of joined.matchAll(/^[ \t]*ARG[ \t]+(.+)$/gim))
    for (const entry of list
      .replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '')
      .trim()
      .split(/\s+/)) {
      const name = entry.split('=')[0]
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) names.add(name)
    }
  return [...names]
}

export function dockerfileTemplate({ framework, manager, app = '.' }) {
  const pnpm = manager === 'pnpm'
  const folder = app === '.' ? '/app' : `/app/${app}`
  const script = pnpm
    ? `pnpm${app === '.' ? '' : ` --filter ./${app}`} run${framework === 'node' ? ' --if-present' : ''} build`
    : `npm run build${framework === 'node' ? ' --if-present' : ''}${app === '.' ? '' : ` --workspace=${app}`}`
  const build = [
    'FROM node:24-alpine AS build',
    'WORKDIR /app',
    ...(pnpm ? ['RUN corepack enable'] : []),
    'COPY . .',
    '# Private packages: add a build secret named npmrc in the dashboard.',
    `RUN --mount=type=secret,id=npmrc,target=/root/.npmrc ${pnpm ? 'pnpm install --frozen-lockfile' : 'npm ci'}`,
    '# Values needed while building, such as NEXT_PUBLIC_ or VITE_, need an ARG here.',
    `RUN ${script}`,
    '',
  ]
  if (framework === 'vite')
    return [
      ...build,
      'FROM nginx:stable-alpine',
      "COPY <<'CONF' /etc/nginx/conf.d/default.conf",
      'server {',
      '  listen 80;',
      '  root /usr/share/nginx/html;',
      '  location / { try_files $uri $uri/ /index.html; }',
      '}',
      'CONF',
      `COPY --from=build ${folder}/dist /usr/share/nginx/html`,
      'EXPOSE 80',
      '',
    ].join('\n')
  const command = {
    next: ['next', 'start'],
    svelte: ['node', 'build'],
    node: ['npm', 'start'],
  }[framework]
  return [
    ...build,
    'FROM node:24-alpine',
    `WORKDIR ${folder}`,
    'ENV NODE_ENV=production',
    ...(framework === 'next'
      ? [
          `ENV PATH=${[...new Set([folder, '/app'])].map((path) => `${path}/node_modules/.bin`).join(':')}:$PATH`,
        ]
      : []),
    'COPY --from=build --chown=node:node /app /app',
    'USER node',
    ...(framework === 'node' ? [] : ['EXPOSE 3000']),
    ...(framework === 'svelte'
      ? ['# Needs @sveltejs/adapter-node in svelte.config.js.']
      : []),
    `CMD ${JSON.stringify(command)}`,
    '',
  ].join('\n')
}

/** Text to paste into a coding agent that has the repository open. */
export function dockerfilePrompt({
  repository,
  build_file = 'Dockerfile',
  context = '.',
  app = '.',
  framework,
  manager,
}) {
  const known = [
    framework && dockerfileFrameworks[framework]?.label,
    manager && `${manager} as the package manager`,
  ].filter(Boolean)
  return [
    `Write a production Dockerfile for this repository${repository ? ` (${repository})` : ''} and commit it as ${build_file}. Also add a .dockerignore if there is none.`,
    '',
    `- Paths in the Dockerfile are relative to the build context, which is ${context === '.' ? 'the repository root' : `the folder ${context}`}.`,
    ...(app === '.' ? [] : [`- The app to run is in ${app}.`]),
    ...(known.length
      ? [
          `- It appears to use ${known.join(' with ')}. Check this against the code.`,
        ]
      : []),
    '- Read the lockfile, scripts and configuration first. Install with the lockfile, so builds are repeatable.',
    '- Use a multi-stage build with small, official base images pinned to a major version. Do not use Nixpacks, Railpack or buildpacks.',
    '- Run as a user other than root, with a single process in the foreground that stops on SIGTERM and logs to stdout.',
    '- If it is a web app, listen on 0.0.0.0, EXPOSE the port and add a HEALTHCHECK. If it is a bot or worker, expose nothing.',
    '- Never copy .env files or secrets into the image. Settings arrive as environment variables when it runs. List the ones it needs.',
    '- If private packages are needed, read them from a BuildKit secret with id npmrc.',
    '- Do not run database migrations while building.',
    '',
    'Build and run the image to check it. Then tell me the port and the required environment variables.',
  ].join('\n')
}
