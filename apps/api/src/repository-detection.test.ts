import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectDeployments } from './repository-detection.js'

test('Compose files come before Dockerfiles, and nearer files before nested ones', () => {
  const options = detectDeployments(
    [
      'apps/bot/Dockerfile',
      'Dockerfile',
      'deploy/compose.yaml',
      'docker-compose.yml',
      'node_modules/pkg/Dockerfile',
      'examples/compose.yaml',
      'README.md',
    ],
    {},
  )
  assert.deepEqual(
    options.map(({ kind, build_file, context }) => [kind, build_file, context]),
    [
      ['compose', 'docker-compose.yml', '.'],
      ['compose', 'deploy/compose.yaml', 'deploy'],
      ['dockerfile', 'Dockerfile', '.'],
      ['dockerfile', 'apps/bot/Dockerfile', 'apps/bot'],
    ],
  )
})
test('plain HTML is offered from the folder that holds index.html', () => {
  const options = detectDeployments(['public/index.html', 'README.md'], {})
  assert.equal(options.length, 1)
  assert.equal(options[0]!.kind, 'static')
  assert.equal(options[0]!.context, 'public')
  assert.deepEqual(options[0]!.static, { spa: false })
})
test('a Vite project is built instead of serving its source index.html', () => {
  const options = detectDeployments(['index.html', 'pnpm-lock.yaml'], {
    'package.json': JSON.stringify({
      scripts: { build: 'vite build' },
      devDependencies: { vite: '7' },
    }),
  })
  assert.equal(options.length, 1)
  assert.equal(options[0]!.context, 'dist')
  assert.equal(options[0]!.static?.spa, true)
  assert.equal(
    options[0]!.static?.build_command,
    '(pnpm install --frozen-lockfile) && pnpm run build',
  )
})
test('server frameworks and empty or broken repositories offer no static build', () => {
  const next = JSON.stringify({
    scripts: { build: 'next build' },
    dependencies: { next: '16', vite: '7' },
  })
  assert.deepEqual(detectDeployments([], { 'package.json': next }), [])
  assert.deepEqual(detectDeployments([], { 'package.json': '{oops' }), [])
  assert.deepEqual(detectDeployments([], { 'package.json': 'null' }), [])
})
test('the port comes from the last stage of the Dockerfile', () => {
  const port = (text: string) =>
    detectDeployments(['Dockerfile'], { Dockerfile: text })[0]!.port
  assert.equal(
    port('FROM node AS build\nEXPOSE 9229\nFROM nginx\nexpose 8080/tcp'),
    8080,
  )
  assert.equal(port('FROM node\nEXPOSE $PORT'), undefined)
})
