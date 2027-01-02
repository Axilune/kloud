import { z } from 'zod'
import { publicAddressesSchema } from './addresses.js'
export const buildArtifactSchema = z
  .object({
    images: z
      .array(
        z.object({
          tag: z.string(),
          file: z.string().regex(/^image-\d+\.tar$/),
        }),
      )
      .max(100),
  })
  .strict()
const relativePath = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (v) =>
      v === '.' ||
      (/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(v) &&
        !v.split('/').some((p) => p === '..' || p === '.')),
    'Use a repository-relative path without traversal',
  )
export const repositorySchema = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/)
  .refine(
    (name) => !name.split('/').some((part) => /^\.{1,2}$/.test(part)),
    'Enter the owner and repository name',
  )
  .max(201)
export const branchSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_./-]*$/)
  .refine(
    (s) =>
      !s.includes('..') &&
      !s.includes('//') &&
      !s.endsWith('/') &&
      !s.endsWith('.lock'),
  )
/** Files of a repository, such as `apps/api/**`. One after `!` does not count. */
export const watchPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => {
    const path = value.replace(/^!/, '')
    return (
      !/[\u0000-\u001f\u007f\\{}]/.test(path) &&
      path
        .replace(/\/$/, '')
        .split('/')
        .every((part) => part && part !== '.' && part !== '..')
    )
  }, 'Write watch paths from the top of the repository, such as apps/api/**, without a leading slash, "..", backslashes or braces')
export const deploymentSchema = z
  .object({
    connector_id: z.string().uuid(),
    container_name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}$/),
    repository: repositorySchema,
    connection_id: z.string().uuid().optional(),
    repository_id: z.string().min(1).max(100).optional(),
    provider_url: z.string().url().max(500).optional(),
    branch: branchSchema,
    // Static builds publish `context` from the repository. An optional command
    // runs first, in `app_root`, inside the same isolated builder.
    kind: z.enum(['dockerfile', 'compose', 'static']),
    static: z
      .object({
        spa: z.boolean().default(false),
        build_command: z
          .string()
          .trim()
          .min(1)
          .max(1000)
          .regex(/^[^\r\n\0]+$/, 'Use a single-line build command')
          .optional(),
      })
      .strict()
      .optional(),
    app_root: relativePath.optional(),
    build_file: relativePath,
    // Used instead of `build_file` when the repository has no Dockerfile.
    dockerfile: z.string().min(1).max(32768).optional(),
    build_arguments: z
      .record(
        z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        z.string().max(16384),
      )
      .optional(),
    context: relativePath.default('.'),
    service: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
      .max(100)
      .default('app'),
    enabled: z.boolean().default(true),
    // Empty or missing: every push to the branch deploys.
    watch_paths: z.array(watchPathSchema).max(100).optional(),
    managed: z.boolean().optional(),
  })
  .strict()
/** Files the dashboard accepts for an uploaded site, and the worker writes. */
export const sitePathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (path) =>
      !/[\u0000-\u001f\u007f\\]/.test(path) &&
      path
        .split('/')
        .every(
          (part) => part && part !== '.' && part !== '..' && part.length <= 255,
        ),
    'Use a relative file path without empty, "." or ".." segments',
  )
export const siteLimits = {
  fileBytes: 25 * 1024 * 1024,
  totalBytes: 250 * 1024 * 1024,
  files: 5000,
}
export const siteManifestSchema = z
  .array(
    z
      .object({
        path: sitePathSchema,
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        size: z.number().int().nonnegative().max(siteLimits.fileBytes),
      })
      .strict(),
  )
  .min(1)
  .max(siteLimits.files)
export const deploymentJobSchema = z
  .object({
    id: z.string().uuid(),
    deployment_id: z.string().uuid(),
    project: z.string(),
    application: z.string(),
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    config: deploymentSchema,
    watch_baselines: z
      .record(
        z
          .string()
          .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
          .max(100),
        z.string().regex(/^[a-f0-9]{40}$/),
      )
      .optional(),
    source_auth: z
      .object({
        // An access token, or the private key when the address uses SSH.
        token: z.string().min(1).max(16384).optional(),
        url: z.string().url().max(500),
        username: z.string().max(100).optional(),
        known_hosts: z.string().max(16384).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
export const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(100)
export const containerSchema = z
  .object({
    id: z.string().regex(/^[a-f0-9]{64}$/),
    name: z.string().min(1).max(256),
    image: z.string().min(1).max(1024).optional(),
    state: z.enum([
      'created',
      'running',
      'paused',
      'restarting',
      'removing',
      'exited',
      'dead',
    ]),
    health: z.enum(['healthy', 'unhealthy', 'starting']).optional(),
    project: slug.nullable(),
    application: slug.nullable(),
    cpu: z.number().finite().nonnegative().nullable(),
    memory: z.number().int().nonnegative().nullable(),
    memoryLimit: z.number().int().nonnegative().nullable(),
    // What it listens on, and where the server already shows that.
    ports: z
      .array(
        z.object({
          port: z.number().int().min(1).max(65535),
          protocol: z.enum(['tcp', 'udp']),
          published: z.number().int().min(1).max(65535).optional(),
        }),
      )
      .max(100)
      .optional(),
    // Bytes a second since the last snapshot.
    rx: z.number().finite().nonnegative().optional(),
    tx: z.number().finite().nonnegative().optional(),
    // Bytes in its volumes, measured a few times a day.
    disk: z.number().int().nonnegative().optional(),
    // The names of its volumes.
    volumes: z.array(z.string().min(1).max(256)).max(100).optional(),
    // Folders of the server that it can see.
    folders: z.array(z.string().min(1).max(1024)).max(50).optional(),
  })
  .strict()
const amount = z.number().int().nonnegative()
/** What the whole server uses, Kloud or not. */
export const serverMetricsSchema = z
  .object({
    cpu: z.number().finite().min(0).max(100).nullable(),
    cores: z.number().int().min(1).max(4096),
    memory: amount,
    memory_total: amount,
    disk: amount,
    disk_total: amount,
  })
  .strict()
export const snapshotSchema = z
  .object({
    version: z.literal(1),
    type: z.literal('snapshot'),
    public_addresses: publicAddressesSchema.optional(),
    host: z.string().min(1).max(256),
    containers: z.array(containerSchema).max(5000),
    server: serverMetricsSchema.optional(),
    // All volumes of the server. Only sent after they were measured.
    volumes: z
      .array(
        z.object({
          name: z.string().min(1).max(256),
          size: amount,
          // Whether any container has it, also a stopped or hidden one.
          used: z.boolean().optional(),
          // Part of Kloud itself. Never offered for deletion.
          kloud: z.boolean().optional(),
        }),
      )
      .max(5000)
      .optional(),
  })
  .strict()
  .refine(
    (s) => new Set(s.containers.map((c) => c.id)).size === s.containers.length,
    'Duplicate containers',
  )
