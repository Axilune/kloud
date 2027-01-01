export function fileChecksum(path: string): Promise<string>
export interface S3Destination {
  kind: 's3'
  endpoint: string
  region: string
  bucket: string
  prefix: string
  accessKey: string
  secretKey: string
}
export function signedS3Request(
  config: S3Destination,
  method: string,
  key: string,
  checksum: string,
  now?: Date,
  extra?: Record<string, string>,
): { url: URL; headers: Record<string, string> }
export function s3Transfer(
  config: S3Destination,
  method: 'PUT' | 'GET' | 'DELETE' | 'HEAD',
  key: string,
  path: string | undefined,
  signal: AbortSignal,
  checksum?: string,
): Promise<import('node:http').IncomingHttpHeaders>
