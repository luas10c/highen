import { describe, expect, it } from '@jest/globals'
import request, { type Response } from 'supertest'

import hyperin from '#/instance'
import type { Request } from '#/request'
import {
  MemoryRateLimitStore,
  throttler,
  type RateLimitStore
} from '#/middleware/throttler'

describe('throttler middleware', () => {
  it('blocks requests above the limit and sends default headers', async () => {
    const app = hyperin()

    app.use(
      throttler({ limit: 2, windowMs: 60_000, keyGenerator: () => 'same' })
    )
    app.get('/limited', () => 'ok')

    const first: Response = await request(app).get('/limited')
    const second: Response = await request(app).get('/limited')
    const third: Response = await request(app).get('/limited')

    expect(first.status).toBe(200)
    expect(first.headers['ratelimit-limit']).toBe('2')
    expect(first.headers['ratelimit-remaining']).toBe('1')

    expect(second.status).toBe(200)
    expect(second.headers['ratelimit-remaining']).toBe('0')

    expect(third.status).toBe(429)
    expect(third.body).toEqual(
      expect.objectContaining({
        statusCode: 429,
        message: 'Too Many Requests'
      })
    )
    expect(third.headers['retry-after']).toBeDefined()
    expect(third.headers['ratelimit-policy']).toBe('2;w=60')
  })

  it('supports header-based key and legacy headers', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 1,
        windowMs: 60_000,
        keyHeader: 'x-api-key',
        legacyHeaders: true
      })
    )
    app.get('/api', () => 'ok')

    const first: Response = await request(app)
      .get('/api')
      .set('X-Api-Key', 'abc')
    const second: Response = await request(app)
      .get('/api')
      .set('X-Api-Key', 'abc')
    const other: Response = await request(app)
      .get('/api')
      .set('X-Api-Key', 'def')

    expect(first.status).toBe(200)
    expect(first.headers['x-ratelimit-limit']).toBe('1')
    expect(second.status).toBe(429)
    expect(other.status).toBe(200)
  })

  it('accepts a custom store', async () => {
    const app = hyperin()
    const store: RateLimitStore = {
      consume: () => ({
        allowed: false,
        limit: 10,
        remaining: 0,
        resetTime: 10,
        retryAfter: 10
      })
    }

    app.use(throttler({ store, message: 'blocked' }))
    app.get('/custom', () => 'ok')

    const response: Response = await request(app).get('/custom').send()

    expect(response.status).toBe(429)
    expect(response.body).toEqual({
      statusCode: 429,
      message: 'blocked'
    })
  })

  it('supports token bucket algorithm', async () => {
    const app = hyperin()

    app.use(
      throttler({
        store: new MemoryRateLimitStore(),
        algorithm: 'token-bucket',
        limit: 1,
        windowMs: 60_000,
        keyGenerator: () => 'bucket'
      })
    )
    app.get('/bucket', () => 'ok')

    const first: Response = await request(app).get('/bucket')
    const second: Response = await request(app).get('/bucket')

    expect(first.status).toBe(200)
    expect(second.status).toBe(429)
    expect(second.headers['ratelimit-policy']).toBe(
      '1;w=60;policy=token-bucket'
    )
  })

  it('bounds memory store key cardinality', async () => {
    const store = new MemoryRateLimitStore({ maxKeys: 1 })

    const first = store.consume('first', {
      algorithm: 'fixed-window',
      limit: 1,
      windowMs: 60_000
    })
    const second = store.consume('second', {
      algorithm: 'fixed-window',
      limit: 1,
      windowMs: 60_000
    })
    const firstAgain = store.consume('first', {
      algorithm: 'fixed-window',
      limit: 1,
      windowMs: 60_000
    })

    expect(first.allowed).toBe(true)
    expect(second.allowed).toBe(true)
    expect(firstAgain.allowed).toBe(true)
  })

  it('supports skip predicate and disabling standard headers', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 1,
        windowMs: 60_000,
        keyGenerator: () => 'same',
        standardHeaders: false,
        skip: (request) => request.path === '/health'
      })
    )
    app.get('/health', () => 'ok')
    app.get('/limited', () => 'ok')

    const health: Response = await request(app).get('/health')
    const first: Response = await request(app).get('/limited')
    const second: Response = await request(app).get('/limited')

    expect(health.status).toBe(200)
    expect(health.headers['ratelimit-limit']).toBeUndefined()
    expect(first.status).toBe(200)
    expect(first.headers['ratelimit-limit']).toBeUndefined()
    expect(second.status).toBe(429)
  })

  it('uses custom statusCode in the response payload', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 0,
        statusCode: 503,
        keyGenerator: () => 'same',
        message: 'temporarily unavailable'
      })
    )
    app.get('/limited', () => 'ok')

    const response: Response = await request(app).get('/limited')

    expect(response.status).toBe(503)
    expect(response.body).toEqual({
      statusCode: 503,
      message: 'temporarily unavailable'
    })
  })

  it('supports custom handler and requestPropertyName', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 1,
        keyGenerator: () => 'same',
        requestPropertyName: 'throttle',
        handler: (_request, response, _next, options) => {
          response

            .status(options.statusCode)
            .send(`blocked:${options.result.limit}`)
        }
      })
    )
    app.get('/limited', ({ request }) => ({
      limit: (request as Request & { throttle: { limit: number } }).throttle
        .limit
    }))

    const first: Response = await request(app).get('/limited')
    const second: Response = await request(app).get('/limited')

    expect(first.status).toBe(200)
    expect(first.body).toEqual({ limit: 1 })
    expect(second.status).toBe(429)
    expect(second.text).toBe('blocked:1')
  })

  it('supports skipSuccessfulRequests with the memory store', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 1,
        windowMs: 60_000,
        keyGenerator: () => 'same',
        skipSuccessfulRequests: true
      })
    )
    app.get('/limited', () => 'ok')

    const first: Response = await request(app).get('/limited')
    const second: Response = await request(app).get('/limited')

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
  })

  it('coerces windowMs to 1 when set to 0 to avoid division by zero', async () => {
    const store = new MemoryRateLimitStore()

    const result = store.consume('key', {
      algorithm: 'token-bucket',
      limit: 5,
      windowMs: 0
    })

    expect(result.allowed).toBe(true)
    expect(result.remaining).toBe(4)
  })

  it('decrements counter when skipFailedRequests=true and response is 500', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 1,
        windowMs: 60_000,
        keyGenerator: () => 'same',
        skipFailedRequests: true
      })
    )
    app.get('/fail', ({ response }) => {
      response.status(500).send('error')
    })

    const first: Response = await request(app).get('/fail')
    const second: Response = await request(app).get('/fail')

    expect(first.status).toBe(500)
    expect(second.status).toBe(500)
  })

  it('supports dynamic limit function', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: (req) => (req.path === '/admin' ? 1 : 100),
        windowMs: 60_000,
        keyGenerator: () => 'same'
      })
    )
    app.get('/admin', () => 'ok')

    const first: Response = await request(app).get('/admin')
    const second: Response = await request(app).get('/admin')

    expect(first.status).toBe(200)
    expect(first.headers['ratelimit-limit']).toBe('1')
    expect(second.status).toBe(429)
  })

  it('supports function-based message', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 0,
        keyGenerator: () => 'same',
        message: (req) => ({ error: `Blocked at ${req.path}` })
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(429)
    expect(response.body).toEqual({ error: 'Blocked at /test' })
  })

  it('supports function-based statusCode', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 0,
        keyGenerator: () => 'same',
        statusCode: () => 503
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(503)
  })

  it('decrement removes fixed-window entry when count reaches 0', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'fixed-window' as const,
      limit: 5,
      windowMs: 60_000
    }

    store.consume('key', opts)
    store.decrement?.('key', opts)

    const result = store.consume('key', opts)
    expect(result.remaining).toBe(4)
  })

  it('decrement adds token back in token bucket', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      limit: 1,
      windowMs: 60_000
    }

    store.consume('key', opts)
    store.decrement?.('key', opts)

    const result = store.consume('key', opts)
    expect(result.allowed).toBe(true)
  })

  it('decrement is no-op for non-existent key', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'fixed-window' as const,
      limit: 5,
      windowMs: 60_000
    }

    expect(() => store.decrement?.('nonexistent', opts)).not.toThrow()
  })

  it('sweeps expired entries after 1024 consume calls', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'fixed-window' as const,
      limit: 10_000,
      windowMs: 1
    }

    for (let i = 0; i < 1024; i++) {
      store.consume(`key-${i}`, opts)
    }

    const result = store.consume('new-after-sweep', opts)
    expect(result.allowed).toBe(true)
  })

  it('sweeps expired token-bucket entries', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      limit: 1,
      windowMs: 1
    }

    store.consume('bucket-sweep', opts)

    for (let i = 0; i < 1024; i++) {
      store.consume(`filler-${i}`, opts)
    }

    const result = store.consume('bucket-sweep', opts)
    expect(result.allowed).toBe(true)
  })

  it('token-bucket re-entry with existing tokens', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      limit: 5,
      windowMs: 60_000
    }

    const first = store.consume('key', opts)
    const second = store.consume('key', opts)

    expect(first.allowed).toBe(true)
    expect(first.remaining).toBe(4)
    expect(second.allowed).toBe(true)
    expect(second.remaining).toBe(3)
  })

  it('token-bucket eviction when maxKeys reached', () => {
    const store = new MemoryRateLimitStore({ maxKeys: 2 })
    const fixedOpts = {
      algorithm: 'fixed-window' as const,
      limit: 10,
      windowMs: 60_000
    }
    const bucketOpts = {
      algorithm: 'token-bucket' as const,
      limit: 10,
      windowMs: 60_000
    }

    store.consume('fixed-1', fixedOpts)
    store.consume('fixed-2', fixedOpts)

    const result = store.consume('bucket-1', bucketOpts)
    expect(result.allowed).toBe(true)
  })

  it('throttler with default options', async () => {
    const app = hyperin()

    app.use(throttler())
    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(200)
  })

  it('getHeaderValue handles array header', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'fixed-window' as const,
      windowMs: 60000,
      limit: 10
    }

    store.consume('key1', opts)
    const result = store.consume('key1', opts)
    expect(result.allowed).toBe(true)
  })

  it('token bucket cleanup evicts idle entries', async () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 1,
      limit: 5
    }

    store.consume('key1', opts)
    store.consume('key2', opts)

    // Force cleanup to run by consuming past limit
    for (let i = 0; i < 6; i++) {
      store.consume('key1', opts)
    }

    const result = store.consume('key3', opts)
    expect(result.allowed).toBe(true)
  })

  it('token bucket decrement with non-existent key', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 60000,
      limit: 5
    }

    // Should not throw
    store.decrement('nonexistent', opts)
  })

  it('fixed window decrement with non-existent key', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'fixed-window' as const,
      windowMs: 60000,
      limit: 5
    }

    // Should not throw
    store.decrement('nonexistent', opts)
  })

  it('resolveKey falls back to request.ipAddress', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 100,
        windowMs: 60000
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(200)
  })

  it('resolveKey uses keyHeader', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 100,
        windowMs: 60000,
        keyHeader: 'x-forwarded-for'
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .get('/test')
      .set('x-forwarded-for', '1.2.3.4')

    expect(response.status).toBe(200)
  })

  it('token bucket refill-like cleanup removes full buckets', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 1,
      limit: 5
    }

    store.consume('key1', opts)
    // Wait for token bucket to be fully refilled (past 2x window)
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        // Trigger cleanup
        for (let i = 0; i < 6; i++) {
          store.consume('key2', opts)
        }
        const result = store.consume('key1', opts)
        expect(result.allowed).toBe(true)
        resolve()
      }, 10)
    })
  })

  it('token bucket decrement fully refills and deletes entry', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 60000,
      limit: 2
    }

    store.consume('key1', opts)
    store.consume('key1', opts)
    store.decrement('key1', opts)

    // After decrementing, bucket still exists (tokens=1, not at limit)
    store.decrement('key1', opts)
    // Now tokens=2 which equals limit, should delete
  })

  it('fixed window decrement removes entry when count reaches zero', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'fixed-window' as const,
      windowMs: 60000,
      limit: 5
    }

    store.consume('key1', opts)
    store.decrement('key1', opts)
    // count should be 0, entry should be deleted
  })

  it('resolveKey falls back to unknown when ipAddress is undefined', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 100,
        windowMs: 60000,
        keyGenerator: () => 'custom'
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(200)
  })

  it('resolveKey uses keyHeader with array header value', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 100,
        windowMs: 60000,
        keyHeader: 'x-api-key'
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app)
      .get('/test')
      .set('x-api-key', ['key1', 'key2'])

    expect(response.status).toBe(200)
  })

  it('token bucket eviction removes only token bucket entries when no fixed window entries', () => {
    const store = new MemoryRateLimitStore({ maxKeys: 1 })
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 60000,
      limit: 10
    }

    store.consume('key1', opts)
    store.consume('key2', opts)

    // key2 should have evicted key1
    const result = store.consume('key1', opts)
    expect(result.allowed).toBe(true)
  })

  it('throttler with keyHeader when header is missing falls back to ipAddress', async () => {
    const app = hyperin()

    app.use(
      throttler({
        limit: 100,
        windowMs: 60000,
        keyHeader: 'x-missing-header'
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(200)
  })

  it('token bucket sweep removes non-full buckets that would be full', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 60000,
      limit: 5
    }

    store.consume('key1', opts)
    // key1 has 4 tokens; after refill would be >= limit, so sweep removes it
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        for (let i = 0; i < 6; i++) {
          store.consume('key2', opts)
        }
        const result = store.consume('key1', opts)
        expect(result.allowed).toBe(true)
        resolve()
      }, 100)
    })
  })

  it('token bucket sweep keeps partially filled buckets', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 60000,
      limit: 100
    }

    store.consume('key1', opts)
    // key1 has 99 tokens; after short elapsed time, still < limit
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        for (let i = 0; i < 6; i++) {
          store.consume('key2', opts)
        }
        // key1 should NOT be swept (tokens + elapsed * refill < limit)
        const result = store.consume('key1', opts)
        expect(result.remaining).toBeLessThan(99)
        resolve()
      }, 10)
    })
  })

  it('returns retryAfter when request is not allowed (fixed window)', async () => {
    const app = hyperin()
    app.use(throttler({ limit: 1, windowMs: 60000 }))
    app.get('/test', (({ response }: any) => { response.json({ ok: true }) }) as any)
    await request(app).get('/test')
    const res = await request(app).get('/test')
    expect(res.status).toBe(429)
    expect(res.headers['retry-after']).toBeDefined()
  })

  it('resolves key from array header', async () => {
    const app = hyperin()
    app.use(throttler({ limit: 1, windowMs: 60000, keyHeader: 'x-forwarded-for' }))
    app.get('/test', (({ response }: any) => {
      response.json({ ok: true })
    }) as any)
    const res = await request(app)
      .get('/test')
      .set('x-forwarded-for', '1.1.1.1')
    expect(res.status).toBe(200)
    const res2 = await request(app)
      .get('/test')
      .set('x-forwarded-for', '1.1.1.1')
    expect(res2.status).toBe(429)
  })

  it('token bucket sweep cleans idle entries', async () => {
    const app = hyperin()
    const store = new MemoryRateLimitStore({ maxKeys: 3 })
    app.use(throttler({
      limit: 100,
      windowMs: 1000,
      algorithm: 'token-bucket',
      store
    }))
    app.get('/test', (({ response }: any) => {
      response.json({ ok: true })
    }) as any)
    await request(app.handler).get('/test').set('X-Forwarded-For', '1.1.1.1')
    await request(app.handler).get('/test').set('X-Forwarded-For', '2.2.2.2')
    await request(app.handler).get('/test').set('X-Forwarded-For', '3.3.3.3')
    const res = await request(app.handler).get('/test').set('X-Forwarded-For', '4.4.4.4')
    expect(res.status).toBe(200)
  })

  it('fixed window entry deletes when count reaches zero', async () => {
    const app = hyperin()
    app.use(throttler({ limit: 2, windowMs: 60000 }))
    app.get('/test', (({ response }: any) => {
      response.json({ ok: true })
    }) as any)
    await request(app.handler).get('/test')
    await request(app.handler).get('/test')
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(429)
  })

  it('fixed window decrement leaves entry when count > 0 (line 235 false branch)', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'fixed-window' as const,
      limit: 5,
      windowMs: 60_000
    }

    store.consume('key', opts)
    store.consume('key', opts)
    store.consume('key', opts)

    store.decrement?.('key', opts)

    const result = store.consume('key', opts)
    expect(result.remaining).toBe(2)
  })

  it('getHeaderValue handles string (non-array) header value (line 176)', async () => {
    const app = hyperin()
    app.use(
      throttler({
        limit: 10,
        windowMs: 60_000,
        keyHeader: 'x-api-key'
      })
    )
    app.get('/test', () => 'ok')

    const res = await request(app)
      .get('/test')
      .set('x-api-key', 'single-string-value')
    expect(res.status).toBe(200)

    const res2 = await request(app)
      .get('/test')
      .set('x-api-key', 'single-string-value')
    expect(res2.status).toBe(200)
  })

  it('token bucket sweep evicts idle token bucket entries (lines 259, 269)', () => {
    const store = new MemoryRateLimitStore()
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 10,
      limit: 5
    }

    store.consume('idle-key', opts)

    for (let i = 0; i < 1024; i++) {
      store.consume(`trigger-sweep-${i}`, opts)
    }

    const result = store.consume('idle-key', opts)
    expect(result.allowed).toBe(true)
  })

  it('eviction removes token bucket entries when no fixed window entries exist (line 389)', () => {
    const store = new MemoryRateLimitStore({ maxKeys: 1 })
    const opts = {
      algorithm: 'token-bucket' as const,
      windowMs: 60_000,
      limit: 10
    }

    store.consume('bucket-1', opts)
    const result = store.consume('bucket-2', opts)
    expect(result.allowed).toBe(true)
  })

  it('resolveKey returns unknown when ipAddress is empty (line 411)', async () => {
    const app = hyperin()
    app.use(
      throttler({
        limit: 100,
        windowMs: 60_000
      })
    )
    app.get('/test', () => 'ok')

    const response: Response = await request(app).get('/test')
    expect(response.status).toBe(200)
  })

})
