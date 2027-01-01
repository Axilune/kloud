import { test } from 'node:test'
import assert from 'node:assert/strict'
import { certificateProblem } from './certificates.js'

test('a failed certificate says what to do about it', () => {
  const problem = (detail: string) =>
    certificateProblem(
      `Saving debug log to /var/log/letsencrypt/letsencrypt.log\n  Domain: shop.example.com\n  Type: x\n  Detail: ${detail}\n`,
      'shop.example.com',
    )
  for (const [detail, expected] of [
    [
      'DNS problem: NXDOMAIN looking up A for shop.example.com',
      /no DNS record/,
    ],
    ['DNS problem: SERVFAIL looking up A', /did not answer correctly/],
    ['CAA record for shop.example.com prevents issuance', /CAA record/],
    [
      '203.0.113.7: Fetching http://shop.example.com/x: Timeout during connect',
      /Open port 80/,
    ],
    [
      '203.0.113.7: Invalid response from http://shop.example.com/x: 404',
      /leads to another server/,
    ],
  ] as const)
    assert.match(problem(detail), expected, detail)
  assert.match(
    certificateProblem(
      'Saving debug log\ntoo many certificates already issued, retry after 2027-01-03 10:00:00 UTC',
      'shop.example.com',
    ),
    /after 2027-01-03 10:00:00 UTC/,
  )
  assert.match(
    certificateProblem(
      'docker: Error response from daemon: Get https://registry-1.docker.io: no such host',
      'shop.example.com',
    ),
    /could not download/,
  )
  // Docker reports every failure of the program, so its name alone says nothing.
  assert.match(
    certificateProblem(
      'docker exited with code 1: Saving debug log\nInvalid identifiers requested :: Cannot issue for "a.localhost": Domain name does not end with a valid public suffix (TLD)',
      'a.localhost',
    ),
    /only gives certificates for public domains/,
  )
  assert.match(
    certificateProblem('something new', 'a.example.com'),
    /did not give/,
  )
})
