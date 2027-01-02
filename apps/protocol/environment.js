// Deliberately does not invoke a shell or expand dollar signs/interpolation.
export class EnvironmentSyntaxError extends Error {
  constructor(line, message) {
    super(`Line ${line}: ${message}`)
    this.line = line
  }
}
/** What the comment above a variable says for each type. */
export const typeComments = {
  auto: 'automatic',
  runtime: 'runtime',
  build: 'build',
  both: 'build, runtime',
  secret: 'build secret',
  'secret-both': 'build secret, runtime',
}
function typeOf(comment, line) {
  const found = /^#\s*kloud:(.*)$/i.exec(comment)
  if (!found) return undefined
  const parts = found[1]
    .toLowerCase()
    .split(',')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .sort()
    .join(', ')
  const type = Object.keys(typeComments).find(
    (key) => typeComments[key] === parts,
  )
  if (!type)
    throw new EnvironmentSyntaxError(
      line,
      `Use ${Object.values(typeComments)
        .map((value) => `"${value}"`)
        .join(', ')} after "# kloud:"`,
    )
  return type
}
export function parseEnvironment(text) {
  return read(text, false).values
}
/** Also reads comments such as "# kloud: build, runtime" above a variable. */
export function parseTypedEnvironment(text) {
  return read(text, true)
}
function read(text, typed) {
  if (text.length > 512000)
    throw new EnvironmentSyntaxError(1, 'Document is too large')
  const values = Object.create(null)
  const types = Object.create(null)
  let type
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimStart()
    if (!line) continue
    if (line.startsWith('#')) {
      if (typed) type = typeOf(line.trimEnd(), i + 1) ?? type
      continue
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) throw new EnvironmentSyntaxError(i + 1, 'Expected KEY=value')
    const [, key, raw] = match
    const start = i + 1
    if (Object.hasOwn(values, key))
      throw new EnvironmentSyntaxError(start, `Duplicate key ${key}`)
    let value = ''
    if (raw.startsWith('"') || raw.startsWith("'")) {
      const quote = raw[0]
      let remaining = raw.slice(1),
        closed = false
      while (!closed) {
        let index = 0
        for (; index < remaining.length; index++) {
          const char = remaining[index]
          if (char === quote) {
            if (!/^\s*(?:#.*)?$/.test(remaining.slice(index + 1)))
              throw new EnvironmentSyntaxError(
                i + 1,
                'Unexpected text after quoted value',
              )
            closed = true
            break
          }
          if (quote === '"' && char === '\\') {
            const next = remaining[++index]
            const escapes = {
              b: '\b',
              f: '\f',
              n: '\n',
              r: '\r',
              t: '\t',
              '"': '"',
              '\\': '\\',
            }
            if (next === 'u') {
              const hex = remaining.slice(index + 1, index + 5)
              if (!/^[a-fA-F0-9]{4}$/.test(hex))
                throw new EnvironmentSyntaxError(
                  i + 1,
                  'Expected four hexadecimal digits after a Unicode escape',
                )
              value += String.fromCharCode(parseInt(hex, 16))
              index += 4
              continue
            }
            if (!Object.hasOwn(escapes, next))
              throw new EnvironmentSyntaxError(
                i + 1,
                'Unsupported escape; use \\" or \\\\',
              )
            value += escapes[next]
          } else value += char
        }
        if (!closed) {
          if (++i >= lines.length)
            throw new EnvironmentSyntaxError(start, 'Unterminated quoted value')
          value += '\n'
          remaining = lines[i]
        }
      }
    } else
      value = raw.startsWith('#') ? '' : raw.replace(/\s+#.*$/, '').trimEnd()
    if (value.length > 16384)
      throw new EnvironmentSyntaxError(
        start,
        `Value for ${key} exceeds 16384 characters`,
      )
    values[key] = value
    if (type) types[key] = type
    type = undefined
  }
  return { values, types }
}
/** With `types`, a comment above each variable says when it is used. */
export function formatEnvironment(values, types) {
  return (
    Object.entries(values)
      .map(
        ([key, value]) =>
          (types
            ? `# kloud: ${typeComments[Object.hasOwn(types, key) ? types[key] : 'auto']}\n`
            : '') + `${key}=${JSON.stringify(value)}`,
      )
      .join('\n') + '\n'
  )
}
export function environmentChanges(previous, next) {
  return {
    added: Object.keys(next)
      .filter((key) => !Object.hasOwn(previous, key))
      .sort(),
    changed: Object.keys(next)
      .filter(
        (key) => Object.hasOwn(previous, key) && previous[key] !== next[key],
      )
      .sort(),
    removed: Object.keys(previous)
      .filter((key) => !Object.hasOwn(next, key))
      .sort(),
  }
}
