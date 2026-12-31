import { z } from 'zod'
import type { MeshTarget } from './mesh.js'
export type TunnelEntry =
  | { kind: 'domain'; hostname: string; https: boolean }
  | { kind: 'cloudflare'; hostname: string; zone: string }
  | {
      kind: 'port'
      protocol: 'tcp' | 'udp'
      port: number
      proxy_protocol: boolean
      sources: string[]
    }
export interface Tunnel {
  name: string
  connector_id: string
  entry_connector: string
  target: MeshTarget
  entry: TunnelEntry
}
export const tunnelEntrySchema: z.ZodType<TunnelEntry>
export const tunnelSchema: z.ZodType<Tunnel>
