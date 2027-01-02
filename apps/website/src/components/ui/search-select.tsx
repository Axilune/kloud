import {
  useContext,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from './command'
import { DisabledFieldContext, useFieldControl } from './field-control'
import { Popover, PopoverContent, PopoverTrigger } from './popover'

interface Choice {
  index: number
  label: string
  disabled: boolean
  group: string
}
const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean)
export const matches = (_: string, search: string, keywords: string[] = []) => {
  const text = keywords.join(' ').toLowerCase()
  return words(search).every((word) => text.includes(word)) ? 1 : 0
}

/**
 * A list to choose from that can be searched. It takes the same `option`
 * children and props as a native select. That select stays underneath, out of
 * sight, so forms, `required` and change events work as they always do.
 */
export function SearchSelect({
  className,
  ref,
  disabled,
  children,
  'aria-label': label,
  'aria-labelledby': labelledBy,
  ...props
}: ComponentProps<'select'>) {
  const {
    ref: select,
    id,
    'aria-invalid': invalid,
    'aria-describedby': description,
    ...handlers
  } = useFieldControl<HTMLSelectElement>(props)
  const { id: _, ...rest } = props
  const off = useContext(DisabledFieldContext) || disabled
  const list = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const chosen = useRef(false)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [current, setCurrent] = useState({ index: -1, label: '', empty: true })
  const [choices, setChoices] = useState<Choice[]>([])
  useImperativeHandle(ref, () => select.current!)

  function read() {
    const element = select.current
    if (!element) return
    const option = element.selectedOptions[0]
    const next = {
      index: element.selectedIndex,
      label: option?.label ?? '',
      empty: !element.value,
    }
    setCurrent((old) =>
      old.index === next.index &&
      old.label === next.label &&
      old.empty === next.empty
        ? old
        : next,
    )
  }
  // A choice that is saved at once disables the field, which drops the focus.
  useLayoutEffect(() => {
    if (off || !chosen.current) return
    if (document.activeElement === document.body) trigger.current?.focus()
  }, [off])
  // The browser decides what is selected, so ask it after every render.
  useLayoutEffect(read)
  useLayoutEffect(() => {
    const form = select.current?.form
    const reset = () => setTimeout(read)
    form?.addEventListener('reset', reset)
    return () => form?.removeEventListener('reset', reset)
  }, [])

  function change(next: boolean, typed = '') {
    if (next) {
      setSearch(typed)
      setChoices(
        [...select.current!.options]
          .map((option) => ({
            index: option.index,
            label: option.label,
            disabled: option.disabled,
            group:
              option.parentElement instanceof HTMLOptGroupElement
                ? option.parentElement.label
                : '',
          }))
          // An option without a value only says what to choose.
          .filter(
            (choice) =>
              !(
                select.current!.required &&
                !select.current!.options[choice.index]!.value
              ) && choice.label,
          ),
      )
    }
    setOpen(next)
  }
  function choose(index: number) {
    const element = select.current!
    chosen.current = true
    if (element.selectedIndex !== index) {
      element.selectedIndex = index
      element.dispatchEvent(new Event('change', { bubbles: true }))
      read()
    }
    setOpen(false)
  }
  const groups = [...new Set(choices.map((choice) => choice.group))]
  // A few choices are faster to see than to search.
  const searchable = choices.length > 3 || !!search
  return (
    <div className={cn('relative w-full min-w-0', className)}>
      <select
        {...rest}
        {...handlers}
        ref={select}
        disabled={off}
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full opacity-0"
        // The browser moves here when a required choice is missing.
        onFocus={() => trigger.current?.focus()}
      >
        {children}
      </select>
      <Popover modal open={open} onOpenChange={(next) => change(next)}>
        <PopoverTrigger
          ref={trigger}
          id={id}
          type="button"
          role="combobox"
          disabled={off}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? list : undefined}
          aria-label={label}
          aria-labelledby={labelledBy}
          aria-invalid={invalid}
          aria-describedby={description}
          aria-required={props.required}
          data-slot="search-select"
          className="ui-search-select relative flex h-[38px] w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background pr-2.5 pl-3 py-1 text-left text-base text-foreground transition-[color,border-color,box-shadow] not-disabled:hover:border-control-hover outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 md:text-sm pointer-coarse:h-11"
          onBlur={() => {
            if (!open) chosen.current = false
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              change(true)
            } else if (
              event.key.length === 1 &&
              event.key !== ' ' &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey
            ) {
              event.preventDefault()
              change(true, event.key)
            }
          }}
        >
          <span
            className={cn('truncate', current.empty && 'text-muted-foreground')}
          >
            {current.label || 'Choose'}
          </span>
          <ChevronsUpDown
            className="size-[15px] shrink-0 text-dim"
            aria-hidden="true"
          />
        </PopoverTrigger>
        <PopoverContent
          ref={content}
          tabIndex={-1}
          className="min-w-[min(14rem,calc(100vw-2rem))]"
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            // On a phone the keyboard would cover the list, so it waits.
            if (matchMedia('(pointer: coarse)').matches) {
              content.current?.focus()
              return
            }
            // Selected text would be replaced by the next letter typed.
            const input = content.current?.querySelector('input')
            if (!input)
              content.current
                ?.querySelector<HTMLElement>('[cmdk-root]')
                ?.focus()
            input?.focus()
            input?.setSelectionRange(input.value.length, input.value.length)
          }}
        >
          <Command
            filter={matches}
            defaultValue={current.index < 0 ? undefined : String(current.index)}
          >
            {searchable && (
              <CommandInput
                value={search}
                onValueChange={setSearch}
                placeholder="Search"
                aria-label="Search"
              />
            )}
            <CommandList id={list}>
              <CommandEmpty>
                {choices.length
                  ? 'Nothing matches your search.'
                  : 'There is nothing to choose yet.'}
              </CommandEmpty>
              {groups.map((group) => (
                <CommandGroup key={group} heading={group || undefined}>
                  {choices
                    .filter((choice) => choice.group === group)
                    .map((choice) => (
                      <CommandItem
                        key={choice.index}
                        value={String(choice.index)}
                        keywords={[choice.label, group]}
                        disabled={choice.disabled}
                        onSelect={() => choose(choice.index)}
                        className="pointer-coarse:min-h-11"
                      >
                        <span className="min-w-0 flex-1 break-words">
                          {choice.label}
                        </span>
                        {choice.index === current.index && (
                          <Check
                            className="size-4 shrink-0"
                            aria-label="Selected"
                          />
                        )}
                      </CommandItem>
                    ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
