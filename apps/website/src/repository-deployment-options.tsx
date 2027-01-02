import type { DeploymentConfig } from '@kloud/protocol'
import { FileCode2, Globe, Layers } from 'lucide-react'
import { Field, FieldLabel } from './components/ui/field'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'

export interface DeploymentOption {
  kind: DeploymentConfig['kind']
  build_file: string
  context: string
  app_root: string
  static?: DeploymentConfig['static']
  reason: string
  port?: number
  /** What its Dockerfile asks for with ARG, if that was read. */
  arguments?: string[]
}
const kinds = {
  compose: { title: 'Docker Compose', icon: Layers },
  dockerfile: { title: 'Dockerfile', icon: FileCode2 },
  static: { title: 'Static site', icon: Globe },
}
export function applyOption(
  value: DeploymentConfig,
  {
    reason: _reason,
    port: _port,
    arguments: _arguments,
    ...option
  }: DeploymentOption,
): DeploymentConfig {
  return {
    ...value,
    ...option,
    static: option.static,
    dockerfile: undefined,
    build_arguments:
      option.kind === 'compose' ? undefined : value.build_arguments,
  }
}
export const matches = (value: DeploymentConfig, option: DeploymentOption) =>
  value.kind === option.kind &&
  !value.dockerfile &&
  value.context === option.context &&
  (option.kind === 'static' || value.build_file === option.build_file) &&
  value.static?.build_command === option.static?.build_command

export function RepositoryDeploymentOptions({
  value,
  options,
  onChange,
}: {
  value: DeploymentConfig
  options: DeploymentOption[]
  onChange: (value: DeploymentConfig) => void
}) {
  if (!options.length)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        No Compose file, Dockerfile or index.html was found on this branch. Add
        a Dockerfile below, or set the paths under Build settings.
      </p>
    )
  const active = options.findIndex((option) => matches(value, option))
  return (
    <Field>
      <FieldLabel>Found in this repository</FieldLabel>
      <ToggleGroup
        type="single"
        spacing={3}
        value={String(active)}
        aria-label="Found in this repository"
        className="grid w-full gap-3 sm:grid-cols-2"
        onValueChange={(index) => {
          const option = options[Number(index)]
          if (index && option) onChange(applyOption(value, option))
        }}
      >
        {options.map((option, index) => {
          const { title, icon: Icon } = kinds[option.kind]
          return (
            <ToggleGroupItem
              key={index}
              value={String(index)}
              variant="choice"
              className="h-auto w-full justify-start p-4 text-left"
            >
              <Icon
                data-icon="inline-start"
                className="shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{title}</span>
                <span className="mt-1 block break-words text-xs whitespace-normal text-muted-foreground">
                  {option.reason}
                </span>
              </span>
            </ToggleGroupItem>
          )
        })}
      </ToggleGroup>
    </Field>
  )
}
