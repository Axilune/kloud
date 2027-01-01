import type { PlatformConfig } from './platform.js'
export const s3Release: string
export const s3Image: string
export const s3Ports: { files: number; console: number }
export const s3Region: string
type Source = PlatformConfig['source'] | undefined
export function isS3(source: Source): boolean
export function s3Update(source: Source): string | null
export function s3App(
  connector: string,
  slug: string,
  password: string,
  suffix: string,
  guest: boolean,
): PlatformConfig
export function s3Networks(networks: string[]): string[]
export const bucketName: RegExp
export interface Policy {
  Version: string
  Statement: object[]
}
export function keyPolicy(buckets: string[] | null, write: boolean): Policy
export function readKeyPolicy(
  policy: unknown,
): { buckets: string[] | null; write: boolean } | null
export function publicPolicy(bucket: string): Policy
export function isPublicPolicy(policy: unknown, bucket: string): boolean
/** What a server tells about its S3 storage. */
export interface S3Overview {
  version: string | null
  buckets: {
    name: string
    /** Not counted yet when the files are newer than a few minutes. */
    bytes: number
    files: number
    access: 'private' | 'public' | 'custom'
    deleting: boolean
  }[]
  keys: {
    id: string
    name: string
    /** Null for everything the main login may do. */
    access: { buckets: string[] | null; write: boolean } | null
    /** Rules that were not made by Kloud. */
    custom: boolean
  }[]
  disk: { free: number; total: number } | null
}
