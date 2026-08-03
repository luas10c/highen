import { describe, expect, it } from '@jest/globals'
import request, { type Response } from 'supertest'

import { hyperin } from '#/instance'
import { json } from '#/middleware/body'
import { validate } from '#/validation'

function mockSchema() {
  return {
    '~standard': {
      validate(value: unknown) {
        return typeof value === 'string'
          ? { value }
          : { issues: [{ message: 'Expected string' }] }
      }
    }
  }
}

describe('validate middleware', () => {
  it('rejects non-object data when schema is a field map', async () => {
    const app = hyperin()

    app.use(json())
    app.post('/test', ({ request }) => request.body, {
      body: { name: mockSchema() }
    })

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send([1, 2, 3])

    expect(response.status).toBe(422)
    expect(response.body).toEqual({
      errors: [{ message: 'Expected object' }]
    })
  })

  it('skips validation when schema is not StandardSchema or field map (no-op)', async () => {
    const app = hyperin()

    app.use(json())
    app.post('/test', ({ request }) => request.body, {
      body: 'not-a-schema' as never
    })

    const response: Response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ anything: true })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ anything: true })
  })

  it('returns data when result.value is defined', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      }
    }

    app.use(json())
    app.use(validate.body(schema))

    app.post('/test', ({ request }) => {
      return request.body
    })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ name: 'test' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ name: 'test' })
  })
})
