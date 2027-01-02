import { useEffect } from 'react'
import { api, type User } from './api'
import { ErrorMessage, useLive } from './components'
import { Card } from './components/ui/card'
import { Button } from './components/ui/controls'
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group'
import { Section } from './page'
import { useAction } from './use-action'

type Width = 'comfortable' | 'wide' | 'full'
const widths: Record<Width, string> = {
  comfortable: 'Normal',
  wide: 'Wide',
  full: 'Full',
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

function WidthChoice({
  title,
  detail,
  value,
  disabled,
  onChange,
}: {
  title: string
  detail: string
  value: Width
  disabled: boolean
  onChange: (width: Width) => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
      <div className="min-w-0 flex-[1_1_220px]">
        <div className="font-medium">{title}</div>
        <div className="text-[13px] leading-normal text-muted-foreground">
          {detail}
        </div>
      </div>
      <ToggleGroup
        type="single"
        aria-label={title}
        value={value}
        disabled={disabled}
        onValueChange={(next) => next && onChange(next as Width)}
      >
        {Object.entries(widths).map(([id, label]) => (
          <ToggleGroupItem key={id} value={id}>
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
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
  const own = (width: Width | null) =>
    void action.run('own', () => api('/appearance', 'PUT', { width }))
  return (
    <Section title="How Kloud looks" description="Only for you.">
      <ErrorMessage message={action.error} />
      <Card>
        <WidthChoice
          title="Width of pages"
          detail="How much of a large screen Kloud uses."
          value={data.own_width ?? data.default_width}
          disabled={!!action.busy}
          onChange={own}
        />
        {data.own_width && (
          <Button
            variant="link"
            className="self-start text-[13px] font-normal"
            disabled={!!action.busy}
            onClick={() => own(null)}
          >
            Use the same as everyone ({widths[data.default_width].toLowerCase()}
            )
          </Button>
        )}
        {user.admin && (
          <div className="border-t border-border pt-4">
            <WidthChoice
              title="Width for everyone"
              detail="For people who did not choose their own."
              value={data.default_width}
              disabled={!!action.busy}
              onChange={(width) =>
                void action.run('default', () =>
                  api('/appearance/default', 'PUT', { width }),
                )
              }
            />
          </div>
        )}
      </Card>
    </Section>
  )
}
