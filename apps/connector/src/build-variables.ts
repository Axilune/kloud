import { dockerfileArguments } from '@kloud/protocol/dockerfiles'

/** Names the tools of the builder read themselves. */
const reserved =
  /^(PATH|HOME|TMPDIR|LD_.*|NODE_.*|GIT_.*|SSL_.*|DOCKER_.*|BUILDX_.*|BUILDKIT_.*|BAKE_.*|COMPOSE_.*)$/i

/** Lets a Compose file use them as ${NAME} while its services are built. */
export const composeVariables = (values: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(values).filter(([name]) => !reserved.test(name)),
  )

/** Gives a service every build variable, unless its file sets a value itself. */
export function composeArguments(
  declared: Record<string, unknown> | string[] | undefined,
  values: Record<string, string>,
) {
  const result: Record<string, unknown> = Array.isArray(declared)
    ? Object.fromEntries(
        declared.map((entry) => {
          const at = entry.indexOf('=')
          return at < 0
            ? [entry, null]
            : [entry.slice(0, at), entry.slice(at + 1)]
        }),
      )
    : { ...declared }
  for (const [name, value] of Object.entries(values))
    // A single dollar sign would be read as the start of another variable.
    if (!Object.hasOwn(result, name) || result[name] === null)
      result[name] = value.replaceAll('$', '$$$$')
  return result
}

/**
 * The names that a service of a Compose file wants while it is built: those its
 * Dockerfile asks for, unless the file sets a value, and ${NAME} in a value.
 */
export function composeAsks(
  declared: Record<string, unknown> | string[] | undefined,
  dockerfile: string,
) {
  const args = composeArguments(declared, {})
  const used = Object.values(args).flatMap((value) =>
    [
      ...String(value ?? '')
        .replaceAll('$$', '')
        .matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g),
    ].map((match) => match[1]!),
  )
  return [
    ...dockerfileArguments(dockerfile).filter((name) => args[name] == null),
    ...used,
  ]
}

/** Build variables that no Dockerfile asks for, so they do nothing. */
export function ignoredVariables(
  dockerfiles: string[],
  args: string[],
  secrets: string[],
) {
  const text = dockerfiles.join('\n')
  const declared = new Set(dockerfiles.flatMap(dockerfileArguments))
  return {
    args: args.filter((name) => !declared.has(name)),
    secrets: secrets.filter(
      (name) => !new RegExp(`\\bid=["']?${name}(?![\\w-])`).test(text),
    ),
  }
}

export function ignoredMessage(
  ignored: ReturnType<typeof ignoredVariables>,
  site: boolean,
) {
  const lines: string[] = []
  const list = (names: string[]) => names.join(', ')
  if (ignored.args.length)
    lines.push(
      `Kloud: the Dockerfile does not use these build variables: ${list(ignored.args)}. Add a line such as "ARG ${ignored.args[0]}" after FROM, above the step that needs it.`,
    )
  if (ignored.secrets.length)
    lines.push(
      site
        ? `Kloud: the build command of a static site cannot read these build secrets: ${list(ignored.secrets)}. Choose Build instead of Build secret for them.`
        : `Kloud: the Dockerfile does not use these build secrets: ${list(ignored.secrets)}. Add "--mount=type=secret,id=${ignored.secrets[0]}" to the RUN step that needs it, which then finds it in /run/secrets/${ignored.secrets[0]}.`,
    )
  return lines
}
