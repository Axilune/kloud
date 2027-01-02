import { createFileRoute, Outlet } from '@tanstack/react-router'
import { session } from '../api'
import { DeleteProjectProvider } from '../pages/delete-project'
import { Shell } from '../shell'
import { WorkspaceProvider } from '../workspace'

export const Route = createFileRoute('/_app')({
  // Every page keeps its open tab in the address.
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    tab?: string
    kind?: string
    project?: string
    server?: string
    name?: string
  } => ({
    ...(typeof search.tab === 'string' ? { tab: search.tab } : {}),
    ...(typeof search.kind === 'string' ? { kind: search.kind } : {}),
    ...(typeof search.project === 'string' ? { project: search.project } : {}),
    ...(typeof search.server === 'string' ? { server: search.server } : {}),
    ...(typeof search.name === 'string' ? { name: search.name } : {}),
  }),
  loader: async () => ({ user: await session() }),
  component: AppLayout,
})

function AppLayout() {
  const { user } = Route.useLoaderData()
  return (
    <WorkspaceProvider user={user}>
      <DeleteProjectProvider>
        <Shell>
          <Outlet />
        </Shell>
      </DeleteProjectProvider>
    </WorkspaceProvider>
  )
}
