import { createFileRoute } from '@tanstack/react-router'
import { ProjectPage } from '../pages/project'

export const Route = createFileRoute('/_app/projects/$projectSlug/')({
  remountDeps: ({ params }) => params,
  component: Page,
})
function Page() {
  const { projectSlug } = Route.useParams()
  const { tab } = Route.useSearch()
  return <ProjectPage slug={projectSlug} tab={tab} />
}
