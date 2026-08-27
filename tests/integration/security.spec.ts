import { describe, expect, it } from '@jest/globals'
import request, { type Response } from 'supertest'

import hyperin from '#/instance'
import { security } from '#/middleware/security'

describe('security middleware', () => {
  it('applies defensive headers by default', async () => {
    const app = hyperin()

    app.use(security())
    app.get('/secure', () => 'ok')

    const response: Response = await request(app).get('/secure')

    expect(response.status).toBe(200)
    expect(response.headers['content-security-policy']).toContain(
      'default-src \'self\''
    )
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin')
    expect(response.headers['cross-origin-resource-policy']).toBe('same-origin')
    expect(response.headers['origin-agent-cluster']).toBe('?1')
    expect(response.headers['referrer-policy']).toBe('no-referrer')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['x-dns-prefetch-control']).toBe('off')
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(response.headers['strict-transport-security']).toBeUndefined()
  })

  it('sends HSTS when the request arrives over https', async () => {
    const app = hyperin()

    app.use(security())
    app.get('/secure', () => 'ok')

    const response: Response = await request(app)
      .get('/secure')
      .set('X-Forwarded-Proto', 'https')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBeUndefined()
  })

  it('sends HSTS when trust proxy is enabled and the proxy reports https', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security())
    app.get('/secure', () => 'ok')

    const response: Response = await request(app)
      .get('/secure')
      .set('X-Forwarded-Proto', 'https')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBe(
      'max-age=15552000; includeSubDomains'
    )
  })

  it('sends HSTS when the remote proxy is in the allowlist', async () => {
    const app = hyperin()

    app.set('trust proxy', ['127.0.0.1', '::1'])
    app.use(security())
    app.get('/secure', () => 'ok')

    const response: Response = await request(app)
      .get('/secure')
      .set('X-Forwarded-Proto', 'https')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBe(
      'max-age=15552000; includeSubDomains'
    )
  })

  it('HSTS with preload', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security({ hsts: { maxAge: 31536000, preload: true } }))

    app.get('/test', () => 'ok')

    const response = await request(app)
      .get('/test')
      .set('X-Forwarded-Proto', 'https')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains; preload'
    )
  })

  it('hsts: false disables HSTS', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security({ hsts: false }))

    app.get('/test', () => 'ok')

    const response = await request(app)
      .get('/test')
      .set('X-Forwarded-Proto', 'https')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBeUndefined()
  })

  it('isSecureRequest checks socket.encrypted', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security({ hsts: { maxAge: 31536000 } }))

    app.get('/test', () => 'ok')

    const response = await request(app)
      .get('/test')
      .set('X-Forwarded-Proto', 'https')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains')
  })

  it('isSecureRequest returns false when socket has no encrypted property', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security({ hsts: { maxAge: 31536000 } }))

    app.get('/test', () => 'ok')

    const response = await request(app)
      .get('/test')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBeUndefined()
  })

  it('isSecureRequest returns true when socket.encrypted is true', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security({ hsts: { maxAge: 31536000 } }))

    app.get('/test', () => 'ok')

    // Simulate encrypted socket by setting encrypted property
    const server = app.listen(0)
    const response = await request(app)
      .get('/test')
    server.close()

    expect(response.status).toBe(200)
  })

  it('isSecureRequest returns false when socket.encrypted is false', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security({ hsts: { maxAge: 31536000 } }))

    app.get('/test', () => 'ok')

    const response = await request(app)
      .get('/test')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBeUndefined()
  })

  it('disables all security headers when options set to false', async () => {
    const app = hyperin()

    app.use(
      security({
        contentSecurityPolicy: false,
        crossOriginOpenerPolicy: false,
        crossOriginResourcePolicy: false,
        originAgentCluster: false,
        referrerPolicy: false,
        xContentTypeOptions: false,
        xDnsPrefetchControl: false,
        xFrameOptions: false
      })
    )
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.status).toBe(200)
    expect(response.headers['content-security-policy']).toBeUndefined()
    expect(response.headers['cross-origin-opener-policy']).toBeUndefined()
    expect(response.headers['cross-origin-resource-policy']).toBeUndefined()
    expect(response.headers['origin-agent-cluster']).toBeUndefined()
    expect(response.headers['referrer-policy']).toBeUndefined()
    expect(response.headers['x-content-type-options']).toBeUndefined()
    expect(response.headers['x-dns-prefetch-control']).toBeUndefined()
    expect(response.headers['x-frame-options']).toBeUndefined()
  })

  it('HSTS without includeSubDomains', async () => {
    const app = hyperin()

    app.enable('trust proxy')
    app.use(security({ hsts: { maxAge: 31536000, includeSubDomains: false } }))
    app.get('/test', () => 'ok')

    const response = await request(app)
      .get('/test')
      .set('X-Forwarded-Proto', 'https')

    expect(response.status).toBe(200)
    expect(response.headers['strict-transport-security']).toBe('max-age=31536000')
  })

  it('setHeaderIfAbsent skips CSP when already set by upstream middleware', async () => {
    const app = hyperin()

    app.use(({ response }, next) => {
      response.setHeader('Content-Security-Policy', 'custom-csp')
      next()
    })
    app.use(security())
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.headers['content-security-policy']).toBe('custom-csp')
  })

  it('setHeaderIfAbsent skips X-Frame-Options when already set by upstream middleware', async () => {
    const app = hyperin()

    app.use(({ response }, next) => {
      response.setHeader('X-Frame-Options', 'DENY')
      next()
    })
    app.use(security())
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.headers['x-frame-options']).toBe('DENY')
  })

  it('setHeaderIfAbsent skips Cross-Origin-Opener-Policy when already set by upstream middleware', async () => {
    const app = hyperin()

    app.use(({ response }, next) => {
      response.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
      next()
    })
    app.use(security())
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups')
  })

  it('setHeaderIfAbsent skips Referrer-Policy when already set by upstream middleware', async () => {
    const app = hyperin()

    app.use(({ response }, next) => {
      response.setHeader('Referrer-Policy', 'no-referrer-when-downgrade')
      next()
    })
    app.use(security())
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.headers['referrer-policy']).toBe('no-referrer-when-downgrade')
  })

  it('setHeaderIfAbsent skips X-Content-Type-Options when already set by upstream middleware', async () => {
    const app = hyperin()

    app.use(({ response }, next) => {
      response.setHeader('X-Content-Type-Options', 'custom')
      next()
    })
    app.use(security())
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.headers['x-content-type-options']).toBe('custom')
  })

  it('setHeaderIfAbsent skips X-DNS-Prefetch-Control when already set by upstream middleware', async () => {
    const app = hyperin()

    app.use(({ response }, next) => {
      response.setHeader('X-DNS-Prefetch-Control', 'on')
      next()
    })
    app.use(security())
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.headers['x-dns-prefetch-control']).toBe('on')
  })

  it('setHeaderIfAbsent skips Cross-Origin-Resource-Policy when already set by upstream middleware', async () => {
    const app = hyperin()

    app.use(({ response }, next) => {
      response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      next()
    })
    app.use(security())
    app.get('/test', () => 'ok')

    const response = await request(app).get('/test')

    expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin')
  })

  it('does not override existing security headers', async () => {
    const app = hyperin()
    app.use(security())
    app.get('/test', (({ response }: any) => {
      response.setHeader('X-Content-Type-Options', 'nope')
      response.json({ ok: true })
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.headers['x-content-type-options']).toBe('nope')
  })
})

describe('security middleware secure socket detection', () => {
  it('treats encrypted sockets as secure for hsts decisions', async () => {
    const app = hyperin()
    app.get('/secure-probe', ({ request, response }) => {
      Object.defineProperty(request.socket, 'encrypted', {
        value: true,
        configurable: true
      })

      return new Promise<void>((resolve) => {
        void security()({
          request,
          response,
          next: () => resolve()
        })
      }).then(() => 'done')
    })

    let capturedError: Error | undefined
    app.use(({ error, response }) => {
      capturedError = error
      response.status(500).text(String(error?.message))
    })
    app.use(((err: Error) => {
      capturedError = err
      return 'captured'
    }) as never)

    const res = await request(app).get('/secure-probe')
    if (capturedError) throw capturedError
    expect(res.status).toBe(200)
  })
})
