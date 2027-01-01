import { z } from 'zod'
export const meshName: 'kloud-mesh'
export const meshSubnet: string
export const meshPort: number
export const meshServicePorts: { min: number; max: number }
export const meshRoutePorts: { min: number; max: number }
export const meshDeviceNumbers: { min: number; max: number }
export function meshAddress(number: number): string
export type MeshTarget =
  | { kind: 'address'; host: string; port: number }
  | { kind: 'container'; container: string; port: number }
  | { kind: 'server'; port: number }
export type MeshSharedTarget = MeshTarget | { kind: 'dashboard'; port: number }
export interface MeshPeer {
  public_key: string
  endpoint: string | null
  allowed_ips: string[]
  keepalive: boolean
  preshared_key?: string
  kem?: { public_key: string; ciphertext?: string; accepted?: string }
}
export interface MeshKem {
  public_key: string
  wrapped: Record<string, { for: string; ciphertext: string }>
  accepted: Record<string, string>
}
export interface MeshServe {
  key: string
  port: number
  local: boolean
  sources?: string[]
  protocol?: 'tcp' | 'udp'
  gateway?: boolean
  dashboard?: boolean
  host?: string
  container?: string
  network?: string
  project?: string
  service?: string
  target_port: number
}
export interface MeshPublish {
  key: string
  protocol: 'tcp' | 'udp'
  port: number
  mesh_port: number
  proxy_protocol: boolean
  sources: string[]
}
export interface MeshState {
  node: { address: string; listen_port: number | null } | null
  desired: string
  post_quantum?: boolean
  peers: MeshPeer[]
  listen: { port: number; address: string; protocol?: 'tcp' | 'udp' }[]
  serve: MeshServe[]
  publish: MeshPublish[]
}
export interface MeshReport {
  public_key: string
  applied: string | null
  error: string | null
  handshakes: Record<string, number>
  services: Record<string, string>
  ports: Record<string, string>
  kem?: MeshKem
}
export const meshEndpointSchema: z.ZodType<string>
export const meshTargetSchema: z.ZodType<MeshTarget>
export const meshSharedTargetSchema: z.ZodType<MeshSharedTarget>
export const meshServeSchema: z.ZodType<MeshServe>
export const meshStateSchema: z.ZodType<MeshState>
export const meshReportSchema: z.ZodType<MeshReport>
export function storageEndpointAllowed(value: string): boolean
