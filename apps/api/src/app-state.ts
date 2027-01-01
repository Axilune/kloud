export type AppState =
  'running' | 'deploying' | 'failed' | 'stopped' | 'unreachable' | 'new'
export interface Container {
  stale: boolean
  connector_id: string
  connector_name: string
  project: string
  application: string
  data: {
    name: string
    volumes?: string[]
    state: string
    health?: string
    cpu: number | null
    memory: number | null
    memoryLimit: number | null
  }
}

/** One word for an app, from its latest deployment and its containers. */
export function appState(
  deployment: string | null,
  containers: Pick<Container, 'stale' | 'data'>[],
): AppState {
  if (deployment === 'queued' || deployment === 'running') return 'deploying'
  if (!containers.length) return deployment === 'failed' ? 'failed' : 'new'
  if (containers.some((container) => container.stale)) return 'unreachable'
  const broken = ({ data }: Pick<Container, 'data'>) =>
    ['dead', 'restarting'].includes(data.state) || data.health === 'unhealthy'
  if (containers.some(broken)) return 'failed'
  return containers.some(({ data }) => data.state === 'running')
    ? 'running'
    : 'stopped'
}
