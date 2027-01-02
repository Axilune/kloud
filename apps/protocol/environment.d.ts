import type { VariableType } from './platform.js'

export type AnyVariableType = VariableType | 'runtime'
export const typeComments: Record<AnyVariableType, string>
export class EnvironmentSyntaxError extends Error {
  line: number
}
export interface EnvironmentChanges {
  added: string[]
  changed: string[]
  removed: string[]
}
export function parseEnvironment(text: string): Record<string, string>
export function parseTypedEnvironment(text: string): {
  values: Record<string, string>
  /** Only for variables with a comment that says so. */
  types: Record<string, AnyVariableType>
}
export function formatEnvironment(
  values: Record<string, string>,
  types?: Record<string, VariableType>,
): string
export function environmentChanges(
  previous: Record<string, string>,
  next: Record<string, string>,
): EnvironmentChanges
