import { createFileRoute, getRouteApi } from '@tanstack/react-router'
import { CloudflareConnect } from '../cloudflare-connect'

export const Route = createFileRoute('/_app/connect/cloudflare')({
  staticData: { shell: { title: 'Connect Cloudflare', active: 'dns' } },
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.project === 'string' ? { project: search.project } : {}),
  }),
  component: Page,
})
const app = getRouteApi('/_app')
function Page() {
  return (
    <CloudflareConnect
      projects={app.useLoaderData().projects}
      initial={(Route.useSearch() as { project?: string }).project}
    />
  )
}
