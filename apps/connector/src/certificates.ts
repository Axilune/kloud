import { createPrivateKey, X509Certificate } from 'node:crypto'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'

export interface CertificateFile {
  source: 'uploaded' | 'automatic'
  fingerprint: string
  expires: string
  issuer: string | null
  // Renewed when a third of its life is left, as Let's Encrypt recommends.
  due: boolean
  /** From another server, until this one has its own. */
  moved?: boolean
}
const organization = (issuer: string) =>
  issuer.match(/^O=(.+)$/m)?.[1] ?? issuer.match(/^CN=(.+)$/m)?.[1] ?? null

/** Undefined when NGINX could not use the file for this name right now. */
export function readCertificate(
  pem: Buffer | string,
  hostname: string,
  source: CertificateFile['source'],
  now = Date.now(),
): CertificateFile | undefined {
  const leaf = new X509Certificate(pem)
  const from = Date.parse(leaf.validFrom),
    to = Date.parse(leaf.validTo)
  if (to <= now || from > now || !leaf.checkHost(hostname)) return
  return {
    source,
    fingerprint: leaf.fingerprint256.replaceAll(':', '').toLowerCase(),
    expires: new Date(to).toISOString(),
    issuer: organization(leaf.issuer)?.slice(0, 200) ?? null,
    due: to - now < (to - from) / 3,
  }
}

/** Keeps the certificates that people uploaded in step with the API. */
export async function syncUploaded(
  root: string,
  wanted: { hostname: string; fingerprint: string }[],
  fetchOne: (
    hostname: string,
  ) => Promise<{ certificate: string; private_key: string }>,
) {
  const folder = join(root, 'uploaded')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const failed = new Map<string, string>()
  for (const name of await readdir(folder))
    if (!wanted.some((item) => item.hostname === name))
      await rm(join(folder, name), { recursive: true, force: true })
  for (const { hostname, fingerprint } of wanted) {
    const target = join(folder, hostname)
    const current = await readFile(join(target, 'fullchain.pem'))
      .then((pem) => readCertificateFingerprint(pem))
      .catch(() => undefined)
    if (current === fingerprint) continue
    // One that cannot be installed must not stop the other domains.
    try {
      const value = await fetchOne(hostname)
      // NGINX refuses its whole configuration when the two do not belong together.
      if (
        !new X509Certificate(value.certificate).checkPrivateKey(
          createPrivateKey(value.private_key),
        )
      )
        throw new Error(`The certificate of ${hostname} does not match its key`)
      const next = join(folder, `.${hostname}.new`)
      await rm(next, { recursive: true, force: true })
      await mkdir(next, { mode: 0o700 })
      await writeFile(join(next, 'fullchain.pem'), value.certificate, {
        mode: 0o600,
      })
      await writeFile(join(next, 'privkey.pem'), value.private_key, {
        mode: 0o600,
      })
      await chmod(next, 0o700)
      await rm(target, { recursive: true, force: true })
      await rename(next, target)
    } catch (error) {
      failed.set(
        hostname,
        `The certificate you uploaded could not be installed: ${(error as Error).message}`.slice(
          0,
          500,
        ),
      )
    }
  }
  return failed
}
const readCertificateFingerprint = (pem: Buffer) =>
  new X509Certificate(pem).fingerprint256.replaceAll(':', '').toLowerCase()

/** Turns the answer of Certbot into something a person can act on. */
export function certificateProblem(output: string, hostname: string) {
  const detail = output.match(/^\s*Detail: (.+)$/m)?.[1] ?? ''
  const text = `${detail}\n${output}`
  const retry = 'Kloud tries again every 15 minutes.'
  // Certbot says this first, so without it the download failed.
  if (
    !/Saving debug log|Detail:/.test(output) &&
    /docker: |pull access|toomanyrequests|no such host/i.test(output)
  )
    return `This server could not download the program that gets certificates. Check its internet connection. ${retry}`
  if (/rejectedIdentifier|public suffix|Cannot issue for/i.test(output))
    return `Let's Encrypt only gives certificates for public domains, which ${hostname} is not. Upload your own certificate, or turn off HTTPS.`
  if (/rateLimited|too many (certificates|failed|new orders)/i.test(output)) {
    const after = output.match(/retry after ([0-9-]+ [0-9:]+ UTC)/i)?.[1]
    return `Let's Encrypt allows only a few tries per hour and week for a domain. ${after ? `It accepts the next one after ${after}.` : retry}`
  }
  if (/NXDOMAIN|No valid IP addresses|no valid A records/i.test(text))
    return `${hostname} has no DNS record yet. Add a type A record that leads to this server. ${retry}`
  if (/\bCAA\b/.test(text))
    return `The DNS settings of ${hostname} (a CAA record) do not allow Let's Encrypt. Add letsencrypt.org there, or upload your own certificate.`
  if (/SERVFAIL|DNS problem|query timed out looking up/i.test(text))
    return `The DNS server of ${hostname} did not answer correctly. ${retry}`
  if (
    /Timeout during connect|Connection refused|Error getting validation data|Fetching http/i.test(
      text,
    ) &&
    !/Invalid response/i.test(text)
  )
    return `Let's Encrypt could not reach this server at ${hostname}. Open port 80 in the firewall or router, and check that the DNS record leads here. ${retry}`
  if (/Invalid response|unauthorized/i.test(text))
    return `${hostname} leads to another server or a proxy in front of it, so Let's Encrypt did not find Kloud there. Check the DNS record. ${retry}`
  return `Let's Encrypt did not give a certificate${detail ? `: ${detail.slice(0, 250)}` : ''}. ${retry}`
}

/**
 * Passes on the certificate that this server got for a domain, or keeps one
 * from a server where the domain was before. Certbot replaces it when it is due.
 */
export async function shipCertificate(
  config: { deploymentsDir: string },
  hostname: string,
  files?: { certificate: string; private_key: string },
) {
  const root = resolve(config.deploymentsDir, 'proxy')
  if (!files) {
    for (const folder of [join('certificates', 'live'), 'moved'])
      try {
        const certificate = await readFile(
          join(root, folder, hostname, 'fullchain.pem'),
          'utf8',
        )
        if (!readCertificate(certificate, hostname, 'automatic')) continue
        return {
          files: {
            certificate,
            private_key: await readFile(
              join(root, folder, hostname, 'privkey.pem'),
              'utf8',
            ),
          },
        }
      } catch {}
    return { files: null }
  }
  if (
    !readCertificate(files.certificate, hostname, 'automatic') ||
    !new X509Certificate(files.certificate).checkPrivateKey(
      createPrivateKey(files.private_key),
    )
  )
    throw new Error(`The certificate does not fit ${hostname}`)
  const target = join(root, 'moved', hostname)
  await rm(target, { recursive: true, force: true })
  await mkdir(target, { recursive: true, mode: 0o700 })
  await writeFile(join(target, 'fullchain.pem'), files.certificate, {
    mode: 0o600,
  })
  await writeFile(join(target, 'privkey.pem'), files.private_key, {
    mode: 0o600,
  })
  return { ok: true }
}
