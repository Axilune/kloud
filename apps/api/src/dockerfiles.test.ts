import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  dockerfileFrameworks,
  dockerfilePrompt,
  dockerfileTemplate,
  packageManagers,
  type DockerfileFramework,
} from '@kloud/protocol/dockerfiles'
import { suggestDockerfile } from './repository-suggestions.js'

test('every premade Dockerfile installs from the lockfile and drops root', () => {
  for (const framework of Object.keys(
    dockerfileFrameworks,
  ) as DockerfileFramework[])
    for (const manager of packageManagers) {
      const text = dockerfileTemplate({ framework, manager })
      assert.match(
        text,
        manager === 'pnpm' ? /pnpm install --frozen-lockfile/ : /RUN .*npm ci/,
      )
      assert.match(text, framework === 'vite' ? /FROM nginx/ : /USER node/)
      const port = dockerfileFrameworks[framework].port
      assert.equal(
        /EXPOSE (\d+)/.exec(text)?.[1],
        port ? String(port) : undefined,
      )
    }
})
test('SvelteKit is not mistaken for plain Vite', () => {
  const result = suggestDockerfile({
    'package.json':
      '{"devDependencies":{"vite":"8","@sveltejs/kit":"2"},"scripts":{"build":"vite build"}}',
    'package-lock.json': '{}',
  })
  assert.equal(result.framework, 'svelte')
  assert.equal(result.manager, 'npm')
  assert.ok(result.warnings.some((text) => text.includes('adapter-node')))
})
test('the AI prompt names the paths and rules out build packs', () => {
  const prompt = dockerfilePrompt({
    repository: 'o/r',
    build_file: 'apps/web/Dockerfile',
    app: 'apps/web',
    framework: 'next',
    manager: 'pnpm',
  })
  for (const part of ['o/r', 'apps/web/Dockerfile', 'Next.js', 'Nixpacks'])
    assert.ok(prompt.includes(part), part)
})
