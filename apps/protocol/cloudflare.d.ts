import { z } from 'zod'
import type { MeshServe } from './mesh.js'
export interface CloudflareState {
  desired: string
  forwards: MeshServe[]
  tunnels: { id: string; token: string }[]
}
export interface CloudflareReport {
  applied: string | null
  error: string | null
  services: Record<string, string>
  tunnels: Record<string, number>
}
export const cloudflareStateSchema: z.ZodType<CloudflareState>
export const cloudflareReportSchema: z.ZodType<CloudflareReport>
