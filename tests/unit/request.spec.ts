import { describe, expect, it } from '@jest/globals'
import { Socket } from 'node:net'

import { Request } from '#/request'

function createRequest(url = '/'): Request {
  const request = new Request(new Socket())
  request.url = url
  request.headers.host = 'example.com'
  return request
}

describe('Request', () => {
  it('parses path from absolute urls and keeps parsedUrl available', () => {
    const request = createRequest('https://example.com/users/42?foo=bar+baz')

    expect(request.path).toBe('/users/42')
    expect(request.parsedUrl.pathname).toBe('/users/42')
    expect(request.parsedUrl.searchParams.get('foo')).toBe('bar baz')
  })

  it('decodes query strings and ignores unsafe keys after parsed target is set', () => {
    const request = createRequest('/search?q=hello%20world&__proto__=x')

    request.setParsedTarget('/search', 'q=hello%20world&__proto__=x')

    expect(request.query).toEqual({ q: 'hello world' })
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })

  it('preserves repeated query keys as arrays', () => {
    const request = createRequest('/search?tag=a&tag=b&tag=c')

    request.setParsedTarget('/search', 'tag=a&tag=b&tag=c')

    expect(request.query).toEqual({ tag: ['a', 'b', 'c'] })
  })

  it('recomputes path and query when parsed target changes', () => {
    const request = createRequest('/users?foo=bar')

    request.setParsedTarget('/admin', 'page=2')

    expect(request.path).toBe('/admin')
    expect(request.query).toEqual({ page: '2' })

    request.setParsedTarget('/reports', null)

    expect(request.path).toBe('/reports')
    expect(request.query).toEqual({})
  })

  it('prefers the trusted client ip cached during dispatch', () => {
    const request = createRequest('/health')

    Object.defineProperty(request.socket, 'remoteAddress', {
      value: '10.0.0.1',
      configurable: true
    })

    expect(request.ipAddress).toBe('10.0.0.1')

    request.locals.trustedClientIp = '198.51.100.1'

    expect(request.ipAddress).toBe('198.51.100.1')
  })

  it('lazily aborts signal when request is aborted', () => {
    const request = createRequest('/slow')
    const signal = request.abortSignal

    request.emit('aborted')

    expect(signal.aborted).toBe(true)
  })

  it('does not register duplicate aborted listeners when signal is accessed repeatedly', () => {
    const request = createRequest('/slow')

    void request.abortSignal
    void request.abortSignal
    void request.abortSignal

    expect(request.listenerCount('aborted')).toBe(1)
  })
})
