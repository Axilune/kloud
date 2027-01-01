import { z } from 'zod'

/** Paths of the login itself, which the app never sees. */
export const gatePath = '/__kloud'
export const gateName = 'kloud-gate'
export const gatePort = 8090
/** Nobody outside this address gets it, and it only travels over HTTPS. */
export const gateCookie = '__Host-kloud-login'

// Also becomes part of the NGINX configuration.
const openPath = z
  .string()
  .max(200)
  .regex(
    /^(?:\/[A-Za-z0-9._~-]+)+\/?$/,
    'Write paths such as /api/webhook, without * or ?',
  )
  .transform((path) => path.replace(/\/$/, ''))
  .refine(
    (path) => !path.split('/').some((part) => part === '.' || part === '..'),
    'Write paths such as /api/webhook',
  )
  .refine(
    (path) => path !== gatePath && !path.startsWith(gatePath + '/'),
    'Kloud uses this path itself',
  )
const username = z
  .string()
  .max(100)
  // An empty one is a password without a name.
  .regex(/^[^\p{C}:]*$/u, 'A username cannot contain a colon')
export const gateMode = z.enum(['form', 'basic'])
export const gateBody = z
  .object({
    mode: gateMode,
    logins: z
      .array(
        z
          .object({
            username,
            // Left out to keep the one from before.
            password: z
              .string()
              .min(8, 'Use at least 8 characters')
              .max(200)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50)
      .refine(
        (logins) =>
          new Set(logins.map((login) => login.username)).size === logins.length,
        'Every username can be there once',
      )
      .refine(
        (logins) =>
          logins.length === 1 || logins.every((login) => login.username),
        'With several logins, each needs a username',
      ),
    open: z
      .array(openPath)
      .max(50)
      .default([])
      .transform((paths) => [...new Set(paths)]),
  })
  .strict()
/** What a server gets: never a password, only a hash that is slow to guess. */
export const gateSchema = z
  .object({
    mode: gateMode,
    logins: z
      .array(
        z
          .object({
            username,
            hash: z
              .string()
              .regex(/^scrypt:16384:8:1:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$/),
          })
          .strict(),
      )
      .min(1)
      .max(50),
    open: z.array(openPath).max(50),
    secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict()
