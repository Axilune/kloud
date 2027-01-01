import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPrivateKey } from '../src/private-key.ts'

const available =
  (spawnSync('ssh-keygen', ['-?']).error as { code?: string })?.code !==
  'ENOENT'

test(
  'the public half of a pasted key is the one that ssh-keygen gives',
  { skip: !available && 'ssh-keygen is not installed' },
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'kloud-key-'))
    try {
      for (const [index, options] of [
        ['-t', 'ed25519'],
        ['-t', 'rsa', '-b', '2048'],
        ['-t', 'rsa', '-b', '2048', '-m', 'PEM'],
        ['-t', 'rsa', '-b', '2048', '-m', 'PKCS8'],
        ['-t', 'ecdsa', '-b', '256'],
        ['-t', 'ecdsa', '-b', '384', '-m', 'PEM'],
        ['-t', 'ecdsa', '-b', '521', '-m', 'PKCS8'],
      ].entries()) {
        const file = join(directory, String(index))
        execFileSync('ssh-keygen', [
          '-q',
          '-N',
          '',
          '-C',
          'me@home',
          '-f',
          file,
          ...options,
        ])
        const [type, body] = readFileSync(`${file}.pub`, 'utf8').split(' ')
        const read = readPrivateKey(readFileSync(file, 'utf8'))
        assert.ok(read && 'key' in read, options.join(' '))
        assert.equal(
          read.key.full.split(' ').slice(0, 2).join(' '),
          `${type} ${body}`,
        )
        assert.ok(
          execFileSync('ssh-keygen', ['-lf', `${file}.pub`], {
            encoding: 'utf8',
          }).includes(read.key.fingerprint),
        )
      }
      const file = join(directory, 'locked')
      execFileSync('ssh-keygen', [
        '-q',
        '-t',
        'ed25519',
        '-N',
        'secret',
        '-f',
        file,
      ])
      assert.deepEqual(readPrivateKey(readFileSync(file, 'utf8')), {
        problem: 'pass',
      })
      const whole = readFileSync(join(directory, '0'), 'utf8')
      assert.deepEqual(
        readPrivateKey(whole.split('\n').toSpliced(3, 1).join('\n')),
        { problem: 'cut' },
      )
      writeFileSync(file, '')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)
test('everything that is not a usable private key says what it is', () => {
  const problem = (value: string) => {
    const read = readPrivateKey(value)
    return read && 'problem' in read ? read.problem : read
  }
  assert.equal(problem('  '), undefined)
  assert.equal(problem('hello'), 'not')
  assert.equal(problem('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5 me'), 'pub')
  assert.equal(problem('PuTTY-User-Key-File-3: ssh-ed25519'), 'ppk')
  assert.equal(problem('-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl'), 'cut')
  const ed = generateKeyPairSync('ed25519').privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  })
  assert.equal(problem(String(ed)), 'type')
  const locked = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
    cipher: 'aes-256-cbc',
    passphrase: 'secret',
  })
  assert.equal(problem(String(locked)), 'pass')
})
