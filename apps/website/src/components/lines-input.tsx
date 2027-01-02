import { useState, type ComponentProps } from 'react'
import { Textarea } from './ui/controls'

const read = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

/** A list with one entry per line. Keeps what is typed, also an empty line. */
export function LinesInput({
  value,
  onChange,
  ...props
}: Omit<ComponentProps<typeof Textarea>, 'value' | 'onChange'> & {
  value: string[]
  onChange: (value: string[]) => void
}) {
  const [text, setText] = useState(value.join('\n'))
  const shown = read(text).join('\n') === value.join('\n')
  return (
    <Textarea
      autoCapitalize="none"
      autoComplete="off"
      spellCheck={false}
      {...props}
      // Something else changed the list, such as discarding the draft.
      value={shown ? text : value.join('\n')}
      onChange={(event) => {
        setText(event.target.value)
        onChange(read(event.target.value))
      }}
    />
  )
}
