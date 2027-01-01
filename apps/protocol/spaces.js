import { z } from 'zod'

const port = z.number().int().min(1024).max(65535)
export const spaceLimitsSchema = z
  .object({
    // No limits. The rest then waits until this is off again.
    // Containers still cannot reach the server itself or other people's apps.
    trusted: z.boolean().default(false),
    // Only for a trusted space: also every server that is connected later.
    all_servers: z.boolean().default(false),
    // Only for a trusted space with chosen servers: its people run those
    // servers, with everything on them.
    admin: z.boolean().default(false),
    // Servers that the space may deploy to.
    servers: z.array(z.string().uuid()).max(100).default([]),
    // Shared by everything in the space.
    memory_mb: z.number().int().min(64).max(1048576).default(2048),
    cpus: z.number().positive().max(1024).default(2),
    // Names under these domains may be used.
    domains: z
      .array(
        z
          .string()
          .toLowerCase()
          .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
          .max(253),
      )
      .max(50)
      .default([]),
    // Domains that nothing else on this Kloud uses.
    own_domains: z.boolean().default(false),
    ports: z
      .object({ from: port, to: port })
      .strict()
      .refine((range) => range.from <= range.to, 'Enter the lower port first')
      .nullable()
      .default(null),
  })
  .strict()
  .refine(
    (limits) => !limits.all_servers || limits.trusted,
    'Only a trusted space can have every server',
  )
  .refine(
    (limits) => !limits.admin || (limits.trusted && !limits.all_servers),
    'Choose the servers that they may manage',
  )
/** Sent with each job; the connector applies it to every container. */
export const guestSchema = z.object({
  // Null for a trusted space: only what the app asks for itself.
  memory_mb: z.number().int().positive().nullable(),
  cpus: z.number().positive().nullable(),
  ports: z.object({ from: port, to: port }).nullable(),
})
