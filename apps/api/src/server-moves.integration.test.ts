import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'

test(
  'an app moves to another server, or stays as it was',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const adminDb = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    })
    const schema = `ships_${randomUUID().replaceAll('-', '')}`
    await adminDb.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'cd'.repeat(32)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { seal, unseal } = await import('./platform-secrets.js'),
      { platformConfigSchema } = await import('@kloud/protocol/platform'),
      { registerRpc, acceptRpc } = await import('./connector-rpc.js'),
      { routesHash } = await import('./rollout-api.js'),
      { openRelay, closeRelay } = await import('./ship-relay.js'),
      { resumeServerMoves } = await import('./server-moves.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const people = { danny: randomUUID(), helper: randomUUID() }
    const sessions = { danny: token(), helper: token() }
    const from = randomUUID(),
      to = randomUUID(),
      workers = { [from]: token(), [to]: token() }
    const path = '/projects/shop/services/web/server-move'
    const call = async (
      who: keyof typeof people,
      route: string,
      method = 'GET',
      body?: unknown,
    ) => {
      const response = await app.request(route, {
        method,
        headers: {
          origin: publicOrigin,
          'content-type': 'application/json',
          cookie: `session=${sessions[who]}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      return { status: response.status, body: (await response.json()) as any }
    }
    const old = 'a'.repeat(64),
      fresh = 'b'.repeat(64)
    const shipment = (id: string) => ({
      arch: 'amd64',
      containers: [
        {
          id,
          name: 'kloud-shop-web',
          image: `sha256:${'c'.repeat(64)}`,
          reference: 'nginx',
          running: true,
          spec: { HostConfig: {} },
          networks: {},
        },
      ],
      networks: [],
      volumes: [{ name: 'uploads', labels: {}, size: 100 }],
      problems: [],
    })
    let asked: string[] = []
    let health: unknown = { ready: true }
    for (const host of [from, to])
      registerRpc(
        host,
        Object.assign(new EventEmitter(), {
          readyState: 1,
          async send(text: string) {
            const message = JSON.parse(text)
            const { action, containers, last } = message.operation ?? message
            const side = host === from ? 'old' : 'new'
            if (!['ship-status', 'ship-rounds'].includes(action))
              asked.push(
                [side, action.slice(5), containers?.[0]?.[0], last && 'last']
                  .filter(Boolean)
                  .join(' '),
              )
            if (action === 'ship-rounds')
              await pool.query(
                'INSERT INTO proxy_status(connector_id,desired,applied) VALUES($1,$2,$2) ON CONFLICT(connector_id) DO UPDATE SET applied=$2',
                [host, await routesHash(pool, host)],
              )
            const results: Record<string, unknown> = {
              'ship-inspect': shipment(host === from ? old : fresh),
              'ship-check': { problems: [], missing: [] },
              'ship-create': { containers: [fresh] },
              'ship-status': { state: 'done', bytes: 1 },
              'ship-health': health,
            }
            acceptRpc(host, {
              id: message.id,
              result: results[action] ?? { ok: true },
            })
          },
        }) as any,
      )
    const finished = async () => {
      for (let n = 0; n < 200; n++) {
        const { body } = await call('danny', path)
        if (body.current?.state !== 'running') return body
        await delay(100)
      }
      throw new Error('The move does not end')
    }
    const where = async () => {
      const revision = (
        await pool.query(
          'SELECT connector_id,encrypted_config FROM service_revisions',
        )
      ).rows[0]
      const domain = (
        await pool.query(
          'SELECT connector_id,target_connector FROM service_domains',
        )
      ).rows[0]
      assert.equal(
        (unseal(revision.encrypted_config) as any).connector_id,
        revision.connector_id,
      )
      return [
        revision.connector_id,
        domain.target_connector ?? domain.connector_id,
      ]
    }
    try {
      await migrate()
      await migrate()
      for (const who of ['danny', 'helper'] as const) {
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [people[who], who, who === 'danny'],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), people[who]],
        )
      }
      for (const [id, name] of [
        [from, 'Cloud'],
        [to, 'Home'],
      ])
        await pool.query(
          "INSERT INTO connectors(id,name,token,docker_seen,seen,capabilities) VALUES($1,$2,$3,now(),now(),ARRAY['deploy','runtime','ship-v1','proxy','mesh-v1'])",
          [id, name, digest(workers[id!]!)],
        )
      await pool.query(
        'INSERT INTO mesh_nodes(connector_id,number) VALUES($1,1),($2,2)',
        [from, to],
      )
      await pool.query("INSERT INTO projects(slug,name) VALUES('shop','Shop')")
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'shop','member'),($2,'shop','admin')",
        [people.helper, people.danny],
      )
      await pool.query(
        "INSERT INTO services(project_slug,slug,name,type) VALUES('shop','web','Shop','application')",
      )
      await pool.query(
        "INSERT INTO service_grants(user_id,project_slug,capability,service) VALUES($1,'shop','deploy','web')",
        [people.helper],
      )
      await pool.query(
        "INSERT INTO service_revisions(id,project,service,encrypted_config,source_label,connector_id) VALUES($1,'shop','web',$2,'nginx',$3)",
        [
          randomUUID(),
          seal(
            platformConfigSchema.parse({
              connector_id: from,
              source: { type: 'image', image: 'nginx' },
              runtime: {},
            }),
          ),
          from,
        ],
      )
      // Visitors arrive at the server it moves to, which needs no other way.
      await pool.query(
        "INSERT INTO service_domains(id,project,service,connector_id,target_connector,mesh_port,config) VALUES($1,'shop','web',$2,$3,20001,$4)",
        [
          randomUUID(),
          to,
          from,
          {
            hostname: 'shop.example.com',
            path: '/',
            port: 80,
            https: false,
            redirect: false,
            container: 'kloud-shop-web',
          },
        ],
      )

      // Deploying an app is not enough to send it elsewhere.
      assert.equal((await call('helper', path)).status, 403)
      assert.equal((await call('helper', path, 'POST', { to })).status, 403)
      const look = await call('danny', path, 'POST', { to })
      assert.deepEqual(look.body.problems, [])
      assert.equal(look.body.pause, 'storage')
      assert.equal((await pool.query('SELECT 1 FROM server_moves')).rowCount, 0)

      // It does not stay up there, so the old one is back and nothing is left.
      asked = []
      health = { ready: false, problem: 'It does not stay running there' }
      assert.equal(
        (await call('danny', path, 'POST', { to, confirm: true })).body.started,
        true,
      )
      assert.equal(
        (await call('danny', path, 'POST', { to, confirm: true })).status,
        409,
      )
      let state = await finished()
      assert.equal(state.current.state, 'failed')
      assert.match(state.current.error, /does not stay/)
      assert.deepEqual(asked.slice(-4), [
        'new start b',
        'new health b',
        'old start a',
        'new remove b',
      ])
      assert.deepEqual(await where(), [from, from])
      assert.equal((await pool.query('SELECT 1 FROM app_moves')).rowCount, 0)

      // The last copy happens while it stands still.
      asked = []
      health = { ready: true }
      await call('danny', path, 'POST', { to, confirm: true })
      state = await finished()
      assert.equal(state.current.state, 'done', state.current.error)
      assert.deepEqual(
        asked.filter((item) => !/inspect|check/.test(item)),
        [
          'new create',
          'new receive',
          'old send',
          'old stop a',
          'new receive last',
          'old send last',
          'new start b',
          'new health b',
          'old stop a',
        ],
      )
      assert.deepEqual(await where(), [to, to])
      assert.equal(state.back, state.copies[0].id)
      assert.equal((await pool.query('SELECT 1 FROM domain_paths')).rowCount, 0)

      // And back to the old copy, which makes the other one the old copy.
      assert.equal(
        (await call('helper', `${path}/back`, 'POST', {})).status,
        403,
      )
      assert.equal(
        (await call('danny', `${path}/back`, 'POST', {})).status,
        200,
      )
      assert.deepEqual(await where(), [from, from])
      state = await finished()
      assert.equal(state.copies[0].from_name, 'Home')
      asked = []
      await call('danny', `${path}/copies/${state.copies[0].id}`, 'DELETE')
      assert.deepEqual(asked, ['new remove b'])
      assert.deepEqual((await call('danny', path)).body.copies, [])

      // Kloud stopped halfway, so the app starts again where it was.
      const lost = randomUUID()
      await pool.query(
        "INSERT INTO server_moves(id,project,service,from_connector,to_connector,step,stopped,made) VALUES($1,'shop','web',$2,$3,'pause',$4,$5)",
        [
          lost,
          from,
          to,
          JSON.stringify([old]),
          { containers: [fresh], volumes: ['uploads'] },
        ],
      )
      await pool.query(
        "INSERT INTO app_moves(id,project,service,connector_id,operation,server_move) VALUES($1,'shop','web',$2,'{}',$1)",
        [lost, from],
      )
      asked = []
      await resumeServerMoves()
      assert.deepEqual(asked, ['old start a', 'new remove b'])
      assert.equal((await call('danny', path)).body.current.state, 'failed')

      // Parts go from one server to the other, and to nobody else.
      const transfer = randomUUID()
      const part = async (
        host: string,
        number: number,
        content?: string,
        end?: string,
      ) =>
        app.request(`/connectors/ship/${transfer}/parts/${number}`, {
          method: content === undefined ? 'GET' : 'POST',
          headers: {
            authorization: `Bearer ${workers[host]}`,
            'content-type': 'application/octet-stream',
            ...(end ? { 'x-kloud-end': end } : {}),
          },
          body: content,
        })
      assert.equal((await part(from, 0, 'x')).status, 410)
      openRelay(transfer, from, to)
      assert.equal((await part(to, 0, 'x')).status, 410)
      assert.equal((await part(from, 0)).status, 410)
      const waiting = part(to, 0)
      assert.equal((await part(from, 0, 'one')).status, 200)
      assert.equal(await (await waiting).text(), 'one')
      // Sent again after a lost answer, which adds nothing.
      assert.equal((await part(from, 0, 'one')).status, 200)
      assert.equal((await part(from, 2, 'three')).status, 409)
      assert.equal((await part(from, 1, 'two', 'sum')).status, 200)
      const last = await part(to, 1)
      assert.equal(last.headers.get('x-kloud-end'), 'sum')
      assert.equal(await last.text(), 'two')
      closeRelay(transfer)
      assert.equal((await part(to, 1)).status, 410)
    } finally {
      await pool.end()
      await adminDb.query(`DROP SCHEMA ${schema} CASCADE`)
      await adminDb.end()
    }
  },
)
