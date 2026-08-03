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
        }, 50)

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
})
