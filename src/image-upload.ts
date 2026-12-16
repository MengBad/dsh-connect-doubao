/**
 * Doubao multimodal image upload — a dependency-free four-step pipeline using
 * only `node:crypto` and `fetch`:
 *   1. POST /alice/resource/prepare_upload → temporary credentials + upload_host
 *   2. GET  ApplyImageUpload (AWS S3 V4 signed) → UploadHosts / StoreUri / SessionKey / Auth
 *   3. POST binary to /upload/v1/<StoreUri> (Authorization + Content-CRC32)
 *   4. POST CommitImageUpload → final image uri
 *
 * Returns the NESTED attachment object Doubao requires (never a flat shape).
 * An AbortSignal is threaded through every network step.
 */

import { createHash, createHmac } from 'node:crypto'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ImageUploadError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ImageUploadError'
    this.status = status
    this.code = code
  }
}

// ---------------------------------------------------------------------------
// Constants + types
// ---------------------------------------------------------------------------

/** Maximum accepted image size (20 MiB). */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const DEFAULT_ORIGIN = 'https://www.doubao.com'
const DEFAULT_REGION = 'cn-north-1'
const DEFAULT_SERVICE = 'imagex'
const SERVICE_ID = '5'
const TENANT_ID = '5'
const SCENE_ID = '5'
const RESOURCE_TYPE = 2

export type ImageFormat = 'png' | 'jpeg' | 'webp' | 'gif'

export interface ImageInfo {
  format: ImageFormat
  mimeType: string
  width: number
  height: number
}

interface SignS3V4Options {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  method?: string
  host: string
  path?: string
  query?: Record<string, string | number | boolean>
  region?: string
  service?: string
  /** Use a precomputed payload hash (e.g. UNSIGNED-PAYLOAD) when provided. */
  payloadHash?: string
  /** Otherwise hash this payload (empty string by default). */
  payload?: string | Uint8Array
  /** ISO basic UTC timestamp `YYYYMMDDTHHMMSSZ`; auto-generated when omitted. */
  amzDate?: string
  /** Extra headers to include in the signature (name → value). */
  extraHeaders?: Record<string, string>
}

export interface S3V4Signature {
  authorization: string
  amzDate: string
  shortDate: string
  contentSha256: string
  signedHeaders: string
  canonicalRequest: string
  stringToSign: string
  signature: string
  scope: string
  headers: Record<string, string>
}

export interface UploadDeps {
  fetchImpl?: typeof fetch
  /** Origin for step 1 (prepare_upload). Defaults to https://www.doubao.com. */
  origin?: string
  /** Extra headers for step 1 (e.g. Cookie / Referer). */
  headers?: Record<string, string>
}

export interface DoubaoImageAttachment {
  type: 'image'
  identifier: string
  image: { uri: string; width: number; height: number; format: string }
  upload_status: 2
}

// ---------------------------------------------------------------------------
// Byte helpers
// ---------------------------------------------------------------------------

type Bytes = Uint8Array

function u16LE(b: Bytes, o: number): number {
  return (b[o] | (b[o + 1] << 8)) >>> 0
}

function u32BE(b: Bytes, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
}

function u24LE(b: Bytes, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) >>> 0
}

function startsWith(b: Bytes, bytes: number[], offset = 0): boolean {
  if (b.length < offset + bytes.length) return false
  for (let i = 0; i < bytes.length; i += 1) if (b[offset + i] !== bytes[i]) return false
  return true
}

function fourcc(b: Bytes, offset: number): string {
  return String.fromCharCode(b[offset], b[offset + 1], b[offset + 2], b[offset + 3])
}

// ---------------------------------------------------------------------------
// Format sniffing
// ---------------------------------------------------------------------------

function jpegSize(b: Bytes): { width: number; height: number } | undefined {
  if (!startsWith(b, [0xff, 0xd8])) return undefined
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i += 1; continue }
    let marker = b[i + 1]
    while (marker === 0xff) { i += 1; marker = b[i + 1] }
    i += 2
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9 || marker === 0xda) break
    const len = u16LE(b.slice(i, i + 2).reverse(), 0) // big-endian length
    if (len < 2 || i + len > b.length) break
    // SOF0..SOF15 except DHT(C4), JPG(C8), DAC(CC)
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof && i + 7 < b.length) {
      const height = (b[i + 3] << 8) | b[i + 4]
      const width = (b[i + 5] << 8) | b[i + 6]
      if (width > 0 && height > 0) return { width, height }
    }
    i += len
  }
  return undefined
}

function webpSize(b: Bytes): { width: number; height: number } | undefined {
  if (!startsWith(b, [0x52, 0x49, 0x46, 0x46]) || fourcc(b, 8) !== 'WEBP') return undefined
  const chunk = fourcc(b, 12)
  if (chunk === 'VP8X' && b.length >= 30) {
    return { width: u24LE(b, 24) + 1, height: u24LE(b, 27) + 1 }
  }
  if (chunk === 'VP8L' && b.length >= 26 && b[21] === 0x2f) {
    const bits = (b[22] | (b[23] << 8) | (b[24] << 16) | (b[25] << 24)) >>> 0
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8 ') {
    for (let i = 20; i + 10 < b.length && i < 40; i += 1) {
      if (b[i] === 0x9d && b[i + 1] === 0x01 && b[i + 2] === 0x2a) {
        return { width: u16LE(b, i + 3) & 0x3fff, height: u16LE(b, i + 5) & 0x3fff }
      }
    }
  }
  return undefined
}

/** Sniff PNG / JPEG / WEBP / GIF by magic bytes and read width/height. */
export function sniffImage(buffer: Bytes): ImageInfo {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer as ArrayBuffer)
  if (b.length > MAX_IMAGE_BYTES) {
    throw new ImageUploadError(400, 'image_too_large', `图片大小 ${b.length} 字节超过 ${MAX_IMAGE_BYTES} 字节上限。`)
  }
  // PNG: 8-byte signature, IHDR stores width/height big-endian at 16/20.
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) && b.length >= 24) {
    return { format: 'png', mimeType: 'image/png', width: u32BE(b, 16), height: u32BE(b, 20) }
  }
  // JPEG
  if (startsWith(b, [0xff, 0xd8])) {
    const size = jpegSize(b)
    if (size) return { format: 'jpeg', mimeType: 'image/jpeg', ...size }
  }
  // WebP
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && fourcc(b, 8) === 'WEBP') {
    const size = webpSize(b)
    if (size) return { format: 'webp', mimeType: 'image/webp', ...size }
  }
  // GIF: GIF87a / GIF89a, little-endian width/height at 6/8.
  if (b.length >= 10 && fourcc(b, 0) !== '' && startsWith(b, [0x47, 0x49, 0x46])) {
    return {
      format: 'gif',
      mimeType: 'image/gif',
      width: u16LE(b, 6),
      height: u16LE(b, 8),
    }
  }
  throw new ImageUploadError(400, 'unsupported_image', '不支持的图片格式：仅接受 PNG / JPEG / WEBP / GIF。')
}

// ---------------------------------------------------------------------------
// CRC32 (standard IEEE, reflected polynomial 0xEDB88320)
// ---------------------------------------------------------------------------

let CRC_TABLE: Uint32Array | undefined

function crcTable(): Uint32Array {
  if (CRC_TABLE) return CRC_TABLE
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  CRC_TABLE = table
  return table
}

/** Standard IEEE CRC32, returned as 8 lowercase hex digits. */
export function crc32(buffer: Bytes): string {
  const table = crcTable()
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) crc = table[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}

// ---------------------------------------------------------------------------
// AWS S3 V4 signing
// ---------------------------------------------------------------------------

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmacSha256(key: string | Uint8Array, data: string): Uint8Array {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

/** RFC 3986 URI encoding as required by SigV4 (spaces → %20, not +). */
function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
}

function amzTimestamp(date = new Date()): { amzDate: string; shortDate: string } {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return { amzDate: iso, shortDate: iso.slice(0, 8) }
}

/** Produce a standard AWS S3 Signature V4 Authorization header + companion headers. */
export function signS3V4(opts: SignS3V4Options): S3V4Signature {
  const method = (opts.method ?? 'GET').toUpperCase()
  const region = opts.region ?? DEFAULT_REGION
  const service = opts.service ?? DEFAULT_SERVICE
  const path = opts.path && opts.path !== '' ? opts.path : '/'
  const { amzDate, shortDate } = opts.amzDate
    ? { amzDate: opts.amzDate, shortDate: opts.amzDate.slice(0, 8) }
    : amzTimestamp()

  const contentSha256 = opts.payloadHash ?? sha256Hex(opts.payload ?? '')
  const scope = `${shortDate}/${region}/${service}/aws4_request`

  const canonicalQuery = Object.entries(opts.query ?? {})
    .map(([k, v]) => [uriEncode(k), uriEncode(String(v))] as [string, string])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')

  const headerMap: Record<string, string> = {
    host: opts.host,
    'x-amz-content-sha256': contentSha256,
    'x-amz-date': amzDate,
  }
  if (opts.sessionToken) headerMap['x-amz-security-token'] = opts.sessionToken
  for (const [name, value] of Object.entries(opts.extraHeaders ?? {})) headerMap[name.toLowerCase()] = value

  const signedHeaders = Object.keys(headerMap).sort().join(';')
  const canonicalHeaders = Object.keys(headerMap).sort()
    .map((name) => `${name}:${String(headerMap[name]).trim().replace(/\s+/g, ' ')}\n`)
    .join('')

  const canonicalRequest = [method, path, canonicalQuery, canonicalHeaders, signedHeaders, contentSha256].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  let key: Uint8Array = hmacSha256(`AWS4${opts.secretAccessKey}`, shortDate)
  key = hmacSha256(key, region)
  key = hmacSha256(key, service)
  key = hmacSha256(key, 'aws4_request')
  const signature = Buffer.from(hmacSha256(key, stringToSign)).toString('hex')

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`

  const headers: Record<string, string> = {
    Authorization: authorization,
    'X-Amz-Date': amzDate,
    'X-Amz-Content-Sha256': contentSha256,
  }
  if (opts.sessionToken) headers['X-Amz-Security-Token'] = opts.sessionToken

  return {
    authorization,
    amzDate,
    shortDate,
    contentSha256,
    signedHeaders,
    canonicalRequest,
    stringToSign,
    signature,
    scope,
    headers,
  }
}

// ---------------------------------------------------------------------------
// Loose response-field extraction (tolerate vendor casing / nesting)
// ---------------------------------------------------------------------------

function findValue(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object') return undefined
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const value = findValue(item, key)
      if (value !== undefined) return value
    }
    return undefined
  }
  const rec = obj as Record<string, unknown>
  const direct = rec[key]
  if (direct !== undefined && direct !== null && direct !== '') return direct
  for (const value of Object.values(rec)) {
    const found = findValue(value, key)
    if (found !== undefined) return found
  }
  return undefined
}

function firstString(obj: unknown, keys: string[], fallback = ''): string {
  for (const key of keys) {
    const value = findValue(obj, key)
    if (typeof value === 'string' && value !== '') return value
    if (typeof value === 'number') return String(value)
  }
  return fallback
}

function firstOid(obj: unknown): string {
  for (const key of ['oid', 'Oid', 'success_oid', 'SuccessOid', 'success_oids', 'SuccessOids']) {
    const value = findValue(obj, key)
    if (Array.isArray(value) && value.length > 0) return String(value[0])
    if (typeof value === 'string' && value !== '') return value
    if (typeof value === 'number') return String(value)
  }
  return ''
}

async function readJson(response: Response, step: string): Promise<unknown> {
  const text = await response.text()
  if (!response.ok) {
    throw new ImageUploadError(response.status, `upload_step_${step}_failed`, `${step} 失败：HTTP ${response.status} ${text.slice(0, 200)}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ImageUploadError(502, `upload_step_${step}_bad_json`, `${step} 返回了非 JSON 响应。`)
  }
}

// ---------------------------------------------------------------------------
// Four-step upload
// ---------------------------------------------------------------------------

export async function uploadDoubaoImage(
  deps: UploadDeps,
  image: Bytes,
  signal?: AbortSignal,
): Promise<DoubaoImageAttachment> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const origin = (deps.origin ?? DEFAULT_ORIGIN).replace(/\/$/, '')
  const info = sniffImage(image)
  const crc = crc32(image)

  // Step 1 — prepare_upload: temporary credentials + upload_host.
  const prepareResponse = await fetchImpl(`${origin}/alice/resource/prepare_upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(deps.headers ?? {}) },
    body: JSON.stringify({ tenant_id: TENANT_ID, scene_id: SCENE_ID, resource_type: RESOURCE_TYPE }),
    ...(signal ? { signal } : {}),
  })
  const prepare = await readJson(prepareResponse, 'prepare_upload')
  const uploadHost = firstString(prepare, ['upload_host', 'uploadHost', 'UploadHost'])
  const serviceId = firstString(prepare, ['service_id', 'serviceId', 'ServiceId'], SERVICE_ID)
  const accessKeyId = firstString(prepare, ['access_key_id', 'accessKeyId', 'AccessKeyId', 'ak'])
  const secretAccessKey = firstString(prepare, ['secret_access_key', 'secretAccessKey', 'SecretAccessKey', 'sk'])
  const sessionToken = firstString(prepare, ['session_token', 'sessionToken', 'SessionToken', 'security_token', 'token'])
  if (!uploadHost || !accessKeyId || !secretAccessKey) {
    throw new ImageUploadError(502, 'prepare_upload_incomplete', 'prepare_upload 未返回完整的上传凭据。')
  }

  // Step 2 — ApplyImageUpload, AWS S3 V4 signed.
  const applyQuery: Record<string, string> = {
    Action: 'ApplyImageUpload',
    Version: '2018-08-01',
    ServiceId: serviceId,
  }
  const applySig = signS3V4({
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
    method: 'GET',
    host: uploadHost,
    path: '/',
    query: applyQuery,
  })
  const applyQs = Object.entries(applyQuery)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  const applyResponse = await fetchImpl(`https://${uploadHost}/?${applyQs}`, {
    method: 'GET',
    headers: applySig.headers,
    ...(signal ? { signal } : {}),
  })
  const applyRaw = await readJson(applyResponse, 'apply_image_upload')
  const apply = (findValue(applyRaw, 'Result') as Record<string, unknown> | undefined) ?? applyRaw
  const uploadHosts = findValue(apply, 'UploadHosts')
  const firstUploadHost = Array.isArray(uploadHosts) && uploadHosts.length > 0
    ? String(uploadHosts[0])
    : uploadHost
  const storeUri = firstString(apply, ['StoreUri', 'store_uri', 'storeUri'])
  const sessionKey = firstString(apply, ['SessionKey', 'session_key', 'sessionKey'])
  const auth = firstString(apply, ['Auth', 'auth'])
  if (!storeUri) {
    throw new ImageUploadError(502, 'apply_upload_incomplete', 'ApplyImageUpload 未返回 StoreUri。')
  }

  // Step 3 — binary PUT/POST to /upload/v1/<StoreUri>.
  const uploadResponse = await fetchImpl(`https://${firstUploadHost}/upload/v1/${storeUri}`, {
    method: 'POST',
    headers: {
      ...(auth ? { Authorization: auth } : {}),
      'Content-CRC32': crc,
      'content-type': info.mimeType,
    },
    body: image as BodyInit,
    ...(signal ? { signal } : {}),
  })
  const uploadRaw = await readJson(uploadResponse, 'upload_binary')
  const oid = firstOid(uploadRaw) || firstOid(apply)

  // Step 4 — CommitImageUpload.
  const commitQuery: Record<string, string> = {
    Action: 'CommitImageUpload',
    Version: '2018-08-01',
    ServiceId: serviceId,
  }
  const commitQs = Object.entries(commitQuery)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  const commitResponse = await fetchImpl(`https://${uploadHost}/?${commitQs}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify({ SessionKey: sessionKey, SuccessOids: oid ? [oid] : [] }),
    ...(signal ? { signal } : {}),
  })
  const commitRaw = await readJson(commitResponse, 'commit_image_upload')
  const uri = firstString(commitRaw, ['uri', 'Uri', 'image_uri', 'imageUri', 'ImageUri'], storeUri)
  const identifier = oid || uri

  return {
    type: 'image',
    identifier,
    image: {
      uri,
      width: info.width,
      height: info.height,
      format: info.format,
    },
    upload_status: 2,
  }
}
