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

  it('returns 200 when schema returns no value and no issues', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate() {
          return {}
        }
      }
    }

    app.use(json())
    app.use(validate.body(schema))

    app.post('/test', () => 'ok')

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ anything: true })

    expect(response.status).toBe(200)
    expect(response.text).toBe('ok')
  })

  it('field map handles schema returning no value and no issues', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate() {
          return {}
        }
      }
    }

    app.use(json())
    app.post('/test', ({ request }) => request.body, {
      body: { name: schema }
    })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ name: 'test' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({})
  })

  it('returns array details when issues are an array', async () => {
    const app = hyperin()
    const schema = {
      '~standard': {
        validate: () => ({
          issues: [{ message: 'Invalid' }, { message: 'Too short' }]
        })
      }
    }

    app.use(json())
    app.post('/test', () => 'never', { body: schema })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({})

    expect(response.status).toBe(422)
    expect(response.body.errors).toEqual([
      { message: 'Invalid' },
      { message: 'Too short' }
    ])
  })

  it('returns empty array when details is undefined', async () => {
    const app = hyperin()
    const schema = {
      '~standard': {
        validate: () => ({
          issues: undefined
        })
      }
    }

    app.use(json())
    app.post('/test', () => 'never', { body: schema })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({})

    expect(response.status).toBe(200)
  })

  it('wraps non-array details into array', async () => {
    const app = hyperin()
    const schema = {
      '~standard': {
        validate: () => ({
          issues: { message: 'Single error' }
        })
      }
    }

    app.use(json())
    app.post('/test', () => 'never', { body: schema })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({})

    expect(response.status).toBe(200)
  })

  it('returns data from result.value when no issues', async () => {
    const app = hyperin()
    const schema = {
      '~standard': {
        validate: (value: unknown) => ({
          value: { transformed: true, original: value }
        })
      }
    }

    app.use(json())
    app.use(validate.body(schema))

    app.post('/test', ({ request }) => request.body)

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ name: 'test' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ transformed: true, original: { name: 'test' } })
  })

  it('field map collects values from field schemas that return value', async () => {
    const app = hyperin()

    const fieldSchema = {
      '~standard': {
        validate: (value: unknown) => ({
          value: String(value).toUpperCase()
        })
      }
    }

    app.use(json())
    app.post('/test', ({ request }) => request.body, {
      body: { name: fieldSchema }
    })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ name: 'hello' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ name: 'HELLO' })
  })

  it('field map skips field when schema returns issues', async () => {
    const app = hyperin()

    const passSchema = {
      '~standard': {
        validate: (value: unknown) => ({
          value
        })
      }
    }

    const failSchema = {
      '~standard': {
        validate: () => ({
          issues: [{ message: 'Invalid field' }]
        })
      }
    }

    app.use(json())
    app.post('/test', () => 'never', {
      body: { name: passSchema, email: failSchema }
    })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({ name: 'test', email: 'bad' })

    expect(response.status).toBe(422)
    expect(response.body.errors).toEqual([{ message: 'Invalid field' }])
  })

  it('normalizes non-array validation details', async () => {
    const app = hyperin()
    const schema = {
      '~standard': {
        validate: () => ({
          issues: { message: 'bad', path: ['test'] }
        })
      }
    }

    app.use(json())
    app.post('/test', () => 'never', { body: schema })

    const response = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send({})

    expect(response.status).toBe(200)
  })
})
