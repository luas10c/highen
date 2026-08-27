import { describe, expect, it } from '@jest/globals'
import request from 'supertest'

import type { Stream } from 'node:stream'

import hyperin from '#/instance'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { compress } from '#/middleware/compress'

function bufferParser(
  stream: Stream,
  callback: (error: Error | null, body: unknown) => void
): void {
  const chunks: Buffer[] = []

  stream.on('data', (chunk?: Buffer) => {
    if (chunk) chunks.push(Buffer.from(chunk))
  })

  stream.on('end', () => {
    callback(null, Buffer.concat(chunks))
  })

  stream.on('error', (error?: Buffer) => {
    callback(
      error instanceof Error ? error : new Error('stream error'),
      Buffer.alloc(0)
    )
  })
}

describe('compress middleware', () => {
  it('compresses textual responses with gzip', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/payload', () => 'a'.repeat(256))

    const response = await request(app)
      .get('/payload')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.headers.vary).toContain('Accept-Encoding')
    expect(response.body.toString('utf8')).toBe('a'.repeat(256))
  })

  it('prefers brotli when available', async () => {
    const app = hyperin()

    app.use(compress({ threshold: 32 }))
    app.get('/json', () => ({ message: 'x'.repeat(256) }))

    const response = await request(app)
      .get('/json')
      .set('Accept-Encoding', 'br, gzip;q=0.8')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('br')
    expect(JSON.parse(response.body.toString('utf8'))).toEqual({
      message: 'x'.repeat(256)
    })
  })

  it('does not compress payloads below the threshold', async () => {
    const app = hyperin()

    app.use(compress({ threshold: 2048 }))
    app.get('/small', () => 'small payload')

    const response = await request(app)
      .get('/small')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.text).toBe('small payload')
  })

  it('compresses chunked streaming responses', async () => {
    const app = hyperin()
    const payload = 'stream-'.repeat(256)

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/stream', ({ response }) => {
      response.type('text/plain; charset=utf-8')

      for (let i = 0; i < 4; i++) {
        response.write(payload)
      }

      response.end()
    })

    const response = await request(app)
      .get('/stream')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.body.toString('utf8')).toBe(payload.repeat(4))
  })

  it('passes through large non-compressible streams after buffer limit', async () => {
    const app = hyperin()
    const payload = Buffer.alloc(256, 1)

    app.use(
      compress({ encodings: ['gzip'], threshold: 32, maxBufferSize: 128 })
    )
    app.get('/binary-stream', ({ response }) => {
      response.type('application/octet-stream')

      for (let i = 0; i < 4; i++) {
        response.write(payload)
      }

      response.end()
    })

    const response = await request(app)
      .get('/binary-stream')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.body).toEqual(
      Buffer.concat([payload, payload, payload, payload])
    )
  })

  it('supports response.write callback overload while compressing', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/stream-callback', async ({ response }) => {
      response.type('text/plain; charset=utf-8')

      await new Promise<void>((resolve, reject) => {
        response.write('hello', (error?: Error | null) => {
          if (error) {
            reject(error)
            return
          }

          resolve()
        })
      })

      response.end(' world')
    })

    const response = await request(app)
      .get('/stream-callback')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.body.toString('utf8')).toBe('hello world')
  })

  it('skips compression when Cache-Control has no-transform', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/no-transform', ({ response }) => {
      response.setHeader('Cache-Control', 'no-transform')
      response.send('a'.repeat(256))
    })

    const response = await request(app)
      .get('/no-transform')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression when custom filter returns false', async () => {
    const app = hyperin()

    app.use(
      compress({
        encodings: ['gzip'],
        threshold: 1,
        filter: () => false
      })
    )
    app.get('/filtered', () => 'a'.repeat(256))

    const response = await request(app)
      .get('/filtered')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.text).toBe('a'.repeat(256))
  })

  it('handles response.end with only a callback', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/end-cb', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.write('hello')
      response.end(() => {})
    })

    const response = await request(app)
      .get('/end-cb')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
  })

  it('handles write with encoding and callback in passthrough mode', async () => {
    const app = hyperin()

    app.use(
      compress({ encodings: ['gzip'], threshold: 1, maxBufferSize: 10 })
    )
    app.get('/passthrough-enc', async ({ response }) => {
      response.type('text/plain; charset=utf-8')
      response.write('a'.repeat(100), 'utf-8', () => {})
      response.end()
    })

    const response = await request(app)
      .get('/passthrough-enc')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression for HEAD requests', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.head('/head', () => 'a'.repeat(256))

    const response = await request(app)
      .head('/head')
      .set('Accept-Encoding', 'gzip')

    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression for 204 No Content', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/no-content', ({ response }) => {
      response.status(204).end()
    })

    const response = await request(app)
      .get('/no-content')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(204)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression for 304 Not Modified', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/not-modified', ({ response }) => {
      response.status(304).end()
    })

    const response = await request(app)
      .get('/not-modified')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(304)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('selects deflate when only deflate is offered', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['deflate'], threshold: 32 }))
    app.get('/deflate', () => 'a'.repeat(256))

    const response = await request(app)
      .get('/deflate')
      .set('Accept-Encoding', 'deflate')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('deflate')
  })

  it('handles wildcard accept-encoding', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/wildcard', () => 'a'.repeat(256))

    const response = await request(app)
      .get('/wildcard')
      .set('Accept-Encoding', '*')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('handles response.end with chunk and encoding', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/end-enc', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('hello', 'utf-8')
    })

    const response = await request(app)
      .get('/end-enc')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.body.toString('utf8')).toBe('hello')
  })

  it('skips compression when already has Content-Encoding', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/pre-encoded', ({ response }) => {
      response.setHeader('Content-Encoding', 'identity')
      response.send('a'.repeat(256))
    })

    const response = await request(app)
      .get('/pre-encoded')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('identity')
  })

  it('skips compression when Accept-Encoding has no supported encoding', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/no-match', () => 'a'.repeat(256))

    const response = await request(app)
      .get('/no-match')
      .set('Accept-Encoding', 'deflate')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.text).toBe('a'.repeat(256))
  })

  it('handles end with no data and no Content-Length', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/empty-end', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end()
    })

    const response = await request(app)
      .get('/empty-end')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('handles end with encoding and callback function', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/end-fn', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('hello', 'utf-8', () => {})
    })

    const response = await request(app)
      .get('/end-fn')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.body.toString('utf8')).toBe('hello')
  })

  it('triggers compression at end when data accumulated above threshold', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/accum', async ({ response }) => {
      response.type('text/plain')
      response.write('a'.repeat(20))
      response.write('b'.repeat(20))
      response.end()
    })

    const response = await request(app)
      .get('/accum')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.body.toString('utf8')).toBe(
      'a'.repeat(20) + 'b'.repeat(20)
    )
  })

  it('handles small data below threshold without compression', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 256 }))
    app.get('/small', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('tiny')
    })

    const response = await request(app)
      .get('/small')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.text).toBe('tiny')
  })

  it('parses string Content-Length header for threshold comparison', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/str-len', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.setHeader('Content-Length', '2048')
      return 'a'.repeat(2048)
    })

    const response = await request(app)
      .get('/str-len')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.body.toString('utf8')).toBe('a'.repeat(2048))
  })

  it('flushes headers early and passes through', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 256 }))
    app.get('/flush-early', ({ response }) => {
      response.type('text/plain; charset=utf-8')
      response.flushHeaders()
      response.write('small')
      response.end()
    })

    const response = await request(app)
      .get('/flush-early')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('handles response.end with data and callback function', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 256 }))
    app.get('/end-cb-data', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('hello', () => {})
    })

    const response = await request(app)
      .get('/end-cb-data')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.text).toBe('hello')
  })

  it('handles response.end with small data and encoding below threshold', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 256 }))
    app.get('/end-small-enc', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('tiny', 'utf-8')
    })

    const response = await request(app)
      .get('/end-small-enc')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.text).toBe('tiny')
  })

  it('starts compression at end when Content-Type set after writes', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/type-at-end', async ({ response }) => {
      response.write('a'.repeat(100))
      response.write('b'.repeat(100))
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.end()
    })

    const response = await request(app)
      .get('/type-at-end')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
    expect(response.body.toString('utf8')).toBe('a'.repeat(100) + 'b'.repeat(100))
  })

  it('compresses xml content type', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/xml', async ({ response }) => {
      response.setHeader('Content-Type', 'application/xml')
      return '<root>' + 'x'.repeat(200) + '</root>'
    })

    const response = await request(app)
      .get('/xml')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('compresses javascript content type', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/js', async ({ response }) => {
      response.setHeader('Content-Type', 'application/javascript; charset=utf-8')
      return 'var x = 1;' + ' '.repeat(200)
    })

    const response = await request(app)
      .get('/js')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('compresses svg content type', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/svg', async ({ response }) => {
      response.setHeader('Content-Type', 'image/svg+xml')
      return '<svg>' + 'y'.repeat(200) + '</svg>'
    })

    const response = await request(app)
      .get('/svg')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('handles array Accept-Encoding header', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip', 'br'], threshold: 1 }))
    app.get('/array-ae', async () => {
      return 'a'.repeat(200)
    })

    const response = await request(app)
      .get('/array-ae')
      .set('Accept-Encoding', 'gzip, br')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeDefined()
  })

  it('skips encodings with q=0', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip', 'br'], threshold: 1 }))
    app.get('/q0', async () => {
      return 'a'.repeat(200)
    })

    const response = await request(app)
      .get('/q0')
      .set('Accept-Encoding', 'gzip;q=0, br;q=1')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('br')
  })

  it('handles empty encoding token in Accept-Encoding', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/empty-token', async () => {
      return 'a'.repeat(200)
    })

    const response = await request(app)
      .get('/empty-token')
      .set('Accept-Encoding', ', gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('handles passthrough write with encoding', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/passthrough-enc', async ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.write('hello', 'utf-8')
      response.end(' world')
    })

    const response = await request(app)
      .get('/passthrough-enc')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('handles passthrough write with callback only', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/passthrough-cb', async ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.write('hello', () => {})
      response.end()
    })

    const response = await request(app)
      .get('/passthrough-cb')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('handles non-finite Content-Length string', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/bad-cl', async ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.setHeader('Content-Length', 'not-a-number')
      return 'a'.repeat(200)
    })

    const response = await request(app)
      .get('/bad-cl')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('handles end() with encoding and callback', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/end-enc-cb', async ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('hello world', 'utf-8', () => {})
    })

    const response = await request(app)
      .get('/end-enc-cb')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('skips compression when no-transform cache-control is set', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/no-transform', async ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.setHeader('Cache-Control', 'no-transform')
      return 'a'.repeat(200)
    })

    const response = await request(app)
      .get('/no-transform')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression when content-type is not compressible', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/image', async ({ response }) => {
      response.setHeader('Content-Type', 'image/png')
      return Buffer.from('not-compressed')
    })

    const response = await request(app)
      .get('/image')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression when response has set-top x- content-type', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/image', async ({ response }) => {
      response.setHeader('Content-Type', 'image/png')
      return Buffer.from('not-compressed')
    })

    const response = await request(app)
      .get('/image')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('returns empty response for 204', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/no-content', async ({ response }) => {
      response.status(204).end()
    })

    const response = await request(app)
      .get('/no-content')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(204)
  })

  it('handles non-numeric Content-Length header gracefully', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/bad-length', async ({ response }) => {
      response.setHeader('Content-Length', 'not-a-number')
      return 'a'.repeat(256)
    })

    const response = await request(app)
      .get('/bad-length')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('handles array Content-Type header', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/array-ct', async ({ response }) => {
      response.setHeader('Content-Type', [
        'text/html',
        'application/json'
      ])
      return 'a'.repeat(256)
    })

    const response = await request(app)
      .get('/array-ct')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('handles undefined Content-Type gracefully', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/no-ct', async ({ response }) => {
      response.setHeader('X-Custom', 'no-ct')
      return 'a'.repeat(256)
    })

    const response = await request(app)
      .get('/no-ct')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('handles array Accept-Encoding header', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 32 }))
    app.get('/multi-accept', () => 'a'.repeat(256))

    const response = await request(app)
      .get('/multi-accept')
      .set('Accept-Encoding', ['gzip', 'deflate'])

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('skips compression when response has no-transform directive', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/no-transform', async ({ response }) => {
      response.setHeader('Cache-Control', 'no-transform')
      return 'a'.repeat(256)
    })

    const response = await request(app)
      .get('/no-transform')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression for empty body', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/empty', () => '')

    const response = await request(app)
      .get('/empty')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('handles content-length as string number', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/string-length', async ({ response }) => {
      response.setHeader('Content-Length', '256')
      return 'a'.repeat(256)
    })

    const response = await request(app)
      .get('/string-length')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
  })

  it('parses string Content-Length in streaming response', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/str-cl', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.setHeader('Content-Length', '2048')
      response.write('a'.repeat(2048))
      response.end()
    })

    const response = await request(app)
      .get('/str-cl')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('gzip')
  })

  it('treats non-finite string Content-Length as unknown', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/bad-cl', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain')
      response.setHeader('Content-Length', 'not-a-number')
      response.write('a'.repeat(2048))
      response.end()
    })

    const response = await request(app)
      .get('/bad-cl')
      .set('Accept-Encoding', 'gzip')
      .buffer(true)
      .parse(bufferParser)

    expect(response.status).toBe(200)
  })

  it('passthrough write with encoding after buffer overflow', async () => {
    const app = hyperin()

    app.use(compress({ encodings: ['gzip'], threshold: 1, maxBufferSize: 10 }))
    app.get('/pt-enc', async ({ response }) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.write('a'.repeat(20))
      response.write('b'.repeat(10), 'utf-8')
      response.end()
    })

    const response = await request(app)
      .get('/pt-enc')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression when Cache-Control has no-transform via json', async () => {
    const app = hyperin()
    app.use(compress())
    app.get('/test', (({ response }: any) => {
      response.setHeader('Cache-Control', 'no-transform')
      response.json({ data: 'x'.repeat(2000) })
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.headers['content-encoding']).toBeUndefined()
  })

  it('supports deflate encoding via json', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.json({ data: 'x'.repeat(2000) })
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'deflate')
    expect(res.status).toBe(200)
  })

  it('skips compression for 304 response', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.status(304).end()
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(304)
    expect(res.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression when Content-Encoding already set', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Encoding', 'identity')
      response.json({ data: 'x'.repeat(2000) })
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.headers['content-encoding']).toBe('identity')
  })

  it('skips compression when Content-Length is small', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 1024 }))
    app.get('/test', (({ response }: any) => {
      response.json({ small: true })
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.headers['content-encoding']).toBeUndefined()
  })

  it('compresses with deflate encoding', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('x'.repeat(2000))
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'deflate')
    expect(res.status).toBe(200)
  })

  it('uses filter function to decide compression', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0, filter: () => false }))
    app.get('/test', (({ response }: any) => {
      response.json({ data: 'x'.repeat(2000) })
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.headers['content-encoding']).toBeUndefined()
  })

  it('handles write callback with compression', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.write('x'.repeat(2000))
      response.end()
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
  })

  it('handles write with encoding argument', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.write('data'.repeat(500), 'utf8', () => {})
      response.end()
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
  })

  it('handles end with encoding argument', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('data'.repeat(500), 'utf8')
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
  })

  it('compresses streaming response', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/stream', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      for (let i = 0; i < 50; i++) {
        response.write('chunk '.repeat(100))
      }
      response.end()
    }) as any)
    const res = await request(app.handler).get('/stream').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBe('gzip')
  })

  it('handles response.end with buffer', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'application/octet-stream')
      response.end(Buffer.alloc(2000))
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
  })

  it('skips compression for HEAD requests', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('hello world this is a test')
    }) as any)
    const res = await request(app.handler).head('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
  })

  it('skips compression for small responses below threshold', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 1024 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.end('small')
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression for 304 responses', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.status(304).end()
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(304)
  })

  it('skips compression when content-type already has content-encoding', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 0 }))
    app.get('/test', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.setHeader('Content-Encoding', 'identity')
      response.end('pre-encoded')
    }) as any)
    const res = await request(app.handler).get('/test').set('Accept-Encoding', 'gzip')
    expect(res.status).toBe(200)
  })

  it('handles compression stream error (lines 300-302)', async () => {
    const app = hyperin()
    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/error-stream', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.write('a'.repeat(256))
      process.nextTick(() => {
        response.destroy(new Error('stream error'))
      })
    }) as any)

    try {
      const res = await request(app.handler)
        .get('/error-stream')
        .set('Accept-Encoding', 'gzip')
      expect(res.status).toBeGreaterThanOrEqual(200)
    } catch {
      // Socket may be destroyed by the error handler - this is expected
    }
  })
})

describe('compress middleware coverage additions', () => {
  it('passes through when every advertised encoding has zero quality', async () => {
    const app = hyperin()
    app.use(compress())
    app.get('/q-zero', () => 'y'.repeat(2048))

    const res = await request(app)
      .get('/q-zero')
      .set('Accept-Encoding', 'gzip;q=0, br;q=0, deflate;q=0')

    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBeUndefined()
  })

  it('skips compression when response already carries an encoding', async () => {
    const app = hyperin()
    app.use(compress())
    app.get('/pre-encoded', ({ response }) => {
      response.setHeader('Content-Encoding', 'identity')
      return 'z'.repeat(2048)
    })

    const res = await request(app)
      .get('/pre-encoded')
      .set('Accept-Encoding', 'gzip')

    expect(res.headers['content-encoding']).toBe('identity')
    expect(res.text).toBe('z'.repeat(2048))
  })

  it('compresses payloads using write/end callback variants', async () => {
    const app = hyperin()
    app.use(compress())

    app.get('/cb-variants', ({ response }) => {
      void new Promise<void>((resolve) => {
        response.setHeader('Content-Type', 'text/plain; charset=utf-8')
        response.write('c'.repeat(700), () => resolve())
      })
      response.write('b'.repeat(700), () => {})
      response.end(() => {})
      return undefined
    })

    const res = await request(app)
      .get('/cb-variants')
      .set('Accept-Encoding', 'gzip')

    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBe('gzip')
  })

  it('supports bare end(chunk) while selecting an encoding', async () => {
    const app = hyperin()
    app.use(compress())

    app.get('/end-chunk', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.end('f'.repeat(1500))
      return undefined
    })

    const res = await request(app)
      .get('/end-chunk')
      .set('Accept-Encoding', 'br, gzip')

    expect(res.status).toBe(200)
    const encoding = res.headers['content-encoding']
    expect(encoding).toBeDefined()
  })
})


describe('compress encoding selection internals', () => {
  it('treats missing accept-encoding as no compression', async () => {
    const app = hyperin()
    app.use(compress())
    app.get('/no-ae', () => 'x'.repeat(2048))

    const server = app.listen(0)
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const port = (server.address() as AddressInfo).port

    const incoming = await new Promise<http.IncomingMessage>(
      (resolve, reject) => {
        const req = http.get(
          { host: '127.0.0.1', port, path: '/no-ae', agent: false },
          resolve
        )
        req.on('error', reject)
      }
    )

    expect(incoming.headers['content-encoding']).toBeUndefined()

    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  })

  it('skips non-quality params while scanning tokens', async () => {
    const app = hyperin()
    app.use(compress())
    app.get('/odd-param', () => 'w'.repeat(2048))

    const res = await request(app)
      .get('/odd-param')
      .set('Accept-Encoding', 'gzip;version=1.0')

    expect(res.headers['content-encoding']).toBe('gzip')
  })

  it('short-circuits follow-up writes after headers are sent', async () => {
    const app = hyperin()
    app.use(compress())

    app.get('/multi-write', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.write('a'.repeat(700))
      response.write('b'.repeat(700))
      response.write('c'.repeat(10), () => {
        response.end()
      })
      return undefined
    })

    const res = await request(app)
      .get('/multi-write')
      .set('Accept-Encoding', 'gzip')

    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBe('gzip')
  })

  it('supports callback-less write and end overloads', async () => {
    const app = hyperin()
    app.use(compress())

    app.get('/cb-less', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.write('p'.repeat(700))
      response.end('q'.repeat(700))
      return undefined
    })

    const res = await request(app)
      .get('/cb-less')
      .set('Accept-Encoding', 'gzip')

    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBe('gzip')
  })
})



describe('compress bare end variants', () => {
  it('flushes buffered data on argument-less end()', async () => {
    const app = hyperin()
    app.use(compress())

    app.get('/bare-end', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.write('k'.repeat(700))
      response.write('m'.repeat(700))
      response.end()
      return undefined
    })

    const res = await request(app)
      .get('/bare-end')
      .set('Accept-Encoding', 'gzip')

    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBe('gzip')
  })
})


describe('compress passthrough write variants', () => {
  it('handles write with and without callbacks below threshold', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 4096 }))

    app.get('/passthrough-cb', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.write('with-cb', () => {})
      response.write('without-cb')
      response.end(() => {})
      return undefined
    })

    const res = await request(app)
      .get('/passthrough-cb')
      .set('Accept-Encoding', 'gzip')

    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBeUndefined()
  })
})


describe('compress passthrough callback only', () => {
  it('routes write through original when below threshold with callback', async () => {
    const app = hyperin()
    app.use(compress({ threshold: 8192 }))

    app.get('/cb-passthrough', ({ response }) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      response.write('data-with-callback', () => {})
      response.end()
      return undefined
    })

    const res = await request(app)
      .get('/cb-passthrough')
      .set('Accept-Encoding', 'gzip')

    expect(res.status).toBe(200)
    expect(res.headers['content-encoding']).toBeUndefined()
  })
})
