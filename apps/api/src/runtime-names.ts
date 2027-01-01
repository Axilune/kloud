/**
 * Containers and storage are named after the project an app started in. Both
 * stay when the app moves, so servers keep hearing the old names.
 */
import type { PoolClient } from 'pg'

type Database = Pick<PoolClient, 'query'>
/** For queries on a table `d` with the current project and service. */
export const startedAs = `
  (SELECT COALESCE(a.runtime_project,a.project_slug) FROM services a WHERE a.project_slug=d.project AND a.slug=d.service) AS project,
  (SELECT COALESCE(a.runtime_service,a.slug) FROM services a WHERE a.project_slug=d.project AND a.slug=d.service) AS service`
export async function startedNames(
  db: Database,
  project: string,
  service: string,
) {
  const row = (
    await db.query(
      'SELECT runtime_project,runtime_service,storage FROM services WHERE project_slug=$1 AND slug=$2',
      [project, service],
    )
  ).rows[0]
  return {
    project: (row?.runtime_project ?? project) as string,
    service: (row?.runtime_service ?? service) as string,
    storage: (row?.storage ?? {}) as Record<string, string>,
  }
}
/** The names in a job, and whose private networks it joins. */
export async function jobNames(db: Database, project: string, service: string) {
  return { ...(await startedNames(db, project, service)), network: project }
}
export async function containerName(
  db: Database,
  project: string,
  service: string,
) {
  const names = await startedNames(db, project, service)
  return `kloud-${names.project}-${names.service}`
}
/** How the proxy of a server calls an app in its reports. */
export async function routeName(
  db: Database,
  project: string,
  service: string,
) {
  const names = await startedNames(db, project, service)
  return `${names.project}/${names.service}`
}
/** Backup places a database brought along, for the table `d` with places. */
export const keptPlace = (resource: string) =>
  `EXISTS(SELECT 1 FROM backup_destination_databases k WHERE k.destination=d.id AND k.resource=${resource})`
