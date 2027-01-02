import { test } from 'node:test'
import assert from 'node:assert/strict'
import { platformConfigSchema } from '@kloud/protocol/platform'
import { addVariablesBody } from './project-variables.js'
import {
  nothingShared,
  sharedChanged,
  withShared,
  type SharedVariables,
} from './shared-variables.js'
import { applyVariableTypes, variableRestart } from './variable-types.js'

const host = '11111111-1111-4111-8111-111111111111'
const config = (environment: Record<string, string> = {}, extra: object = {}) =>
  platformConfigSchema.parse({
    connector_id: host,
    source: {
      type: 'github',
      config: {
        connector_id: host,
        container_name: 'kloud-a-b',
        repository: 'a/b',
        branch: 'main',
        kind: 'dockerfile',
        build_file: 'Dockerfile',
      },
    },
    runtime: { environment },
    ...extra,
  })
const shared = (
  environment: Record<string, string>,
  types: SharedVariables['types'] = {},
): SharedVariables => ({ environment, types })

test('an app gets what its project shares, and its own value wins', () => {
  const own = config({ LEVEL: 'debug' }, { variable_types: {} })
  const merged = withShared(
    own,
    shared({ LEVEL: 'info', URL: 'https://a' }, { LEVEL: 'both' }),
  )
  assert.deepEqual(merged.runtime.environment, {
    LEVEL: 'debug',
    URL: 'https://a',
  })
  // The type belongs to the value that lost.
  assert.deepEqual(merged.variable_types, {})
  assert.deepEqual(own.runtime.environment, { LEVEL: 'debug' })
  // So does a build value from before variables had types.
  const old = config({})
  if (old.source.type === 'github')
    old.source.config.build_arguments = { URL: 'old' }
  assert.deepEqual(
    withShared(old, shared({ URL: 'new' })).runtime.environment,
    {},
  )
})

test('a shared variable goes where its type belongs', () => {
  const sent = applyVariableTypes(
    withShared(
      config({ OWN: '1' }),
      shared(
        { PUBLIC: 'a', TOKEN: 'b', URL: 'c' },
        { PUBLIC: 'build', TOKEN: 'secret-both' },
      ),
    ),
  )
  assert.deepEqual(sent.runtime.environment, { OWN: '1', TOKEN: 'b', URL: 'c' })
  assert.deepEqual(sent.build_inputs?.secrets, { TOKEN: 'b' })
  assert.deepEqual(
    sent.source.type === 'github' && sent.source.config.build_arguments,
    { PUBLIC: 'a' },
  )
})

test('uploaded files get no variables', () => {
  const files = platformConfigSchema.parse({
    connector_id: host,
    source: { type: 'static', release: host },
    runtime: {},
  })
  assert.equal(withShared(files, shared({ A: '1' })), files)
  assert.equal(sharedChanged(files, nothingShared, shared({ A: '1' })), false)
})

test('only a change that reaches the app waits for a deployment', () => {
  const app = config({ LEVEL: 'debug' })
  const changed = (before: SharedVariables, after: SharedVariables) =>
    sharedChanged(app, before, after)
  assert.equal(changed(nothingShared, nothingShared), false)
  assert.equal(changed(nothingShared, shared({ URL: 'a' })), true)
  assert.equal(changed(shared({ URL: 'a' }), shared({ URL: 'b' })), true)
  assert.equal(changed(shared({ URL: 'a' }), nothingShared), true)
  assert.equal(
    changed(shared({ A: '1', B: '2' }), shared({ B: '2', A: '1' })),
    false,
  )
  assert.equal(
    changed(shared({ LEVEL: 'info' }), shared({ LEVEL: 'warn' })),
    false,
  )
})

test('a shared variable that the build uses needs a deployment', () => {
  const app = config({ OWN: '1' }, { variable_types: { OWN: 'runtime' } })
  const possible = (
    before: SharedVariables,
    after: SharedVariables,
    asked: string[] | null = [],
  ) =>
    variableRestart(withShared(app, before), withShared(app, after), asked)
      ?.possible
  assert.equal(possible(nothingShared, shared({ URL: 'a' })), true)
  assert.equal(possible(nothingShared, shared({ URL: 'a' }), ['URL']), false)
  assert.equal(possible(nothingShared, shared({ URL: 'a' }), null), false)
  const running = { URL: 'runtime' } as const
  assert.equal(
    possible(
      shared({ URL: 'a' }, running),
      shared({ URL: 'b' }, running),
      null,
    ),
    true,
  )
  for (const type of ['build', 'both', 'secret', 'secret-both'] as const) {
    const built = shared({ URL: 'a' }, { URL: type })
    assert.equal(possible(nothingShared, built), false)
    assert.equal(possible(built, nothingShared), false)
  }
})

test('names must be valid, and each can be there once', () => {
  const ok = (...names: string[]) =>
    addVariablesBody.safeParse({
      variables: names.map((name) => ({ name, value: '' })),
      secret: true,
      type: null,
      apps: [],
    }).success
  assert.equal(ok('A', 'B_2'), true)
  assert.equal(ok('A', 'A'), false)
  assert.equal(ok('2A'), false)
  assert.equal(ok(), false)
})
