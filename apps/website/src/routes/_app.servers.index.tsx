import { createFileRoute } from '@tanstack/react-router'
import { ServersPage } from '../pages/servers'

export const Route = createFileRoute('/_app/servers/')({
  component: Page,
})
function Page() {
  return <ServersPage />
}
