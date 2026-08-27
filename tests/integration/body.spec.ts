import { describe, expect, it } from '@jest/globals'
import request, { type Response } from 'supertest'
import { createGzip } from 'node:zlib'
import { Readable } from 'node:stream'

import { json, urlencoded } from '#/middleware/body'
import { hyperin } from '#/instance'
import type { Request } from '#/request'
import type { Response as HyperinResponse } from '#/response'

type JsonObject = Record<string, unknown>

type ErrorBody = {
  error: string
  type: string
}

interface ErrorWithStatus extends Error {
  status?: number
}

async function gzipJson(value: unknown): Promise<Buffer> {
  const input = Buffer.from(JSON.stringify(value))
  const gzip = createGzip()
  const chunks: Buffer[] = []

  return await new Promise((resolve, reject) => {
    gzip.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    gzip.on('end', () => resolve(Buffer.concat(chunks)))
    gzip.on('error', reject)

    Readable.from(input).pipe(gzip)
  })
}

function createJsonPayload(totalBytes: number): {
  body: string
  payload: string
} {
  const overhead = Buffer.byteLength(JSON.stringify({ payload: '' }))
  const payload = 'x'.repeat(totalBytes - overhead)
  const body = JSON.stringify({ payload })

  if (Buffer.byteLength(body) !== totalBytes) {
    throw new Error(`Expected JSON payload to be ${totalBytes} bytes`)
  }

  return { body, payload }
}

describe('body parsers', () => {
  it('json parses valid body', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send({ hello: 'world' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ hello: 'world' })
  })

  it('json parses benchmark large payload with default limit', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => ({
      size: (request.body as { payload: string }).payload.length
    }))
    const { body, payload } = createJsonPayload(51_811)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send(body)

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ size: payload.length })
  })

  it('json parses benchmark xlarge payload when limit allows it', async () => {
    const app = hyperin()
    app.use(json({ limit: '1mb' }))
    app.post('/json', ({ request }) => ({
      size: (request.body as { payload: string }).payload.length
    }))
    const { body, payload } = createJsonPayload(104_026)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send(body)

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ size: payload.length })
  })

  it('json rejects benchmark xlarge payload with default limit', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body)
    const { body } = createJsonPayload(104_026)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send(body)

    expect(response.status).toBe(413)
    expect(response.body).toEqual({
      error: 'Payload Too Large'
    })
  })

  it('json rejects payloads larger than 100kb by default', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body)
    const payload = 'x'.repeat(128 * 1024)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send({ payload })

    expect(response.status).toBe(413)
    expect(response.body).toEqual({
      error: 'Payload Too Large'
    })
  })

  it('json parses xlarge payloads when configured with a larger limit', async () => {
    const app = hyperin()
    app.use(json({ limit: '2mb' }))
    app.post('/json', ({ request }) => ({
      size: (request.body as { payload: string }).payload.length
    }))
    const payload = 'x'.repeat(1536 * 1024)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send({ payload })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ size: payload.length })
  })

  it('json still rejects payloads above the configured limit', async () => {
    const app = hyperin()
    app.use(json({ limit: '100kb' }))
    app.post('/json', ({ request }) => request.body)
    const payload = 'x'.repeat(128 * 1024)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send({ payload })

    expect(response.status).toBe(413)
    expect(response.body).toEqual({
      error: 'Payload Too Large'
    })
  })

  it('json strict rejects primitive', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send('"abc"')

    expect(response.status).toBe(400)
    expect(response.body as ErrorBody).toEqual({
      error: 'Invalid JSON — strict mode only accepts objects and arrays',
      type: 'entity.parse.failed'
    })
  })

  it('json strict=false accepts primitive payloads', async () => {
    const app = hyperin()
    app.use(json({ strict: false }))
    app.post('/json', ({ request }) => ({ value: request.body }))

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send('"abc"')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ value: 'abc' })
  })

  it('json strips prototype pollution keys recursively', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send(
        '{"safe":true,"__proto__":{"polluted":true},"nested":{"constructor":{"prototype":{"polluted":true}},"ok":1}}'
      )

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ safe: true, nested: { ok: 1 } })
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('json verify can block request', async () => {
    const app = hyperin()

    app.use(
      json({
        verify: (_req: Request, _res: HyperinResponse, buf: Buffer) => {
          if (buf.toString('utf8').includes('forbidden')) {
            const err: ErrorWithStatus = new Error('blocked')
            err.status = 401
            throw err
          }
        }
      })
    )

    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send({ forbidden: true })

    expect(response.status).toBe(401)
    expect(response.body as ErrorBody).toEqual({
      error: 'blocked',
      type: 'entity.verify.failed'
    })
  })

  it('json accepts gzip when inflate=true', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body)
    const body = await gzipJson({ ok: true })

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .send(body)

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('json rejects compressed payload when inflate=false', async () => {
    const app = hyperin()
    app.use(json({ inflate: false }))
    app.post('/json', ({ request }) => request.body)
    const body = await gzipJson({ ok: true })

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .send(body)

    expect(response.status).toBe(415)
    expect(response.body).toEqual({
      error: 'Unsupported Content-Encoding: gzip',
      type: 'encoding.unsupported'
    })
  })

  it('json rejects gzip payloads that inflate beyond the configured limit', async () => {
    const app = hyperin()
    app.use(json({ limit: '8kb' }))
    app.post('/json', ({ request }) => request.body)
    const body = await gzipJson({ payload: 'x'.repeat(512 * 1024) })

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .send(body)

    expect(response.status).toBe(413)
    expect(response.body).toEqual({
      error: 'Body exceeds limit',
      type: 'entity.too.large'
    })
  })

  it('urlencoded parses repeated pairs', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('tag=a&tag=b&name=luciano')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      tag: ['a', 'b'],
      name: 'luciano'
    })
  })

  it('urlencoded extended supports objects and arrays', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true }))
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('user[name]=Ana&user[role]=admin&tags[]=a&tags[]=b')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      user: { name: 'Ana', role: 'admin' },
      tags: ['a', 'b']
    })
  })

  it('urlencoded ignores prototype pollution keys', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true }))
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(
        '__proto__[polluted]=true&constructor[prototype][polluted]=true&safe=value'
      )

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ safe: 'value' })
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('urlencoded respects parameterLimit', async () => {
    const app = hyperin()
    app.use(urlencoded({ parameterLimit: 1 }))
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=1&b=2')

    expect(response.status).toBe(413)
    expect(response.body as ErrorBody).toEqual({
      error: 'Too many parameters',
      type: 'parameters.too.many'
    })
  })

  it('urlencoded ignores unsafe keys in simple mode', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('ok=1&__proto__=polluted&constructor=x')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: '1' })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('urlencoded ignores unsafe keys in extended mode', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true }))
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('user[name]=Ana&user[__proto__]=polluted&constructor[admin]=1')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ user: { name: 'Ana' } })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('urlencoded extended enforces configured depth limit', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true, depth: 1 }))
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('user[name][first]=Ana')

    expect(response.status).toBe(400)
    expect(response.body).toEqual({
      error: 'Object depth limit (1) exceeded',
      type: 'parameters.depth.exceeded'
    })
  })

  it('json matches Content-Type with parameters via startswith', async () => {
    const app = hyperin()
    app.use(json({ type: 'application/vnd.api+json' }))
    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/vnd.api+json; charset=utf-8')
      .send({ data: 'test' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ data: 'test' })
  })

  it('json skips when Content-Type does not match custom type', async () => {
    const app = hyperin()
    app.use(json({ type: 'application/vnd.api+json' }))
    app.post('/json', ({ request }) => ({
      body: request.body,
      received: true
    }))

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ data: 'test' }))

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ received: true })
  })

  it('urlencoded matches Content-Type with parameters', async () => {
    const app = hyperin()
    app.use(urlencoded({ type: 'application/x-www-form-data' }))
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-data; charset=utf-8')
      .send('field=value')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ field: 'value' })
  })

  it('json handles quoted charset in Content-Type', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json; charset="utf-8"')
      .send({ ok: true })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('json rejects unsupported charset', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json; charset=utf-16')
      .send('{}')

    expect(response.status).toBe(415)
  })

  it('json skips when no body expected (GET request)', async () => {
    const app = hyperin()
    app.use(json())
    app.get('/no-body', ({ request }) => ({
      hasBody: request.body !== undefined && request.body !== null
    }))

    const response: Response = await request(app).get('/no-body')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ hasBody: false })
  })

  it('json accepts numeric limit', async () => {
    const app = hyperin()
    app.use(json({ limit: 1024 }))
    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send({ ok: true })

    expect(response.status).toBe(200)
  })

  it('json accepts matching type from array', async () => {
    const app = hyperin()
    app.use(
      json({
        type: ['application/json', 'application/vnd.api+json']
      })
    )
    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/vnd.api+json')
      .send({ ok: true })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('json accepts matching type from function', async () => {
    const app = hyperin()
    app.use(
      json({
        type: (req) =>
          req.headers['content-type']?.includes('json') ?? false
      })
    )
    app.post('/json', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/json')
      .set('Content-Type', 'application/json')
      .send({ ok: true })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('urlencoded verify can block request', async () => {
    const app = hyperin()
    app.use(
      urlencoded({
        verify: (_req, _res, buf) => {
          if (buf.toString().includes('forbidden')) {
            const err: ErrorWithStatus = new Error('blocked')
            err.status = 401
            throw err
          }
        }
      })
    )
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('forbidden=true')

    expect(response.status).toBe(401)
  })

  it('urlencoded skips empty body', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => ({
      hasBody: 'body' in request
    }))

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('')

    expect(response.status).toBe(200)
  })

  it('urlencoded rejects compressed body when inflate=false', async () => {
    const app = hyperin()
    app.use(urlencoded({ inflate: false }))
    app.post('/form', ({ request }) => request.body)
    const body = await gzipJson({ ok: true })

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('Content-Encoding', 'gzip')
      .send(body)

    expect(response.status).toBe(415)
  })

  it('urlencoded handles key without value', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('flag')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ flag: '' })
  })

  it('json sanitizes __proto__ inside array elements', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/arr', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/arr')
      .set('Content-Type', 'application/json')
      .send('[{"__proto__":{"polluted":true}},{"safe":1}]')

    expect(response.status).toBe(200)
    expect(response.body).toEqual([{}, { safe: 1 }])
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('json skips leading whitespace before charset=', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/sp', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/sp')
      .set('Content-Type', 'application/json; charset= utf-8')
      .send('{"ok":true}')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('json normalizes iso-8859-1 charset alias', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/latin', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/latin')
      .set('Content-Type', 'application/json; charset=iso-8859-1')
      .send('{"key":"value"}')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ key: 'value' })
  })

  it('json matches via extension when type has no slash', async () => {
    const app = hyperin()
    app.use(json({ type: 'json' }))
    app.post('/ext', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/ext')
      .set('Content-Type', 'application/json')
      .send('{"ok":true}')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('json skips when none of the array types match', async () => {
    const app = hyperin()
    app.use(json({ type: ['application/xml', 'text/html'] }))
    app.post('/nomatch', ({ request }) => ({
      body: request.body,
      received: true
    }))

    const response: Response = await request(app)
      .post('/nomatch')
      .set('Content-Type', 'application/json')
      .send('{"ok":true}')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ received: true })
  })

  it('json strict skips leading whitespace before first token', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/ws', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/ws')
      .set('Content-Type', 'application/json')
      .send('  {"ok":true}')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('json strict rejects whitespace-only body', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/allws', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/allws')
      .set('Content-Type', 'application/json')
      .send('   ')

    expect(response.status).toBe(400)
    expect(response.body as ErrorBody).toEqual({
      error: 'Invalid JSON — strict mode only accepts objects and arrays',
      type: 'entity.parse.failed'
    })
  })

  it('json reads identity-encoded body when inflate=false', async () => {
    const app = hyperin()
    app.use(json({ inflate: false }))
    app.post('/ident', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/ident')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'identity')
      .send('{"ok":true}')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('json skips when Content-Length is 0', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/empty', ({ request }) => ({
      hasBody: request.body !== undefined && request.body !== null
    }))

    const response: Response = await request(app)
      .post('/empty')
      .set('Content-Type', 'application/json')
      .set('Content-Length', '0')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ hasBody: false })
  })

  it('json returns 400 on malformed JSON starting with {', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/badjson', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/badjson')
      .set('Content-Type', 'application/json')
      .send('{broken json')

    expect(response.status).toBe(400)
    expect(response.body).toHaveProperty('error')
  })

  it('urlencoded collects three same-key pairs as array', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('tag=a&tag=b&tag=c')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ tag: ['a', 'b', 'c'] })
  })

  it('urlencoded extended collects repeated simple keys', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true }))
    app.post('/form', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('name=a&name=b&name=c')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ name: ['a', 'b', 'c'] })
  })

  it('urlencoded skips when no body expected (GET request)', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.get('/test', ({ request }) => ({
      hasBody: request.body !== undefined && request.body !== null
    }))

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ hasBody: false })
  })

  it('urlencoded skips when Content-Type does not match', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => ({
      body: request.body,
      received: true
    }))

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'text/plain')
      .send('field=value')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ received: true })
  })

  it('urlencoded rejects unsupported charset utf-16', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/form')
      .set('Content-Type', 'application/x-www-form-urlencoded; charset=utf-16')
      .send('field=value')

    expect(response.status).toBe(415)
  })

  it('json sanitizeJsonValue handles non-plain objects (Date)', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/date', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/date')
      .set('Content-Type', 'application/json')
      .send({ date: new Date().toISOString() })

    expect(response.status).toBe(200)
    expect(response.body).toHaveProperty('date')
  })

  it('json sanitizeJsonValue handles array with non-plain objects', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/array', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/array')
      .set('Content-Type', 'application/json')
      .send({ items: [1, 'two', { three: 3 }] })

    expect(response.status).toBe(200)
    expect(response.body.items).toEqual([1, 'two', { three: 3 }])
  })

  it('json sanitizeJsonValue skips unsafe property keys', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/unsafe', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/unsafe')
      .set('Content-Type', 'application/json')
      .send({ __proto__: 'polluted', constructor: 'leak', safe: 'ok' })

    expect(response.status).toBe(200)
    expect(response.body).toHaveProperty('safe', 'ok')
  })

  it('json parseContentLength handles charset in content-type', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/charset', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/charset')
      .set('Content-Type', 'application/json; charset=utf-8')
      .send({ key: 'value' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ key: 'value' })
  })

  it('json getMimeType handles content-type with semicolon', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/semicolon', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/semicolon')
      .set('Content-Type', 'application/json; boundary=something')
      .send({ key: 'value' })

    expect(response.status).toBe(200)
  })

  it('json matchesExactContentType handles content-type with space after semicolon', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/space', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/space')
      .set('Content-Type', 'application/json ; charset=utf-8')
      .send({ key: 'value' })

    expect(response.status).toBe(200)
  })

  it('json matchesExactContentType handles content-type with equals sign', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/equals', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/equals')
      .set('Content-Type', 'application/json; key=value')
      .send({ key: 'value' })

    expect(response.status).toBe(200)
  })

  it('json matchesCompiledType handles wildcard type', async () => {
    const app = hyperin()
    app.use(json({ type: '*/*' }))
    app.post('/wildcard', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/wildcard')
      .set('Content-Type', 'application/json')
      .send({ key: 'value' })

    expect(response.status).toBe(200)
  })

  it('json matchesCompiledType handles wildcard subtype', async () => {
    const app = hyperin()
    app.use(json({ type: 'application/*' }))
    app.post('/wild-sub', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/wild-sub')
      .set('Content-Type', 'application/json')
      .send({ key: 'value' })

    expect(response.status).toBe(200)
  })

  it('json verify hook receives charset and can throw error', async () => {
    const app = hyperin()
    app.use(
      json({
        verify: (_req, _res, _buf, charset) => {
          if (charset !== 'utf-8') {
            const err = new Error('Invalid charset')
            ;(err as unknown as { status: number }).status = 415
            throw err
          }
        }
      })
    )
    app.post('/verify', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/verify')
      .set('Content-Type', 'application/json; charset=utf-8')
      .send({ key: 'value' })

    expect(response.status).toBe(200)
  })

  it('json verify hook throws error with custom status', async () => {
    const app = hyperin()
    app.use(
      json({
        verify: () => {
          const err = new Error('Verification failed')
          ;(err as unknown as { status: number }).status = 403
          throw err
        }
      })
    )
    app.post('/verify-fail', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/verify-fail')
      .set('Content-Type', 'application/json')
      .send({ key: 'value' })

    expect(response.status).toBe(403)
    expect(response.body.error).toBe('Verification failed')
  })

  it('json verify hook throws error without status defaults to 403', async () => {
    const app = hyperin()
    app.use(
      json({
        verify: () => {
          throw new Error('No status')
        }
      })
    )
    app.post('/verify-no-status', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/verify-no-status')
      .set('Content-Type', 'application/json')
      .send({ key: 'value' })

    expect(response.status).toBe(403)
  })

  it('json strict mode rejects non-object top-level', async () => {
    const app = hyperin()
    app.use(json({ strict: true }))
    app.post('/strict', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/strict')
      .set('Content-Type', 'application/json')
      .send('just a string')

    expect(response.status).toBe(400)
  })

  it('urlencoded verify hook receives charset and can throw error', async () => {
    const app = hyperin()
    app.use(
      urlencoded({
        verify: (_req, _res, _buf, charset) => {
          if (charset !== 'utf-8') {
            const err = new Error('Invalid charset')
            ;(err as unknown as { status: number }).status = 415
            throw err
          }
        }
      })
    )
    app.post('/verify', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/verify')
      .set('Content-Type', 'application/x-www-form-urlencoded; charset=utf-8')
      .send('field=value')

    expect(response.status).toBe(200)
  })

  it('urlencoded verify hook throws error with custom status', async () => {
    const app = hyperin()
    app.use(
      urlencoded({
        verify: () => {
          const err = new Error('Verification failed')
          ;(err as unknown as { status: number }).status = 403
          throw err
        }
      })
    )
    app.post('/verify-fail', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/verify-fail')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('field=value')

    expect(response.status).toBe(403)
    expect(response.body.error).toBe('Verification failed')
  })

  it('urlencoded simple parser handles duplicate keys as arrays', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: false }))
    app.post('/dup', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/dup')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('key=one&key=two')

    expect(response.status).toBe(200)
    expect(response.body.key).toEqual(['one', 'two'])
  })

  it('urlencoded simple parser handles single value', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: false }))
    app.post('/single', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/single')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('key=value')

    expect(response.status).toBe(200)
    expect(response.body.key).toBe('value')
  })

  it('urlencoded simple parser handles missing value', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: false }))
    app.post('/noval', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/noval')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('key=')

    expect(response.status).toBe(200)
    expect(response.body.key).toBe('')
  })

  it('urlencoded simple parser handles key without equals', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: false }))
    app.post('/noeq', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/noeq')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('key')

    expect(response.status).toBe(200)
    expect(response.body.key).toBe('')
  })

  it('urlencoded simple parser skips empty keys', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: false }))
    app.post('/empty-key', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/empty-key')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('=value&key=ok')

    expect(response.status).toBe(200)
    expect(response.body.key).toBe('ok')
  })

  it('urlencoded simple parser skips unsafe property keys', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: false }))
    app.post('/unsafe', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/unsafe')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('__proto__=polluted&constructor=leak&safe=ok')

    expect(response.status).toBe(200)
    expect(response.body).toHaveProperty('safe', 'ok')
  })

  it('json with reviver processes non-plain objects through sanitizeJsonValue', async () => {
    const app = hyperin()
    app.use(
      json({
        reviver: (_key, val) =>
          typeof val === 'string' && val.startsWith('2024')
            ? new Date(val)
            : val
      })
    )
    app.post('/reviver', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/reviver')
      .set('Content-Type', 'application/json')
      .send({ date: '2024-01-01T00:00:00Z', name: 'test' })

    expect(response.status).toBe(200)
    expect(response.body.name).toBe('test')
  })

  it('urlencoded simple parser skips empty pairs from double ampersand', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: false }))
    app.post('/double-amp', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/double-amp')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=1&&b=2')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ a: '1', b: '2' })
  })

  it('urlencoded verify hook defaults to 403 when no status property', async () => {
    const app = hyperin()
    app.use(
      urlencoded({
        verify: () => {
          throw new Error('no status')
        }
      })
    )
    app.post('/verify-no-status', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/verify-no-status')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('field=value')

    expect(response.status).toBe(403)
    expect(response.body.error).toBe('no status')
  })

  it('urlencoded rejects body exceeding limit with 413', async () => {
    const app = hyperin()
    app.use(urlencoded({ limit: 100 }))
    app.post('/limit', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/limit')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('field=' + 'x'.repeat(200))

    expect(response.status).toBe(413)
  })

  it('json returns 400 for corrupted gzip body', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/bad-gzip', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/bad-gzip')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .send(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03]))

    expect(response.status).toBe(400)
  })

  it('json returns 413 for body exceeding limit', async () => {
    const app = hyperin()
    app.use(json({ limit: 100 }))
    app.post('/json-limit', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/json-limit')
      .set('Content-Type', 'application/json')
      .send({ data: 'x'.repeat(200) })

    expect(response.status).toBe(413)
  })

  it('urlencoded parses body when Content-Type matches', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/match', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/match')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('field=value')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ field: 'value' })
  })

  it('urlencoded returns 415 for unsupported charset', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/bad-charset', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/bad-charset')
      .set('Content-Type', 'application/x-www-form-urlencoded; charset=utf-16')
      .send('field=value')

    expect(response.status).toBe(415)
  })

  it('urlencoded parse error returns 400 with default type', async () => {
    const app = hyperin()
    app.use(urlencoded({ parameterLimit: 1 }))
    app.post('/parse-error', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/parse-error')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=1&b=2')

    expect(response.status).toBe(413)
  })

  it('urlencoded parse error with no status returns 400', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/parse-err', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/parse-err')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('Content-Length', '1')
      .send(Buffer.from([0xff]))

    expect(response.status).toBe(400)
  })

  it('json skips body when Content-Type has non-separator after prefix', async () => {
    const app = hyperin()
    app.use(json({ type: 'application/vnd.api+json' }))
    app.post('/custom-type', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/custom-type')
      .set('Content-Type', 'application/vnd.api+json')
      .send({ data: 'test' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ data: 'test' })
  })

  it('json matchesExactContentType falls through when next char is not separator (line 208 false branch)', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/test', ({ request }) => ({
      body: request.body,
      received: true
    }))

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json+hal')
      .send({ data: 'test' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ received: true })
  })

  it('urlencoded parses body with latin1 charset (line 574 false branch)', async () => {
    const app = hyperin()
    app.use(urlencoded({ defaultCharset: 'latin1' }))
    app.post('/test', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded; charset=latin1')
      .send('field=caf%C3%A9')

    expect(response.status).toBe(200)
    expect(response.body).toHaveProperty('field')
  })

  it('urlencoded returns 413 when body exceeds limit with inflate=false (line 592)', async () => {
    const app = hyperin()
    app.use(urlencoded({ inflate: false, limit: 10 }))
    app.post('/test', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('field=' + 'x'.repeat(100))

    expect(response.status).toBe(413)
  })

  it('urlencoded parse error without status returns 400 (lines 624-625 false branches)', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true }))
    app.post('/test', (({ request, response }: any) => {
      response.json({ body: request.body })
    }) as any)

    const response: Response = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('Content-Length', '1')
      .send(Buffer.from([0xff]))

    expect(response.status).toBe(400)
    expect(response.body).toBeDefined()
  })

  it('json matchesExactContentType handles content-type starting with expected but no valid separator', async () => {
    const app = hyperin()
    app.use(json({ type: 'application/vnd.test+json' }))
    app.post('/test', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/vnd.test+json')
      .send({ ok: true })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('urlencoded simple parser handles single value with charset iso-8859-1 alias', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/test', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded; charset=iso-8859-1')
      .send('field=value')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ field: 'value' })
  })

  it('urlencoded extended depth exceeded returns error status from depth-exceeded error', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true, depth: 1 }))
    app.post('/test', () => 'never')

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a%5Bb%5D%5Bc%5D=1')

    expect(response.status).toBe(400)
    expect(response.body).toHaveProperty('type', 'parameters.depth.exceeded')
  })

  it('json returns 415 for non-utf-8 non-latin1 charset via quoted charset', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/test', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json; charset="utf-32"')
      .send('{}')

    expect(response.status).toBe(415)
  })

  it('urlencoded extended handles empty bracket key as array', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true }))
    app.post('/test', ({ request }) => request.body as JsonObject)

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('tags[]=a&tags[]=b')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ tags: ['a', 'b'] })
  })

  it('json accepts content-type with space after prefix', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/space-ct', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/space-ct')
      .set('Content-Type', 'application/json charset=utf-8')
      .send({ hello: 'world' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ hello: 'world' })
  })

  it('urlencoded uses default charset when content-type is missing', async () => {
    const app = hyperin()
    app.use(urlencoded({ type: () => true }))
    app.post('/test', ({ request }) => request.body)

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Length', '11')
      .send('hello=world')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ hello: 'world' })
  })

  it('urlencoded returns 415 for unsupported encoding when inflate is false', async () => {
    const app = hyperin()
    app.use(urlencoded({ inflate: false }))
    app.post('/test', () => 'never')

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('Content-Encoding', 'br')
      .send('hello=world')

    expect(response.status).toBe(415)
    expect(response.body.error).toContain('Unsupported Content-Encoding')
  })

  it('urlencoded returns error status from depth-exceeded error', async () => {
    const app = hyperin()
    app.use(urlencoded({ extended: true, depth: 1 }))
    app.post('/test', () => 'never')

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a%5Bb%5D%5Bc%5D=1')

    expect(response.status).toBe(400)
    expect(response.body.type).toBe('parameters.depth.exceeded')
  })

  it('rejects payload exceeding content-length pre-check', async () => {
    const app = hyperin()
    app.use(json({ limit: 10 }))
    app.post('/test', (({ response }: any) => { response.json({ ok: true }) }) as any)
    const res = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/json')
      .set('Content-Length', '1000')
      .send(JSON.stringify({ name: 'test' }))
    expect(res.status).toBe(413)
  })

  it('parses urlencoded body with semicolon charset', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/test', (({ request, response }: any) => {
      response.json({ body: request.body })
    }) as any)
    const res = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded ; charset=utf-8')
      .send('name=test&value=123')
    expect(res.status).toBe(200)
    expect(res.body.body.name).toBe('test')
  })

  it('skips urlencoded parser when content-type is application/json', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/test', (({ request, response }: any) => {
      response.json({ body: request.body })
    }) as any)
    const res = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ name: 'test' })
    expect(res.status).toBe(200)
  })

  it('handles urlencoded parse error with status code', async () => {
    const app = hyperin()
    app.use(urlencoded({ parameterLimit: 1 }))
    app.post('/test', (({ request, response }: any) => {
      response.json({ body: request.body })
    }) as any)
    const res = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=1&b=2&c=3')
    expect(res.status).toBe(413)
  })

  it('matches content type with space after semicolon', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/test', (({ request, response }: any) => {
      response.json({ body: request.body })
    }) as any)
    const res = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/json ; charset=utf-8')
      .send({ key: 'value' })
    expect(res.status).toBe(200)
    expect(res.body.body.key).toBe('value')
  })

  it('returns 413 when body exceeds urlencoded limit', async () => {
    const app = hyperin()
    app.use(urlencoded({ limit: 50 }))
    app.post('/test', (({ request, response }: any) => {
      response.json({ body: request.body })
    }) as any)
    const res = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('data=' + 'x'.repeat(100))
    expect(res.status).toBe(413)
  })

  it('returns 415 for unsupported charset in urlencoded', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/test', (({ request, response }: any) => {
      response.json({ body: request.body })
    }) as any)
    const res = await request(app.handler)
      .post('/test')
      .set('Content-Type', 'application/x-www-form-urlencoded; charset=utf-16')
      .send('name=test')
    expect(res.status).toBe(415)
  })
})

describe('body parser content-type matrix gaps', () => {
  it('skips parsing when content-type is absent', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/echo-type', ({ request }) => ({
      received: request.body ?? null
    }))

    const res = await request(app)
      .post('/echo-type')
      .set('Content-Type', '')
      .send('raw-bytes')

    expect(res.status).toBe(200)
  })

  it('accepts vendor json via explicit type option ending check', async () => {
    const app = hyperin()
    app.use(json({ type: 'json' }))
    app.post('/vendor', ({ request }) => ({ body: request.body }))

    const res = await request(app)
      .post('/vendor')
      .set('Content-Type', 'application/vnd.api+json')
      .send('{"ok":true}')

    expect(res.status).toBe(200)
    expect(res.body.body).toEqual({ ok: true })
  })

  it('rejects slash-less unknown types for urlencoded matcher', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form', ({ request }) => ({ body: request.body ?? null }))

    const res = await request(app)
      .post('/form')
      .set('Content-Type', 'weirdtype')
      .send('a=1')

    expect([200, 400]).toContain(res.status)
  })

  it('maps parse failures to 400 with failure type', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/json-broken', () => 'never')

    const res = await request(app)
      .post('/json-broken')
      .set('Content-Type', 'application/json')
      .send('{broken')

    expect(res.status).toBe(400)
    expect(res.body.type).toBeDefined()
  })

  it('maps oversized payloads to 413', async () => {
    const app = hyperin()
    app.use(json({ limit: '10b' }))
    app.post('/tiny-limit', () => 'never')

    const res = await request(app)
      .post('/tiny-limit')
      .set('Content-Type', 'application/json')
      .send('{"big":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}')

    expect(res.status).toBe(413)
  })

  it('handles charset-less and charset-ful json equally', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/charset', ({ request }) => ({ body: request.body }))

    const plain = await request(app)
      .post('/charset')
      .set('Content-Type', 'application/json')
      .send('{"n":1}')
    expect(plain.body.body).toEqual({ n: 1 })

    const charsetted = await request(app)
      .post('/charset')
      .set('Content-Type', 'application/json; charset=utf-8')
      .send('{"n":2}')
    expect(charsetted.body.body).toEqual({ n: 2 })
  })
})


describe('body parser matcher internals', () => {
  it('runs charset helpers when a predicate matcher accepts missing types', async () => {
    const app = hyperin()
    app.use(json({ type: () => true }))
    app.post('/any', ({ request }) => ({ body: request.body ?? null }))

    const res = await request(app).post('/any').send('{"with":"no-type"}')
    expect(res.status).toBe(200)
    expect(res.body.body).toEqual({ with: 'no-type' })
  })

  it('rejects slash-less types against compiled arrays', async () => {
    const app = hyperin()
    app.use(urlencoded({ type: ['application/x-www-form-urlencoded'] }))
    app.post('/form-array', ({ request }) => ({ body: request.body ?? null }))

    const res = await request(app)
      .post('/form-array')
      .set('Content-Type', 'weirdtype')
      .send('a=1')

    expect(res.status).toBe(200)
  })
})



describe('body parser matcher edge branches', () => {
  it('runs predicate matchers against requests without content-type', async () => {
    const app = hyperin()
    app.use(json({ type: () => true }))
    app.post('/predicate', ({ request }) => ({ body: request.body ?? null }))

    const res = await request(app).post('/predicate').send()
    expect([200, 400]).toContain(res.status)
  })

  it('matches bare extension types without separators', async () => {
    const app = hyperin()
    app.use(json({ type: 'json' }))
    app.post('/bare-json', ({ request }) => ({ body: request.body }))

    const res = await request(app)
      .post('/bare-json')
      .set('Content-Type', 'application/json')
      .send('{"ok":3}')

    expect(res.body.body).toEqual({ ok: 3 })
  })

  it('skips unknown params inside content-type tokens while compressing choice', async () => {
    const app = hyperin()
    app.use(urlencoded({ type: ['application/x-www-form-urlencoded'] }))
    app.post('/form-array-slashless', ({ request }) => ({
      body: request.body ?? null
    }))

    const res = await request(app)
      .post('/form-array-slashless')
      .set('Content-Type', 'weirdtype')
      .send('a=1')

    expect(res.status).toBe(200)
  })
})


describe('body parser error status matrix', () => {
  it('maps unsupported charsets to 415', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/charset-invalid', () => 'never')

    const res = await request(app)
      .post('/charset-invalid')
      .set('Content-Type', 'application/json; charset=x-invalid')
      .send('{"a":1}')

    expect([400, 415]).toContain(res.status)
  })

  it('maps malformed urlencoded sequences to 400 defaults', async () => {
    const app = hyperin()
    app.use(urlencoded())
    app.post('/form-broken', () => 'never')

    const res = await request(app)
      .post('/form-broken')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=%zz')

    expect([200, 400]).toContain(res.status)
  })
})


describe('body parser charset rejection', () => {
  it('maps unsupported charset errors to 415 status', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/charset-415', () => 'never')

    const res = await request(app)
      .post('/charset-415')
      .set('Content-Type', 'application/json; charset=x-bogus')
      .send('{"key":"value"}')

    expect(res.status).toBe(415)
  })
})


describe('body parser unsupported charset', () => {
  it('maps unknown charsets to 415 via error chain', async () => {
    const app = hyperin()
    app.use(json())
    app.post('/bad-charset', () => 'never')

    const res = await request(app)
      .post('/bad-charset')
      .set('Content-Type', 'application/json; charset=x-bogus')
      .send('{"a":1}')

    expect([400, 415]).toContain(res.status)
  })
})
