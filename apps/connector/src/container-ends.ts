/**
 * Keeps the last lines of every container of Kloud, and sends them when it
 * stops. Docker throws a log away with its container, which during a
 * deployment is a moment after it stopped, so the lines have to be here
 * before that happens.
 */
import { request } from 'node:http'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import type { ConnectorConfig } from './config.js'
import { engine } from './deployment-process.js'

const most = 64 * 1024
/** Each open log is a connection to Docker. Others are read afterwards. */
const mostFollowed = 300
const mostWaiting = 100

/** The last part of a text that comes in pieces. */
export function lastLines(limit = most) {
  const decoder = new StringDecoder('utf8')
  let text = ''
  return {
    add(chunk: Buffer) {
      text += decoder.write(chunk)
      if (text.length > limit * 2) text = text.slice(-limit)
    },
    read() {
      if (text.length <= limit) return text
      const end = text.slice(-limit)
      // The first line is only whole when nothing was cut off.
      return end.slice(end.indexOf('\n') + 1)
    },
  }
}
/** Docker puts 8 bytes before each piece: which output it is and how long. */
export function unframe(
  emit: (chunk: Buffer, source: 'stdout' | 'stderr', whole: boolean) => void,
) {
  let source: 'stdout' | 'stderr' = 'stdout'
  let waiting: Buffer = Buffer.alloc(0)
  let left = 0
  return (chunk: Buffer) => {
    waiting = waiting.length ? Buffer.concat([waiting, chunk]) : chunk
    while (waiting.length) {
      if (!left) {
        if (waiting.length < 8) return
        source = waiting[0] === 2 ? 'stderr' : 'stdout'
        left = waiting.readUInt32BE(4)
        waiting = waiting.subarray(8)
        continue
      }
      const part = waiting.subarray(0, left)
      left -= part.length
      emit(part, source, !left)
      waiting = waiting.subarray(part.length)
    }
  }
}
/** Reads an answer that Docker keeps open. */
function stream(
  socketPath: string,
  path: string,
  signal: AbortSignal,
  onData: (chunk: Buffer) => void,
  onOpen?: () => void,
) {
  return new Promise<void>((resolve, reject) => {
    const req = request({ socketPath, path, signal }, (response) => {
      response.on('error', reject)
      response.on('end', resolve)
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`Docker returned ${response.statusCode}`))
        return
      }
      onOpen?.()
      response.on('data', onData)
    })
    req.on('error', reject)
    req.end()
  })
}

export interface ContainerEnd {
  container: string
  name: string
  image: string | null
  project: string | null
  application: string | null
  started: string | null
  finished: string
  exit_code: number | null
  out_of_memory: boolean
  asked: boolean | null
  error: string | null
  output: string | null
}
interface Followed {
  lines: ReturnType<typeof lastLines>
  started: string | null
  done: Promise<void>
  failed: boolean
}
const date = (value: unknown) =>
  typeof value === 'string' && !value.startsWith('0001-')
    ? new Date(value).toISOString()
    : null

export function watchEnds(
  config: Pick<ConnectorConfig, 'dockerSocket'>,
  signal: AbortSignal,
  report: (end: ContainerEnd) => void,
) {
  const socket = config.dockerSocket
  const followed = new Map<string, Followed>()
  // What happened to a container shortly before it stopped.
  const asked = new Map<string, number>()
  const memory = new Set<string>()
  const find = (id: string) =>
    engine(socket, 'GET', `/containers/${id}/json`).catch(() => null)

  function read(
    id: string,
    tty: boolean,
    query: string,
    lines: ReturnType<typeof lastLines>,
    stop = signal,
  ) {
    const add = (chunk: Buffer) => lines.add(chunk)
    return stream(
      socket,
      `/containers/${id}/logs?stdout=1&stderr=1&timestamps=1&${query}`,
      stop,
      tty ? add : unframe(add),
    )
  }
  async function follow(id: string) {
    if (followed.size >= mostFollowed) return
    const item = await find(id)
    if (!item?.State.Running) return
    // Only the lines of this run, not those from before a restart.
    const since = Date.parse(item.State.StartedAt) / 1000
    const entry: Followed = {
      lines: lastLines(),
      started: date(item.State.StartedAt),
      done: Promise.resolve(),
      failed: false,
    }
    entry.done = read(
      id,
      item.Config.Tty,
      `follow=1&tail=500&since=${since.toFixed(3)}`,
      entry.lines,
    ).catch(() => {
      entry.failed = true
    })
    followed.set(id, entry)
  }
  const ours = (labels: Record<string, string> = {}) =>
    labels['kloud.internal'] !== 'true' &&
    !!(labels['kloud.project'] || labels['kloud.database'])

  async function ended(
    id: string,
    about: {
      name: string
      image: string | null
      labels: Record<string, string>
      exit: number | null
      finished: string
      asked: boolean | null
    },
  ) {
    const entry = followed.get(id)
    followed.delete(id)
    const outOfMemory = memory.delete(id)
    const item = await find(id)
    // It may run again already, and then this is about the next time.
    const state = item?.State.Running ? null : item?.State
    let output: string | null = null
    if (entry && !entry.failed) {
      // Docker closes the log after the last line.
      await Promise.race([entry.done, delay(3000, undefined, { ref: false })])
      if (!entry.failed) output = entry.lines.read()
    }
    if (output === null && item) {
      const lines = lastLines()
      output = await read(
        id,
        item.Config.Tty,
        'tail=500',
        lines,
        AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      ).then(
        () => lines.read(),
        () => null,
      )
    }
    report({
      container: id,
      name: about.name.slice(0, 256),
      image: about.image?.slice(0, 1024) ?? null,
      project: about.labels['kloud.project'] ?? null,
      application: about.labels['kloud.application'] ?? null,
      started: entry?.started ?? date(state?.StartedAt),
      finished: about.finished,
      exit_code: about.exit,
      out_of_memory: outOfMemory || !!state?.OOMKilled,
      asked: about.asked,
      error: state?.Error?.slice(0, 1000) || null,
      output,
    })
  }

  function onEvent(event: any) {
    const id = event.Actor?.ID ?? event.id
    const labels = event.Actor?.Attributes ?? {}
    if (labels['kloud.internal'] === 'true') return
    const now = event.timeNano ? event.timeNano / 1e6 : Date.now()
    const action = String(event.Action ?? event.status).split(':')[0]
    if (action === 'start') {
      if (ours(labels)) void follow(id)
    } else if (action === 'kill') {
      // Programs also get signals that only tell them to read their settings.
      if (['2', '3', '9', '15'].includes(labels.signal)) asked.set(id, now)
    } else if (action === 'oom') memory.add(id)
    else if (action === 'die') {
      const request = asked.get(id)
      asked.delete(id)
      void ended(id, {
        name: labels.name ?? id.slice(0, 12),
        image: labels.image ?? null,
        labels,
        exit: Number.isInteger(Number(labels.exitCode))
          ? Number(labels.exitCode)
          : null,
        finished: new Date(now).toISOString(),
        asked: request !== undefined && now - request < 10 * 60 * 1000,
      }).catch(() => undefined)
    }
  }
  /** What runs now, and what stopped while nobody was looking. */
  async function catchUp() {
    const list = (await engine(
      socket,
      'GET',
      '/containers/json?all=true',
    )) as any[]
    for (const item of list) {
      if (signal.aborted) return
      if (item.Labels?.['kloud.internal'] === 'true') continue
      if (item.State === 'running') {
        if (ours(item.Labels) && !followed.has(item.Id)) await follow(item.Id)
      } else if (['exited', 'dead', 'restarting'].includes(item.State)) {
        const found = await find(item.Id)
        const finished = date(found?.State.FinishedAt)
        if (
          !finished ||
          Date.now() - Date.parse(finished) > 3 * 24 * 60 * 60 * 1000
        )
          continue
        await ended(item.Id, {
          name: found.Name.slice(1),
          image: found.Config.Image,
          labels: item.Labels ?? {},
          exit: found.State.ExitCode,
          finished,
          asked: null,
        })
      }
    }
  }
  const filters = encodeURIComponent(
    JSON.stringify({
      type: ['container'],
      event: ['start', 'kill', 'oom', 'die'],
    }),
  )
  return (async () => {
    while (!signal.aborted) {
      const decoder = new StringDecoder('utf8')
      let text = ''
      await stream(
        socket,
        `/events?filters=${filters}`,
        signal,
        (chunk) => {
          text += decoder.write(chunk)
          const lines = text.split('\n')
          text = lines.pop()!
          for (const line of lines)
            try {
              if (line.trim()) onEvent(JSON.parse(line))
            } catch {
              // One strange event must not stop the others.
            }
        },
        () => void catchUp().catch(() => undefined),
      ).catch(() => undefined)
      await delay(5000, undefined, { signal }).catch(() => undefined)
    }
  })()
}

/** Sends each of them to Kloud, later when it cannot be reached. */
export async function endsWorker(config: ConnectorConfig, signal: AbortSignal) {
  const waiting: ContainerEnd[] = []
  let wake: () => void = () => undefined
  const watching = watchEnds(config, signal, (end) => {
    waiting.push(end)
    if (waiting.length > mostWaiting) waiting.shift()
    wake()
  })
  while (!signal.aborted) {
    const next = waiting[0]
    if (!next) {
      await Promise.race([
        new Promise<void>((resolve) => (wake = resolve)),
        delay(60000, undefined, { signal }).catch(() => undefined),
      ])
      continue
    }
    const status = await fetch(
      new URL('connectors/ended/report', config.apiUrl),
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(next),
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      },
    ).then(
      async (response) => {
        await response.body?.cancel()
        return response.status
      },
      () => 0,
    )
    // One that Kloud refuses would otherwise hold up all that follow.
    if (status === 200 || status === 400 || status === 413) {
      const index = waiting.indexOf(next)
      if (index >= 0) waiting.splice(index, 1)
    } else
      // Kloud is away, or too old to keep these.
      await delay(
        status === 403 || status === 404 ? 600000 : 10000,
        undefined,
        {
          signal,
        },
      ).catch(() => undefined)
  }
  await watching
}
