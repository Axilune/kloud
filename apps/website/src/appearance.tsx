import { SearchSelect } from './components/ui/search-select'
import { useEffect } from 'react'
import { api, type User } from './api'
import { ErrorMessage, useLive } from './components'
import { Row, RowList, Section } from './page'
import { useAction } from './use-action'

type Width = 'comfortable' | 'wide' | 'full'
const widths: Record<Width, string> = {
  comfortable: 'Comfortable',
  wide: 'Wide',
  full: 'The whole window',
}
interface Appearance {
  default_width: Width
  own_width: Width | null
}
const key = 'kloud-width'
const show = (width: string | null) =>
  document.documentElement.setAttribute('data-width', width ?? 'comfortable')

/** Before the first answer, so that the page does not change size. */
export function restoreAppearance() {
  try {
    show(localStorage.getItem(key))
  } catch {
    show(null)
  }
}
export function useAppearance(active: boolean, turn = 0) {
  const { data } = useLive<Appearance>(active ? '/appearance' : null, turn)
  const width = data && (data.own_width ?? data.default_width)
  useEffect(() => {
    if (!width) return
    show(width)
    try {
      localStorage.setItem(key, width)
    } catch {
      /* It is asked for again at the next visit. */
    }
  }, [width])
  return data
}

export function AppearanceSettings({
  user,
  onSaved,
}: {
  user: User
  onSaved: () => void
}) {
  const action = useAction(onSaved)
  const data = useLive<Appearance>('/appearance', action.busy ? 1 : 0).data
  if (!data) return null
  const options = Object.entries(widths).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ))
  return (
    <Section title="Appearance">
      <ErrorMessage message={action.error} />
      <RowList>
        <Row
          title="Width of pages"
          detail="How much of a large screen Kloud uses. Only for you."
        >
          <SearchSelect
            aria-label="Width of pages"
            className="w-72 max-w-full"
            value={data.own_width ?? ''}
            disabled={!!action.busy}
            onChange={(event) =>
              void action.run('own', () =>
                api('/appearance', 'PUT', {
                  width: event.target.value || null,
                }),
              )
            }
          >
            <option value="">
              Same as everyone ({widths[data.default_width].toLowerCase()})
            </option>
            {options}
          </SearchSelect>
        </Row>
        {user.admin && (
          <Row
            title="Width for everyone"
            detail="Used by people who did not choose their own."
          >
            <SearchSelect
              aria-label="Width for everyone"
              className="w-60"
              value={data.default_width}
              disabled={!!action.busy}
              onChange={(event) =>
                void action.run('default', () =>
                  api('/appearance/default', 'PUT', {
                    width: event.target.value,
                  }),
                )
              }
            >
              {options}
            </SearchSelect>
          </Row>
        )}
      </RowList>
    </Section>
  )
}
