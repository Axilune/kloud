import { dockerfileArguments } from '@kloud/protocol/dockerfiles'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  composeArguments,
  composeAsks,
  composeVariables,
  ignoredMessage,
  ignoredVariables,
} from './build-variables.js'

test('a Compose service gets build variables, but keeps what its file sets', () => {
  assert.deepEqual(
    composeArguments(
      { OWN: 'file', BARE: null },
      { OWN: 'x', BARE: '$1', N: '2' },
    ),
    { OWN: 'file', BARE: '$$1', N: '2' },
  )
  assert.deepEqual(composeArguments(['A=b=c', 'B'], { B: '1' }), {
    A: 'b=c',
    B: '1',
  })
  assert.deepEqual(composeArguments(undefined, { A: '1' }), { A: '1' })
  assert.deepEqual(
    composeVariables({ PATH: 'x', DOCKER_HOST: 'x', NODE_ENV: 'x', API: 'x' }),
    { API: 'x' },
  )
})
test('names the build variables that a Dockerfile does not ask for', () => {
  const file =
    'FROM node\n  arg A B=1\nARG API_URL=x\nRUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci'
  const ignored = ignoredVariables(
    [file],
    ['A', 'B', 'API_URL', 'API'],
    ['npmrc', 'npm'],
  )
  assert.deepEqual(ignored, { args: ['API'], secrets: ['npm'] })
  assert.match(ignoredMessage(ignored, false).join(), /ARG API"/)
  assert.deepEqual(ignoredMessage({ args: [], secrets: [] }, false), [])
})
test('finds what a Dockerfile asks for', () => {
  const file = [
    'ARG NODE=24',
    'FROM node:$NODE',
    '# ARG COMMENTED',
    'ARG A="x y" B=\'1 2\' \\',
    '  # a comment in between',
    '',
    '  C',
    'arg D',
    'RUN echo \\',
    '  ARG NOT_THIS',
    'RUN echo ARG NEITHER',
    'ARG A',
  ]
  const names = ['NODE', 'A', 'B', 'C', 'D']
  assert.deepEqual(dockerfileArguments(file.join('\n')), names)
  assert.deepEqual(dockerfileArguments(file.join('\r\n')), names)
  assert.deepEqual(dockerfileArguments('FROM nginx'), [])
})
test('a Compose service asks for what its file leaves open', () => {
  const file = 'FROM node\nARG OWN\nARG BARE\nARG OPEN\nARG URL'
  const args = { OWN: 'file', BARE: null, URL: 'https://${HOST}/$$PRICE' }
  assert.deepEqual(composeAsks(args, file), ['BARE', 'OPEN', 'HOST'])
  assert.deepEqual(composeAsks(['URL=${API:-x}'], 'ARG URL'), ['API'])
  assert.deepEqual(composeAsks(undefined, 'ARG URL'), ['URL'])
})
