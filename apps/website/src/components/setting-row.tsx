import { useId, type ReactNode } from 'react'
import { Switch } from './ui/switch'

/** A switch with what it does next to it, and sometimes a button. */
export function SettingRow({
  title,
  detail,
  checked,
  disabled,
  onChange,
  children,
}: {
  title: string
  detail?: ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  children?: ReactNode
}) {
  const id = useId()
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5">
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-labelledby={`${id}-title`}
        aria-describedby={detail ? `${id}-detail` : undefined}
      />
      <div className="min-w-0 flex-[1_1_240px]">
        <div id={`${id}-title`} className="font-medium">
          {title}
        </div>
        {detail && (
          <div
            id={`${id}-detail`}
            className="text-[13px] leading-normal text-muted-foreground"
          >
            {detail}
          </div>
        )}
      </div>
      {children}
    </div>
  )
}
