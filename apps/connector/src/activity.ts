/** What the connector is doing, so that an update never interrupts a job. */
const active = new Set<string>()
let held = false

/** Called by a worker before it asks for a job. False while an update waits. */
export function mayWork(worker: string) {
  if (held) return false
  active.add(worker)
  return true
}
export const resting = (worker: string) => void active.delete(worker)

/** Lets running jobs finish and keeps new ones on Kloud until it is released. */
export async function holdWork(signal: AbortSignal, patience = 2 * 3600_000) {
  held = true
  const until = Date.now() + patience
  while (active.size && Date.now() < until && !signal.aborted)
    await new Promise((resolve) => setTimeout(resolve, 500))
  if (!active.size) return true
  held = false
  return false
}
export const releaseWork = () => void (held = false)
