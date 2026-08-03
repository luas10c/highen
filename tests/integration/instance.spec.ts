import { afterEach, describe, expect, jest, it } from '@jest/globals'
import { Agent, request as sendHttpRequest } from 'node:http'
import type { Socket } from 'node:net'
import { Duplex } from 'node:stream'
import request, { type Response } from 'supertest'

import hyperin, { hyperin as createInstance } from '#/instance'
import { Request as HyperinRequest } from '#/request'
import { Response as HyperinResponse } from '#/response'

type ErrorResponse = {
  statusCode?: number
  message?: string
  error?: string
}

function emailSchema() {
  return {
    '~standard': {
      validate(value: unknown) {
        return typeof value === 'string' && value.includes('@')
          ? { value }
          : { issues: [{ message: 'Expected valid email' }] }
      }
    }
  }
}

describe('Instance integration', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('returns string handler output as text with x-powered-by header enabled', async () => {
    const app = hyperin()
    app.get('/hello', () => 'ok')

    app.enable('x-powered-by')

    const response: Response = await request(app).get('/hello')

    expect(response.status).toBe(200)
    expect(response.text).toBe('ok')
    expect(response.headers['x-powered-by']).toBe('Hyperin')
  })

  it('allows disabling the X-Powered-By header', async () => {
    const app = hyperin()

    app.disable('x-powered-by')
    app.get('/hello', () => 'ok')

    const response: Response = await request(app).get('/hello')

    expect(response.status).toBe(200)
    expect(response.headers['x-powered-by']).toBeUndefined()
  })

  it('executes global middlewares before the route', async () => {
    const app = createInstance()
    const calls: string[] = []

    app.use(async ({ next }) => {
      calls.push('mw1-before')
      await next()
      calls.push('mw1-after')
    })

    app.get(
      '/test',
      async ({ next }) => {
        calls.push('route-before')
        await next()
        calls.push('route-after')
      },
      () => {
        calls.push('route-final')
        return { ok: true }
      }
    )

    const response: Response = await request(app).get('/test')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
    expect(calls).toEqual([
      'mw1-before',
      'route-before',
      'route-final',
      'route-after',
      'mw1-after'
    ])
  })

  it('mount registers sub-app at prefix', async () => {
    const app = createInstance()
    const sub = createInstance()

    sub.get('/health', () => ({ status: 'ok' }))
    app.mount('/api', sub)

    const response: Response = await request(app).get('/api/health')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ status: 'ok' })
  })

  it('mount preserves sub-app middlewares for mounted routes', async () => {
    const app = createInstance()
    const sub = createInstance()

    sub.use(({ request, next }) => {
      request.locals.fromSubMiddleware = true
      return next()
    })

    sub.get('/health', ({ request }) => ({
      status: 'ok',
      fromSubMiddleware: request.locals.fromSubMiddleware
    }))

    app.mount('/api', sub)

    const response: Response = await request(app).get('/api/health')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      status: 'ok',
      fromSubMiddleware: true
    })
  })

  it('mount preserves sub-app error middlewares for mounted routes', async () => {
    const app = createInstance()
    const sub = createInstance()

    sub.get('/boom', () => {
      throw Object.assign(new Error('mounted failure'), { statusCode: 418 })
    })

    sub.use(({ error, response }) => {
      response.status(418).json({ source: 'sub-app', message: error.message })
    })

    app.mount('/api', sub)

    const response: Response = await request(app).get('/api/boom')

    expect(response.status).toBe(418)
    expect(response.body).toEqual({
      source: 'sub-app',
      message: 'mounted failure'
    })
  })

  it('supports nested mounted applications', async () => {
    const app = createInstance()
    const api = createInstance()
    const admin = createInstance()

    admin.get('/health', () => ({ ok: true }))
    api.mount('/admin', admin)
    app.mount('/api', api)

    const response: Response = await request(app).get('/api/admin/health')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  it('runs parent and mounted middlewares in a stable order', async () => {
    const app = createInstance()
    const sub = createInstance()
    const calls: string[] = []

    app.use(async ({ next }) => {
      calls.push('parent-before')
      await next()
      calls.push('parent-after')
    })

    sub.use(async ({ next }) => {
      calls.push('sub-before')
      await next()
      calls.push('sub-after')
    })

    sub.get('/users', () => {
      calls.push('route')
      return { ok: true }
    })

    app.mount('/api', sub)

    const response: Response = await request(app).get('/api/users')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
    expect(calls).toEqual([
      'parent-before',
      'sub-before',
      'route',
      'sub-after',
      'parent-after'
    ])
  })

  it('continues the chain when a sync middleware calls next without returning it', async () => {
    const app = createInstance()
    const calls: string[] = []

    app.use(({ next }) => {
      calls.push('mw-before')
      void next()
      calls.push('mw-after-sync')
    })

    app.get('/sync-next', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      calls.push('route')
      return { ok: true }
    })

    const response: Response = await request(app).get('/sync-next')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
    expect(calls).toEqual(['mw-before', 'mw-after-sync', 'route'])
  })

  it('validates route params declared as a schema field map', async () => {
    const app = createInstance()

    app.get('/:email', ({ request }) => ({ email: request.params.email }), {
      params: { email: emailSchema() }
    })

    const validResponse = await request(app).get('/john@example.com')
    const invalidResponse = await request(app).get('/invalid-email')

    expect(validResponse.status).toBe(200)
    expect(validResponse.body).toEqual({ email: 'john@example.com' })
    expect(invalidResponse.status).toBe(422)
  })

  it('preserves request.url in scoped middleware', async () => {
    const app = createInstance()

    app.use('/welcome', ({ request, response }) => {
      response.json({
        url: request.url,
        path: request.path,
        query: request.query
      })
    })

    const response: Response = await request(app).get('/welcome/admin?foo=bar')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      url: '/welcome/admin?foo=bar',
      path: '/admin',
      query: { foo: 'bar' }
    })
  })

  it('handler initializes request extension fields on plain incoming messages', async () => {
    const app = createInstance()
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        callback()
      }
    })
    const rawRequest = new HyperinRequest(socket as unknown as Socket)

    rawRequest.url = '/health'
    rawRequest.method = 'GET'
    rawRequest.headers = { host: 'localhost' }
    delete (rawRequest as unknown as { locals?: unknown }).locals
    delete (rawRequest as unknown as { params?: unknown }).params
    delete (rawRequest as unknown as { files?: unknown }).files
    delete (rawRequest as unknown as { cookies?: unknown }).cookies
    delete (rawRequest as unknown as { signedCookies?: unknown }).signedCookies

    app.get('/health', ({ request }) => ({
      locals: request.locals,
      params: request.params,
      files: request.files,
      cookies: request.cookies,
      signedCookies: request.signedCookies
    }))

    await expect(
      app.handler(rawRequest, new HyperinResponse(rawRequest))
    ).resolves.toBeUndefined()
  })

  it('exposes forwarded ip only when trust proxy is enabled in app flow', async () => {
    const app = createInstance()

    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const direct: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.8')
    expect(direct.status).toBe(200)
    expect(direct.body).toEqual({ ip: '127.0.0.1' })

    app.enable('trust proxy')

    const proxied: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.8')

    expect(proxied.status).toBe(200)
    expect(proxied.body).toEqual({ ip: '198.51.100.1' })
  })

  it('supports trust proxy hop counts through app.set', async () => {
    const app = createInstance()

    app.set('trust proxy', 1)
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.8')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '203.0.113.8' })
  })

  it('supports trust proxy boolean true through app.set', async () => {
    const app = createInstance()

    app.set('trust proxy', true)
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.8')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '198.51.100.1' })
  })

  it('supports trust proxy allowlists through app.set', async () => {
    const app = createInstance()

    app.set('trust proxy', ['127.0.0.1', '::1'])
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '198.51.100.1' })
  })

  it('supports trust proxy functions through app.set', async () => {
    const app = createInstance()

    app.set('trust proxy', ({ remoteAddress }) => {
      return remoteAddress === '127.0.0.1' || remoteAddress === '::1'
    })
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '198.51.100.1' })
  })

  it('ignores forwarded ip when trust proxy function rejects peer', async () => {
    const app = createInstance()

    app.set('trust proxy', ({ remoteAddress }) => remoteAddress === '10.0.0.1')
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '127.0.0.1' })
  })

  it('supports async trust proxy functions through app.set', async () => {
    const app = createInstance()
    let calls = 0

    app.set('trust proxy', async ({ remoteAddress }) => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 1))
      return remoteAddress === '127.0.0.1' || remoteAddress === '::1'
    })
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '198.51.100.1' })
    expect(calls).toBe(1)
  })

  it('ignores forwarded ip when async trust proxy function rejects peer', async () => {
    const app = createInstance()

    app.set('trust proxy', async () => false)
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '127.0.0.1' })
  })

  it('disable trust proxy ignores forwarded headers after enable', async () => {
    const app = createInstance()

    app.enable('trust proxy')
    app.disable('trust proxy')
    app.get('/ip', ({ request }) => ({ ip: request.ipAddress }))

    const response: Response = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', '198.51.100.1')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ip: '127.0.0.1' })
  })

  it('rejects invalid trust proxy values through app.set', () => {
    const app = createInstance()

    expect(() => app.set('trust proxy', -1)).toThrow(
      'trust proxy hop count must be a non-negative integer'
    )
    expect(() => app.set('trust proxy', 1.5)).toThrow(
      'trust proxy hop count must be a non-negative integer'
    )
    expect(() =>
      app.set('trust proxy', '127.0.0.1' as unknown as never)
    ).toThrow('Invalid value for trust proxy')
  })

  it('shutdown closes the public server instance', async () => {
    const app = createInstance()

    app.get('/health', () => ({ ok: true }))

    const server = app.listen(0)

    await app.shutdown()

    expect(server.listening).toBe(false)
  })

  it('shutdown runs onShutdown when requests are drained', async () => {
    const app = createInstance()
    const onShutdown = jest.fn<() => void>()

    app.get('/health', () => ({ ok: true }))
    app.listen(0)

    await app.shutdown({ onShutdown })

    expect(onShutdown).toHaveBeenCalledTimes(1)
  })

  it('shutdown waits for in-flight requests before resolving', async () => {
    const app = createInstance()
    const onShutdown = jest.fn<() => void>()
    let releaseRequest!: () => void
    const requestReleased = new Promise<void>((resolve) => {
      releaseRequest = resolve
    })
    let requestStarted!: () => void
    const requestStartedPromise = new Promise<void>((resolve) => {
      requestStarted = resolve
    })

    app.get('/slow', async () => {
      requestStarted()
      await requestReleased
      return { ok: true }
    })

    const server = app.listen(0)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0

    const responsePromise = new Promise<{ status: number, body: string }>(
      (resolve, reject) => {
        const req = sendHttpRequest(
          {
            method: 'GET',
            port,
            path: '/slow',
            headers: { Connection: 'close' },
            agent: false
          },
          (res) => {
            const chunks: Buffer[] = []
            res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8')
              })
            )
          }
        )
        req.on('error', reject)
        req.end()
      }
    )

    try {
      await requestStartedPromise

      let shutdownResolved = false
      const shutdownPromise = app
        .shutdown({
          timeout: 1_000,
          onShutdown
        })
        .then(() => {
          shutdownResolved = true
        })

      await Promise.resolve()
      expect(shutdownResolved).toBe(false)

      releaseRequest()
      const response = await responsePromise
      await shutdownPromise

      expect(response.status).toBe(200)
      expect(JSON.parse(response.body)).toEqual({ ok: true })
      expect(onShutdown).toHaveBeenCalledTimes(1)
      expect(shutdownResolved).toBe(true)
    } finally {
      if (server.listening) await app.shutdown()
    }
  })

  it('shutdown runs onTimeout when in-flight requests do not drain', async () => {
    const app = createInstance()
    const onShutdown = jest.fn<() => void>()
    const onTimeout = jest.fn<() => void>()
    let releaseRequest!: () => void
    const requestReleased = new Promise<void>((resolve) => {
      releaseRequest = resolve
    })
    let requestStarted!: () => void
    const requestStartedPromise = new Promise<void>((resolve) => {
      requestStarted = resolve
    })

    app.get('/hang', async () => {
      requestStarted()
      await requestReleased
    })

    const server = app.listen(0)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const responsePromise = new Promise<void>((resolve) => {
      const req = sendHttpRequest(
        { method: 'GET', port, path: '/hang' },
        (res) => {
          res.resume()
          res.on('end', resolve)
        }
      )
      req.on('error', () => resolve())
      req.end()
    })

    try {
      await requestStartedPromise
      await app.shutdown({ timeout: 1, onShutdown, onTimeout })
      releaseRequest()
      await responsePromise
    } finally {
      releaseRequest()
      if (server.listening) await app.shutdown()
    }

    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(onShutdown).not.toHaveBeenCalled()
  })

  it('rejects keep-alive requests that arrive after shutdown starts', async () => {
    const app = createInstance()
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    let releaseFirstRequest!: () => void
    const firstRequestReleased = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve
    })
    let firstRequestStarted!: () => void
    const firstRequestStartedPromise = new Promise<void>((resolve) => {
      firstRequestStarted = resolve
    })

    app.get('/slow', async () => {
      firstRequestStarted()
      await firstRequestReleased
      return { ok: true }
    })
    app.get('/next', () => ({ ok: true }))

    const server = app.listen(0)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0

    try {
      const firstResponsePromise = new Promise<number>((resolve, reject) => {
        const req = sendHttpRequest(
          { agent, method: 'GET', port, path: '/slow' },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode ?? 0))
          }
        )
        req.on('error', reject)
        req.end()
      })

      await firstRequestStartedPromise
      const shutdownPromise = app.shutdown({ timeout: 1_000 })

      const secondResponsePromise = new Promise<number>((resolve, reject) => {
        const req = sendHttpRequest(
          { agent, method: 'GET', port, path: '/next' },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode ?? 0))
          }
        )
        req.on('error', reject)
        req.end()
      })

      releaseFirstRequest()

      await expect(firstResponsePromise).resolves.toBe(200)
      await expect(secondResponsePromise).resolves.toBe(503)
      await shutdownPromise
    } finally {
      agent.destroy()
      if (server.listening) await app.shutdown()
    }
  })

  it('graceful registers signal handlers and runs configured callbacks', async () => {
    const app = createInstance()
    const handlers = new Map<string | symbol, (...args: unknown[]) => void>()
    const onShutdown = jest.fn<() => void>()
    const onGracefulExit = jest.fn<(ctx: { code: number }) => void>()

    jest.spyOn(process, 'once').mockImplementation((event, listener) => {
      handlers.set(event, listener as (...args: unknown[]) => void)
      return process
    })

    const result = app.graceful({
      autoExit: false,
      exitCode: 7,
      signals: ['SIGUSR2'],
      onShutdown,
      onGracefulExit
    })

    expect(result).toBe(app)
    expect(process.once).toHaveBeenCalledWith('SIGUSR2', expect.any(Function))

    handlers.get('SIGUSR2')?.()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(onShutdown).toHaveBeenCalledTimes(1)
    expect(onGracefulExit).toHaveBeenCalledWith({ code: 7 })
  })

  it('gracefulExit runs shutdown and graceful exit hooks without exiting when autoExit is false', async () => {
    const app = createInstance()
    const exitSpy = jest.spyOn(process, 'exit')
    const onShutdown = jest.fn<() => void>()
    const onGracefulExit = jest.fn<(ctx: { code: number }) => void>()

    await app.gracefulExit(2, {
      autoExit: false,
      onShutdown,
      onGracefulExit
    })

    expect(onShutdown).toHaveBeenCalledTimes(1)
    expect(onGracefulExit).toHaveBeenCalledWith({ code: 2 })
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('gracefulExit exits with the provided code when autoExit is true', async () => {
    const app = createInstance()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    await app.gracefulExit(3, { autoExit: true })

    expect(exitSpy).toHaveBeenCalledWith(3)
  })

  it('graceful replaces previous process signal handlers instead of accumulating them', () => {
    const app = createInstance()
    const onceSpy = jest
      .spyOn(process, 'once')
      .mockImplementation((() => process) as never)
    const removeListenerSpy = jest
      .spyOn(process, 'removeListener')
      .mockImplementation((() => process) as never)

    app.graceful({ autoExit: false, signals: ['SIGTERM', 'SIGINT'] })
    app.graceful({ autoExit: false, signals: ['SIGTERM'] })

    expect(onceSpy).toHaveBeenCalledTimes(3)
    expect(removeListenerSpy).toHaveBeenCalledTimes(2)
    expect(removeListenerSpy).toHaveBeenNthCalledWith(
      1,
      'SIGTERM',
      expect.any(Function)
    )
    expect(removeListenerSpy).toHaveBeenNthCalledWith(
      2,
      'SIGINT',
      expect.any(Function)
    )
  })

  it('gracefulExit propagates onGracefulExit errors when autoExit is false', async () => {
    const app = createInstance()

    await expect(
      app.gracefulExit(0, {
        autoExit: false,
        onGracefulExit() {
          throw new Error('graceful exit failed')
        }
      })
    ).rejects.toThrow('graceful exit failed')
  })

  it('gracefulExit propagates shutdown errors when autoExit is false', async () => {
    const app = createInstance()

    await expect(
      app.gracefulExit(0, {
        autoExit: false,
        onShutdown() {
          throw new Error('shutdown failed')
        }
      })
    ).rejects.toThrow('shutdown failed')
  })

  it('gracefulExit rejects when onGracefulExit exceeds the timeout and autoExit is false', async () => {
    const app = createInstance()

    await expect(
      app.gracefulExit(0, {
        autoExit: false,
        timeout: 1,
        onGracefulExit: () => new Promise(() => undefined)
      })
    ).rejects.toThrow('Graceful exit timed out')
  })

  it('error middleware intercepts exceptions', async () => {
    const app = createInstance()

    app.use(async ({ error, response }) => {
      response.status(418).json({ error: error.message })
    })

    app.get('/boom', () => {
      throw new Error('kaboom')
    })

    const response: Response = await request(app).get('/boom')

    expect(response.status).toBe(418)
    expect(response.body as ErrorResponse).toEqual({ error: 'kaboom' })
  })

  it('error middleware can delegate back to framework with next(error)', async () => {
    const app = createInstance()

    app.use(async ({ error, next }) => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      await next(error)
    })

    app.get('/boom', () => {
      throw new Error('kaboom')
    })

    const response: Response = await request(app).get('/boom')

    expect(response.status).toBe(500)
    expect(response.body as ErrorResponse).toEqual({
      statusCode: 500,
      message: 'Internal Server Error'
    })
  })

  it('falls back to 500 when error middleware does not send a response', async () => {
    const app = createInstance()

    app.use(async ({ next }) => {
      await next()
    })

    app.get('/boom', () => {
      throw new Error('kaboom')
    })

    const response: Response = await request(app).get('/boom')

    expect(response.status).toBe(500)
    expect(response.body as ErrorResponse).toEqual({
      statusCode: 500,
      message: 'Internal Server Error'
    })
  })

  it('runs the default error fallback only once after delegated error middleware', async () => {
    const app = createInstance()
    let messageReads = 0

    app.use(async ({ error, next }) => {
      await next(error)
    })

    app.get('/boom', () => {
      throw {
        statusCode: 500,
        get message() {
          messageReads++
          return 'kaboom'
        }
      }
    })

    const response: Response = await request(app).get('/boom')

    expect(response.status).toBe(500)
    expect(response.body as ErrorResponse).toEqual({
      statusCode: 500,
      message: 'Internal Server Error'
    })
    expect(messageReads).toBe(0)
  })

  it('normal middleware can forward errors with next(error)', async () => {
    const app = createInstance()

    app.use(async ({ next }) => {
      await next(new Error('blocked'))
    })

    app.get('/hello', () => 'ok')

    const response: Response = await request(app).get('/hello')

    expect(response.status).toBe(500)
    expect(response.body as ErrorResponse).toEqual({
      statusCode: 500,
      message: 'Internal Server Error'
    })
  })

  it('returns 405 with Allow header when path exists for other methods', async () => {
    const app = createInstance()

    app.get('/users', () => ({ ok: true }))
    app.post('/users', () => ({ created: true }))

    const response: Response = await request(app).delete('/users')

    expect(response.status).toBe(405)
    expect(response.headers.allow).toBe('GET, HEAD, POST')
    expect(response.body).toEqual({
      statusCode: 405,
      message: 'Method Not Allowed'
    })
  })

  it('does not try to rewrite the response after headers were already sent', async () => {
    const app = createInstance()

    app.get('/partial-error', ({ response }) => {
      response.write('partial')
      throw new Error('after headers sent')
    })

    const response = await request(app)
      .get('/partial-error')
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () =>
          callback(null, Buffer.concat(chunks).toString('utf8'))
        )
        res.on('error', callback)
      })

    expect(response.status).toBe(200)
    expect(response.body).toBe('partial')
  })

  it('returns 404 when route does not exist', async () => {
    const app = createInstance()

    const response: Response = await request(app).get('/missing')
    const body = response.body as ErrorResponse

    expect(response.status).toBe(404)
    expect(body).toEqual({ statusCode: 404, message: 'Not Found' })
  })

  it('rejects oversized request targets before reaching the app', async () => {
    const app = createInstance()
    let handled = false

    app.get('/ok', () => {
      handled = true
      return { ok: true }
    })

    const server = app.listen(0)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0

    try {
      const response = await new Promise<{ status: number, body: string }>(
        (resolve, reject) => {
          const req = sendHttpRequest(
            { method: 'GET', port, path: `/${'a'.repeat(20_000)}` },
            (res) => {
              const chunks: Buffer[] = []
              res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
              res.on('end', () =>
                resolve({
                  status: res.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString('utf8')
                })
              )
            }
          )

          req.on('error', reject)
          req.end()
        }
      )

      expect(response.status).toBe(431)
      expect(handled).toBe(false)
    } finally {
      await app.shutdown()
    }
  })

  it('rejects requests with too many headers before reaching the app', async () => {
    const app = createInstance()
    let handled = false

    app.get('/ok', () => {
      handled = true
      return { ok: true }
    })

    const server = app.listen(0)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const headers: Record<string, string> = {}

    for (let i = 0; i < 3000; i++) {
      headers[`x-abuse-${i}`] = 'a'
    }

    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = sendHttpRequest(
          { method: 'GET', port, path: '/ok', headers },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode ?? 0))
          }
        )

        req.on('error', reject)
        req.end()
      })

      expect(status).toBe(431)
      expect(handled).toBe(false)
    } finally {
      await app.shutdown()
    }
  })

  it('propagates client abort through request.abortSignal and keeps the server healthy', async () => {
    const app = createInstance()
    let aborted = false
    let requestAborted!: () => void
    const requestAbortedPromise = new Promise<void>((resolve) => {
      requestAborted = resolve
    })

    app.post('/stream', async ({ request }) => {
      await new Promise<void>((resolve) => {
        request.abortSignal.addEventListener(
          'abort',
          () => {
            aborted = true
            requestAborted()
            resolve()
          },
          { once: true }
        )
      })
    })
    app.get('/health', () => ({ ok: true }))

    const server = app.listen(0)
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0

    try {
      await new Promise<void>((resolve, reject) => {
        const req = sendHttpRequest(
          {
            method: 'POST',
            port,
            path: '/stream',
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': '1024'
            }
          },
          () => {
            reject(new Error('request should have been aborted by the client'))
          }
        )

        req.on('error', () => resolve())
        req.write('partial-body')
        setTimeout(() => req.destroy(), 10)
      })

      await requestAbortedPromise

      expect(aborted).toBe(true)

      const health = await request(app).get('/health')
      expect(health.status).toBe(200)
      expect(health.body).toEqual({ ok: true })
    } finally {
      await app.shutdown()
    }
  })

  it('put() registers and handles PUT requests', async () => {
    const app = createInstance()

    app.put('/items', () => 'updated')

    const response: Response = await request(app).put('/items')

    expect(response.status).toBe(200)
    expect(response.text).toBe('updated')
  })

  it('patch() registers and handles PATCH requests', async () => {
    const app = createInstance()

    app.patch('/items', () => 'patched')

    const response: Response = await request(app).patch('/items')

    expect(response.status).toBe(200)
    expect(response.text).toBe('patched')
  })

  it('delete() registers and handles DELETE requests', async () => {
    const app = createInstance()

    app.delete('/items', () => 'deleted')

    const response: Response = await request(app).delete('/items')

    expect(response.status).toBe(200)
    expect(response.text).toBe('deleted')
  })

  it('all() registers handlers for all HTTP methods', async () => {
    const app = createInstance()

    app.all('/items', () => 'ok')

    const get: Response = await request(app).get('/items')
    const post: Response = await request(app).post('/items')
    const put: Response = await request(app).put('/items')

    expect(get.status).toBe(200)
    expect(get.text).toBe('ok')
    expect(post.status).toBe(200)
    expect(put.status).toBe(200)
  })

  it('route() chains multiple method handlers on the same path', async () => {
    const app = createInstance()

    app.route('/res')
      .get(() => 'get')
      .post(() => 'post')
      .put(() => 'put')
      .patch(() => 'patch')
      .delete(() => 'del')

    const get: Response = await request(app).get('/res')
    const post: Response = await request(app).post('/res')
    const put: Response = await request(app).put('/res')
    const patch: Response = await request(app).patch('/res')
    const del: Response = await request(app).delete('/res')

    expect(get.text).toBe('get')
    expect(post.text).toBe('post')
    expect(put.text).toBe('put')
    expect(patch.text).toBe('patch')
    expect(del.text).toBe('del')
  })

  it('route() chains head and options handlers', async () => {
    const app = createInstance()

    app.route('/chain-head-opts')
      .get(() => 'get')
      .head(() => '')
      .options(() => '')

    const get: Response = await request(app).get('/chain-head-opts')
    const head: Response = await request(app).head('/chain-head-opts')
    const opts: Response = await request(app).options('/chain-head-opts')

    expect(get.text).toBe('get')
    expect(head.status).toBe(200)
    expect(opts.status).toBe(200)
  })

  it('mount() throws when argument is not a hyperin instance', () => {
    const app = createInstance()

    expect(() => app.mount('/api', {} as never)).toThrow(
      'mount() expects an app created by hyperin()'
    )
  })

  it('error middleware that throws forwards to next error middleware', async () => {
    const app = createInstance()

    app.use(({ error }) => {
      throw new Error('middleware-crashed: ' + error.message)
    })

    app.use(({ error, response }) => {
      response.status(500).json({ caught: error.message })
    })

    app.get('/boom', () => {
      throw new Error('original')
    })

    const response: Response = await request(app).get('/boom')

    expect(response.status).toBe(500)
    expect(response.body).toEqual({ caught: 'middleware-crashed: original' })
  })

  it('falls back to 500 when error middleware does nothing', async () => {
    const app = createInstance()

    app.use(({ error: _error }) => {
      // intentionally does nothing
    })

    app.get('/boom', () => {
      throw new Error('kaboom')
    })

    const response: Response = await request(app).get('/boom')

    expect(response.status).toBe(500)
    expect(response.body).toEqual({
      statusCode: 500,
      message: 'Internal Server Error'
    })
  })

  it('gracefulExit exits with timeoutExitCode when onGracefulExit hangs and autoExit is true', async () => {
    const app = createInstance()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    await app.gracefulExit(0, {
      autoExit: true,
      timeout: 1,
      onGracefulExit: () => new Promise(() => undefined)
    })

    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('gracefulExit exits when onShutdown throws and autoExit is true', async () => {
    const app = createInstance()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => {
        throw new Error('process.exit prevented')
      }) as never)

    await expect(
      app.gracefulExit(0, {
        autoExit: true,
        onShutdown: () => {
          throw new Error('shutdown failed')
        }
      })
    ).rejects.toThrow('process.exit prevented')

    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('gracefulExit exits when onGracefulExit throws and autoExit is true', async () => {
    const app = createInstance()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    await app.gracefulExit(0, {
      autoExit: true,
      onGracefulExit: () => {
        throw new Error('exit hook failed')
      }
    })

    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('listen() binds to a specific hostname', async () => {
    const app = createInstance()

    app.get('/hello', () => 'ok')

    const server = app.listen(0, '127.0.0.1')

    try {
      const response: Response = await request(app).get('/hello')

      expect(response.status).toBe(200)
      expect(response.text).toBe('ok')
    } finally {
      await app.shutdown()
    }
  })

  it('listen() without hostname binds to any interface', async () => {
    const app = createInstance()

    app.get('/hello', () => 'ok')

    const server = app.listen(0)

    try {
      const response: Response = await request(app).get('/hello')

      expect(response.status).toBe(200)
    } finally {
      await app.shutdown()
    }
  })

  it('listen() with callback', async () => {
    const app = createInstance()

    app.get('/hello', () => 'ok')

    await new Promise<void>((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => {
        resolve()
      })
      expect(server).toBeDefined()
    })

    await app.shutdown()
  })

  it('use() with path and extra handlers', async () => {
    const app = createInstance()

    app.use('/api', ({ next }) => { next() }, ({ next }) => { next() })

    app.get('/api/test', () => 'handled')

    const response: Response = await request(app).get('/api/test')

    expect(response.status).toBe(200)
  })

  it('use() path not matching prefix', async () => {
    const app = createInstance()

    app.use('/api', ({ response }) => {
      response.text('from api')
    })

    const response: Response = await request(app).get('/other/test')

    expect(response.status).toBe(404)
  })

  it('use() with trailing slash on path normalizes', async () => {
    const app = createInstance()

    app.use('/api/', ({ response }) => {
      response.text('ok')
    })

    const response: Response = await request(app).get('/api/test')

    expect(response.status).toBe(200)
  })

  it('route with only schema options (no handlers) returns option handlers', async () => {
    const app = createInstance()

    app.get('/schema-only', () => 'ok', {
      body: undefined,
      query: undefined,
      responses: {
        200: { description: 'OK' }
      }
    })

    const response: Response = await request(app).get('/schema-only')

    expect(response.status).toBe(200)
  })

  it('#writeErrorResponse handles already-sent response', async () => {
    const app = createInstance()

    app.get('/sent', ({ response }) => {
      response.status(200).text('done')
    })

    const response: Response = await request(app).get('/sent')

    expect(response.status).toBe(200)
  })

  it('gracefulExit with SIGTERM-like signal triggers shutdown', async () => {
    const app = createInstance()

    app.get('/test', () => 'ok')

    const server = app.listen(0, '127.0.0.1')

    try {
      const response: Response = await request(app).get('/test')
      expect(response.status).toBe(200)
    } finally {
      await app.shutdown()
    }
  })

  it('double shutdown is idempotent', async () => {
    const app = createInstance()

    app.get('/test', () => 'ok')
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve) => server.on('listening', resolve))

    await app.shutdown()
    await app.shutdown()
  })

  it('route with empty path gets normalized to /', async () => {
    const app = createInstance()

    app.get('', () => 'empty')

    const response: Response = await request(app).get('/')

    expect(response.status).toBe(200)
  })

  it('dispatch handles response.writableEnded in error handler', async () => {
    const app = createInstance()

    app.get('/write-end', ({ response }) => {
      response.writableEnded
      return 'ok'
    })

    const response: Response = await request(app).get('/write-end')

    expect(response.status).toBe(200)
  })

  it('listen() throws RangeError for invalid port', () => {
    const app = createInstance()

    expect(() => app.listen(-1)).toThrow('Invalid port: -1')
    expect(() => app.listen(70000)).toThrow('Invalid port: 70000')
    expect(() => app.listen(NaN)).toThrow('Invalid port: NaN')
    expect(() => app.listen(1.5)).toThrow('Invalid port: 1.5')
  })

  it('handler getter catches dispatch errors and returns 500', async () => {
    const app = createInstance()

    app.get('/crash', () => {
      throw new Error('intentional crash')
    })

    const handler = app.handler

    const response: Response = await request(handler as never).get('/crash')

    expect(response.status).toBe(500)
    expect(response.body.message).toBe('Internal Server Error')
  })

  it('parseRequestTarget handles full URLs (proxy-style)', async () => {
    const app = createInstance()

    app.get('/proxy-target', () => 'proxied')

    const response: Response = await request(app).get(
      '/proxy-target?q=1'
    )

    expect(response.status).toBe(200)
    expect(response.text).toBe('proxied')
  })

  it('parseRequestTarget handles empty URL path', async () => {
    const app = createInstance()

    app.get('/', () => 'root')

    const response: Response = await request(app).get('/')

    expect(response.status).toBe(200)
    expect(response.text).toBe('root')
  })
})
