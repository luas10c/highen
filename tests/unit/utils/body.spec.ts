import { describe, expect, it } from '@jest/globals'
import { createDeflate, createBrotliCompress } from 'node:zlib'
import { Readable } from 'node:stream'

import {
  getContentEncoding,
  parseLimit,
  parseSerializedBufferPayload,
  readBody,
  readDecodedBody
} from '#/utils/body'
import type { Request } from '#/request'

function createFakeRequest(
  headers: Record<string, string | string[]> = {}
): Readable & { headers: Record<string, string | string[]> } {
  const stream = new Readable({ read() {} })
  ;(stream as unknown as { headers: Record<string, string | string[]> }).headers
    = headers
  return stream as Readable & { headers: Record<string, string | string[]> }
}

async function compressDeflate(data: Buffer): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const deflater = createDeflate()
    deflater.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    deflater.on('end', () => resolve(Buffer.concat(chunks)))
    deflater.on('error', reject)
    deflater.end(data)
  })
}

async function compressBrotli(data: Buffer): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const compressor = createBrotliCompress()
    compressor.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    compressor.on('end', () => resolve(Buffer.concat(chunks)))
    compressor.on('error', reject)
    compressor.end(data)
  })
}

describe('parseLimit', () => {
  it('converts bytes, kb, mb and gb', () => {
    expect(parseLimit('10b')).toBe(10)
    expect(parseLimit('1kb')).toBe(1024)
    expect(parseLimit('2mb')).toBe(2 * 1024 * 1024)
    expect(parseLimit('1gb')).toBe(1024 * 1024 * 1024)
  })

  it('accepts decimal values', () => {
    expect(parseLimit('1.5kb')).toBe(1536)
  })

  it('uses 1mb as fallback for invalid input', () => {
    expect(parseLimit('abc')).toBe(1024 * 1024)
  })
})

describe('readBody', () => {
  it('reads body without Content-Length (chunk accumulation)', async () => {
    const stream = createFakeRequest()
    const promise = readBody(stream, 1024)

    stream.push(Buffer.from('hello'))
    stream.push(Buffer.from(' '))
    stream.push(Buffer.from('world'))
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello world')
  })

  it('rejects when chunks exceed maxBytes', async () => {
    const stream = createFakeRequest()
    const promise = readBody(stream, 5)

    stream.push(Buffer.from('hello world'))
    stream.push(null)

    await expect(promise).rejects.toMatchObject({ status: 413 })
  })

  it('preallocates buffer when content-length is within limit', async () => {
    const stream = createFakeRequest({ 'content-length': '5' })
    const promise = readBody(stream, 1024)

    stream.push(Buffer.from('hello'))
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello')
  })

  it('rejects when content-length exceeds limit', async () => {
    const stream = createFakeRequest({ 'content-length': '2048' })
    const promise = readBody(stream, 1024)

    await expect(promise).rejects.toMatchObject({ status: 413 })
  })

  it('handles array content-length header', async () => {
    const stream = createFakeRequest({ 'content-length': ['5'] })
    const promise = readBody(stream, 1024)

    stream.push(Buffer.from('hello'))
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello')
  })

  it('returns null for non-finite content-length', async () => {
    const stream = createFakeRequest({ 'content-length': 'not-a-number' })
    const promise = readBody(stream, 1024)

    stream.push(Buffer.from('hello'))
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello')
  })

  it('returns null for negative content-length', async () => {
    const stream = createFakeRequest({ 'content-length': '-1' })
    const promise = readBody(stream, 1024)

    stream.push(Buffer.from('hello'))
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello')
  })

  it('subarrays preallocated buffer when total < preallocated', async () => {
    const stream = createFakeRequest({ 'content-length': '10' })
    const promise = readBody(stream, 1024)

    stream.push(Buffer.from('hello'))
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello')
  })
})

describe('getContentEncoding', () => {
  it('returns identity when no content-encoding', () => {
    const req = createFakeRequest({}) as unknown as Request
    expect(getContentEncoding(req)).toBe('identity')
  })

  it('recognizes deflate', () => {
    const req = createFakeRequest({ 'content-encoding': 'deflate' }) as unknown as Request
    expect(getContentEncoding(req)).toBe('deflate')
  })

  it('recognizes br', () => {
    const req = createFakeRequest({ 'content-encoding': 'br' }) as unknown as Request
    expect(getContentEncoding(req)).toBe('br')
  })

  it('recognizes identity explicitly', () => {
    const req = createFakeRequest({ 'content-encoding': 'identity' }) as unknown as Request
    expect(getContentEncoding(req)).toBe('identity')
  })

  it('throws for unsupported encoding', () => {
    const req = createFakeRequest({ 'content-encoding': 'zstd' }) as unknown as Request
    expect(() => getContentEncoding(req)).toThrow('Unsupported Content-Encoding')
  })

  it('returns identity for empty content-encoding', () => {
    const req = createFakeRequest({ 'content-encoding': '' }) as unknown as Request
    expect(getContentEncoding(req)).toBe('identity')
  })

  it('recognizes x-gzip as gzip', () => {
    const req = createFakeRequest({ 'content-encoding': 'x-gzip' }) as unknown as Request
    expect(getContentEncoding(req)).toBe('gzip')
  })

  it('handles array content-encoding header', () => {
    const req = createFakeRequest({ 'content-encoding': ['gzip'] }) as unknown as Request
    expect(getContentEncoding(req)).toBe('gzip')
  })
})

describe('readDecodedBody', () => {
  it('reads identity body directly', async () => {
    const stream = createFakeRequest({ 'content-length': '5' }) as unknown as Request
    const promise = readDecodedBody(stream, 1024)

    stream.push(Buffer.from('hello'))
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello')
  })

  it('decodes deflate body', async () => {
    const payload = Buffer.from('hello deflate')
    const compressed = await compressDeflate(payload)

    const stream = createFakeRequest({
      'content-length': String(compressed.length),
      'content-encoding': 'deflate'
    }) as unknown as Request
    const promise = readDecodedBody(stream, 1024 * 1024)

    stream.push(compressed)
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello deflate')
  })

  it('decodes brotli body', async () => {
    const payload = Buffer.from('hello brotli')
    const compressed = await compressBrotli(payload)

    const stream = createFakeRequest({
      'content-length': String(compressed.length),
      'content-encoding': 'br'
    }) as unknown as Request
    const promise = readDecodedBody(stream, 1024 * 1024)

    stream.push(compressed)
    stream.push(null)

    const result = await promise
    expect(result.toString()).toBe('hello brotli')
  })

  it('rejects with status 400 when request emits aborted event', async () => {
    const stream = createFakeRequest({
      'content-length': '100'
    }) as unknown as Request & { emit: (event: string) => boolean }
    const promise = readBody(stream, 1024 * 1024)

    stream.push(Buffer.from('partial'))
    stream.emit('aborted')

    await expect(promise).rejects.toMatchObject({ status: 400 })
  })
})

describe('parseSerializedBufferPayload', () => {
  it('returns null for empty buffer', () => {
    expect(parseSerializedBufferPayload(Buffer.alloc(0))).toBeNull()
  })

  it('returns null when first byte is not 0x7b ({)', () => {
    expect(parseSerializedBufferPayload(Buffer.from('hello'))).toBeNull()
  })

  it('returns null when JSON has wrong type field', () => {
    const payload = JSON.stringify({ type: 'Array', data: [1, 2, 3] })
    expect(parseSerializedBufferPayload(Buffer.from(payload))).toBeNull()
  })

  it('returns null when data is not an array', () => {
    const payload = JSON.stringify({ type: 'Buffer', data: 'not-array' })
    expect(parseSerializedBufferPayload(Buffer.from(payload))).toBeNull()
  })

  it('returns null when data contains non-integer value', () => {
    const payload = JSON.stringify({ type: 'Buffer', data: [1.5, 2] })
    expect(parseSerializedBufferPayload(Buffer.from(payload))).toBeNull()
  })

  it('returns null when data contains negative value', () => {
    const payload = JSON.stringify({ type: 'Buffer', data: [-1, 2] })
    expect(parseSerializedBufferPayload(Buffer.from(payload))).toBeNull()
  })

  it('returns null when data contains value > 255', () => {
    const payload = JSON.stringify({ type: 'Buffer', data: [256, 2] })
    expect(parseSerializedBufferPayload(Buffer.from(payload))).toBeNull()
  })

  it('returns null when JSON is malformed', () => {
    expect(parseSerializedBufferPayload(Buffer.from('{invalid'))).toBeNull()
  })

  it('returns Buffer from valid serialized buffer payload', () => {
    const buf = Buffer.from([72, 101, 108, 108, 111])
    const payload = JSON.stringify({ type: 'Buffer', data: Array.from(buf) })
    const result = parseSerializedBufferPayload(Buffer.from(payload))
    expect(result).toEqual(buf)
  })

  it('parseLimit uses bytes when no unit specified', () => {
    expect(parseLimit('1024')).toBe(1024)
  })

  it('parseLimit uses default for unrecognized strings', () => {
    expect(parseLimit('not-a-number')).toBe(1024 * 1024)
  })

  it('readDecodedBody throws for invalid gzip data', async () => {
    const payload = Buffer.from('not-valid-gzip-data')
    const stream = createFakeRequest({
      'content-length': String(payload.length),
      'content-encoding': 'gzip'
    }) as unknown as Request
    const promise = readDecodedBody(stream, 1024 * 1024)

    stream.push(payload)
    stream.push(null)

    await expect(promise).rejects.toThrow()
  })

  it('readDecodedBody throws for invalid deflate data', async () => {
    const payload = Buffer.from('not-valid-deflate-data')
    const stream = createFakeRequest({
      'content-length': String(payload.length),
      'content-encoding': 'deflate'
    }) as unknown as Request
    const promise = readDecodedBody(stream, 1024 * 1024)

    stream.push(payload)
    stream.push(null)

    await expect(promise).rejects.toThrow()
  })

  it('readDecodedBody throws for invalid brotli data', async () => {
    const payload = Buffer.from('not-valid-brotli-data')
    const stream = createFakeRequest({
      'content-length': String(payload.length),
      'content-encoding': 'br'
    }) as unknown as Request
    const promise = readDecodedBody(stream, 1024 * 1024)

    stream.push(payload)
    stream.push(null)

    await expect(promise).rejects.toThrow()
  })

  it('readDecodedBody throws with status 400 for corrupted gzip data', async () => {
    const payload = Buffer.from([0x1f, 0x8b, 0xff, 0xff])
    const stream = createFakeRequest({
      'content-length': String(payload.length),
      'content-encoding': 'gzip'
    }) as unknown as Request
    const promise = readDecodedBody(stream, 1024 * 1024)

    stream.push(payload)
    stream.push(null)

    await expect(promise).rejects.toMatchObject({ status: 400 })
  })

  it('parses content-length with no unit suffix', () => {
    expect(parseLimit('500')).toBe(500)
  })

  it('readBody handles string chunks from decoder', async () => {
    const stream = createFakeRequest()
    const promise = readBody(stream, 1024)
    stream.push('hello')
    stream.push(null)
    const result = await promise
    expect(result.toString()).toBe('hello')
  })
})
