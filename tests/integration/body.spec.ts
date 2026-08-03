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
})
