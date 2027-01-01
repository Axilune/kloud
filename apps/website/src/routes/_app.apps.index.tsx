import { createFileRoute } from '@tanstack/react-router'
import { AppsPage } from '../pages/apps'

export const Route = createFileRoute('/_app/apps/')({ component: Page })
function Page() {
  const { tab } = Route.useSearch()
  return <AppsPage tab={tab} />
}
