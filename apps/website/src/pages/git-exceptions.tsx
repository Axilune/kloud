import { useState } from 'react'
import { api } from '../api'
import { ErrorMessage, useLive } from '../components'
import { useConfirmation } from '../components/ui/confirmation-dialog'
import { Button } from '../components/ui/controls'
import { Row, RowList, Section } from '../page'
import { useAction } from '../use-action'
import { ago } from '../workspace'

interface Exception {
  connection: string
  connection_name: string
  project: string
  service: string
  name: string
  project_name: string
  space: string | null
  repository: string
  once: boolean
  used: string | null
  created: string
}

/** Apps that kept a Git connection when they moved away from it. */
export function GitExceptions() {
  const [turn, setTurn] = useState(0)
  const { data, error } = useLive<Exception[]>('/git-exceptions', turn)
  const { confirm, confirmationDialog } = useConfirmation()
  const action = useAction(() => setTurn((value) => value + 1))
  if (!data?.length) return <ErrorMessage message={error} />
  return (
    <Section
      title="Single apps that may use a connection"
      description="These apps live in a place where the connection is not shared. Nothing else there can use it."
    >
      {confirmationDialog}
      <ErrorMessage message={action.error} />
      <RowList>
        {data.map((item) => (
          <Row
            key={`${item.connection}/${item.project}/${item.service}`}
            title={item.name}
            detail={`${item.connection_name}, only for ${item.repository}. In ${item.space ?? item.project_name}. ${
              item.once
                ? item.used
                  ? `Its one deployment was ${ago(item.used)}.`
                  : 'For one more deployment.'
                : 'Until you end it.'
            }`}
          >
            <Button
              disabled={!!action.busy}
              onClick={async () => {
                if (
                  await confirm({
                    title: `Stop ${item.name} from using ${item.connection_name}?`,
                    description:
                      'The app keeps running. It needs another connection before its next deployment.',
                    actionLabel: 'Stop using it',
                    variant: 'destructive',
                  })
                )
                  void action.run('end', () =>
                    api(
                      `/git-exceptions/${item.connection}/${item.project}/${item.service}`,
                      'DELETE',
                    ),
                  )
              }}
            >
              End
            </Button>
          </Row>
        ))}
      </RowList>
    </Section>
  )
}
