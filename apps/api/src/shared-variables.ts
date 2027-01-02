/**
 * The variables of a project that some of its apps get. They are added to the
 * settings of an app when it is deployed or restarted, and every run keeps what
 * it got, so that a later change does not touch what runs now.
 */
import { isDeepStrictEqual } from 'node:util'
import type { PlatformConfig, VariableType } from '@kloud/protocol/platform'
import type { PoolClient } from 'pg'
import { seal, unseal } from './platform-secrets.js'

type Database = Pick<PoolClient, 'query'>

export async function migrateProjectVariables(db: Database) {
  if ((await db.query('SELECT 1 FROM migrations WHERE version=71')).rowCount)
    return
  await db.query(`
    CREATE TABLE project_variables (
      project text NOT NULL REFERENCES projects(slug) ON DELETE CASCADE,
      name text NOT NULL,
      encrypted_value text NOT NULL,
      -- Whether the list hides the value until someone asks for it.
      secret boolean NOT NULL DEFAULT true,
      -- What it is used for. Empty is automatic, like for the variables of an app.
      type text CHECK(type IN ('runtime','build','both','secret','secret-both')),
      updated timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(project,name)
    );
    CREATE TABLE project_variable_apps (
      project text NOT NULL, name text NOT NULL, service text NOT NULL,
      PRIMARY KEY(project,name,service),
      FOREIGN KEY(project,name) REFERENCES project_variables(project,name) ON DELETE CASCADE,
      FOREIGN KEY(project,service) REFERENCES services(project_slug,slug) ON DELETE CASCADE
    );
    CREATE INDEX project_variable_apps_service ON project_variable_apps(project,service);
    -- What a run got from its project. Empty until that is decided.
    ALTER TABLE service_runs ADD COLUMN encrypted_shared text;
    INSERT INTO migrations(version) VALUES(71);
  `)
}

export interface SharedVariables {
  environment: Record<string, string>
  /** Only for those that are not automatic. */
  types: Record<string, VariableType>
}
export const nothingShared: SharedVariables = { environment: {}, types: {} }

/** What a run got. Runs from before this existed got nothing. */
export const sharedOfRun = (sealed: string | null): SharedVariables =>
  sealed ? unseal(sealed) : nothingShared

/** What an app would get from its project if it was deployed now. */
export async function sharedNow(
  db: Database,
  project: string,
  service: string,
): Promise<SharedVariables> {
  const { rows } = await db.query(
    `SELECT v.name,v.encrypted_value,v.type FROM project_variables v
     JOIN project_variable_apps a ON a.project=v.project AND a.name=v.name
     WHERE a.project=$1 AND a.service=$2 ORDER BY v.name`,
    [project, service],
  )
  return {
    environment: Object.fromEntries(
      rows.map((row) => [row.name, unseal(row.encrypted_value) as string]),
    ),
    types: Object.fromEntries(
      rows.filter((row) => row.type).map((row) => [row.name, row.type]),
    ),
  }
}

/** Every name that an app sets itself, also those from before types existed. */
export const ownNames = (config: PlatformConfig) =>
  new Set([
    ...Object.keys(config.runtime.environment),
    ...(config.source.type === 'github'
      ? Object.keys(config.source.config.build_arguments ?? {})
      : []),
    ...Object.keys(config.build_inputs?.secrets ?? {}),
  ])

/** Uploaded files are only served, so nothing of them can read a variable. */
export const usesVariables = (config: PlatformConfig) =>
  config.source.type !== 'static'

/** The settings with what the app gets from its project. Its own ones win. */
export function withShared(
  config: PlatformConfig,
  shared: SharedVariables,
): PlatformConfig {
  if (!usesVariables(config)) return config
  const own = ownNames(config)
  const added = <T>(values: Record<string, T>) =>
    Object.entries(values).filter(([name]) => !own.has(name))
  const environment = added(shared.environment)
  if (!environment.length) return config
  const types = added(shared.types)
  return {
    ...config,
    runtime: {
      ...config.runtime,
      environment: Object.fromEntries([
        ...environment,
        ...Object.entries(config.runtime.environment),
      ]),
    },
    ...(types.length && {
      variable_types: Object.fromEntries([
        ...types,
        ...Object.entries(config.variable_types ?? {}),
      ]),
    }),
  }
}

/** Whether an app would get something else than what it runs with. */
export function sharedChanged(
  config: PlatformConfig,
  running: SharedVariables,
  now: SharedVariables,
) {
  const [before, after] = [running, now].map((shared) => {
    const { runtime, variable_types } = withShared(config, shared)
    return { values: runtime.environment, types: variable_types ?? {} }
  })
  return !isDeepStrictEqual(before, after)
}

/**
 * Before an app leaves its project. What it got becomes its own, so that its
 * next deployment still has it. Call `keep` once it is in the new project.
 */
export async function leaveShared(
  db: Database,
  project: string,
  service: string,
) {
  const shared = await sharedNow(db, project, service)
  await db.query(
    'DELETE FROM project_variable_apps WHERE project=$1 AND service=$2',
    [project, service],
  )
  return {
    shared,
    /** Only the newest version, and the one that a push deploys. */
    keep: async (to: string, slug: string) => {
      if (!Object.keys(shared.environment).length) return
      const { rows } = await db.query(
        `SELECT id,encrypted_config FROM service_revisions v WHERE project=$1 AND service=$2 AND (
           revision_number=(SELECT max(revision_number) FROM service_revisions WHERE project=$1 AND service=$2)
           OR id IN (SELECT service_revision FROM deployments WHERE project=$1 AND application=$2))`,
        [to, slug],
      )
      for (const row of rows)
        await db.query(
          'UPDATE service_revisions SET encrypted_config=$2 WHERE id=$1',
          [row.id, seal(withShared(unseal(row.encrypted_config), shared))],
        )
    },
  }
}
