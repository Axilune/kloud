import { useEffect, useState } from 'react'
import { api } from './api'

export interface KloudVersion {
  version: string
  /** False for a build that is not a numbered release. */
  release: boolean
  revision: string | null
  /** A newer release, for the people who can install it. */
  update: string | null
}
let known: KloudVersion | undefined
/** What the dashboard runs, and whether this page is from before an update. */
export function useKloudVersion() {
  const [now, setNow] = useState(known)
  useEffect(() => {
    const load = () =>
      void api<KloudVersion>('/kloud-version').then(
        (value) => {
          known ??= value
          setNow(value)
        },
        () => undefined,
      )
    load()
    const timer = setInterval(load, 60000)
    return () => clearInterval(timer)
  }, [])
  return {
    now,
    outdated:
      !!now &&
      !!known &&
      (now.version !== known.version || now.revision !== known.revision),
  }
}
export const versionName = (item: {
  version: string
  release: boolean
  revision: string | null
}) =>
  item.release
    ? item.version
    : `${item.version}, built from source${item.revision ? ` (${item.revision.slice(0, 7)})` : ''}`
