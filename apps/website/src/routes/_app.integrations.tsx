import { createFileRoute } from '@tanstack/react-router'
import { IntegrationsPage } from '../pages/settings'

export const Route = createFileRoute('/_app/integrations')({
  component: Page,
})
function Page() {
  const { tab } = Route.useSearch()
  return <IntegrationsPage tab={tab} />
}
