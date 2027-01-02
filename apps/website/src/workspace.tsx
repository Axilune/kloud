import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useParams } from '@tanstack/react-router'
import type { State } from './components/state-mark'
import { useAppearance } from './appearance'
import { api, hasServer, type ContainerRow, type User } from './api'
import { useLive } from './components'

export interface AppRow {
  type: 'service' | 'database'
  id?: string
  project: string
  slug: string
  name: string
  /** Groups the apps of one project. */
  tag: string | null
  kind: string
  state: State
  deployment: string | null
  deployed: string | null
  addresses: { label: string; url: string | null }[]
  servers: string[]
  memory: number | null
  memory_limit: number | null
  /** Of a database, and the newer one that it can update to. */
  version?: string
  update?: string | null
  /** Set by a person. Only changes the color. */
  memory_warning: number | null
  volumes: Volume[]
  cpu: number | null
  trend: number[]
  can_deploy: boolean
}
export interface Volume {
  name: string
  size: number
  /** Percent of the storage of its server. */
  share: number | null
  limit: number
  over: boolean
}
export interface ProjectRow {
  slug: string
  name: string
  standalone: boolean
  space: string | null
  can_manage: boolean
  can_create: boolean
  /** May rename and delete it. */
  owned: boolean
}
export interface AppList {
  /** Absent in the answer of an older API. */
  own_name?: string
  can_create_project: boolean
  spaces: { id: string; name: string }[]
  projects: ProjectRow[]
  apps: AppRow[]
}
export interface AttentionItem {
  id: string
  level: 'problem' | 'warning'
  title: string
  detail: string
  app: { project: string; slug: string; name: string } | null
  since: string | null
  fixes: {
    label: string
    request?: { method: string; path: string; body?: object; keyed?: boolean }
    open?: {
      app?: { project: string; slug: string; type: 'service' | 'database' }
      server?: string
      kloud?: true
      updates?: true
      wildcards?: true
      deployment?: string
      view?:
        | 'log'
        | 'output'
        | 'storage'
        | 'domains'
        | 'source'
        | 'backups'
        | 'update'
        | 'connect'
    }
  }[]
}
export const ownSpace = 'own'

interface Workspace {
  user: User
  list?: AppList
  error: string
  attention?: AttentionItem[]
  /** Everything below is limited to the chosen space. */
  space: string
  spaceName: string
  spaces: { id: string; name: string }[]
  choose: (space: string) => void
  apps: AppRow[]
  projects: ProjectRow[]
  refresh: () => void
}
const Context = createContext<Workspace | null>(null)
export function useWorkspace() {
  const value = useContext(Context)
  if (!value) throw new Error('This page needs the workspace')
  return value
}
const saved = () => {
  try {
    return localStorage.getItem('kloud-space')
  } catch {
    return null
  }
}

export function WorkspaceProvider({
  user,
  children,
}: {
  user: User
  children: ReactNode
}) {
  const [turn, setTurn] = useState(0),
    [wanted, setWanted] = useState(saved)
  const member = user.organization_member !== false
  const { data: list, error } = useLive<AppList>(member ? '/apps' : null, turn)
  const { data: attention } = useLive<AttentionItem[]>(
    member ? '/attention' : null,
    turn,
  )
  useAppearance(member, turn)
  const { projectSlug } = useParams({ strict: false })
  const choose = (space: string) => {
    setWanted(space)
    try {
      localStorage.setItem('kloud-space', space)
    } catch {
      /* The choice then lasts until the page is closed. */
    }
  }
  // A page of a project belongs to the space of that project.
  const opened = list?.projects.find((item) => item.slug === projectSlug)
  const openedSpace = opened && (opened.space ?? ownSpace)
  useEffect(() => {
    if (openedSpace) choose(openedSpace)
  }, [openedSpace])
  const value = useMemo(() => {
    const own =
      hasServer(user, 'projects.manage') ||
      list?.can_create_project ||
      list?.projects.some((item) => !item.space) ||
      !list?.spaces.length
    const spaces = [
      ...(own ? [{ id: ownSpace, name: list?.own_name ?? 'Root Space' }] : []),
      ...(list?.spaces ?? []),
    ]
    const current =
      spaces.find((item) => item.id === (openedSpace ?? wanted)) ?? spaces[0]!
    const projects =
      list?.projects.filter(
        (item) => (item.space ?? ownSpace) === current.id,
      ) ?? []
    const slugs = new Set(projects.map((item) => item.slug))
    return {
      user,
      list,
      error,
      attention,
      space: current.id,
      spaceName: current.name,
      spaces,
      choose,
      projects,
      apps: list?.apps.filter((item) => slugs.has(item.project)) ?? [],
      refresh: () => setTurn((n) => n + 1),
    }
  }, [user, list, error, attention, wanted, openedSpace])
  return <Context value={value}>{children}</Context>
}

/** Problems of one space. Those of a server belong to whoever runs Kloud. */
export function attentionOf(
  workspace: Pick<Workspace, 'attention' | 'list' | 'spaces'>,
  space: string,
) {
  // Somebody who manages only some servers does not have that space.
  const rest = workspace.spaces.some((item) => item.id === ownSpace)
    ? ownSpace
    : space
  return (workspace.attention ?? []).filter((item) => {
    const project = workspace.list?.projects.find(
      (row) => row.slug === item.app?.project,
    )
    return (item.app ? (project?.space ?? ownSpace) : rest) === space
  })
}

/** Where the page of an app or database is. */
export function appHref(app: {
  type: string
  project: string
  slug: string
  id?: string
}) {
  return app.type === 'database'
    ? `/projects/${app.project}/databases/${app.id}`
    : `/projects/${app.project}/applications/${app.slug}`
}

export async function deployApp(project: string, service: string) {
  const base = `/projects/${project}/services/${service}`
  const history = await api<{ revisions: { id: string }[] }>(
    `${base}/configuration`,
  )
  const revision = history.revisions[0]
  if (!revision)
    throw new Error('Choose what to run under Settings before you deploy.')
  await api(`${base}/deploy`, 'POST', {
    revision: revision.id,
    request_key: crypto.randomUUID(),
  })
}
/** Starts, stops or restarts everything that belongs to one app. */
export async function operateApp(
  project: string,
  app: { type: string; slug: string; id?: string },
  action: 'start' | 'stop' | 'restart',
) {
  if (app.type === 'database')
    return api(`/projects/${project}/databases/${app.id}/operations`, 'POST', {
      action,
      request_key: crypto.randomUUID(),
    })
  const containers = (
    await api<ContainerRow[]>(`/projects/${project}/containers`)
  ).filter((item) => item.application === app.slug)
  if (!containers.length)
    throw new Error('Nothing is running yet. Deploy this app first.')
  await Promise.all(
    containers.map((item) =>
      api(
        `/projects/${project}/containers/${item.connector_id}/${item.container_id}/operation`,
        'POST',
        { action },
      ),
    ),
  )
}

export function ago(value: string | null | undefined, now = Date.now()) {
  if (!value) return ''
  const seconds = Math.max(0, (now - Date.parse(value)) / 1000)
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`
  if (seconds < 86400 * 7)
    return Math.floor(seconds / 86400) === 1
      ? 'yesterday'
      : `${Math.floor(seconds / 86400)} days ago`
  return new Date(value).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}
export function duration(from: string | null, to: string | null | number) {
  if (!from || !to) return ''
  const seconds = Math.max(
    0,
    Math.round(
      ((typeof to === 'number' ? to : Date.parse(to)) - Date.parse(from)) /
        1000,
    ),
  )
  return seconds < 60
    ? `${seconds} s`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}
