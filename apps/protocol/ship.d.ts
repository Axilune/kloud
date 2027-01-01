import type { z } from 'zod'
import type { Guest } from './spaces.js'

export declare const shipParts: number
export interface ShippedContainer {
  id: string
  name: string
  /** Its content, which is the same on every server. */
  image: string
  reference: string
  running: boolean
  spec: Record<string, any>
  /** Other names it has in each network. */
  networks: Record<string, string[]>
  /** Settings that Kloud wrote into the container of a database. */
  files?: { path: string; content: string }[]
}
export interface Shipment {
  arch: string
  containers: ShippedContainer[]
  networks: {
    name: string
    labels: Record<string, string>
    internal: boolean
    guest: boolean
  }[]
  volumes: {
    name: string
    labels: Record<string, string>
    size: number | null
  }[]
  problems: string[]
}
export type ShipPayload = { image: string } | { volume: string }
export type Ship =
  | {
      action: 'ship-inspect'
      project: string
      application: string
      database?: string
    }
  | {
      action: 'ship-check'
      shipment: Shipment
      replace: { containers: string[]; volumes: string[] }
    }
  | {
      action: 'ship-send' | 'ship-receive'
      transfer: string
      payload: ShipPayload
      last: boolean
    }
  /** Applies new routes now instead of at the next look. */
  | { action: 'ship-rounds' }
  | { action: 'ship-status'; transfer: string }
  | {
      action: 'ship-create'
      shipment: Shipment
      guest: Guest | null
      network: string
    }
  | {
      action: 'ship-stop' | 'ship-start' | 'ship-health'
      containers: string[]
    }
  | {
      /** Reads the certificate of a domain, or keeps one from another server. */
      action: 'ship-certificate'
      hostname: string
      files?: { certificate: string; private_key: string }
    }
  | { action: 'ship-remove'; containers: string[]; volumes: string[] }
export declare const shipSchema: z.ZodType<Ship>
export declare const shipmentSchema: z.ZodType<Shipment>
