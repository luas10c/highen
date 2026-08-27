import { describe, expect, it } from '@jest/globals'
import request from 'supertest'

import hyperin from '#/instance'
import {
  openapi,
  model,
  describeOperation,
  describeRequestParameters,
} from '#/openapi/index'

describe('openapi plugin integration', () => {
  it('tracks operations through describeRequestParameters middleware', async () => {
    const app = hyperin()
    openapi(app)

    app.get('/search', describeRequestParameters('query', {
      q: { type: 'string' },
      limit: { type: 'number' }
    }), () => ({ results: [] }))

    const res = await request(app).get('/search?q=test&limit=10')
    expect(res.status).toBe(200)
  })

  it('tracks operations through describeOperation middleware', async () => {
    const app = hyperin()
    openapi(app)

    app.post('/create-item', describeOperation({
      summary: 'Create item',
      description: 'Creates a new item',
      responses: { 201: { description: 'Created' } }
    }), ({ response }) => response.status(201).json({ id: 1 }))

    const res = await request(app)
      .post('/create-item')
      .set('Content-Type', 'application/json')
      .send('{"name":"test"}')

    expect(res.status).toBe(201)
  })

  it('serves openapi.json document with registered operations', async () => {
    const app = hyperin()
    openapi(app)

    app.get('/api-test', describeOperation({ summary: 'Test endpoint' }), () => 'ok')

    const docRes = await request(app).get('/openapi.json')
    expect(docRes.status).toBe(200)

    const doc = docRes.body
    expect(doc.openapi).toBeDefined()
    expect(doc.paths['/api-test']).toBeDefined()
  })

  it('registers models via model() into components', async () => {
    const app = hyperin()
    app.use(model({ Address: { type: 'object', properties: { street: { type: 'string' } } } }))
    openapi(app)

    app.get('/with-model', () => 'ok')

    await request(app).get('/with-model')
    const doc = await request(app).get('/openapi.json')
    expect(doc.status).toBe(200)
  })
})
