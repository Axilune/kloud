import { createFileRoute } from '@tanstack/react-router'
import { CloudflareConnect } from '../cloudflare-connect'
import { Page as Frame } from '../page'
import { useWorkspace } from '../workspace'

export const Route = createFileRoute('/_app/connect/cloudflare')({
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.project === 'string' ? { project: search.project } : {}),
  }),
  component: Page,
})
function Page() {
  return (
    <Frame
      title="Connect Cloudflare"
      lead="Then Kloud can create the DNS records of your apps."
      crumbs={[{ label: 'Integrations', to: '/integrations' }]}
    >
      <CloudflareConnect
        projects={useWorkspace().projects.map((item) => ({
          ...item,
          can_manage_access: item.can_manage,
        }))}
        initial={(Route.useSearch() as { project?: string }).project}
      />
    </Frame>
  )
}
