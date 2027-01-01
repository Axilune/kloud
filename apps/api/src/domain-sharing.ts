import { dnsActions, dnsTypes } from '@kloud/protocol/dns'
import type { PoolClient } from 'pg'

/** Everything that Kloud can do with the records of one domain. */
export const wholeZone = JSON.stringify([
  {
    kind: 'zone',
    target: null,
    types: [...dnsTypes],
    actions: [...dnsActions],
  },
])
/** A project that is made later can use the domains for all projects too. */
export async function shareDomains(
  db: Pick<PoolClient, 'query'>,
  project: string,
) {
  await db.query(
    `INSERT INTO dns_delegations(zone_id,project_slug,rules)
     SELECT z.id,p.slug,$2::jsonb FROM dns_zones z JOIN dns_providers d ON d.id=z.provider_id CROSS JOIN projects p
     WHERE d.all_projects AND d.owner_project IS NULL AND p.slug=$1 AND p.space IS NULL ON CONFLICT DO NOTHING`,
    [project, wholeZone],
  )
}
