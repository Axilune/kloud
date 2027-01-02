import { organizations, organizationMiddleware } from './organizations.js'
import { connectorUpdates } from './connector-updates.js'
import { registryConnections } from './registry-connections.js'
import { forwarding, forwardingWorker } from './forwarding.js'
import { mesh, meshWorker } from './mesh.js'
import { cloudflareWorker } from './cloudflare-tunnels.js'
import { tunnels } from './tunnels.js'
import { apps } from './apps.js'
import { deployHistory } from './deploy-history.js'
import { spaces } from './spaces.js'
import { attention } from './attention.js'
import { databasePublic } from './database-public.js'
import { clickhouse } from './clickhouse-settings.js'
import { containerEnds, endsWorker } from './container-ends.js'
import { usageLimits } from './usage-limits.js'
import { recovery, recoveryWorker } from './recovery.js'
import { gitConnections } from './git-connections.js'
import { appearance } from './appearance.js'
import { tags } from './tags.js'
import { s3 } from './s3.js'
import { gitLink } from './git-link.js'
import { githubAppSetup } from './github-app-setup.js'
import { gitAdmin } from './git-admin.js'
import { integrations } from './integrations.js'
import { siteLimits } from '@kloud/protocol'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { auth, requireUser, type Env } from './auth.js'
import { serverSetup } from './server-setup.js'
import { dashboard } from './dashboard.js'
import { isAllowedOrigin } from './security.js'
import { registerContracts } from './contracts.js'
import { deploymentHooks, deployments } from './deployments.js'
import { platform, platformWorker } from './platform.js'
import { projectVariables } from './project-variables.js'
import { pm2 } from './pm2.js'
import { databaseFiles, partBytes } from './database-files.js'
import { moves } from './moves.js'
import { metrics } from './metrics.js'
import { kloudBackup } from './kloud-backup.js'
import { storage } from './storage.js'
import { projectDeletion } from './project-deletion.js'
import { wildcards } from './wildcards.js'
import { kloudUpdates } from './kloud-updates.js'
import { running } from './version.js'
import { sites } from './sites.js'
import { connectorWorkspace } from './connector-workspace.js'
import { serverMoves } from './server-moves.js'
import { shipWorker } from './ship-relay.js'

export const app = new OpenAPIHono<Env>()
app.use(
  '*',
  organizationMiddleware((request) => app.fetch(request)),
)

app.use('*', (c, next) =>
  bodyLimit({
    maxSize:
      /\/databases\/[^/]+\/uploads\/[^/]+\/parts\/\d+$|^\/connectors\/(?:recovery|ship)\/[^/]+\/parts\/\d+$/.test(
        c.req.path,
      )
        ? partBytes
        : /^\/projects\/[^/]+\/databases\/imports$/.test(c.req.path)
          ? 64 * 1024 * 1024
          : /^\/projects\/[^/]+\/services\/[^/]+\/files\/content$/.test(
                c.req.path,
              )
            ? siteLimits.fileBytes
            : /^\/projects\/[^/]+\/services\/[^/]+\/files\/delete$/.test(
                  c.req.path,
                )
              ? 4 * 1024 * 1024
              : /\/(?:configuration|variables)$/.test(c.req.path)
                ? 1024 * 1024
                : c.req.path.startsWith('/hooks/github/')
                  ? // The most GitHub sends. Only a known address is read.
                    25 * 1024 * 1024
                  : /^\/connectors\/(?:deployments|ended)\//.test(c.req.path)
                    ? 350000
                    : 65536,
    onError: (c) => c.json({ error: 'Request too large' }, 413),
  })(c, next),
)
app.use('*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Cache-Control', 'no-store')
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) &&
    !isAllowedOrigin(c.req.header('origin')) &&
    !(
      /^\/hooks\/github\/[0-9a-f-]+$/.test(c.req.path) &&
      c.req.method === 'POST'
    ) &&
    !(
      /^\/connectors\/(?:deployments|platform|recovery|forwarding|mesh|cloudflare|ship|ended)\/(claim|proxy|certificate|sync|report|[0-9a-f-]+\/(?:result|rollout|reconcile|heartbeat|apply|parts\/\d+))$/.test(
        c.req.path,
      ) && c.req.method === 'POST'
    )
  )
    return c.json({ error: 'Invalid request origin' }, 403)
  await next()
})
app.onError((error, c) => {
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return c.json(
      {
        error: 'Invalid request',
        details:
          error instanceof z.ZodError
            ? error.issues.map((i) => ({ path: i.path, message: i.message }))
            : undefined,
      },
      400,
    )
  if (error instanceof HTTPException)
    return c.json({ error: error.message }, error.status)
  const code = (error as { code?: string }).code
  if (code === '23505') return c.json({ error: 'Already exists' }, 409)
  if (code === '23503')
    return c.json({ error: 'Referenced resource does not exist' }, 400)
  console.error('API error:', error.message)
  return c.json({ error: 'Service unavailable' }, 503)
})
app.route('/auth', auth)
app.route('/', organizations)

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['Health'],
  summary: 'Check API health',
  responses: {
    200: {
      description: 'The API is healthy',
      content: {
        'application/json': {
          schema: z.object({ status: z.literal('ok') }).openapi('Health'),
        },
      },
    },
  },
})

app.openapi(healthRoute, (c) => c.json({ status: 'ok' as const }, 200))
app.route('/', githubAppSetup)
app.route('/', deploymentHooks)
app.route('/', platformWorker)
app.route('/', forwardingWorker)
app.route('/', meshWorker)
app.route('/', cloudflareWorker)
app.route('/', recoveryWorker)
app.route('/', endsWorker)
app.route('/', containerEnds)
app.route('/', usageLimits)
app.route('/', clickhouse)
app.route('/', databasePublic)
app.route('/', databaseFiles)
app.route('/', kloudBackup)
app.route('/', kloudUpdates)
app.route('/', storage)
app.route('/', projectDeletion)
app.route('/', wildcards)
app.route('/', serverSetup)
app.route('/', metrics)
app.route('/', moves)
app.route('/', serverMoves)
app.route('/', shipWorker)
app.route('/', attention)
app.route('/', deployments)
app.route('/', sites)
app.route('/', platform)
app.route('/', projectVariables)
app.route('/', forwarding)
app.route('/', mesh)
app.route('/', tunnels)
app.route('/', apps)
app.route('/', deployHistory)
app.route('/', spaces)
app.route('/', recovery)
app.route('/', gitConnections)
app.route('/', gitLink)
app.route('/', appearance)
app.route('/', tags)
app.route('/', s3)
app.route('/', gitAdmin)
app.route('/', integrations)
app.route('/', registryConnections)
app.route('/', pm2)
app.route('/', connectorWorkspace)
app.route('/', connectorUpdates)
app.route('/', dashboard)

app.use('/openapi.json', requireUser)
app.openAPIRegistry.registerComponent('securitySchemes', 'session', {
  type: 'apiKey',
  in: 'cookie',
  name: 'session',
})
registerContracts(app.openAPIRegistry)
app.doc('/openapi.json', {
  openapi: '3.0.0',
  info: { title: 'Axilune Kloud API', version: running.version },
})
