import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  demandSelfContained,
  guestCompose,
  guestHost,
  guestRuntime,
} from './guest.js'
import { guestRules } from './guest-node.js'
import { applyRuntime } from './platform.js'

const guest = { memory_mb: 512, cpus: 1, ports: { from: 26000, to: 26010 } }
const owner = { project: 'bot-1', service: 'app', compose: 'kloud-bot-1-app' }
const web = (extra: object = {}) => ({
  image: 'nginx',
  networks: { default: null },
  ...extra,
})
const model = (service: object, extra: object = {}) => ({
  name: owner.compose,
  services: { web: web(service) },
  networks: { default: { name: `${owner.compose}_default`, ipam: {} } },
  ...extra,
})

test('Compose in a shared space keeps what is safe and gets limits', () => {
  const source = {
    ...model({
      container_name: 'jellyfin',
      pull_policy: 'never',
      environment: { A: '1' },
      ports: [
        {
          mode: 'ingress',
          target: 80,
          published: '26001',
          protocol: 'tcp',
          host_ip: '127.0.0.1',
        },
      ],
      volumes: [
        { type: 'volume', source: 'data', target: '/data', volume: {} },
      ],
      deploy: {
        resources: { limits: { memory: String(128 * 1024 * 1024) } },
        placement: {},
      },
    }),
    volumes: { data: { name: `${owner.compose}_data` } },
    'x-note': { anything: true },
  }
  ;(source.services as any).cache = web()
  const { model: result, networks } = guestCompose(source, guest, owner)
  assert.deepEqual(networks, [
    { name: `${owner.compose}_default`, internal: false },
  ])
  assert.equal(result.networks.default.external, true)
  const { web: first, cache } = result.services
  assert.equal(first.container_name, undefined)
  // A private image that is already on the server must come from its registry.
  assert.equal(first.pull_policy, undefined)
  assert.equal(first.environment.A, '1')
  assert.equal(first.mem_limit, String(128 * 1024 * 1024))
  assert.equal(cache.mem_limit, String(384 * 1024 * 1024))
  assert.equal(first.cpus, 0.5)
  assert.equal(first.ports[0].host_ip, undefined)
  assert.equal(first.labels['kloud.project'], 'bot-1')
  assert.ok(first.cap_drop.includes('NET_RAW'))
})

test('Compose in a shared space refuses every way to the server', () => {
  const refused: [string, object, object?][] = [
    [
      'socket',
      {
        volumes: [
          { type: 'bind', source: '/var/run/docker.sock', target: '/s' },
        ],
      },
    ],
    ['privileged', { privileged: true }],
    ['cap_add', { cap_add: ['SYS_ADMIN'] }],
    ['devices', { devices: [{ source: '/dev/sda', target: '/dev/sda' }] }],
    ['host network', { network_mode: 'host' }],
    ['container network', { network_mode: 'container:other' }],
    ['pid', { pid: 'host' }],
    ['ipc', { ipc: 'host' }],
    ['uts', { uts: 'host' }],
    ['userns', { userns_mode: 'host' }],
    ['cgroup', { cgroup_parent: '/' }],
    ['volumes_from', { volumes_from: ['container:other'] }],
    ['seccomp', { security_opt: ['seccomp=unconfined'] }],
    ['sysctls', { sysctls: { 'net.ipv4.ip_forward': '1' } }],
    ['provider', { provider: { type: 'model' } }],
    ['hooks', { post_start: [{ command: ['id'], privileged: true }] }],
    ['engine socket', { use_api_socket: true }],
    ['gpus', { gpus: [{ count: 1 }] }],
    ['a feature of the future', { something_new: 'on' }],
    ['label', { labels: { 'kloud.internal': 'true' } }],
    ['label of another app', { labels: { 'kloud.project': 'shop' } }],
    ['Compose label', { labels: { 'com.docker.compose.project': 'other' } }],
    ['port', { ports: [{ target: 80, published: '80' }] }],
    ['random port', { ports: [{ target: 80 }] }],
    ['port range', { ports: [{ target: 80, published: '26000-27000' }] }],
    ['memory', { mem_limit: String(1024 ** 3) }],
    ['copies', { deploy: { replicas: 50 } }],
    [
      'unknown volume',
      { volumes: [{ type: 'volume', source: 'other', target: '/x' }] },
    ],
    [
      'external volume',
      {},
      { volumes: { v: { name: 'kloud-postgres-1', external: true } } },
    ],
    ['named volume', {}, { volumes: { v: { name: 'kloud-postgres-1' } } }],
    [
      'bound volume',
      {},
      {
        volumes: {
          v: { driver_opts: { type: 'none', o: 'bind', device: '/' } },
        },
      },
    ],
    [
      'external network',
      {},
      { networks: { n: { name: 'kloud-db-shop', external: true } } },
    ],
    ['named network', {}, { networks: { n: { name: 'kloud-db-shop' } } }],
    ['host driver', {}, { networks: { n: { driver: 'macvlan' } } }],
    [
      'driver options',
      {},
      { networks: { n: { driver_opts: { parent: 'eth0' } } } },
    ],
    ['secrets', {}, { secrets: { s: { file: '/etc/shadow' } } }],
  ]
  for (const [name, service, extra] of refused)
    assert.throws(
      () => guestCompose(model(service, extra), guest, owner),
      Error,
      name,
    )
  assert.throws(
    () =>
      guestCompose(
        model({ ports: [{ target: 80, published: '26001' }] }),
        { ...guest, ports: null },
        owner,
      ),
    /cannot open ports/,
  )
  // Files that came from Dokploy still name its network.
  const moved = guestCompose(
    model(
      { networks: { 'dokploy-network': { aliases: ['api'] } } },
      {
        networks: {
          'dokploy-network': { name: 'dokploy-network', external: true },
        },
      },
    ),
    guest,
    owner,
  )
  assert.deepEqual(moved.networks, [
    { name: `${owner.compose}_dokploy-network`, internal: false },
  ])
  // A build of Kloud already carries the labels of its own app.
  guestCompose(
    model({
      labels: {
        'kloud.project': owner.project,
        'kloud.application': owner.service,
      },
    }),
    guest,
    owner,
  )
  // The database of the same project is the one outside network it may join.
  guestCompose(
    model(
      {},
      {
        networks: {
          default: null,
          db: { name: 'kloud-db-bot-1', external: true },
        },
      },
    ),
    guest,
    owner,
  )
})

test('files of the server are refused before Compose reads them', () => {
  for (const service of [
    { env_file: [{ path: '/proc/1/environ' }] },
    { extends: { file: '/etc/passwd', service: 'x' } },
    { label_file: ['/etc/passwd'] },
  ])
    assert.throws(() => demandSelfContained({ services: { web: service } }))
  assert.throws(() => demandSelfContained({ configs: { c: { file: '/x' } } }))
  demandSelfContained({ services: { web: { image: 'nginx' } } })
})

test('a single image gets its own network, volumes and limits', () => {
  const base = {
    environment: {},
    ports: [],
    volumes: [],
    networks: [],
    restart: 'always' as const,
  }
  assert.throws(() =>
    guestRuntime({ ...base, networks: ['kloud-db-shop'] }, guest, {
      project: 'bot-1',
    }),
  )
  assert.throws(() =>
    guestRuntime(
      { ...base, ports: [{ host: 443, container: 443, protocol: 'tcp' }] },
      guest,
      { project: 'bot-1' },
    ),
  )
  const runtime = guestRuntime(
    {
      ...base,
      volumes: [{ source: 'kloud-postgres-1', target: '/x', readOnly: false }],
    },
    guest,
    { project: 'bot-1' },
  )
  const { HostConfig } = applyRuntime(
    { HostConfig: { Privileged: false } },
    runtime,
    guest,
  )
  assert.equal(HostConfig.Mounts[0].Source, 'kloud-bot-1_kloud-postgres-1')
  assert.equal(HostConfig.NetworkMode, 'kloud-guest-bot-1')
  assert.equal(HostConfig.Memory, 512 * 1024 * 1024)
  assert.deepEqual(HostConfig.SecurityOpt, guestHost(guest, 'x').SecurityOpt)
})

test('the rules only pair a bridge with itself', () => {
  assert.match(
    guestRules(['kga', 'kgb']),
    /\{ "kga" \. "kga", "kgb" \. "kgb" \} accept/,
  )
  assert.doesNotMatch(guestRules([]), /iifname \. oifname/)
})
