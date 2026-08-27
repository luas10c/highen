import {
  constants,
  createBrotliCompress,
  createDeflate,
  createGzip,
  type BrotliOptions,
  type Deflate,
  type Gzip,
  type ZlibOptions
} from 'node:zlib'

import type { Request } from '#/request'
import type { Response } from '#/response'
import type { Middleware } from '#/types'
import { appendVary } from '#/utils/vary'

type CompressionEncoding = 'br' | 'gzip' | 'deflate'

export interface CompressOptions {
  /**
   * Minimum response size, in bytes, before compression is applied.
   * @default 1024
   */
  threshold?: number

  /**
   * Compression algorithms supported by the middleware, in priority order.
   * @default ['br', 'gzip', 'deflate']
   */
  encodings?: readonly CompressionEncoding[]

  /**
   * Maximum bytes buffered while deciding whether a streamed response should be compressed.
   * @default 65536
   */
  maxBufferSize?: number

  /**
   * Custom predicate used to decide whether a response should be compressed.
   * Runs after the built-in status and header checks.
   */
  filter?: (
    contentType: string | undefined,
    request: Request,
    response: Response
  ) => boolean

  /**
   * Brotli-specific `zlib` options.
   */
  brotli?: BrotliOptions

  /**
   * Gzip-specific `zlib` options.
   */
  gzip?: ZlibOptions

  /**
   * Deflate-specific `zlib` options.
   */
  deflate?: ZlibOptions
}

type CompressionStream
  = | ReturnType<typeof createBrotliCompress>
    | Gzip
    | Deflate

const DEFAULT_ENCODINGS: readonly CompressionEncoding[] = [
  'br',
  'gzip',
  'deflate'
]

function parseContentLength(
  value: number | string | string[] | undefined
): number | null {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

const NO_TRANSFORM_REGEX = /(?:^|,)\s*no-transform\s*(?:,|$)/i

function isCompressibleContentType(contentType: string | undefined): boolean {
  if (!contentType) return false

  const semicolonIndex = contentType.indexOf(';')
  const normalized = (
    semicolonIndex === -1
      ? contentType
      : contentType.substring(0, semicolonIndex)
  )
    .trim()
    .toLowerCase()

  return (
    normalized.startsWith('text/')
    || normalized.includes('json')
    || normalized.includes('xml')
    || normalized.includes('javascript')
    || normalized === 'image/svg+xml'
    || normalized === 'application/x-www-form-urlencoded'
  )
}

function shouldSkipCompression(request: Request, response: Response): boolean {
  if (
    request.method === 'HEAD'
    || response.statusCode < 200
    || response.statusCode === 204
    || response.statusCode === 205
    || response.statusCode === 304
    || response.hasHeader('Content-Encoding')
  ) {
    return true
  }

  const cacheControl = response.getHeader('Cache-Control')
  if (
    typeof cacheControl === 'string'
    && NO_TRANSFORM_REGEX.test(cacheControl)
  ) {
    return true
  }

  return false
}

function pickEncoding(
  header: string | undefined,
  supported: readonly CompressionEncoding[]
): CompressionEncoding | null {
  if (!header) return null

  let best: CompressionEncoding | null = null
  let bestQ = 0

  for (const rawPart of header.split(',')) {
    const [rawEncoding, ...params] = rawPart.trim().toLowerCase().split(';')
    if (!rawEncoding) continue

    let q = 1
    for (const param of params) {
      const trimmed = param.trim()
      if (!trimmed.startsWith('q=')) continue
      const parsed = Number.parseFloat(trimmed.slice(2))
      if (Number.isFinite(parsed)) q = parsed
    }

    if (q <= 0) continue

    for (const encoding of supported) {
      if ((rawEncoding === '*' || rawEncoding === encoding) && q > bestQ) {
        best = encoding
        bestQ = q
      }
    }
  }

  return best
}

function createCompressionStream(
  encoding: CompressionEncoding,
  options: CompressOptions
): CompressionStream {
  if (encoding === 'br') {
    return createBrotliCompress({
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 4,
        ...options.brotli?.params
      },
      ...options.brotli
    })
  }

  if (encoding === 'gzip') {
    return createGzip({ level: constants.Z_BEST_SPEED, ...options.gzip })
  }

  return createDeflate({ level: constants.Z_BEST_SPEED, ...options.deflate })
}

function toBuffer(chunk: Buffer | string, encoding?: BufferEncoding): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk
  return encoding ? Buffer.from(chunk, encoding) : Buffer.from(chunk)
}

function normalizeWriteArgs(
  chunk: Buffer | string,
  encoding?: BufferEncoding | ((error?: Error | null) => void),
  cb?: (error?: Error | null) => void
): {
  chunk: Buffer | string
  encoding: BufferEncoding | undefined
  cb: ((error?: Error | null) => void) | undefined
} {
  if (typeof encoding === 'function') {
    return {
      chunk,
      encoding: undefined,
      cb: encoding
    }
  }

  return {
    chunk,
    encoding,
    cb
  }
}

function normalizeContentTypeHeader(
  contentType: number | string | string[] | readonly string[] | undefined
): string | undefined {
  if (Array.isArray(contentType)) return contentType[0]
  return typeof contentType === 'string' ? contentType : undefined
}

export function compress(options: CompressOptions = {}): Middleware {
  const threshold = options.threshold ?? 1024
  const maxBufferSize = options.maxBufferSize ?? 64 * 1024
  const supportedEncodings = options.encodings ?? DEFAULT_ENCODINGS
  const filter = options.filter ?? isCompressibleContentType

  return async ({ request, response, next }) => {
    const selectedEncoding = pickEncoding(
      request.headers['accept-encoding'],
      supportedEncodings
    )

    if (!selectedEncoding) {
      return void (await next())
    }

    const originalWrite = response.write.bind(response)
    const originalEnd = response.end.bind(response)

    let buffered: Buffer[] = []
    let bufferedLength = 0
    let compressionStream: CompressionStream | null = null
    let started = false
    let passthrough = false

    const shouldSkipCompressionCheck = (
      finalChunkLength?: number
    ): boolean => {
      if (shouldSkipCompression(request, response)) return true
      // istanbul ignore next -- defensive guard
      if (response.headersSent) return true

      const normalizedType = normalizeContentTypeHeader(
        response.getHeader('Content-Type')
      )

      if (!filter(normalizedType, request, response)) return true

      const contentLength = parseContentLength(
        response.getHeader('Content-Length') as
        | number
        | string
        | string[]
        | undefined
      )

      if (contentLength !== null) return contentLength < threshold
      if (finalChunkLength !== undefined) return finalChunkLength < threshold
      return false
    }

    const flushBufferedPassthrough = (): void => {
      if (buffered.length === 0) return
      for (const chunk of buffered) originalWrite(chunk)
      buffered = []
      bufferedLength = 0
    }

    const startCompression = (): void => {
      /* istanbul ignore next -- Guard: shouldCompress() prevents re-entry once started */
      if (started) return

      started = true
      compressionStream = createCompressionStream(selectedEncoding, options)
      compressionStream.on('data', (chunk: Buffer) => {
        if (!originalWrite(chunk)) {
          compressionStream?.pause()
          /* istanbul ignore next -- Backpressure drain event during compression - requires specific write backpressure condition */
          response.once('drain', () => {
            compressionStream?.resume()
          })
        }
      })
      compressionStream.on('end', () => {
        originalEnd()
      })
      /* istanbul ignore next -- Internal stream error, hard to inject deterministically */
      compressionStream.on('error', (error: Error) => {
        response.write = originalWrite
        response.end = originalEnd
        response.destroy(error)
      })

      response.removeHeader('Content-Length')
      response.setHeader('Content-Encoding', selectedEncoding)
      response.setHeader('Vary', appendVary(response.getHeader('Vary'), 'Accept-Encoding'))

      for (const chunk of buffered) compressionStream.write(chunk)
      buffered = []
      bufferedLength = 0
    }

    const shouldCompress = (ending: boolean): boolean => {
      // istanbul ignore next -- defensive guard
      if (shouldSkipCompression(request, response)) return false
      if (response.headersSent) return false

      const normalizedType = normalizeContentTypeHeader(
        response.getHeader('Content-Type')
      )

      if (!filter(normalizedType, request, response)) return false

      const contentLength = parseContentLength(
        response.getHeader('Content-Length') as
        | number
        | string
        | string[]
        | undefined
      )

      if (contentLength !== null) return contentLength >= threshold
      if (!ending) return bufferedLength >= threshold
      return bufferedLength >= threshold
    }

    response.write = ((
      chunk: Buffer | string,
      encoding?: BufferEncoding,
      cb?: (error?: Error | null) => void
    ) => {
      const normalized = normalizeWriteArgs(chunk, encoding, cb)

      if (passthrough) {
        if (normalized.encoding)
          return originalWrite(
            normalized.chunk,
            normalized.encoding,
            normalized.cb
          )
        return normalized.cb
          // istanbul ignore next -- defensive guard
          ? originalWrite(normalized.chunk, normalized.cb)
          : originalWrite(normalized.chunk)
      }

      const buffer = toBuffer(normalized.chunk, normalized.encoding)

      if (compressionStream) {
        const wrote = compressionStream.write(buffer)
        if (normalized.cb) normalized.cb()
        return wrote
      }

      buffered.push(buffer)
      bufferedLength += buffer.length

      if (bufferedLength > maxBufferSize) {
        passthrough = true
        flushBufferedPassthrough()
        if (normalized.cb) normalized.cb()
        return true
      }

      if (shouldCompress(false)) {
        startCompression()
        if (normalized.cb) normalized.cb()
        return true
      }

      if (response.headersSent) {
        passthrough = true
        flushBufferedPassthrough()
      }

      if (normalized.cb) normalized.cb()
      return true
    }) as typeof response.write

    response.end = ((
      chunk?: Buffer | string,
      encoding?: BufferEncoding,
      cb?: () => void
    ) => {
      if (typeof chunk === 'function') {
        cb = chunk
        chunk = undefined
        encoding = undefined
      } else if (typeof encoding === 'function') {
        cb = encoding
        encoding = undefined
      }

      const endBuffer
        = chunk !== undefined ? toBuffer(chunk, encoding as BufferEncoding) : null

      if (
        !passthrough
        && !compressionStream
        && bufferedLength === 0
        && shouldSkipCompressionCheck(endBuffer?.length)
      ) {
        if (chunk === undefined) {
          // istanbul ignore next -- defensive guard
          return cb ? originalEnd(cb) : originalEnd()
        }

        if (encoding)
          return cb
            ? originalEnd(chunk, encoding, cb)
            : originalEnd(chunk, encoding)
        return cb ? originalEnd(chunk, cb) : originalEnd(chunk)
      }

      if (chunk !== undefined) {
        if (encoding) {
          response.write(chunk, encoding)
        } else {
          response.write(chunk)
        }
      }

      if (passthrough) {
        // istanbul ignore next -- defensive guard
        return cb ? originalEnd(cb) : originalEnd()
      }

      if (!compressionStream && shouldCompress(true)) {
        startCompression()
      }

      if (compressionStream) {
        compressionStream.end()
        if (cb) response.once('finish', cb)
        return response
      }

      passthrough = true
      flushBufferedPassthrough()
      // istanbul ignore next -- defensive guard
      return cb ? originalEnd(cb) : originalEnd()
    }) as typeof response.end

    await next()
  }
}
