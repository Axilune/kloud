import { useSyncExternalStore } from 'react'
import { api } from './api'
import type { RunStep } from './deploy-progress'

export interface Deployment {
  id: string
  /** A build is how older apps were deployed. */
  kind: 'run' | 'build'
  project: string
  service: string
  name: string
  project_name: string
  standalone: boolean
  space: string | null
  server: string | null
  server_name: string | null
  status: string
  created: string
  started: string | null
  finished: string | null
  commit: string | null
  /** Where the commit can be read, if Kloud knows. */
  commit_url?: string | null
  message: string | null
  manual: boolean
  actor: string | null
  can_deploy: boolean
  /** It did not change the running app yet. */
  cancellable: boolean
  /** Somebody cancelled it, and the server is cleaning up. */
  cancelling: boolean
}
export interface DeploymentNow extends Deployment {
  steps: RunStep[]
  /** Seconds since it ended. */
  ended: number | null
}
export interface DeploymentDetail extends Deployment {
  revision: string | null
  /** Whether its image is known, which going back needs. */
  kept: boolean
  log: string
  steps: RunStep[]
  reason: string | null
  /** The deployment that the app runs now. */
  live: string | null
  latest: string | null
}

export const working = (row: { status: string }) =>
  ['queued', 'running'].includes(row.status)

/** A push is deployed for whoever set the app up, which is not who pushed. */
export const startedBy = (row: Deployment) =>
  row.manual || row.kind === 'build' ? (row.actor ?? 'Kloud') : 'A push'

export const cancelDeployment = (row: Deployment) =>
  api(
    `/projects/${row.project}/services/${row.service}/runs/${row.id}/cancel`,
    'POST',
    {},
  )

// Failed deployments that were looked at, in this browser.
const key = 'kloud-seen-deployments'
const listeners = new Set<() => void>()
let seen = ''
try {
  seen = localStorage.getItem(key) ?? ''
} catch {
  /* Then it lasts until the page is closed. */
}
export function markSeen(id: string) {
  if (seen.includes(id)) return
  seen = [id, ...seen.split(',').filter(Boolean)].slice(0, 100).join(',')
  try {
    localStorage.setItem(key, seen)
  } catch {
    /* As above. */
  }
  for (const listener of listeners) listener()
}
export const useSeen = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => seen,
  )
