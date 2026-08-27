import { createReadStream, type Stats } from 'node:fs'
import { extname } from 'node:path'

import type { Request } from '#/request'
import type { Response } from '#/response'

export const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
  '.gz': 'application/gzip'
} as const

type ByteRange = {
  start: number
  end: number
}

function parseRangeHeader(value: string, size: number): ByteRange | null {
  if (!value.startsWith('bytes=')) return null

  const rangeValue = value.slice(6).trim()
  if (rangeValue.includes(',')) return null

  const separator = rangeValue.indexOf('-')
  if (separator === -1) return null

  const rawStart = rangeValue.slice(0, separator).trim()
  const rawEnd = rangeValue.slice(separator + 1).trim()

  if (!rawStart && !rawEnd) return null

  if (!rawStart) {
    const suffixLength = Number.parseInt(rawEnd, 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null
    if (suffixLength >= size) return { start: 0, end: size - 1 }
    return { start: size - suffixLength, end: size - 1 }
  }

  const start = Number.parseInt(rawStart, 10)
  if (!Number.isFinite(start) || start < 0 || start >= size) return null

  if (!rawEnd) {
    return { start, end: size - 1 }
  }

  const end = Number.parseInt(rawEnd, 10)
  if (!Number.isFinite(end) || end < start) return null

  return {
    start,
    end: Math.min(end, size - 1)
  }
}

export function pipeFile(
  filePath: string,
  stat: Stats,
  request: Request,
  response: Response,
  options: { maxAge: number, etag: boolean }
): void {
  const ext = extname(filePath).toLowerCase()
  const mime = mimeTypes[ext] || 'application/octet-stream'
  const lastModified = stat.mtime.toUTCString()
  const etagValue = `"${stat.size}-${stat.mtimeMs}"`

  response.setHeader('Last-Modified', lastModified)
  response.setHeader(
    'Cache-Control',
    options.maxAge ? `public, max-age=${options.maxAge}` : 'no-cache'
  )
  if (options.etag) {
    response.setHeader('ETag', etagValue)
  }

  if (options.etag) {
    const ifNoneMatch = request.headers['if-none-match']
    if (ifNoneMatch && ifNoneMatch === etagValue) {
      response.statusCode = 304
      response.end()
      return
    }
  }

  const ifModifiedSince = request.headers['if-modified-since']
  if (ifModifiedSince) {
    const since = new Date(ifModifiedSince).getTime()
    if (
      !isNaN(since)
      && Math.floor(stat.mtimeMs / 1000) <= Math.floor(since / 1000)
    ) {
      response.statusCode = 304
      response.end()
      return
    }
  }

  response.setHeader('Accept-Ranges', 'bytes')
  response.setHeader('Content-Type', mime)

  const rangeHeader = request.headers.range
  // istanbul ignore next -- defensive guard
  const rangeValue = Array.isArray(rangeHeader) ? rangeHeader[0] : rangeHeader
  const range = rangeValue ? parseRangeHeader(rangeValue, stat.size) : null

  if (rangeValue && !range) {
    response.statusCode = 416
    response.setHeader('Content-Range', `bytes */${stat.size}`)
    response.setHeader('Content-Length', '0')
    response.end()
    return
  }

  const start = range?.start ?? 0
  const end = range?.end ?? stat.size - 1
  const contentLength = end - start + 1

  response.setHeader('Content-Length', contentLength)

  if (range) {
    response.statusCode = 206
    response.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
  } else {
    response.statusCode = 200
  }

  if (request.method === 'HEAD') {
    response.end()
    return
  }

  const stream = createReadStream(filePath, range ? { start, end } : undefined)
  /* istanbul ignore next -- TOCTOU edge - file exists at check but errors on read */
  stream.on('error', () => {
    if (!response.headersSent) response.statusCode = 500
    response.end()
  })
  stream.pipe(response)
}
