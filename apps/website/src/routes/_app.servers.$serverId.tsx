import { createFileRoute } from '@tanstack/react-router'
import { connectorSession } from '../api'
import { ServerPage } from '../pages/servers'

export const Route = createFileRoute('/_app/servers/$serverId')({
  remountDeps: ({ params }) => params,
  loader: ({ params }) => connectorSession(params.serverId),
  component: Page,
})
function Page() {
  const { connector, projects } = Route.useLoaderData()
  const { tab } = Route.useSearch()
  return <ServerPage initial={connector} projects={projects} tab={tab} />
}
