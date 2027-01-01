import { createFileRoute } from '@tanstack/react-router'
import { PrivateNetworkPage } from '../pages/network'

export const Route = createFileRoute('/_app/private-network')({
  component: Page,
})
function Page() {
  const { tab } = Route.useSearch()
  return <PrivateNetworkPage tab={tab} />
}
