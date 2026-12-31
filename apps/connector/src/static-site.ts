import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, isAbsolute } from 'node:path'
import {
  siteManifestSchema,
  type DeploymentConfig,
  type SiteFile,
} from '@kloud/protocol'
import type { ConnectorConfig } from './config.js'

const buildImage = 'node:24-alpine'
const serverImage = 'nginx:stable-alpine'

/** Dockerfile for a static site. The site always listens on port 80. */
export function staticDockerfile(config: DeploymentConfig) {
  const command = config.static?.build_command
  const fallback = config.static?.spa ? '/index.html' : '=404'
  const root = '/usr/share/nginx/html'
  return [
    ...(command
      ? [
          `FROM ${buildImage} AS build`,
          'RUN corepack enable',
          'WORKDIR /app',
          'COPY . .',
          `WORKDIR /app/${config.app_root ?? '.'}`,
          ...Object.keys(config.build_arguments ?? {}).map(
            (key) => `ARG ${key}`,
          ),
          // The exec form keeps the command a single, uninterpreted argument.
          `RUN --mount=type=secret,id=npmrc,target=/root/.npmrc ${JSON.stringify(['/bin/sh', '-ec', command])}`,
          `RUN test -f /app/${config.context}/index.html || { echo "The build did not create index.html in ${config.context}"; exit 1; }`,
        ]
      : []),
    `FROM ${serverImage}`,
    `RUN rm -rf ${root}/*`,
    "COPY <<'KLOUD' /etc/nginx/conf.d/default.conf",
    'server {',
    '  listen 80;',
    `  root ${root};`,
    '  index index.html;',
    '  server_tokens off;',
    '  absolute_redirect off;',
    '  gzip on;',
    '  gzip_types text/css application/javascript application/json image/svg+xml text/plain;',
    '  error_page 404 /404.html;',
    '  location ~ /\\.(?!well-known(?:/|$)) { return 404; }',
    `  location / { try_files $uri $uri/ $uri.html ${fallback}; }`,
    '}',
    'KLOUD',
    command
      ? `COPY --from=build --chmod=a+rX /app/${config.context} ${root}`
      : `COPY --chmod=a+rX . ${root}`,
    'EXPOSE 80',
    'HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --start-interval=1s CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1',
    '',
  ].join('\n')
}

/** Replaces any .dockerignore from the repository for this build only. */
export function staticIgnore(config: DeploymentConfig) {
  return [
    '**/.git',
    '**/node_modules',
    // Frameworks read committed .env files while building; never publish them.
    ...(config.static?.build_command ? [] : ['**/.env', '**/.env.*']),
    '',
  ].join('\n')
}

export async function downloadSite(
  config: ConnectorConfig,
  run: string,
  files: SiteFile[],
  directory: string,
  signal: AbortSignal,
) {
  const manifest = siteManifestSchema.parse(files)
  await mkdir(directory, { recursive: true, mode: 0o755 })
  let next = 0
  const worker = async () => {
    while (next < manifest.length) {
      const file = manifest[next++]!
      const target = join(directory, ...file.path.split('/'))
      const inside = relative(directory, target)
      if (!inside || inside.startsWith('..') || isAbsolute(inside))
        throw new Error('Site file is outside its release')
      const response = await fetch(
        new URL(
          `connectors/platform/${run}/site/${file.sha256}`,
          config.apiUrl,
        ),
        {
          headers: { authorization: `Bearer ${config.token}` },
          signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
        },
      )
      if (!response.ok)
        throw new Error(`Site file download returned ${response.status}`)
      const content = Buffer.from(await response.arrayBuffer())
      if (createHash('sha256').update(content).digest('hex') !== file.sha256)
        throw new Error(`Site file ${file.path} was damaged in transfer`)
      await mkdir(dirname(target), { recursive: true, mode: 0o755 })
      await writeFile(target, content, { mode: 0o644 })
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
}
