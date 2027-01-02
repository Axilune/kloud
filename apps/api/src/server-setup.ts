/**
 * Adding a server over SSH, one step at a time. What the person typed stays in
 * the memory of this process until they are done, and is gone after that
 * unless they ask Kloud to keep a way in.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import ssh2 from 'ssh2'
import { z } from 'zod'
import { requireUser, type Env } from './auth.js'
import { pool } from './db.js'
import { demandOperator } from './kloud-backup.js'
import { permissionTransaction } from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { allowedOrigins, digest, publicOrigin, token } from './security.js'
import {
  addKeyScript,
  connectorLog,
  defaultFolder,
  dockerCommands,
  folderSchema,
  installCommands,
  installDocker,
  installScript,
  lookScript,
  parseLook,
  removeKeyScript,
  repairScript,
  startDocker,
  uninstallScript,
  type Look,
} from './server-scripts.js'
import {
  fingerprint,
  keyKind,
  logIn,
  readHostKey,
  runScript,
  SshProblem,
  type Connection,
  type Login,
  type Root,
} from './ssh.js'
import { running } from './version.js'
import { imageTag } from '@kloud/protocol/version'

type Database = Pick<PoolClient, 'query'>
export async function migrateServerAccess(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=64')).rowCount)
    return
  await db.query(`
    -- A way in that somebody chose to keep, for repairs.
    CREATE TABLE server_access (
      connector_id uuid PRIMARY KEY REFERENCES connectors ON DELETE CASCADE,
      host text NOT NULL, port int NOT NULL, host_key text NOT NULL,
      username text NOT NULL,
      -- A key that Kloud made, or the login of a person.
      kind text NOT NULL CHECK(kind IN ('key','login')),
      public_key text, mark text, made_user boolean NOT NULL DEFAULT false,
      encrypted_login text NOT NULL,
      post_quantum boolean NOT NULL,
      created_by uuid REFERENCES users ON DELETE SET NULL,
      created timestamptz NOT NULL DEFAULT now(), used timestamptz
    );
    INSERT INTO migrations(version) VALUES(64);
  `)
}

interface Session {
  id: string
  user: string
  touched: number
  host: string
  port: number
  hostKey: Buffer
  postQuantum: boolean
  /** The address of this dashboard as that server should use it. */
  api: string
  folder: string
  login?: Login
  connection?: Connection
  root?: Root
  look?: Look
  /** Only looked up again after the folder or the rights changed. */
  installedDocker?: boolean
  connector?: {
    id: string
    name: string
    token?: string
    connected: boolean
    /** It was there before this session. */
    existing: boolean
  }
  /** It has started something on the server. */
  installing?: boolean
  kept?: 'key' | 'login'
  job?: Job
}
interface Job {
  kind: 'docker' | 'start-docker' | 'install' | 'key' | 'repair' | 'forget'
  state: 'working' | 'done' | 'failed'
  log: string
  error: string | null
  stop: AbortController
}
const sessions = new Map<string, Session>()
const idle = 15 * 60 * 1000
const refuse = (message: string, status: 400 | 409 | 410 | 422 = 409) =>
  new HTTPException(status, { message })
const problem = (error: unknown) =>
  error instanceof SshProblem ? refuse(error.message, 422) : error

const addresses = () =>
  [publicOrigin, ...allowedOrigins].filter(
    (value, index, all) =>
      all.indexOf(value) === index &&
      // On another machine, these would be that machine itself.
      (value === publicOrigin ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname)),
  )
const view = (session: Session) => {
  const { look, connector, job } = session
  const release = imageTag(running)
  return {
    id: session.id,
    host: session.host,
    port: session.port,
    fingerprint: fingerprint(session.hostKey),
    key_kind: keyKind(session.hostKey),
    post_quantum: session.postQuantum,
    username: session.login?.username ?? null,
    has_password: !!session.login?.password,
    logged_in: !!session.connection,
    root: session.root?.via ?? null,
    look: look ?? null,
    folder: session.folder,
    address: session.api.replace(/\/api$/, ''),
    addresses: addresses(),
    connector: connector
      ? {
          id: connector.id,
          name: connector.name,
          connected: connector.connected,
          existing: connector.existing,
        }
      : null,
    kept: session.kept ?? null,
    job: job
      ? { kind: job.kind, state: job.state, log: job.log, error: job.error }
      : null,
    commands: {
      docker: dockerCommands.join('\n'),
      install: installCommands({
        folder: session.folder,
        api: session.api,
        token: '<a secret for this server>',
        release,
        origin: session.api.replace(/\/api$/, ''),
      }),
    },
  }
}
export type SetupView = ReturnType<typeof view>

function own(c: Context<Env>) {
  demandOperator(c.get('user'))
  const session = sessions.get(c.req.param('id') ?? '')
  if (!session || session.user !== c.get('user').id)
    throw refuse(
      'This was open for too long, or Kloud restarted. Nothing of your login was kept. Start again.',
      410,
    )
  session.touched = Date.now()
  return session
}
const quiet = (session: Session) => {
  if (session.job?.state === 'working')
    throw refuse('Something is still running on the server')
}
function asRoot(session: Session) {
  if (!session.connection || !session.root || !session.look)
    throw refuse('Log in first')
  return { connection: session.connection, root: session.root }
}
function attach(session: Session, connection: Connection) {
  const before = session.connection
  session.connection = connection
  session.postQuantum = connection.postQuantum
  before?.client.end()
  connection.client.on('close', () => {
    if (session.connection === connection) session.connection = undefined
  })
  // A lost connection is reported by whatever uses it next.
  connection.client.on('error', () => {})
}
async function look(session: Session) {
  const { connection, root } = session
  if (!connection) throw refuse('Log in first')
  const { out, code, err } = await runScript(
    connection,
    lookScript(session.folder, session.api),
    { root: root ?? { via: 'none' }, timeout: 45000 },
  )
  if (!out.includes('uid='))
    throw new SshProblem(
      'failed',
      `The server did not run a simple script (${code}). ${err.trim().slice(0, 200)}`.trim(),
    )
  session.look = parseLook(out)
}
/** Runs on, also when the person closes the page. They ask how far it is. */
function begin(
  session: Session,
  kind: Job['kind'],
  work: (job: Job, say: (text: string) => void) => Promise<void>,
) {
  quiet(session)
  const job: Job = {
    kind,
    state: 'working',
    log: '',
    error: null,
    stop: new AbortController(),
  }
  session.job = job
  const hidden = [
    session.login?.password,
    session.login?.passphrase,
    session.root?.password,
  ]
  const say = (text: string) => {
    for (const secret of [...hidden, session.connector?.token])
      if (secret && secret.length > 3) text = text.split(secret).join('***')
    // Colors and progress bars only make sense in a terminal.
    job.log = // eslint-disable-next-line no-control-regex
      (
        job.log +
        text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n')
      ).slice(-60000)
  }
  void work(job, say)
    .then(() => (job.state = 'done'))
    .catch((error: Error) => {
      job.error = job.stop.signal.aborted ? 'Stopped' : error.message
      job.state = 'failed'
    })
    .finally(() => (session.touched = Date.now()))
}
async function script(
  session: Session,
  job: Job,
  say: (text: string) => void,
  text: string,
  failed: string,
  minutes = 10,
) {
  const result = await runScript(asRoot(session).connection, text, {
    root: session.root,
    timeout: minutes * 60000,
    signal: job.stop.signal,
    onText: say,
  })
  if (result.code) throw new Error(failed)
  return result.out
}
const close = (session: Session) => {
  session.connection?.client.end()
  session.connection = undefined
  session.login = undefined
  session.root = undefined
  sessions.delete(session.id)
}
/** Takes back what was begun, and says what is still on the server. */
async function cancel(session: Session) {
  const left: string[] = []
  const { connector, job } = session
  job?.stop.abort()
  if (connector && !connector.existing && !connector.connected) {
    if (session.installing)
      try {
        const { out } = await runScript(
          asRoot(session).connection,
          uninstallScript(session.folder),
          { root: session.root, timeout: 90000 },
        )
        if (/^kept$/m.test(out))
          left.push(`The folder ${session.folder}, because it has files in it.`)
      } catch {
        left.push(
          `The connector in ${session.folder}, because Kloud could not reach the server again. It has no access any more.`,
        )
      }
    await pool.query('DELETE FROM connectors WHERE id=$1 AND seen IS NULL', [
      connector.id,
    ])
    // It connected at the last moment.
    await pool.query('UPDATE connectors SET revoked=true WHERE id=$1', [
      connector.id,
    ])
  }
  if (session.installedDocker) left.push('Docker, which you let Kloud install.')
  close(session)
  return left
}
setInterval(() => {
  for (const session of sessions.values())
    if (Date.now() - session.touched > idle && session.job?.state !== 'working')
      void cancel(session).catch(() => close(session))
}, 30000).unref()

const uuid = z.string().uuid()
const host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9._:-]+$/, 'Enter a name or an IP address')
  .refine((value) => !value.startsWith('-'), 'Enter a name or an IP address')
const port = z.number().int().min(1).max(65535)
const secret = z
  .string()
  .max(1000)
  .refine((value) => !/[\r\n\0]/.test(value), 'A password is one line')

export const serverSetup = new Hono<Env>()
serverSetup.use('/server-setups', requireUser)
serverSetup.use('/server-setups/*', requireUser)
serverSetup.use('/connectors/:id/ssh', requireUser)

async function access(connector: string) {
  return (
    await pool.query(
      `SELECT a.*,c.name FROM server_access a JOIN connectors c ON c.id=a.connector_id WHERE a.connector_id=$1 AND NOT c.revoked`,
      [connector],
    )
  ).rows[0]
}
function open(
  c: Context<Env>,
  values: Omit<Session, 'id' | 'user' | 'touched' | 'api' | 'folder'>,
) {
  if (sessions.size >= 20)
    throw refuse('Too many servers are being added at once. Try again later.')
  const session: Session = {
    id: randomUUID(),
    user: c.get('user').id,
    touched: Date.now(),
    api: `${publicOrigin}/api`,
    folder: defaultFolder,
    ...values,
  }
  sessions.set(session.id, session)
  return session
}
const existing = async (id: string) => {
  const { rows } = await pool.query(
    'SELECT id,name FROM connectors WHERE id=$1 AND NOT revoked',
    [id],
  )
  if (!rows.length) throw new HTTPException(404)
  return { id, name: rows[0].name as string, connected: true, existing: true }
}

/** Asks the server who it is, before anything secret is sent to it. */
serverSetup.post('/server-setups', async (c) => {
  demandOperator(c.get('user'))
  const body = z
    .object({
      host,
      port: port.default(22),
      // To get a way into a server that Kloud knows already.
      connector_id: uuid.optional(),
    })
    .strict()
    .parse(await c.req.json())
  const connector = body.connector_id
    ? await existing(body.connector_id)
    : undefined
  try {
    const at = { host: body.host, port: body.port }
    const { hostKey, postQuantum } = await readHostKey(at)
    return c.json(
      view(open(c, { ...at, hostKey, postQuantum, connector })),
      201,
    )
  } catch (error) {
    throw problem(error)
  }
})
/** Uses the way in that was kept for this server. */
serverSetup.post('/server-setups/known', async (c) => {
  demandOperator(c.get('user'))
  const { connector_id } = z
    .object({ connector_id: uuid })
    .strict()
    .parse(await c.req.json())
  const row = await access(connector_id)
  if (!row) throw new HTTPException(404)
  const { login, root } = unseal(row.encrypted_login) as {
    login: Login
    root: Root
  }
  const hostKey = Buffer.from(row.host_key, 'base64')
  try {
    const connection = await logIn(row, login, hostKey)
    const session = open(c, {
      host: row.host,
      port: row.port,
      hostKey,
      postQuantum: connection.postQuantum,
      login,
      root,
      connection,
      connector: await existing(connector_id),
      kept: row.kind,
    })
    try {
      await look(session)
    } catch (error) {
      close(session)
      throw error
    }
    await pool.query(
      'UPDATE server_access SET used=now(),post_quantum=$2 WHERE connector_id=$1',
      [connector_id, connection.postQuantum],
    )
    return c.json(view(session), 201)
  } catch (error) {
    throw problem(error)
  }
})
serverSetup.get('/server-setups/:id', (c) => c.json(view(own(c))))

serverSetup.post('/server-setups/:id/login', async (c) => {
  const session = own(c)
  quiet(session)
  const body = z
    .object({
      // What the person saw and agreed to.
      fingerprint: z.string().max(100),
      username: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[^\s\p{C}]+$/u, 'Enter a username without spaces'),
      password: secret.optional(),
      private_key: z.string().max(20000).optional(),
      passphrase: secret.optional(),
    })
    .strict()
    .refine(
      (value) => value.password || value.private_key,
      'Enter a password or a private key',
    )
    .parse(await c.req.json())
  if (body.fingerprint !== fingerprint(session.hostKey))
    throw refuse('Confirm the fingerprint of the server first')
  const login: Login = {
    username: body.username,
    ...(body.private_key
      ? {
          privateKey: body.private_key.trim() + '\n',
          ...(body.passphrase ? { passphrase: body.passphrase } : {}),
        }
      : { password: body.password }),
  }
  try {
    const connection = await logIn(session, login, session.hostKey)
    Object.assign(session, { login, root: undefined })
    attach(session, connection)
    await look(session)
    if (session.look!.is_root) session.root = { via: 'none' }
    else if (session.look!.sudo_free) {
      session.root = { via: 'sudo' }
      await look(session)
    }
    return c.json(view(session))
  } catch (error) {
    throw problem(error)
  }
})
serverSetup.post('/server-setups/:id/root', async (c) => {
  const session = own(c)
  quiet(session)
  const body = z
    .object({
      via: z.enum(['sudo', 'su']),
      // Left out where it is the password of the login.
      password: secret.optional(),
    })
    .strict()
    .parse(await c.req.json())
  const password = body.password ?? session.login?.password
  if (!session.connection) throw refuse('Log in first')
  if (!password) throw refuse('Enter the password', 400)
  const root: Root = { via: body.via, password }
  try {
    const { out } = await runScript(session.connection, 'id -u', {
      root,
      timeout: 20000,
    })
    if (out.trim() !== '0')
      throw new SshProblem('root-denied', 'This did not give root rights.')
    session.root = root
    await look(session)
    return c.json(view(session))
  } catch (error) {
    throw problem(error)
  }
})
/** Looks again, for another folder or after the person changed something. */
serverSetup.post('/server-setups/:id/look', async (c) => {
  const session = own(c)
  quiet(session)
  const body = z
    .object({
      folder: folderSchema.optional(),
      address: z
        .string()
        .max(300)
        .refine((value) => addresses().includes(value))
        .optional(),
      // A newer OpenSSH only shows in a new connection.
      reconnect: z.boolean().optional(),
    })
    .strict()
    .parse(await c.req.json())
  if (session.installing && body.folder && body.folder !== session.folder)
    throw refuse('Cancel first to use another folder')
  if (body.folder) session.folder = body.folder
  if (body.address) session.api = `${body.address}/api`
  try {
    if (body.reconnect) {
      if (!session.login) throw refuse('Log in first')
      attach(session, await logIn(session, session.login, session.hostKey))
    }
    await look(session)
    return c.json(view(session))
  } catch (error) {
    throw problem(error)
  }
})
serverSetup.post('/server-setups/:id/docker', async (c) => {
  const session = own(c)
  asRoot(session)
  const { docker } = session.look!
  if (docker.version) throw refuse('Docker runs already')
  if (!docker.installed && !docker.can_install)
    throw refuse('Install Docker on this system yourself, then look again')
  begin(
    session,
    docker.installed ? 'start-docker' : 'docker',
    async (job, say) => {
      if (!docker.installed) session.installedDocker = true
      try {
        await script(
          session,
          job,
          say,
          docker.installed ? startDocker : installDocker,
          docker.installed
            ? 'Docker did not start.'
            : 'The installer of Docker stopped with an error. Its last messages are below.',
          15,
        )
      } finally {
        // Also after a failure, to offer what is left to do.
        await look(session).catch(() => {})
      }
      if (!session.look!.docker.version)
        throw new Error('Docker was installed, but does not run.')
    },
  )
  return c.json(view(session), 202)
})
serverSetup.post('/server-setups/:id/install', async (c) => {
  const session = own(c)
  const { name } = z
    .object({ name: z.string().trim().min(1).max(100) })
    .strict()
    .parse(await c.req.json())
  asRoot(session)
  quiet(session)
  const found = session.look!
  if (session.connector?.connected) throw refuse('It is connected already')
  if (!found.docker.version || !found.docker.compose_ok)
    throw refuse('This needs Docker with Docker Compose 2.23.1 or newer')
  if (found.connector && !session.installing)
    throw refuse(`A connector runs in ${found.connector} already`)
  const compose = await readFile(
    new URL('../../../compose.connector.yaml', import.meta.url),
    'utf8',
  )
  const user = c.get('user')
  begin(session, 'install', async (job, say) => {
    if (session.connector)
      await pool.query('UPDATE connectors SET name=$2 WHERE id=$1', [
        session.connector.id,
        name,
      ])
    else {
      const id = randomUUID(),
        value = token()
      await permissionTransaction(user, async (db, actor) => {
        demandOperator(actor)
        await db.query(
          'INSERT INTO connectors(id,name,token) VALUES($1,$2,$3)',
          [id, name, digest(value)],
        )
      })
      session.connector = {
        id,
        name,
        token: value,
        connected: false,
        existing: false,
      }
    }
    const { connector } = session
    connector.name = name
    session.installing = true
    await script(
      session,
      job,
      say,
      installScript({
        folder: session.folder,
        api: session.api,
        token: connector.token!,
        release: imageTag(running),
        compose,
        origin: '',
      }),
      'The connector did not start.',
      15,
    )
    say('Waiting for the connector to reach Kloud\n')
    const end = Date.now() + 2 * 60000
    for (;;) {
      const { rows } = await pool.query(
        'SELECT seen FROM connectors WHERE id=$1',
        [connector.id],
      )
      if (rows[0]?.seen) break
      if (job.stop.signal.aborted) throw new Error('Stopped')
      if (Date.now() > end) {
        await script(session, job, say, connectorLog(session.folder), '').catch(
          () => {},
        )
        throw new Error(
          `The connector runs, but does not reach ${session.api}. Its last messages are below.`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
    connector.connected = true
    delete connector.token
    say('Connected\n')
  })
  return c.json(view(session), 202)
})

async function save(
  session: Session,
  user: string,
  values: {
    kind: 'key' | 'login'
    login: Login
    root: Root
    publicKey?: string
    mark?: string
    made?: boolean
    postQuantum: boolean
  },
) {
  await pool.query(
    `INSERT INTO server_access(connector_id,host,port,host_key,username,kind,public_key,mark,made_user,encrypted_login,post_quantum,created_by,used)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
     ON CONFLICT(connector_id) DO UPDATE SET host=$2,port=$3,host_key=$4,username=$5,kind=$6,public_key=$7,mark=$8,made_user=$9,encrypted_login=$10,post_quantum=$11,created_by=$12,created=now(),used=now()`,
    [
      session.connector!.id,
      session.host,
      session.port,
      session.hostKey.toString('base64'),
      values.login.username,
      values.kind,
      values.publicKey ?? null,
      values.mark ?? null,
      !!values.made,
      seal({ login: values.login, root: values.root }),
      values.postQuantum,
      user,
    ],
  )
  session.kept = values.kind
}
/** Keeps a way in: a key that Kloud makes, or the login that was used. */
serverSetup.post('/server-setups/:id/keep', async (c) => {
  const session = own(c)
  const { how } = z
    .object({ how: z.enum(['key', 'login']) })
    .strict()
    .parse(await c.req.json())
  const { root } = asRoot(session)
  quiet(session)
  if (!session.connector?.connected) throw refuse('Add the server first')
  if (session.connector.existing && !session.look!.connector)
    throw refuse('There is no connector of Kloud on this server')
  const user = c.get('user').id
  const before = await access(session.connector.id)
  if (how === 'login') {
    if (before?.kind === 'key')
      throw refuse('Remove the key of Kloud from the server first')
    await save(session, user, {
      kind: 'login',
      login: session.login!,
      root,
      postQuantum: session.postQuantum,
    })
    return c.json(view(session))
  }
  begin(session, 'key', async (job, say) => {
    const mark = `kloud-${randomUUID()}`
    const pair = ssh2.utils.generateKeyPairSync('ed25519', { comment: mark })
    const publicKey = pair.public.trim().split(' ').slice(0, 2).join(' ')
    say('Adding the key\n')
    const out = await script(
      session,
      job,
      say,
      // Kloud only runs commands with it, so it cannot open tunnels.
      addKeyScript(`restrict ${publicKey} ${mark}`, mark),
      'The key could not be added.',
      2,
    )
    const made = /^made-user$/m.test(out)
    const name = /^user=(\S+)$/m.exec(out)?.[1] ?? 'root'
    const login = { username: name, privateKey: pair.private }
    const next: Root = { via: name === 'root' ? 'none' : 'sudo' }
    try {
      say('Trying to log in with it\n')
      const connection = await logIn(session, login, session.hostKey)
      try {
        const { out } = await runScript(connection, 'id -u', { root: next })
        if (out.trim() !== '0') throw new Error('The key does not give root.')
      } finally {
        connection.client.end()
      }
      await save(session, user, {
        kind: 'key',
        login,
        root: next,
        publicKey,
        mark,
        made: made || (before?.made_user && before.username === name),
        postQuantum: connection.postQuantum,
      })
    } catch (error) {
      await script(
        session,
        job,
        say,
        removeKeyScript(mark, name, made),
        '',
        1,
      ).catch(() => {})
      throw new Error(
        `The server does not let Kloud log in with the key, so it was taken out again. ${(error as Error).message}`,
      )
    }
    // The one from before is not needed any more.
    if (before?.kind === 'key')
      await script(
        session,
        job,
        say,
        removeKeyScript(before.mark, before.username, false),
        'The old key could not be removed from the server.',
        1,
      )
    say('Done\n')
  })
  return c.json(view(session), 202)
})
serverSetup.post('/server-setups/:id/repair', async (c) => {
  const session = own(c)
  asRoot(session)
  begin(session, 'repair', async (job, say) => {
    await script(
      session,
      job,
      say,
      repairScript,
      'The connector did not start.',
      15,
    )
  })
  return c.json(view(session), 202)
})
/** Takes the key out of the server, and then out of Kloud. */
serverSetup.post('/server-setups/:id/forget', async (c) => {
  const session = own(c)
  asRoot(session)
  const row = session.connector && (await access(session.connector.id))
  if (!row) throw new HTTPException(404)
  begin(session, 'forget', async (job, say) => {
    if (row.kind === 'key')
      await script(
        session,
        job,
        say,
        removeKeyScript(row.mark, row.username, row.made_user),
        'The key could not be removed from the server.',
        2,
      )
    await pool.query('DELETE FROM server_access WHERE connector_id=$1', [
      row.connector_id,
    ])
    session.kept = undefined
  })
  return c.json(view(session), 202)
})
/** Ends it at any step. The login is gone afterwards. */
serverSetup.delete('/server-setups/:id', async (c) => {
  demandOperator(c.get('user'))
  const session = sessions.get(c.req.param('id'))
  if (!session || session.user !== c.get('user').id) return c.json({ left: [] })
  return c.json({ left: await cancel(session) })
})

serverSetup.get('/connectors/:id/ssh', async (c) => {
  demandOperator(c.get('user'))
  const row = await access(uuid.parse(c.req.param('id')))
  return c.json({
    access: row
      ? {
          host: row.host,
          port: row.port,
          username: row.username,
          kind: row.kind,
          fingerprint: fingerprint(Buffer.from(row.host_key, 'base64')),
          public_key: row.public_key && `${row.public_key} ${row.mark}`,
          made_user: row.made_user,
          post_quantum: row.post_quantum,
          created: row.created,
          used: row.used,
        }
      : null,
  })
})
/** For a server that cannot be reached any more. */
serverSetup.delete('/connectors/:id/ssh', async (c) => {
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandOperator(actor)
    await db.query('DELETE FROM server_access WHERE connector_id=$1', [
      uuid.parse(c.req.param('id')),
    ])
  })
  return c.json({ removed: true })
})
