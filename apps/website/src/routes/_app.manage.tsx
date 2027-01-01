import { createFileRoute } from '@tanstack/react-router'
import { ManagePage } from '../pages/settings'

export const Route = createFileRoute('/_app/manage')({
  component: Page,
})
function Page() {
  const { tab } = Route.useSearch()
  return <ManagePage tab={tab} />
}
