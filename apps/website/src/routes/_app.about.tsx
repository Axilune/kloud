import { createFileRoute } from '@tanstack/react-router'
import { Page } from '../page'

export const Route = createFileRoute('/_app/about')({
  component: () => (
    <Page title="About">
      <p className="max-w-[60ch] text-muted-foreground">
        Kloud hosts your apps, sites and databases on your own servers.
      </p>
    </Page>
  ),
})
