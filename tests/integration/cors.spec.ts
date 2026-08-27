import { describe, expect, it } from '@jest/globals'
import request, { type Response } from 'supertest'

import { cors } from '#/middleware/cors'
import { hyperin } from '#/instance'

describe('CORS middleware', () => {
  it('preflight default responds with CORS headers', async () => {
    const app = hyperin()
    app.use(cors())
    app.get('/resource', () => ({ ok: true }))

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://example.com')
      .set('Access-Control-Request-Method', 'POST')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBe('*')
    expect(response.headers['access-control-allow-methods']).toContain('POST')
  })

  it('origin: true reflects origin and sends Vary and credentials', async () => {
    const app = hyperin()
    app.use(cors({ origin: true, credentials: true }))
    app.get('/resource', ({ response }) => {
      response.send('ok')
    })

    const response: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://client.test')

    expect(response.headers['access-control-allow-origin']).toBe(
      'https://client.test'
    )
    expect(response.headers['access-control-allow-credentials']).toBe('true')
    expect(response.headers.vary).toBe('Origin')
  })

  it('static origin blocks disallowed origin on simple request', async () => {
    const app = hyperin()
    app.use(cors({ origin: 'https://allowed.test' }))
    app.get('/resource', ({ response }) => {
      response.send('ok')
    })

    const response: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://blocked.test')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('reflects request origin when credentials are enabled with wildcard origin', async () => {
    const app = hyperin()
    app.use(cors({ credentials: true }))
    app.get('/resource', ({ response }) => {
      response.send('ok')
    })

    const response: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://client.test')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBe(
      'https://client.test'
    )
    expect(response.headers['access-control-allow-credentials']).toBe('true')
    expect(response.headers.vary).toBe('Origin')
  })

  it('reflects requested headers on preflight when allowedHeaders is omitted', async () => {
    const app = hyperin()
    app.use(cors())
    app.post('/resource', () => ({ ok: true }))

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://example.com')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'X-Trace-Id, Authorization')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-headers']).toBe(
      'X-Trace-Id, Authorization'
    )
    expect(response.headers.vary).toContain('Access-Control-Request-Headers')
  })

  it('supports dynamic async origin resolver', async () => {
    const app = hyperin()
    app.use(
      cors({
        origin: async (origin) => origin === 'https://allowed.test'
      })
    )
    app.get('/resource', ({ response }) => {
      response.send('ok')
    })

    const allowed: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://allowed.test')
    const blocked: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://blocked.test')

    expect(allowed.headers['access-control-allow-origin']).toBe(
      'https://allowed.test'
    )
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('RegExp origin matches matching request origin', async () => {
    const app = hyperin()
    app.use(cors({ origin: /^https:\/\/.*\.example\.com$/ }))
    app.get('/resource', ({ response }) => {
      response.send('ok')
    })

    const matching: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://app.example.com')
    const nonMatching: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://app.evil.com')

    expect(matching.headers['access-control-allow-origin']).toBe(
      'https://app.example.com'
    )
    expect(matching.headers.vary).toBe('Origin')
    expect(nonMatching.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('array origin with RegExp entry matches regex', async () => {
    const app = hyperin()
    app.use(
      cors({
        origin: ['https://exact.test', /^https:\/\/.*\.example\.com$/]
      })
    )
    app.get('/resource', ({ response }) => {
      response.send('ok')
    })

    const exact: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://exact.test')
    const regex: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://sub.example.com')
    const blocked: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://evil.com')

    expect(exact.headers['access-control-allow-origin']).toBe(
      'https://exact.test'
    )
    expect(regex.headers['access-control-allow-origin']).toBe(
      'https://sub.example.com'
    )
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('preflight blocks disallowed origin with 204', async () => {
    const app = hyperin()
    app.use(cors({ origin: 'https://allowed.test' }))
    app.post('/resource', () => ({ ok: true }))

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://blocked.test')
      .set('Access-Control-Request-Method', 'POST')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('preflight with credentials header', async () => {
    const app = hyperin()
    app.use(cors({ origin: true, credentials: true }))
    app.post('/resource', () => ({ ok: true }))

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://client.test')
      .set('Access-Control-Request-Method', 'POST')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBe(
      'https://client.test'
    )
    expect(response.headers['access-control-allow-credentials']).toBe('true')
  })

  it('preflight with maxAge', async () => {
    const app = hyperin()
    app.use(cors({ origin: '*', maxAge: 3600 }))
    app.post('/resource', () => ({ ok: true }))

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://example.com')
      .set('Access-Control-Request-Method', 'POST')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-max-age']).toBe('3600')
  })

  it('preflightContinue calls next on success', async () => {
    const app = hyperin()
    app.use(cors({ origin: '*', preflightContinue: true }))
    app.options('/resource', ({ response }) => {
      response.status(200).send('handled')
    })

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://example.com')
      .set('Access-Control-Request-Method', 'POST')

    expect(response.status).toBe(200)
    expect(response.text).toBe('handled')
  })

  it('preflightContinue calls next when origin blocked', async () => {
    const app = hyperin()
    app.use(
      cors({
        origin: 'https://allowed.test',
        preflightContinue: true
      })
    )
    app.options('/resource', ({ response }) => {
      response.status(200).send('fallback')
    })

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://blocked.test')
      .set('Access-Control-Request-Method', 'POST')

    expect(response.status).toBe(200)
    expect(response.text).toBe('fallback')
  })

  it('normal request exposes custom headers', async () => {
    const app = hyperin()
    app.use(cors({ origin: '*', exposedHeaders: ['X-Custom', 'X-Other'] }))
    app.get('/resource', ({ response }) => {
      response.send('ok')
    })

    const response: Response = await request(app)
      .get('/resource')
      .set('Origin', 'https://example.com')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-expose-headers']).toBe(
      'X-Custom, X-Other'
    )
  })

  it('returns false for unknown origin type (fallback)', async () => {
    const app = hyperin()

    app.use(cors({ origin: 123 as never }))

    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .get('/test')
      .set('Origin', 'http://example.com')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('origin: true without request origin returns wildcard', async () => {
    const app = hyperin()

    app.use(cors({ origin: true }))

    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBe('*')
  })

  it('origin: string mismatches request origin', async () => {
    const app = hyperin()

    app.use(cors({ origin: 'http://allowed.com' }))

    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .get('/test')
      .set('Origin', 'http://other.com')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('preflight reflects request headers when allowedHeaders not configured', async () => {
    const app = hyperin()

    app.use(cors({ origin: true, methods: 'GET' }))

    app.options('/test', () => 'ok')

    const response: Response = await request(app)
      .options('/test')
      .set('Origin', 'http://example.com')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'X-Custom')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-headers']).toBe('X-Custom')
    expect(response.headers['vary']).toContain('Access-Control-Request-Headers')
  })

  it('credentials: true with wildcard origin reflects request origin', async () => {
    const app = hyperin()

    app.use(cors({ origin: true, credentials: true }))

    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .get('/test')
      .set('Origin', 'http://example.com')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBe('http://example.com')
  })

  it('string origin returns false when request origin does not match', async () => {
    const app = hyperin()

    app.use(cors({ origin: 'http://allowed.com' }))

    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .get('/test')
      .set('Origin', 'http://evil.com')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('credentials with wildcard returns false when no origin header', async () => {
    const app = hyperin()

    app.use(cors({ origin: true, credentials: true }))

    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .get('/test')

    expect(response.status).toBe(200)
    expect(response.headers['access-control-allow-origin']).toBeUndefined()
    expect(response.headers['access-control-allow-credentials']).toBeUndefined()
  })

  it('preflight uses request headers when allowedHeaders is not configured', async () => {
    const app = hyperin()

    app.use(cors({ origin: 'http://example.com' }))

    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .options('/test')
      .set('Origin', 'http://example.com')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'X-Custom, Authorization')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-headers']).toBe('X-Custom, Authorization')
    expect(response.headers['vary']).toContain('Access-Control-Request-Headers')
  })

  it('preflight uses configured allowedHeaders instead of request headers', async () => {
    const app = hyperin()
    app.use(cors({ allowedHeaders: ['X-Custom', 'X-Other'] }))
    app.post('/resource', () => ({ ok: true }))

    const response: Response = await request(app)
      .options('/resource')
      .set('Origin', 'https://example.com')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'X-Different')

    expect(response.status).toBe(204)
    expect(response.headers['access-control-allow-headers']).toBe('X-Custom, X-Other')
    const vary = (response.headers.vary as string) || ''
    expect(vary).not.toContain('Access-Control-Request-Headers')
  })
})
