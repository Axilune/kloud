import { createFileRoute } from '@tanstack/react-router'
import { PublicAccessPage } from '../pages/network'

export const Route = createFileRoute('/_app/public-access')({
  component: Page,
})
function Page() {
  const { tab, kind } = Route.useSearch()
  return <PublicAccessPage tab={tab} kind={kind} />
}
