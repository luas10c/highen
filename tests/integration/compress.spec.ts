import { describe, expect, it } from '@jest/globals'
import request from 'supertest'

import type { Stream } from 'node:stream'

import hyperin from '#/instance'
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
})
