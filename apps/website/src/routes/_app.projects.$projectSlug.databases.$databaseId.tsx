import { createFileRoute } from '@tanstack/react-router'
import { DatabasePage } from '../pages/database'

export const Route = createFileRoute(
  '/_app/projects/$projectSlug/databases/$databaseId',
)({
  remountDeps: ({ params }) => params,
  component: Page,
})
function Page() {
  const { projectSlug, databaseId } = Route.useParams()
  const { tab } = Route.useSearch()
  return <DatabasePage project={projectSlug} id={databaseId} tab={tab} />
}
