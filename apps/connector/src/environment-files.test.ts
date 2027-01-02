import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repositoryFile } from './deployment-process.js'
import { environmentFiles } from './environment-files.js'

const root = '/workspace/repository'
const resolveFiles = async (
  env_file: unknown,
  files: Record<string, string> = {},
  guest = true,
) =>
  (
    await environmentFiles(
      { services: { api: { image: 'a', env_file } } },
      {
        root,
        folders: ['.', 'deploy'],
        own: '/own.env',
        find: async (path) => files[path] ?? null,
        guest,
      },
    )
  ).services.api.env_file

test('.env stands for the variables of the app', async () => {
  const own = { path: '/own.env', required: true }
  assert.deepEqual(await resolveFiles([{ path: `${root}/.env` }]), [own])
  assert.deepEqual(await resolveFiles(`${root}/deploy/.env`), [own])
  // What is set in Kloud comes after the file in Git, so it wins.
  assert.deepEqual(
    await resolveFiles([{ path: `${root}/.env` }], { '.env': '/repo/.env' }),
    [{ path: '/repo/.env' }, own],
  )
})

test('env_file reads the repository and nothing else for a shared space', async () => {
  assert.deepEqual(
    await resolveFiles([{ path: `${root}/api.env` }], {
      'api.env': '/repo/api.env',
    }),
    [{ path: '/repo/api.env' }],
  )
  assert.equal(
    await resolveFiles([{ path: `${root}/x.env`, required: false }]),
    undefined,
  )
  await assert.rejects(
    resolveFiles([{ path: `${root}/other/.env` }]),
    /not in the repository/,
  )
  for (const path of [
    '/proc/self/environ',
    '/workspace/repository-2/.env',
    `${root}/../../etc/passwd`,
    `${root}/\${UP}/environ`,
  ])
    await assert.rejects(resolveFiles([{ path, required: false }]), Error, path)
  // A link could carry a name that Compose fills in.
  await assert.rejects(
    resolveFiles([{ path: `${root}/a.env` }], { 'a.env': '/repo/${UP}' }),
    /"\$"/,
  )
  // Whoever may deploy outside a space may name files of the server.
  assert.deepEqual(await resolveFiles([{ path: '/etc/app.env' }], {}, false), [
    { path: '/etc/app.env' },
  ])
})

test('a link out of the repository is refused', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'kloud-files-'))
  try {
    const repository = join(folder, 'repository')
    await mkdir(repository)
    await writeFile(join(folder, 'secret'), 'A=1')
    await writeFile(join(repository, 'in.env'), 'A=1')
    assert.ok(await repositoryFile(repository, 'in.env'))
    assert.equal(await repositoryFile(repository, 'none.env'), null)
    try {
      await symlink(join(folder, 'secret'), join(repository, 'out.env'))
    } catch {
      return t.skip('This system cannot make links')
    }
    await assert.rejects(repositoryFile(repository, 'out.env'), /stay inside/)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
