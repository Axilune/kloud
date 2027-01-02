import { test } from 'node:test'
import assert from 'node:assert/strict'
import { platformConfigSchema } from '@kloud/protocol/platform'
import {
  formatEnvironment,
  parseEnvironment,
  parseTypedEnvironment,
} from '@kloud/protocol/environment'
import {
  applyVariableTypes,
  automaticArguments,
  demandVariableTypes,
  liftBuildValues,
  variableRestart,
} from './variable-types.js'

const host = '11111111-1111-4111-8111-111111111111'
const config = (extra: object = {}, git: object = {}) =>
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
        ...git,
      },
    },
    runtime: { environment: {} },
    ...extra,
  })

test('a server gets every variable where its type belongs, and no types', () => {
  const sent = applyVariableTypes(
    config({
      runtime: {
        environment: { PLAIN: '1', B: '2', BOTH: '3', S: '4', SB: '5' },
      },
      variable_types: {
        B: 'build',
        BOTH: 'both',
        S: 'secret',
        SB: 'secret-both',
        GONE: 'build',
      },
    }),
  )
  assert.deepEqual(sent.runtime.environment, { PLAIN: '1', BOTH: '3', SB: '5' })
  assert.deepEqual((sent.source as any).config.build_arguments, {
    B: '2',
    BOTH: '3',
  })
  assert.deepEqual(sent.build_inputs?.secrets, { S: '4', SB: '5' })
  assert.equal('variable_types' in sent, false)
})
test('older build values become variables, except where the running app has another value', () => {
  const old = () =>
    config(
      {
        runtime: { environment: { SAME: 'x', OTHER: 'running' } },
        build_inputs: { secrets: { npmrc: 'token' }, registries: [] },
      },
      { build_arguments: { NEW: 'n', SAME: 'x', OTHER: 'building' } },
    )
  const lifted = liftBuildValues(old())
  assert.deepEqual(lifted.runtime.environment, {
    SAME: 'x',
    OTHER: 'running',
    NEW: 'n',
    npmrc: 'token',
  })
  assert.deepEqual(lifted.variable_types, {
    SAME: 'both',
    NEW: 'build',
    npmrc: 'secret',
  })
  assert.deepEqual((lifted.source as any).config.build_arguments, {
    OTHER: 'building',
  })
  // A server gets exactly what it got before.
  const after = applyVariableTypes(lifted),
    before = applyVariableTypes(old())
  assert.deepEqual(after.runtime.environment, before.runtime.environment)
  assert.deepEqual(after.build_inputs, before.build_inputs)
  assert.deepEqual(
    (after.source as any).config.build_arguments,
    (before.source as any).config.build_arguments,
  )
})
test('only Compose builds need a newer connector', () => {
  const extra = {
    runtime: { environment: { A: '1' } },
    variable_types: { A: 'build' },
  }
  demandVariableTypes(config(extra), [])
  const compose = config(extra, { kind: 'compose' })
  assert.throws(() => demandVariableTypes(compose, []), /Update the connector/)
  demandVariableTypes(compose, ['build-variables-v1'])
})
test('type comments round-trip, and other comments mean nothing', () => {
  const values = { A: '1', B: 'x\n# kloud: build\ny', C: '3', D: '4', E: '5' }
  const types = {
    A: 'build',
    B: 'both',
    C: 'secret',
    D: 'secret-both',
  } as const
  const text = formatEnvironment(values, types)
  assert.match(text, /^# kloud: build, runtime\nB=/m)
  const read = parseTypedEnvironment(text)
  assert.deepEqual({ ...read.values }, values)
  assert.deepEqual({ ...read.types }, { ...types, E: 'auto' })
  assert.deepEqual({ ...parseEnvironment(text) }, values)
  assert.deepEqual(
    {
      ...parseTypedEnvironment(
        '# build\nA=1\n#kloud:Runtime , BUILD\n# a note\n\nB=2\nC=3',
      ).types,
    },
    { B: 'both' },
  )
  assert.throws(
    () => parseTypedEnvironment('A=1\n# kloud: biuld\nB=2'),
    /Line 2/,
  )
  parseEnvironment('# kloud: biuld\nB=2')
})
test('only variables without a chosen type wait for the Dockerfile', () => {
  const all = config({
    runtime: { environment: { A: '1', B: '2', C: '3' } },
    variable_types: { B: 'runtime', C: 'build' },
  })
  assert.deepEqual(automaticArguments(all), ['A'])
  const sent = applyVariableTypes(all)
  assert.deepEqual(sent.runtime.environment, { A: '1', B: '2' })
  assert.equal('B' in (sent.build_inputs?.secrets ?? {}), false)
})

test('new variables need no build only if the build uses none and nothing else changed', () => {
  const app = (
    environment: Record<string, string>,
    types: object = {},
    git: object = {},
  ) => config({ runtime: { environment }, variable_types: types }, git)
  const possible = (...args: Parameters<typeof variableRestart>) =>
    variableRestart(...args)?.possible
  assert.equal(possible(app({ A: '1' }), app({ A: '2', B: '1' }), []), true)
  assert.equal(possible(app({ A: '1' }), app({}), ['OTHER']), true)
  // The Dockerfile asks for it, also when it is new.
  assert.equal(possible(app({ A: '1' }), app({ A: '2' }), ['A']), false)
  assert.equal(possible(app({}), app({ A: '2' }), ['A']), false)
  assert.deepEqual(variableRestart(app({ A: '1' }), app({}), ['A'])?.used, [
    'A',
  ])
  // Nobody knows what the build asked for, unless a person chose Runtime.
  assert.equal(possible(app({ A: '1' }), app({ A: '2' }), null), false)
  const runtime = { A: 'runtime' }
  assert.equal(
    possible(app({ A: '1' }, runtime), app({ A: '2' }, runtime), null),
    true,
  )
  for (const type of ['build', 'both', 'secret', 'secret-both'])
    assert.equal(
      possible(app({ A: '1', B: '1' }, { B: type }), app({ A: '2' }), []),
      false,
    )
  // Settings from before variables had types.
  assert.equal(
    possible(app({}, {}, { build_arguments: { OLD: '1' } }), app({}), []),
    false,
  )
  // Another branch is not only a restart.
  assert.equal(
    variableRestart(app({ A: '1' }), app({ A: '2' }, {}, { branch: 'b' }), []),
    undefined,
  )
})
test('a variable that chooses the image of a Compose service needs a deployment', () => {
  const compose = (environment: Record<string, string>) =>
    config({
      source: {
        type: 'compose',
        content:
          'services:\n  web:\n    image: nginx:${TAG:-1}\n    environment:\n      KEY: ${KEY}\n',
      },
      runtime: { environment },
    })
  const check = (
    before: Record<string, string>,
    after: Record<string, string>,
  ) => variableRestart(compose(before), compose(after), null)?.possible
  assert.equal(check({ KEY: '1' }, { KEY: '2' }), true)
  assert.equal(check({ KEY: '1' }, { KEY: '1', TAG: '2' }), false)
})
