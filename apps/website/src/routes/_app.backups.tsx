import { createFileRoute } from '@tanstack/react-router'
import { BackupsPage } from '../pages/backups'

export const Route = createFileRoute('/_app/backups')({
  component: Page,
})
function Page() {
  const { tab } = Route.useSearch()
  return <BackupsPage tab={tab} />
}
