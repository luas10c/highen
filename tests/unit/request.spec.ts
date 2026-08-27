import { describe, expect, it } from '@jest/globals'
import { Socket } from 'node:net'

import { Request, attachRequestMethods } from '#/request'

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

  it('is() checks content-type header', () => {
    const request = createRequest('/json')
    request.headers['content-type'] = 'application/json; charset=utf-8'

    expect(request.is('json')).toBe(true)
    expect(request.is('html')).toBe(false)
  })

  it('is() returns false when no content-type', () => {
    const request = createRequest('/empty')

    expect(request.is('json')).toBe(false)
  })

  it('abort() before abortSignal access applies reason to signal', () => {
    const request = createRequest('/slow')
    const reason = new Error('aborted early')

    request.abort(reason)
    const signal = request.abortSignal

    expect(signal.aborted).toBe(true)
  })

  it('locals can be reassigned', () => {
    const request = createRequest('/test')

    request.locals = { custom: 'value' }

    expect(request.locals).toEqual({ custom: 'value' })
  })

  it('preserves raw value when decodeURIComponent throws on malformed percent-encoding', () => {
    const request = createRequest('/bad?ok=1&bad=%E0%A4%A')

    request.setParsedTarget('/bad', 'ok=1&bad=%E0%A4%A')

    expect(request.query).toEqual({ ok: '1', bad: '%E0%A4%A' })
  })

  it('attachRequestMethods sets prototype on raw IncomingMessage', () => {
    const raw = new Request(new Socket())
    raw.url = '/attached'
    raw.headers.host = 'example.com'

    const attached = attachRequestMethods(raw)

    expect(attached).toBe(raw)
    expect(attached.path).toBe('/attached')
    expect(attached).toBeInstanceOf(Request)
  })

  it('resetParsedUrl clears cached state', () => {
    const request = createRequest('/reset?foo=bar')

    request.setParsedTarget('/reset', 'foo=bar')

    expect(request.path).toBe('/reset')
    expect(request.query).toEqual({ foo: 'bar' })

    request.resetParsedUrl()

    expect(request.path).toBe('/reset')
    expect(request.query).toEqual({})
  })

  it('path getter handles empty url', () => {
    const request = createRequest()

    request.url = ''

    expect(request.path).toBe('/')
  })

  it('path getter handles full url without path', () => {
    const request = createRequest('https://example.com')

    expect(request.path).toBe('/')
  })

  it('parsedUrl works without host header', () => {
    const request = createRequest('/no-host')

    delete request.headers.host

    expect(request.parsedUrl.hostname).toBe('localhost')
  })

  it('ipAddress returns normalized socket address', () => {
    const request = createRequest('/ip')

    Object.defineProperty(request.socket, 'remoteAddress', {
      value: '::ffff:127.0.0.1',
      writable: true
    })

    expect(request.ipAddress).toBe('127.0.0.1')
  })

  it('parseQueryString decodes + as space', () => {
    const request = createRequest('/search')

    request.setParsedTarget('/search', 'q=hello+world')

    expect(request.query).toEqual({ q: 'hello world' })
  })

  it('parseQueryString handles key without value', () => {
    const request = createRequest('/flag')

    request.setParsedTarget('/flag', 'debug')

    expect(request.query).toEqual({ debug: '' })
  })

  it('path strips hash fragment from URL', () => {
    const request = createRequest('/page#section')

    expect(request.path).toBe('/page')
  })

  it('path handles url without leading slash', () => {
    const request = createRequest('page/sub')

    expect(request.path).toBe('/page/sub')
  })

  it('ipAddress returns empty when no remote address', () => {
    const request = createRequest('/ip')

    Object.defineProperty(request.socket, 'remoteAddress', {
      value: undefined,
      writable: true
    })

    expect(request.ipAddress).toBe('')
  })

  it('parsedUrl getter recomputes after resetParsedUrl', () => {
    const request = createRequest('http://localhost:3000/test?foo=bar')

    const url1 = request.parsedUrl
    expect(url1.pathname).toBe('/test')

    request.resetParsedUrl()

    const url2 = request.parsedUrl
    expect(url2.pathname).toBe('/test')
  })

  it('path getter extracts pathname from full URL', () => {
    const request = createRequest('https://example.com/path?q=1#hash')
    expect(request.path).toBe('/path')
  })

  it('path getter returns / for empty url', () => {
    const request = createRequest('')
    expect(request.path).toBe('/')
  })

  it('path getter returns / for nullish url', () => {
    const request = createRequest(undefined as unknown as string)
    expect(request.path).toBe('/')
  })

  it('path getter adds leading / to bare path', () => {
    const request = createRequest('test')
    expect(request.path).toBe('/test')
  })

  it('path getter returns / for https URL without path', () => {
    const request = createRequest('https://example.com')
    expect(request.path).toBe('/')
  })

  it('path getter returns / for http URL without path', () => {
    const request = createRequest('http://example.com')
    expect(request.path).toBe('/')
  })

  it('path getter strips hash from URL', () => {
    const request = createRequest('/path?q=1#section')
    expect(request.path).toBe('/path')
  })

  it('parsedUrl falls back to localhost when host header missing', () => {
    const request = new Request(new Socket())
    request.url = '/test'
    expect(request.parsedUrl.hostname).toBe('localhost')
  })

  it('query parses multiple values for same key', () => {
    const request = createRequest('/search?a=1&a=2&b=3')
    request.setParsedTarget('/search', 'a=1&a=2&b=3')
    expect(request.query).toEqual({ a: ['1', '2'], b: '3' })
  })

  it('query returns empty object for path without query', () => {
    const request = createRequest('/path')
    expect(request.query).toEqual({})
  })

  it('locals getter returns default empty object', () => {
    const request = createRequest('/')
    expect(request.locals).toEqual({})
  })

  it('abortSignal getter creates and caches AbortController', () => {
    const request = createRequest('/')
    const signal1 = request.abortSignal
    const signal2 = request.abortSignal
    expect(signal1).toBe(signal2)
  })

  it('query skips double ampersand separator', () => {
    const request = createRequest('/search?')
    request.setParsedTarget('/search', 'a=1&&b=2')
    expect(request.query).toEqual({ a: '1', b: '2' })
  })

  it('query skips entry with empty key', () => {
    const request = createRequest('/search?')
    request.setParsedTarget('/search', 'a=1&=value&b=2')
    expect(request.query).toEqual({ a: '1', b: '2' })
  })

  it('parsedUrl uses / when url is undefined', () => {
    const request = new Request(new Socket())
    request.headers.host = 'example.com'
    expect(request.parsedUrl.pathname).toBe('/')
  })

  it('path returns / when url starts with query string', () => {
    const request = createRequest('?foo=bar')
    expect(request.path).toBe('/')
  })

  it('parses duplicate query params as array', () => {
    const request = createRequest('/test?')
    request.setParsedTarget('/test', 'a=1&a=2&a=3')
    expect(request.query.a).toEqual(['1', '2', '3'])
  })

  it('parses single query param as string', () => {
    const request = createRequest('/test?')
    request.setParsedTarget('/test', 'a=1')
    expect(request.query.a).toBe('1')
  })
})
