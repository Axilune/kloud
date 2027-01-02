import { SearchSelect } from './components/ui/search-select'
import {
  FieldDescription,
  FieldGroup,
  Field,
  FieldLabel,
} from '@/components/ui/field'
import { RepositorySource } from './pages/repository-source'
import { BuildInputsFields, type SavedSecrets } from './build-inputs-fields'
import { ErrorMessage } from './components'
import { useAction } from './use-action'
import { Eye } from 'lucide-react'
import { newServicePolicy } from './deployment-policy-fields'
import type { ServerAddresses } from './server-addresses'
import { Children, isValidElement, useState, type ReactNode } from 'react'
import type { PlatformConfig, RuntimeConfig } from '@kloud/protocol/platform'
import {
  Button,
  Checkbox,
  Input,
  savedMask,
  Textarea,
} from './components/ui/controls'
import { Card, CardHeader, CardTitle, CardContent } from './components/ui/card'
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
  mode,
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
  mode?: 'create'
}) {
  const [provider, setProvider] = useState<string>()
  const source = config.source
  return (
    <div className="flex flex-col gap-4">
      {mode !== 'create' && (
        <>
          {' '}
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
        </>
      )}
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
          <CreationSettings
            compact
            title="Registry credentials"
            count={source.registry ? 1 : 0}
          >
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
          </CreationSettings>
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
          {mode !== 'create' && (
            <>
              {' '}
              <span className="text-xs text-muted-foreground">
                Compose owns environment, ports, volumes, networks, and health
                checks. Use images here; use a Git repository for builds.
              </span>
            </>
          )}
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
          <CreationSettings
            compact
            title="How it is built"
            count={
              Number(source.config.branch !== 'main') +
              Number(
                source.config.build_file !== defaultFiles[source.config.kind],
              ) +
              Number(source.config.context !== '.')
            }
          >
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
              <span className="text-xs text-muted-foreground">
                {source.config.kind === 'static'
                  ? 'The build command runs in this folder.'
                  : 'Where the app is inside the repository. A dot means the top level.'}
              </span>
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
                  <span className="text-xs text-muted-foreground">
                    Leave empty when the repository already contains the
                    finished HTML files.
                  </span>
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
              <Field>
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
          </CreationSettings>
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
export type RuntimeSection =
  'resources' | 'ports' | 'volumes' | 'networks' | 'health'
export function RuntimeFields({
  value,
  onChange,
  compact = false,
  sections,
}: {
  value: RuntimeConfig
  onChange: (value: RuntimeConfig) => void
  compact?: boolean
  /** Shows only these, when a page spreads the settings over tabs. */
  sections?: RuntimeSection[]
}) {
  const shows = (section: RuntimeSection) =>
    !sections || sections.includes(section)
  return (
    <div className="flex flex-col gap-5">
      {shows('resources') && (
        <CreationSettings
          compact={compact}
          title="Memory, processor and restarts"
          count={
            Number(!!value.memoryMb) +
            Number(!!value.cpus) +
            Number(value.restart !== 'unless-stopped')
          }
        >
          <FieldGroup className="grid gap-4 md:grid-cols-3">
            <Field>
              <FieldLabel>Start again by itself</FieldLabel>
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
                  Always, until you stop it
                </option>
                <option value="always">
                  Always, also after a server restart
                </option>
                <option value="on-failure">Only after a crash</option>
                <option value="no">Never</option>
              </SearchSelect>
            </Field>
            <Field>
              <FieldLabel>Most memory (MB)</FieldLabel>
              <Input
                placeholder="No limit"
                type="number"
                min={16}
                value={value.memoryMb ?? ''}
                onChange={(e) =>
                  onChange({
                    ...value,
                    memoryMb: e.target.value
                      ? Number(e.target.value)
                      : undefined,
                  })
                }
              />
            </Field>
            <Field>
              <FieldLabel>Most processor cores</FieldLabel>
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
            </Field>
          </FieldGroup>
        </CreationSettings>
      )}
      {shows('ports') && (
        <CreationSettings
          compact={compact}
          card
          title="Ports of the server"
          count={value.ports.length}
        >
          <h2 className="font-semibold">Ports of the server</h2>
          {value.ports.map((port, i) => (
            <FieldGroup
              key={i}
              className="flex flex-wrap items-end gap-2 flex-row"
            >
              <Field className="min-w-24 flex-1">
                <FieldLabel>Port of the server</FieldLabel>
                <Input
                  type="number"
                  required
                  min={1}
                  max={65535}
                  value={port.host}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      ports: value.ports.map((p, j) =>
                        i === j ? { ...p, host: Number(e.target.value) } : p,
                      ),
                    })
                  }
                />
              </Field>
              <Field className="min-w-24 flex-1">
                <FieldLabel>Port of the app</FieldLabel>
                <Input
                  type="number"
                  required
                  min={1}
                  max={65535}
                  value={port.container}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      ports: value.ports.map((p, j) =>
                        i === j
                          ? { ...p, container: Number(e.target.value) }
                          : p,
                      ),
                    })
                  }
                />
              </Field>
              <Field>
                <FieldLabel>Protocol</FieldLabel>
                <SearchSelect
                  value={port.protocol}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      ports: value.ports.map((p, j) =>
                        i === j
                          ? { ...p, protocol: e.target.value as 'tcp' | 'udp' }
                          : p,
                      ),
                    })
                  }
                >
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </SearchSelect>
              </Field>
              <Button
                type="button"
                aria-label={'Remove port ' + port.host}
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
          <Button
            type="button"
            className="self-start"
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
            Add port
          </Button>
        </CreationSettings>
      )}
      {shows('volumes') && (
        <CreationSettings
          compact={compact}
          card
          title="Persistent volumes"
          count={value.volumes.length}
        >
          <h2 className="font-semibold">Persistent volumes</h2>
          {value.volumes.map((volume, i) => (
            <FieldGroup
              key={i}
              className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_160px_auto]"
            >
              <Field className="min-w-0">
                <FieldLabel>Volume name</FieldLabel>
                <Input
                  required
                  value={volume.source}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      volumes: value.volumes.map((v, j) =>
                        i === j ? { ...v, source: e.target.value } : v,
                      ),
                    })
                  }
                />
              </Field>
              <Field className="min-w-0">
                <FieldLabel>Mount path</FieldLabel>
                <Input
                  required
                  placeholder="/data"
                  value={volume.target}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      volumes: value.volumes.map((v, j) =>
                        i === j ? { ...v, target: e.target.value } : v,
                      ),
                    })
                  }
                />
              </Field>
              <Field>
                <FieldLabel>Access</FieldLabel>
                <SearchSelect
                  value={String(volume.readOnly)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      volumes: value.volumes.map((v, j) =>
                        i === j
                          ? { ...v, readOnly: e.target.value === 'true' }
                          : v,
                      ),
                    })
                  }
                >
                  <option value="false">Read and write</option>
                  <option value="true">Read only</option>
                </SearchSelect>
              </Field>
              <Button
                type="button"
                aria-label={'Remove volume ' + volume.source}
                onClick={() =>
                  onChange({
                    ...value,
                    volumes: value.volumes.filter((_, j) => j !== i),
                  })
                }
              >
                Remove
              </Button>
            </FieldGroup>
          ))}
          <Button
            type="button"
            className="self-start"
            onClick={() =>
              onChange({
                ...value,
                volumes: [
                  ...value.volumes,
                  { source: 'data', target: '/data', readOnly: false },
                ],
              })
            }
          >
            Add volume
          </Button>
        </CreationSettings>
      )}
      {shows('networks') && (
        <CreationSettings
          compact={compact}
          title="Docker networks"
          count={value.networks.length}
        >
          <Field>
            <FieldLabel>Docker networks</FieldLabel>
            <Input
              placeholder="app-network, shared-network"
              defaultValue={value.networks.join(', ')}
              onChange={(e) =>
                onChange({
                  ...value,
                  networks: e.target.value
                    .split(',')
                    .map((v) => v.trim())
                    .filter(Boolean),
                })
              }
            />
            <FieldDescription>
              Names of existing networks with commas between them. The app can
              then reach the containers in them.
            </FieldDescription>
          </Field>
        </CreationSettings>
      )}
      {shows('health') && (
        <CreationSettings
          compact={compact}
          title="Health check"
          count={value.healthcheck ? 1 : 0}
        >
          <Field>
            <FieldLabel>Health check command</FieldLabel>
            <Textarea
              placeholder={
                '/bin/sh\n-c\ncurl --fail http://localhost:3000/health'
              }
              defaultValue={value.healthcheck?.command.join('\n') ?? ''}
              onChange={(e) =>
                onChange({
                  ...value,
                  healthcheck: e.target.value
                    ? {
                        command: e.target.value.split('\n'),
                        intervalSeconds:
                          value.healthcheck?.intervalSeconds ?? 30,
                      }
                    : undefined,
                })
              }
            />
            <FieldDescription>
              One argument per line. Empty uses the check of the image, if it
              has one.
            </FieldDescription>
          </Field>
          {value.healthcheck && (
            <Field>
              <FieldLabel>Health check interval (seconds)</FieldLabel>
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
        </CreationSettings>
      )}
    </div>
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

function CreationSettings({
  compact,
  title,
  count,
  children,
  card = false,
}: {
  compact?: boolean
  title: string
  count: number
  children: ReactNode
  card?: boolean
}) {
  const parts = Children.toArray(children)
  const heading = parts.find(
    (part) => isValidElement(part) && part.type === 'h2',
  )
  if (compact)
    return (
      <CollapsibleSection title={title} count={count}>
        <div className="flex flex-col gap-4 [&>h2]:hidden [&>p]:hidden">
          {children}
        </div>
      </CollapsibleSection>
    )
  return card ? (
    <Card size="compact" className="flex flex-col gap-3">
      <CardHeader>
        <CardTitle asChild>{heading ?? <h2>{title}</h2>}</CardTitle>
      </CardHeader>
      <CardContent>{parts.filter((part) => part !== heading)}</CardContent>
    </Card>
  ) : (
    <>{children}</>
  )
}
