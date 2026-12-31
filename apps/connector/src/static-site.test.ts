import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { DeploymentConfig } from '@kloud/protocol'
import { downloadSite, staticDockerfile, staticIgnore } from './static-site.js'

const site: DeploymentConfig = {
  connector_id: '00000000-0000-4000-8000-000000000000',
  container_name: 'site',
  repository: 'uploaded/site',
  branch: 'main',
  kind: 'static',
  build_file: 'Dockerfile',
  context: '.',
  service: 'app',
  enabled: false,
}
test('plain files are served without a build stage and unknown paths return 404', () => {
  const text = staticDockerfile(site)
  assert.ok(!text.includes('AS build'))
  assert.match(text, /=404;/)
  assert.match(staticIgnore(site), /\*\*\/\.env/)
})
test('a build command stays one quoted argument and its output folder is checked', () => {
  const text = staticDockerfile({
    ...site,
    app_root: 'apps/web',
    context: 'apps/web/dist',
    static: { spa: true, build_command: 'echo "a" && npm run build' },
  })
  assert.ok(
    text.includes('["/bin/sh","-ec","echo \\"a\\" && npm run build"]'),
    text,
  )
  assert.ok(text.includes('WORKDIR /app/apps/web'))
  assert.ok(text.includes('COPY --from=build --chmod=a+rX /app/apps/web/dist'))
  assert.match(text, /\/index\.html;/)
})
test('downloads authenticate, keep folders and reject damaged content', async () => {
  const content = '<h1>hello</h1>'
  const sha256 = createHash('sha256').update(content).digest('hex')
  const wrong = 'f'.repeat(64)
  const server = createServer((request, response) => {
    assert.equal(request.headers.authorization, 'Bearer machine')
    response.end(content)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const directory = await mkdtemp(join(tmpdir(), 'kloud-site-'))
  const config = {
    apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    token: 'machine',
  } as any
  const download = (path: string, digest: string) =>
    downloadSite(
      config,
      'run',
      [{ path, sha256: digest, size: content.length }],
      directory,
      AbortSignal.timeout(10000),
    )
  try {
    await download('docs/a/index.html', sha256)
    assert.equal(
      await readFile(join(directory, 'docs/a/index.html'), 'utf8'),
      content,
    )
    await assert.rejects(download('index.html', wrong), /damaged/)
    await assert.rejects(download('../outside.html', sha256))
  } finally {
    server.closeAllConnections()
    server.close()
    await rm(directory, { recursive: true, force: true })
  }
})
