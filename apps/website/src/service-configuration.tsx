import { SearchSelect } from './components/ui/search-select'
import {
  FieldDescription,
  FieldGroup,
  Field,
  FieldLabel,
} from '@/components/ui/field'
import { RepositorySource } from './pages/repository-source'
import { BuildInputsFields, type SavedSecrets } from './build-inputs-fields'
import { Link } from '@tanstack/react-router'
import { bytes, ErrorMessage } from './components'
import { Meter } from './components/meter'
import { StateMark } from './components/state-mark'
import type { Volume } from './workspace'
import { useAction } from './use-action'
import { Eye, Plus } from 'lucide-react'
import { newServicePolicy } from './deployment-policy-fields'
import type { ServerAddresses } from './server-addresses'
import { useState, type ReactNode } from 'react'
import type { PlatformConfig, RuntimeConfig } from '@kloud/protocol/platform'
import {
  Button,
  Checkbox,
  Input,
  savedMask,
  Textarea,
} from './components/ui/controls'
import { Card } from './components/ui/card'
import { Nothing, Row, RowList, Section } from './page'
import { LinesInput } from './components/lines-input'
import { CollapsibleSection } from './components/ui/collapsible'

export interface Host extends ServerAddresses {
  id: string
  name: string
  capabilities: string[]
  seen: string | null
  mesh?: boolean
  /** In the private network with a public address. */
  mesh_public?: boolean
}
export const emptyRuntime: RuntimeConfig = {
  environment: {},
  ports: [],
  volumes: [],
  networks: [],
  restart: 'unless-stopped',
}
export function newConfig(): PlatformConfig {
  return {
    connector_id: '',
    deployment: newServicePolicy(),
    source: { type: 'image', image: '' },
    runtime: { ...emptyRuntime },
  }
}
export function newGitSource(
  connector_id = '',
): Extract<PlatformConfig['source'], { type: 'github' }> {
  return {
    type: 'github',
    config: {
      connector_id,
      container_name: 'managed',
      repository: '',
      branch: 'main',
      kind: 'dockerfile',
      build_file: 'Dockerfile',
      context: '.',
      service: 'app',
      enabled: true,
      managed: true,
    },
  }
}
function ShowSaved({
  load,
  onLoad,
  children,
}: {
  load: () => Promise<string>
  onLoad: (value: string) => void
  children: ReactNode
}) {
  const action = useAction()
  return (
    <div>
      <Button
        type="button"
        disabled={!!action.busy}
        onClick={() =>
          void action.run('show', async () => onLoad(await load()))
        }
      >
        <Eye aria-hidden="true" />
        {children}
      </Button>
      <ErrorMessage message={action.error} />
    </div>
  )
}
const defaultFiles = {
  dockerfile: 'Dockerfile',
  compose: 'compose.yaml',
  static: 'Dockerfile',
}
export function SourceFields({
  config,
  onChange,
  serviceType,
  project,
  service,
  saved,
}: {
  config: PlatformConfig
  onChange: (config: PlatformConfig) => void
  serviceType?: 'application' | 'compose'
  project?: string
  service?: string
  saved?: SavedSecrets
}) {
  const [provider, setProvider] = useState<string>()
  const source = config.source
  return (
    <div className="flex flex-col gap-4">
      <Field>
        <FieldLabel>Where the app comes from</FieldLabel>
        <SearchSelect
          value={source.type}
          onChange={(e) => {
            const value = e.target.value
            onChange({
              ...config,
              source:
                value === 'image'
                  ? { type: 'image', image: '' }
                  : value === 'compose'
                    ? { type: 'compose', content: '' }
                    : newGitSource(config.connector_id),
            })
          }}
        >
          <option value="github">Git repository</option>
          <option value="image" disabled={serviceType === 'compose'}>
            Registry image
          </option>
          <option value="compose" disabled={serviceType === 'application'}>
            Pasted Compose
          </option>
          {source.type === 'static' && (
            <option value="static">Uploaded files</option>
          )}
        </SearchSelect>
      </Field>
      {source.type === 'image' && (
        <>
          <Field>
            <FieldLabel>Image</FieldLabel>
            <Input
              data-source-input
              required
              placeholder="nginx:alpine"
              value={source.image}
              onChange={(e) =>
                onChange({
                  ...config,
                  source: { ...source, image: e.target.value },
                })
              }
            />
          </Field>
          <CollapsibleSection
            title="Registry credentials"
            count={source.registry ? 1 : 0}
          >
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel>Registry server (optional)</FieldLabel>
                <Input
                  placeholder="ghcr.io"
                  value={source.registry?.server ?? ''}
                  onChange={(e) =>
                    onChange({
                      ...config,
                      source: {
                        ...source,
                        registry: e.target.value
                          ? {
                              server: e.target.value,
                              username: source.registry?.username ?? '',
                              password: source.registry?.password ?? '',
                            }
                          : undefined,
                      },
                    })
                  }
                />
              </Field>
              {source.registry && (
                <>
                  <Field>
                    <FieldLabel>Registry username</FieldLabel>
                    <Input
                      required
                      value={source.registry.username}
                      onChange={(e) =>
                        onChange({
                          ...config,
                          source: {
                            ...source,
                            registry: {
                              ...source.registry!,
                              username: e.target.value,
                            },
                          },
                        })
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Registry password</FieldLabel>
                    <Input
                      type="password"
                      autoComplete="new-password"
                      required
                      value={source.registry.password}
                      saved={
                        saved && source.registry.password === savedMask
                          ? async () => (await saved()).registry ?? ''
                          : undefined
                      }
                      onChange={(e) =>
                        onChange({
                          ...config,
                          source: {
                            ...source,
                            registry: {
                              ...source.registry!,
                              password: e.target.value,
                            },
                          },
                        })
                      }
                    />
                  </Field>
                </>
              )}
            </div>
          </CollapsibleSection>
        </>
      )}
      {source.type === 'compose' && (
        <Field>
          <FieldLabel>Compose definition</FieldLabel>
          {saved && source.content === savedMask && (
            <ShowSaved
              load={async () => (await saved()).content ?? ''}
              onLoad={(content) =>
                onChange({ ...config, source: { ...source, content } })
              }
            >
              Show the saved file
            </ShowSaved>
          )}
          <Textarea
            data-source-input
            required
            rows={12}
            placeholder={'services:\n  web:\n    image: nginx:alpine'}
            value={source.content}
            onChange={(e) =>
              onChange({
                ...config,
                source: { ...source, content: e.target.value },
              })
            }
          />
          <FieldDescription>
            Ports, folders, networks and health checks are in this file as well.
            It can only use finished images. To build one, use a Git repository.
          </FieldDescription>
        </Field>
      )}
      {source.type === 'github' && (
        <>
          {project && service ? (
            <RepositorySource
              onProvider={setProvider}
              place={{ project, slug: service }}
              value={source.config}
              onChange={(next) =>
                onChange({ ...config, source: { ...source, config: next } })
              }
            />
          ) : (
            <Field>
              <FieldLabel>GitHub repository (owner/repo)</FieldLabel>
              <Input
                data-source-input
                required
                value={source.config.repository}
                onChange={(e) =>
                  onChange({
                    ...config,
                    source: {
                      ...source,
                      config: { ...source.config, repository: e.target.value },
                    },
                  })
                }
              />
            </Field>
          )}
          <FieldGroup className="grid items-start gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel>Deploy as</FieldLabel>
              <SearchSelect
                value={source.config.kind}
                onChange={(e) => {
                  const kind = e.target.value as typeof source.config.kind
                  onChange({
                    ...config,
                    source: {
                      ...source,
                      config: {
                        ...source.config,
                        kind,
                        build_file: defaultFiles[kind],
                        static: kind === 'static' ? { spa: false } : undefined,
                        build_arguments:
                          kind === 'compose'
                            ? undefined
                            : source.config.build_arguments,
                      },
                    },
                  })
                }}
              >
                <option value="dockerfile">Dockerfile</option>
                <option value="compose">Docker Compose</option>
                <option value="static">Static site</option>
              </SearchSelect>
            </Field>
            {(!project || !service || !source.config.connection_id) && (
              <Field>
                <FieldLabel>Branch</FieldLabel>
                <Input
                  data-config-path="source.config.branch"
                  data-source-input
                  required
                  value={source.config.branch}
                  onChange={(e) =>
                    onChange({
                      ...config,
                      source: {
                        ...source,
                        config: { ...source.config, branch: e.target.value },
                      },
                    })
                  }
                />
              </Field>
            )}
            <Field>
              <FieldLabel>Folder of the app</FieldLabel>
              <Input
                value={source.config.app_root ?? '.'}
                required
                onChange={(e) =>
                  onChange({
                    ...config,
                    source: {
                      ...source,
                      config: { ...source.config, app_root: e.target.value },
                    },
                  })
                }
              />
              <FieldDescription>
                {source.config.kind === 'static'
                  ? 'The build command runs in this folder.'
                  : 'Where the app is inside the repository. A dot means the top level.'}
              </FieldDescription>
            </Field>
            {source.config.kind === 'static' && (
              <>
                <Field>
                  <FieldLabel>Build command (optional)</FieldLabel>
                  <Input
                    data-config-path="source.config.static.build_command"
                    placeholder="npm ci && npm run build"
                    value={source.config.static?.build_command ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        source: {
                          ...source,
                          config: {
                            ...source.config,
                            static: {
                              spa: source.config.static?.spa ?? false,
                              build_command: e.target.value || undefined,
                            },
                          },
                        },
                      })
                    }
                  />
                  <FieldDescription>
                    Leave empty when the repository already contains the
                    finished HTML files.
                  </FieldDescription>
                </Field>
                <Field orientation="horizontal">
                  <Checkbox
                    checked={source.config.static?.spa ?? false}
                    onCheckedChange={(value) =>
                      onChange({
                        ...config,
                        source: {
                          ...source,
                          config: {
                            ...source.config,
                            static: {
                              ...source.config.static,
                              spa: value === true,
                            },
                          },
                        },
                      })
                    }
                  />
                  <FieldLabel>
                    Single-page app: serve index.html for unknown paths
                  </FieldLabel>
                </Field>
              </>
            )}
            {source.config.kind !== 'static' && (
              <Field>
                <FieldLabel>Build file</FieldLabel>
                <Input
                  data-config-path="source.config.build_file"
                  data-source-input
                  required
                  value={source.config.build_file}
                  onChange={(e) =>
                    onChange({
                      ...config,
                      source: {
                        ...source,
                        config: {
                          ...source.config,
                          build_file: e.target.value,
                        },
                      },
                    })
                  }
                />
              </Field>
            )}
            <Field>
              <FieldLabel>
                {source.config.kind === 'static'
                  ? 'Folder to publish'
                  : 'Folder the build can use'}
              </FieldLabel>
              <Input
                data-config-path="source.config.context"
                data-source-input
                required
                value={source.config.context}
                onChange={(e) =>
                  onChange({
                    ...config,
                    source: {
                      ...source,
                      config: { ...source.config, context: e.target.value },
                    },
                  })
                }
              />
            </Field>
            {!!Object.keys(source.config.build_arguments ?? {}).length && (
              <Field className="sm:col-span-2">
                <FieldLabel>Older build arguments</FieldLabel>
                <FieldDescription>
                  {Object.keys(source.config.build_arguments!).join(', ')}: the
                  build uses another value than the running app, so these could
                  not move to the Variables tab. Change the type of the variable
                  there and remove them here to use one value for both.
                </FieldDescription>
                <Button
                  type="button"
                  className="self-start"
                  onClick={() =>
                    onChange({
                      ...config,
                      source: {
                        ...source,
                        config: {
                          ...source.config,
                          build_arguments: undefined,
                        },
                      },
                    })
                  }
                >
                  Remove older build arguments
                </Button>
              </Field>
            )}
          </FieldGroup>
          {source.config.connection_id && provider !== 'git' && (
            <Field>
              <FieldLabel>
                Only deploy a push when these files change
              </FieldLabel>
              <LinesInput
                rows={3}
                className="font-mono text-xs"
                data-config-path="source.config.watch_paths"
                placeholder={'apps/api/**\npackages/shared/**'}
                value={source.config.watch_paths ?? []}
                onChange={(paths) =>
                  onChange({
                    ...config,
                    source: {
                      ...source,
                      config: {
                        ...source.config,
                        watch_paths: paths.length ? paths : undefined,
                      },
                    },
                  })
                }
              />
              <FieldDescription>
                One folder, file or pattern per line, from the top of the
                repository. Start a line with ! to leave files out. Empty means
                every push. Changes to {source.config.build_file} always count,
                and skipped pushes stay in the history.
              </FieldDescription>
            </Field>
          )}
        </>
      )}
      {source.type === 'static' && (
        <p className="text-sm text-muted-foreground">
          This service publishes uploaded files. Manage them in the Files tab.
        </p>
      )}
      {source.type !== 'static' && (
        <CollapsibleSection title="Private registries">
          <BuildInputsFields
            project={project}
            service={service}
            value={config.build_inputs}
            saved={saved}
            onChange={(build_inputs) => onChange({ ...config, build_inputs })}
          />
        </CollapsibleSection>
      )}
    </div>
  )
}
interface RuntimeProps {
  value: RuntimeConfig
  onChange: (value: RuntimeConfig) => void
}
const grid =
  'grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] items-start gap-4'
export function ResourceFields({
  value,
  memory,
  onChange,
}: RuntimeProps & {
  /** What it uses now. */
  memory?: number | null
}) {
  return (
    <FieldGroup className={grid}>
      <Field>
        <FieldLabel>Memory limit (MB)</FieldLabel>
        <Input
          placeholder="No limit"
          type="number"
          min={16}
          value={value.memoryMb ?? ''}
          onChange={(e) =>
            onChange({
              ...value,
              memoryMb: e.target.value ? Number(e.target.value) : undefined,
            })
          }
        />
        <FieldDescription>
          {memory ? `Uses ${Math.round(memory / 1048576)} MB now. ` : ''}
          The app is stopped when it needs more.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel>Processor limit (cores)</FieldLabel>
        <Input
          placeholder="No limit"
          type="number"
          min={0.1}
          step={0.1}
          value={value.cpus ?? ''}
          onChange={(e) =>
            onChange({
              ...value,
              cpus: e.target.value ? Number(e.target.value) : undefined,
            })
          }
        />
        <FieldDescription>
          Above this it gets slower, but keeps running.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel>When it stops by itself</FieldLabel>
        <SearchSelect
          value={value.restart}
          onChange={(e) =>
            onChange({
              ...value,
              restart: e.target.value as RuntimeConfig['restart'],
            })
          }
        >
          <option value="unless-stopped">
            Start it again, until you stop it
          </option>
          <option value="always">
            Start it again, also after a server restart
          </option>
          <option value="on-failure">Start it again only after a crash</option>
          <option value="no">Leave it stopped</option>
        </SearchSelect>
      </Field>
    </FieldGroup>
  )
}
export function HealthFields({ value, onChange }: RuntimeProps) {
  return (
    <>
      <Field>
        <FieldLabel>How to check</FieldLabel>
        <Textarea
          className="font-mono text-xs"
          placeholder={'/bin/sh\n-c\ncurl --fail http://localhost:3000/health'}
          defaultValue={value.healthcheck?.command.join('\n') ?? ''}
          onChange={(e) =>
            onChange({
              ...value,
              healthcheck: e.target.value
                ? {
                    command: e.target.value.split('\n'),
                    intervalSeconds: value.healthcheck?.intervalSeconds ?? 30,
                  }
                : undefined,
            })
          }
        />
        <FieldDescription>
          A command that runs inside the app, with one argument per line. Empty
          uses the check of the image, if it has one.
        </FieldDescription>
      </Field>
      {value.healthcheck && (
        <Field className="max-w-60">
          <FieldLabel>Every (seconds)</FieldLabel>
          <Input
            type="number"
            min={1}
            max={3600}
            value={value.healthcheck.intervalSeconds}
            onChange={(e) =>
              onChange({
                ...value,
                healthcheck: {
                  ...value.healthcheck!,
                  intervalSeconds: Number(e.target.value),
                },
              })
            }
          />
        </Field>
      )}
    </>
  )
}
/** The networks that the app joins besides its own. */
export function NetworkFields({ value, onChange }: RuntimeProps) {
  const [name, setName] = useState<string>()
  const join = () => {
    const next = name?.trim()
    if (!next) return
    if (!value.networks.includes(next))
      onChange({ ...value, networks: [...value.networks, next] })
    setName(undefined)
  }
  return (
    <Section
      title="Networks"
      description="Apps in the same network can reach each other by name. The app is always in the one of its project."
      action={
        name === undefined && (
          <Button type="button" onClick={() => setName('')}>
            <Plus aria-hidden="true" />
            Join another
          </Button>
        )
      }
    >
      {name !== undefined && (
        <Card>
          <Field>
            <FieldLabel>Name of the network</FieldLabel>
            <div className="flex flex-wrap gap-2">
              <Input
                autoFocus
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-[1_1_200px]"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  // Enter would save all settings.
                  event.preventDefault()
                  join()
                }}
              />
              <Button type="button" disabled={!name.trim()} onClick={join}>
                Join
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setName(undefined)}
              >
                Cancel
              </Button>
            </div>
            <FieldDescription>
              A Docker network that exists on the server of the app.
            </FieldDescription>
          </Field>
        </Card>
      )}
      {!!value.networks.length && (
        <RowList>
          {value.networks.map((network) => (
            <Row
              key={network}
              title={
                <span className="font-mono text-[12.5px] font-normal">
                  {network}
                </span>
              }
            >
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Leave ${network}`}
                onClick={() =>
                  onChange({
                    ...value,
                    networks: value.networks.filter((item) => item !== network),
                  })
                }
              >
                Leave
              </Button>
            </Row>
          ))}
        </RowList>
      )}
    </Section>
  )
}
/** Ports of the server itself, which a domain does not need. */
export function PortFields({ value, onChange }: RuntimeProps) {
  const change = (
    index: number,
    patch: Partial<(typeof value.ports)[number]>,
  ) =>
    onChange({
      ...value,
      ports: value.ports.map((port, i) =>
        i === index ? { ...port, ...patch } : port,
      ),
    })
  return (
    <Section
      title="Ports of the server"
      description="Opened by the app itself. A domain does not need one, and two versions cannot use the same port at once."
      action={
        <Button
          type="button"
          onClick={() =>
            onChange({
              ...value,
              ports: [
                ...value.ports,
                { host: 8080, container: 80, protocol: 'tcp' },
              ],
            })
          }
        >
          <Plus aria-hidden="true" />
          Add port
        </Button>
      }
    >
      {!!value.ports.length && (
        <Card>
          {value.ports.map((port, i) => (
            <FieldGroup
              key={i}
              className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px_auto]"
            >
              <Field>
                <FieldLabel>Port of the server</FieldLabel>
                <Input
                  type="number"
                  required
                  min={1}
                  max={65535}
                  value={port.host}
                  onChange={(e) => change(i, { host: Number(e.target.value) })}
                />
              </Field>
              <Field>
                <FieldLabel>Port inside the app</FieldLabel>
                <Input
                  type="number"
                  required
                  min={1}
                  max={65535}
                  value={port.container}
                  onChange={(e) =>
                    change(i, { container: Number(e.target.value) })
                  }
                />
              </Field>
              <Field>
                <FieldLabel>Protocol</FieldLabel>
                <SearchSelect
                  value={port.protocol}
                  onChange={(e) =>
                    change(i, { protocol: e.target.value as 'tcp' | 'udp' })
                  }
                >
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </SearchSelect>
              </Field>
              <Button
                type="button"
                variant="ghost"
                aria-label={`Remove port ${port.host}`}
                onClick={() =>
                  onChange({
                    ...value,
                    ports: value.ports.filter((_, j) => j !== i),
                  })
                }
              >
                Remove
              </Button>
            </FieldGroup>
          ))}
        </Card>
      )}
    </Section>
  )
}
export function HostField({
  config,
  hosts,
  onChange,
}: {
  config: PlatformConfig
  hosts: Host[]
  onChange: (config: PlatformConfig) => void
}) {
  return (
    <Field>
      <FieldLabel>Server</FieldLabel>
      <SearchSelect
        required
        value={config.connector_id}
        onChange={(e) =>
          onChange({
            ...config,
            connector_id: e.target.value,
            source:
              config.source.type === 'github'
                ? {
                    ...config.source,
                    config: {
                      ...config.source.config,
                      connector_id: e.target.value,
                      kind:
                        config.source.config.kind === ('git-compose' as string)
                          ? 'compose'
                          : config.source.config.kind,
                    },
                  }
                : config.source,
          })
        }
      >
        <option value="">Select a host</option>
        {hosts.map((h) => (
          <option
            key={h.id}
            value={h.id}
            disabled={
              !h.capabilities.includes('deploy') ||
              !h.seen ||
              Date.now() - Date.parse(h.seen) > 20000
            }
          >
            {h.name}
            {!h.capabilities.includes('deploy')
              ? ' (deployments disabled)'
              : !h.seen || Date.now() - Date.parse(h.seen) > 20000
                ? ' (not connected)'
                : ''}
          </option>
        ))}
      </SearchSelect>
    </Field>
  )
}

/** Folders of the app that are kept in a volume of its server. */
export function VolumeFields({
  value,
  sizes,
  server,
  onChange,
}: RuntimeProps & {
  /** Of the volumes that the running app uses. */
  sizes: Volume[]
  server?: string
}) {
  const [open, setOpen] = useState<number>()
  const change = (
    index: number,
    patch: Partial<(typeof value.volumes)[number]>,
  ) =>
    onChange({
      ...value,
      volumes: value.volumes.map((volume, i) =>
        i === index ? { ...volume, ...patch } : volume,
      ),
    })
  const writes = value.volumes.some((volume) => !volume.readOnly)
  return (
    <>
      <Section
        title="Folders that stay"
        description="Files here survive a new deployment. Everything else in the app starts fresh each time."
        action={
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setOpen(value.volumes.length)
              onChange({
                ...value,
                volumes: [
                  ...value.volumes,
                  { source: 'data', target: '/data', readOnly: false },
                ],
              })
            }}
          >
            <Plus aria-hidden="true" />
            Keep another folder
          </Button>
        }
      >
        {value.volumes.length ? (
          <RowList>
            {value.volumes.map((volume, i) => {
              const size = sizes.find((item) => item.name === volume.source)
              const editing = open === i
              return (
                <Row
                  key={i}
                  title={
                    <span className="font-mono text-[13px]">
                      {volume.target}
                    </span>
                  }
                  below={
                    editing && (
                      <FieldGroup className="grid items-end gap-3 pt-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_170px_auto]">
                        <Field>
                          <FieldLabel>Folder in the app</FieldLabel>
                          <Input
                            required
                            placeholder="/data"
                            value={volume.target}
                            onChange={(e) =>
                              change(i, { target: e.target.value })
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Name of the volume</FieldLabel>
                          <Input
                            required
                            value={volume.source}
                            onChange={(e) =>
                              change(i, { source: e.target.value })
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel>The app</FieldLabel>
                          <SearchSelect
                            value={String(volume.readOnly)}
                            onChange={(e) =>
                              change(i, { readOnly: e.target.value === 'true' })
                            }
                          >
                            <option value="false">Reads and writes</option>
                            <option value="true">Only reads</option>
                          </SearchSelect>
                        </Field>
                        <Button
                          type="button"
                          variant="destructive"
                          aria-label={`Remove folder ${volume.target}`}
                          onClick={() => {
                            setOpen(undefined)
                            onChange({
                              ...value,
                              volumes: value.volumes.filter((_, j) => j !== i),
                            })
                          }}
                        >
                          Remove
                        </Button>
                      </FieldGroup>
                    )
                  }
                  detail={`Kept in the volume ${volume.source}${server ? ` on ${server}` : ''}${volume.readOnly ? ', the app only reads it' : ''}`}
                >
                  {size && (
                    <div className="flex w-44 flex-col gap-1.5 text-[13px]">
                      {bytes(size.size)}
                      {size.share !== null && (
                        <>
                          <Meter
                            label={`Size of ${volume.source}`}
                            text={`${Math.round(size.share)}% of the server`}
                            value={size.share}
                            limit={size.limit}
                          />
                          <span className="text-[12.5px] text-muted-foreground">
                            Warning at {size.limit}% of the server
                          </span>
                        </>
                      )}
                    </div>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    aria-expanded={editing}
                    aria-label={`${editing ? 'Close' : 'Change'} ${volume.target}`}
                    onClick={() => setOpen(editing ? undefined : i)}
                  >
                    {editing ? 'Close' : 'Change'}
                  </Button>
                </Row>
              )
            })}
          </RowList>
        ) : (
          <Nothing title="Nothing is kept yet" />
        )}
      </Section>
      {!!value.volumes.length && (
        <Card className="flex-row flex-wrap items-center gap-x-[18px] gap-y-3 px-[18px] py-3.5">
          <div className="min-w-0 flex-[1_1_300px]">
            <StateMark
              state={writes ? 'new' : 'done'}
              label={
                writes
                  ? 'Deploying needs a short pause while the app writes to a folder'
                  : 'This does not get in the way of deploying without downtime'
              }
              className="text-sm font-semibold whitespace-normal text-foreground"
            />
            <p className="mt-[3px] ml-[18px] text-[13px] leading-normal text-muted-foreground">
              {writes
                ? 'Two versions writing at once could damage the files. For uploads, S3 storage avoids that.'
                : 'The app only reads these folders, so two versions can run at once.'}
            </p>
          </div>
          {writes && (
            <Button asChild>
              <Link to="/apps/new">Use S3 storage</Link>
            </Button>
          )}
        </Card>
      )}
    </>
  )
}
