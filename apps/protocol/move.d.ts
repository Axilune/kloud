import { z } from 'zod'
import type { Guest } from './spaces.js'

export interface MoveSide {
  project: string
  /** Whether the project belongs to a space, which restricts its containers. */
  guest: boolean
}
export interface Move {
  action: 'move-inspect' | 'move-attach' | 'move-detach'
  project: string
  application: string
  database?: string
  from: MoveSide
  to: MoveSide
  limits: Guest | null
  compose?: { content: string; environment: Record<string, string> }
}
export const moveSchema: z.ZodType<Move>
