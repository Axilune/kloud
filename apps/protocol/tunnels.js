import { z } from 'zod'
import { domainSchema } from './platform.js'
import { protectedPorts, validCidr } from './forwarding.js'
import { meshTargetSchema } from './mesh.js'

/** How visitors reach a service that Kloud did not deploy. */
export const tunnelEntrySchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('domain'),
      hostname: domainSchema.shape.hostname,
      https: z.boolean().default(true),
    })
    .strict(),
  // Cloudflare receives the visitors, so the server opens no port at all.
  z
    .object({
      kind: z.literal('cloudflare'),
      hostname: domainSchema.shape.hostname,
      zone: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('port'),
      protocol: z.enum(['tcp', 'udp']),
      port: z
        .number()
        .int()
        .min(1024)
        .max(65535)
        .refine(
          (value) => !protectedPorts.includes(value),
          'This port is reserved for the server, the proxy or the private network',
        ),
      // Tells the service the real address of each visitor. It must expect it.
      proxy_protocol: z.boolean().default(false),
      sources: z
        .array(
          z
            .string()
            .max(64)
            .refine(validCidr, 'Enter a range such as 203.0.113.0/24'),
        )
        .max(100)
        .default([]),
    })
    .strict()
    .refine(
      (value) => value.protocol === 'tcp' || !value.proxy_protocol,
      'Visitor addresses can only be sent over TCP',
    ),
])
export const tunnelSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    connector_id: z.string().uuid(),
    entry_connector: z.string().uuid(),
    target: meshTargetSchema,
    entry: tunnelEntrySchema,
  })
  .strict()
  .refine(
    (value) =>
      value.entry.kind !== 'cloudflare' ||
      value.connector_id === value.entry_connector,
    'Cloudflare connects to the server that runs the service',
  )
  .refine(
    (value) => value.entry.kind !== 'port' || value.target.port !== 5432,
    'PostgreSQL cannot be opened to the internet. Share it on the private network instead.',
  )
