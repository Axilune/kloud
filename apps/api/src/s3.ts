/** Buckets and access keys of S3 storage that runs as an app. */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { PlatformConfig } from '@kloud/protocol/platform'
import { bucketName, isS3, type S3Overview } from '@kloud/protocol/buckets'
import { requireUser, type Env, type User } from './auth.js'
import { connectorRpc } from './connector-rpc.js'
import { inventoryQuery } from './dashboard.js'
import { pool } from './db.js'
import { unseal } from './platform-secrets.js'
import {
  demandService,
  type serviceCapabilities,
} from './service-permissions.js'

const path = '/projects/:project/services/:service/s3'
const bucket = z
  .string()
  .regex(
    bucketName,
    'Use 3 to 63 lowercase letters, numbers and dashes for the name',
  )
const name = z.string().trim().min(1).max(60)

/** Asks the server that runs it, after checking what the person may do. */
async function ask(
  user: User,
  project: string,
  service: string,
  right: (typeof serviceCapabilities)[number],
  operation: object,
) {
  await demandService(user, project, right, service)
  const revision = (
    await pool.query(
      'SELECT encrypted_config FROM service_revisions WHERE project=$1 AND service=$2 ORDER BY revision_number DESC LIMIT 1',
      [project, service],
    )
  ).rows[0]
  if (
    !revision ||
    !isS3((unseal(revision.encrypted_config) as PlatformConfig).source)
  )
    throw new HTTPException(404, { message: 'This app is not S3 storage' })
  const running = (
    await pool.query(
      `SELECT i.connector_id,i.container_id,'s3-v1'=ANY(c.capabilities) AS able FROM (${inventoryQuery}) i JOIN connectors c ON c.id=i.connector_id
       WHERE i.project=$1 AND i.application=$2 AND i.data->>'state'='running' AND NOT i.stale AND NOT c.revoked LIMIT 1`,
      [project, service],
    )
  ).rows[0]
  if (!running)
    throw new HTTPException(409, {
      message: 'The storage is not running, or its server is offline',
    })
  if (!running.able)
    throw new HTTPException(409, {
      message: 'Update the connector on this server first',
    })
  const answer = await connectorRpc(running.connector_id, {
    kind: 'runtime',
    action: 's3',
    container: running.container_id,
    ...operation,
  })
  if (answer?.problem)
    throw new HTTPException(409, { message: String(answer.problem) })
  return answer
}

export const s3 = new Hono<Env>()
s3.use(path, requireUser)
s3.use(`${path}/*`, requireUser)
s3.get(path, async (c) => {
  const { project, service } = c.req.param()
  const answer: S3Overview = await ask(
    c.get('user'),
    project,
    service,
    'deploy',
    { op: 'overview' },
  )
  return c.json(answer)
})
s3.post(`${path}/buckets`, async (c) => {
  const body = z
    .object({ name: bucket })
    .strict()
    .parse(await c.req.json())
  const { project, service } = c.req.param()
  await ask(c.get('user'), project, service, 'deploy', {
    op: 'create-bucket',
    bucket: body.name,
  })
  return c.json({ ok: true }, 201)
})
s3.put(`${path}/buckets/:bucket`, async (c) => {
  const body = z
    .object({ public: z.boolean() })
    .strict()
    .parse(await c.req.json())
  const { project, service } = c.req.param()
  await ask(c.get('user'), project, service, 'deploy', {
    op: 'access',
    bucket: bucket.parse(c.req.param('bucket')),
    public: body.public,
  })
  return c.json({ ok: true })
})
s3.delete(`${path}/buckets/:bucket`, async (c) => {
  const { project, service } = c.req.param()
  return c.json(
    await ask(c.get('user'), project, service, 'delete', {
      op: 'delete-bucket',
      bucket: bucket.parse(c.req.param('bucket')),
      // Without this, only an empty bucket goes away.
      files: c.req.query('files') === 'true',
    }),
  )
})
s3.post(`${path}/keys`, async (c) => {
  const body = z
    .object({
      name,
      buckets: z.array(bucket).min(1).max(50).nullable(),
      write: z.boolean(),
    })
    .strict()
    .parse(await c.req.json())
  const { project, service } = c.req.param()
  await demandService(c.get('user'), project, 'deploy', service)
  c.header('Cache-Control', 'no-store')
  return c.json(
    await ask(c.get('user'), project, service, 'reveal', {
      op: 'create-key',
      ...body,
    }),
    201,
  )
})
s3.delete(`${path}/keys/:key`, async (c) => {
  const { project, service } = c.req.param()
  const key = z
    .string()
    .regex(/^[A-Za-z0-9_.]{3,128}$/)
    .parse(c.req.param('key'))
  await ask(c.get('user'), project, service, 'deploy', {
    op: 'delete-key',
    key,
  })
  return c.json({ ok: true })
})
