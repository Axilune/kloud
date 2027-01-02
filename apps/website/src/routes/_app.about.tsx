import { createFileRoute, Link } from '@tanstack/react-router'
import { ExternalLink } from 'lucide-react'
import { canBrowseConnectors, isOperator, type Connector } from '../api'
import { useLive } from '../components'
import { CommitMenu } from '../components/commit-menu'
import { CopyButton } from '../components/copy-button'
import { Card } from '../components/ui/card'
import { Button } from '../components/ui/controls'
import { useKloudVersion, versionName } from '../kloud-version'
import { Facts, Page } from '../page'
import { useWorkspace } from '../workspace'

export const Route = createFileRoute('/_app/about')({ component: About })

const source = 'https://github.com/Axilune/kloud'

function About() {
  const { user } = useWorkspace()
  const { now } = useKloudVersion()
  const { data } = useLive<Connector[]>(
    canBrowseConnectors(user) ? '/connectors' : null,
  )
  const servers = data?.filter((item) => !item.revoked)
  const connected = servers?.filter((item) => item.seen && !item.stale).length
  // Nothing about your servers or addresses, because reports can be public.
  const details = [
    `Kloud ${now ? versionName(now) : 'version not known'}`,
    ...(now?.revision ? [`Commit ${now.revision}`] : []),
    ...(servers ? [`${connected} of ${servers.length} servers connected`] : []),
    `Browser ${navigator.userAgent}`,
  ].join('\n')
  return (
    <Page title="About Kloud">
      <div className="flex w-full max-w-[640px] flex-col gap-6">
        <div className="flex flex-wrap items-center gap-[18px]">
          <div
            aria-hidden="true"
            className="grid size-14 shrink-0 place-items-center rounded-[14px] bg-primary text-[28px] font-bold text-primary-foreground"
          >
            K
          </div>
          <div className="min-w-0 flex-[1_1_240px]">
            <p className="text-[26px] leading-tight font-semibold tracking-tight">
              Kloud {now?.version}
            </p>
            <p className="mt-1 text-muted-foreground">
              Kloud hosts your apps, sites and databases on your own servers.
            </p>
          </div>
        </div>
        <Card>
          <Facts
            items={[
              ['Version', now ? versionName(now) : ''],
              !!now?.revision && [
                'Source',
                <CommitMenu
                  key="commit"
                  commit={now.revision}
                  url={`${source}/commit/${now.revision}`}
                />,
              ],
              !!now?.update && [
                'Newest release',
                isOperator(user) ? (
                  <Link
                    key="update"
                    to="/manage"
                    search={{ tab: 'updates' }}
                    className="text-primary hover:text-link-hover"
                  >
                    {now.update} is ready
                  </Link>
                ) : (
                  now.update
                ),
              ],
              !!servers && [
                'Connectors',
                connected === servers.length
                  ? `${connected} connected`
                  : `${connected} of ${servers.length} connected`,
              ],
            ]}
          />
        </Card>
        <div className="flex flex-wrap gap-2.5">
          <Button asChild>
            <a href={`${source}/releases`} target="_blank" rel="noreferrer">
              Releases on GitHub
              <ExternalLink aria-hidden="true" />
            </a>
          </Button>
          <CopyButton
            variant="ghost"
            text={details}
            label="Copy details for a bug report"
          >
            Copy details for a bug report
          </CopyButton>
        </div>
      </div>
    </Page>
  )
}
