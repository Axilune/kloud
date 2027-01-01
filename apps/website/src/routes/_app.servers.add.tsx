import { createFileRoute } from '@tanstack/react-router'
import { AddServerPage } from '../pages/add-server'

const text = (value: unknown) => typeof value === 'string' && !!value
export const Route = createFileRoute('/_app/servers/add')({
  validateSearch: (
    search: Record<string, unknown>,
  ): { setup?: string; server?: string } => ({
    ...(text(search.setup) ? { setup: search.setup as string } : {}),
    ...(text(search.server) ? { server: search.server as string } : {}),
  }),
  component: Page,
})
function Page() {
  const { setup, server } = Route.useSearch()
  return <AddServerPage setup={setup} server={server} />
}
