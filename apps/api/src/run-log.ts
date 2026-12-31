import { pool } from './db.js'
import { redact, unseal } from './platform-secrets.js'

/** Build output can repeat the secrets of an app, which readers may not see. */
export async function safeRunLog(run: string, log: string) {
  const row = (
    await pool.query(
      'SELECT v.encrypted_config,r.encrypted_dispatch_secrets FROM service_runs r JOIN service_revisions v ON v.id=r.revision WHERE r.id=$1',
      [run],
    )
  ).rows[0]
  const dispatch = row.encrypted_dispatch_secrets
    ? (unseal(row.encrypted_dispatch_secrets) as string[])
    : []
  return dispatch
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce(
      (text, secret) => text.split(secret).join('[redacted]'),
      redact(log, unseal(row.encrypted_config)),
    )
}
