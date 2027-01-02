import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import ssh2 from 'ssh2'
import {
  addKeyScript,
  composeWorks,
  folderSchema,
  installScript,
  lookScript,
  parseLook,
  removeKeyScript,
  repairScript,
  settings,
} from './server-scripts.js'
import { imageTag } from '@kloud/protocol/version'
import { logIn, readHostKey, runScript, SshProblem } from './ssh.js'

test('only takes folders that Kloud can have for itself', () => {
  for (const good of ['/data/kloud', '/kloud', '/opt/kloud/', '/root/kloud'])
    assert.equal(folderSchema.parse(good), good.replace(/\/$/, ''))
  for (const bad of [
    '/',
    '/etc',
    '/etc/kloud',
    '/usr/local',
    '/var/lib',
    '/home',
    '/var/lib/docker/kloud',
    'data/kloud',
    '/data/../etc',
    "/data/x';id",
    '/data/a b',
    '/data/$(id)',
  ])
    assert.ok(!folderSchema.safeParse(bad).success, bad)
})

test('reads what a server says about itself', () => {
  assert.ok(composeWorks('2.23.1') && composeWorks('v5.0.0'))
  assert.ok(!composeWorks('2.23.0') && !composeWorks('1.29.2'))
  const look = parseLook(
    'motd says hi\nos=Ubuntu 24.04\nid=ubuntu\nlike=debian\nuid=1000\nmemory=1024\ndisk=2048 1024\nport80=nginx used\nreach=000\ndokploy=yes\n',
  )
  assert.equal(look.memory, 1048576)
  assert.equal(look.disk.free, 1048576)
  assert.deepEqual(look.ports, { '80': 'nginx', '443': null })
  assert.equal(look.reaches, false)
  assert.equal(look.is_root, false)
  assert.ok(look.dokploy && !look.coolify)
  assert.ok(look.docker.can_install && !look.docker.installed)
})

test(
  'its scripts are valid shell',
  { skip: process.platform === 'win32' },
  () => {
    for (const script of [
      lookScript('/data/kloud', 'https://kloud.example/api'),
      installScript({
        folder: '/data/kloud',
        api: 'https://kloud.example/api',
        token: 'x',
        release: null,
        compose: 'services: {}',
        origin: '',
      }),
      addKeyScript('restrict ssh-ed25519 AAAA kloud-1', 'kloud-1'),
      removeKeyScript('kloud-1', 'kloud', true),
      repairScript,
    ])
      execFileSync('sh', ['-n'], { input: `main() {\n${script}\n}\n` })
  },
)

test('sends a password only to the server that was confirmed', async (t) => {
  const key = () => ssh2.utils.generateKeyPairSync('ed25519')
  const passwords: string[] = []
  const commands: string[] = []
  let input = ''
  const serve = async (privateKey: string, port = 0) => {
    const server = new ssh2.Server({ hostKeys: [privateKey] }, (client) => {
      client.on('error', () => {})
      client.on('authentication', (ctx) => {
        if (ctx.method !== 'password') return ctx.reject(['password'])
        passwords.push(ctx.password)
        return ctx.password === 'right' ? ctx.accept() : ctx.reject()
      })
      client.on('session', (accept) =>
        accept().on('exec', (accept, _reject, info) => {
          commands.push(info.command)
          const channel = accept()
          input = ''
          let asked = false
          channel.on('data', (part: Buffer) => {
            input += part
            if (!asked && input.startsWith('root pass\n')) {
              asked = true
              channel.write('kloud-ready\n')
            } else if (!asked) channel.stderr.write('Sorry, try again.\n')
          })
          channel.on('end', () => {
            channel.write('0\n')
            channel.exit(0)
            channel.end()
          })
        }),
      )
    })
    await new Promise<void>((resolve) =>
      server.listen(port, '127.0.0.1', resolve),
    )
    return server
  }
  const first = await serve(key().private)
  const at = {
    host: '127.0.0.1',
    port: (first.address() as AddressInfo).port,
  }
  const { hostKey } = await readHostKey(at)
  assert.deepEqual(passwords, [])
  const code = (wanted: SshProblem['code']) => (error: unknown) =>
    error instanceof SshProblem && error.code === wanted
  await assert.rejects(
    logIn(at, { username: 'alex', password: 'wrong' }, hostKey),
    code('login'),
  )
  const connection = await logIn(
    at,
    { username: 'alex', password: 'right' },
    hostKey,
  )
  const root = (password: string) =>
    runScript(connection, 'id -u', { root: { via: 'sudo', password } })
  assert.equal((await root('root pass')).out.trim(), '0')
  assert.ok(input.includes('kloud-go\nmain() {'))
  await assert.rejects(root('another'), code('root'))
  assert.ok(commands.every((command) => !/root pass|another/.test(command)))
  connection.client.end()
  await new Promise((resolve) => first.close(resolve))

  const second = await serve(key().private, at.port)
  t.after(() => second.close())
  passwords.length = 0
  await assert.rejects(
    logIn(at, { username: 'alex', password: 'right' }, hostKey),
    code('host-key'),
  )
  assert.deepEqual(passwords, [])
})

test('a new server gets the images that the dashboard has', () => {
  const build = { version: '0.1.0', release: false, revision: null }
  assert.equal(
    imageTag({ ...build, release: true, revision: 'abc1234' }),
    '0.1.0',
  )
  // `latest` would be an older release, or none at all.
  assert.equal(imageTag({ ...build, revision: 'abc1234' }), 'edge')
  assert.equal(imageTag(build), null)
  assert.match(
    settings({
      folder: '/data/kloud',
      api: 'https://kloud.example/api',
      token: 'x',
      release: 'edge',
    }),
    /^KLOUD_VERSION=edge$/m,
  )
})
