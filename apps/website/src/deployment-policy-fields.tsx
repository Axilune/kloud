import { SearchSelect } from './components/ui/search-select'
import type { DeploymentPolicy } from '@kloud/protocol/platform'
import { deploymentPolicySchema } from '@kloud/protocol/platform'
import { Card } from './components/ui/card'
import { CollapsibleSection } from './components/ui/collapsible'
import { Checkbox, Input, Textarea } from './components/ui/controls'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from './components/ui/field'
import { Switch } from './components/ui/switch'
import { Section } from './page'

export function defaultDeploymentPolicy(): DeploymentPolicy {
  return deploymentPolicySchema.parse({})
}
/** Replacing the running version works for any app. Doing it without downtime
 * needs a domain and no storage, so it is a choice. */
export function newServicePolicy(): DeploymentPolicy {
  return {
    ...defaultDeploymentPolicy(),
    strategy: 'stop-first',
    allowDowntime: true,
  }
}
type Service = NonNullable<DeploymentPolicy['compose']>['services'][string]
const lines = (text: string) =>
  text
    .split('\n')
    .map((value) => value.trim())
    .filter(Boolean)
const signals = {
  '': 'What the image asks for, usually SIGTERM',
  SIGTERM: 'SIGTERM',
  SIGINT: 'SIGINT, like Ctrl+C',
  SIGQUIT: 'SIGQUIT',
  SIGHUP: 'SIGHUP',
  SIGUSR1: 'SIGUSR1',
  SIGUSR2: 'SIGUSR2',
}

/** How a new version takes over from the running one. */
export function DeploymentPolicyFields({
  value,
  onChange,
  port,
  obstacle,
  services,
  fromGit,
}: {
  value?: DeploymentPolicy
  onChange: (value: DeploymentPolicy) => void
  /** The port that the domain of this app leads to. */
  port?: number
  /** Why two versions of this app cannot run at the same time. */
  obstacle?: string
  /** For Compose: its services, and the port of those with a domain. */
  services?: { name: string; port?: number }[]
  fromGit?: boolean
}) {
  const policy = value ?? newServicePolicy()
  const seamless = policy.strategy === 'blue-green'
  const { readiness } = policy
  const chosen = policy.compose?.services ?? {}
  const update = (patch: Partial<DeploymentPolicy>) =>
    onChange({ ...policy, ...patch })
  const ready = (patch: Partial<DeploymentPolicy['readiness']>) =>
    update({ readiness: { ...readiness, ...patch } })
  const service = (name: string, patch: Partial<Service>) =>
    update({
      compose: {
        services: { ...chosen, [name]: { ...chosen[name]!, ...patch } },
      },
    })
  const probe = (number = 3000) => ({
    port: number,
    path: '/',
    timeoutSeconds: 5,
  })
  const method = readiness.waitSeconds
    ? 'wait'
    : readiness.dockerHealth
      ? 'image'
      : 'http'
  const choose = (next: string) =>
    ready({
      dockerHealth: next === 'image',
      waitSeconds: next === 'wait' ? 10 : undefined,
      http: next === 'http' && !services ? probe(port) : undefined,
    })
  function toggle(on: boolean) {
    if (!on)
      // Without `compose`, the whole stack is updated as Compose does it.
      return onChange({
        ...policy,
        strategy: 'stop-first',
        allowDowntime: true,
        compose: undefined,
      })
    const web = services?.filter((item) => item.port) ?? []
    onChange({
      ...policy,
      strategy: 'blue-green',
      allowDowntime: false,
      // The switch says what this means, so turning it on is the review.
      compatibilityReviewed: true,
      readiness: {
        ...readiness,
        dockerHealth: false,
        waitSeconds: undefined,
        http: services ? undefined : probe(port),
      },
      ...(services
        ? {
            compose: {
              services: Object.fromEntries(
                web.map((item) => [
                  item.name,
                  {
                    include: [],
                    exclude: [],
                    action: 'redeploy' as const,
                    http: probe(item.port),
                  },
                ]),
              ),
            },
          }
        : {}),
    })
  }
  const names = [
    ...new Set([
      ...(services?.map((item) => item.name) ?? []),
      ...Object.keys(chosen),
    ]),
  ]
  const number = (
    label: string,
    current: number,
    [min, max]: [number, number],
    set: (value: number) => void,
    help?: string,
  ) => (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        type="number"
        required
        min={min}
        max={max}
        value={current}
        onChange={(event) => set(Number(event.target.value))}
      />
      {help && <FieldDescription>{help}</FieldDescription>}
    </Field>
  )
  const address = (
    current: NonNullable<DeploymentPolicy['readiness']['http']>,
    set: (value: typeof current) => void,
  ) => (
    <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
      {number('Port of the app', current.port, [1, 65535], (next) =>
        set({ ...current, port: next }),
      )}
      <Field>
        <FieldLabel>Path to check</FieldLabel>
        <Input
          required
          pattern="/\S*"
          value={current.path}
          onChange={(event) => set({ ...current, path: event.target.value })}
        />
      </Field>
    </FieldGroup>
  )
  return (
    <Section
      title="Deploy without downtime"
      beside={
        <Switch
          aria-label="Deploy without downtime"
          checked={seamless}
          disabled={!seamless && !!obstacle}
          onCheckedChange={toggle}
        />
      }
      description={
        seamless
          ? 'The new version starts next to the old one. Visitors move over once it is ready, and then the old one stops. If it never gets ready, the old one keeps running.'
          : (obstacle ??
            'Off. The old version stops before the new one starts, so the app is away for a moment.')
      }
    >
      <Card className="flex flex-col gap-4">
        {seamless && (
          <>
            <p className="text-[13px] text-muted-foreground">
              Both versions run at the same time for a moment. If they share a
              database, a change to its tables has to work for both.
            </p>
            {services && (
              <Field>
                <FieldLabel>Services to replace this way</FieldLabel>
                <FieldDescription>
                  Only services with a domain. The rest, like databases, is
                  never doubled and only restarts when its own settings change.
                </FieldDescription>
                {names.map((name) => {
                  const known = services.find((item) => item.name === name)
                  return (
                    <div key={name} className="flex flex-col gap-3">
                      <Field orientation="horizontal">
                        <Checkbox
                          checked={!!chosen[name]}
                          disabled={!chosen[name] && !known?.port}
                          onCheckedChange={(on) => {
                            const { [name]: _, ...others } = chosen
                            update({
                              compose: {
                                services:
                                  on === true
                                    ? {
                                        ...others,
                                        [name]: {
                                          include: [],
                                          exclude: [],
                                          action: 'redeploy',
                                          http:
                                            method === 'http'
                                              ? probe(known?.port)
                                              : undefined,
                                        },
                                      }
                                    : others,
                              },
                            })
                          }}
                        />
                        <FieldLabel>
                          {name}
                          {!known?.port && ' (no domain)'}
                        </FieldLabel>
                      </Field>
                      {method === 'http' && chosen[name]?.http && (
                        <div className="pl-6">
                          {address(chosen[name].http, (http) =>
                            service(name, { http }),
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </Field>
            )}
            <Field>
              <FieldLabel>The new version is ready when</FieldLabel>
              <SearchSelect
                value={method}
                onChange={(event) => {
                  const next = event.target.value
                  if (!services) return choose(next)
                  onChange({
                    ...policy,
                    readiness: {
                      ...readiness,
                      dockerHealth: next === 'image',
                      waitSeconds: next === 'wait' ? 10 : undefined,
                      http: undefined,
                    },
                    compose: {
                      services: Object.fromEntries(
                        Object.entries(chosen).map(([name, rule]) => [
                          name,
                          {
                            ...rule,
                            http:
                              next === 'http'
                                ? probe(
                                    services.find((item) => item.name === name)
                                      ?.port,
                                  )
                                : undefined,
                          },
                        ]),
                      ),
                    },
                  })
                }}
              >
                <option value="http">It answers a web request</option>
                <option value="image">
                  The health check of its image succeeds
                </option>
                <option value="wait">It has run for a few seconds</option>
              </SearchSelect>
            </Field>
            {!services &&
              method === 'http' &&
              address(readiness.http ?? probe(port), (http) => ready({ http }))}
            {method === 'wait' &&
              number(
                'Seconds to wait',
                readiness.waitSeconds ?? 10,
                [1, 300],
                (waitSeconds) => ready({ waitSeconds }),
                'Kloud only sees whether it stops in that time, not whether it works.',
              )}
          </>
        )}
        <CollapsibleSection title="Timing and shutdown">
          <FieldGroup className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
            {seamless &&
              number(
                'Give up after (seconds)',
                readiness.timeoutSeconds,
                [1, 1800],
                (timeoutSeconds) => ready({ timeoutSeconds }),
                'The deployment fails if the new version is not ready by then.',
              )}
            {seamless &&
              number(
                'Keep the old version for (seconds)',
                policy.drainSeconds ?? 5,
                [0, 300],
                (drainSeconds) => update({ drainSeconds }),
                'After visitors have moved, so it can finish open requests.',
              )}
            {number(
              'Time to shut down (seconds)',
              policy.stopGraceSeconds,
              [0, 300],
              (stopGraceSeconds) => update({ stopGraceSeconds }),
              'The app is asked to stop, and ended if it takes longer.',
            )}
            <Field>
              <FieldLabel>Signal to stop</FieldLabel>
              <SearchSelect
                value={policy.stopSignal ?? ''}
                onChange={(event) =>
                  update({
                    stopSignal: (event.target.value ||
                      undefined) as DeploymentPolicy['stopSignal'],
                  })
                }
              >
                {Object.entries(signals).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </SearchSelect>
            </Field>
          </FieldGroup>
        </CollapsibleSection>
        {seamless && services && fromGit && !!Object.keys(chosen).length && (
          <CollapsibleSection title="Only deploy a service when its files change">
            <p className="text-[13px] text-muted-foreground">
              For automatic deployments. Write one path per line, such as{' '}
              <code>apps/web/**</code>. Empty means every change.
            </p>
            {Object.entries(chosen).map(([name, rule]) => (
              <FieldGroup
                key={name}
                className="grid grid-cols-1 gap-4 sm:grid-cols-2"
              >
                <Field>
                  <FieldLabel>{name}: files that count</FieldLabel>
                  <Textarea
                    rows={3}
                    value={rule.include.join('\n')}
                    onChange={(event) =>
                      service(name, { include: lines(event.target.value) })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel>{name}: files to ignore</FieldLabel>
                  <Textarea
                    rows={3}
                    value={rule.exclude.join('\n')}
                    onChange={(event) =>
                      service(name, { exclude: lines(event.target.value) })
                    }
                  />
                </Field>
              </FieldGroup>
            ))}
          </CollapsibleSection>
        )}
      </Card>
    </Section>
  )
}
