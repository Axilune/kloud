import { useEffect, useState } from 'react'
import type { DeploymentConfig } from '@kloud/protocol'
import { ErrorMessage } from '../components'
import { Button, Input } from '../components/ui/controls'
import { Field, FieldLabel } from '../components/ui/field'
import { RowList, Row } from '../page'
import { RepositoryDeploymentOptions } from '../repository-deployment-options'
import { RepositoryOnboarding } from '../repository-onboarding'
import {
  ConnectRepository,
  LinkStatus,
  sourceOf,
  useLinkCheck,
  type Place,
} from './git-source'

/** The repository of an app that exists: what it is now, and another link. */
export function RepositorySource({
  place,
  value,
  onProvider,
  onChange,
}: {
  place: Place
  value: DeploymentConfig
  onProvider: (provider?: string) => void
  onChange: (value: DeploymentConfig) => void
}) {
  const [editing, setEditing] = useState(!value.repository),
    [link, setLink] = useState(''),
    [connecting, setConnecting] = useState(false)
  const check = useLinkCheck(editing ? link : '', { made: place })
  const answer = check.answer
  const found = answer && answer.access !== 'none' ? answer : undefined
  useEffect(() => {
    if (found)
      onChange({
        ...sourceOf(found, found.inspection.options?.[0]),
        connector_id: value.connector_id,
      })
  }, [found])
  const host = new URL(value.provider_url ?? 'https://github.com').hostname
  return (
    <>
      {value.repository && !editing && (
        <RowList>
          <Row
            title={value.repository}
            detail={
              value.connection_id
                ? `From ${host}, through a saved connection`
                : `Public link from ${host}. New pushes do not deploy on their own.`
            }
          >
            <Button type="button" onClick={() => setEditing(true)}>
              Use another repository
            </Button>
          </Row>
        </RowList>
      )}
      {editing && (
        <>
          <Field>
            <FieldLabel>Link of the repository</FieldLabel>
            <Input
              autoComplete="off"
              spellCheck={false}
              placeholder="https://github.com/you/your-app"
              value={link}
              onChange={(event) => setLink(event.target.value)}
            />
          </Field>
          {check.checking && (
            <p role="status" className="text-[13px] text-muted-foreground">
              Checking the link…
            </p>
          )}
          <ErrorMessage message={check.error} />
          {found && (
            <LinkStatus
              answer={found}
              onConnect={
                found.access === 'public'
                  ? () => setConnecting(true)
                  : undefined
              }
            />
          )}
          {answer && (answer.access === 'none' || connecting) && (
            <ConnectRepository
              link={link.trim()}
              answer={
                answer.access === 'none'
                  ? answer
                  : {
                      repository: answer.repository,
                      provider_url: answer.provider_url,
                    }
              }
              prepare={async () => place}
              onConnected={() => {
                setConnecting(false)
                check.again()
              }}
            />
          )}
          {found && !!found.inspection.options?.length && (
            <RepositoryDeploymentOptions
              value={value}
              options={found.inspection.options}
              onChange={onChange}
            />
          )}
        </>
      )}
      {value.connection_id && !editing && (
        <RepositoryOnboarding
          onProvider={onProvider}
          project={place.project}
          service={place.slug}
          value={value}
          onChange={onChange}
        />
      )}
    </>
  )
}
