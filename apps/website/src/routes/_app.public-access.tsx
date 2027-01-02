import { createFileRoute } from '@tanstack/react-router'
import { PublicAccessPage } from '../pages/network'

export const Route = createFileRoute('/_app/public-access')({
  component: Page,
})
function Page() {
  const { tab, kind, server, name } = Route.useSearch()
  return (
    <PublicAccessPage
      // Another app to open starts with its own form.
      key={`${kind}/${server}/${name}`}
      tab={tab}
      kind={kind}
      server={server}
      name={name}
    />
  )
}
