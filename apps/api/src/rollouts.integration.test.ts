import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

test(
  'durable bluegreen stages confirm proxy cutover, pause ambiguous state, and claim FIFO receipt order',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `rollouts_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'ab'.repeat(32)
    const { pool } = await import('./db.js')
    const { migrate } = await import('./migrate.js')
    const { app } = await import('./app.js')
    const { digest, token, publicOrigin } = await import('./security.js')
    const admin = randomUUID(),
      host = randomUUID(),
      credential = token(),
      session = token()
    const base = '/projects/demo/services/web'
    const request = (path: string, method = 'GET', body?: unknown) =>
      app.request(base + path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${session}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    const machine = (path: string, body: unknown = {}) =>
      app.request(`/connectors/platform/${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credential}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    try {
      await migrate()
      await migrate()
      await pool.query(
        "INSERT INTO users(id,username,admin) VALUES($1,'admin',true)",
        [admin],
      )
      await pool.query(
        "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
        [digest(session), admin],
      )
      await pool.query(
        "INSERT INTO projects(slug,name) VALUES('demo','Demo');INSERT INTO services(project_slug,slug,name,type) VALUES('demo','web','Web','application')",
      )
      await pool.query(
        "INSERT INTO connectors(id,name,token,capabilities) VALUES($1,'Host',$2,ARRAY['deploy','proxy','rollout-v1'])",
        [host, digest(credential)],
      )
      const config = {
        connector_id: host,
        source: { type: 'image', image: 'nginx:alpine' },
        deployment: { strategy: 'blue-green', compatibilityReviewed: true },
        runtime: {},
      }
      const saved = await request('/configuration', 'PUT', { config })
      assert.equal(saved.status, 201, await saved.clone().text())
      const revision = ((await saved.json()) as any).id
      const enqueue = async () => {
        const response = await request('/deploy', 'POST', {
          revision,
          request_key: randomUUID(),
        })
        assert.equal(response.status, 202, await response.clone().text())
        return ((await response.json()) as any).id
      }
      const first = await enqueue(),
        second = await enqueue()
      // Receipt sequence is authoritative even when user-visible timestamps tie or differ.
      await pool.query(
        "UPDATE service_runs SET created=now()-interval '1 day' WHERE id=$1",
        [second],
      )
      const claimed = await machine('claim')
      assert.equal(claimed.status, 200, await claimed.clone().text())
      assert.equal(((await claimed.json()) as any).job.id, first)
      const candidate = `kloud-demo-web-release-${first}`
      const progress = (stage: string) =>
        machine(`${first}/rollout`, { stage, candidate, previous: null })
      assert.equal((await progress('serving')).status, 409)
      for (const stage of ['prepared', 'started', 'ready'])
        assert.equal((await progress(stage)).status, 200)
      assert.equal((await progress('cutover')).status, 200)
      assert.equal((await progress('serving')).status, 200)
      assert.equal((await progress('retired')).status, 200)
      assert.equal((await progress('started')).status, 409)
      assert.equal(
        (
          await machine(`${first}/result`, {
            status: 'succeeded',
            log: 'ready',
            artifacts: { image: 'sha256:abc' },
          })
        ).status,
        200,
      )
      assert.equal(
        (await pool.query('SELECT serving,paused FROM service_release_state'))
          .rows[0].serving,
        candidate,
      )
      const next = await machine('claim')
      assert.equal(((await next.json()) as any).job.id, second)
      const nextCandidate = `kloud-demo-web-release-${second}`
      // Without a domain there is no traffic to move, so nothing is started.
      const refused = await machine(`${second}/rollout`, {
        stage: 'prepared',
        candidate: nextCandidate,
        previous: candidate,
      })
      assert.equal(refused.status, 409)
      assert.match(await refused.text(), /needs a domain/)
      await pool.query(
        "INSERT INTO service_domains(id,project,service,connector_id,config) SELECT gen_random_uuid(),'demo','web',connector_id,$2 FROM service_runs WHERE id=$1",
        [
          second,
          {
            hostname: 'demo.example.com',
            path: '/',
            port: 80,
            https: false,
            redirect: false,
            container: candidate,
          },
        ],
      )
      for (const stage of ['prepared', 'started', 'ready', 'uncertain'])
        assert.equal(
          (
            await machine(`${second}/rollout`, {
              stage,
              candidate: nextCandidate,
              previous: candidate,
            })
          ).status,
          200,
        )
      assert.equal(
        (await pool.query('SELECT paused FROM service_release_state')).rows[0]
          .paused,
        true,
      )
      await pool.query(
        "UPDATE service_rollouts SET updated=now()-interval '2 minutes' WHERE run=$1",
        [second],
      )
      const reconciliation = ((await (await machine('claim')).json()) as any)
        .job
      assert.equal(reconciliation.id, second)
      assert.equal(reconciliation.reconcile.candidate, nextCandidate)
      assert.equal(
        (
          await machine(`${second}/result`, {
            status: 'failed',
            uncertain: true,
            log: 'reconciling',
            artifacts: null,
          })
        ).status,
        200,
      )
      assert.equal(
        (
          await pool.query('SELECT status FROM service_runs WHERE id=$1', [
            second,
          ])
        ).rows[0].status,
        'running',
      )

      // From here on: cancelling.
      await pool.query(
        "UPDATE service_runs SET status='failed',finished=now() WHERE id=$1",
        [second],
      )
      await pool.query(
        'UPDATE service_release_state SET paused=false,reason=NULL',
      )
      const statusOf = async (id: string) =>
        ((await (await request('/configuration')).json()) as any).runs.find(
          (run: any) => run.id === id,
        )
      const cancel = (id: string) => request(`/runs/${id}/cancel`, 'POST', {})
      const end = (id: string, body: object) =>
        machine(`${id}/result`, { log: 'end', artifacts: null, ...body })
      const claim = async () =>
        ((await (await machine('claim')).json()) as any).job

      const waiting = await enqueue()
      assert.equal((await statusOf(waiting)).cancellable, true)
      assert.equal((await cancel(waiting)).status, 200)
      assert.equal((await statusOf(waiting)).status, 'cancelled')
      assert.equal((await cancel(waiting)).status, 409)
      assert.equal(await claim(), null)

      // An older connector cannot stop what it has begun.
      const started = await enqueue()
      const job = await claim()
      assert.equal(job.id, started)
      assert.equal(job.cancellable, true)
      assert.equal((await statusOf(started)).cancellable, false)
      assert.match(await (await cancel(started)).text(), /Update the connector/)
      await pool.query(
        "UPDATE connectors SET capabilities=capabilities||'cancel-v1'::text",
      )
      assert.equal((await statusOf(started)).cancellable, true)
      const beat = async (id: string) =>
        ((await (await machine(`${id}/heartbeat`)).json()) as any).cancel
      assert.equal(await beat(started), false)
      assert.deepEqual(await (await cancel(started)).json(), {
        cancelled: false,
        cancelling: true,
      })
      assert.equal(await beat(started), true)
      const stopping = await statusOf(started)
      assert.deepEqual(
        [stopping.status, stopping.cancelling, stopping.cancellable],
        ['running', true, false],
      )
      assert.deepEqual(await (await machine(`${started}/apply`)).json(), {
        proceed: false,
      })
      await end(started, { status: 'failed', cancelled: true })
      assert.equal((await statusOf(started)).status, 'cancelled')

      // Once the running app changes it is too late.
      const late = await enqueue()
      assert.equal((await claim()).id, late)
      assert.deepEqual(await (await machine(`${late}/apply`)).json(), {
        proceed: true,
      })
      assert.match(await (await cancel(late)).text(), /too late/)
      assert.equal(await beat(late), false)
      await end(late, { status: 'failed' })
      assert.equal((await statusOf(late)).status, 'failed')

      // It broke by itself before the server heard of it.
      const broken = await enqueue()
      await claim()
      await cancel(broken)
      await end(broken, { status: 'failed' })
      assert.equal((await statusOf(broken)).status, 'failed')

      // From here on: new variables without a new build.
      const save = async (changed: object, previous: string) => {
        const response = await request('/configuration', 'PUT', {
          config: { ...config, ...changed },
          previous,
        })
        assert.equal(response.status, 201, await response.clone().text())
        return ((await response.json()) as any).id as string
      }
      const restart = (id: string) =>
        request('/deploy', 'POST', {
          revision: id,
          request_key: randomUUID(),
          restart: true,
        })
      const possible = async () =>
        ((await (await request('/configuration')).json()) as any).restart
          ?.possible
      const variables = await save(
        { runtime: { environment: { KEY: 'new' } } },
        revision,
      )
      assert.equal(await possible(), true)
      assert.equal((await restart(revision)).status, 409)
      const restarted = await restart(variables)
      assert.equal(restarted.status, 202, await restarted.clone().text())
      const { id: again } = (await restarted.json()) as any
      assert.match(await (await restart(variables)).text(), /being deployed/)
      const restartJob = await claim()
      assert.equal(restartJob.id, again)
      assert.deepEqual(restartJob.artifacts, { image: 'sha256:abc' })
      await end(again, { status: 'failed' })
      const image = await save(
        {
          source: { type: 'image', image: 'nginx:latest' },
          runtime: { environment: { KEY: 'new' } },
        },
        variables,
      )
      assert.equal(await possible(), undefined)
      assert.equal((await restart(image)).status, 409)
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
