import { createFileRoute } from '@tanstack/react-router'
import { DomainsPage } from '../pages/network'

export const Route = createFileRoute('/_app/domains')({
  component: Page,
})
function Page() {
  const { tab, project } = Route.useSearch()
  return <DomainsPage tab={tab} project={project} />
}
