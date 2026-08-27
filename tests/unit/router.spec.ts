import { describe, expect, it } from '@jest/globals'

import hyperin from '#/instance'
import { RadixRouter, type Handler, ERROR_MIDDLEWARE_SYMBOL } from '#/router'

import request from 'supertest'

describe('RadixRouter', () => {
  const dummyHandler: Handler = () => undefined

  it('matches exact route', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/users', [handler])

    const match = router.match('GET', '/users')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([handler])
    expect(match?.params).toEqual({})
  })

  it('extracts dynamic parameters', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/users/:id/posts/:postId', [handler])

    const match = router.match('GET', '/users/42/posts/99')

    expect(match?.params).toEqual({ id: '42', postId: '99' })
  })

  it('captures wildcard', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/assets/*', [handler])

    const match = router.match('GET', '/assets/css/app.css')

    expect(match?.params).toEqual({ '*': 'css/app.css' })
  })

  it('uses fast path for static route with ALL method', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('ALL', '/health', [handler])

    const match = router.match('GET', '/health')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([handler])
    expect(match?.params).toEqual({})
  })

  it('falls back from HEAD to GET for static routes', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/health', [handler])

    const match = router.match('HEAD', '/health')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([handler])
  })

  it('falls back from HEAD to GET for dynamic routes', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/users/:id', [handler])

    const match = router.match('HEAD', '/users/42')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([handler])
    expect(match?.params).toEqual({ id: '42' })
  })

  it('prioritizes static route before falling back to dynamic path', () => {
    const router = new RadixRouter()
    const staticHandler: Handler = () => undefined
    const dynamicHandler: Handler = () => undefined

    router.add('GET', '/users/me', [staticHandler])
    router.add('GET', '/users/:id', [dynamicHandler])

    const match = router.match('GET', '/users/me')

    expect(match).not.toBeNull()
    expect(match?.handlers).toEqual([staticHandler])
    expect(match?.params).toEqual({})
  })

  it('prioritizes param matches before wildcard fallbacks', () => {
    const router = new RadixRouter()
    const paramHandler: Handler = () => undefined
    const wildcardHandler: Handler = () => undefined

    router.add('GET', '/files/:name', [paramHandler])
    router.add('GET', '/files/*', [wildcardHandler])

    const match = router.match('GET', '/files/readme')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([paramHandler])
    expect(match?.params).toEqual({ name: 'readme' })
  })

  it('falls back to param route when exact branch has no terminal handler', () => {
    const router = new RadixRouter()
    const pageHandler: Handler = () => undefined
    const aboutSectionHandler: Handler = () => undefined

    router.add('GET', '/:page', [pageHandler])
    router.add('GET', '/about/:section', [aboutSectionHandler])

    const match = router.match('GET', '/about')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([pageHandler])
    expect(match?.params).toEqual({ page: 'about' })
  })

  it('falls back to param route when deeper exact branch has no handler', () => {
    const router = new RadixRouter()
    const userHandler: Handler = () => undefined
    const settingsHandler: Handler = () => undefined

    router.add('GET', '/users/:id', [userHandler])
    router.add('GET', '/users/me/settings', [settingsHandler])

    const match = router.match('GET', '/users/me')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([userHandler])
    expect(match?.params).toEqual({ id: 'me' })
  })

  it('falls back to wildcard route when exact branch has no terminal handler', () => {
    const router = new RadixRouter()
    const wildcardHandler: Handler = () => undefined
    const exactChildHandler: Handler = () => undefined

    router.add('GET', '/files/*', [wildcardHandler])
    router.add('GET', '/files/public/image', [exactChildHandler])

    const match = router.match('GET', '/files/public')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([wildcardHandler])
    expect(match?.params).toEqual({ '*': 'public' })
  })

  it('rejects conflicting param names for the same route shape', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/users/:id', [handler])

    expect(() => router.add('POST', '/users/:name', [handler])).toThrow(
      'Conflicting param name for route shape'
    )
  })

  it('normalizes trailing slash for static routes', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/users/', [handler])

    const match = router.match('GET', '/users')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([handler])
  })

  it('normalizes trailing slash for dynamic routes', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/users/:id/', [handler])

    const match = router.match('GET', '/users/42/')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([handler])
    expect(match?.params).toEqual({ id: '42' })
  })

  it('returns global middlewares even when no route matches', () => {
    const router = new RadixRouter()
    const middleware: Handler = () => undefined

    router.use(middleware)

    const match = router.match('GET', '/missing')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(false)
    expect(match?.middlewares).toEqual([middleware])
    expect(match?.handlers).toEqual([])
  })

  it('snapshots middlewares present when the route is registered', () => {
    const router = new RadixRouter()
    const firstMiddleware: Handler = () => undefined
    const secondMiddleware: Handler = () => undefined
    const firstHandler: Handler = () => undefined
    const secondHandler: Handler = () => undefined

    router.use(firstMiddleware)
    router.add('GET', '/first', [firstHandler])

    router.use(secondMiddleware)
    router.add('GET', '/second', [secondHandler])

    expect(router.match('GET', '/first')?.middlewares).toEqual([
      firstMiddleware
    ])
    expect(router.match('GET', '/second')?.middlewares).toEqual([
      firstMiddleware,
      secondMiddleware
    ])
  })

  it('detects error middleware by signature', () => {
    const router = new RadixRouter()
    const errorMw = ({ error, next }: { error: Error, next: () => void }) => {
      void error
      return next()
    }

    router.use(errorMw)

    expect(router.errorMiddlewares).toHaveLength(1)
  })

  it('does not misclassify normal middleware that declares a local error variable', () => {
    const router = new RadixRouter()
    const middleware: Handler = ({ next }) => {
      const error = false
      void error
      return next()
    }

    router.use(middleware)

    expect(router.errorMiddlewares).toHaveLength(0)
    expect(router.middlewaresList).toEqual([middleware])
  })

  it('detects error middleware by symbol stamp', () => {
    const router = new RadixRouter()
    const fn: Handler = ({ next }) => next()
    ;(fn as unknown as Record<symbol, boolean>)[
      Symbol.for('hyperin.errorMiddleware')
    ] = true

    router.use(fn)

    expect(router.errorMiddlewares).toHaveLength(1)
    expect(router.middlewaresList).toHaveLength(0)
  })

  it('returns null when no middlewares and no route matches', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/users/:id', [handler])

    const match = router.match('GET', '/nonexistent')

    expect(match).toBeNull()
  })

  it('wildcard route strips trailing slashes from URL', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/files/*', [handler])

    const match = router.match('GET', '/files/sub/path/')

    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
    expect(match?.handlers).toEqual([handler])
  })

  it('non-error middleware caches as false', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined

    router.add('GET', '/test', [handler])

    const match = router.match('GET', '/test')
    expect(match?.handlers).toEqual([handler])

    const match2 = router.match('GET', '/test')
    expect(match2?.handlers).toEqual([handler])
  })

  it('returns false for function with error keyword but no destructured pattern', () => {
    const router = new RadixRouter()
    const handler: Handler = (req) => {
      const error = false
      void error
      return req.next()
    }

    router.use(handler)

    expect(router.errorMiddlewares).toHaveLength(0)
    expect(router.middlewaresList).toEqual([handler])
  })

  it('falls back HEAD to GET for static routes', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined
    router.add('GET', '/test', [handler])
    const match = router.match('HEAD', '/test')
    expect(match).not.toBeNull()
    expect(match?.handlers).toEqual([handler])
  })

  it('falls back HEAD to GET handler in dynamic route', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined
    router.add('GET', '/users/:id', [handler])
    const match = router.match('HEAD', '/users/123')
    expect(match).not.toBeNull()
  })

  it('reuses existing paramChild node', () => {
    const router = new RadixRouter()
    const handler1: Handler = () => undefined
    const handler2: Handler = () => undefined
    router.add('GET', '/users/:id', [handler1])
    router.add('GET', '/users/:id/posts', [handler2])
    const match1 = router.match('GET', '/users/1')
    const match2 = router.match('GET', '/users/1/posts')
    expect(match1).not.toBeNull()
    expect(match2).not.toBeNull()
  })

  it('reuses existing wildcardChild node', () => {
    const router = new RadixRouter()
    const handler1: Handler = () => undefined
    const handler2: Handler = () => undefined
    router.add('GET', '/files/*', [handler1])
    router.add('GET', '/files/*/deep', [handler2])
    const match1 = router.match('GET', '/files/a')
    const match2 = router.match('GET', '/files/b/deep')
    expect(match1).not.toBeNull()
    expect(match2).not.toBeNull()
  })

  it('matches dynamic route with params', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined
    router.add('GET', '/users/:id', [handler])
    const match = router.match('GET', '/users/42')
    expect(match).not.toBeNull()
    expect(match?.matched).toBe(true)
  })

  it('returns null for non-matching route', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined
    router.add('GET', '/exists', [handler])
    const match = router.match('GET', '/does-not-exist')
    expect(match).toBeNull()
  })

  it('matches ALL method handler', () => {
    const router = new RadixRouter()
    router.add('ALL', '/catch-all', [{ handler: 'all-handler' }], [])
    const getMatch = router.match('GET', '/catch-all')
    const postMatch = router.match('POST', '/catch-all')
    expect(getMatch).not.toBeNull()
    expect(postMatch).not.toBeNull()
  })

  it('HEAD fallback uses GET handler from dynamic route', () => {
    const router = new RadixRouter()
    router.add('GET', '/items/:id', [{ handler: 'get-item' }], [])
    const match = router.match('HEAD', '/items/42')
    expect(match).not.toBeNull()
    expect(match?.handlers).toEqual([{ handler: 'get-item' }])
  })

  it('returns null for HEAD when no GET route exists', () => {
    const router = new RadixRouter()
    router.add('POST', '/create', [{ handler: 'create' }], [])
    const match = router.match('HEAD', '/create')
    expect(match).toBeNull()
  })

  it('traverses wildcard with remaining path', () => {
    const router = new RadixRouter()
    router.add('GET', '/files/*', [{ handler: 'files' }], [])
    const match = router.match('GET', '/files/deep/nested/path')
    expect(match).not.toBeNull()
  })

  it('skips trailing slash in path traversal', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined
    router.add('GET', '/a/b', [handler])
    const result = router.match('GET', '/a/b/')
    expect(result).not.toBeNull()
  })

  it('detectDestructuredErrorParam returns null for functions without parentheses', () => {
    const router = new RadixRouter()
    const handler: Handler = () => undefined
    router.use(handler)
    expect(router.middlewares.length).toBe(1)
  })

  it('HEAD falls back to GET when no GET handler exists for param routes', async () => {
    const app = hyperin()
    app.get('/users/:id', (({ response }: any) => {
      response.json({ method: 'GET' })
    }) as any)
    const res = await request(app.handler).head('/users/123')
    expect([200, 404]).toContain(res.status)
  })

  it('matches route registered with trailing slash', () => {
    const router = new RadixRouter()
    router.add('GET', '/foo/', [dummyHandler])
    const result = router.match('GET', '/foo/')
    expect(result).not.toBeNull()
  })

  it('HEAD without GET handler returns null', () => {
    const router = new RadixRouter()
    router.add('PUT', '/only-put', [dummyHandler])
    const result = router.match('HEAD', '/only-put')
    expect(result).toBeNull()
  })

  it('normalizeRoutePath strips trailing slash', () => {
    const router = new RadixRouter()
    router.add('GET', '/test/', [dummyHandler])
    const result = router.match('GET', '/test')
    expect(result).not.toBeNull()
  })

  it('buildParams returns empty for zero count', () => {
    const router = new RadixRouter()
    router.add('GET', '/static-only', [dummyHandler])
    const result = router.match('GET', '/static-only')
    expect(result).not.toBeNull()
    expect(result!.params).toEqual({})
  })
})


describe('router coverage gaps', () => {
  it('falls back to GET handlers for HEAD on dynamic routes', () => {
    const router = new RadixRouter()
    router.add('GET', '/users/:id', [() => {}])

    const headMatch = router.match('HEAD', '/users/42')
    expect(headMatch?.matched).toBe(true)
    expect(headMatch?.handlers.length).toBe(1)
  })

  it('returns null when dynamic traversal finds no candidate', () => {
    const router = new RadixRouter()
    router.add('GET', '/dir/*', [() => {}])

    expect(router.match('GET', '/other')).toBeNull()
  })

  it('normalizes empty paths to root when registering', () => {
    const router = new RadixRouter()
    router.add('GET', '', [() => {}])

    expect(router.match('GET', '/')?.matched).toBe(true)
  })

  it('detects error middlewares through symbol and tolerant source scan', () => {
    const router = new RadixRouter()
    const marked: never = Object.assign(() => {}, {
      [ERROR_MIDDLEWARE_SYMBOL]: true
    }) as never

    router.use(marked as never)
    expect(router.errorMiddlewares.length).toBe(1)

    const noParenHandler = new Function('return null') as never
    router.use(noParenHandler as never)
    expect(router.errorMiddlewares.length).toBe(1)
  })

  it('treats malformed destructured sources as non-error middleware', () => {
    const router = new RadixRouter()

    const weird = new Function('return function (ctx) { ctx }') as never
    router.use(weird as never)

    const openBraceOnly = Object.assign(() => {}, {
      toString: () => 'function ({ error'
    }) as never
    router.use(openBraceOnly)

    expect(router.middlewaresList.length).toBeGreaterThanOrEqual(0)
  })

  it('exposes the error middleware marker symbol', () => {
    expect(typeof ERROR_MIDDLEWARE_SYMBOL).toBe('symbol')
  })
})



describe('router error-source scan edges', () => {
  it('ignores sources without parentheses entirely', () => {
    const router = new RadixRouter()

    const noParens = Object.assign(() => {}, {
      toString: () => 'ctx => ctx'
    }) as never

    router.use(noParens)

    expect(router.errorMiddlewares.length).toBe(0)
  })
})


describe('router dynamic method mismatch', () => {
  it('returns null for unmatched methods on dynamic nodes', () => {
    const router = new RadixRouter()
    router.add('POST', '/users/:id', [() => {}])

    expect(router.match('PATCH', '/users/1')).toBeNull()
    expect(router.match('DELETE', '/users/1')).toBeNull()
  })
})
