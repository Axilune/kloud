import { z } from 'zod'

const port = z.number().int().min(1024).max(65535)
export const spaceLimitsSchema = z
  .object({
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
/** Sent with each job; the connector applies it to every container. */
export const guestSchema = z.object({
  memory_mb: z.number().int().positive(),
  cpus: z.number().positive(),
  ports: z.object({ from: port, to: port }).nullable(),
})
