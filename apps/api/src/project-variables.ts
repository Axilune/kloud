import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { slug } from '@kloud/protocol'
import { variableTypeSchema } from '@kloud/protocol/platform'
import { requireUser, type Env } from './auth.js'
import { demandProjectAdmin, permissionTransaction } from './permissions.js'
import { seal, unseal } from './platform-secrets.js'
import { ownNames, usesVariables } from './shared-variables.js'

const name = z
  .string()
  .max(200)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const value = z.string().max(16384)
const choice = {
  secret: z.boolean(),
  /** Null is automatic. */
  type: variableTypeSchema.nullable(),
  apps: z.array(slug).max(500),
}
export const addVariablesBody = z
  .object({
    variables: z
      .array(z.object({ name, value }).strict())
      .min(1)
      .max(500)
      .refine(
        (list) => new Set(list.map((item) => item.name)).size === list.length,
        'Every name can be there once',
      ),
    /** Names that exist already, and only get the new value. */
    replace: z.array(name).max(500).default([]),
    ...choice,
  })
  .strict()
export const changeVariableBody = z
  .object({
    /** Left out to keep the value that is saved. */
    value: value.optional(),
    ...choice,
  })
  .strict()

export const projectVariables = new Hono<Env>()
projectVariables.use('/projects/:project/variables', requireUser)
projectVariables.use('/projects/:project/variables/*', requireUser)

async function giveTo(
  db: PoolClient,
  project: string,
  names: string[],
  apps: string[],
) {
  const wanted = [...new Set(apps)]
  const known = await db.query(
    'SELECT 1 FROM services WHERE project_slug=$1 AND slug=ANY($2)',
    [project, wanted],
  )
  if (known.rowCount !== wanted.length)
    throw new HTTPException(400, {
      message: 'One of these apps is no longer in this project. Reload first.',
    })
  await db.query(
    `INSERT INTO project_variable_apps(project,name,service)
     SELECT $1,n,s FROM unnest($2::text[]) n CROSS JOIN unnest($3::text[]) s`,
    [project, names, wanted],
  )
}

const base = '/projects/:project/variables'
projectVariables.get(base, async (c) => {
  const project = c.req.param('project')
  const result = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandProjectAdmin(actor, project, db)
      const apps = (
        await db.query(
          `SELECT s.slug,s.name,v.encrypted_config FROM services s
           LEFT JOIN LATERAL (SELECT encrypted_config FROM service_revisions WHERE project=s.project_slug AND service=s.slug ORDER BY revision_number DESC LIMIT 1) v ON true
           WHERE s.project_slug=$1 ORDER BY s.name,s.slug`,
          [project],
        )
      ).rows.map((row) => {
        const config = row.encrypted_config && unseal(row.encrypted_config)
        return {
          slug: row.slug as string,
          name: row.name as string,
          /** Not for uploaded files, which read no variables. */
          usable: !config || usesVariables(config),
          own: config ? ownNames(config) : new Set<string>(),
        }
      })
      const rows = (
        await db.query(
          `SELECT v.name,v.encrypted_value,v.secret,v.type,
             COALESCE((SELECT array_agg(a.service) FROM project_variable_apps a WHERE a.project=v.project AND a.name=v.name),'{}') AS apps
           FROM project_variables v WHERE v.project=$1 ORDER BY v.name`,
          [project],
        )
      ).rows
      return {
        apps: apps.map(({ own: _, ...app }) => app),
        variables: rows.map((row) => ({
          name: row.name as string,
          secret: row.secret as boolean,
          type: row.type as string | null,
          value: row.secret ? null : (unseal(row.encrypted_value) as string),
          apps: apps
            .filter((app) => row.apps.includes(app.slug))
            .map((app) => ({
              slug: app.slug,
              name: app.name,
              /** Its own value wins, so this one does not reach it. */
              own: app.own.has(row.name),
            })),
        })),
      }
    },
  )
  c.header('Cache-Control', 'no-store')
  return c.json(result)
})
projectVariables.post(base, async (c) => {
  const project = c.req.param('project')
  const body = addVariablesBody.parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandProjectAdmin(actor, project, db)
    const existing = new Set<string>(
      (
        await db.query(
          'SELECT name FROM project_variables WHERE project=$1 AND name=ANY($2)',
          [project, body.variables.map((item) => item.name)],
        )
      ).rows.map((row) => row.name),
    )
    const surprise = [...existing].filter(
      (item) => !body.replace.includes(item),
    )
    if (surprise.length)
      throw new HTTPException(409, {
        message: `${surprise.join(', ')} ${surprise.length === 1 ? 'is' : 'are'} already shared here. Change ${surprise.length === 1 ? 'it' : 'them'} instead.`,
      })
    for (const item of body.variables)
      await db.query(
        existing.has(item.name)
          ? 'UPDATE project_variables SET encrypted_value=$3,updated=now() WHERE project=$1 AND name=$2'
          : 'INSERT INTO project_variables(project,name,encrypted_value,secret,type) VALUES($1,$2,$3,$4,$5)',
        [
          project,
          item.name,
          seal(item.value),
          ...(existing.has(item.name) ? [] : [body.secret, body.type]),
        ],
      )
    await giveTo(
      db,
      project,
      body.variables
        .map((item) => item.name)
        .filter((item) => !existing.has(item)),
      body.apps,
    )
  })
  return c.json({ saved: true }, 201)
})
projectVariables.get(`${base}/:name/value`, async (c) => {
  const { project, name } = c.req.param()
  const found = await permissionTransaction(
    c.get('user'),
    async (db, actor) => {
      await demandProjectAdmin(actor, project, db)
      const row = (
        await db.query(
          'SELECT encrypted_value FROM project_variables WHERE project=$1 AND name=$2',
          [project, name],
        )
      ).rows[0]
      if (!row) throw new HTTPException(404, { message: 'Variable not found' })
      return unseal(row.encrypted_value) as string
    },
  )
  c.header('Cache-Control', 'no-store')
  return c.json({ value: found })
})
projectVariables.put(`${base}/:name`, async (c) => {
  const { project, name } = c.req.param()
  const body = changeVariableBody.parse(await c.req.json())
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandProjectAdmin(actor, project, db)
    const updated = await db.query(
      `UPDATE project_variables SET encrypted_value=COALESCE($3,encrypted_value),secret=$4,type=$5,updated=now()
       WHERE project=$1 AND name=$2`,
      [
        project,
        name,
        body.value === undefined ? null : seal(body.value),
        body.secret,
        body.type,
      ],
    )
    if (!updated.rowCount)
      throw new HTTPException(404, { message: 'Variable not found' })
    await db.query(
      'DELETE FROM project_variable_apps WHERE project=$1 AND name=$2',
      [project, name],
    )
    await giveTo(db, project, [name], body.apps)
  })
  return c.json({ saved: true })
})
projectVariables.delete(`${base}/:name`, async (c) => {
  const { project, name } = c.req.param()
  await permissionTransaction(c.get('user'), async (db, actor) => {
    await demandProjectAdmin(actor, project, db)
    const removed = await db.query(
      'DELETE FROM project_variables WHERE project=$1 AND name=$2',
      [project, name],
    )
    if (!removed.rowCount)
      throw new HTTPException(404, { message: 'Variable not found' })
  })
  return c.json({ removed: true })
})
