/** S3 storage that Kloud runs is a normal app with this image. */
export const s3Release = 'RELEASE.2026-12-26T00-00-00Z'
export const s3Image = `docker.io/pgsty/silo:${s3Release}`
export const s3Ports = { files: 9000, console: 9001 }
export const s3Region = 'us-east-1'
const image = /^(?:docker\.io\/)?pgsty\/silo(?::([^@]*))?(?:@.*)?$/

export const isS3 = (source) =>
  source?.type === 'image' && image.test(source.image)
/** The release that Kloud was tried with, when the app has an older one. */
export function s3Update(source) {
  const release = isS3(source) && image.exec(source.image)[1]
  return release && release.startsWith('RELEASE.') && release < s3Release
    ? s3Image
    : null
}
/** Apps that join this network can use the storage by its name. */
const network = /^kloud-s3-[a-zA-Z0-9_.-]+$/
export const s3Networks = (networks) =>
  networks.filter((name) => network.test(name))
/**
 * What a new one starts with. `suffix` keeps an older volume from coming back.
 * Apps in the space of a friend share a network already.
 */
export function s3App(connector, slug, password, suffix, guest) {
  return {
    connector_id: connector,
    source: { type: 'image', image: s3Image },
    // Two of them on the same files would damage them.
    deployment: {
      strategy: 'stop-first',
      allowDowntime: true,
      compatibilityReviewed: false,
      stopGraceSeconds: 30,
      readiness: {
        dockerHealth: true,
        timeoutSeconds: 120,
        intervalSeconds: 2,
      },
    },
    runtime: {
      command: [
        'server',
        '/data',
        '--address',
        `:${s3Ports.files}`,
        '--console-address',
        `:${s3Ports.console}`,
      ],
      environment: {
        MINIO_ROOT_USER: 'kloud',
        MINIO_ROOT_PASSWORD: password,
        // A browser that opens the address for files must not end up at a
        // port that nobody can reach.
        MINIO_BROWSER_REDIRECT: 'off',
      },
      ports: [],
      volumes: [
        { source: `s3-${slug}-${suffix}`, target: '/data', readOnly: false },
      ],
      networks: guest ? [] : [`kloud-s3-${slug}-${suffix}`],
      restart: 'unless-stopped',
      healthcheck: { command: ['silo', 'healthcheck'], intervalSeconds: 10 },
    },
  }
}

export const bucketName = /^(?!xn--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const onFiles = {
  read: ['s3:GetObject', 's3:GetObjectVersion', 's3:GetObjectTagging'],
  write: [
    's3:PutObject',
    's3:PutObjectTagging',
    's3:DeleteObject',
    's3:DeleteObjectVersion',
    's3:AbortMultipartUpload',
    's3:ListMultipartUploadParts',
  ],
}
const onBucket = {
  read: ['s3:GetBucketLocation', 's3:ListBucket', 's3:ListBucketVersions'],
  write: ['s3:ListBucketMultipartUploads'],
}
const statement = (Action, Resource) => ({ Effect: 'Allow', Action, Resource })
const arn = (name) => `arn:aws:s3:::${name}`
/** A key never manages buckets or makes them public, only what is in them. */
export function keyPolicy(buckets, write) {
  const names = buckets ?? ['*']
  const pick = (from) => [...from.read, ...(write ? from.write : [])]
  return {
    Version: '2012-10-17',
    Statement: [
      statement(pick(onBucket), names.map(arn)),
      statement(
        pick(onFiles),
        names.map((name) => arn(`${name}/*`)),
      ),
    ],
  }
}
/** What a key may do, or null when somebody wrote the rules elsewhere. */
export function readKeyPolicy(policy) {
  const names = (policy?.Statement ?? [])
    .flatMap((item) => item.Resource ?? [])
    .filter((item) => item.endsWith('/*'))
    .map((item) => item.slice(arn('').length, -2))
  const all = names.includes('*')
  const same = (a, b) => JSON.stringify(normal(a)) === JSON.stringify(normal(b))
  for (const write of [true, false])
    if (names.length && same(policy, keyPolicy(all ? null : names, write)))
      return { buckets: all ? null : names.sort(), write }
  return null
}
/** Everyone may open a file whose address they know, but not list them. */
export const publicPolicy = (bucket) => ({
  Version: '2012-10-17',
  Statement: [
    {
      Effect: 'Allow',
      Principal: { AWS: ['*'] },
      Action: ['s3:GetObject'],
      Resource: [arn(`${bucket}/*`)],
    },
  ],
})
export const isPublicPolicy = (policy, bucket) =>
  JSON.stringify(normal(policy)) ===
  JSON.stringify(normal(publicPolicy(bucket)))
/** The server returns the same rules in another order. */
const normal = (policy) =>
  (policy?.Statement ?? [])
    .map((item) => ({
      e: item.Effect,
      p: item.Principal?.AWS ?? null,
      a: [item.Action ?? []].flat().sort(),
      r: [item.Resource ?? []].flat().sort(),
      c: item.Condition ?? null,
    }))
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
