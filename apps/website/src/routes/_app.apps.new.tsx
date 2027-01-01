import { createFileRoute } from '@tanstack/react-router'
import { NewAppPage } from '../pages/new-app'

export const Route = createFileRoute('/_app/apps/new')({ component: Page })
function Page() {
  const { kind, project } = Route.useSearch()
  return <NewAppPage kind={kind} project={project} />
}
