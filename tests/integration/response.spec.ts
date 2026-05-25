import { describe, expect, test } from '@jest/globals'
import request, { type Response } from 'supertest'

import { hyperin } from '#/instance'

type JsonResponse = {
  ok: boolean
}

describe('Response integration', () => {
  test('response.json sends content-type and content-length', async () => {
    const app = hyperin()
    app.get('/json', ({ response }) => {
      response.status(201).json({ ok: true })
    })

    const response: Response = await request(app).get('/json')

    expect(response.status).toBe(201)
    expect(response.headers['content-type']).toContain('application/json')
    expect(response.headers['content-length']).toBe(
      String(Buffer.byteLength(JSON.stringify({ ok: true })))
    )
    expect(response.body as JsonResponse).toEqual({ ok: true })
  })

  test('response.redirect defines location', async () => {
    const app = hyperin()
    app.get('/from', ({ response }) => {
      response.redirect('/to', 301)
    })

    const response: Response = await request(app)
      .get('/from')
      .redirects(0)
      .ok((res) => res.status < 400)

    expect(response.status).toBe(301)
    expect(response.headers.location).toBe('/to')
  })

  test('response.cookie serializes options', async () => {
    const app = hyperin()
    app.get('/cookie', ({ response }) => {
      response.cookie('token', 'abc 123', {
        httpOnly: true,
        secure: true,
        sameSite: 'Strict',
        maxAge: 60
      })
      response.send('ok')
    })

    const response: Response = await request(app).get('/cookie')

    const setCookie = response.headers['set-cookie']?.[0] ?? ''
    expect(setCookie).toContain('token=abc%20123')
    expect(setCookie).toContain('Path=/')
    expect(setCookie).toContain('Max-Age=60')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('Secure')
    expect(setCookie).toContain('SameSite=Strict')
  })

  test('response.send with Buffer sends octet-stream', async () => {
    const app = hyperin()
    app.get('/buffer', ({ response }) => {
      response.send(Buffer.from('abc'))
    })

    const response: Response = await request(app).get('/buffer')

    expect(response.headers['content-type']).toBe('application/octet-stream')
    expect(Buffer.isBuffer(response.body)).toBe(true)
    expect((response.body as Buffer).toString('utf8')).toBe('abc')
  })

  test('HEAD requests reuse GET routes without sending a body', async () => {
    const app = hyperin()

    app.get('/head-fallback', () => 'payload')

    const response: Response = await request(app).head('/head-fallback')

    expect(response.status).toBe(200)
    expect(response.headers['content-length']).toBe(
      String(Buffer.byteLength('payload'))
    )
    expect(response.text).toBeUndefined()
  })

  test('204 responses do not send a body', async () => {
    const app = hyperin()

    app.get('/no-content', ({ response }) => {
      response.status(204).send('should-not-be-sent')
    })

    const response: Response = await request(app).get('/no-content')

    expect(response.status).toBe(204)
    expect(response.text).toBe('')
  })

  test('205 responses do not send a body', async () => {
    const app = hyperin()

    app.get('/reset-content', ({ response }) => {
      response.status(205).json({ ignored: true })
    })

    const response: Response = await request(app).get('/reset-content')

    expect(response.status).toBe(205)
    expect(response.text).toBe('')
  })

  test('304 responses do not send a body', async () => {
    const app = hyperin()

    app.get('/not-modified', ({ response }) => {
      response.status(304).html('<h1>ignored</h1>')
    })

    const response: Response = await request(app).get('/not-modified')

    expect(response.status).toBe(304)
    expect(response.text).toBe('')
  })
})
