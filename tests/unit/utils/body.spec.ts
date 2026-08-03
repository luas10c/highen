import { describe, expect, it } from '@jest/globals'
import { createDeflate, createBrotliCompress } from 'node:zlib'
import { Readable } from 'node:stream'

import {
  getContentEncoding,
  parseLimit,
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
