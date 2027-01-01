import { createFileRoute } from '@tanstack/react-router'
import { ServersPage } from '../pages/servers'

export const Route = createFileRoute('/_app/servers/')({
  validateSearch: (
    search: Record<string, unknown>,
  ): { connect?: string; folder?: string } => ({
    ...(search.connect === 'command' ? { connect: 'command' } : {}),
    // It becomes part of a command that somebody runs as root.
    ...(typeof search.folder === 'string' &&
    /^(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)+$/.test(search.folder)
      ? { folder: search.folder }
      : {}),
  }),
  component: Page,
})
function Page() {
  const { connect, folder } = Route.useSearch()
  return <ServersPage connect={connect} folder={folder} />
}
