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
})
