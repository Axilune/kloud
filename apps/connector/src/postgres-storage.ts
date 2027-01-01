export {
  fileChecksum,
  s3Transfer,
  signedS3Request,
  type S3Destination,
} from '@kloud/protocol/s3'

export interface RetainedPoint {
  id: string
  metadata: { size: number; key?: string; path?: string; job?: string }
  created: string
}
export function retentionPlan(
  points: RetainedPoint[],
  incoming: number,
  maxBytes: number,
  minimum: number,
  /** Counts the new one. */
  keep = Infinity,
) {
  if (
    !Number.isSafeInteger(incoming) ||
    incoming < 0 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    !Number.isInteger(minimum) ||
    minimum < 1
  )
    throw new Error('Invalid retention limits')
  let total = points.reduce((n, p) => n + p.metadata.size, 0) + incoming
  const eligible = points.slice(0, Math.max(0, points.length - minimum))
  const prune: RetainedPoint[] = []
  for (const p of eligible) {
    if (total <= maxBytes && points.length - prune.length < keep) break
    total -= p.metadata.size
    prune.push(p)
  }
  if (total > maxBytes)
    throw new Error(
      'Storage limit conflicts with minimum retained restore points; protected backups were preserved',
    )
  return prune
}
