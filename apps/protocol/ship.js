import { z } from 'zod'
import { slug } from './index.js'
import { guestSchema } from './spaces.js'

/** How a stopped or running app travels from one server to another. */
export const shipParts = 8 * 1024 * 1024
const id = z.string().regex(/^[a-f0-9]{64}$/)
const volume = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/)
const image = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/)
const networkSchema = z.object({
  name,
  labels: z.record(z.string(), z.string()),
  internal: z.boolean(),
  guest: z.boolean(),
})
const containerSchema = z.object({
  id,
  name,
  image,
  reference: z.string().max(500),
  running: z.boolean(),
  spec: z.record(z.string(), z.any()),
  networks: z.record(z.string(), z.array(z.string())),
  // Settings that Kloud wrote into the container of a database.
  files: z
    .array(
      z.object({
        path: z.string().regex(/^\/etc\/[a-zA-Z0-9_./-]{1,200}$/),
        content: z.string().max(65536),
      }),
    )
    .max(10)
    .optional(),
})
const volumeSchema = z.object({
  name: volume,
  labels: z.record(z.string(), z.string()),
  size: z.number().nullable(),
})
export const shipmentSchema = z.object({
  arch: z.string().max(50),
  containers: z.array(containerSchema).max(50),
  networks: z.array(networkSchema).max(50),
  volumes: z.array(volumeSchema).max(100),
  problems: z.array(z.string().max(1000)).max(50),
})
const payload = z.union([z.object({ image }), z.object({ volume })])
const kept = z.object({
  containers: z.array(id).max(50),
  volumes: z.array(volume).max(100),
})
export const shipSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('ship-inspect'),
    project: slug,
    application: slug,
    database: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal('ship-check'),
    shipment: shipmentSchema,
    replace: kept,
  }),
  z.object({
    action: z.literal('ship-send'),
    transfer: z.string().uuid(),
    payload,
    last: z.boolean(),
  }),
  z.object({
    action: z.literal('ship-receive'),
    transfer: z.string().uuid(),
    payload,
    last: z.boolean(),
  }),
  z.object({ action: z.literal('ship-rounds') }),
  z.object({ action: z.literal('ship-status'), transfer: z.string().uuid() }),
  z.object({
    action: z.literal('ship-create'),
    shipment: shipmentSchema,
    guest: guestSchema.nullable(),
    // Whose networks these are now.
    network: slug,
  }),
  z.object({
    action: z.enum(['ship-stop', 'ship-start', 'ship-health']),
    containers: z.array(id).max(50),
  }),
  z.object({
    action: z.literal('ship-certificate'),
    hostname: z
      .string()
      .max(253)
      .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/),
    files: z
      .object({
        certificate: z.string().max(100000),
        private_key: z.string().max(20000),
      })
      .optional(),
  }),
  z.object({ action: z.literal('ship-remove'), ...kept.shape }),
])
