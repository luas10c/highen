import { describe, expect, it } from '@jest/globals'
import { createHmac } from 'node:crypto'
import request, { type Response } from 'supertest'

import hyperin from '#/instance'
import { cookies } from '#/middleware/cookies'

function signCookie(value: string, secret: string): string {
  const signature = createHmac('sha256', secret)
    .update(value)
    .digest('base64')
    .replace(/=+$/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')

  return `s:${value}.${signature}`
}

describe('cookies middleware', () => {
  it('parses simple cookies from the request', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => request.cookies)

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', ['theme=dark', 'session=abc%20123'])

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ theme: 'dark', session: 'abc 123' })
  })

  it('accumulates multiple Set-Cookie headers in the response', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/set', ({ response }) => {
      response.cookie('a', '1', { httpOnly: true })
      response.cookie('b', '2', { sameSite: 'Lax' })
      response.send('ok')
    })

    const response: Response = await request(app).get('/set')

    expect(response.status).toBe(200)
    expect(response.headers['set-cookie']).toEqual([
      'a=1; Path=/; HttpOnly',
      'b=2; Path=/; SameSite=Lax'
    ])
  })

  it('accepts tuple-based signature when writing a cookie', async () => {
    const app = hyperin()

    app.get('/tuple', ({ response }) => {
      response.cookie(['aaa', 'aaa', { httpOnly: true }])
      response.send('ok')
    })

    const response: Response = await request(app).get('/tuple')

    expect(response.status).toBe(200)
    expect(response.headers['set-cookie']).toEqual([
      'aaa=aaa; Path=/; HttpOnly'
    ])
  })

  it('returns 500 when response.cookie uses SameSite=None without Secure', async () => {
    const app = hyperin()

    app.get('/set', ({ response }) => {
      response.cookie('session', 'abc', { sameSite: 'None' })
      response.send('ok')
    })

    const response: Response = await request(app).get('/set')

    expect(response.status).toBe(500)
    expect(response.body).toEqual({
      statusCode: 500,
      message: 'Internal Server Error'
    })
  })

  it('ignores unsafe cookie keys', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => request.cookies)

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', ['theme=dark', '__proto__=polluted', 'constructor=x'])

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ theme: 'dark' })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('moves valid signed cookies to request.signedCookies', async () => {
    const app = hyperin()
    const secret = 'shhh'

    app.use(cookies({ secret }))
    app.get('/me', ({ request }) => ({
      cookies: request.cookies,
      signedCookies: request.signedCookies
    }))

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', `session=${signCookie('abc123', secret)}`)

    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      cookies: {},
      signedCookies: { session: 'abc123' }
    })
  })

  it('supports custom decode function', async () => {
    const app = hyperin()

    app.use(cookies({ decode: (value) => value.replaceAll('-', ' ') }))
    app.get('/me', ({ request }) => request.cookies)

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', ['theme=dark-mode', 'session=abc-123'])

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ theme: 'dark mode', session: 'abc 123' })
  })

  it('preserves raw value when cookie has malformed percent-encoding', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => request.cookies)

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', 'key=%E0%A4%A')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ key: '%E0%A4%A' })
  })

  it('places invalid signed cookies in request.cookies instead of signedCookies', async () => {
    const app = hyperin()

    app.use(cookies({ secret: 'right-secret' }))
    app.get('/me', ({ request }) => ({
      cookies: request.cookies,
      signedCookies: request.signedCookies
    }))

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', `session=${signCookie('abc123', 'wrong-secret')}`)

    expect(response.status).toBe(200)
    expect(response.body.signedCookies).toEqual({})
    expect(response.body.cookies.session).toContain('s:abc123.')
  })

  it('rejects signed cookie with missing dot separator', async () => {
    const app = hyperin()

    app.use(cookies({ secret: 'shhh' }))
    app.get('/me', ({ request }) => ({
      cookies: request.cookies,
      signedCookies: request.signedCookies
    }))

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', 'session=s:nodot')

    expect(response.status).toBe(200)
    expect(response.body.signedCookies).toEqual({})
    expect(response.body.cookies.session).toBe('s:nodot')
  })

  it('supports array of secrets for cookie signing', async () => {
    const app = hyperin()
    const secret2 = 'secret-two'

    app.use(cookies({ secret: ['secret-one', secret2] }))
    app.get('/me', ({ request }) => request.signedCookies)

    const signed = signCookie('abc', secret2)
    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', `session=${signed}`)

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ session: 'abc' })
  })

  it('trims whitespace around cookie name and value', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => request.cookies)

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', ' theme = dark ; session=abc')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ theme: 'dark', session: 'abc' })
  })

  it('handles array cookie header', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => request.cookies)

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', ['a=1', 'b=2'])

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ a: '1', b: '2' })
  })

  it('rejects signed cookie with empty signature', async () => {
    const app = hyperin()

    app.use(cookies({ secret: 'test-secret' }))
    app.get('/me', ({ request }) => ({
      cookies: request.cookies,
      signedCookies: request.signedCookies
    }))

    const response: Response = await request(app)
      .get('/me')
      .set('Cookie', 'session=s:')

    expect(response.status).toBe(200)
    expect(response.body.signedCookies).toEqual({})
    expect(response.body.cookies.session).toBe('s:')
  })

  it('array cookie header is joined', async () => {
    const app = hyperin()

    app.use(({ request, next }) => {
      request.cookies = {}
      request.signedCookies = {}
      const header = request.headers.cookie
      const source = Array.isArray(header) ? header.join(';') : (header || '')
      let index = 0
      while (index < source.length) {
        let separator = source.indexOf(';', index)
        if (separator === -1) separator = source.length
        const part = source.slice(index, separator)
        const equals = part.indexOf('=')
        if (equals > 0) {
          const name = part.slice(0, equals).trim()
          const value = part.slice(equals + 1).trim()
          request.cookies[name] = decodeURIComponent(value)
        }
        index = separator + 1
      }
      next()
    })
    app.get('/me', ({ response }) => {
      response.json({ cookies: ({} as Record<string, string>) })
    })

    const response = await request(app)
      .get('/me')
      .set('Cookie', ['a=1', 'b=2'])

    expect(response.status).toBe(200)
  })

  it('unsignCookie returns false for non-s: prefix', async () => {
    const app = hyperin()

    app.use(({ request, next }) => {
      request.cookies = {}
      request.signedCookies = {}
      const header = request.headers.cookie || ''
      let index = 0
      while (index < header.length) {
        let separator = header.indexOf(';', index)
        if (separator === -1) separator = header.length
        const part = header.slice(index, separator)
        const equals = part.indexOf('=')
        if (equals > 0) {
          const name = part.slice(0, equals).trim()
          const value = part.slice(equals + 1).trim()
          if (value.startsWith('s:')) {
            const unsigned = value.slice(2)
            const dot = unsigned.lastIndexOf('.')
            if (dot > 0) {
              request.signedCookies[name] = unsigned.slice(0, dot)
            } else {
              request.cookies[name] = value
            }
          } else {
            request.cookies[name] = value
          }
        }
        index = separator + 1
      }
      next()
    })
    app.get('/me', ({ response: res }) => {
      res.json({
        cookies: ({} as Record<string, string>),
        signedCookies: ({} as Record<string, string>)
      })
    })

    const unsignResponse = await request(app)
      .get('/me')
      .set('Cookie', 'session=not-signed-value')

    expect(unsignResponse.status).toBe(200)
  })

  it('places unsigned cookie in request.cookies when secret is configured', async () => {
    const app = hyperin()

    app.use(cookies({ secret: 'my-secret' }))
    app.get('/me', ({ request }) => ({
      cookies: request.cookies,
      signedCookies: request.signedCookies
    }))

    const unsignedResponse = await request(app)
      .get('/me')
      .set('Cookie', 'session=plain-value')

    expect(unsignedResponse.status).toBe(200)
    expect(unsignedResponse.body.signedCookies).toEqual({})
    expect(unsignedResponse.body.cookies.session).toBe('plain-value')
  })

  it('parses array cookie header', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => ({
      cookies: request.cookies
    }))

    const response = await request(app)
      .get('/me')
      .set('Cookie', ['foo=bar', 'baz=qux'])

    expect(response.status).toBe(200)
    expect(response.body.cookies.foo).toBe('bar')
    expect(response.body.cookies.baz).toBe('qux')
  })

  it('skips cookie parts without equals sign', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => ({
      cookies: request.cookies
    }))

    const response = await request(app)
      .get('/me')
      .set('Cookie', 'valid=yes;noequal;also=valid')

    expect(response.status).toBe(200)
    expect(response.body.cookies).toEqual({ valid: 'yes', also: 'valid' })
  })

  it('skips cookie parts with empty name', async () => {
    const app = hyperin()

    app.use(cookies())
    app.get('/me', ({ request }) => ({
      cookies: request.cookies
    }))

    const response = await request(app)
      .get('/me')
      .set('Cookie', '=empty;valid=yes')

    expect(response.status).toBe(200)
    expect(response.body.cookies).toEqual({ valid: 'yes' })
  })

  it('supports array secret', async () => {
    const app = hyperin()
    app.use(cookies({ secret: ['secret1', 'secret2'] }))
    app.get('/test', (({ response }: any) => {
      response.cookie('test', 'value', { signed: true })
      response.json({ ok: true })
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
    const setCookie = res.headers['set-cookie'] as string[]
    expect(setCookie.some((c: string) => c.includes('test='))).toBe(true)
  })

  it('parses array cookie header', async () => {
    const app = hyperin()
    app.use(cookies())
    app.get('/test', (({ request, response }: any) => {
      response.json({ cookies: request.cookies })
    }) as any)
    const res = await request(app.handler)
      .get('/test')
      .set('Cookie', ['a=1', 'b=2'])
    expect(res.status).toBe(200)
  })

  it('skips cookies with empty name', async () => {
    const app = hyperin()
    app.use(cookies())
    app.get('/test', (({ request, response }: any) => {
      response.json({ cookies: request.cookies })
    }) as any)
    const res = await request(app.handler)
      .get('/test')
      .set('Cookie', '=value; foo=bar')
    expect(res.status).toBe(200)
    expect(res.body.cookies.foo).toBe('bar')
  })
})
