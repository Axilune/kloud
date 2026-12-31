import { z } from 'zod'
import { meshServeSchema } from './mesh.js'

/** What a server forwards for Cloudflare. It opens no port for any of this. */
export const cloudflareStateSchema = z.object({
  desired: z.string().max(64),
  // `port` is only reachable by the Cloudflare client on the same server.
  forwards: z.array(meshServeSchema),
  tunnels: z.array(z.object({ id: z.uuid(), token: z.string().min(1) })),
})
export const cloudflareReportSchema = z
  .object({
    applied: z.string().max(64).nullable(),
    error: z.string().max(500).nullable(),
    services: z.record(z.uuid(), z.string().max(300)),
    // Connections each tunnel has to Cloudflare right now.
    tunnels: z.record(z.uuid(), z.number().int().nonnegative()),
  })
  .strict()
