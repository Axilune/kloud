import { createFileRoute } from '@tanstack/react-router'
import { api } from '../api'
import { AppPage, type Service } from '../pages/app'

export const Route = createFileRoute(
  '/_app/projects/$projectSlug/applications/$appSlug',
)({
  remountDeps: ({ params }) => params,
  loader: ({ params }) =>
    api<Service>(
      `/projects/${params.projectSlug}/applications/${params.appSlug}`,
    ),
  component: Page,
})
function Page() {
  const { projectSlug } = Route.useParams()
  const { tab } = Route.useSearch()
  return (
    <AppPage project={projectSlug} service={Route.useLoaderData()} tab={tab} />
  )
}
