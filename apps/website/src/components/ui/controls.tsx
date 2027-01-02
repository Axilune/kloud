import {
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
} from 'react'
import {
  useFieldControl,
  FieldContext,
  DisabledFieldContext,
} from './field-control'
import { Slot } from '@radix-ui/react-slot'
import * as CheckboxPrimitive from '@radix-ui/react-checkbox'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { Check, Eye, EyeOff, Minus } from 'lucide-react'

// shadcn/ui's Radix composition, adapted to the dashboard's CSS theme.
// https://ui.shadcn.com/docs/components/radix/button
export const buttonVariants = cva(
  "ui-button inline-flex min-h-9 min-w-0 max-w-full shrink-0 items-center justify-center gap-2 rounded-md border border-transparent px-3 py-1.5 text-[13px] font-medium whitespace-nowrap pointer-coarse:min-h-11 transition-[color,background-color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          'bg-primary font-semibold text-primary-foreground hover:bg-primary/90',
        primary:
          'primary bg-primary font-semibold text-primary-foreground hover:bg-primary/90',
        secondary:
          'border-control bg-secondary text-secondary-foreground hover:bg-control',
        destructive:
          'border-status-danger/40 bg-transparent text-status-danger hover:bg-attention focus-visible:ring-destructive/30',
        outline:
          'border-control bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground',
        ghost:
          'bg-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground',
        choice:
          'h-auto justify-start whitespace-normal break-words rounded-xl border-border bg-card p-6 text-card-foreground hover:bg-accent aria-pressed:border-primary',
        link: 'min-h-0 pointer-coarse:min-h-6 rounded-none bg-transparent p-0 text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: '',
        xs: 'min-h-7 px-2 py-1 text-xs',
        sm: 'min-h-8 px-3 py-1.5 text-xs',
        lg: 'min-h-10 px-6',
        icon: 'size-9 min-h-9 p-0 pointer-coarse:size-11',
        'icon-sm': 'size-8 min-h-8 p-0',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'default' },
  },
)
export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Component = asChild ? Slot : 'button'
  return (
    <Component
      data-slot="button"
      data-variant={variant ?? 'secondary'}
      data-size={size ?? 'default'}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}
/** What the server sends in place of a secret that is saved. */
export const savedMask = '********'

type InputProps = ComponentProps<'input'> & {
  validationMessage?: string
  /** Fetches the saved secret, for someone who may see it. */
  saved?: () => Promise<string>
}
/** A field of the type password can always be shown while typing. */
export function Input({ saved, ...props }: InputProps) {
  return props.type === 'password' ? (
    <SecretInput saved={saved} {...props} />
  ) : (
    <TextInput {...props} />
  )
}
function SecretInput({
  className,
  saved,
  value,
  onChange,
  ...props
}: InputProps) {
  const [shown, setShown] = useState(false),
    [loaded, setLoaded] = useState<string>(),
    [busy, setBusy] = useState(false),
    [problem, setProblem] = useState('')
  const masked = value === savedMask
  // Whatever was typed meanwhile wins from a saved value that comes in late.
  const current = useRef(value)
  current.current = value
  useEffect(() => setLoaded(undefined), [value])
  async function toggle() {
    setProblem('')
    if (shown || !saved || !(masked || value === '')) {
      setLoaded(undefined)
      setShown(!shown)
      return
    }
    setBusy(true)
    try {
      const result = await saved()
      if (current.current === value) setLoaded(result)
      setShown(true)
    } catch (error) {
      setProblem(
        error instanceof Error ? error.message : 'It could not be shown',
      )
    } finally {
      setBusy(false)
    }
  }
  const text = shown ? 'Hide' : 'Show'
  return (
    <div className={cn('w-full min-w-0', className)}>
      <div className="relative">
        <TextInput
          {...props}
          {...(value === undefined ? {} : { value: loaded ?? value })}
          type={shown ? 'text' : 'password'}
          spellCheck={false}
          autoCapitalize="none"
          className="pr-10 pointer-coarse:pr-12"
          onChange={(event) => {
            setLoaded(undefined)
            onChange?.(event)
          }}
        />
        {(!masked || saved) && (
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-0 right-0"
            type="button"
            disabled={busy}
            aria-label={text}
            title={text}
            onClick={() => void toggle()}
          >
            {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </Button>
        )}
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-[13px] text-status-danger">
          {problem}
        </p>
      )}
    </div>
  )
}
function TextInput({
  className,
  type,
  ref,
  validationMessage,
  ...props
}: Omit<InputProps, 'saved'>) {
  const field = useFieldControl<HTMLInputElement>({
    ...props,
    validationMessage,
  })
  useImperativeHandle(ref, () => field.ref.current!)
  return (
    <input
      data-slot="input"
      type={type}
      className={cn(
        'ui-input flex h-9 pointer-coarse:h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-base text-foreground md:text-sm outline-none transition-[color,box-shadow] placeholder:text-muted-foreground file:mr-3 file:rounded-sm file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className,
      )}
      {...props}
      {...field}
    />
  )
}
export { Label } from './label'
export function Textarea({
  className,
  ref,
  validationMessage,
  ...props
}: ComponentProps<'textarea'> & { validationMessage?: string }) {
  const field = useFieldControl<HTMLTextAreaElement>({
    ...props,
    validationMessage,
  })
  useImperativeHandle(ref, () => field.ref.current!)
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'ui-input flex min-h-28 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base text-foreground md:text-sm outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className,
      )}
      {...props}
      {...field}
    />
  )
}
export function Checkbox({
  className,
  checked,
  ...props
}: ComponentProps<typeof CheckboxPrimitive.Root>) {
  const field = useContext(FieldContext)
  const disabled = useContext(DisabledFieldContext) || props.disabled
  return (
    <CheckboxPrimitive.Root
      id={props.id ?? field?.id}
      data-slot="checkbox"
      className={cn(
        'ui-checkbox peer inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input bg-background text-primary-foreground outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        className,
      )}
      checked={checked}
      {...props}
      disabled={disabled}
      aria-invalid={props['aria-invalid'] ?? (field?.error ? true : undefined)}
      aria-describedby={
        [
          props['aria-describedby'],
          ...(field?.descriptions ?? []),
          field?.error ? `${field.id}-error` : undefined,
        ]
          .filter(Boolean)
          .join(' ') || undefined
      }
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center">
        {checked === 'indeterminate' ? (
          <Minus size={11} strokeWidth={2} aria-hidden="true" />
        ) : (
          <Check size={11} strokeWidth={2} aria-hidden="true" />
        )}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}
