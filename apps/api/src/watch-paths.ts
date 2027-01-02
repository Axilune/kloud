import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { DeploymentConfig } from '@kloud/protocol'

export async function migrateWatchPaths(db: Pick<PoolClient, 'query'>) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=69')).rowCount)
    return
  await db.query(`
    -- When Kloud last set up the webhook, and when the Git server last used it.
    ALTER TABLE deployments ADD COLUMN webhook_checked timestamptz;
    ALTER TABLE deployments ADD COLUMN webhook_seen timestamptz;
    -- Pushes that changed nothing this app is made of are kept in its history.
    ALTER TABLE deployment_builds DROP CONSTRAINT deployment_builds_status_check;
    ALTER TABLE deployment_builds ADD CONSTRAINT deployment_builds_status_check CHECK(status IN ('queued','running','succeeded','failed','skipped'));
    -- Whether the repository holds a webhook of its own for this app.
    ALTER TABLE deployments ADD COLUMN webhook_repository boolean NOT NULL DEFAULT false;
    UPDATE deployments SET webhook_repository=true WHERE webhook_mode IN ('automatic','manual','manual-verified');
    -- The switch of the app. Empty until someone uses it.
    ALTER TABLE deployments ADD COLUMN auto_deploy boolean;
    UPDATE deployments SET auto_deploy=false WHERE webhook_mode IN ('automatic','manual','manual-verified') AND NOT COALESCE((config->>'enabled')::boolean,true);
    -- A GitHub App calls Kloud for every repository it is installed on.
    ALTER TABLE github_app_setups ADD COLUMN hook_id uuid;
    ALTER TABLE git_connections ADD COLUMN hook_id uuid;
    ALTER TABLE git_connections ADD COLUMN hook_ready boolean NOT NULL DEFAULT false;
    ALTER TABLE git_connections ADD COLUMN hook_seen timestamptz;
    ALTER TABLE git_connections ADD COLUMN hook_settings text;
    CREATE INDEX git_connections_hook ON git_connections(hook_id) WHERE hook_id IS NOT NULL;
    -- One push can arrive from the app and from the repository.
    CREATE TABLE push_receipts (
      deployment uuid NOT NULL REFERENCES deployments ON DELETE CASCADE,
      push text NOT NULL, via text NOT NULL, at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX push_receipts_push ON push_receipts(deployment,push);
    INSERT INTO migrations(version) VALUES(69);
  `)
}

const noCommit = '0'.repeat(40)
const files = z.array(z.string().min(1))
const commit = z.object({
  id: z.string(),
  added: files,
  modified: files,
  removed: files,
})
/** The fields that say what changed. Strange ones must never stop a push. */
export const pushChanges = {
  before: z.string().optional().catch(undefined),
  created: z.boolean().optional().catch(undefined),
  forced: z.boolean().optional().catch(undefined),
  // Forgejo and Gitea may list only the newest commits, and count all of them.
  total_commits: z.number().optional().catch(undefined),
  commits: z.array(commit).optional().catch(undefined),
}
type Push = z.infer<z.ZodObject<typeof pushChanges>> & { after: string }

/** Every file a push changed, or null when the message does not tell for sure. */
export function pushedPaths(push: Push): string[] | null {
  const { before, commits } = push
  if (!before || before === noCommit || push.created || push.forced) return null
  // GitHub documents a limit of 2048 commits, and may list fewer.
  if (!commits?.length || commits.length >= 1000) return null
  if (push.total_commits !== undefined && push.total_commits !== commits.length)
    return null
  if (!commits.some((item) => item.id === push.after)) return null
  const paths = new Set<string>()
  for (const item of commits)
    for (const path of [...item.added, ...item.modified, ...item.removed])
      paths.add(path)
  // Commits without any file, such as one that only starts a deployment.
  return paths.size ? [...paths] : null
}

/** `*` and `?` inside one folder name. Takes no more than length times length. */
function matchesName(pattern: string, name: string) {
  let p = 0,
    n = 0,
    star = -1,
    from = 0
  while (n < name.length) {
    // The star comes first, because a file name may contain one as well.
    if (pattern[p] === '*') {
      star = p++
      from = n
    } else if (pattern[p] === '?' || pattern[p] === name[n]) {
      p++
      n++
    } else if (star >= 0) {
      p = star + 1
      n = ++from
    } else return false
  }
  while (pattern[p] === '*') p++
  return p === pattern.length
}
/**
 * Whether a path belongs to a pattern. A pattern also covers everything below
 * the folder it names. Written without a regular expression, because patterns
 * and paths both come from people and some pairs would take one forever.
 */
export function matchesPath(pattern: string, path: string) {
  const parts = pattern.replace(/\/+$/, '').split('/'),
    names = path.split('/')
  // reach[n]: the parts so far can stand for the first n names.
  let reach = names.map(() => false).concat(false)
  reach[0] = true
  for (const part of parts) {
    const next = reach.map(() => false)
    for (let n = 0; n <= names.length; n++)
      if (part === '**') next[n] = reach[n]! || (n > 0 && next[n - 1]!)
      else if (n > 0)
        next[n] = reach[n - 1]! && matchesName(part, names[n - 1]!)
    reach = next
  }
  return parts.at(-1) === '**'
    ? reach[names.length]!
    : reach.some((reached, n) => n > 0 && reached)
}

/** Whether a push with these files deploys the app. */
export function watchesPush(
  config: Pick<DeploymentConfig, 'watch_paths' | 'build_file' | 'dockerfile'>,
  paths: string[] | null,
) {
  const patterns = config.watch_paths ?? []
  if (!patterns.length || !paths) return true
  // The file that says how to build it always counts.
  if (!config.dockerfile && paths.includes(config.build_file)) return true
  const excluded = patterns
    .filter((item) => item.startsWith('!'))
    .map((item) => item.slice(1))
  const included = patterns.filter((item) => !item.startsWith('!'))
  return paths.some(
    (path) =>
      (!included.length || included.some((item) => matchesPath(item, path))) &&
      !excluded.some((item) => matchesPath(item, path)),
  )
}

/** What the history says about a push that was not deployed. */
export function skippedLog(paths: string[]) {
  const shown = paths
    .slice(0, 50)
    .map((path) => path.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 300))
  return [
    'This push changed nothing that matches the watch paths of this app, so it was not deployed.',
    `Changed ${paths.length === 1 ? 'file' : `files (${paths.length})`}:`,
    ...shown,
    ...(paths.length > shown.length
      ? [`and ${paths.length - shown.length} more`]
      : []),
  ].join('\n')
}

/** Servers do not need the watch paths, and older ones refuse unknown settings. */
export function withoutWatchPaths<T extends object>(config: T): T {
  const { watch_paths: _paths, ...rest } = config as T & {
    watch_paths?: unknown
  }
  return rest as T
}
