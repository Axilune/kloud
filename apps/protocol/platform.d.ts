import { z } from 'zod'
import type { DeploymentConfig } from './index.js'
export interface RuntimeConfig {
  environment: Record<string, string>
  ports: { host: number; container: number; protocol: 'tcp' | 'udp' }[]
  volumes: { source: string; target: string; readOnly: boolean }[]
  networks: string[]
  command?: string[]
  restart: 'no' | 'always' | 'unless-stopped' | 'on-failure'
  memoryMb?: number
  cpus?: number
  healthcheck?: { command: string[]; intervalSeconds: number }
}
export interface BuildInputs {
  registry_connection_ids?: string[]
  secrets: Record<string, string>
  registries: { server: string; username: string; password: string }[]
}
export const buildInputsSchema: z.ZodType<BuildInputs>
export type VariableType =
  'runtime' | 'build' | 'both' | 'secret' | 'secret-both'
export const variableTypeSchema: z.ZodType<VariableType>
export interface DeploymentPolicy {
  strategy: 'blue-green' | 'stop-first'
  allowDowntime: boolean
  compatibilityReviewed: boolean
  stopGraceSeconds: number
  drainSeconds?: number
  stopSignal?:
    'SIGTERM' | 'SIGINT' | 'SIGQUIT' | 'SIGHUP' | 'SIGUSR1' | 'SIGUSR2'
  compose?: {
    services: Record<
      string,
      {
        include: string[]
        exclude: string[]
        action: 'redeploy' | 'restart'
        http?: { port: number; path: string; timeoutSeconds: number }
      }
    >
  }
  readiness: {
    dockerHealth: boolean
    http?: { port: number; path: string; timeoutSeconds: number }
    waitSeconds?: number
    timeoutSeconds: number
    intervalSeconds: number
  }
}
export const deploymentPolicySchema: z.ZodType<DeploymentPolicy>
export interface PlatformConfig {
  deployment?: DeploymentPolicy
  build_inputs?: BuildInputs
  connector_id: string
  source:
    | { type: 'github'; config: DeploymentConfig }
    | {
        type: 'image'
        image: string
        registry?: { server: string; username: string; password: string }
      }
    | { type: 'compose'; content: string }
    | { type: 'static'; release: string; spa: boolean }
  runtime: RuntimeConfig
  /**
   * When a variable is used, if a person chose that. The others are for the
   * running app, and for the build if the Dockerfile asks for them.
   */
  variable_types?: Record<string, VariableType>
}
export function buildVariables(
  config: Pick<PlatformConfig, 'source' | 'runtime' | 'variable_types'>,
  fixed: string[] | null,
): string[]
export interface Domain {
  hostname: string
  path: string
  port: number
  container: string
  network?: string
  https: boolean
  redirect: boolean
}
export interface ContainerSettings {
  cpus: number
  memory_mib: number
  restart_policy: 'no' | 'always' | 'unless-stopped' | 'on-failure'
  retry_count: number
}
export const containerSettingsSchema: z.ZodType<ContainerSettings>
export interface RuntimeRequest {
  action:
    | 'inspect'
    | 'update'
    | 'logs'
    | 'start'
    | 'stop'
    | 'restart'
    | 'terminal-open'
    | 'terminal-read'
    | 'terminal-write'
    | 'terminal-close'
    | 'terminal-resize'
  settings?: ContainerSettings
  session?: string
  input?: string
  rows?: number
  cols?: number
}
export const runtimeSchema: z.ZodType<RuntimeConfig>
export const platformConfigSchema: z.ZodType<PlatformConfig>
export const runtimeRequestSchema: z.ZodType<RuntimeRequest>
export const domainSchema: z.ZodType<Domain>

export type DeployStep = 'fetch' | 'build' | 'start' | 'check' | 'switch'
export const deployStepSchema: z.ZodType<DeployStep>
