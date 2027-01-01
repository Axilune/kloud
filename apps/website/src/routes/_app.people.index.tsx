import { createFileRoute } from '@tanstack/react-router'
import { PeoplePage } from '../pages/people'

export const Route = createFileRoute('/_app/people/')({
  component: Page,
})
function Page() {
  const { tab } = Route.useSearch()
  return <PeoplePage tab={tab} />
}
