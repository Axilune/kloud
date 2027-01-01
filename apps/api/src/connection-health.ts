/** What Kloud last found out about a saved Git or Cloudflare connection. */
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { pool } from './db.js'

/**
 * `refused`: the sign-in no longer works. `repository`: it works, but not for
 * this repository. `host_key`: the server identifies itself differently.
 */
export type ProblemKind = 'refused' | 'repository' | 'unreachable' | 'host_key'

/** A failure that says something about the connection itself. */
export class ConnectionProblem extends HTTPException {
  constructor(
    readonly kind: ProblemKind,
    status: ConstructorParameters<typeof HTTPException>[0],
    message: string,
  ) {
    // A 401 of Kloud itself means signed out, which this is not.
    super(status === 401 ? 422 : status, { message })
  }
}

const tables = { git: 'git_connections', dns: 'dns_providers' } as const
/**
 * Saves how using a connection went. It has its own database connection,
 * because the failure that it describes undoes the current transaction.
 */
export async function noteResult(
  type: keyof typeof tables,
  id: string | undefined,
  problem: ProblemKind | null,
) {
  if (!id) return
  await pool
    .query(
      `UPDATE ${tables[type]} SET checked=now(),problem=$2,problem_since=CASE WHEN $2::text IS NULL THEN NULL WHEN problem IS NULL THEN now() ELSE problem_since END
       WHERE id=$1 AND (problem IS DISTINCT FROM $2::text OR checked IS NULL OR checked<now()-interval '1 minute')`,
      [id, problem],
    )
    .catch((error) =>
      console.error('Connection result was not saved:', error.message),
    )
}
/** Runs an action and remembers the result. `ignored` says nothing about it. */
export async function noted<T>(
  type: keyof typeof tables,
  id: string | undefined,
  action: () => Promise<T>,
  ignored: ProblemKind[] = [],
) {
  try {
    const result = await action()
    await noteResult(type, id, null)
    return result
  } catch (error) {
    if (error instanceof ConnectionProblem && !ignored.includes(error.kind))
      await noteResult(type, id, error.kind)
    throw error
  }
}

export async function migrateIntegrations(db: Pick<PoolClient, 'query'>) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=58')).rowCount)
    return
  await db.query(`
    ALTER TABLE git_connections ADD COLUMN checked timestamptz;
    ALTER TABLE git_connections ADD COLUMN problem text;
    ALTER TABLE git_connections ADD COLUMN problem_since timestamptz;
    ALTER TABLE dns_providers ADD COLUMN checked timestamptz;
    ALTER TABLE dns_providers ADD COLUMN problem text;
    ALTER TABLE dns_providers ADD COLUMN problem_since timestamptz;
    ALTER TABLE dns_providers ADD COLUMN created timestamptz NOT NULL DEFAULT now();
    -- Every project outside a space may use the domains, also later ones.
    ALTER TABLE dns_providers ADD COLUMN all_projects boolean NOT NULL DEFAULT false;
    -- A GitHub App can be connected before there is a project.
    ALTER TABLE github_app_setups ALTER COLUMN project DROP NOT NULL;
    INSERT INTO migrations(version) VALUES(58);
  `)
}
