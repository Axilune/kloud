import { z } from 'zod'

// Docker network, container and host name used on every connected server.
export const meshName = 'kloud-mesh'
export const meshSubnet = '100.127.0.0/16'
export const meshPort = 51820
// Domains get ports from the second range, so the two can never collide.
export const meshServicePorts = { min: 1024, max: 29999 }
export const meshRoutePorts = { min: 30000, max: 39999 }

// Addresses for personal devices such as laptops and phones.
export const meshDeviceNumbers = { min: 64000, max: 65000 }

export const meshAddress = (number) => `100.127.${number >> 8}.${number & 255}`

const port = z.number().int().min(1).max(65535)
const protocol = z.enum(['tcp', 'udp'])
const hostname = z
  .string()
  .max(253)
  .regex(/^(?=.*[a-zA-Z0-9])[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/)
const wireguardKey = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)
const base64 = (length) =>
  z
    .string()
    .max(Math.ceil(length / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
/**
 * WireGuard has no post-quantum handshake, but it mixes in a preshared key.
 * Two servers agree on one with ML-KEM-768. The server with the lower WireGuard
 * key chooses it and sends it wrapped for the other, so Kloud only ever passes
 * on public keys and wrapped secrets.
 */
export const meshKemSchema = z
  .object({
    public_key: base64(1184),
    // By the WireGuard key of the other server. `for` names its ML-KEM key.
    wrapped: z
      .record(
        wireguardKey,
        z
          .object({ for: z.string().max(64), ciphertext: base64(1088) })
          .strict(),
      )
      .default({}),
    // Wrapped secrets this server uses, by the WireGuard key of the sender.
    accepted: z.record(wireguardKey, z.string().max(64)).default({}),
  })
  .strict()
const container = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}$/)
/** `host` or `host:port` that other servers use to reach this one. */
export const meshEndpointSchema = z
  .string()
  .trim()
  .max(260)
  .transform((value, ctx) => {
    const [host, raw, extra] = value.split(':')
    const number = raw === undefined ? meshPort : Number(raw)
    if (
      extra !== undefined ||
      !hostname.safeParse(host).success ||
      !port.safeParse(number).success
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Enter a public IPv4 address or hostname, optionally with a port',
      })
      return z.NEVER
    }
    return `${host}:${number}`
  })
export const meshTargetSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('address'),
      host: hostname.refine(
        (value) => value !== 'localhost' && !value.startsWith('127.'),
        'Use an address on the network of that server, not localhost',
      ),
      port,
    })
    .strict(),
  z.object({ kind: z.literal('container'), container, port }).strict(),
  // A program that runs directly on the server, outside Docker.
  z.object({ kind: z.literal('server'), port }).strict(),
])
/** Also the Kloud dashboard itself, which only the private network may show. */
export const meshSharedTargetSchema = z.union([
  meshTargetSchema,
  z.object({ kind: z.literal('dashboard'), port }).strict(),
])
export const meshServeSchema = z.object({
  key: z.string().uuid(),
  port,
  local: z.boolean(),
  // The only servers it is meant for. Everyone in the network when left out.
  sources: z.array(z.cidrv4()).max(1000).optional(),
  protocol: protocol.optional(),
  gateway: z.boolean().optional(),
  dashboard: z.boolean().optional(),
  host: z.string().max(253).optional(),
  container: container.optional(),
  network: z.string().max(256).optional(),
  project: z.string().optional(),
  service: z.string().optional(),
  target_port: port,
})
export const meshStateSchema = z.object({
  // Null when an administrator has not added this server to the network.
  node: z
    .object({ address: z.ipv4(), listen_port: port.nullable() })
    .nullable(),
  desired: z.string().max(64),
  // Whether this API knows what `kem` in a report means.
  post_quantum: z.boolean().optional(),
  peers: z.array(
    z.object({
      public_key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
      endpoint: z.string().max(260).nullable(),
      allowed_ips: z.array(z.ipv4()).min(1),
      keepalive: z.boolean(),
      // For a phone or laptop, whose app cannot agree on one by itself.
      preshared_key: wireguardKey.optional(),
      kem: z
        .object({
          public_key: base64(1184),
          ciphertext: base64(1088).optional(),
          accepted: z.string().max(64).optional(),
        })
        .optional(),
    }),
  ),
  // Services on other servers that this one can use.
  listen: z.array(
    z.object({ port, address: z.ipv4(), protocol: protocol.optional() }),
  ),
  // Services on this server that other servers can use.
  serve: z.array(meshServeSchema),
  // Ports this server opens to the internet.
  publish: z.array(
    z.object({
      key: z.string().uuid(),
      protocol,
      port,
      mesh_port: port,
      proxy_protocol: z.boolean(),
      sources: z.array(z.string().max(64)).max(100),
    }),
  ),
})
export const meshReportSchema = z
  .object({
    public_key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
    applied: z.string().max(64).nullable(),
    error: z.string().max(500).nullable(),
    handshakes: z.record(z.string().max(44), z.number().int().nonnegative()),
    services: z.record(z.string().uuid(), z.string().max(300)),
    // Published ports; an empty string means the port is open.
    ports: z.record(z.string().uuid(), z.string().max(300)).default({}),
    kem: meshKemSchema.optional(),
  })
  .strict()

/** Plain HTTP is only acceptable inside the encrypted server network. */
export function storageEndpointAllowed(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.hostname === meshName)) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  )
}
