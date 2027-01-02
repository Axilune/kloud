import { z } from 'zod'
export const factorMethodSchema = z.enum(['email', 'totp', 'passkey'])
/** How other people see someone. It need not be unique. */
export const displayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{C}]+$/u, 'Use letters, digits, spaces and signs')
/** `username` is an email address, or the old username of an older account. */
export const credentialsSchema = z.object({
  username: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(256),
})
export const setupSchema = z.object({
  email: z.email().max(254),
  name: displayNameSchema.optional(),
  password: z.string().min(12).max(256),
})
export const enrollmentSchema = z.object({
  token: z.string().min(32).max(100),
  name: displayNameSchema.optional(),
  password: z.string().min(12).max(256),
})
export const factorRequestSchema = z.object({ method: factorMethodSchema })
export const factorVerificationSchema = z.object({
  method: z.enum(['email', 'totp', 'recovery']),
  code: z.string().min(1).max(100),
})
export const authenticationResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('authenticated') }),
  z.object({
    status: z.literal('second_factor_required'),
    methods: z.array(factorMethodSchema),
    emailAvailable: z.boolean(),
    totpAvailable: z.boolean(),
    passkeyAvailable: z.boolean().optional(),
  }),
])
export const securityStatusSchema = z.object({
  methods: z.array(factorMethodSchema),
  email: z.string().nullable(),
  emailAvailable: z.boolean(),
  totpAvailable: z.boolean(),
  passkeyAvailable: z.boolean().optional(),
  passkeys: z.array(
    z.object({ id: z.string(), name: z.string(), rpId: z.string().optional() }),
  ),
  recoveryCodesRemaining: z.number(),
})
