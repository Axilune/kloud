import { CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { FieldGroup, Field, FieldLabel } from '@/components/ui/field'
import { RegistryConnectionsFields } from './registry-connections-fields'
import type { BuildInputs } from '@kloud/protocol/platform'
import { Button, Input, savedMask } from './components/ui/controls'
import { Card } from './components/ui/card'

/** Fetches the secrets of an app that are saved, for who may see them. */
export type SavedSecrets = () => Promise<{
  content: string | null
  registry: string | null
  registries: { server: string; username: string; password: string }[]
  secrets: Record<string, string>
}>

export function BuildInputsFields({
  value,
  onChange,
  saved,
  project,
  service,
}: {
  value?: BuildInputs
  onChange: (value: BuildInputs) => void
  saved?: SavedSecrets
  project?: string
  service?: string
}) {
  const inputs = value ?? { secrets: {}, registries: [] }
  return (
    <Card
      size="compact"
      className="flex flex-col gap-4 border-0 bg-transparent p-0 shadow-none"
    >
      <CardHeader>
        <CardTitle asChild>
          <h3 className="font-semibold">Private registries</h3>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-xs text-muted-foreground">
          Used for private base images and for starting the app. Build secrets
          are in the Variables tab
          {Object.keys(inputs.secrets).length
            ? ', except for these, because the running app has another value under the same name'
            : ''}
          .
        </p>
        {Object.entries(inputs.secrets).map(([key, secret]) => (
          <FieldGroup
            key={key}
            className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
          >
            <Field className="min-w-0">
              <FieldLabel>Build secret ID</FieldLabel>
              <Input readOnly value={key} />
            </Field>
            <Field className="min-w-0">
              <FieldLabel>Secret value</FieldLabel>
              <Input
                type="password"
                autoComplete="new-password"
                value={secret}
                saved={
                  saved && (async () => (await saved()).secrets[key] ?? '')
                }
                onChange={(e) =>
                  onChange({
                    ...inputs,
                    secrets: { ...inputs.secrets, [key]: e.target.value },
                  })
                }
              />
            </Field>
            <Button
              type="button"
              aria-label={`Remove build secret ${key}`}
              onClick={() => {
                const next = { ...inputs.secrets }
                delete next[key]
                onChange({ ...inputs, secrets: next })
              }}
            >
              Remove
            </Button>
          </FieldGroup>
        ))}
        {inputs.registries.map((registry, index) => (
          <FieldGroup
            key={index}
            className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end"
          >
            <Field>
              <FieldLabel>Registry server</FieldLabel>
              <Input
                value={registry.server}
                required
                placeholder="ghcr.io"
                onChange={(e) =>
                  onChange({
                    ...inputs,
                    registries: inputs.registries.map((v, i) =>
                      i === index ? { ...v, server: e.target.value } : v,
                    ),
                  })
                }
              />
            </Field>
            <Field>
              <FieldLabel>Username</FieldLabel>
              <Input
                value={registry.username}
                required
                onChange={(e) =>
                  onChange({
                    ...inputs,
                    registries: inputs.registries.map((v, i) =>
                      i === index ? { ...v, username: e.target.value } : v,
                    ),
                  })
                }
              />
            </Field>
            <Field>
              <FieldLabel>Password / token</FieldLabel>
              <Input
                type="password"
                autoComplete="new-password"
                value={registry.password}
                saved={
                  saved && registry.password === savedMask
                    ? async () => {
                        const found = (await saved()).registries.find(
                          (item) =>
                            item.server === registry.server &&
                            item.username === registry.username,
                        )
                        if (!found)
                          throw new Error(
                            'No password is saved for this server and username.',
                          )
                        return found.password
                      }
                    : undefined
                }
                required
                onChange={(e) =>
                  onChange({
                    ...inputs,
                    registries: inputs.registries.map((v, i) =>
                      i === index ? { ...v, password: e.target.value } : v,
                    ),
                  })
                }
              />
            </Field>
            <Button
              type="button"
              onClick={() =>
                onChange({
                  ...inputs,
                  registries: inputs.registries.filter((_, i) => i !== index),
                })
              }
            >
              Remove registry
            </Button>
          </FieldGroup>
        ))}
        <Button
          type="button"
          className="self-start"
          onClick={() =>
            onChange({
              ...inputs,
              registries: [
                ...inputs.registries,
                { server: '', username: '', password: '' },
              ],
            })
          }
        >
          Add registry credential
        </Button>
        {project && service && (
          <RegistryConnectionsFields
            project={project}
            service={service}
            value={inputs.registry_connection_ids ?? []}
            onChange={(registry_connection_ids) =>
              onChange({ ...inputs, registry_connection_ids })
            }
          />
        )}
      </CardContent>
    </Card>
  )
}
