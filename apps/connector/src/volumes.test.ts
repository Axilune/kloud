import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ownVolumes, swarmVolumes, usesVolume } from './volumes.js'

const volume = (Name: string, project?: string, name?: string) => ({
  Name,
  Labels: project
    ? {
        'com.docker.compose.project': project,
        'com.docker.compose.volume': name,
      }
    : null,
})
test('volumes of Kloud are known without its containers, others are not claimed', () => {
  const own = ownVolumes(
    [
      volume('kloud_postgres-data', 'kloud', 'postgres-data'),
      volume('kloud_secrets', 'kloud', 'secrets'),
      volume('blog_postgres-data', 'blog', 'postgres-data'),
      volume('certificates'),
      volume('media'),
    ],
    [
      {
        Labels: { 'kloud.internal': 'true' },
        Mounts: [{ Type: 'volume', Name: 'certificates' }],
      },
      { Labels: {}, Mounts: [{ Type: 'volume', Name: 'media' }] },
    ],
  )
  assert.deepEqual([...own].sort(), [
    'certificates',
    'kloud_postgres-data',
    'kloud_secrets',
  ])
})
test('a folder with the name of a volume does not count as using it', () => {
  assert.equal(
    usesVolume([{ Mounts: [{ Type: 'bind', Name: 'media' }] }], 'media'),
    false,
  )
  assert.equal(
    usesVolume([{ Mounts: [{ Type: 'volume', Name: 'media' }] }], 'media'),
    true,
  )
})

test('storage of a Swarm service counts as used while the service has no container', async () => {
  const docker = (Swarm: object) => async (path: string) =>
    path === '/info'
      ? { Swarm }
      : [
          {
            Spec: {
              TaskTemplate: {
                ContainerSpec: {
                  Mounts: [
                    { Type: 'volume', Source: 'shop-data' },
                    { Type: 'bind', Source: '/srv' },
                  ],
                },
              },
            },
          },
          { Spec: { TaskTemplate: { ContainerSpec: {} } } },
        ]
  const active = { LocalNodeState: 'active' }
  assert.deepEqual(
    [...(await swarmVolumes(docker({ ...active, ControlAvailable: true })))!],
    ['shop-data'],
  )
  assert.equal(await swarmVolumes(docker(active)), null)
  assert.equal(
    (await swarmVolumes(docker({ LocalNodeState: 'inactive' })))!.size,
    0,
  )
})
