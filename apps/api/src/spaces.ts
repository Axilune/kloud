/**
 * Room for a friend on this Kloud: their own projects, with limits, and
 * without any role in the organization that would show them other projects.
 */
import { nameOf } from './account-names.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { shareDomains } from './domain-sharing.js'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { slug } from '@kloud/protocol'
import { spaceLimitsSchema, type SpaceLimits } from '@kloud/protocol/spaces'
import {
  accountTable,
  inviteAccount,
  renewInvitation,
} from './account-invitations.js'
import { requireUser, type Env, type User } from './auth.js'
import { pool } from './db.js'
import { accountsEnabled } from './global-accounts.js'
import {
  currentOrganization,
  organizationBrowserQuery,
} from './organization-context.js'
import {
  demandServer,
  hasServer,
  permissionTransaction,
} from './permissions.js'
import { applied } from './space-limits.js'
import { invitationOrigin, digest, token } from './security.js'

export async function migrateSpaces(db: PoolClient) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=41')).rowCount
  )
    return
  await db.query(`
    CREATE TABLE spaces (
      id uuid PRIMARY KEY, name text NOT NULL, limits jsonb NOT NULL,
      created timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE space_members (
      space uuid NOT NULL REFERENCES spaces ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      PRIMARY KEY(space,user_id)
    );
    -- Projects without a space belong to whoever runs this Kloud.
    ALTER TABLE projects ADD COLUMN space uuid REFERENCES spaces;
    CREATE INDEX projects_space ON projects(space);
    CREATE TABLE space_usage (
      project text NOT NULL REFERENCES projects ON DELETE CASCADE,
      name text NOT NULL, memory_mb integer NOT NULL, cpus numeric NOT NULL,
      PRIMARY KEY(project,name)
    );
    -- Apps whose domains the proxy left out, as project/service.
    ALTER TABLE proxy_status ADD COLUMN skipped jsonb NOT NULL DEFAULT '[]';
    INSERT INTO migrations(version) VALUES(41);
  `)
}

type Database = Pick<PoolClient, 'query'>
const uuid = z.string().uuid()
const notFound = () => new HTTPException(404, { message: 'Space not found' })

/** Spaces this person may create things in. */
export async function memberSpaces(db: Database, user: User) {
  return applied(
    db,
    (
      await db.query<{ id: string; name: string; limits: SpaceLimits }>(
        `SELECT id,name,limits FROM spaces s WHERE $1::boolean
         OR EXISTS(SELECT 1 FROM space_members m WHERE m.space=s.id AND m.user_id=$2) ORDER BY name,id`,
        [hasServer(user, 'projects.manage'), user.id],
      )
    ).rows,
  )
}

/**
 * Makes a project, in a space or in the organization. Docker names come from
 * the project and service names, so a project in a space gets a part that
 * nobody can choose; it can never take over the containers of another one.
 */
export async function createProject(
  db: PoolClient,
  actor: User,
  input: {
    slug: string
    name: string
    space?: string
    standalone?: boolean
    /** The name that was made for it a moment ago. */
    exact?: string
  },
) {
  let project = input.slug
  if (input.space) {
    if (
      !(await memberSpaces(db, actor)).some((space) => space.id === input.space)
    )
      throw notFound()
    project =
      input.exact ??
      `${input.slug.slice(0, 40).replace(/-+$/, '')}-${randomBytes(5).toString('hex')}`
  } else {
    demandServer(actor, 'projects.create')
    // A project may already use the name, so later ones get a number.
    const used = new Set(
      (
        await db.query(
          // Containers of an app that moved still use the name of its old one.
          'SELECT slug FROM projects UNION SELECT runtime_project FROM services WHERE runtime_project IS NOT NULL UNION SELECT runtime_project FROM database_resources WHERE runtime_project IS NOT NULL',
        )
      ).rows.map((row) => row.slug as string),
    )
    if (input.exact && !used.has(input.exact)) project = input.exact
    for (let n = 2; used.has(project); n++) {
      if (n > 999)
        throw new HTTPException(409, { message: 'Choose another name.' })
      project = `${input.slug.slice(0, 90).replace(/-+$/, '')}-${n}`
    }
  }
  await db.query(
    'INSERT INTO projects(slug,name,standalone,space) VALUES($1,$2,$3,$4)',
    [project, input.name, input.standalone ?? false, input.space ?? null],
  )
  await db.query(
    `INSERT INTO memberships(user_id,project_slug,role)
     SELECT user_id,$1,'admin' FROM space_members WHERE space=$2 UNION SELECT $3::uuid,$1,'admin' WHERE $2::uuid IS NULL`,
    [project, input.space ?? null, actor.id],
  )
  await shareDomains(db, project)
  return project
}

export const spaces = new Hono<Env>()
spaces.use('/spaces', requireUser)
spaces.use('/spaces/*', requireUser)

spaces.get('/spaces', async (c) => {
  const user = c.get('user')
  const manage = hasServer(user, 'projects.manage')
  // Others in a space see names, but no email addresses.
  const sees = manage || hasServer(user, 'users.manage')
  const list = await memberSpaces(pool, user)
  const ids = list.map((space) => space.id)
  const [servers, usage, members, projects] = await Promise.all([
    pool.query('SELECT id,name FROM connectors WHERE NOT revoked'),
    pool.query(
      `SELECT p.space,sum(u.memory_mb)::int AS memory_mb,sum(u.cpus)::float8 AS cpus
       FROM space_usage u JOIN projects p ON p.slug=u.project WHERE p.space=ANY($1) GROUP BY p.space`,
      [ids],
    ),
    pool.query(
      `SELECT m.space,u.id,${nameOf('u.id')} AS name,${sees ? (accountsEnabled() ? 'COALESCE(g.account_email,g.username)' : 'u.username') : 'NULL'} AS login,${accountsEnabled() ? 'u.invitation_pending' : 'u.password_hash IS NULL'} AS pending,u.disabled FROM space_members m JOIN users u ON u.id=m.user_id
       ${accountsEnabled() ? `JOIN ${accountTable('users')} g ON g.id=u.id` : ''} WHERE m.space=ANY($1) ORDER BY lower(${nameOf('u.id')}),u.id`,
      [ids],
    ),
    pool.query(
      'SELECT space,slug,name FROM projects WHERE space=ANY($1) ORDER BY name',
      [ids],
    ),
  ])
  const own = <T extends { space: string }>(rows: T[], id: string) =>
    rows.filter((row) => row.space === id).map(({ space: _, ...row }) => row)
  return c.json({
    can_manage: manage,
    spaces: list.map((space) => ({
      ...space,
      // Only the names of servers that the space may use.
      servers: servers.rows.filter((row) =>
        space.limits.servers.includes(row.id),
      ),
      used: own(usage.rows, space.id)[0] ?? { memory_mb: 0, cpus: 0 },
      members: own(members.rows, space.id),
      projects: own(projects.rows, space.id),
    })),
  })
})

const spaceBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    limits: spaceLimitsSchema,
  })
  .strict()
/** Managing a server means reading everything on it, so few may hand it out. */
function demandFullAdmin(actor: User) {
  if (!actor.admin)
    throw new HTTPException(403, {
      message:
        'Only an Organization Administrator can choose who manages servers',
    })
}
async function demandMayChange(db: Database, actor: User, space: string) {
  const found = await db.query(
    "SELECT 1 FROM spaces WHERE id=$1 AND (limits->>'admin')::boolean",
    [space],
  )
  if (found.rowCount) demandFullAdmin(actor)
}
async function demandServers(db: Database, limits: SpaceLimits) {
  if (limits.all_servers) return
  if (limits.trusted && !limits.servers.length)
    throw new HTTPException(400, {
      message: 'Choose at least one server',
    })
  const found = await db.query(
    'SELECT 1 FROM connectors WHERE id=ANY($1::uuid[]) AND NOT revoked',
    [limits.servers],
  )
  if (found.rowCount !== new Set(limits.servers).size)
    throw new HTTPException(400, { message: 'Choose active servers' })
}
spaces.post('/spaces', async (c) => {
  const body = spaceBody.parse(await c.req.json())
  const id = randomUUID()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'projects.manage')
    if (body.limits.admin) demandFullAdmin(actor)
    await demandServers(db, body.limits)
    await db.query('INSERT INTO spaces(id,name,limits) VALUES($1,$2,$3)', [
      id,
      body.name,
      body.limits,
    ])
  })
  return c.json({ id }, 201)
})
spaces.put('/spaces/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'))
  const body = spaceBody.parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'projects.manage')
    if (body.limits.admin) demandFullAdmin(actor)
    else await demandMayChange(db, actor, id)
    await demandServers(db, body.limits)
    const updated = await db.query(
      'UPDATE spaces SET name=$2,limits=$3 WHERE id=$1',
      [id, body.name, body.limits],
    )
    if (!updated.rowCount) throw notFound()
  })
  return c.json({ ok: true })
})
spaces.delete('/spaces/:id', async (c) => {
  const id = uuid.parse(c.req.param('id'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'projects.manage')
    if (
      (await db.query('SELECT 1 FROM projects WHERE space=$1', [id])).rowCount
    )
      throw new HTTPException(409, {
        message: 'Remove the apps and projects in this space first',
      })
    if (!(await db.query('DELETE FROM spaces WHERE id=$1', [id])).rowCount)
      throw notFound()
  })
  return c.json({ ok: true })
})

/** Finds the person, or makes an account that has no role in the organization. */
async function person(
  db: PoolClient,
  actor: User,
  who: string,
  origin: string,
): Promise<{ id: string; invitation?: string; email?: string }> {
  const shared = accountsEnabled()
  const found = (
    await db.query(
      shared
        ? `SELECT u.id,u.disabled,u.invitation_pending AS pending FROM users u JOIN ${accountTable('users')} g ON g.id=u.id WHERE lower(g.account_email)=$1 OR lower(g.username)=$1`
        : 'SELECT id,disabled,password_hash IS NULL AS pending,(admin OR cardinality(capabilities)>0) AS privileged FROM users WHERE lower(username)=$1 FOR UPDATE',
      [who],
    )
  ).rows[0]
  if (found && !found.disabled && !found.pending) return { id: found.id }
  if (found && !found.pending)
    throw new HTTPException(409, { message: 'This account is disabled' })
  // Not accepted yet: the link may be lost or too old, so there is a new one.
  if (found && shared) {
    const made = await renewInvitation(
      db,
      actor,
      currentOrganization()?.slug ?? 'default',
      found.id,
    )
    return { id: found.id, invitation: made.invitationUrl, email: made.email }
  }
  if (shared) {
    const email = z.email().max(254).safeParse(who)
    if (!email.success)
      throw new HTTPException(400, {
        message: 'Enter the email address of someone who is new here',
      })
    const invite = await inviteAccount(
      db,
      actor,
      currentOrganization()?.slug ?? 'default',
      { email: email.data },
    )
    const id = (
      await db.query(
        `SELECT id FROM ${accountTable('users')} WHERE lower(account_email)=$1`,
        [invite.email],
      )
    ).rows[0].id
    return { id, invitation: invite.invitationUrl, email: invite.email }
  }
  if (found?.disabled)
    throw new HTTPException(409, { message: 'This account is disabled' })
  if (found?.privileged && !actor.admin)
    throw new HTTPException(403, {
      message: 'Only an administrator can renew this invitation',
    })
  const id = found?.id ?? randomUUID(),
    secret = token()
  if (found) await db.query('DELETE FROM invitations WHERE user_id=$1', [id])
  else
    await db.query(
      "INSERT INTO users(id,username,admin,capabilities) VALUES($1,$2,false,'{}')",
      [id, who],
    )
  await db.query(
    "INSERT INTO invitations(token,user_id,expires) VALUES($1,$2,now()+interval '24 hours')",
    [digest(secret), id],
  )
  return {
    id,
    invitation: `${origin}/enroll${organizationBrowserQuery()}#${secret}`,
  }
}
spaces.post('/spaces/:id/members', async (c) => {
  const id = uuid.parse(c.req.param('id'))
  const { person: who } = z
    .object({
      person: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9_.@+-]{1,254}$/),
    })
    .strict()
    .parse(await c.req.json())
  const added = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      demandServer(actor, 'projects.manage')
      if (!(await db.query('SELECT 1 FROM spaces WHERE id=$1', [id])).rowCount)
        throw notFound()
      await demandMayChange(db, actor, id)
      const added = await person(db, actor, who, invitationOrigin(c))
      await db.query(
        'INSERT INTO space_members(space,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [id, added.id],
      )
      await db.query(
        `INSERT INTO memberships(user_id,project_slug,role) SELECT $2,slug,'admin' FROM projects WHERE space=$1
         ON CONFLICT(user_id,project_slug) DO UPDATE SET role='admin'`,
        [id, added.id],
      )
      return added
    },
  )
  let sent = false
  if (added.invitation && added.email) {
    const { sendInvitation } = await import('./invitation-email.js')
    sent = await sendInvitation(added.email, added.invitation)
  }
  return c.json(
    { id: added.id, enrollmentUrl: added.invitation ?? null, sent },
    201,
  )
})
spaces.delete('/spaces/:id/members/:user', async (c) => {
  const id = uuid.parse(c.req.param('id')),
    user = uuid.parse(c.req.param('user'))
  await permissionTransaction(c.get('user'), async (db, actor) => {
    demandServer(actor, 'projects.manage')
    await demandMayChange(db, actor, id)
    if (
      !(
        await db.query(
          'DELETE FROM space_members WHERE space=$1 AND user_id=$2',
          [id, user],
        )
      ).rowCount
    )
      throw new HTTPException(404, { message: 'Member not found' })
    await db.query(
      'DELETE FROM memberships m USING projects p WHERE p.slug=m.project_slug AND p.space=$1 AND m.user_id=$2',
      [id, user],
    )
  })
  return c.json({ ok: true })
})
spaces.post('/spaces/:id/projects', async (c) => {
  const id = uuid.parse(c.req.param('id'))
  const body = z
    .object({ slug, name: z.string().trim().min(1).max(100) })
    .strict()
    .parse(await c.req.json())
  const project = await permissionTransaction(c.get('user'), (db, actor) =>
    createProject(db, actor, { ...body, space: id }),
  )
  return c.json({ project }, 201)
})
