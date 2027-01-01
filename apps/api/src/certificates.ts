import { createPrivateKey, X509Certificate, type KeyObject } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { seal, unseal } from './platform-secrets.js'

type Database = Pick<PoolClient, 'query'>

export async function migrateCertificates(db: Database) {
  if (
    (await db.query('SELECT version FROM migrations WHERE version=44')).rowCount
  )
    return
  await db.query(`
    -- A certificate someone brought for a hostname. Without one, the server
    -- that receives the visitors gets its own from Let's Encrypt.
    CREATE TABLE domain_certificates (
      hostname text PRIMARY KEY, certificate text NOT NULL,
      encrypted_key text NOT NULL, fingerprint text NOT NULL,
      issuer text NOT NULL, expires timestamptz NOT NULL,
      created_by uuid REFERENCES users ON DELETE SET NULL,
      created timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE proxy_status ADD COLUMN certificate_details jsonb NOT NULL DEFAULT '{}';
    ALTER TABLE proxy_status ADD COLUMN post_quantum boolean;
    -- Public keys and wrapped secrets that servers exchange for WireGuard.
    ALTER TABLE mesh_nodes ADD COLUMN kem jsonb;
    ALTER TABLE mesh_devices ADD COLUMN encrypted_psk text;
    INSERT INTO migrations(version) VALUES(44);
  `)
}

export const certificateBody = z
  .object({
    certificate: z.string().min(1).max(100_000),
    chain: z.string().max(100_000).optional(),
    private_key: z.string().min(1).max(50_000),
  })
  .strict()
export const certificateDetails = z.record(
  z.string().max(253),
  z
    .object({
      source: z.enum(['uploaded', 'automatic']),
      expires: z.iso.datetime().nullable(),
      issuer: z.string().max(200).nullable(),
      error: z.string().max(500).nullable(),
    })
    .strict(),
)

const refuse = (message: string) => new HTTPException(400, { message })
const commonName = (subject: string | undefined) =>
  subject?.match(/^O=(.+)$/m)?.[1] ?? subject?.match(/^CN=(.+)$/m)?.[1] ?? ''

/**
 * Checks what a person pasted and puts it in the order NGINX needs: the
 * certificate of the site first, then each issuer. Messages never repeat input.
 */
export function readCertificate(
  input: z.infer<typeof certificateBody>,
  hostname: string,
  now = Date.now(),
) {
  const blocks =
    `${input.certificate}\n${input.chain ?? ''}`.match(
      /-----BEGIN (?:X509 |TRUSTED )?CERTIFICATE-----[\s\S]+?-----END (?:X509 |TRUSTED )?CERTIFICATE-----/g,
    ) ?? []
  if (!blocks.length)
    throw refuse(
      'The certificate must be text that starts with -----BEGIN CERTIFICATE-----',
    )
  if (blocks.length > 10) throw refuse('This chain has too many certificates')
  let found: X509Certificate[]
  try {
    found = blocks.map((block) => new X509Certificate(block))
  } catch {
    throw refuse('The certificate is damaged or incomplete. Copy it again.')
  }
  const pem = input.private_key.match(
    /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]+?-----END \1PRIVATE KEY-----/,
  )
  if (!pem)
    throw refuse(
      'The private key must be text that starts with -----BEGIN PRIVATE KEY-----',
    )
  if (pem[1] === 'ENCRYPTED ' || /Proc-Type: 4,ENCRYPTED/.test(pem[0]))
    throw refuse(
      'The private key is protected with a passphrase. Remove the passphrase first, for example with: openssl pkey -in key.pem -out plain.pem',
    )
  let key: KeyObject
  try {
    key = createPrivateKey(pem[0])
  } catch {
    throw refuse('The private key is damaged or incomplete. Copy it again.')
  }
  if (
    !['rsa', 'ec'].includes(key.asymmetricKeyType ?? '') ||
    (key.asymmetricKeyDetails?.modulusLength ?? 2048) < 2048
  )
    throw refuse('Browsers need an RSA key of at least 2048 bits or an EC key')
  const leaf = found.find((item) => item.checkPrivateKey(key))
  if (!leaf) throw refuse('This private key belongs to another certificate')
  if (!leaf.checkHost(hostname))
    throw refuse(
      `This certificate is for ${
        leaf.subjectAltName
          ?.split(', ')
          .map((name) => name.replace(/^DNS:/, ''))
          .slice(0, 5)
          .join(', ') || 'another name'
      }, not for ${hostname}`,
    )
  const expires = Date.parse(leaf.validTo)
  if (expires <= now) throw refuse('This certificate has already expired')
  if (Date.parse(leaf.validFrom) > now)
    throw refuse('This certificate is not valid yet')
  const chain = [leaf]
  for (;;) {
    const last = chain.at(-1)!
    const issuer = found.find(
      (item) =>
        !chain.includes(item) &&
        last.checkIssued(item) &&
        last.verify(item.publicKey),
    )
    if (!issuer) break
    chain.push(issuer)
  }
  const selfSigned = leaf.checkIssued(leaf)
  return {
    certificate: chain.map((item) => item.toString().trim()).join('\n') + '\n',
    private_key: key.export({ format: 'pem', type: 'pkcs8' }).toString(),
    fingerprint: leaf.fingerprint256.replaceAll(':', '').toLowerCase(),
    issuer: commonName(leaf.issuer).slice(0, 200) || 'Unknown',
    expires: new Date(expires).toISOString(),
    warning: selfSigned
      ? 'This certificate signed itself, so browsers show a warning.'
      : chain.length === 1
        ? 'The certificate of its issuer is missing. Some devices refuse the site until you add the chain file from your provider.'
        : null,
  }
}

/** The caller has checked that this person may change the hostname. */
export async function saveCertificate(
  db: Database,
  user: string,
  connector: string,
  hostname: string,
  input: z.infer<typeof certificateBody>,
) {
  const value = readCertificate(input, hostname)
  if (
    !(
      await db.query(
        "SELECT 1 FROM connectors WHERE id=$1 AND 'certificates-v1'=ANY(capabilities)",
        [connector],
      )
    ).rowCount
  )
    throw new HTTPException(409, {
      message: 'Update the connector on this server first',
    })
  await db.query(
    `INSERT INTO domain_certificates(hostname,certificate,encrypted_key,fingerprint,issuer,expires,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(hostname) DO UPDATE SET
     certificate=$2,encrypted_key=$3,fingerprint=$4,issuer=$5,expires=$6,created_by=$7,created=now()`,
    [
      hostname,
      value.certificate,
      seal(value.private_key),
      value.fingerprint,
      value.issuer,
      value.expires,
      user,
    ],
  )
  return {
    issuer: value.issuer,
    expires: value.expires,
    warning: value.warning,
  }
}
export const removeCertificate = (db: Database, hostname: string) =>
  db.query('DELETE FROM domain_certificates WHERE hostname=$1', [hostname])

/**
 * Whoever adds a hostname later must not get the certificate of the person who
 * had it before. The same goes for a login in front of it.
 */
export const sweepCertificates = async (db: Database) => {
  for (const table of ['domain_certificates', 'domain_gates'])
    await db.query(
      `DELETE FROM ${table} c WHERE NOT EXISTS(SELECT 1 FROM service_domains WHERE config->>'hostname'=c.hostname AND cloudflare_tunnel IS NULL)
     AND NOT EXISTS(SELECT 1 FROM tunnels WHERE entry->>'hostname'=c.hostname AND entry->>'kind'='domain')`,
    )
}

/** Only names: a server asks for a key once, when it does not have it yet. */
export async function uploadedCertificates(db: Database, hostnames: string[]) {
  return (
    await db.query(
      'SELECT hostname,fingerprint FROM domain_certificates WHERE hostname=ANY($1) ORDER BY hostname',
      [hostnames],
    )
  ).rows as { hostname: string; fingerprint: string }[]
}
export async function certificateFor(db: Database, hostname: string) {
  const row = (
    await db.query(
      'SELECT certificate,encrypted_key,fingerprint FROM domain_certificates WHERE hostname=$1',
      [hostname],
    )
  ).rows[0]
  return row
    ? {
        certificate: row.certificate as string,
        private_key: unseal(row.encrypted_key) as string,
        fingerprint: row.fingerprint as string,
      }
    : undefined
}
