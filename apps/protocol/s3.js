import { createHash, createHmac } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { stat, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { storageEndpointAllowed } from './mesh.js'
export async function fileChecksum(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
export function signedS3Request(
  config,
  method,
  key,
  checksum,
  now = /* @__PURE__ */ new Date(),
  extra = {},
) {
  const url = new URL(config.endpoint)
  if (!storageEndpointAllowed(config.endpoint))
    throw new Error(
      'S3 requires an HTTPS endpoint without embedded credentials',
    )
  const encoded = [config.bucket, ...key.split('/')]
    .map((p) =>
      encodeURIComponent(p).replace(
        /[!'()*]/g,
        (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join('/')
  url.pathname = url.pathname.replace(/\/$/, '') + '/' + encoded
  const date = now.toISOString().replace(/[:-]|\.\d{3}/g, ''),
    day = date.slice(0, 8)
  const headers = {
    host: url.host,
    'x-amz-content-sha256': checksum,
    'x-amz-date': date,
    ...extra,
  }
  const names = Object.keys(headers).sort()
  const canonical = [
    method,
    url.pathname,
    '',
    names
      .map(
        (k) => `${k}:${headers[k]}
`,
      )
      .join(''),
    names.join(';'),
    checksum,
  ].join('\n')
  const scope = `${day}/${config.region}/s3/aws4_request`
  const toSign = `AWS4-HMAC-SHA256
${date}
${scope}
${createHash('sha256').update(canonical).digest('hex')}`
  const hmac = (key2, data) => createHmac('sha256', key2).update(data).digest()
  const signing = hmac(
    hmac(hmac(hmac(`AWS4${config.secretKey}`, day), config.region), 's3'),
    'aws4_request',
  )
  return {
    url,
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(signing, toSign).toString('hex')}`,
    },
  }
}
export async function s3Transfer(config, method, key, path, signal, checksum) {
  const payload =
    method === 'PUT'
      ? (checksum ?? (await fileChecksum(path)))
      : createHash('sha256').update('').digest('hex')
  const signed = signedS3Request(
    config,
    method,
    key,
    payload,
    /* @__PURE__ */ new Date(),
    method === 'PUT' ? { 'x-amz-meta-sha256': payload } : {},
  )
  const size = method === 'PUT' ? (await stat(path)).size : void 0
  return await new Promise((resolve, reject) => {
    const send = signed.url.protocol === 'http:' ? httpRequest : httpsRequest
    const req = send(
      signed.url,
      {
        method,
        headers: {
          ...signed.headers,
          ...(size === void 0 ? {} : { 'content-length': size }),
        },
        signal,
        timeout: 3e4,
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume()
          reject(
            new Error(
              `S3 ${method} failed (${res.statusCode ?? 'unavailable'}); check endpoint and destination credentials`,
            ),
          )
          return
        }
        if (method === 'GET')
          pipeline(
            res,
            createWriteStream(path, { flags: 'wx', mode: 384 }),
          ).then(() => resolve(res.headers), reject)
        else {
          res.resume()
          res.on('end', () => resolve(res.headers))
          res.on('error', reject)
        }
      },
    )
    req.on('timeout', () => req.destroy(new Error('S3 request timed out')))
    req.on('error', reject)
    if (method === 'PUT') pipeline(createReadStream(path), req).catch(reject)
    else req.end()
  }).catch(async (e) => {
    if (method === 'GET' && path) await rm(path, { force: true })
    throw e
  })
}
