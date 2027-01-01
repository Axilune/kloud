import { Alert, AlertDescription } from './components/ui/alert'
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
} from './components/ui/empty'
import { Server, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from './api'

export function Icon({
  icon: Component = Server,
  className,
  ...props
}: {
  icon?: LucideIcon
  className?: string
  'data-icon'?: 'inline-start' | 'inline-end'
}) {
  return (
    <Component
      strokeWidth={1.6}
      className={className}
      aria-hidden="true"
      {...props}
    />
  )
}
/** Loads a path and keeps it current, also after `refreshKey` changes. */
export function useLive<T>(path: string | null, refreshKey = 0) {
  const [data, setData] = useState<T>(),
    [error, setError] = useState('')
  const last = useRef('')
  useEffect(() => {
    last.current = ''
    setData(undefined)
  }, [path])
  useEffect(() => {
    if (path === null) return
    let stopped = false,
      timer: ReturnType<typeof setTimeout>
    const abort = new AbortController()
    setError('')
    const load = async () => {
      try {
        const result = await api<T>(path, 'GET', undefined, abort.signal)
        if (!stopped) {
          // An unchanged answer keeps its identity, so nothing redraws.
          const text = JSON.stringify(result)
          if (text !== last.current) {
            last.current = text
            setData(result)
          }
          setError('')
        }
      } catch (e) {
        if (!stopped)
          setError(e instanceof Error ? e.message : 'Unable to load data')
      } finally {
        if (!stopped)
          timer = setTimeout(() => {
            void load()
          }, 5000)
      }
    }
    void load()
    return () => {
      stopped = true
      abort.abort()
      clearTimeout(timer)
    }
  }, [path, refreshKey])
  return { data, error }
}
export function useNow(every = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(clock)
  }, [every])
  return now
}
export function usePolling<T>(path: string | null, refreshKey = 0) {
  return { ...useLive<T>(path, refreshKey), now: useNow() }
}
export function Notice({
  title,
  children,
}: {
  title: string
  children?: ReactNode
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>
          <h2>{title}</h2>
        </EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
export function ErrorMessage({ message }: { message: string }) {
  return message ? (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  ) : null
}
export function bytes(value: number | null) {
  if (value === null) return '—'
  if (value > 0 && value < 1048576)
    return `${Math.max(1, Math.round(value / 1024))} KiB`
  return value >= 1073741824
    ? `${(value / 1073741824).toFixed(1)} GiB`
    : `${(value / 1048576).toFixed(0)} MiB`
}
