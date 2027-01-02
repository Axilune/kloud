import { createFileRoute } from '@tanstack/react-router'
import { CommitMenu } from '../components/commit-menu'
import { Card } from '../components/ui/card'
import { useKloudVersion, versionName } from '../kloud-version'
import { Facts, Page } from '../page'

export const Route = createFileRoute('/_app/about')({ component: About })

function About() {
  const { now } = useKloudVersion()
  return (
    <Page title="About Kloud">
      <p className="max-w-[60ch] text-muted-foreground">
        Kloud hosts your apps, sites and databases on your own servers.
      </p>
      <Card>
        <Facts
          items={[
            ['Version', now ? versionName(now) : ''],
            !!now?.revision && [
              'Commit',
              <CommitMenu
                key="commit"
                commit={now.revision}
                url={`https://github.com/Axilune/kloud/commit/${now.revision}`}
              />,
            ],
            [
              'What changed',
              <a
                key="releases"
                href="https://github.com/Axilune/kloud/releases"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                Releases on GitHub
              </a>,
            ],
          ]}
        />
      </Card>
    </Page>
  )
}
