/** Tells whoever watches a deployment which part of it has begun. */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { DeployStep } from '@kloud/protocol/platform'

export const deploySteps = new AsyncLocalStorage<(name: DeployStep) => void>()
export const step = (name: DeployStep) => deploySteps.getStore()?.(name)

const stages: Record<string, DeployStep> = {
  prepared: 'start',
  'dependency-restart': 'start',
  dependencies: 'start',
  started: 'check',
  cutover: 'switch',
}
export function stepOfStage(stage: string) {
  if (stages[stage]) step(stages[stage])
}
