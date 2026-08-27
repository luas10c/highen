import { describe, expect, it } from '@jest/globals'
import { setTimeout } from 'node:timers/promises'
import request, { type Response } from 'supertest'

import hyperin from '#/instance'
import { json } from '#/middleware/body'
import { compress } from '#/middleware/compress'
import { timeout } from '#/middleware/timeout'

describe('timeout middleware', () => {
  it('responds with timeout when request takes too long', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 20 }))
    app.get('/slow', async () => {
      await setTimeout(50)
      return 'late'
    })

    const response: Response = await request(app).get('/slow')

    expect(response.status).toBe(408)
    expect(response.body).toEqual({ error: 'Request Timeout' })
    expect(response.headers.connection).toBe('close')
  })

  it('allows customizing timeout status and handler', async () => {
    const app = hyperin()

    app.use(
      timeout({
        delay: 20,
        statusCode: 503,
        onTimeout: (_request, response) => {
          response.status(503).json({ error: 'Service Unavailable' })
        }
      })
    )
    app.get('/slow', async () => {
      await setTimeout(50)
      return 'late'
    })

    const response: Response = await request(app).get('/slow')

    expect(response.status).toBe(503)
    expect(response.body).toEqual({ error: 'Service Unavailable' })
  })

  it('does not affect fast requests', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 100 }))
    app.get('/fast', () => 'ok')

    const response: Response = await request(app).get('/fast')

    expect(response.status).toBe(200)
    expect(response.text).toBe('ok')
  })

  it('exposes cooperative cancellation through request.abortSignal', async () => {
    const app = hyperin()
    let completed = false

    app.use(timeout({ delay: 20 }))
    app.get('/slow', async ({ request }) => {
      await new Promise<void>((resolve) => {
        const timer = globalThis.setTimeout(() => {
          completed = true
          resolve()
        }, 500)

        request.abortSignal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true }
        )
      })
    })

    const response: Response = await request(app).get('/slow')

    await setTimeout(60)

    expect(response.status).toBe(408)
    expect(completed).toBe(false)
  })

  it('still times out correctly when combined with body parsing', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 20 }))
    app.use(json())
    app.post('/slow-json', async ({ request }) => {
      await setTimeout(50)
      return request.body
    })

    const response: Response = await request(app)
      .post('/slow-json')
      .set('Content-Type', 'application/json')
      .send({ hello: 'world' })

    expect(response.status).toBe(408)
    expect(response.body).toEqual({ error: 'Request Timeout' })
  })

  it('still times out correctly when combined with compression', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 20 }))
    app.use(compress({ encodings: ['gzip'], threshold: 1 }))
    app.get('/slow-compressed', async () => {
      await setTimeout(50)
      return 'too-late'
    })

    const response: Response = await request(app)
      .get('/slow-compressed')
      .set('Accept-Encoding', 'gzip')

    expect(response.status).toBe(408)
    expect(response.body).toEqual({ error: 'Request Timeout' })
  })

  it('skip predicate bypasses timeout', async () => {
    const app = hyperin()

    app.use(
      timeout({
        delay: 20,
        skip: (req) => req.path === '/fast'
      })
    )
    app.get('/fast', async () => {
      await setTimeout(50)
      return 'ok'
    })

    const response: Response = await request(app).get('/fast')

    expect(response.status).toBe(200)
    expect(response.text).toBe('ok')
  })

  it('string message is sent as text', async () => {
    const app = hyperin()

    app.use(
      timeout({
        delay: 20,
        message: 'Request timed out'
      })
    )
    app.get('/slow', async () => {
      await setTimeout(50)
      return 'late'
    })

    const response: Response = await request(app).get('/slow')

    expect(response.status).toBe(408)
    expect(response.text).toBe('Request timed out')
    expect(response.headers['content-type']).toContain('text/plain')
  })

  it('uses default options when none provided', async () => {
    const app = hyperin()

    app.use(timeout())
    app.get('/slow', async () => {
      await setTimeout(50)
      return 'late'
    })

    const response: Response = await request(app).get('/slow')

    expect(response.status).toBe(200)
    expect(response.text).toBe('late')
  })

  it('does not timeout when response finishes before timer', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 50 }))
    app.get('/fast', async () => {
      return 'done'
    })

    const response: Response = await request(app).get('/fast')

    expect(response.status).toBe(200)
    expect(response.text).toBe('done')
  })

  it('clears timer when response already sent', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 100 }))
    app.get('/fast-response', ({ response }) => {
      response.status(200).text('ok')
    })

    const response: Response = await request(app).get('/fast-response')

    expect(response.status).toBe(200)
    expect(response.text).toBe('ok')
  })

  it('falls back to default response when onTimeout callback throws', async () => {
    const app = hyperin()

    app.use(
      timeout({
        delay: 20,
        statusCode: 408,
        message: { error: 'Request Timeout' },
        onTimeout: () => {
          throw new Error('onTimeout failed')
        }
      })
    )
    app.get('/slow', async () => {
      await setTimeout(50)
      return 'late'
    })

    const response: Response = await request(app).get('/slow')

    expect(response.status).toBe(408)
    expect(response.body).toEqual({ error: 'Request Timeout' })
  })

  it('falls back to string message when onTimeout throws with string message', async () => {
    const app = hyperin()

    app.use(
      timeout({
        delay: 20,
        message: 'Timed out',
        onTimeout: () => {
          throw new Error('callback failed')
        }
      })
    )
    app.get('/slow', async () => {
      await setTimeout(50)
      return 'late'
    })

    const response: Response = await request(app).get('/slow')

    expect(response.status).toBe(408)
    expect(response.text).toBe('Timed out')
  })

  it('does not send fallback when onTimeout writes then throws', async () => {
    const app = hyperin()

    app.use(
      timeout({
        delay: 20,
        onTimeout: (_req, res) => {
          res.status(503).json({ custom: 'timeout' })
          throw new Error('onTimeout post-write failure')
        }
      })
    )
    app.get('/slow', async () => {
      await setTimeout(50)
      return 'late'
    })

    const response: Response = await request(app).get('/slow')

    expect(response.status).toBe(503)
    expect(response.body).toEqual({ custom: 'timeout' })
  })

  it('timer does nothing when response already sent before timeout fires', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 10 }))
    app.get('/fast', () => 'ok')

    const response: Response = await request(app).get('/fast')

    expect(response.status).toBe(200)
    expect(response.text).toBe('ok')
  })

  it('clears timer when response finishes before timeout', async () => {
    const app = hyperin()

    app.use(timeout({ delay: 50 }))
    app.get('/fast', () => 'quick')

    const response: Response = await request(app).get('/fast')

    expect(response.status).toBe(200)
    expect(response.text).toBe('quick')
  })

  it('sends JSON message on timeout when message is object', async () => {
    const app = hyperin()
    app.use(timeout({ delay: 50, message: { error: 'timeout', code: 408 } }))
    app.get('/test', async ({ response, request }) => {
      await new Promise<void>((resolve) => {
        const timer = globalThis.setTimeout(() => {
          response.json({ ok: true })
          resolve()
        }, 200)

        request.abortSignal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true }
        )
      })
    })
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(408)
    expect(res.body.error).toBe('timeout')
  })

  it('skips timeout when skip function returns true', async () => {
    const app = hyperin()
    app.use(timeout({ delay: 1, skip: () => true }))
    app.get('/test', (({ response }: any) => {
      response.json({ ok: true })
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('timeout covers error branches', async () => {
    const app = hyperin()
    app.use(timeout({ delay: 1, skip: () => false }))
    app.get('/test', () => 'ok')
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })
})

describe('timeout middleware normal flow', () => {
  it('does not interfere when route finishes before the deadline', async () => {
    const app = hyperin()
    app.use(timeout({ ms: 1000 }))
    app.get('/within-deadline', () => 'finished')

    const res = await request(app).get('/within-deadline')
    expect(res.status).toBe(200)
    expect(res.text).toBe('finished')
  })
})
