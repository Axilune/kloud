/**
 * Visitors reach a container by its address in one of its networks. Before a
 * container leaves a network, everything that sends visitors there has to use
 * another one, or they get an error until the next round notices.
 */
import { setTimeout as delay } from 'node:timers/promises'

type Networks = Record<string, { IPAddress?: string } | undefined>
interface Loop {
  turn: number
  done: number
  again: boolean
  wake?: () => void
}
const loops = new Map<string, Loop>()
const leaving = new Map<string, Set<string>>()

/** The network to reach a container through. */
export function routeNetwork(
  container: { Id: string; NetworkSettings: { Networks?: Networks } },
  wanted?: string | null,
) {
  const networks = container.NetworkSettings.Networks ?? {}
  const usable = Object.keys(networks)
    .sort()
    .filter((name) => networks[name]?.IPAddress)
  const staying = usable.filter((name) => !leaving.get(container.Id)?.has(name))
  const choice = staying.length ? staying : usable
  // A network that was chosen before the app moved is not there any more.
  return wanted && choice.includes(wanted) ? wanted : choice[0]
}

/** The pause between two rounds of a loop, which a hand over can cut short. */
export async function nextRound(
  name: string,
  milliseconds: number,
  signal: AbortSignal,
) {
  const loop = loops.get(name) ?? { turn: 0, done: 0, again: false }
  loops.set(name, loop)
  loop.done = loop.turn
  if (!loop.again) {
    const woken = new AbortController()
    loop.wake = () => woken.abort()
    await delay(milliseconds, undefined, {
      signal: AbortSignal.any([signal, woken.signal]),
    }).catch(() => {})
    loop.wake = undefined
  }
  loop.again = false
  loop.turn++
  if (signal.aborted) loops.delete(name)
}

/** Has every loop go round once from now on, and waits until they did. */
export async function roundsDone(timeout: number) {
  const wanted = [...loops.values()].map((loop) => {
    loop.again = true
    loop.wake?.()
    return { loop, turn: loop.turn + 1 }
  })
  const end = Date.now() + timeout
  while (wanted.some(({ loop, turn }) => loop.done < turn) && Date.now() < end)
    await delay(50)
}

/** Sends visitors through the other networks of these containers first. */
export async function leaveNetworks(
  containers: { id: string; networks: string[] }[],
  disconnect: () => Promise<void>,
) {
  for (const { id, networks } of containers) leaving.set(id, new Set(networks))
  try {
    await roundsDone(20000)
    // For requests that were on their way through the old one.
    await delay(1000)
    await disconnect()
  } finally {
    for (const { id } of containers) leaving.delete(id)
  }
}
