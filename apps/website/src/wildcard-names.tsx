import { Shuffle } from 'lucide-react'
import { useState } from 'react'
import { usePolling } from './components'
import { Button } from './components/ui/controls'
import { Field, FieldLabel } from './components/ui/field'
import { SearchSelect } from './components/ui/search-select'

/** A domain whose names all lead to one server and share a certificate. */
export interface WildcardName {
  id: string
  name: string
  connector_id: string
  server: string
  ready: boolean
  expires: string | null
}
/** `place` is `project=…`, `space=…` or empty for your own new app. */
export const useWildcards = (place: string | null) =>
  usePolling<WildcardName[]>(
    place === null ? null : `/wildcard-names${place && `?${place}`}`,
  ).data ?? []
/** The one that a name is directly below, whose certificate it then shares. */
export const wildcardOf = (list: WildcardName[], hostname: string) =>
  list.find((item) => item.name === hostname.slice(hostname.indexOf('.') + 1))

/** 16 of 32 letters are 80 bits, too many to guess or to come up twice. */
export function randomLabel() {
  const letters = 'abcdefghijkmnpqrstuvwxyz23456789'
  const values = crypto.getRandomValues(new Uint8Array(16))
  return [...values].map((value) => letters[value % 32]).join('')
}

export function GenerateName({
  wildcards,
  disabled,
  label = 'Generate domain',
  onName,
}: {
  wildcards: WildcardName[]
  disabled?: boolean
  label?: string
  onName: (hostname: string) => void
}) {
  const [chosen, setChosen] = useState('')
  const wildcard = wildcards.find((item) => item.id === chosen) ?? wildcards[0]
  if (!wildcard) return null
  return (
    <div className="flex flex-wrap items-end gap-3">
      {wildcards.length > 1 && (
        <Field className="w-full max-w-xs">
          <FieldLabel>Random name below</FieldLabel>
          <SearchSelect
            value={wildcard.id}
            onChange={(event) => setChosen(event.target.value)}
          >
            {wildcards.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </SearchSelect>
        </Field>
      )}
      <Button
        type="button"
        disabled={disabled}
        onClick={() => onName(`${randomLabel()}.${wildcard.name}`)}
      >
        <Shuffle aria-hidden="true" />
        {label}
      </Button>
    </div>
  )
}
