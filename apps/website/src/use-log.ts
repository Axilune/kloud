import { useEffect, useRef, useState } from 'react'
import { organizationApiPath } from './api'
import { logFeed, type LogLine } from './log-lines'

const lost =
  'The log stopped. The server may be offline, or you may not have access to it. Kloud keeps trying.'
/** The server says something at least every 17 seconds. */
const silence = 45000

/**
 * Follows a log. New lines come after those that are there. After a pause or a
 * lost connection it goes on where it stopped.
 */
export function useLog(path: string, paused = false) {
  const feed = useRef(logFeed()),
    [lines, setLines] = useState<LogLine[]>([]),
    [error, setError] = useState(''),
    [turn, setTurn] = useState(0)
  useEffect(() => {
    feed.current = logFeed()
    setLines([])
  }, [path])
  useEffect(() => {
    setError('')
    if (paused) return
    const log = feed.current
    let stream: EventSource | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const wait = (next: () => void, time: number) => {
      clearTimeout(timer)
      timer = setTimeout(next, time)
    }
    const fail = () => {
      stream?.close()
      // A short interruption is nothing that anyone has to know about.
      if (++failures > 1) setError(lost)
      wait(connect, Math.min(1000 * 2 ** (failures - 1), 30000))
    }
    const alive = () => wait(fail, silence)
    function connect() {
      const since = log.resume()
      stream = new EventSource(
        organizationApiPath(since ? `${path}?since=${since}` : path),
      )
      alive()
      stream.onmessage = (event) => {
        alive()
        try {
          log.add(JSON.parse(event.data).entries)
        } catch {
          setError('The server sent a log that cannot be read.')
          return
        }
        failures = 0
        setError('')
        setLines(log.lines)
      }
      stream.addEventListener('alive', alive)
      stream.addEventListener('unavailable', fail)
      stream.onerror = fail
    }
    connect()
    return () => {
      clearTimeout(timer)
      stream?.close()
    }
  }, [path, paused, turn])
  return { lines, error, setError, reconnect: () => setTurn((n) => n + 1) }
}
