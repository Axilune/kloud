import { z } from 'zod'
export type GateMode = 'form' | 'basic'
export interface GateBody {
  mode: GateMode
  logins: { username: string; password?: string }[]
  open: string[]
}
export interface Gate {
  mode: GateMode
  logins: { username: string; hash: string }[]
  open: string[]
  secret: string
}
export const gatePath: string
export const gateName: string
export const gatePort: number
export const gateCookie: string
export const gateMode: z.ZodType<GateMode>
export const gateBody: z.ZodType<GateBody>
export const gateSchema: z.ZodType<Gate>
