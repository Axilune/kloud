import { z } from 'zod'
export const buildArtifactSchema: z.ZodType<{
  images: { tag: string; file: string }[]
}>
export interface DeploymentConfig {
  connector_id: string
  container_name: string
  repository: string
  connection_id?: string
  repository_id?: string
  provider_url?: string
  branch: string
  kind: 'dockerfile' | 'compose' | 'static'
  static?: { spa: boolean; build_command?: string }
  app_root?: string
  build_arguments?: Record<string, string>
  build_file: string
  dockerfile?: string
  context: string
  service: string
  enabled: boolean
  watch_paths?: string[]
  managed?: boolean
}
export interface SiteFile {
  path: string
  sha256: string
  size: number
}
export const repositorySchema: z.ZodType<string>
export const watchPathSchema: z.ZodType<string>
export const branchSchema: z.ZodType<string>
export const sitePathSchema: z.ZodType<string>
export const siteManifestSchema: z.ZodType<SiteFile[]>
export const siteLimits: {
  fileBytes: number
  totalBytes: number
  files: number
}
export interface SourceAuth {
  token?: string
  url: string
  username?: string
  known_hosts?: string
}
export interface DeploymentJob {
  watch_baselines?: Record<string, string>
  source_auth?: SourceAuth
  id: string
  deployment_id: string
  project: string
  application: string
  commit: string
  config: DeploymentConfig
}
export const deploymentSchema: z.ZodType<DeploymentConfig>
export const deploymentJobSchema: z.ZodType<DeploymentJob>
export interface Container {
  image?: string
  health?: 'healthy' | 'unhealthy' | 'starting'
  id: string
  name: string
  state:
    | 'created'
    | 'running'
    | 'paused'
    | 'restarting'
    | 'removing'
    | 'exited'
    | 'dead'
  project: string | null
  application: string | null
  cpu: number | null
  memory: number | null
  memoryLimit: number | null
  ports?: { port: number; protocol: 'tcp' | 'udp'; published?: number }[]
  rx?: number
  tx?: number
  disk?: number
  volumes?: string[]
  folders?: string[]
}
export interface ServerMetrics {
  /** Percent of all cores together. */
  cpu: number | null
  cores: number
  memory: number
  memory_total: number
  disk: number
  disk_total: number
}
export interface Snapshot {
  version: 1
  type: 'snapshot'
  public_addresses?: import('./addresses.js').PublicAddresses
  host: string
  containers: Container[]
  server?: ServerMetrics
  volumes?: MeasuredVolume[]
}
export const slug: z.ZodString
export const containerSchema: z.ZodType<Container>
export const snapshotSchema: z.ZodType<Snapshot>
export interface MeasuredVolume {
  name: string
  size: number
  used?: boolean
  kloud?: boolean
}
