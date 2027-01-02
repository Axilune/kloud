import { useEffect, useState } from 'react'
import type { DeploymentConfig } from '@kloud/protocol'
import { Button } from '../components/ui/controls'
import { RowList, Row } from '../page'
import { RepositoryDeploymentOptions } from '../repository-deployment-options'
import { RepositoryOnboarding } from '../repository-onboarding'
import {
  RepositoryLink,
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
    [link, setLink] = useState('')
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
          <RepositoryLink
            link={link}
            onLink={setLink}
            check={check}
            where={{ made: place }}
            prepare={async () => place}
          />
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
