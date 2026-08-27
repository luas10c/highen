import { describe, expect, jest, it } from '@jest/globals'
import { Socket } from 'node:net'

import { Request } from '#/request'
import { Response } from '#/response'

function createResponse() {
  const request = new Request(new Socket())
  const response = new Response(request)
  const end = jest
    .fn<(chunk?: string | Buffer) => Response>()
    .mockReturnValue(response)

  response.end = end as typeof response.end

  return { response, end }
}

describe('Response', () => {
  it('send serializes objects as json', () => {
    const { response, end } = createResponse()

    response.send({ ok: true })

    expect(response.getHeader('Content-Type')).toBe(
      'application/json; charset=utf-8'
    )
    expect(response.getHeader('Content-Length')).toBe(
      Buffer.byteLength(JSON.stringify({ ok: true }))
    )
    expect(end).toHaveBeenCalledWith(JSON.stringify({ ok: true }))
  })

  it('text calculates utf-8 content length for non-ascii payloads', () => {
    const { response } = createResponse()

    response.text('olá')

    expect(response.getHeader('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(response.getHeader('Content-Length')).toBe(
      Buffer.byteLength('olá', 'utf8')
    )
  })

  it('cookie appends multiple set-cookie headers and clearCookie expires values', () => {
    const { response } = createResponse()

    response.cookie('session', 'abc')
    response.clearCookie('token', { httpOnly: true })

    expect(response.getHeader('Set-Cookie')).toEqual([
      'session=abc; Path=/',
      'token=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly'
    ])
  })

  it('cookie normalizes sameSite casing', () => {
    const { response } = createResponse()

    response.cookie('session', 'abc', { sameSite: 'lax' })

    expect(response.getHeader('Set-Cookie')).toBe(
      'session=abc; Path=/; SameSite=Lax'
    )
  })

  it('cookie requires secure when sameSite is none', () => {
    const { response } = createResponse()

    expect(() => {
      response.cookie('session', 'abc', { sameSite: 'None' })
    }).toThrow('SameSite=None requires Secure')
  })

  it('cookie rejects invalid domain characters', () => {
    const { response } = createResponse()

    expect(() => {
      response.cookie('session', 'abc', { domain: 'example.com;evil' })
    }).toThrow('Cookie domain contains invalid characters')
  })

  it('cookie rejects invalid path values', () => {
    const { response } = createResponse()

    expect(() => {
      response.cookie('session', 'abc', { path: 'admin' })
    }).toThrow('Cookie path must start with "/"')

    expect(() => {
      response.cookie('session', 'abc', { path: '/admin\nset-cookie' })
    }).toThrow('Cookie path contains invalid characters')
  })

  it('ignores subsequent body writes after the response was sent', () => {
    const { response, end } = createResponse()

    response.send('first')
    response.json({ ok: false })

    expect(end).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledWith('first')
    expect(response.getHeader('Content-Type')).toBe('text/plain; charset=utf-8')
  })

  it('preserves a custom content-type set with header before send', () => {
    const { response, end } = createResponse()

    response.header('Content-Type', 'image/svg+xml; charset=utf-8')
    response.send('<svg xmlns="http://www.w3.org/2000/svg"></svg>')

    expect(response.getHeader('Content-Type')).toBe(
      'image/svg+xml; charset=utf-8'
    )
    expect(end).toHaveBeenCalledWith(
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
    )
  })

  it('send(Buffer) on 204 calls end without body', () => {
    const { response, end } = createResponse()
    response.statusCode = 204

    response.send(Buffer.from('data'))

    expect(end).toHaveBeenCalled()
    expect(end).not.toHaveBeenCalledWith(Buffer.from('data'))
  })

  it('contentLength returns parsed value from string header', () => {
    const { response } = createResponse()
    response.setHeader('Content-Length', '42')

    expect(response.contentLength).toBe(42)
  })

  it('contentLength returns parsed value from number header', () => {
    const { response } = createResponse()
    response.setHeader('Content-Length', 100)

    expect(response.contentLength).toBe(100)
  })

  it('contentLength returns 0 when not set', () => {
    const { response } = createResponse()

    expect(response.contentLength).toBe(0)
  })

  it('cookie accepts valid domain', () => {
    const { response } = createResponse()

    response.cookie('session', 'abc', { domain: '.example.com' })

    expect(response.getHeader('Set-Cookie')).toBe(
      'session=abc; Path=/; Domain=.example.com'
    )
  })

  it('cookie throws for invalid sameSite value', () => {
    const { response } = createResponse()

    expect(() => {
      response.cookie('session', 'abc', {
        sameSite: 'Invalid' as 'lax'
      })
    }).toThrow('Invalid cookie sameSite value')
  })

  it('contentLength returns 0 for non-numeric string header', () => {
    const { response } = createResponse()
    response.setHeader('Content-Length', 'not-a-number')

    expect(response.contentLength).toBe(0)
  })

  it('json handles circular references gracefully', () => {
    const { response, end } = createResponse()
    const circular: Record<string, unknown> = {}
    circular.self = circular

    response.json(circular)

    expect(response.statusCode).toBe(500)
    expect(response.getHeader('Content-Type')).toBe(
      'application/json; charset=utf-8'
    )
    const body = JSON.parse(end.mock.calls[0][0] as string)
    expect(body).toEqual({
      statusCode: 500,
      message: 'Internal Server Error'
    })
  })

  it('redirect throws TypeError for empty URL', () => {
    const { response } = createResponse()

    expect(() => {
      response.redirect('')
    }).toThrow('redirect URL must not be empty')
  })

  it('redirect throws RangeError for non-3xx status code', () => {
    const { response } = createResponse()

    expect(() => {
      response.redirect('/foo', 200)
    }).toThrow('Redirect status code must be 3xx, got 200')

    expect(() => {
      response.redirect('/foo', 500)
    }).toThrow('Redirect status code must be 3xx, got 500')
  })

  it('redirect accepts valid 3xx status codes', () => {
    const { response, end } = createResponse()

    response.redirect('/new-location', 301)

    expect(response.statusCode).toBe(301)
    expect(response.getHeader('Location')).toBe('/new-location')
    expect(end).toHaveBeenCalled()
  })

  it('status throws RangeError for invalid status codes', () => {
    const { response } = createResponse()

    expect(() => response.status(99)).toThrow('Invalid status code: 99')
    expect(() => response.status(600)).toThrow('Invalid status code: 600')
    expect(() => response.status(-1)).toThrow('Invalid status code: -1')
    expect(() => response.status(NaN)).toThrow('Invalid status code: NaN')
    expect(() => response.status(1.5)).toThrow('Invalid status code: 1.5')
  })

  it('status accepts valid HTTP status codes', () => {
    const { response } = createResponse()

    response.status(200)
    expect(response.statusCode).toBe(200)

    response.status(404)
    expect(response.statusCode).toBe(404)

    response.status(500)
    expect(response.statusCode).toBe(500)
  })

  it('text() ignores writes after response was sent', () => {
    const { response, end } = createResponse()

    response.send('first')
    response.text('second')

    expect(end).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledWith('first')
  })

  it('html() ignores writes after response was sent', () => {
    const { response, end } = createResponse()

    response.send('first')
    response.html('<p>second</p>')

    expect(end).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledWith('first')
  })

  it('send() with null/undefined calls end() with no body', () => {
    const { response, end } = createResponse()

    response.send(null)

    expect(end).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledWith()
  })

  it('send() with Buffer sets application/octet-stream', () => {
    const { response, end } = createResponse()
    const buf = Buffer.from('binary data')

    response.send(buf)

    expect(response.getHeader('Content-Type')).toBe('application/octet-stream')
    expect(end).toHaveBeenCalledWith(buf)
  })

  it('cookie() accepts tuple form [name, value, options]', () => {
    const { response } = createResponse()

    response.cookie(['session', 'abc', { path: '/api', httpOnly: true }])

    expect(response.getHeader('Set-Cookie')).toBe(
      'session=abc; Path=/api; HttpOnly'
    )
  })

  it('clearCookie sets expiry to epoch', () => {
    const { response } = createResponse()

    response.clearCookie('token')

    expect(response.getHeader('Set-Cookie')).toContain('Max-Age=0')
    expect(response.getHeader('Set-Cookie')).toContain(
      'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
    )
  })

  it('send returns this when response already sent', () => {
    const { response } = createResponse()

    response.send('first')
    const result = response.send('second')

    expect(result).toBe(response)
  })

  it('appendHeaderValue handles array current value', () => {
    const { response } = createResponse()

    response.setHeader('X-Custom', 'first')
    response.appendHeader('X-Custom', 'second')
    response.appendHeader('X-Custom', 'third')

    const values = response.getHeader('X-Custom')
    expect(values).toEqual(['first', 'second', 'third'])
  })

  it('cookie with tuple input sets cookie correctly', () => {
    const { response } = createResponse()

    response.cookie(['token', 'abc123', { httpOnly: true, maxAge: 3600 }])

    expect(response.getHeader('Set-Cookie')).toContain('token=abc123')
    expect(response.getHeader('Set-Cookie')).toContain('HttpOnly')
    expect(response.getHeader('Set-Cookie')).toContain('Max-Age=3600')
  })

  it('json returns this when response already sent', () => {
    const { response } = createResponse()

    response.json({ first: true })
    const result = response.json({ second: true })

    expect(result).toBe(response)
  })

  it('text returns this when response already sent', () => {
    const { response } = createResponse()

    response.text('first')
    const result = response.text('second')

    expect(result).toBe(response)
  })

  it('html returns this when response already sent', () => {
    const { response } = createResponse()

    response.html('<p>first</p>')
    const result = response.html('<p>second</p>')

    expect(result).toBe(response)
  })

  it('cookie appends to array when 3+ set-cookie entries', () => {
    const { response } = createResponse()
    response.cookie('a', '1')
    response.cookie('b', '2')
    response.cookie('c', '3')
    const cookies = response.getHeader('Set-Cookie') as string[]
    expect(cookies).toHaveLength(3)
    expect(cookies[0]).toContain('a=1')
    expect(cookies[1]).toContain('b=2')
    expect(cookies[2]).toContain('c=3')
  })

  it('cookie with name only defaults value to empty string', () => {
    const { response } = createResponse()
    response.cookie('session')
    expect(response.getHeader('Set-Cookie')).toBe('session=; Path=/')
  })

  it('cookie with sameSite option Strict', () => {
    const { response } = createResponse()
    response.cookie('test', 'value', { sameSite: 'Strict' })
    const setCookie = response.getHeader('Set-Cookie') as string
    expect(setCookie).toContain('SameSite=Strict')
  })

  it('cookie with Lax sameSite', () => {
    const { response } = createResponse()
    response.cookie('test', 'value', { sameSite: 'Lax' })
    const setCookie = response.getHeader('Set-Cookie') as string
    expect(setCookie).toContain('SameSite=Lax')
  })
})
