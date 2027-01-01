import { mkdir, writeFile, rename, readFile, chmod } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { domainSchema, type Domain } from '@kloud/protocol/platform'
import { meshName } from '@kloud/protocol/mesh'
import {
  certificateProblem,
  readCertificate,
  syncUploaded,
  type CertificateFile,
} from './certificates.js'
import type { ConnectorConfig } from './config.js'
import { engine, dockerHost, runCommand } from './deployment-process.js'
import { platformPost } from './platform.js'
import { nextRound, routeNetwork } from './handover.js'
import {
  gateCookie,
  gateName,
  gatePath,
  gatePort,
  gateSchema,
  type Gate,
  type GateMode,
} from '@kloud/protocol/gate'
import { runGate } from './gate.js'

export function renderNginx(
  routes: {
    config: Domain
    address: string
    certificate?: CertificateFile | boolean
    external?: boolean
    /** Where logins for this domain are checked. */
    gate?: { address: string; mode: GateMode; open: string[] }
  }[],
  revision: string,
) {
  if (!/^[a-f0-9]{64}$/.test(revision))
    throw new Error('Invalid proxy revision')
  const hosts = new Map<string, typeof routes>()
  for (const route of routes) {
    domainSchema.parse(route.config)
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(route.address))
      throw new Error('Proxy upstream must be an IPv4 container endpoint')
    const list = hosts.get(route.config.hostname) ?? []
    list.push(route)
    hosts.set(route.config.hostname, list)
  }
  const challenge =
    'location ^~ /.well-known/acme-challenge/ { root /var/www/acme; }'
  // Otherwise the first domain answers, and so shows its name to everyone who
  // scans the address of this server.
  const unknown =
    'server { listen 443 ssl default_server; server_name _; ssl_reject_handshake on; }'
  const servers = [...hosts]
    .map(([hostname, targets]) => {
      const tls = targets.every((t) => t.certificate)
      // All paths of a domain share one login, so no target is left open.
      const gate = targets.find((target) => target.gate)?.gate
      if (gate && !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(gate.address))
        throw new Error('The login must have an IPv4 address')
      // The app decides how large an upload may be, not the proxy.
      const pass = (
        { config, address, external }: (typeof targets)[number],
        match: string,
        open = false,
      ) =>
        `location ${match} { ${!gate ? '' : open ? `${plainPath} proxy_set_header Cookie $kloud_cookie; ` : `auth_request ${gatePath}/check; proxy_set_header Cookie $kloud_cookie; ${gate.mode === 'form' ? 'error_page 401 = @kloud_login;' : 'proxy_set_header Authorization "";'} `}proxy_pass http://${address}:${config.port}; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $connection_upgrade; proxy_read_timeout 3600s; client_max_body_size 0; proxy_request_buffering off;${external ? ' proxy_send_timeout 3600s; proxy_buffering off;' : ''} }`
      const isOpen = (path: string) =>
        !!gate?.open.some((item) => path.startsWith(`${item}/`))
      const locations = [
        ...targets.map((target) =>
          pass(target, target.config.path, isOpen(target.config.path)),
        ),
        ...(gate?.open ?? []).flatMap((path) => {
          // The app that would answer there anyway.
          const target = targets
            .filter((item) => path.startsWith(item.config.path))
            .sort((a, b) => b.config.path.length - a.config.path.length)[0]
          return target
            ? [
                pass(target, `= ${path}`, true),
                ...(targets.some((item) => item.config.path === `${path}/`)
                  ? []
                  : [pass(target, `${path}/`, true)]),
              ]
            : []
        }),
        ...(gate ? gateLocations(hostname, gate) : []),
      ].join('\n')
      const first = targets[0]!.certificate
      const folder =
        typeof first === 'object' && first.source === 'uploaded'
          ? `/etc/kloud/uploaded/${hostname}`
          : typeof first === 'object' && first.moved
            ? `/etc/kloud/moved/${hostname}`
            : `/etc/letsencrypt/live/${hostname}`
      const http =
        gate && !tls
          ? // Without HTTPS the login would be readable, so nothing is open yet.
            `location / { default_type text/plain; return 503 'This site is waiting for its certificate.'; }`
          : tls && (gate || targets.every((t) => t.config.redirect))
            ? 'location / { return 308 https://$host$request_uri; }'
            : locations
      return `server { listen 80; server_name ${hostname}; ${challenge} ${http} }\n${tls ? `server { listen 443 ssl; server_name ${hostname}; ssl_certificate ${folder}/fullchain.pem; ssl_certificate_key ${folder}/privkey.pem; ${locations} }` : ''}`
    })
    .join('\n')
  // Without `ssl_ecdh_curve`, NGINX offers what OpenSSL prefers. From 3.5 on
  // that is X25519MLKEM768 first, and X25519 for browsers without it.
  return `worker_processes auto;\nerror_log /dev/stderr warn;\npid /var/run/nginx.pid;\nevents { worker_connections 4096; }\nhttp { access_log /dev/stdout; map $http_upgrade $connection_upgrade { default upgrade; '' close; } ${cookieMap} server_names_hash_bucket_size 512; server { listen 8081; location = /revision { return 200 '${revision}'; } } server { listen 80 default_server; server_name _; ${challenge} location / { return 404; } } ${unknown} ${servers} }\n`
}

// Unusual spellings could name another path for the app than for NGINX.
const plainPath =
  'if ($request_uri ~* "^[^?]*(?:\\.\\.|//|;|%2e|%2f|%5c|%25|%3b|%00)") { return 403; }'
/** What the app gets, without the cookie of the login. */
const cookieMap = `map $http_cookie $kloud_cookie { default $http_cookie; "~^${gateCookie}=[^;]*(?:;\\s*(?<kloud_rest>.*))?$" $kloud_rest; "~^(?<kloud_before>.*?);\\s*${gateCookie}=[^;]*(?<kloud_after>.*)$" $kloud_before$kloud_after; }`
function gateLocations(
  hostname: string,
  gate: { address: string; mode: GateMode },
) {
  // Every one of these headers is set each time, so visitors cannot send them.
  const ask = (kind: string, uri = '""') =>
    `proxy_pass http://${gate.address}:${gatePort}; proxy_http_version 1.1; proxy_set_header Connection ""; proxy_set_header Upgrade ""; proxy_set_header Host ${hostname}; proxy_set_header X-Gate-Ask "${kind}"; proxy_set_header X-Gate-Host ${hostname}; proxy_set_header X-Gate-Ip $remote_addr; proxy_set_header X-Gate-Uri ${uri}; proxy_set_header X-Gate-Method $request_method;`
  const noBody =
    'client_max_body_size 0; proxy_method GET; proxy_pass_request_body off; proxy_set_header Content-Length "";'
  return [
    `location = ${gatePath}/check { internal; ${noBody} ${ask('check')} }`,
    ...(gate.mode === 'form'
      ? [
          `location ^~ ${gatePath}/ { client_max_body_size 8k; ${ask('page')} }`,
          `location @kloud_login { ${noBody} ${ask('page', '$request_uri')} }`,
        ]
      : []),
  ]
}

class RouteError extends Error {}
export async function proxyWorker(
  config: ConnectorConfig,
  signal: AbortSignal,
) {
  const root = resolve(config.deploymentsDir, 'proxy'),
    name = 'kloud-nginx'
  await mkdir(root, { recursive: true, mode: 0o700 })
  await mkdir(join(root, 'acme'), { recursive: true, mode: 0o755 })
  await chmod(join(root, 'acme'), 0o755)
  await mkdir(join(root, 'certificates'), { recursive: true, mode: 0o700 })
  const docker = ['--host', dockerHost(config.dockerSocket)]
  const image = process.env.PROXY_NGINX_IMAGE ?? 'nginx:stable-alpine'
  let certificates: Record<string, 'ready' | 'pending' | 'error'> = {}
  let details: Record<
    string,
    Pick<CertificateFile, 'source' | 'issuer'> & {
      expires: string | null
      error: string | null
    }
  > = {}
  let postQuantum: boolean | null = null
  let applied: string | null = null,
    error: string | null = null,
    activeHash = ''
  const retry = new Map<string, number>(),
    failing = new Map<string, string>()
  const run = async (args: string[], keep = 500, timeout = 120000) => {
    let output = ''
    try {
      return await runCommand(
        'docker',
        [...docker, ...args],
        root,
        AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
        (text) => {
          output = (output + text).slice(-8000)
        },
      )
    } catch {
      throw new Error(
        output.trim().slice(-keep) ||
          'NGINX command failed; check image availability, free ports 80/443, and host directory permissions',
      )
    }
  }
  /** Hybrid key exchange needs OpenSSL 3.5, which older images do not have. */
  async function hybrid(where: string[]) {
    let text = ''
    await runCommand(
      'docker',
      [...docker, ...where, 'nginx', '-V'],
      root,
      AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      (part) => {
        text = (text + part).slice(-8000)
      },
    ).catch(() => {})
    const version =
      text.match(/running with OpenSSL (\d+)\.(\d+)/) ??
      text.match(/built with OpenSSL (\d+)\.(\d+)/)
    const [major, minor] = (version ?? []).slice(1).map(Number)
    return major! > 3 || (major === 3 && minor! >= 5)
  }
  async function preparePostQuantum() {
    if (await hybrid(['exec', name])) return true
    const fresh = ['run', '--rm', '--network', 'none', image]
    if (!(await hybrid(fresh))) {
      await run(['pull', image]).catch(() => {})
      if (!(await hybrid(fresh))) return false
    }
    // Visitors notice this for a moment, so it only happens when it is needed.
    const old = await engine(
      config.dockerSocket,
      'GET',
      `/containers/${name}/json`,
    ).catch(() => undefined)
    if (old?.Config.Labels?.['kloud.proxy'] === 'true') {
      await run(['rm', '--force', name])
      activeHash = ''
    }
    return true
  }
  const mount = [
    '--mount',
    `type=bind,source=${root},target=/etc/kloud,readonly`,
    '--mount',
    `type=bind,source=${join(root, 'acme')},target=/var/www/acme,readonly`,
    '--mount',
    `type=bind,source=${join(root, 'certificates')},target=/etc/letsencrypt,readonly`,
  ]
  async function activate(content: string) {
    await writeFile(join(root, 'candidate.conf'), content)
    await run([
      'run',
      '--rm',
      '--label',
      'kloud.internal=true',
      ...mount,
      image,
      'nginx',
      '-t',
      '-c',
      '/etc/kloud/candidate.conf',
    ])
    let old: string | undefined
    try {
      old = await readFile(join(root, 'active.conf'), 'utf8')
    } catch {}
    await rename(join(root, 'candidate.conf'), join(root, 'active.conf'))
    try {
      let proxy: any
      try {
        proxy = await engine(
          config.dockerSocket,
          'GET',
          `/containers/${name}/json`,
        )
      } catch (e) {
        if (!(
          e instanceof Error && e.message.startsWith('Docker GET failed (404):')
        ))
          throw e
      }
      if (proxy) {
        if (
          proxy.Config.Labels?.['kloud.internal'] !== 'true' ||
          proxy.Config.Labels?.['kloud.proxy'] !== 'true'
        )
          throw new Error('Proxy container name is already occupied')
        if (!proxy.State.Running)
          await engine(config.dockerSocket, 'POST', `/containers/${name}/start`)
        await run([
          'exec',
          name,
          'nginx',
          '-s',
          'reload',
          '-c',
          '/etc/kloud/active.conf',
        ])
      } else {
        await run([
          'run',
          '--detach',
          '--name',
          name,
          '--label',
          'kloud.internal=true',
          '--label',
          'kloud.proxy=true',
          '--restart',
          'unless-stopped',
          '--publish',
          '80:80',
          '--publish',
          '443:443',
          ...mount,
          image,
          'nginx',
          '-g',
          'daemon off;',
          '-c',
          '/etc/kloud/active.conf',
        ])
      }
      const revision = content.match(/return 200 '([a-f0-9]{64})'/)?.[1]
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          if (
            (
              await run([
                'exec',
                name,
                'wget',
                '-qO-',
                'http://127.0.0.1:8081/revision',
              ])
            ).trim() === revision
          )
            return
        } catch {}
        await delay(300, undefined, { signal })
      }
      throw new Error('Proxy did not activate the expected revision')
    } catch (e) {
      if (old) {
        await writeFile(join(root, 'restore.conf'), old)
        await rename(join(root, 'restore.conf'), join(root, 'active.conf'))
        await run([
          'exec',
          name,
          'nginx',
          '-s',
          'reload',
          '-c',
          '/etc/kloud/active.conf',
        ]).catch(() => {})
      }
      throw e
    }
  }
  // An API from before this feature refuses the extra field.
  let gated = true,
    partial = false,
    detailed = false,
    skipped: string[] = []
  while (!signal.aborted) {
    try {
      const state = await platformPost(
        config,
        'proxy',
        {
          applied,
          error,
          certificates,
          ...(partial ? { skipped } : {}),
          ...(detailed
            ? { certificate_details: details, post_quantum: postQuantum }
            : {}),
        },
        signal,
      )
      const targets: {
        config: Domain
        address: string
        certificate?: CertificateFile
        external?: boolean
        gate?: { address: string; mode: GateMode; open: string[] }
      }[] = []
      detailed = Array.isArray(state.uploaded)
      let broken = new Map<string, string>()
      if (detailed)
        broken = await syncUploaded(
          root,
          state.uploaded.map((item: { hostname: string }) => ({
            ...item,
            // Becomes a folder name, so only what a domain may look like.
            hostname: domainSchema.parse({
              hostname: item.hostname,
              port: 1,
              container: 'x',
            }).hostname,
          })),
          (hostname) =>
            platformPost(config, 'certificate', { hostname }, signal),
        )
      const nextCertificates: typeof certificates = {}
      const networks = new Set<string>()
      partial = state.partial === true
      const left: string[] = []
      const gates = new Map<string, Gate>()
      for (const route of state.routes)
        if (route.gate)
          gates.set(route.config.hostname, gateSchema.parse(route.gate))
      let gateAddress: string | undefined, gateProblem: string | undefined
      if (gates.size || gated)
        try {
          gateAddress = await runGate(config, signal, gates)
          gated = gates.size > 0
        } catch (error) {
          gateProblem = (error as Error).message
        }
      for (const route of state.routes) {
        try {
          const domain = domainSchema.parse(route.config)
          const gate = gates.get(domain.hostname)
          // Without its login, a domain stays closed.
          if (gate && !gateAddress)
            throw new RouteError(gateProblem ?? 'The login did not start')
          // The container runs on another server. Its private network container
          // checks ownership there; this one only hands over the traffic.
          const remote = typeof route.mesh_port === 'number'
          const target = await engine(
            config.dockerSocket,
            'GET',
            `/containers/${encodeURIComponent(remote ? meshName : domain.container)}/json`,
          )
          if (
            remote
              ? target.Config.Labels?.['kloud.mesh'] !== 'true'
              : target.Config.Labels?.['kloud.project'] !== route.project ||
                target.Config.Labels?.['kloud.application'] !== route.service ||
                target.Config.Labels?.['kloud.internal'] === 'true'
          )
            throw new RouteError('Route target is not owned by its service')
          const attached = target.NetworkSettings.Networks ?? {}
          const network = remote
            ? meshName
            : routeNetwork(target, domain.network)
          const address = network && attached[network]?.IPAddress
          if (!address)
            throw new RouteError(
              'Route network is not attached to its container',
            )
          networks.add(network)
          if (gate) networks.add(gateName)
          let certificate: CertificateFile | undefined
          if (domain.https)
            for (const [source, folder, moved] of [
              ['uploaded', join(root, 'uploaded')],
              ['automatic', join(root, 'certificates', 'live')],
              // From the server where this domain was before.
              ['automatic', join(root, 'moved'), true],
            ] as const)
              try {
                const found = readCertificate(
                  await readFile(
                    join(folder, domain.hostname, 'fullchain.pem'),
                  ),
                  domain.hostname,
                  source,
                )
                if (found) certificate ??= moved ? { ...found, moved } : found
              } catch {}
          if (domain.https)
            nextCertificates[domain.hostname] = certificate
              ? 'ready'
              : 'pending'
          targets.push({
            config: remote ? { ...domain, port: route.mesh_port } : domain,
            address,
            certificate,
            ...(route.external ? { external: true } : {}),
            ...(gate
              ? {
                  gate: {
                    address: gateAddress!,
                    mode: gate.mode,
                    open: gate.open,
                  },
                }
              : {}),
          })
        } catch (error) {
          // One broken app must not hold up the domains of everyone else.
          // Without an answer from Docker, nothing is known about any of them.
          const known =
            error instanceof RouteError ||
            (error as Error).message?.startsWith('Docker GET failed (404):')
          if (!partial || !known) throw error
          left.push(`${route.project}/${route.service}`)
        }
      }
      certificates = nextCertificates
      postQuantum ??= targets.length ? await preparePostQuantum() : null
      const hash = createHash('sha256')
        // A new certificate has another fingerprint, so NGINX reloads it.
        .update(
          JSON.stringify(
            targets.map(({ certificate, ...target }) => [
              target,
              certificate?.source,
              certificate?.fingerprint,
            ]),
          ),
        )
        .digest('hex')
      if (hash !== activeHash) {
        // Bootstrap the challenge server before certificate issuance.
        let exists = false
        try {
          await engine(config.dockerSocket, 'GET', `/containers/${name}/json`)
          exists = true
        } catch (e) {
          if (!(
            e instanceof Error &&
            e.message.startsWith('Docker GET failed (404):')
          ))
            throw e
        }
        // Ports 80 and 443 stay free on hosts that have no domains.
        if (!exists && targets.length) {
          const containers = await engine(
            config.dockerSocket,
            'GET',
            '/containers/json',
          )
          if (
            containers.some((c: any) =>
              c.Ports?.some(
                (p: any) => p.PublicPort === 80 || p.PublicPort === 443,
              ),
            )
          )
            throw new Error('Ports 80 or 443 are occupied by another container')
          await activate(renderNginx([], hash))
        }
        for (const network of networks) {
          const proxy = await engine(
            config.dockerSocket,
            'GET',
            `/containers/${name}/json`,
          )
          if (!proxy.NetworkSettings.Networks?.[network])
            await engine(
              config.dockerSocket,
              'POST',
              `/networks/${encodeURIComponent(network)}/connect`,
              { Container: name },
            )
        }
        if (exists || targets.length) await activate(renderNginx(targets, hash))
        activeHash = hash
      }
      const names = new Map(
        targets
          .filter((target) => target.config.https)
          .map((target) => [target.config.hostname, target.certificate]),
      )
      // These share a certificate that the dashboard gets. One of their own
      // would put the name into public lists.
      const held = new Set<string>(state.held ?? [])
      for (const [hostname, certificate] of names) {
        if (held.has(hostname)) {
          failing.delete(hostname)
          continue
        }
        if (
          certificate &&
          (certificate.source === 'uploaded' || !certificate.due)
        )
          continue
        // Let's Encrypt blocks names that fail too often.
        if ((retry.get(hostname) ?? 0) > Date.now()) continue
        retry.set(hostname, Date.now() + 15 * 60 * 1000)
        try {
          await run(
            [
              'run',
              '--rm',
              '--label',
              'kloud.internal=true',
              '--mount',
              `type=bind,source=${join(root, 'acme')},target=/var/www/acme`,
              '--mount',
              `type=bind,source=${join(root, 'certificates')},target=/etc/letsencrypt`,
              process.env.PROXY_CERTBOT_IMAGE ?? 'certbot/certbot:latest',
              'certonly',
              '--non-interactive',
              '--agree-tos',
              '--register-unsafely-without-email',
              '--cert-name',
              hostname,
              // Only when Kloud found it due, whatever Certbot itself prefers.
              '--force-renewal',
              // Another ACME provider, or a test server.
              ...(process.env.PROXY_ACME_SERVER
                ? ['--server', process.env.PROXY_ACME_SERVER]
                : []),
              '--webroot',
              '-w',
              '/var/www/acme',
              '-d',
              hostname,
            ],
            8000,
            300000,
          )
          activeHash = ''
          // Also limits how often a certificate that stays due is replaced.
          if (certificate) retry.set(hostname, Date.now() + 24 * 60 * 60 * 1000)
          else retry.delete(hostname)
          failing.delete(hostname)
        } catch (e) {
          if (signal.aborted) throw e
          failing.set(
            hostname,
            certificateProblem((e as Error).message, hostname).slice(0, 500),
          )
        }
      }
      for (const hostname of failing.keys())
        if (!names.has(hostname)) failing.delete(hostname)
        else if (certificates[hostname] === 'pending')
          certificates[hostname] = 'error'
      details = Object.fromEntries(
        [...names].map(([hostname, certificate]) => [
          hostname,
          {
            source: certificate?.source ?? 'automatic',
            expires: certificate?.expires ?? null,
            issuer: certificate?.issuer ?? null,
            error:
              certificate?.source === 'uploaded'
                ? null
                : (broken.get(hostname) ?? failing.get(hostname) ?? null),
          },
        ]),
      )
      applied = activeHash ? state.desired : null
      skipped = [...new Set(left)].sort()
      error = null
    } catch (e) {
      error =
        e instanceof Error
          ? e.message.slice(0, 500)
          : 'Proxy reconciliation failed'
    }
    await nextRound('proxy', 5000, signal)
  }
}
