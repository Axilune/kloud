/** What a person should look at now, each with the step that fixes it. */
import { Hono } from 'hono'
import { listApps } from './apps.js'
import { requireUser, type Env, type User } from './auth.js'
import { cloudflareError } from './cloudflare-provider.js'
import { inventoryQuery } from './dashboard.js'
import { pool } from './db.js'
import { backupProblem, isOperator } from './kloud-backup.js'
import { updateProblem } from './kloud-updates.js'
import { failureReason, wasCancelled } from './deploy-steps.js'
import { wildcardProblems } from './wildcards.js'
import { demandServer, hasConnector, hasServer } from './permissions.js'
import { volumesOn } from './usage-limits.js'

/**
 * `request` can be sent as it is, plus a fresh `request_key` when `keyed`.
 * `open` names the thing to show when only a person can decide what to do.
 */
export interface Fix {
  label: string
  request?: { method: string; path: string; body?: object; keyed?: boolean }
  open?: {
    app?: { project: string; slug: string; type: 'service' | 'database' }
    server?: string
    /** The backups of Kloud itself. */
    kloud?: true
    /** Domains whose names share one certificate. */
    wildcards?: true
    /** The version of Kloud and its updates. */
    updates?: true
    /** The page of one deployment. */
    deployment?: string
    view?:
      | 'log'
      | 'output'
      | 'storage'
      | 'domains'
      | 'source'
      | 'backups'
      | 'update'
      | 'connect'
  }
}
export interface Attention {
  id: string
  level: 'problem' | 'warning'
  title: string
  detail: string
  app: { project: string; slug: string; name: string } | null
  since: string | null
  fixes: Fix[]
}

const size = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GiB`
    : `${Math.round(bytes / 1024 ** 2)} MiB`
async function listAttention(user: User): Promise<Attention[]> {
  const { apps } = await listApps(user)
  const slugs = [...new Set(apps.map((app) => app.project))]
  const rows = async (sql: string, values: unknown[]) =>
    (await pool.query(sql, values)).rows
  const manage = hasServer(user, 'connectors.manage')
  const [runs, containers, domains, hooks, paused, databases, servers, ends] =
    await Promise.all([
      rows(
        `SELECT DISTINCT ON (v.project,v.service) v.project,v.service,r.id,r.revision,r.commit,r.log,r.status,r.finished,
          (SELECT n.id FROM service_revisions n WHERE n.project=v.project AND n.service=v.service ORDER BY n.revision_number DESC LIMIT 1) AS latest
         FROM service_runs r JOIN service_revisions v ON v.id=r.revision
         WHERE v.project=ANY($1) AND r.status<>'skipped' ORDER BY v.project,v.service,r.receipt_order DESC`,
        [slugs],
      ),
      rows(
        `SELECT connector_id,container_id,project,application,data->>'name' AS name,data->>'state' AS state,data->>'health' AS health,
          ($2::boolean OR EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=$3 AND m.project_slug=project AND m.role='admin')) AS manage
         FROM (${inventoryQuery}) inventory WHERE project=ANY($1) AND NOT stale ORDER BY name`,
        [slugs, hasServer(user, 'projects.manage'), user.id],
      ),
      rows(
        `SELECT d.id,d.project,d.service,d.config->>'hostname' AS hostname,
          CASE WHEN d.cloudflare_tunnel IS NOT NULL THEN ${cloudflareError('d', 'f')}
            WHEN s.skipped ? (d.project||'/'||d.service) THEN 'The app behind this domain is not running.'
            WHEN s.error IS NOT NULL THEN 'This server cannot route the domain right now.'
            ELSE COALESCE(n.status->>'error',n.status->'services'->>(d.id::text)) END AS error,
          d.cloudflare_tunnel IS NULL AND (d.config->>'https')::boolean AND s.error IS NULL AND COALESCE(s.certificates->>(d.config->>'hostname'),'pending')<>'ready' AS insecure,
          s.certificate_details->(d.config->>'hostname') AS certificate
         FROM service_domains d
         LEFT JOIN proxy_status s USING(connector_id) LEFT JOIN mesh_nodes n ON n.connector_id=d.target_connector LEFT JOIN cloudflare_status f ON f.connector_id=d.connector_id
         WHERE d.project=ANY($1) ORDER BY hostname`,
        [slugs],
      ),
      rows(
        'SELECT project,application AS service,webhook_error FROM deployments WHERE project=ANY($1) AND webhook_error IS NOT NULL',
        [slugs],
      ),
      rows(
        'SELECT project,service,reason,updated FROM service_release_state WHERE project=ANY($1) AND paused',
        [slugs],
      ),
      rows(
        `SELECT r.id,p.error AS public_error,j.kind,j.state,j.finished,j.log
         FROM database_resources r LEFT JOIN database_public p ON p.resource=r.id
         LEFT JOIN LATERAL (SELECT kind,state,finished,log FROM database_jobs WHERE resource=r.id AND kind IN ('create','backup','restore','import','replace') ORDER BY sequence DESC LIMIT 1) j ON true
         WHERE r.project=ANY($1)`,
        [slugs],
      ),
      manage || user.servers?.length
        ? rows(
            `SELECT id,name,seen,capabilities,(seen IS NULL OR seen<now()-interval '1 minute') AS away,
              EXISTS(SELECT 1 FROM spaces s) AS shared FROM connectors WHERE NOT revoked AND ($1::boolean OR id=ANY($2::uuid[])) ORDER BY name`,
            [manage, user.servers ?? []],
          )
        : [],
      rows(
        `SELECT DISTINCT ON (project,service) project,service,name,exit_code,out_of_memory,asked,finished FROM container_ends
         WHERE project=ANY($1) AND service IS NOT NULL ORDER BY project,service,finished DESC`,
        [slugs],
      ),
    ])
  const list: Attention[] = []
  for (const app of apps) {
    const target = { project: app.project, slug: app.slug, type: app.type }
    const shown = { project: app.project, slug: app.slug, name: app.name }
    const open = (label: string, view?: NonNullable<Fix['open']>['view']) => ({
      label,
      open: { app: target, ...(view ? { view } : {}) },
    })
    const add = (
      kind: string,
      level: Attention['level'],
      title: string,
      detail: string,
      fixes: Fix[],
      since: string | null = null,
    ) =>
      list.push({
        id: `${kind}:${app.type}:${app.project}/${app.slug}`,
        level,
        title,
        detail,
        app: shown,
        since,
        fixes,
      })
    for (const volume of app.volumes)
      if (volume.over)
        add(
          `volume-${volume.name}`,
          'warning',
          `${app.name} uses a lot of storage`,
          `Its volume holds ${size(volume.size)}, which is ${Math.round(volume.share!)}% of ${app.servers.join(' and ')}. The limit is ${volume.limit}%.`,
          [open('Look at it')],
        )
    if (app.type === 'database' && app.update)
      add(
        'database-update',
        'warning',
        `${app.name} misses security updates`,
        `It runs ${app.kind} ${app.version}, and ${app.update} is out. Updating keeps the data and takes a short restart.`,
        [open('Update it')],
      )
    if (app.type === 'database') {
      const row = databases.find((item) => item.id === app.id)
      if (!row) continue
      const what: Record<string, string> = {
        create: 'could not be created',
        backup: 'was not backed up',
        restore: 'could not be restored',
        import: 'could not be imported',
        replace: 'was not restored',
      }
      if (['failed', 'unknown', 'partial'].includes(row.state))
        add(
          `database-${row.kind}`,
          row.kind === 'create' ? 'problem' : 'warning',
          `${app.name} ${what[row.kind]}`,
          failureReason(row.log ?? ''),
          [open('See what happened', 'backups')],
          row.finished,
        )
      if (row.public_error)
        add(
          'database-public',
          'problem',
          `${app.name} is not open to the internet`,
          row.public_error,
          [open('Change the port')],
        )
      continue
    }
    const mine = <T extends { project: string; service: string }>(items: T[]) =>
      items.filter(
        (item) => item.project === app.project && item.service === app.slug,
      )
    const base = `/projects/${app.project}/services/${app.slug}`
    const run = mine(runs)[0]
    const busy = app.state === 'deploying'
    if (run?.status === 'failed' && !wasCancelled(run.log) && !busy)
      add(
        'deploy',
        app.state === 'running' ? 'warning' : 'problem',
        app.state === 'running'
          ? `The new version of ${app.name} did not deploy, the previous one is still running`
          : `${app.name} did not deploy`,
        failureReason(run.log),
        [
          ...(app.can_deploy
            ? [
                {
                  label: 'Try again',
                  request: {
                    method: 'POST',
                    path: `${base}/deploy`,
                    // Settings that were fixed since are part of the retry.
                    body: { revision: run.latest },
                    keyed: true,
                  },
                },
              ]
            : []),
          { label: 'See the log', open: { deployment: run.id } },
        ],
        run.finished,
      )
    const parts = containers.filter(
      (item) => item.project === app.project && item.application === app.slug,
    )
    const operate = (action: string, label: string, part: (typeof parts)[0]) =>
      part?.manage
        ? [
            {
              label,
              request: {
                method: 'POST',
                path: `/projects/${app.project}/containers/${part.connector_id}/${part.container_id}/operation`,
                body: { action },
              },
            },
          ]
        : []
    const end = mine(ends)[0]
    const why = end?.out_of_memory
      ? 'It ran out of memory.'
      : end?.exit_code
        ? `The last time it ended with exit code ${end.exit_code}.`
        : ''
    if (!busy && app.state === 'failed') {
      const broken = parts.find(
        (item) =>
          ['dead', 'restarting'].includes(item.state) ||
          item.health === 'unhealthy',
      )
      if (broken)
        add(
          'crash',
          'problem',
          `${app.name} keeps failing`,
          broken.health === 'unhealthy'
            ? `${broken.name} is running, but its health check fails.`
            : `${broken.name} stops again right after it starts. ${why}`.trim(),
          [
            ...operate('restart', 'Restart', broken),
            open('See the log', 'output'),
          ],
        )
    }
    const addresses = mine(domains)
    if (!busy && app.state === 'stopped' && addresses.length) {
      const start = operate(
        'start',
        'Start',
        parts.find((item) => item.state !== 'running')!,
      )
      add(
        'stopped',
        'problem',
        `${app.name} is stopped, but still has an address`,
        `Visitors of ${addresses[0]!.hostname} see an error.`,
        start.length ? start : [open('Open the app')],
      )
    } else if (
      !busy &&
      app.state === 'stopped' &&
      // Only when it was seen: a server that restarts also stops everything.
      end?.asked === false &&
      (end.out_of_memory || end.exit_code)
    )
      add(
        'stopped',
        'problem',
        `${app.name} crashed and is not running`,
        why,
        [
          ...operate(
            'start',
            'Start',
            parts.find((item) => item.state !== 'running')!,
          ),
          open('See its last log', 'output'),
        ],
        end.finished,
      )
    if (!busy && app.state === 'running') {
      const failing = addresses.find((item) => item.error)
      const insecure = addresses.find((item) => item.insecure)
      const expiring = addresses.find(
        ({ certificate }) =>
          certificate?.expires &&
          Date.parse(certificate.expires) - Date.now() <
            (certificate.source === 'uploaded' ? 14 : 7) * 86400000,
      )
      if (failing)
        add(
          'domain',
          'problem',
          `${failing.hostname} does not work`,
          failing.error,
          [open('Check the domain', 'domains')],
        )
      else if (insecure)
        add(
          'certificate',
          'warning',
          `${insecure.hostname} has no HTTPS certificate yet`,
          insecure.certificate?.error ??
            'This takes a minute after the domain points at the server. If it stays, the DNS record is missing or wrong.',
          [open('Check the domain', 'domains')],
        )
      else if (expiring)
        add(
          'certificate',
          'warning',
          `The certificate of ${expiring.hostname} expires soon`,
          expiring.certificate.source === 'uploaded'
            ? `It is valid until ${expiring.certificate.expires.slice(0, 10)}. Upload the new one, or switch to a free certificate that renews itself.`
            : (expiring.certificate.error ??
                `It is valid until ${expiring.certificate.expires.slice(0, 10)} and could not be renewed yet.`),
          [open('Check the domain', 'domains')],
        )
    }
    if (app.state === 'unreachable')
      add(
        'unreachable',
        'warning',
        `Kloud cannot see ${app.name}`,
        `${app.servers.join(' and ') || 'Its server'} is not connected. The app may still be running.`,
        [open('Open the app')],
      )
    const stuck = mine(paused)[0]
    if (stuck && run?.status !== 'failed')
      add(
        'paused',
        'warning',
        `Deployments of ${app.name} are paused`,
        stuck.reason ?? 'Kloud is checking which version is running.',
        [open('See the deployment', 'log')],
        stuck.updated,
      )
    const hook = mine(hooks)[0]
    if (hook)
      add(
        'webhook',
        'warning',
        `Pushes do not deploy ${app.name}`,
        hook.webhook_error,
        [open('Connect the repository again', 'source')],
      )
  }
  if (isOperator(user)) {
    const problem = await backupProblem()
    if (problem)
      list.push({
        id: 'kloud:backup',
        level: problem.level,
        title: problem.title,
        detail: problem.detail,
        app: null,
        since: problem.since?.toISOString() ?? null,
        fixes: [
          {
            label: problem.since ? 'Look at the backups' : 'Set up backups',
            open: { kloud: true },
          },
        ],
      })
    for (const item of await wildcardProblems(pool))
      list.push({
        id: `wildcard:${item.id}`,
        level: item.problem ? 'problem' : 'warning',
        title: `*.${item.name} needs a certificate`,
        detail: item.detail,
        app: null,
        since: null,
        fixes: [{ label: 'Look at it', open: { wildcards: true } }],
      })
    const update = await updateProblem()
    if (update)
      list.push({
        id: 'kloud:update',
        level: 'warning',
        title: update.title,
        detail: update.detail,
        app: null,
        since: update.since.toISOString(),
        fixes: [{ label: 'Look at the update', open: { updates: true } }],
      })
  }
  // Storage of apps is mentioned with the app. This is what is left.
  for (const server of servers)
    if (hasConnector(user, 'inventory.manage', server.id))
      for (const volume of (await volumesOn(pool, server.id)).volumes)
        if (volume.over && !volume.used_by.some((item) => item.app))
          list.push({
            id: `volume:${server.id}:${volume.name}`,
            level: 'warning',
            title: `A volume uses a lot of storage on ${server.name}`,
            detail: `${volume.name} holds ${size(volume.size)}, which is ${Math.round(volume.share!)}% of the server. ${volume.used_by.length ? `It belongs to ${volume.used_by[0]!.name}.` : 'No container uses it.'}`,
            app: null,
            since: null,
            fixes: [
              {
                label: 'Look at it',
                open: { server: server.id, view: 'storage' },
              },
            ],
          })
  for (const server of servers) {
    const fix = (label: string, view: 'connect' | 'update') => [
      { label, open: { server: server.id, view } },
    ]
    if (server.away)
      list.push({
        id: `server:${server.id}`,
        level: 'problem',
        title: server.seen
          ? `${server.name} is not connected`
          : `${server.name} has not connected yet`,
        detail: server.seen
          ? 'Check that the machine is on, has internet, and that the connector is running.'
          : 'Run the connector there with the token you got.',
        app: null,
        since: server.seen,
        fixes: fix('Show how to connect it', 'connect'),
      })
    else if (server.shared && !server.capabilities.includes('restricted-v1'))
      list.push({
        id: `outdated:${server.id}`,
        level: 'warning',
        title: `${server.name} needs a newer connector`,
        detail: 'Spaces of other people cannot use this server until then.',
        app: null,
        since: null,
        fixes: fix('Update it', 'update'),
      })
  }
  // One cause can stop many apps, so what explains the others comes first.
  const rank = (item: Attention) =>
    (item.level === 'problem' ? 0 : 2) + (item.app ? 1 : 0)
  return list.sort((a, b) => rank(a) - rank(b))
}

export const attention = new Hono<Env>()
attention.use('/attention', requireUser)
attention.use('/found-containers', requireUser)
attention.get('/attention', async (c) =>
  c.json(await listAttention(c.get('user'))),
)

/** The port of a web page comes before a database or a metrics port. */
const webPorts = [80, 8080, 3000, 8096, 8000, 5000, 8123, 9000, 32400]
export function suggestPort(
  ports: { port: number; protocol: string; published?: number }[] = [],
) {
  const tcp = ports.filter((item) => item.protocol === 'tcp')
  return (
    webPorts.find((port) => tcp.some((item) => item.port === port)) ??
    tcp.find((item) => item.published)?.port ??
    tcp[0]?.port ??
    ports[0]?.port ??
    null
  )
}

/** Containers that run beside Kloud and can get a domain or port through it. */
attention.get('/found-containers', async (c) => {
  demandServer(c.get('user'), 'inventory.manage')
  const servers = (
    await pool.query(
      `SELECT id,name,discovery,(docker_seen IS NULL OR docker_seen<now()-interval '20 seconds') AS stale,
        EXISTS(SELECT 1 FROM mesh_nodes n WHERE n.connector_id=connectors.id) AS can_publish
       FROM connectors WHERE NOT revoked ORDER BY name`,
    )
  ).rows
  const containers = (
    await pool.query(
      `SELECT i.connector_id,c.name AS server,i.container_id AS id,i.data->>'name' AS name,i.data->>'image' AS image,i.data->>'state' AS state,COALESCE(i.data->'ports','[]') AS ports,
        COALESCE((SELECT jsonb_agg(t.id) FROM tunnels t WHERE t.connector_id=i.connector_id AND t.target->>'kind'='container' AND t.target->>'container'=i.data->>'name'),'[]') AS tunnels
       FROM inventory i JOIN connectors c ON c.id=i.connector_id
       WHERE NOT c.revoked AND c.discovery AND i.data->>'project' IS NULL
         AND NOT EXISTS(SELECT 1 FROM assignments a WHERE a.connector_id=i.connector_id AND a.container_id=i.container_id)
       ORDER BY c.name,name`,
    )
  ).rows
  return c.json({
    // A server that does not share its other containers is named, not skipped.
    servers,
    containers: containers.map((item) => ({
      ...item,
      suggested_port: suggestPort(item.ports),
    })),
  })
})
