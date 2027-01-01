import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import type { Prover } from './wildcards.js'

const certificateFor = async (name: string) => {
  const folder = await mkdtemp(join(tmpdir(), 'kloud-'))
  try {
    execFileSync(
      'openssl',
      `req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 90 -subj /CN=test -addext subjectAltName=DNS:${name} -keyout key.pem -out cert.pem`.split(
        ' ',
      ),
      {
        cwd: folder,
        stdio: 'ignore',
        env: { ...process.env, MSYS_NO_PATHCONV: '1' },
      },
    )
    return {
      certificate: await readFile(join(folder, 'cert.pem'), 'utf8'),
      private_key: await readFile(join(folder, 'key.pem'), 'utf8'),
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

test(
  'names below a wildcard share its certificate and never get their own',
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
    const schema = `wild_${randomUUID().replaceAll('-', '')}`
    await db.query(`CREATE SCHEMA ${schema}`)
    const url = new URL(process.env.TEST_DATABASE_URL!)
    url.searchParams.set('options', `-c search_path=${schema}`)
    process.env.DATABASE_URL = url.href
    process.env.PLATFORM_ENCRYPTION_KEY = 'a'.repeat(64)
    process.env.DNS_ENCRYPTION_KEY = 'b'.repeat(64)
    const { pool } = await import('./db.js'),
      { migrate } = await import('./migrate.js'),
      { app } = await import('./app.js'),
      { renewWildcards } = await import('./wildcards.js'),
      { encryptDnsToken } = await import('./dns-provider.js'),
      { token, digest, publicOrigin } = await import('./security.js')
    const ids = { owner: randomUUID(), friend: randomUUID() }
    const sessions = { owner: token(), friend: token() }
    const secrets = { cloud: token(), home: token() }
    const call = async (
      who: keyof typeof ids,
      path: string,
      method = 'GET',
      body?: unknown,
    ) => {
      const response = await app.request(path, {
        method,
        headers: {
          origin: publicOrigin,
          cookie: `session=${sessions[who]}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      return {
        status: response.status,
        body:
          text.startsWith('{') || text.startsWith('[')
            ? JSON.parse(text)
            : text,
      }
    }
    const machine = async (
      server: keyof typeof secrets,
      path: string,
      body: unknown,
    ) => {
      const response = await app.request(`/connectors/platform/${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secrets[server]}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      return {
        status: response.status,
        body: (await response.json().catch(() => null)) as any,
      }
    }
    const report = { applied: null, error: null }
    try {
      await migrate()
      for (const who of ['owner', 'friend'] as const) {
        await pool.query(
          'INSERT INTO users(id,username,admin) VALUES($1,$2,$3)',
          [ids[who], who, who === 'owner'],
        )
        await pool.query(
          "INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,now()+interval '1 hour')",
          [digest(sessions[who]), ids[who]],
        )
      }
      const cloud = randomUUID(),
        home = randomUUID(),
        space = randomUUID()
      for (const [id, name] of [
        [cloud, 'cloud'],
        [home, 'home'],
      ] as const)
        await pool.query(
          "INSERT INTO connectors(id,name,token,seen,docker_seen,capabilities) VALUES($1,$2,$3,now(),now(),ARRAY['proxy','static-v1','certificates-v1','restricted-v1','wildcards-v1'])",
          [id, name, digest(secrets[name])],
        )
      const limits = {
        trusted: true,
        all_servers: true,
      }
      const made = await call('owner', '/spaces', 'POST', {
        name: 'Friend',
        limits,
      })
      const friends = made.body.id ?? space
      await call('owner', `/spaces/${friends}/members`, 'POST', {
        person: 'friend',
      })
      for (const [slug, place] of [
        ['mine', null],
        ['theirs', friends],
      ]) {
        await pool.query(
          'INSERT INTO projects(slug,name,space) VALUES($1,$1,$2)',
          [slug, place],
        )
        await pool.query(
          "INSERT INTO services(project_slug,slug,name,type) VALUES($1,'web','Web','application')",
          [slug],
        )
        for (const connector of [cloud, home])
          await pool.query(
            'INSERT INTO inventory(connector_id,container_id,data) VALUES($1,$2,$3)',
            [
              connector,
              `${slug}-${connector}`,
              {
                id: `${slug}-${connector}`,
                name: `kloud-${slug}-web`,
                image: 'x',
                state: 'running',
                project: slug,
                application: 'web',
                ports: [],
              },
            ],
          )
      }
      await pool.query(
        "INSERT INTO memberships(user_id,project_slug,role) VALUES($1,'theirs','admin') ON CONFLICT DO NOTHING",
        [ids.friend],
      )
      const provider = randomUUID(),
        zone = randomUUID()
      await pool.query(
        "INSERT INTO dns_providers(id,name,encrypted_token) VALUES($1,'cf',$2)",
        [provider, encryptDnsToken('x')],
      )
      await pool.query(
        "INSERT INTO dns_zones(id,provider_id,external_id,name) VALUES($1,$2,'z','example.com')",
        [zone, provider],
      )
      const domain = (
        hostname: string,
        connector: string,
        project: string,
      ) => ({
        connector_id: connector,
        config: {
          hostname,
          path: '/',
          port: 80,
          container: `kloud-${project}-web`,
          https: true,
          redirect: true,
        },
      })
      const add = (
        who: 'owner' | 'friend',
        project: string,
        name: string,
        on = cloud,
      ) =>
        call(
          who,
          `/projects/${project}/services/web/domains`,
          'POST',
          domain(name, on, project),
        )

      const wildcard = randomUUID()
      // Added by hand, so that nothing asks Let's Encrypt in this test.
      await pool.query(
        "INSERT INTO wildcard_domains(id,name,connector_id,zone_id,next_try) VALUES($1,'apps.example.com',$2,$3,now()+interval '1 day')",
        [wildcard, cloud, zone],
      )
      assert.equal(
        (await add('owner', 'mine', 'abc.apps.example.com')).status,
        201,
      )
      // Visitors of these names arrive at one server only.
      assert.equal(
        (await add('owner', 'mine', 'def.apps.example.com', home)).status,
        409,
      )
      // Without a certificate the server waits, and is told not to get one.
      let state = (await machine('cloud', 'proxy', report)).body
      assert.deepEqual(state.held, ['abc.apps.example.com'])
      assert.deepEqual(state.uploaded, [])

      assert.equal(
        (
          await call(
            'owner',
            `/wildcards/${wildcard}/certificate`,
            'PUT',
            await certificateFor('*.other.example.com'),
          )
        ).status,
        400,
      )
      assert.equal(
        (
          await call(
            'owner',
            `/wildcards/${wildcard}/certificate`,
            'PUT',
            await certificateFor('*.apps.example.com'),
          )
        ).status,
        200,
      )
      state = (await machine('cloud', 'proxy', report)).body
      assert.equal(state.uploaded[0].hostname, 'abc.apps.example.com')
      const files = await machine('cloud', 'certificate', {
        hostname: 'abc.apps.example.com',
      })
      assert.match(files.body.private_key, /PRIVATE KEY/)
      // Another server, or a name without a route, gets no key.
      assert.equal(
        (
          await machine('home', 'certificate', {
            hostname: 'abc.apps.example.com',
          })
        ).status,
        404,
      )
      assert.equal(
        (
          await machine('cloud', 'certificate', {
            hostname: 'zzz.apps.example.com',
          })
        ).status,
        404,
      )
      const seen = await call('owner', '/wildcards')
      assert.equal(seen.body.wildcards[0].used, 1)
      assert.doesNotMatch(JSON.stringify(seen.body), /PRIVATE|encrypted/)

      // Spaces only get what was shared, even a trusted one.
      assert.deepEqual(
        (await call('friend', `/wildcard-names?space=${friends}`)).body,
        [],
      )
      assert.equal((await call('friend', '/wildcards')).status, 403)
      assert.equal(
        (await add('friend', 'theirs', 'fff.apps.example.com')).status,
        403,
      )
      await call('owner', `/wildcards/${wildcard}/spaces`, 'PUT', {
        spaces: [friends],
      })
      assert.equal(
        (await call('friend', '/wildcard-names?project=theirs')).body[0].name,
        'apps.example.com',
      )
      assert.equal(
        (await add('friend', 'theirs', 'fff.apps.example.com')).status,
        201,
      )
      assert.equal(
        (await add('friend', 'theirs', 'abc.apps.example.com')).status,
        409,
      )
      assert.equal(
        (await add('friend', 'theirs', 'a.b.apps.example.com')).status,
        403,
      )

      // Removing it would make the server ask for public ones.
      assert.equal(
        (await call('owner', `/wildcards/${wildcard}`, 'DELETE')).status,
        409,
      )

      // With a real ACME server: Pebble, and its DNS server for tests.
      const dns = process.env.KLOUD_LIVE_ACME
      if (dns) {
        let proofs = 0
        const prove: Prover = async (_, name, value) => {
          const set = (path: string, body: object) =>
            fetch(`${dns}/${path}`, {
              method: 'POST',
              body: JSON.stringify(body),
            })
          await set('set-txt', { host: `${name}.`, value })
          proofs++
          return async () => void (await set('clear-txt', { host: `${name}.` }))
        }
        assert.equal(
          (
            await pool.query(
              'UPDATE wildcard_domains SET uploaded=false,certificate=NULL,encrypted_key=NULL,fingerprint=NULL,expires=NULL,next_try=now() WHERE id=$1',
              [wildcard],
            )
          ).rowCount,
          1,
        )
        await renewWildcards(prove)
        const first = (await pool.query('SELECT * FROM wildcard_domains'))
          .rows[0]
        assert.equal(first.error, null)
        const leaf = new X509Certificate(first.certificate)
        assert.equal(leaf.subjectAltName, 'DNS:*.apps.example.com')
        assert.ok(leaf.checkHost('abc.apps.example.com'))
        // Nothing to do until it is due.
        await renewWildcards(prove)
        const made = async () =>
          (await pool.query('SELECT fingerprint FROM wildcard_domains')).rows[0]
            .fingerprint
        assert.equal(await made(), first.fingerprint)
        await pool.query(
          "UPDATE wildcard_domains SET next_try=now(),issued=expires-interval '100 years'",
        )
        await renewWildcards(prove)
        assert.notEqual(await made(), first.fingerprint)
        // Without the record nothing is issued, and it says why.
        await pool.query(
          "INSERT INTO wildcard_domains(id,name,connector_id,zone_id) VALUES(gen_random_uuid(),'other.example.com',$1,$2)",
          [cloud, zone],
        )
        await renewWildcards(async () => async () => {})
        const failed = (
          await pool.query(
            "SELECT error,certificate,next_try>now() AS later FROM wildcard_domains WHERE name='other.example.com'",
          )
        ).rows[0]
        assert.match(failed.error, /did not find the record/)
        assert.equal(failed.certificate, null)
        assert.ok(proofs >= 1)
        assert.ok(failed.later)
      }
    } finally {
      await pool.end()
      await db.query(`DROP SCHEMA ${schema} CASCADE`)
      await db.end()
    }
  },
)
