import { z } from 'zod'
import { slug } from './index.js'
import { guestSchema } from './spaces.js'

/** What a server needs to give a running app the networks of another project. */
const side = z.object({ project: slug, guest: z.boolean() })
export const moveSchema = z.object({
  action: z.enum(['move-inspect', 'move-attach', 'move-detach']),
  // The names an app started with, which its containers keep.
  project: slug,
  application: slug,
  database: z.string().uuid().optional(),
  from: side,
  to: side,
  limits: guestSchema.nullable().default(null),
  compose: z
    .object({
      content: z.string().max(1024 * 1024),
      environment: z.record(z.string(), z.string()),
    })
    .optional(),
})
