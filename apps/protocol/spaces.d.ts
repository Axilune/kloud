import { z } from 'zod'
export interface SpaceLimits {
  trusted: boolean
  all_servers: boolean
  admin: boolean
  servers: string[]
  memory_mb: number
  cpus: number
  domains: string[]
  own_domains: boolean
  ports: { from: number; to: number } | null
}
export interface Guest {
  memory_mb: number | null
  cpus: number | null
  ports: { from: number; to: number } | null
}
export const spaceLimitsSchema: z.ZodType<SpaceLimits, Partial<SpaceLimits>>
export const guestSchema: z.ZodType<Guest>
