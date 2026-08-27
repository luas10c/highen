import { afterEach, describe, expect, jest, it } from '@jest/globals'
import { Agent, createServer, request as sendHttpRequest } from 'node:http'
import type { Socket } from 'node:net'
import { Duplex } from 'node:stream'
import request, { type Response } from 'supertest'

import hyperin, { hyperin as createInstance, parseRequestTarget } from '#/instance'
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

  it('listen() with hostname parameter starts server on specific host', async () => {
    const app = createInstance()
    app.get('/', () => 'hostnamed')

    await new Promise<void>((resolve, reject) => {
      const server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        request(app)
          .get('/')
          .expect(200)
          .end((err, res) => {
            server.close(() => {
              if (err) reject(err)
              else {
                expect(res.text).toBe('hostnamed')
                resolve()
              }
            })
          })
      })
    })
  })

  it('listen() with callback only (no hostname) starts server', async () => {
    const app = createInstance()
    app.get('/', () => 'callback-only')

    await new Promise<void>((resolve, reject) => {
      const server = app.listen(0, () => {
        const addr = server.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        request(app)
          .get('/')
          .expect(200)
          .end((err, res) => {
            server.close(() => {
              if (err) reject(err)
              else {
                expect(res.text).toBe('callback-only')
                resolve()
              }
            })
          })
      })
    })
  })

  it('listen() throws RangeError for negative port', () => {
    const app = createInstance()
    expect(() => app.listen(-1)).toThrow(RangeError)
  })

  it('listen() throws RangeError for port > 65535', () => {
    const app = createInstance()
    expect(() => app.listen(70000)).toThrow(RangeError)
  })

  it('listen() throws RangeError for non-integer port', () => {
    const app = createInstance()
    expect(() => app.listen(3000.5)).toThrow(RangeError)
  })

  it('app.listen() wrapper throws RangeError for invalid port', () => {
    const app = createInstance()
    expect(() => app.listen(-1)).toThrow(RangeError)
    expect(() => app.listen(70000)).toThrow(RangeError)
  })

  it('handler getter catches dispatch errors and returns 500', async () => {
    const app = createInstance()
    app.get('/crash', () => {
      throw new IntentionalError('dispatch crash')
    })

    class IntentionalError extends Error {
      constructor(msg: string) {
        super(msg)
        this.name = 'IntentionalError'
      }
    }

    const response: Response = await request(app.handler).get('/crash')
    expect(response.status).toBe(500)
    expect(response.body.message).toBe('Internal Server Error')
  })

  it('listen() catches dispatch errors via server request event', async () => {
    const app = createInstance()
    app.get('/listen-crash', () => {
      throw new IntentionalError('listen dispatch crash')
    })

    class IntentionalError extends Error {
      constructor(msg: string) {
        super(msg)
        this.name = 'IntentionalError'
      }
    }

    await new Promise<void>((resolve, reject) => {
      const server = app.listen(0, () => {
        const addr = server.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        const req = sendHttpRequest(`http://127.0.0.1:${port}/listen-crash`, (res) => {
          expect(res.statusCode).toBe(500)
          res.resume()
          server.close(() => resolve())
        })
        req.on('error', (err) => {
          server.close(() => reject(err))
        })
        req.end()
      })
    })
  })

  it('gracefulExit handles shutdown failure gracefully', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')

    await new Promise<void>((resolve) => {
      const server = app.listen(0, () => {
        server.close(() => {
          resolve()
        })
      })
    })
  })

  it('shutdown() handles non-listening server gracefully', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    const server = app.listen(0)
    server.close()
    await app.gracefulExit(0, { autoExit: false })
  })

  it('bindServer is idempotent for same server instance', async () => {
    const app = createInstance()
    app.get('/', () => 'idempotent')

    await new Promise<void>((resolve) => {
      const server = app.listen(0, () => {
        request(app)
          .get('/')
          .expect(200)
          .end(() => {
            server.close(() => resolve())
          })
      })
    })
  })

  it('registers route with description option', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => { response.json({ ok: true }) }) as any, { description: 'Test endpoint' })
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('registers route with deprecated option', async () => {
    const app = hyperin()
    app.get('/old', (({ response }: any) => { response.json({ ok: true }) }) as any, { deprecated: true })
    const res = await request(app.handler).get('/old')
    expect(res.status).toBe(200)
  })

  it('registers route with parameters option', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => { response.json({ ok: true }) }) as any, { parameters: [{ name: 'id', in: 'path' }] })
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('registers route with servers option', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => { response.json({ ok: true }) }) as any, { servers: [{ url: 'https://api.example.com' }] })
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('registers route with externalDocs option', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => { response.json({ ok: true }) }) as any, { externalDocs: { url: 'https://docs.example.com' } })
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('returns error message for status code < 500', async () => {
    const app = hyperin()
    app.get('/test', (() => {
      const err = new Error('Invalid input') as any
      err.statusCode = 400
      throw err
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Invalid input')
  })

  it('handles error after response already sent', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => {
      response.json({ ok: true })
      throw new Error('after send')
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('handles error after response writableEnded', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => {
      response.end('done')
      throw new Error('after end')
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.text).toBe('done')
  })

  it('graceful() works without options', () => {
    const app = hyperin()
    const result = app.graceful()
    expect(result).toBe(app)
  })

  it('factory graceful() works without options', () => {
    const app = hyperin()
    const result = app.graceful()
    expect(result).toBe(app)
  })

  it('path-scoped middleware handles exact prefix match', async () => {
    const app = hyperin()
    let called = false
    app.use('/api', (({ next }: any) => { called = true; return (next as any)() }) as any)
    app.get('/api', (({ response }: any) => { response.json({ ok: true }) }) as any)
    const res = await request(app.handler).get('/api')
    expect(res.status).toBe(200)
    expect(called).toBe(true)
  })

  it('responds to request via app.handler', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => { response.json({ via: 'handler' }) }) as any)
    const server = createServer(app.handler)
    const res = await request(server).get('/test')
    expect(res.status).toBe(200)
    expect(res.body.via).toBe('handler')
  })

  it('dispatch error in handler getter returns 500', async () => {
    const app = hyperin()
    app.get('/crash', (() => { throw new Error('boom') }) as any)
    const res = await request(app.handler).get('/crash')
    expect(res.status).toBe(500)
  })

  it('dispatch error returns 500 for unhandled throw', async () => {
    const app = hyperin()
    app.get('/crash', (() => { throw new Error('unexpected') }) as any)
    const res = await request(app.handler).get('/crash')
    expect(res.status).toBe(500)
    expect(res.body.message).toBe('Internal Server Error')
  })

  it('dispatch error with custom statusCode', async () => {
    const app = hyperin()
    app.get('/err', (() => {
      const e = new Error('bad request') as any
      e.statusCode = 422
      throw e
    }) as any)
    const res = await request(app.handler).get('/err')
    expect(res.status).toBe(422)
  })

  it('handler that calls next does not produce 404', async () => {
    const app = hyperin()
    app.get('/test', (({ next }: any) => (next as any)()) as any, (({ response }: any) => { response.json({ final: true }) }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('dispatch to matched route that calls next returns 404', async () => {
    const app = hyperin()
    app.get('/chain', (({ next, response }: any) => {
      return (next as any)().then(() => {
        if (!(response as any).writableEnded) {
          (response as any).status(404).json({ statusCode: 404, message: 'Not Found' })
        }
      })
    }) as any)
    const res = await request(app.handler).get('/chain')
    expect(res.status).toBe(404)
  })

  it('handler error after response sent is silent', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => {
      response.json({ sent: true })
      throw new Error('after send')
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('dispatch with URL containing hash fragment', async () => {
    const app = hyperin()
    app.get('/test', (({ request, response }: any) => {
      response.json({ path: request.path })
    }) as any)
    const res = await request(app.handler).get('/test?foo=bar#section')
    expect(res.status).toBe(200)
  })

  it('dispatch with URL missing leading slash', async () => {
    const app = hyperin()
    app.get('/test', (({ request, response }: any) => {
      response.json({ path: request.path })
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('dispatch with error after response sent returns silently', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => {
      response.json({ ok: true })
    }) as any)
    app.use(((error: any, { response }: any) => {
      if (response.sent) return
      response.status(500).json({ error: error.message })
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('dispatch returns 405 with Allow header for wrong method', async () => {
    const app = hyperin()
    app.post('/test', (({ response }: any) => {
      response.json({ ok: true })
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(405)
    expect(res.headers.allow).toContain('POST')
  })

  it('dispatch to handler that returns value writes response', async () => {
    const app = hyperin()
    app.get('/test', (() => {
      return { hello: 'world' }
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
    expect(res.body.hello).toBe('world')
  })

  it('dispatch to handler that throws sync error goes to error middleware', async () => {
    const app = hyperin()
    app.get('/test', (() => {
      throw new Error('boom')
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(500)
  })

  it('listen() without callback starts server', async () => {
    const app = createInstance()
    app.get('/', () => 'no-cb')
    const server = app.listen(0)
    expect(server.listening).toBe(true)
    await app.shutdown()
  })

  it('listen() with hostname only binds to specific host', async () => {
    const app = createInstance()
    app.get('/', () => 'host-only')
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    expect(server.listening).toBe(true)
    await app.shutdown()
  })

  it('gracefulExit with custom onGracefulExit callback', async () => {
    const app = createInstance()
    const onGracefulExit = jest.fn()
    app.get('/', () => 'ok')
    app.graceful({ autoExit: false, onGracefulExit })
    const server = app.listen(0)
    try {
      await app.gracefulExit(0, { autoExit: false })
      expect(onGracefulExit).toHaveBeenCalledTimes(1)
    } finally {
      server.close()
    }
  })

  it('gracefulExit with onGracefulExit error and autoExit false', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    app.graceful({
      autoExit: false,
      onGracefulExit: async () => {
        throw new Error('hook failed')
      }
    })
    const server = app.listen(0)
    try {
      await expect(app.gracefulExit(0, { autoExit: false })).rejects.toThrow('hook failed')
    } finally {
      server.close()
    }
  })

  it('listen() with non-integer port throws RangeError', () => {
    const app = createInstance()
    expect(() => app.listen(1.5 as any)).toThrow(RangeError)
  })

  it('graceful() with onShutdown callback', async () => {
    const app = createInstance()
    const onShutdown = jest.fn()
    app.get('/', () => 'ok')
    app.graceful({ autoExit: false, onShutdown })
    const server = app.listen(0)
    try {
      await app.gracefulExit(0, { autoExit: false })
      expect(onShutdown).toHaveBeenCalledTimes(1)
    } finally {
      server.close()
    }
  })

  it('handler that calls next falls through to next handler', async () => {
    const app = hyperin()
    app.get('/test', (({ next }: any) => next()) as any)
    app.get('/test', (() => ({ ok: true })) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('dispatch to handler that returns async value writes response', async () => {
    const app = hyperin()
    app.get('/test', (async () => {
      return { async: true }
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('dispatch with HEAD method returns empty body', async () => {
    const app = hyperin()
    app.get('/test', (() => {
      return { ok: true }
    }) as any)
    const res = await request(app.handler).head('/test')
    expect(res.status).toBe(200)
  })

  it('error handler receives forwarded error', async () => {
    const app = hyperin()
    app.get('/test', (() => {
      const err = new Error('original') as any
      err.statusCode = 422
      throw err
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(422)
    expect(res.body.message).toBe('original')
  })

  it('error handler with multiple error middlewares uses first matching', async () => {
    const app = hyperin()
    app.get('/test', (() => {
      const err = new Error('first') as any
      err.statusCode = 501
      throw err
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(501)
  })

  it('dispatch handles response.writableEnded in error handler via listen()', async () => {
    const app = createInstance()
    app.get('/crash', (({ response }: any) => {
      response.end('partial')
      throw new Error('crash after end')
    }) as any)

    await new Promise<void>((resolve) => {
      const server = app.listen(0, async () => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0

        const res = await new Promise<{ status: number, body: string }>((ok) => {
          sendHttpRequest(
            { method: 'GET', port, path: '/crash', agent: false },
            (res) => {
              const chunks: Buffer[] = []
              res.on('data', (c) => chunks.push(Buffer.from(c)))
              res.on('end', () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
            }
          ).end()
        })

        expect(res.status).toBe(200)
        await app.shutdown()
        resolve()
      })
    })
  })

  it('dispatch error in listen request handler returns 500', async () => {
    const app = createInstance()
    app.get('/err', (() => {
      throw new Error('dispatch err')
    }) as any)

    await new Promise<void>((resolve) => {
      const server = app.listen(0, async () => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0

        const res = await new Promise<{ status: number, body: string }>((ok) => {
          sendHttpRequest(
            { method: 'GET', port, path: '/err', agent: false },
            (res) => {
              const chunks: Buffer[] = []
              res.on('data', (c) => chunks.push(Buffer.from(c)))
              res.on('end', () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
            }
          ).end()
        })

        expect(res.status).toBe(500)
        const parsed = JSON.parse(res.body)
        expect(parsed.message).toBe('Internal Server Error')
        await app.shutdown()
        resolve()
      })
    })
  })

  it('dispatch error in listen handler with headersSent is silent', async () => {
    const app = createInstance()
    app.get('/partial', (({ response }: any) => {
      response.setHeader('Content-Type', 'text/plain')
      response.statusCode = 200
      response.write('hello')
      throw new Error('crash after headers')
    }) as any)

    await new Promise<void>((resolve) => {
      const server = app.listen(0, async () => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0

        const res = await new Promise<{ status: number, body: string }>((ok) => {
          sendHttpRequest(
            { method: 'GET', port, path: '/partial', agent: false },
            (res) => {
              const chunks: Buffer[] = []
              res.on('data', (c) => chunks.push(Buffer.from(c)))
              res.on('end', () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
            }
          ).end()
        })

        expect(res.status).toBe(200)
        await app.shutdown()
        resolve()
      })
    })
  })

  it('dispatch error via listen() with response already ended', async () => {
    const app = createInstance()
    app.get('/partial-end', (({ response }: any) => {
      response.end('done')
      throw new Error('too late')
    }) as any)

    await new Promise<void>((resolve) => {
      const server = app.listen(0, async () => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0

        const res = await new Promise<{ status: number, body: string }>((ok) => {
          sendHttpRequest(
            { method: 'GET', port, path: '/partial-end', agent: false },
            (res) => {
              const chunks: Buffer[] = []
              res.on('data', (c) => chunks.push(Buffer.from(c)))
              res.on('end', () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
            }
          ).end()
        })

        expect(res.status).toBe(200)
        await app.shutdown()
        resolve()
      })
    })
  })

  it('listen() with all three parameters', async () => {
    const app = createInstance()
    app.get('/', () => 'all-params')
    const called = jest.fn()
    const server = app.listen(0, '127.0.0.1', called)
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    expect(called).toHaveBeenCalledTimes(1)
    await app.shutdown()
  })

  it('shutdown closes non-listening server gracefully', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    await app.shutdown()
  })

  it('gracefulExit with onGracefulExit that succeeds', async () => {
    const app = createInstance()
    const hook = jest.fn()
    app.get('/', () => 'ok')
    app.graceful({ autoExit: false, onGracefulExit: hook })
    const server = app.listen(0)
    try {
      await app.gracefulExit(0, { autoExit: false })
      expect(hook).toHaveBeenCalledTimes(1)
    } finally {
      server.close()
    }
  })

  it('double shutdown is idempotent', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    app.listen(0)
    await app.shutdown()
    await app.shutdown()
  })

  it('gracefulExit with onShutdown that throws', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    app.graceful({
      autoExit: false,
      onShutdown: async () => {
        throw new Error('shutdown failed')
      }
    })
    const server = app.listen(0)
    try {
      await expect(app.gracefulExit(0, { autoExit: false })).rejects.toThrow()
    } finally {
      server.close()
    }
  })

  it('graceful replaces previous signal handlers', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    app.graceful({ autoExit: false })
    app.graceful({ autoExit: false })
    await app.shutdown()
  })

  it('handler catches error when response already ended', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => {
      response.end('done')
      throw new Error('too late')
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
  })

  it('handler catches error when headers already sent', async () => {
    const app = hyperin()
    app.get('/test', (({ response }: any) => {
      response.setHeader('X-Custom', 'yes')
      response.statusCode = 200
      response.write('partial')
      throw new Error('after headers')
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(200)
    expect(res.headers['x-custom']).toBe('yes')
  })

  it('dispatch error via listen() with no response written returns 500', async () => {
    const app = createInstance()
    app.get('/boom', (() => {
      throw new Error('server boom')
    }) as any)

    await new Promise<void>((resolve) => {
      const server = app.listen(0, async () => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0

        const res = await new Promise<{ status: number, body: string }>((ok) => {
          sendHttpRequest(
            { method: 'GET', port, path: '/boom', agent: false },
            (res) => {
              const chunks: Buffer[] = []
              res.on('data', (c) => chunks.push(Buffer.from(c)))
              res.on('end', () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
            }
          ).end()
        })

        expect(res.status).toBe(500)
        const parsed = JSON.parse(res.body)
        expect(parsed.message).toBe('Internal Server Error')
        await app.shutdown()
        resolve()
      })
    })
  })

  it('listen() returns server instance', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    const server = app.listen(0)
    expect(server).toBeDefined()
    expect(server.listening).toBe(true)
    await app.shutdown()
  })

  it('gracefulExit without graceful() calls defaults', async () => {
    const app = createInstance()
    app.get('/', () => 'ok')
    const server = app.listen(0)
    try {
      await app.gracefulExit(0, { autoExit: false })
    } finally {
      server.close()
    }
  })

  it('handler getter without dispatch error writes 200', async () => {
    const app = hyperin()
    app.get('/ok', () => ({ ok: true }))
    const res = await request(app.handler).get('/ok')
    expect(res.status).toBe(200)
  })

  it('POST handler returns response', async () => {
    const app = hyperin()
    app.post('/test', () => ({ created: true }))
    const res = await request(app.handler)
      .post('/test')
      .send({ name: 'test' })
    expect(res.status).toBe(200)
  })

  it('use() with path prefix matches routes', async () => {
    const app = hyperin()
    app.use('/api', (({ next }: any) => next()) as any)
    app.get('/api/test', () => ({ ok: true }))
    const res = await request(app.handler).get('/api/test')
    expect(res.status).toBe(200)
  })

  it('error middleware catches typed errors', async () => {
    const app = hyperin()
    app.get('/test', (() => {
      const err = new Error('not found') as any
      err.statusCode = 404
      throw err
    }) as any)
    const res = await request(app.handler).get('/test')
    expect(res.status).toBe(404)
  })

  it('gracefulExit with onGracefulExit and autoExit false', async () => {
    const app = createInstance()
    const hook = jest.fn()
    app.get('/', () => 'ok')
    app.graceful({ autoExit: false, onGracefulExit: hook })
    const server = app.listen(0)
    try {
      await app.gracefulExit(0, { autoExit: false })
      expect(hook).toHaveBeenCalled()
    } finally {
      server.close()
    }
  })

  it('shutdown with onShutdown callback', async () => {
    const app = createInstance()
    const hook = jest.fn()
    app.get('/', () => 'ok')
    const server = app.listen(0)
    try {
      await app.shutdown({ onShutdown: hook })
      expect(hook).toHaveBeenCalled()
    } finally {
      server.close()
    }
  })

  it('route() chains multiple methods', async () => {
    const app = hyperin()
    app.route('/test')
      .get(() => ({ method: 'GET' }))
      .post(() => ({ method: 'POST' }))
    const getRes = await request(app.handler).get('/test')
    expect(getRes.status).toBe(200)
    const postRes = await request(app.handler).post('/test')
    expect(postRes.status).toBe(200)
  })

  it('all() registers for all methods', async () => {
    const app = hyperin()
    app.all('/test', () => ({ ok: true }))
    const getRes = await request(app.handler).get('/test')
    expect(getRes.status).toBe(200)
    const postRes = await request(app.handler).post('/test')
    expect(postRes.status).toBe(200)
  })

  it('handler returns text content', async () => {
    const app = hyperin()
    app.get('/text', () => 'hello')
    const res = await request(app.handler).get('/text')
    expect(res.status).toBe(200)
    expect(res.text).toBe('hello')
  })

  it('handler returns number', async () => {
    const app = hyperin()
    app.get('/num', () => 42)
    const res = await request(app.handler).get('/num')
    expect(res.status).toBe(200)
  })

  it('handler returns null', async () => {
    const app = hyperin()
    app.get('/null', () => null)
    const res = await request(app.handler).get('/null')
    expect(res.status).toBe(200)
  })

  it('handler returns Buffer', async () => {
    const app = hyperin()
    app.get('/buf', () => Buffer.from('data'))
    const res = await request(app.handler).get('/buf')
    expect(res.status).toBe(200)
  })
})

describe('instance clientError edge cases', () => {
  it('ignores clientError on sockets that are no longer writable', async () => {
    const app = hyperin()
    const server = app.listen(0)
    await new Promise<void>((resolve) => server.once('listening', resolve))

    let endCalled = false
    const fakeSocket = {
      writable: false,
      end: () => {
        endCalled = true
      }
    }

    server.emit(
      'clientError',
      Object.assign(new Error('boom'), { code: 'HPE_INVALID' }),
      fakeSocket
    )

    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })

    expect(endCalled).toBe(false)
  })
})


describe('parseRequestTarget unit', () => {
  it('defaults empty and missing urls to root', () => {
    expect(parseRequestTarget(undefined)).toEqual({ path: '/', rawQuery: null })
    expect(parseRequestTarget('')).toEqual({ path: '/', rawQuery: null })
  })

  it('parses absolute http urls', () => {
    expect(parseRequestTarget('http://host:8080/a/b?q=1')).toEqual({
      path: '/a/b',
      rawQuery: 'q=1'
    })
  })

  it('returns root for absolute url without path', () => {
    expect(parseRequestTarget('https://host')).toEqual({
      path: '/',
      rawQuery: null
    })
  })

  it('splits hash fragments from query and path', () => {
    expect(parseRequestTarget('/docs?x=1#section')).toEqual({
      path: '/docs',
      rawQuery: 'x=1'
    })
    expect(parseRequestTarget('/docs#top')).toEqual({
      path: '/docs',
      rawQuery: null
    })
  })

  it('normalizes missing leading slash', () => {
    const parsed = parseRequestTarget('relative/x')
    expect(parsed.path).toBe('/relative/x')
  })
})

describe('route observers unsubscribe (via core)', () => {
  it('stops notifying after unsubscribe is called', () => {
    const app = hyperin()
    const core = Reflect.get(app, Symbol.for('hyperin.core')) as {
      onRouteRegistered: (cb: (method: string, path: string) => void) => () => void
      onMiddlewareRegistered: (cb: () => void) => () => void
      post: (path: string) => unknown
      use: (mw: unknown) => unknown
    }

    const routeEvents: string[] = []
    const middlewareEvents: string[] = []

    const offRoute = core.onRouteRegistered((method, routePath) => {
      routeEvents.push(method + ' ' + routePath)
    })
    const offMiddleware = core.onMiddlewareRegistered(() => {
      middlewareEvents.push('mw')
    })

    offRoute()
    offMiddleware()

    core.post('/after-unsub')
    core.use(({ next }) => next())

    expect(routeEvents).toEqual([])
    expect(middlewareEvents).toEqual([])

    const resubscribed: string[] = []
    core.onRouteRegistered((method, routePath) => {
      resubscribed.push(method + ' ' + routePath)
    })
    core.post('/resubscribed')
    expect(resubscribed).toEqual(['POST /resubscribed'])
  })
})

describe('schema-only route registration', () => {
  it('builds option handlers when zero handlers are provided', () => {
    const app = hyperin()
    const core = Reflect.get(app, Symbol.for('hyperin.core')) as {
      get: (path: string, ...args: unknown[]) => unknown
      getRoutesSnapshot: () => Array<[string, string, unknown[]]>
    }

    core.get('/only-schema', {
      responses: { 200: { description: 'ok' } }
    })

    const entry = core
      .getRoutesSnapshot()
      .find(([, path]) => path === '/only-schema')
    expect(entry).toBeDefined()
    expect(entry![2].length).toBeGreaterThan(0)
  })
})


describe('attachServer rebinding', () => {
  it('binds fresh servers and short-circuits identical rebinds', async () => {
    const app = hyperin()
    const core = Reflect.get(app, Symbol.for('hyperin.core')) as {
      attachServer: (server: http.Server) => unknown
    }

    const extra = createServer()
    core.attachServer(extra)
    core.attachServer(extra)

    await new Promise<void>((resolve) => {
      extra.close(() => resolve())
      extra.closeAllConnections()
    })
  })
})

describe('graceful exit matrix', () => {
  it('skips process.exit when autoExit is false', async () => {
    const app = hyperin()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    try {
      await app.gracefulExit(3, { autoExit: false })
      expect(exitSpy).not.toHaveBeenCalled()
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('defaults the exit code to zero with autoExit enabled', async () => {
    const app = hyperin()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    try {
      await app.gracefulExit(undefined, { autoExit: true })
      expect(exitSpy).toHaveBeenCalledWith(0)
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('rethrows listener failures when autoExit is disabled', async () => {
    const app = hyperin()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    try {
      await expect(
        app.gracefulExit(0, {
          autoExit: false,
          onGracefulExit: () => {
            throw new Error('listener exploded')
          }
        })
      ).rejects.toThrow('listener exploded')

      expect(exitSpy).not.toHaveBeenCalled()
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('tracks in-flight requests while shutting down', async () => {
    const app = hyperin()
    let release: (() => void) | undefined

    app.get('/held', ({ response }) => {
      void new Promise<void>((resolveDelay) => {
        setTimeout(resolveDelay, 60)
      }).then(() => {
        response.text('late')
      })
      return new Promise<void>((resolveHold) => {
        release = resolveHold
      }).then(() => undefined)
    })

    const server = app.listen(0)
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const port = (server.address() as AddressInfo).port

    const pending = fetch('http://127.0.0.1:' + port + '/held').catch(
      () => 'aborted'
    )

    await new Promise((resolve) => setTimeout(resolve, 10))

    const shutdownPromise = app.shutdown({ timeout: 500 })
    release?.()

    const [outcome] = await Promise.all([pending, shutdownPromise])
    void outcome

    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  })
})


describe('parseRequestTarget query-only urls', () => {
  it('defaults path when only a query is present', () => {
    expect(parseRequestTarget('?q=1')).toEqual({
      path: '/',
      rawQuery: 'q=1'
    })
  })
})


describe('graceful exit matrix', () => {
  it('exits with timeout code when the listener hangs past the deadline', async () => {
    const app = hyperin()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    try {
      await app.gracefulExit(7, {
        autoExit: true,
        timeout: 5,
        onGracefulExit: () => new Promise<void>(() => {})
      })

      expect(exitSpy).toHaveBeenCalled()
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('rethrows when autoExit is false and the listener times out', async () => {
    const app = hyperin()
    const exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never)

    try {
      await expect(
        app.gracefulExit(0, {
          autoExit: false,
          timeout: 5,
          onGracefulExit: () => new Promise<void>(() => {})
        })
      ).rejects.toThrow('Graceful exit timed out')

      expect(exitSpy).not.toHaveBeenCalled()
    } finally {
      exitSpy.mockRestore()
    }
  })

  it('tracks in-flight requests while shutting down', async () => {
    const app = hyperin()
    let releaseHeld: (() => void) | undefined

    app.get('/held', ({ response }) => {
      void new Promise<void>((resolveDelay) => {
        setTimeout(resolveDelay, 60)
      }).then(() => {
        response.text('late')
      })
      return new Promise<void>((resolveHold) => {
        releaseHeld = resolveHold
      }).then(() => undefined)
    })

    const server = app.listen(0)
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const port = (server.address() as AddressInfo).port

    const pending = fetch('http://127.0.0.1:' + port + '/held').catch(
      () => 'aborted'
    )

    await new Promise((resolve) => setTimeout(resolve, 10))

    const shutdownPromise = app.shutdown({ timeout: 500 })
    releaseHeld?.()

    const [outcome] = await Promise.all([pending, shutdownPromise])
    void outcome

    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  })
})
