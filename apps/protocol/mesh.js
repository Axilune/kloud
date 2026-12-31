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
  peers: z.array(
    z.object({
      public_key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
      endpoint: z.string().max(260).nullable(),
      allowed_ips: z.array(z.ipv4()).min(1),
      keepalive: z.boolean(),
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
