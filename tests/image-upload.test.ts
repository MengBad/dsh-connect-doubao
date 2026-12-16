import { describe, expect, it, vi } from 'vitest'
import { createHmac, createHash } from 'node:crypto'
import {
  ImageUploadError,
  crc32,
  signS3V4,
  sniffImage,
  uploadDoubaoImage,
} from '../src/image-upload'

// --- minimal but structurally valid image fixtures -------------------------

function pngBytes(width = 2, height = 1): Uint8Array {
  const w = [(width >>> 24) & 255, (width >>> 16) & 255, (width >>> 8) & 255, width & 255]
  const h = [(height >>> 24) & 255, (height >>> 16) & 255, (height >>> 8) & 255, height & 255]
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // signature
    0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,             // IHDR length + "IHDR"
    ...w, ...h,                                       // width @16, height @20 (big endian)
    0x08, 0x06, 0, 0, 0,                              // bit depth, colour, compression, filter, interlace
  ])
}

function jpegBytes(): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8,                                       // SOI
    0xff, 0xe0, 0x00, 0x10,                           // APP0, length 16
    0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x02, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,                     // SOF0, length 11, precision 8
    0x00, 0x01,                                       // height = 1
    0x00, 0x02,                                       // width = 2
    0x01, 0x01, 0x11, 0x00,                           // one component
    0xff, 0xd9,                                       // EOI
  ])
}

function webpBytes(): Uint8Array {
  return Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0x16, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, // RIFF / WEBP
    0x56, 0x50, 0x38, 0x58, 0x0a, 0, 0, 0,                          // VP8X, length 10
    0x00, 0x00, 0x00, 0x00,                                          // flags + reserved
    0x01, 0x00, 0x00,                                                // width-1 = 1 → 2
    0x00, 0x00, 0x00,                                                // height-1 = 0 → 1
  ])
}

function gifBytes(): Uint8Array {
  return Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    0x02, 0x00,                          // width = 2 (LE)
    0x01, 0x00,                          // height = 1 (LE)
    0, 0, 0,
  ])
}

function resp(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { 'content-type': 'application/json' },
  })
}

const image = pngBytes()

const PREPARE_BODY = {
  credentials: { access_key_id: 'AKIDTEST', secret_access_key: 'SECRETTEST', security_token: 'TOKTEST' },
  upload_host: 'upload.example.com',
  service_id: 'service-1',
}
const APPLY_BODY = {
  Result: {
    UploadHosts: ['s3.example.com'],
    StoreUri: 'store-uri-1',
    SessionKey: 'sess-key',
    Auth: 'auth-token',
  },
}
const COMMIT_BODY = { RequestId: 'req-2', SuccessOids: ['oid-1'] }

function defaultFetch(): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('prepare_upload')) return resp(PREPARE_BODY)
    if (url.includes('ApplyImageUpload')) return resp(APPLY_BODY)
    if (url.includes('/upload/v1/')) return resp({ oid: 'oid-1' })
    if (url.includes('CommitImageUpload')) return resp(COMMIT_BODY)
    throw new Error(`unexpected URL: ${url}`)
  })
}

describe('sniffImage — magic bytes and dimension extraction', () => {
  it('detects PNG with width/height', () => {
    expect(sniffImage(pngBytes(2, 1))).toEqual({ format: 'png', mimeType: 'image/png', width: 2, height: 1 })
  })

  it('detects JPEG / WEBP / GIF', () => {
    expect(sniffImage(jpegBytes())).toMatchObject({ format: 'jpeg', mimeType: 'image/jpeg', width: 2, height: 1 })
    expect(sniffImage(webpBytes())).toMatchObject({ format: 'webp', mimeType: 'image/webp', width: 2, height: 1 })
    expect(sniffImage(gifBytes())).toMatchObject({ format: 'gif', mimeType: 'image/gif', width: 2, height: 1 })
  })

  it('rejects non-image bytes with 400 / unsupported_image', () => {
    try {
      sniffImage(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(ImageUploadError)
      expect((error as ImageUploadError).status).toBe(400)
      expect((error as ImageUploadError).code).toBe('unsupported_image')
    }
  })

  it('rejects images larger than 20 MiB with 400 / image_too_large', () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1)
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    try {
      sniffImage(big)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(ImageUploadError)
      expect((error as ImageUploadError).code).toBe('image_too_large')
      expect((error as ImageUploadError).status).toBe(400)
    }
  })
})

describe('crc32 — IEEE CRC-32 (8 lowercase hex)', () => {
  it('matches the canonical CRC32 of "123456789" = 0xCBF43926', () => {
    expect(crc32(Buffer.from('123456789'))).toBe('cbf43926')
  })

  it('matches empty input = 0x00000000', () => {
    expect(crc32(new Uint8Array())).toBe('00000000')
  })
})

describe('signS3V4 — AWS Signature V4', () => {
  it('produces a standard Authorization header whose signature recomputes independently', () => {
    const sig = signS3V4({
      method: 'GET',
      host: 'upload.example.com',
      path: '/',
      query: { Action: 'ApplyImageUpload', Version: '2018-08-01' },
      payload: '',
      accessKeyId: 'AKIDTEST',
      secretAccessKey: 'SECRETTEST',
      sessionToken: 'TOKTEST',
      region: 'cn-north-1',
      service: 'imagex',
      amzDate: '20260102T030405Z',
    })

    expect(sig.headers['Authorization']).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/20260102\/cn-north-1\/imagex\/aws4_request, SignedHeaders=.+/,
    )
    expect(sig.headers['X-Amz-Date']).toBe('20260102T030405Z')
    expect(sig.headers['X-Amz-Security-Token']).toBe('TOKTEST')
    const sha = createHash('sha256').update('').digest('hex')
    expect(sig.headers['X-Amz-Content-Sha256']).toBe(sha)

    // Independently rebuild the canonical request and the signing-key chain.
    const canonicalHeaders =
      'host:upload.example.com\n' +
      `x-amz-content-sha256:${sha}\n` +
      'x-amz-date:20260102T030405Z\n' +
      'x-amz-security-token:TOKTEST\n'
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date;x-amz-security-token'
    const canonicalRequest = [
      'GET', '/', 'Action=ApplyImageUpload&Version=2018-08-01',
      canonicalHeaders, signedHeaders, sha,
    ].join('\n')
    const h = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data, 'utf8').digest()
    const kDate = h('AWS4SECRETTEST', '20260102')
    const kRegion = h(kDate, 'cn-north-1')
    const kService = h(kRegion, 'imagex')
    const kSigning = h(kService, 'aws4_request')
    const stringToSign = [
      'AWS4-HMAC-SHA256', '20260102T030405Z',
      '20260102/cn-north-1/imagex/aws4_request',
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n')
    const expected = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex')

    expect(sig.canonicalRequest).toBe(canonicalRequest)
    expect(sig.signature).toBe(expected)
    expect(sig.headers['Authorization']).toContain(`Signature=${expected}`)
  })
})

describe('uploadDoubaoImage — four-step upload', () => {
  it('runs prepare → apply → PUT → commit and returns a nested attachment', async () => {
    const fetchMock = defaultFetch()
    const attachment = await uploadDoubaoImage({ fetchImpl: fetchMock as unknown as typeof fetch }, image)

    expect(fetchMock).toHaveBeenCalledTimes(4)
    const urls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(urls[0]).toContain('prepare_upload')
    expect(urls[1]).toContain('ApplyImageUpload')
    expect(urls[2]).toContain('/upload/v1/')
    expect(urls[3]).toContain('CommitImageUpload')

    // Step 2 carries the AWS V4 Authorization; step 3 carries the apply-time Auth + CRC32.
    const applyHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>
    expect(applyHeaders['Authorization']).toContain('AWS4-HMAC-SHA256')
    const putInit = fetchMock.mock.calls[2][1]!
    expect(putInit.method).toBe('POST')
    const putHeaders = putInit.headers as Record<string, string>
    expect(putHeaders['Content-CRC32']).toBe(crc32(image))
    expect(putHeaders['Authorization']).toBe('auth-token')

    // Attachment uses the nested shape mandatory for Doubao vision models.
    expect(attachment.type).toBe('image')
    expect(attachment.upload_status).toBe(2)
    expect(attachment.identifier).toBe('oid-1')
    expect(attachment.image.uri).toBeTruthy()
    expect(attachment.image.width).toBe(2)
    expect(attachment.image.height).toBe(1)
    expect(attachment.image.format).toBe('png')
  })

  it('throws a 400 on an upstream failure at any step', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('prepare_upload')) return resp({ error: { code: 1, message: 'bad' } }, { status: 400 })
      return resp({})
    })
    try {
      await uploadDoubaoImage({ fetchImpl: fetchMock as unknown as typeof fetch }, image)
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(ImageUploadError)
      expect((error as ImageUploadError).status).toBe(400)
    }
  })

  it('passes AbortSignal through to every fetch', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
      return resp(PREPARE_BODY)
    })
    controller.abort()
    await expect(
      uploadDoubaoImage({ fetchImpl: fetchMock as unknown as typeof fetch }, image, controller.signal),
    ).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalled()
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.signal).toBe(controller.signal)
    }
  })
})
