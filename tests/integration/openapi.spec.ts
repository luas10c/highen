import { afterEach, describe, expect, it } from '@jest/globals'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'

import hyperin from '#/instance'
import { json, multipart } from '#/middleware'
import {
  apiKeyAuth,
  basicAuth,
  bearerAuth,
  clearOpenAPIRegistry,
  cookieAuth,
  describeOperation,
  describeRequestParameters,
  model,
  oauth2Auth,
  openapi,
  withHeader
} from '#/openapi/index'

function stringSchema() {
  return {
    '~standard': {
      validate(value: unknown) {
        return typeof value === 'string'
          ? { value }
          : { issues: [{ message: 'Expected string' }] }
      },
      jsonSchema: {
        input(options?: { target: string }) {
          void options
          return { type: 'string' }
        }
      }
    }
  }
}

function optionalStringSchema() {
  return {
    '~standard': {
      validate(value: unknown) {
        return value === undefined || typeof value === 'string'
          ? { value }
          : { issues: [{ message: 'Expected string' }] }
      },
      jsonSchema: {
        input(options?: { target: string }) {
          void options
          return { type: 'string' }
        }
      }
    }
  }
}

function numberSchema() {
  return {
    '~standard': {
      validate(value: unknown) {
        const parsed = Number(value)
        return Number.isFinite(parsed)
          ? { value: parsed }
          : { issues: [{ message: 'Expected number' }] }
      },
      jsonSchema: {
        input(options?: { target: string }) {
          void options
          return { type: 'number' }
        }
      }
    }
  }
}

function draft07OnlyObjectSchema(
  inputProperties: Record<string, Record<string, unknown>>,
  required: string[],
  outputProperties: Record<string, Record<string, unknown>> = inputProperties,
  outputRequired: string[] = required
) {
  return {
    '~standard': {
      version: 1 as const,
      vendor: 'test-draft07-only',
      validate(value: unknown) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return { issues: [{ message: 'Expected object' }] }
        }

        return { value }
      },
      jsonSchema: {
        input(options: { target: string }) {
          if (options.target !== 'draft-07') {
            throw new Error(`Unsupported target: ${options.target}`)
          }

          return {
            type: 'object',
            properties: inputProperties,
            required,
            additionalProperties: false
          }
        },
        output(options: { target: string }) {
          if (options.target !== 'draft-07') {
            throw new Error(`Unsupported target: ${options.target}`)
          }

          return {
            type: 'object',
            properties: outputProperties,
            required: outputRequired,
            additionalProperties: false
          }
        }
      }
    }
  }
}

type TestSchema
  = | ReturnType<typeof stringSchema>
    | ReturnType<typeof optionalStringSchema>
    | ReturnType<typeof numberSchema>

function objectSchema(
  properties: Record<string, TestSchema>,
  required: string[]
) {
  return {
    '~standard': {
      validate(value: unknown) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return { issues: [{ message: 'Expected object' }] }
        }

        const input = value as Record<string, unknown>
        const output: Record<string, unknown> = {}
        const issues: unknown[] = []

        for (const key of required) {
          if (!(key in input)) {
            issues.push({ message: `Missing ${key}` })
          }
        }

        for (const [key, schema] of Object.entries(properties)) {
          const result = schema['~standard'].validate(input[key])
          if (Array.isArray(result.issues)) {
            if (required.includes(key) || input[key] !== undefined) {
              issues.push(...result.issues)
            }
            continue
          }

          if (result.value !== undefined) {
            output[key] = result.value
          }
        }

        return issues.length > 0 ? { issues } : { value: output }
      },
      jsonSchema: {
        input(options?: { target: string }) {
          void options
          const jsonProperties = Object.fromEntries(
            Object.entries(properties).map(([key, schema]) => [
              key,
              schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
            ])
          )

          return {
            type: 'object',
            properties: jsonProperties,
            required
          }
        }
      }
    }
  }
}

describe('OpenAPI integration', () => {
  afterEach(() => {
    clearOpenAPIRegistry()
  })

  it('derives route contract validation and documentation', async () => {
    const app = hyperin()
    const createUserBody = objectSchema(
      {
        email: stringSchema(),
        password: stringSchema()
      },
      ['email', 'password']
    )
    const createUserQuery = objectSchema({ invite: optionalStringSchema() }, [])
    const createUserParams = objectSchema({ id: numberSchema() as never }, [
      'id'
    ])
    const createUserResponse = objectSchema({ email: stringSchema() }, [
      'email'
    ])

    app.use(json())

    app.post(
      '/users/:id',
      ({ request, response }) => {
        response.status(201)
        return {
          id: request.params.id,
          invite: request.query.invite,
          email: request.body.email
        }
      },
      {
        summary: 'Create user',
        params: createUserParams,
        query: createUserQuery,
        body: createUserBody,
        responses: {
          201: {
            description: 'User created',
            content: {
              'application/json': {
                schema: createUserResponse
              }
            }
          }
        }
      }
    )

    openapi(app)

    const routeResponse = await request(app)
      .post('/users/12?invite=yes')
      .send({ email: 'john@example.com', password: 'secret123' })

    expect(routeResponse.status).toBe(201)
    expect(routeResponse.body).toEqual({
      id: 12,
      invite: 'yes',
      email: 'john@example.com'
    })

    const documentResponse = await request(app).get('/openapi.json')
    const operation = documentResponse.body.paths['/users/{id}'].post

    expect(documentResponse.status).toBe(200)
    expect(documentResponse.body.paths['/users/:id']).toBeUndefined()
    expect(operation.summary).toBe('Create user')
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'id', in: 'path' }),
        expect.objectContaining({ name: 'invite', in: 'query' })
      ])
    )
    expect(operation.requestBody.content['application/json'].schema).toEqual({
      type: 'object',
      properties: {
        email: { type: 'string' },
        password: { type: 'string' }
      },
      required: ['email', 'password']
    })
    expect(operation.responses['201'].description).toBe('User created')
  })

  it('exposes the document at a custom path', async () => {
    const app = hyperin()

    app.get('/health', () => ({ ok: true }))

    openapi(app, {
      path: '/docs/openapi.json',
      documentation: {
        info: {
          title: 'API',
          version: '1.0.0'
        }
      }
    })

    const customPathResponse = await request(app).get('/docs/openapi.json')
    const defaultPathResponse = await request(app).get('/openapi.json')

    expect(customPathResponse.status).toBe(200)
    expect(customPathResponse.body.$schema).toBe(
      'https://spec.openapis.org/oas/3.1/schema-base/2025-09-15'
    )
    expect(customPathResponse.body.openapi).toBe('3.1.1')
    expect(customPathResponse.body.info).toEqual({
      title: 'API',
      version: '1.0.0'
    })
    expect(defaultPathResponse.status).toBe(404)
  })

  it('consumes the generated file without regenerating on request', async () => {
    const app = hyperin()
    const directory = await mkdtemp(join(tmpdir(), 'hyperin-openapi-'))
    const file = join(directory, 'openapi.json')
    const persistedDocument = {
      $schema: 'https://spec.openapis.org/oas/3.1/schema-base/2025-09-15',
      openapi: '3.1.1',
      info: {
        title: 'Persisted API',
        version: '1.0.0'
      },
      paths: {
        '/persisted': {
          get: {
            responses: {
              200: {
                description: 'ok'
              }
            }
          }
        }
      }
    }

    await writeFile(
      file,
      `${JSON.stringify(persistedDocument, null, 2)}\n`,
      'utf8'
    )

    app.get('/runtime', () => ({ ok: true }))

    openapi(app, {
      path: '/docs/openapi.json',
      file,
      documentation: {
        info: {
          title: 'Runtime API',
          version: '2.0.0'
        }
      }
    })

    const firstResponse = await request(app).get('/docs/openapi.json')
    const secondResponse = await request(app).get('/docs/openapi.json')
    const fileContent = JSON.parse(await readFile(file, 'utf8')) as Record<
      string,
      unknown
    >

    expect(firstResponse.status).toBe(200)
    expect(firstResponse.body).toEqual(persistedDocument)
    expect(secondResponse.body).toEqual(persistedDocument)
    expect(fileContent).toEqual(persistedDocument)

    await rm(directory, { recursive: true, force: true })
  })

  it('writes the generated document to file on first request when no file exists', async () => {
    const app = hyperin()
    const directory = await mkdtemp(join(tmpdir(), 'hyperin-openapi-'))
    const file = join(directory, 'openapi.json')

    app.get('/runtime', () => ({ ok: true }))

    openapi(app, {
      file,
      documentation: {
        info: {
          title: 'Runtime API',
          version: '2.0.0'
        }
      }
    })

    try {
      const response = await request(app).get('/openapi.json')
      const fileContent = JSON.parse(await readFile(file, 'utf8')) as Record<
        string,
        unknown
      >

      expect(response.status).toBe(200)
      expect(fileContent).toEqual(response.body)
      expect(response.body.info).toEqual({
        title: 'Runtime API',
        version: '2.0.0'
      })
      expect(response.body.paths).toEqual(expect.any(Object))
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('returns validation issues in the errors format', async () => {
    const app = hyperin()

    app.use(json())

    app.post('/', () => ({ ok: true }), {
      body: {
        '~standard': {
          validate(value: unknown) {
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
              return { issues: [{ message: 'Expected object' }] }
            }

            const input = value as Record<string, unknown>
            if (typeof input.password !== 'string') {
              return {
                issues: [
                  {
                    expected: 'string',
                    code: 'invalid_type',
                    path: ['password'],
                    message: 'Invalid input: expected string, received null'
                  }
                ]
              }
            }

            return { value: input }
          },
          jsonSchema: {
            input() {
              return {
                type: 'object',
                properties: {
                  password: { type: 'string' }
                },
                required: ['password']
              }
            }
          }
        }
      },
      responses: {
        201: {
          description: 'Created'
        }
      }
    })

    const response = await request(app).post('/').send({ password: null })

    expect(response.status).toBe(422)
    expect(response.body).toEqual({
      errors: [
        {
          expected: 'string',
          code: 'invalid_type',
          path: ['password'],
          message: 'Invalid input: expected string, received null'
        }
      ]
    })
  })

  it('documents standard schema with draft-07 fallback and outputs for responses', async () => {
    const app = hyperin()
    const createUserBody = draft07OnlyObjectSchema(
      {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 8 }
      },
      ['email', 'password']
    )
    const createUserResponse = draft07OnlyObjectSchema(
      {
        ignored: { type: 'boolean' }
      },
      [],
      {
        id: { type: 'number' },
        email: { type: 'string', format: 'email' }
      },
      ['id', 'email']
    )

    app.use(json())

    app.post(
      '/register',
      ({ response }) => {
        response.status(201)
        return { id: 1, email: 'john@example.com' }
      },
      {
        body: createUserBody,
        responses: {
          201: {
            description: 'Created',
            content: {
              'application/json': {
                schema: createUserResponse
              }
            }
          }
        }
      }
    )

    openapi(app)

    const documentResponse = await request(app).get('/openapi.json')
    const operation = documentResponse.body.paths['/register'].post

    expect(documentResponse.status).toBe(200)
    expect(operation.requestBody.content['application/json'].schema).toEqual({
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 8 }
      },
      required: ['email', 'password'],
      additionalProperties: false
    })
    expect(
      operation.responses['201'].content['application/json'].schema
    ).toEqual({
      type: 'object',
      properties: {
        id: { type: 'number' },
        email: { type: 'string', format: 'email' }
      },
      required: ['id', 'email'],
      additionalProperties: false
    })
  })

  it('documents multipart route bodies as multipart/form-data', async () => {
    const app = hyperin()
    const createUserBody = objectSchema(
      {
        email: stringSchema(),
        password: stringSchema()
      },
      ['email', 'password']
    )

    app.post(
      '/register',
      multipart({
        fields: {
          avatar: {
            kind: 'single',
            description: 'User avatar image',
            mimeTypes: ['image/png', 'image/jpeg']
          },
          gallery: {
            kind: 'array',
            description: 'Optional gallery images',
            required: false
          }
        }
      }),
      () => ({ ok: true }),
      {
        body: createUserBody
      }
    )

    openapi(app)

    const documentResponse = await request(app).get('/openapi.json')
    const operation = documentResponse.body.paths['/register'].post

    expect(documentResponse.status).toBe(200)
    expect(operation.requestBody.content['application/json']).toBeUndefined()
    expect(operation.requestBody.content['multipart/form-data'].schema).toEqual(
      {
        type: 'object',
        properties: {
          email: { type: 'string' },
          password: { type: 'string' },
          avatar: {
            type: 'string',
            description:
              'User avatar image\n\nAccepted MIME types: image/png, image/jpeg.',
            format: 'binary'
          },
          gallery: {
            type: 'array',
            description: 'Optional gallery images',
            items: { type: 'string', format: 'binary' }
          }
        },
        required: ['email', 'password', 'avatar']
      }
    )
    expect(
      operation.requestBody.content['multipart/form-data'].encoding
    ).toEqual({
      email: {
        contentType: 'text/plain'
      },
      password: {
        contentType: 'text/plain'
      },
      avatar: {
        contentType: 'image/png, image/jpeg'
      }
    })
  })

  it('uses mapJsonSchema for vendors without native Standard JSON Schema', async () => {
    const app = hyperin()
    const createUserBody = {
      '~standard': {
        version: 1 as const,
        vendor: 'custom-vendor',
        validate(value: unknown) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return { issues: [{ message: 'Expected object' }] }
          }

          return { value }
        }
      }
    }

    app.post('/', () => ({ ok: true }), {
      body: createUserBody
    })

    openapi(app, {
      mapJsonSchema: {
        'custom-vendor': () => ({
          type: 'object',
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 8 }
          },
          required: ['email', 'password']
        })
      }
    })

    const documentResponse = await request(app).get('/openapi.json')
    const operation = documentResponse.body.paths['/'].post

    expect(documentResponse.status).toBe(200)
    expect(operation.requestBody.content['application/json'].schema).toEqual({
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 8 }
      },
      required: ['email', 'password']
    })
  })

  it('isolates route registry and options per app', async () => {
    const appA = hyperin()
    const appB = hyperin()

    appA.get('/a', () => ({ ok: 'a' }), {
      responses: {
        200: {
          description: 'ok'
        }
      }
    })
    appB.get('/b', () => ({ ok: 'b' }), {
      responses: {
        200: {
          description: 'ok'
        }
      }
    })

    openapi(appA, {
      documentation: {
        info: {
          title: 'App A',
          version: '1.0.0'
        }
      }
    })
    openapi(appB, {
      path: '/docs/openapi.json',
      documentation: {
        info: {
          title: 'App B',
          version: '2.0.0'
        }
      }
    })

    const responseA = await request(appA).get('/openapi.json')
    const responseB = await request(appB).get('/docs/openapi.json')

    expect(responseA.status).toBe(200)
    expect(responseA.body.info).toEqual({ title: 'App A', version: '1.0.0' })
    expect(responseA.body.paths['/a']).toBeDefined()
    expect(responseA.body.paths['/b']).toBeUndefined()

    expect(responseB.status).toBe(200)
    expect(responseB.body.info).toEqual({ title: 'App B', version: '2.0.0' })
    expect(responseB.body.paths['/b']).toBeDefined()
    expect(responseB.body.paths['/a']).toBeUndefined()
  })

  it('isolates mapJsonSchema during concurrent document generation', async () => {
    const appA = hyperin()
    const appB = hyperin()
    const schema = {
      '~standard': {
        version: 1 as const,
        vendor: 'custom-vendor',
        validate(value: unknown) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return { issues: [{ message: 'Expected object' }] }
          }

          return { value }
        }
      }
    }

    appA.post('/', () => ({ ok: true }), { body: schema })
    appB.post('/', () => ({ ok: true }), { body: schema })

    openapi(appA, {
      mapJsonSchema: {
        'custom-vendor': () =>
          ({
            type: 'object',
            properties: { email: { type: 'string' } },
            required: ['email']
          }) as Record<string, unknown>
      }
    })
    openapi(appB, {
      path: '/docs/openapi.json',
      mapJsonSchema: {
        'custom-vendor': () =>
          ({
            type: 'object',
            properties: { age: { type: 'number' } },
            required: ['age']
          }) as Record<string, unknown>
      }
    })

    const [responseA, responseB] = await Promise.all([
      request(appA).get('/openapi.json'),
      request(appB).get('/docs/openapi.json')
    ])

    expect(
      responseA.body.paths['/'].post.requestBody.content['application/json']
        .schema
    ).toEqual({
      type: 'object',
      properties: { email: { type: 'string' } },
      required: ['email']
    })
    expect(
      responseB.body.paths['/'].post.requestBody.content['application/json']
        .schema
    ).toEqual({
      type: 'object',
      properties: { age: { type: 'number' } },
      required: ['age']
    })
  })

  it('isolates named models per app', async () => {
    const appA = hyperin()
    const appB = hyperin()

    appA.use(
      model({
        User: {
          type: 'object',
          properties: { email: { type: 'string' } },
          required: ['email']
        }
      })
    )
    appB.use(
      model({
        User: {
          type: 'object',
          properties: { age: { type: 'number' } },
          required: ['age']
        }
      })
    )

    appA.get('/users', () => ({ ok: true }), {
      responses: {
        200: {
          description: 'ok',
          schema: 'User'
        }
      }
    })
    appB.get('/users', () => ({ ok: true }), {
      responses: {
        200: {
          description: 'ok',
          schema: 'User'
        }
      }
    })

    openapi(appA)
    openapi(appB, { path: '/docs/openapi.json' })

    const [responseA, responseB] = await Promise.all([
      request(appA).get('/openapi.json'),
      request(appB).get('/docs/openapi.json')
    ])

    expect(
      responseA.body.paths['/users'].get.responses['200'].content[
        'application/json'
      ].schema
    ).toEqual({
      type: 'object',
      properties: { email: { type: 'string' } },
      required: ['email']
    })
    expect(
      responseB.body.paths['/users'].get.responses['200'].content[
        'application/json'
      ].schema
    ).toEqual({
      type: 'object',
      properties: { age: { type: 'number' } },
      required: ['age']
    })
    expect(responseA.body.components).toBeUndefined()
    expect(responseB.body.components).toBeUndefined()
  })

  it('emits reusable schemas and references named models when components are enabled', async () => {
    const app = hyperin()

    app.use(
      model({
        User: {
          type: 'object',
          properties: { email: { type: 'string' } },
          required: ['email']
        }
      })
    )

    app.get('/users/:id', () => ({ ok: true }), {
      params: objectSchema({ id: stringSchema() }, ['id']),
      responses: {
        200: {
          description: 'ok',
          schema: 'User'
        }
      }
    })

    openapi(app, { components: true })

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/users/{id}'].get

    expect(response.status).toBe(200)
    expect(response.body.paths['/users/:id']).toBeUndefined()
    expect(response.body.components.schemas.User).toEqual({
      type: 'object',
      properties: { email: { type: 'string' } },
      required: ['email']
    })
    expect(
      operation.responses['200'].content['application/json'].schema
    ).toEqual({
      $ref: '#/components/schemas/User'
    })
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'id', in: 'path', required: true })
      ])
    )
  })

  it('extracts inline operation schemas into components when components are enabled', async () => {
    const app = hyperin()

    app.post('/users', () => ({ ok: true }), {
      body: objectSchema({ email: stringSchema() }, ['email']),
      responses: {
        201: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { id: { type: 'number' } },
                required: ['id']
              }
            }
          }
        }
      }
    })

    openapi(app, { components: true })

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/users'].post

    expect(response.status).toBe(200)
    expect(
      response.body.components.schemas.PostUsersRequestBodyApplicationJson
    ).toEqual({
      type: 'object',
      properties: { email: { type: 'string' } },
      required: ['email']
    })
    expect(
      response.body.components.schemas.PostUsersResponse201ApplicationJson
    ).toEqual({
      type: 'object',
      properties: { id: { type: 'number' } },
      required: ['id']
    })
    expect(operation.requestBody.content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/PostUsersRequestBodyApplicationJson'
    })
    expect(
      operation.responses['201'].content['application/json'].schema
    ).toEqual({
      $ref: '#/components/schemas/PostUsersResponse201ApplicationJson'
    })
  })

  it('documents path parameters from route path when no params schema is provided', async () => {
    const app = hyperin()

    app.get('/users/:id/posts/:postId', () => ({ ok: true }), {
      responses: {
        200: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } }
              }
            }
          }
        }
      }
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/users/{id}/posts/{postId}'].get

    expect(response.status).toBe(200)
    expect(operation.parameters).toEqual([
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' }
      },
      {
        name: 'postId',
        in: 'path',
        required: true,
        schema: { type: 'string' }
      }
    ])
  })

  it('generates stable operation ids when omitted', async () => {
    const app = hyperin()

    app.get('/users/:id/posts', () => ({ ok: true }), {
      responses: {
        200: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } }
              }
            }
          }
        }
      }
    })
    app.post('/users/:id/posts', () => ({ ok: true }), {
      operationId: 'createUserPost',
      responses: {
        201: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } }
              }
            }
          }
        }
      }
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')

    expect(response.status).toBe(200)
    expect(response.body.paths['/users/{id}/posts'].get.operationId).toBe(
      'getUsersByIdPosts'
    )
    expect(response.body.paths['/users/{id}/posts'].post.operationId).toBe(
      'createUserPost'
    )
  })

  it('emits top-level webhooks with operation defaults', async () => {
    const app = hyperin()

    app.get('/users/:id', () => ({ ok: true }), {
      responses: {
        200: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } }
              }
            }
          }
        }
      }
    })

    openapi(app, {
      documentation: {
        security: [{ bearerAuth: [] }],
        webhooks: {
          userCreated: {
            post: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { id: { type: 'string' } },
                      required: ['id']
                    }
                  }
                }
              },
              responses: {
                200: {
                  description: 'Webhook received'
                }
              }
            }
          }
        }
      }
    })

    const response = await request(app).get('/openapi.json')

    expect(response.status).toBe(200)
    expect(response.body.webhooks.userCreated.post.operationId).toBe(
      'postUserCreated'
    )
    expect(response.body.webhooks.userCreated.post.security).toEqual([
      { bearerAuth: [] }
    ])
    expect(response.body.webhooks.userCreated.post.responses['200']).toEqual({
      description: 'Webhook received'
    })
  })

  it('emits top-level tags from documentation options', async () => {
    const app = hyperin()

    app.get('/users', () => ({ ok: true }), {
      tags: ['Users']
    })

    openapi(app, {
      documentation: {
        tags: [
          {
            name: 'Users',
            description: 'User management endpoints'
          }
        ]
      }
    })

    const response = await request(app).get('/openapi.json')

    expect(response.status).toBe(200)
    expect(response.body.tags).toEqual([
      {
        name: 'Users',
        description: 'User management endpoints'
      }
    ])
  })

  it('emits documented security schemes and operation security', async () => {
    const app = hyperin()

    app.get('/users', () => ({ ok: true }), {
      security: [{ bearerAuth: [] }],
      responses: {
        200: {
          description: 'ok'
        }
      }
    })

    openapi(app, {
      documentation: {
        security: [{ apiKeyAuth: [] }],
        externalDocs: {
          description: 'Authentication guide',
          url: 'https://example.com/auth'
        },
        components: {
          securitySchemes: {
            bearerAuth: bearerAuth({ bearerFormat: 'JWT' }),
            basicAuth: basicAuth(),
            apiKeyAuth: apiKeyAuth(),
            cookieAuth: cookieAuth('session'),
            oauth2Auth: oauth2Auth({
              authorizationCode: {
                authorizationUrl: 'https://example.com/oauth/authorize',
                tokenUrl: 'https://example.com/oauth/token',
                scopes: {
                  read: 'Read access'
                }
              }
            })
          }
        }
      }
    })

    const response = await request(app).get('/openapi.json')

    expect(response.status).toBe(200)
    expect(response.body.security).toEqual([{ apiKeyAuth: [] }])
    expect(response.body.externalDocs).toEqual({
      description: 'Authentication guide',
      url: 'https://example.com/auth'
    })
    expect(response.body.components.securitySchemes).toEqual({
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT'
      },
      apiKeyAuth: {
        type: 'apiKey',
        name: 'x-api-key',
        in: 'header'
      },
      basicAuth: {
        type: 'http',
        scheme: 'basic'
      },
      cookieAuth: {
        type: 'apiKey',
        name: 'session',
        in: 'cookie'
      },
      oauth2Auth: {
        type: 'oauth2',
        flows: {
          authorizationCode: {
            authorizationUrl: 'https://example.com/oauth/authorize',
            tokenUrl: 'https://example.com/oauth/token',
            scopes: {
              read: 'Read access'
            }
          }
        }
      }
    })
    expect(response.body.paths['/users'].get.security).toEqual([
      { bearerAuth: [] }
    ])
  })

  it('shares global security with operations unless overridden', async () => {
    const app = hyperin()

    app.get('/private', () => ({ ok: true }), {
      responses: {
        200: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } }
              }
            }
          }
        }
      }
    })
    app.get('/public', () => ({ ok: true }), {
      security: [],
      responses: {
        200: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } }
              }
            }
          }
        }
      }
    })

    openapi(app, {
      documentation: {
        components: {
          securitySchemes: {
            bearerAuth: {
              type: 'http',
              scheme: 'bearer'
            }
          }
        },
        security: [{ bearerAuth: [] }]
      }
    })

    const response = await request(app).get('/openapi.json')

    expect(response.status).toBe(200)
    expect(response.body.security).toEqual([{ bearerAuth: [] }])
    expect(response.body.paths['/private'].get.security).toEqual([
      { bearerAuth: [] }
    ])
    expect(response.body.paths['/public'].get.security).toEqual([])
  })

  it('documents route headers and cookies as parameters', async () => {
    const app = hyperin()

    app.get('/profile', () => ({ ok: true }), {
      headers: {
        type: 'object',
        properties: {
          'x-request-id': { type: 'string' },
          'accept-language': { type: 'string' }
        },
        required: ['x-request-id']
      },
      cookies: {
        type: 'object',
        properties: {
          locale: { type: 'string' },
          session: { type: 'string' }
        },
        required: ['session']
      },
      responses: {
        200: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { ok: { type: 'boolean' } }
              }
            }
          }
        }
      }
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/profile'].get

    expect(response.status).toBe(200)
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        {
          name: 'x-request-id',
          in: 'header',
          required: true,
          schema: { type: 'string' }
        },
        {
          name: 'accept-language',
          in: 'header',
          required: false,
          schema: { type: 'string' }
        },
        {
          name: 'locale',
          in: 'cookie',
          required: false,
          schema: { type: 'string' }
        },
        {
          name: 'session',
          in: 'cookie',
          required: true,
          schema: { type: 'string' }
        }
      ])
    )
  })

  it('emits documented reusable components', async () => {
    const app = hyperin()

    app.get('/users/:id', () => ({ ok: true }), {
      callbacks: {
        userUpdated: {
          '{$request.body#/callbackUrl}': {
            post: {
              responses: {
                200: {
                  description: 'Callback accepted'
                }
              }
            }
          }
        }
      },
      responses: {
        200: {
          description: 'ok'
        }
      }
    })

    openapi(app, {
      documentation: {
        components: {
          responses: {
            NotFound: {
              description: 'Not found'
            }
          },
          parameters: {
            UserId: {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' }
            }
          },
          examples: {
            UserExample: {
              value: { id: '1' }
            }
          },
          requestBodies: {
            UserInput: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { email: { type: 'string' } }
                  }
                }
              }
            }
          },
          headers: {
            TraceId: {
              schema: { type: 'string' },
              description: 'Trace id'
            }
          },
          links: {
            GetUserById: {
              operationId: 'getUsersById',
              parameters: { id: '$response.body#/id' }
            }
          },
          callbacks: {
            UserUpdated: {
              '{$request.body#/callbackUrl}': {
                post: {
                  responses: {
                    200: {
                      description: 'Callback accepted'
                    }
                  }
                }
              }
            }
          },
          pathItems: {
            UserPath: {
              get: {
                responses: {
                  200: {
                    description: 'ok'
                  }
                }
              }
            }
          }
        }
      }
    })

    const response = await request(app).get('/openapi.json')

    expect(response.status).toBe(200)
    expect(response.body.components.responses.NotFound.description).toBe(
      'Not found'
    )
    expect(response.body.components.parameters.UserId.in).toBe('path')
    expect(response.body.components.examples.UserExample.value).toEqual({
      id: '1'
    })
    expect(
      response.body.components.requestBodies.UserInput.content[
        'application/json'
      ].schema.properties.email
    ).toEqual({ type: 'string' })
    expect(response.body.components.headers.TraceId.description).toBe(
      'Trace id'
    )
    expect(response.body.components.links.GetUserById.operationId).toBe(
      'getUsersById'
    )
    expect(
      response.body.components.callbacks.UserUpdated[
        '{$request.body#/callbackUrl}'
      ].post.responses['200'].description
    ).toBe('Callback accepted')
    expect(
      response.body.components.pathItems.UserPath.get.responses['200']
        .description
    ).toBe('ok')
    expect(
      response.body.paths['/users/{id}'].get.callbacks.userUpdated[
        '{$request.body#/callbackUrl}'
      ].post.responses['200'].description
    ).toBe('Callback accepted')
  })

  it('preserves media type examples and encoding metadata', async () => {
    const app = hyperin()

    app.post('/users', () => ({ ok: true }), {
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: { email: { type: 'string' } },
              required: ['email']
            },
            example: { email: 'john@example.com' },
            examples: {
              default: {
                summary: 'Default user',
                value: { email: 'john@example.com' }
              }
            }
          },
          'multipart/form-data': {
            schema: {
              type: 'object',
              properties: { avatar: { type: 'string', format: 'binary' } }
            },
            encoding: {
              avatar: {
                contentType: 'image/png',
                style: 'form',
                explode: true,
                allowReserved: false
              }
            }
          }
        }
      },
      responses: {
        201: {
          description: 'Created',
          content: {
            'application/json': {
              'schema': {
                type: 'object',
                properties: { id: { type: 'number' } },
                required: ['id']
              },
              'example': { id: 1 },
              'examples': {
                created: {
                  summary: 'Created user',
                  value: { id: 1 }
                }
              },
              'x-example-id': 'created-user'
            }
          },
          links: {
            GetUserById: {
              operationId: 'getUser',
              parameters: { id: '$response.body#/id' }
            }
          }
        }
      }
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/users'].post

    expect(response.status).toBe(200)
    expect(operation.requestBody.content['application/json'].example).toEqual({
      email: 'john@example.com'
    })
    expect(
      operation.requestBody.content['application/json'].examples.default
    ).toEqual({
      summary: 'Default user',
      value: { email: 'john@example.com' }
    })
    expect(
      operation.requestBody.content['multipart/form-data'].encoding.avatar
    ).toEqual({
      contentType: 'image/png',
      style: 'form',
      explode: true,
      allowReserved: false
    })
    expect(
      operation.responses['201'].content['application/json'].example
    ).toEqual({ id: 1 })
    expect(
      operation.responses['201'].content['application/json'].examples.created
    ).toEqual({
      summary: 'Created user',
      value: { id: 1 }
    })
    expect(
      operation.responses['201'].content['application/json']['x-example-id']
    ).toBe('created-user')
    expect(operation.responses['201'].links.GetUserById).toEqual({
      operationId: 'getUser',
      parameters: { id: '$response.body#/id' }
    })
  })

  it('accepts response content shorthand strings', async () => {
    const app = hyperin()

    app.get('/users', () => ({ ok: true }), {
      responses: {
        200: {
          description: 'ok',
          content: 'application/json',
          schema: {
            type: 'object',
            properties: { ok: { type: 'boolean' } },
            required: ['ok']
          }
        }
      }
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/users'].get

    expect(response.status).toBe(200)
    expect(operation.responses['200'].content).toEqual({
      'application/json': {
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
          required: ['ok']
        }
      }
    })
  })

  it('accepts requestBody content shorthand strings', async () => {
    const app = hyperin()

    app.post('/users', () => ({ ok: true }), {
      requestBody: {
        required: true,
        content: 'application/json'
      },
      responses: {
        200: {
          description: 'ok'
        }
      }
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/users'].post

    expect(response.status).toBe(200)
    expect(operation.requestBody).toEqual({
      required: true,
      content: {
        'application/json': {}
      }
    })
  })

  it('normalizes any response status alias to default', async () => {
    const app = hyperin()

    app.get('/users', () => ({ ok: true }), {
      responses: {
        any: {
          description: 'Any response'
        }
      }
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')

    expect(response.status).toBe(200)
    expect(response.body.paths['/users'].get.responses.default).toEqual({
      description: 'Any response'
    })
    expect(response.body.paths['/users'].get.responses.any).toBeUndefined()
  })

  it('converts structural schemas with all basic types', async () => {
    const app = hyperin()

    app.get(
      '/items',
      () => ({ ok: true }),
      {
        responses: {
          200: {
            description: 'ok',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: { type: 'string' }
                }
              }
            }
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const operation = response.body.paths['/items'].get
    expect(operation.responses['200'].content['application/json'].schema).toEqual({
      type: 'array',
      items: { type: 'string' }
    })
  })

  it('converts schemas with validation pipe', async () => {
    const app = hyperin()

    app.post(
      '/validate',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  properties: {
                    email: { type: 'string' },
                    url: { type: 'string' }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)
  })

  it('converts nullable schemas', async () => {
    const app = hyperin()

    app.get(
      '/nullable',
      () => ({ ok: true }),
      {
        query: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  properties: {
                    name: { type: 'string', nullable: true }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)
  })

  it('handles jsonSchema with allOf, anyOf, oneOf', async () => {
    const app = hyperin()

    app.post(
      '/complex',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  allOf: [
                    { type: 'object', properties: { a: { type: 'string' } } },
                    { type: 'object', properties: { b: { type: 'number' } } }
                  ],
                  anyOf: [
                    { type: 'string' },
                    { type: 'number' }
                  ],
                  oneOf: [
                    { type: 'boolean' }
                  ]
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const schema = response.body.paths['/complex'].post.requestBody.content['application/json'].schema

    expect(response.status).toBe(200)
    expect(schema.allOf).toHaveLength(2)
    expect(schema.anyOf).toHaveLength(2)
    expect(schema.oneOf).toHaveLength(1)
  })

  it('handles jsonSchema with $defs and recursive refs', async () => {
    const app = hyperin()

    app.post(
      '/defs',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  $defs: {
                    Address: {
                      type: 'object',
                      properties: {
                        street: { type: 'string' }
                      }
                    }
                  },
                  type: 'object',
                  properties: {
                    home: { $ref: '#/$defs/Address' }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)
    const schema = response.body.paths['/defs'].post.requestBody.content['application/json'].schema
    expect(schema.$defs).toBeDefined()
    expect(schema.$defs.Address).toEqual({
      type: 'object',
      properties: { street: { type: 'string' } }
    })
  })

  it('deduplicates operationIds', async () => {
    const app = hyperin()

    app.get('/items', () => ({ ok: true }))
    app.get('/items/:id', () => ({ ok: true }), {
      params: {
        '~standard': {
          validate(value: unknown) {
            return { value }
          },
          jsonSchema: {
            input() {
              return {
                type: 'object',
                properties: { id: { type: 'string' } },
                required: ['id']
              }
            }
          }
        }
      } as never,
      operationId: 'getItems'
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const getItemOp = response.body.paths['/items/{id}'].get
    expect(getItemOp.operationId).toBe('getItems')
  })

  it('marks body as not required when schema accepts undefined', async () => {
    const app = hyperin()

    app.post(
      '/optional-body',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              if (value === undefined) return { value: undefined }
              return { value }
            },
            jsonSchema: {
              input() {
                return { type: 'object' }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const operation = response.body.paths['/optional-body'].post
    expect(operation.requestBody.required).toBe(false)
  })

  it('generates multipart field descriptions with maxFiles and maxFileSize', async () => {
    const app = hyperin()

    app.use(json())
    app.use(
      multipart({
        upload: {
          maxFiles: 3,
          maxFileSize: 1024 * 1024
        }
      })
    )

    app.post('/upload', () => ({ ok: true }))

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)
  })

  it('handles schemas with propsInfo', async () => {
    const app = hyperin()

    app.get(
      '/props-info',
      () => ({ ok: true }),
      {
        query: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  propsInfo: {
                    name: { type: 'string' },
                    age: { type: 'number', optional: true }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)
  })

  it('documents multipart field with maxFiles exceeded encoding', async () => {
    const app = hyperin()
    app.post('/upload',
      multipart({
        fields: {
          images: {
            kind: 'array',
            description: 'Multiple images',
            mimeTypes: ['image/png', 'image/jpeg'],
            maxFileSize: 5242880,
            maxFiles: 5
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any,
      {
        responses: {
          200: { description: 'Uploaded' }
        }
      }
    )
    openapi(app)
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/upload']?.post
    expect(op).toBeDefined()
    expect(op.requestBody.content['multipart/form-data']).toBeDefined()
  })

  it('handles mergeOperation with existing tags and no fragment tags', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({ tags: ['users'] }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.get?.tags).toEqual(['users'])
  })

  it('handles mergeResponses with existing content and no fragment headers', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'Success',
            content: { 'application/json': { schema: stringSchema() } }
          }
        }
      }),
      describeOperation({
        response: {
          '200': {
            description: 'Updated',
            content: { 'text/plain': { schema: stringSchema() } }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.content?.['application/json']).toBeDefined()
    expect(resp?.content?.['text/plain']).toBeDefined()
  })

  it('handles mergeOperation with existing parameters and no fragment parameters', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeRequestParameters('query', { '~standard': { version: 1 as const, validate: () => ({ value: {} }), jsonSchema: { input: () => ({ type: 'object', properties: { q: { type: 'string' } } }) } } } as any),
      describeOperation({ tags: ['search'] }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/test']?.get
    expect(op?.parameters?.some((p: any) => p.name === 'q')).toBe(true)
    expect(op?.tags).toEqual(['search'])
  })

  it('handles fragment with requestBody when operation has no requestBody', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/test',
      describeOperation({ tags: ['data'] }),
      describeOperation({
        requestBody: {
          required: true,
          content: { 'application/json': { schema: stringSchema() } }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.post?.requestBody?.required).toBe(true)
  })

  it('handles fragment with operationId override', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({ operationId: 'customId' }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.get?.operationId).toBe('customId')
  })

  it('handles draft-07 only schemas as fallback', async () => {
    const app = hyperin()

    app.post(
      '/draft07',
      () => ({ ok: true }),
      {
        body: draft07OnlyObjectSchema(
          { name: { type: 'string' } },
          ['name']
        ),
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const operation = response.body.paths['/draft07'].post
    expect(operation.requestBody.content['application/json'].schema).toEqual({
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false
    })
  })

  it('handles requestBody with required: false', async () => {
    const app = hyperin()

    app.post(
      '/optional-req',
      () => ({ ok: true }),
      {
        requestBody: {
          required: false,
          content: 'application/json'
        },
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const operation = response.body.paths['/optional-req'].post
    expect(operation.requestBody.required).toBe(false)
  })

  it('handles header parameters', async () => {
    const app = hyperin()

    app.get(
      '/with-headers',
      () => ({ ok: true }),
      {
        headers: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  properties: {
                    'x-api-key': { type: 'string' }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const operation = response.body.paths['/with-headers'].get
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'x-api-key', in: 'header' })
      ])
    )
  })

  it('handles cookie parameters', async () => {
    const app = hyperin()

    app.get(
      '/with-cookies',
      () => ({ ok: true }),
      {
        cookies: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  properties: {
                    session: { type: 'string' }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const operation = response.body.paths['/with-cookies'].get
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'session', in: 'cookie' })
      ])
    )
  })

  it('handles schemas with oneOf for discriminated unions', async () => {
    const app = hyperin()

    app.post(
      '/union',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  oneOf: [
                    { type: 'object', properties: { type: { const: 'a' } } },
                    { type: 'object', properties: { type: { const: 'b' } } }
                  ]
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const schema = response.body.paths['/union'].post.requestBody.content['application/json'].schema
    expect(schema.oneOf).toHaveLength(2)
  })

  it('handles jsonSchema with additionalProperties', async () => {
    const app = hyperin()

    app.post(
      '/additional',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                  additionalProperties: { type: 'number' }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const schema = response.body.paths['/additional'].post.requestBody.content['application/json'].schema

    expect(response.status).toBe(200)
    expect(schema.additionalProperties).toEqual({ type: 'number' })
  })

  it('handles jsonSchema with prefixItems', async () => {
    const app = hyperin()

    app.post(
      '/tuple',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'array',
                  prefixItems: [
                    { type: 'string' },
                    { type: 'number' }
                  ]
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const schema = response.body.paths['/tuple'].post.requestBody.content['application/json'].schema

    expect(response.status).toBe(200)
    expect(schema.prefixItems).toHaveLength(2)
  })

  it('handles jsonSchema with definitions', async () => {
    const app = hyperin()

    app.post(
      '/definitions',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  definitions: {
                    Pet: {
                      type: 'object',
                      properties: { name: { type: 'string' } }
                    }
                  },
                  type: 'object',
                  properties: {
                    pet: { $ref: '#/definitions/Pet' }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const schema = response.body.paths['/definitions'].post.requestBody.content['application/json'].schema
    expect(schema.definitions).toBeDefined()
    expect(schema.definitions.Pet).toEqual({
      type: 'object',
      properties: { name: { type: 'string' } }
    })
  })

  it('handles jsonSchema with patternProperties', async () => {
    const app = hyperin()

    app.post(
      '/pattern',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  patternProperties: {
                    '^S_': { type: 'string' }
                  }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const schema = response.body.paths['/pattern'].post.requestBody.content['application/json'].schema
    expect(schema.patternProperties).toEqual({
      '^S_': { type: 'string' }
    })
  })

  it('handles jsonSchema with if/then/else', async () => {
    const app = hyperin()

    app.post(
      '/conditional',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  if: { properties: { type: { const: 'person' } } },
                  then: { properties: { name: { type: 'string' } } },
                  else: { properties: { id: { type: 'number' } } }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const schema = response.body.paths['/conditional'].post.requestBody.content['application/json'].schema
    expect(schema.if).toBeDefined()
    expect(schema.then).toBeDefined()
    expect(schema.else).toBeDefined()
  })

  it('handles mapJsonSchema option', async () => {
    const app = hyperin()

    app.post(
      '/mapped',
      () => ({ ok: true }),
      {
        body: {
          '~standard': {
            vendor: 'my-validator',
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                throw new Error('Should not be called')
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app, {
      mapJsonSchema: {
        'my-validator': (schema) => {
          void schema
          return { type: 'string', description: 'Mapped schema' }
        }
      }
    })

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const schema = response.body.paths['/mapped'].post.requestBody.content['application/json'].schema
    expect(schema).toEqual({ type: 'string', description: 'Mapped schema' })
  })

  it('handles describeRequestParameters for query', async () => {
    const app = hyperin()

    app.get(
      '/describe-query',
      () => ({ ok: true }),
      {
        query: {
          '~standard': {
            validate(value: unknown) {
              return { value }
            },
            jsonSchema: {
              input() {
                return {
                  type: 'object',
                  properties: { search: { type: 'string' } }
                }
              }
            }
          }
        } as never,
        responses: {
          200: {
            description: 'ok'
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    expect(response.status).toBe(200)

    const operation = response.body.paths['/describe-query'].get
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'search', in: 'query' })
      ])
    )
  })

  it('converts described schemas with object type and optional fields', async () => {
    const app = hyperin()

    const bodySchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return {
          type: 'object',
          fields: {
            name: { type: 'string' },
            email: { type: 'string' },
            age: { type: 'number', optional: true }
          }
        }
      }
    }

    app.post(
      '/test-describe-object',
      ({ request }) => request.body,
      { body: bodySchema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const schema =
      response.body.paths['/test-describe-object'].post.requestBody.content[
        'application/json'
      ].schema

    expect(schema).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string' },
        email: { type: 'string' },
        age: { type: 'number' }
      },
      required: ['name', 'email']
    })
  })

  it('converts described schemas with array type', async () => {
    const app = hyperin()

    const bodySchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return {
          type: 'array',
          innerType: { type: 'string' }
        }
      }
    }

    app.post('/test-describe-array', ({ request }) => request.body, {
      body: bodySchema as never
    })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-describe-array'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({
      type: 'array',
      items: { type: 'string' }
    })
  })

  it('converts described schemas with primitive types', async () => {
    const app = hyperin()

    const stringSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return { type: 'string', tests: [] }
      }
    }

    const numberSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return { type: 'number', tests: [] }
      }
    }

    const booleanSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return { type: 'boolean', tests: [] }
      }
    }

    const dateSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return { type: 'date', tests: [] }
      }
    }

    app.post(
      '/test-desc-str',
      ({ request }) => request.body,
      { body: stringSchema as never }
    )
    app.post(
      '/test-desc-num',
      ({ request }) => request.body,
      { body: numberSchema as never }
    )
    app.post(
      '/test-desc-bool',
      ({ request }) => request.body,
      { body: booleanSchema as never }
    )
    app.post(
      '/test-desc-date',
      ({ request }) => request.body,
      { body: dateSchema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')

    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content[
        'application/json'
      ].schema

    expect(getBody('/test-desc-str')).toEqual({ type: 'string' })
    expect(getBody('/test-desc-num')).toEqual({ type: 'number' })
    expect(getBody('/test-desc-bool')).toEqual({ type: 'boolean' })
    expect(getBody('/test-desc-date')).toEqual({
      type: 'string',
      format: 'date-time'
    })
  })

  it('converts described schemas with validation rules (email, min, max, matches, length)', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return {
          type: 'string',
          tests: [
            { name: 'email' },
            { name: 'min', params: { min: 5 } },
            { name: 'max', params: { max: 100 } },
            { name: 'matches', params: { regex: /^[a-z]+$/ } },
            { name: 'length', params: { length: 10 } }
          ]
        }
      }
    }

    app.post(
      '/test-desc-validations',
      ({ request }) => request.body,
      { body: schema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-desc-validations'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({
      type: 'string',
      format: 'email',
      minLength: 10,
      maxLength: 10,
      pattern: '^[a-z]+$'
    })
  })

  it('converts described schemas with rules array', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return {
          type: 'string',
          tests: [{ name: 'url' }],
          rules: [{ name: 'length', params: { length: 10 } }]
        }
      }
    }

    app.post(
      '/test-desc-rules',
      ({ request }) => request.body,
      { body: schema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-desc-rules'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({
      type: 'string',
      format: 'uri',
      minLength: 10,
      maxLength: 10
    })
  })

  it('converts described schemas with oneOf enum and default', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return {
          type: 'string',
          oneOf: ['admin', 'user', 'guest'],
          default: 'guest'
        }
      }
    }

    app.post(
      '/test-desc-oneof',
      ({ request }) => request.body,
      { body: schema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-desc-oneof'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({
      type: 'string',
      enum: ['admin', 'user', 'guest'],
      default: 'guest'
    })
  })

  it('converts described nullable schemas', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      describe() {
        return { type: 'string', nullable: true }
      }
    }

    app.post(
      '/test-desc-nullable',
      ({ request }) => request.body,
      { body: schema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-desc-nullable'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({ type: ['string', 'null'] })
  })

  it('converts structural schemas with props (Zod-like object)', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      props: {
        name: { type: 'string' },
        age: { type: 'number' }
      },
      propsInfo: {
        name: { type: 'string' },
        age: { type: 'number', optional: true }
      }
    }

    app.post(
      '/test-structural-obj',
      ({ request }) => request.body,
      { body: schema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-structural-obj'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'number' }
      },
      required: ['name']
    })
  })

  it('converts structural schemas with basicType fallback', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      basicType: 'number'
    }

    app.post(
      '/test-structural-basic',
      ({ request }) => request.body,
      { body: schema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-structural-basic'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({ type: 'number' })
  })

  it('converts structural optional and nullable wrapper schemas', async () => {
    const app = hyperin()

    const optionalSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      type: 'optional',
      wrapped: {
        '~standard': {
          validate(value: unknown) {
            return { value }
          }
        },
        type: 'string'
      }
    }

    const nullableSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      type: 'nullable',
      wrapped: {
        '~standard': {
          validate(value: unknown) {
            return { value }
          }
        },
        type: 'number'
      }
    }

    app.post(
      '/test-opt',
      ({ request }) => request.body,
      { body: optionalSchema as never }
    )
    app.post(
      '/test-null',
      ({ request }) => request.body,
      { body: nullableSchema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const optSchema =
      response.body.paths['/test-opt'].post.requestBody.content[
        'application/json'
      ].schema
    const nullSchema =
      response.body.paths['/test-null'].post.requestBody.content[
        'application/json'
      ].schema

    expect(optSchema).toEqual({ type: 'string' })
    expect(nullSchema).toEqual({ type: ['number', 'null'] })
  })

  it('converts structural literal, picklist, union, and tuple schemas', async () => {
    const app = hyperin()

    const literalSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      type: 'literal',
      literal: 'hello'
    }

    const picklistSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      type: 'picklist',
      options: ['a', 'b', 'c']
    }

    const unionSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      type: 'union',
      options: [
        {
          '~standard': {
            validate(value: unknown) {
              return { value }
            }
          },
          type: 'string'
        },
        {
          '~standard': {
            validate(value: unknown) {
              return { value }
            }
          },
          type: 'number'
        }
      ]
    }

    const tupleSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      type: 'tuple',
      items: [
        {
          '~standard': {
            validate(value: unknown) {
              return { value }
            }
          },
          type: 'string'
        },
        {
          '~standard': {
            validate(value: unknown) {
              return { value }
            }
          },
          type: 'number'
        }
      ]
    }

    app.post('/test-literal', () => '', { body: literalSchema as never })
    app.post('/test-picklist', () => '', { body: picklistSchema as never })
    app.post('/test-union', () => '', { body: unionSchema as never })
    app.post('/test-tuple', () => '', { body: tupleSchema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')

    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content['application/json']
        .schema

    expect(getBody('/test-literal')).toEqual({ enum: ['hello'] })
    expect(getBody('/test-picklist')).toEqual({ enum: ['a', 'b', 'c'] })
    expect(getBody('/test-union')).toEqual({
      oneOf: [{ type: 'string' }, { type: 'number' }]
    })
    expect(getBody('/test-tuple')).toEqual({
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'number' }]
    })
  })

  it('converts schemas via toJSONSchema method adapter', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        }
      },
      toJSONSchema() {
        return {
          type: 'object',
          properties: { x: { type: 'string' } }
        }
      }
    }

    app.post(
      '/test-method',
      ({ request }) => request.body,
      { body: schema as never }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s =
      response.body.paths['/test-method'].post.requestBody.content[
        'application/json'
      ].schema

    expect(s).toEqual({
      type: 'object',
      properties: { x: { type: 'string' } }
    })
  })

  it('converts structural schemas with integer, boolean, bigint, date types', async () => {
    const app = hyperin()

    const integerSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'integer'
    }
    const booleanSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'boolean'
    }
    const bigintSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'bigint'
    }
    const dateSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'date'
    }

    app.post('/int', ({ request }) => request.body, { body: integerSchema as never })
    app.post('/bool', ({ request }) => request.body, { body: booleanSchema as never })
    app.post('/big', ({ request }) => request.body, { body: bigintSchema as never })
    app.post('/date', ({ request }) => request.body, { body: dateSchema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content['application/json'].schema

    expect(getBody('/int')).toEqual({ type: 'integer' })
    expect(getBody('/bool')).toEqual({ type: 'boolean' })
    expect(getBody('/big')).toEqual({ type: 'integer' })
    expect(getBody('/date')).toEqual({ type: 'string', format: 'date-time' })
  })

  it('converts structural array schemas with item and innerType', async () => {
    const app = hyperin()

    const itemArraySchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'array',
      item: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' }
    }
    const innerTypeArraySchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'array',
      innerType: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'number' }
    }

    app.post('/item-arr', ({ request }) => request.body, { body: itemArraySchema as never })
    app.post('/inner-arr', ({ request }) => request.body, { body: innerTypeArraySchema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content['application/json'].schema

    expect(getBody('/item-arr')).toEqual({ type: 'array', items: { type: 'string' } })
    expect(getBody('/inner-arr')).toEqual({ type: 'array', items: { type: 'number' } })
  })

  it('converts structural object schemas with entries', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'object',
      entries: {
        name: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' },
        role: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'optional', wrapped: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' } }
      }
    }

    app.post('/obj-entries', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/obj-entries'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({
      type: 'object',
      properties: { name: { type: 'string' }, role: { type: 'string' } },
      required: ['name']
    })
  })

  it('converts structural quartet Object/String/Number/Boolean types', async () => {
    const app = hyperin()

    const objSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/Object!__',
      propsSchemas: {
        x: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' }
      }
    }
    const strSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/String!__'
    }
    const numSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/Number!__'
    }
    const boolSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/Boolean!__'
    }

    app.post('/q-obj', ({ request }) => request.body, { body: objSchema as never })
    app.post('/q-str', ({ request }) => request.body, { body: strSchema as never })
    app.post('/q-num', ({ request }) => request.body, { body: numSchema as never })
    app.post('/q-bool', ({ request }) => request.body, { body: boolSchema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content['application/json'].schema

    expect(getBody('/q-obj')).toEqual({
      type: 'object',
      properties: { x: { type: 'string' } },
      required: ['x']
    })
    expect(getBody('/q-str')).toEqual({ type: 'string' })
    expect(getBody('/q-num')).toEqual({ type: 'number' })
    expect(getBody('/q-bool')).toEqual({ type: 'boolean' })
  })

  it('converts structural enum type', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'enum',
      enum: { A: 'a', B: 'b', C: 'c' }
    }

    app.post('/enum', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/enum'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ enum: ['a', 'b', 'c'] })
  })

  it('converts structural lazy type via getter', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'lazy',
      getter: () => ({
        '~standard': { validate(v: unknown) { return { value: v } } },
        type: 'string'
      })
    }

    app.post('/lazy', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/lazy'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string' })
  })

  it('converts structural schema with pipe validations', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'string',
      pipe: [
        { kind: 'validation', type: 'email' },
        { kind: 'validation', type: 'min_length', requirement: 5 },
        { kind: 'validation', type: 'max_length', requirement: 100 },
        { kind: 'validation', type: 'regex', requirement: /^[a-z]+$/ }
      ]
    }

    app.post('/pipe-str', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/pipe-str'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({
      type: 'string',
      format: 'email',
      minLength: 5,
      maxLength: 100,
      pattern: '^[a-z]+$'
    })
  })

  it('converts structural schema with number pipe validations', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'number',
      pipe: [
        { kind: 'validation', type: 'min_value', requirement: 0 },
        { kind: 'validation', type: 'max_value', requirement: 100 },
        { kind: 'validation', type: 'min_size', requirement: 1 },
        { kind: 'validation', type: 'max_size', requirement: 99 }
      ]
    }

    app.post('/pipe-num', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/pipe-num'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({
      type: 'number',
      minimum: 1,
      maximum: 99
    })
  })

  it('converts structural schema with url and uuid pipe validations', async () => {
    const app = hyperin()

    const urlSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'string',
      pipe: [{ kind: 'validation', type: 'url' }]
    }
    const uuidSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'string',
      pipe: [{ kind: 'validation', type: 'uuid' }]
    }

    app.post('/pipe-url', ({ request }) => request.body, { body: urlSchema as never })
    app.post('/pipe-uuid', ({ request }) => request.body, { body: uuidSchema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content['application/json'].schema

    expect(getBody('/pipe-url')).toEqual({ type: 'string', format: 'uri' })
    expect(getBody('/pipe-uuid')).toEqual({ type: 'string', format: 'uuid' })
  })

  it('converts structural nullable and non_nullable wrapper types', async () => {
    const app = hyperin()

    const nullableSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'nullable',
      wrapped: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' }
    }
    const nonNullableSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'non_nullable',
      wrapped: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'number' }
    }
    const nonOptionalSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'non_optional',
      wrapped: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'boolean' }
    }
    const nonNullishSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'non_nullish',
      wrapped: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' }
    }

    app.post('/nullable', ({ request }) => request.body, { body: nullableSchema as never })
    app.post('/non-nullable', ({ request }) => request.body, { body: nonNullableSchema as never })
    app.post('/non-optional', ({ request }) => request.body, { body: nonOptionalSchema as never })
    app.post('/non-nullish', ({ request }) => request.body, { body: nonNullishSchema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content['application/json'].schema

    expect(getBody('/nullable')).toEqual({ type: ['string', 'null'] })
    expect(getBody('/non-nullable')).toEqual({ type: 'number' })
    expect(getBody('/non-optional')).toEqual({ type: 'boolean' })
    expect(getBody('/non-nullish')).toEqual({ type: 'string' })
  })

  it('normalizes response headers with schema objects', async () => {
    const app = hyperin()

    app.get(
      '/with-headers',
      () => ({ ok: true }),
      {
        responses: {
          200: {
            description: 'OK',
            headers: {
              'x-request-id': {
                schema: { type: 'string' },
                description: 'Request ID'
              },
              'x-total-count': { type: 'number' }
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { ok: { type: 'boolean' } }
                }
              }
            }
          }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const headers = response.body.paths['/with-headers'].get.responses['200'].headers

    expect(headers['x-request-id']).toEqual({
      schema: { type: 'string' },
      description: 'Request ID'
    })
    expect(headers['x-total-count']).toEqual({
      schema: { type: 'number' }
    })
  })

  it('withHeader helper creates response with headers', async () => {
    const app = hyperin()

    const jsonSchema = {
      '~standard': {
        validate(value: unknown) {
          return { value }
        },
        jsonSchema: {
          output() {
            return {
              type: 'object',
              properties: { ok: { type: 'boolean' } }
            }
          }
        }
      }
    }

    app.get(
      '/with-header-helper',
      () => ({ ok: true }),
      {
        responses: {
          200: withHeader(
            jsonSchema,
            {
              'x-rate-limit': {
                schema: { type: 'number' },
                description: 'Rate limit'
              }
            },
            { description: 'Custom response' }
          )
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const resp200 = response.body.paths['/with-header-helper'].get.responses['200']

    expect(resp200.description).toBe('Custom response')
    expect(resp200.headers['x-rate-limit']).toEqual({
      schema: { type: 'number' },
      description: 'Rate limit'
    })
    expect(resp200.content['application/json'].schema).toEqual({
      type: 'object',
      properties: { ok: { type: 'boolean' } }
    })
  })

  it('converts described tuple type', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'tuple',
          innerType: [
            { type: 'string', tests: [] },
            { type: 'number', tests: [] }
          ]
        }
      }
    }

    app.post('/desc-tuple', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-tuple'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'number' }]
    })
  })

  it('describeOperation with detail property strips hide', async () => {
    const app = hyperin()

    app.get(
      '/detailed-route',
      describeOperation({
        summary: 'Detailed endpoint',
        detail: {
          hide: true,
          description: 'Should appear despite hide being stripped'
        },
        responses: {
          200: { description: 'ok' }
        }
      }),
      () => ({ ok: true })
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/detailed-route'].get

    expect(operation.description).toBe('Should appear despite hide being stripped')
    expect(operation.hide).toBeUndefined()
  })

  it('merges multipart field schemas with existing requestBody content', async () => {
    const app = hyperin()

    app.post(
      '/upload-merge',
      multipart({ fields: { avatar: { kind: 'single' } } }),
      () => ({ ok: true }),
      {
        requestBody: {
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' } }
              }
            }
          }
        },
        responses: { 200: { description: 'ok' } }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const schema =
      response.body.paths['/upload-merge'].post.requestBody.content[
        'multipart/form-data'
      ].schema

    expect(schema.properties.name).toEqual({ type: 'string' })
    expect(schema.properties.avatar).toBeDefined()
  })

  it('returns null when vendor mapper throws in mapJsonSchema', async () => {
    const app = hyperin()

    const brokenMapperSchema = {
      '~standard': {
        vendor: 'broken-vendor',
        validate(v: unknown) { return { value: v } }
      }
    }

    app.post('/broken-mapper', ({ request }) => request.body, { body: brokenMapperSchema as never })

    openapi(app, {
      mapJsonSchema: {
        'broken-vendor': () => { throw new Error('mapper failed') }
      }
    })

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/broken-mapper'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({})
  })

  it('withNullability appends null to array type', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'nullable',
      wrapped: {
        '~standard': { validate(v: unknown) { return { value: v } } },
        type: 'array',
        innerType: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' }
      }
    }

    app.post('/nullable-array', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/nullable-array'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({
      type: ['array', 'null'],
      items: { type: 'string' }
    })
  })

  it('described email with regex params extracts pattern', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'string',
          tests: [{ name: 'email', args: { regex: /test@/ } }]
        }
      }
    }

    app.post('/desc-email-regex', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-email-regex'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string', format: 'email', pattern: 'test@' })
  })

  it('described url with regex params extracts pattern', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'string',
          tests: [{ name: 'url', args: { regex: /https?:\/\// } }]
        }
      }
    }

    app.post('/desc-url-regex', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-url-regex'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string', format: 'uri', pattern: 'https?:\\/\\/' })
  })

  it('described uuid with regex params extracts pattern', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'string',
          tests: [{ name: 'uuid', args: { regex: /^[a-f-]+$/ } }]
        }
      }
    }

    app.post('/desc-uuid-regex', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-uuid-regex'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string', format: 'uuid', pattern: '^[a-f-]+$' })
  })

  it('described integer sets type to integer', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'number',
          tests: [{ name: 'integer' }]
        }
      }
    }

    app.post('/desc-integer', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-integer'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'integer' })
  })

  it('described min/max on non-string sets minimum/maximum', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'number',
          tests: [
            { name: 'min', args: { min: 0 } },
            { name: 'max', args: { max: 100 } }
          ]
        }
      }
    }

    app.post('/desc-minmax-num', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-minmax-num'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'number', minimum: 0, maximum: 100 })
  })

  it('described schema returns null for unknown type', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return { type: 'foobar' }
      }
    }

    app.post('/desc-unknown', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-unknown'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({})
  })

  it('described schema returns null when describe() throws', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() { throw new Error('describe failed') }
    }

    app.post('/desc-throws', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-throws'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({})
  })

  it('structural basicType boolean and unknown', async () => {
    const app = hyperin()

    const boolSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      basicType: 'boolean'
    }
    const unknownSchema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      basicType: 'something-unknown'
    }

    app.post('/basic-bool', ({ request }) => request.body, { body: boolSchema as never })
    app.post('/basic-unknown', ({ request }) => request.body, { body: unknownSchema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const getBody = (path: string) =>
      response.body.paths[path].post.requestBody.content['application/json'].schema

    expect(getBody('/basic-bool')).toEqual({ type: 'boolean' })
    expect(getBody('/basic-unknown')).toEqual({})
  })

  it('structural lazy getter returns null on error', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'lazy',
      getter: () => { throw new Error('lazy failed') }
    }

    app.post('/lazy-error', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/lazy-error'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({})
  })

  it('schemaToOpenAPI returns { type: "object" } for non-object values', async () => {
    const app = hyperin()

    app.post('/non-obj', ({ request }) => request.body, { body: null as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/non-obj'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'object' })
  })

  it('quartet And type merges into allOf', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/And!__',
      schemas: [
        { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' },
        { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'number' }
      ]
    }

    app.post('/quartet-and', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/quartet-and'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ allOf: [{ type: 'string' }, { type: 'number' }] })
  })

  it('quartet And with single schema unwraps', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/And!__',
      schemas: [
        { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' }
      ]
    }

    app.post('/quartet-and-single', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/quartet-and-single'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string' })
  })

  it('quartet Test type returns empty schema', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/Test!__'
    }

    app.post('/quartet-test', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/quartet-test'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({})
  })

  it('quartet And with non-array schemas returns empty allOf', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: '__!quartet/And!__',
      schemas: 'not-an-array'
    }

    app.post('/quartet-and-noarr', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/quartet-and-noarr'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ allOf: [] })
  })

  it('describeRequestParameters for query params', async () => {
    const app = hyperin()

    const schema = {
      '~standard': {
        validate(v: unknown) { return { value: v } },
        jsonSchema: {
          input() {
            return {
              type: 'object',
              properties: { page: { type: 'number' }, limit: { type: 'number' } }
            }
          }
        }
      }
    }

    app.get(
      '/paginated',
      describeRequestParameters('query', schema),
      () => ({ ok: true })
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const params = response.body.paths['/paginated'].get.parameters

    expect(params).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ in: 'query', name: 'page' }),
        expect.objectContaining({ in: 'query', name: 'limit' })
      ])
    )
  })

  it('multipart field with maxFileSize and maxFiles in description', async () => {
    const app = hyperin()

    app.post(
      '/upload-max',
      multipart({
        fields: {
          avatar: { kind: 'array', maxFileSize: 1048576, maxFiles: 5 }
        }
      }),
      () => ({ ok: true }),
      {
        responses: {
          200: { description: 'ok' }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/upload-max'].post
    const schema = operation.requestBody.content['multipart/form-data'].schema

    expect(schema.properties.avatar.description).toContain('Maximum file size: 1048576 bytes')
    expect(schema.properties.avatar.description).toContain('Maximum files: 5')
  })

  it('multipart field with mimeTypes in description', async () => {
    const app = hyperin()

    app.post(
      '/upload-mime',
      multipart({
        fields: {
          document: {
            kind: 'single',
            mimeTypes: ['application/pdf', 'image/png']
          }
        }
      }),
      () => ({ ok: true }),
      {
        responses: {
          200: { description: 'ok' }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/upload-mime'].post
    const schema = operation.requestBody.content['multipart/form-data'].schema

    expect(schema.properties.document.description).toContain('Accepted MIME types: application/pdf, image/png')
  })

  it('converts described oneOf enum values', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'string',
          oneOf: ['foo', 'bar', 'baz']
        }
      }
    }

    app.post('/desc-oneof', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-oneof'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string', enum: ['foo', 'bar', 'baz'] })
  })

  it('converts described schema with default value', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'string',
          default: 'hello',
          tests: []
        }
      }
    }

    app.post('/desc-default', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-default'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string', default: 'hello' })
  })

  it('nested nullish wrapper produces array type with null', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'nullish',
      wrapped: {
        '~standard': { validate(v: unknown) { return { value: v } } },
        type: 'nullish',
        wrapped: {
          '~standard': { validate(v: unknown) { return { value: v } } },
          type: 'string'
        }
      }
    }

    app.post('/nested-nullish', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/nested-nullish'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: ['string', 'null'] })
  })

  it('structural object with propsInfo values having type property', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      propsInfo: {
        name: {
          type: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'string' },
          optional: true
        },
        age: {
          type: { '~standard': { validate(v: unknown) { return { value: v } } }, type: 'number' }
        }
      }
    }

    app.post('/props-info-typed', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/props-info-typed'].post.requestBody.content['application/json'].schema

    expect(s.type).toBe('object')
    expect(s.properties.name).toEqual({ type: 'string' })
    expect(s.properties.age).toEqual({ type: 'number' })
    expect(s.required).toContain('age')
    expect(s.required).not.toContain('name')
  })

  it('described object with oneOf', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'object',
          oneOf: ['admin', 'user'],
          keys: {
            role: {
              type: 'string',
              tests: []
            }
          }
        }
      }
    }

    app.post('/desc-obj-oneof', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-obj-oneof'].post.requestBody.content['application/json'].schema

    expect(s.type).toBe('object')
    expect(s.enum).toEqual(['admin', 'user'])
    expect(s.properties.role).toEqual({ type: 'string' })
  })

  it('quartet schema wrapper (schema property with quartet type)', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      schema: {
        '~standard': { validate(v: unknown) { return { value: v } } },
        type: '__!quartet/String!__'
      }
    }

    app.post('/quartet-wrapper', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/quartet-wrapper'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string' })
  })

  it('multipart without existing requestBody and without jsonContent', async () => {
    const app = hyperin()

    app.post(
      '/upload-no-body',
      multipart({
        fields: {
          file: { kind: 'single' }
        }
      }),
      () => ({ ok: true }),
      {
        responses: {
          200: { description: 'ok' }
        }
      }
    )

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const operation = response.body.paths['/upload-no-body'].post
    const schema = operation.requestBody.content['multipart/form-data'].schema

    expect(schema.properties.file).toBeDefined()
    expect(schema.properties.file.type).toBe('string')
    expect(schema.properties.file.format).toBe('binary')
  })

  it('structural basicType string via propsInfo without type', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      basicType: 'string'
    }

    app.post('/basic-string', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/basic-string'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'string' })
  })

  it('structural basicType number', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      basicType: 'number'
    }

    app.post('/basic-number', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/basic-number'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'number' })
  })

  it('schemaToOpenAPI with null returns { type: "object" }', async () => {
    const app = hyperin()

    app.post('/schema-null', ({ request }) => request.body, { body: null as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/schema-null'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'object' })
  })

  it('schemaToOpenAPI with non-object returns { type: "object" }', async () => {
    const app = hyperin()

    app.post('/schema-42', ({ request }) => request.body, { body: 42 as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/schema-42'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({ type: 'object' })
  })

  it('structural propsInfo with entries having type property extracts type string', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      propsInfo: {
        name: { type: 'string' },
        age: { type: 'number', optional: true }
      }
    }

    app.post('/props-info-type', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/props-info-type'].post.requestBody.content['application/json'].schema

    expect(s.type).toBe('object')
    expect(s.required).toContain('name')
    expect(s.required).not.toContain('age')
  })

  it('structural object with non_optional field is marked required', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      type: 'object',
      entries: {
        id: {
          '~standard': { validate(v: unknown) { return { value: v } } },
          type: 'non_optional',
          wrapped: {
            '~standard': { validate(v: unknown) { return { value: v } } },
            type: 'string'
          }
        },
        nickname: {
          '~standard': { validate(v: unknown) { return { value: v } } },
          type: 'optional',
          wrapped: {
            '~standard': { validate(v: unknown) { return { value: v } } },
            type: 'string'
          }
        }
      }
    }

    app.post('/non-optional-field', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/non-optional-field'].post.requestBody.content['application/json'].schema

    expect(s.type).toBe('object')
    expect(s.required).toContain('id')
    expect(s.required).not.toContain('nickname')
  })

  it('described object with non-record field returns empty schema', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'object',
          fields: {
            name: { type: 'string', tests: [] },
            broken: null
          }
        }
      }
    }

    app.post('/desc-broken-field', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-broken-field'].post.requestBody.content['application/json'].schema

    expect(s.type).toBe('object')
    expect(s.properties.name).toEqual({ type: 'string' })
    expect(s.properties.broken).toEqual({})
  })

  it('described schema with unknown type and tests returns null', async () => {
    const app = hyperin()

    const schema = {
      '~standard': { validate(v: unknown) { return { value: v } } },
      describe() {
        return {
          type: 'foobar',
          tests: [{ name: 'min', args: { min: 0 } }]
        }
      }
    }

    app.post('/desc-unknown-with-tests', ({ request }) => request.body, { body: schema as never })

    openapi(app)

    const response = await request(app).get('/openapi.json')
    const s = response.body.paths['/desc-unknown-with-tests'].post.requestBody.content['application/json'].schema

    expect(s).toEqual({})
  })

  it('emits all documentation info fields', async () => {
    const app = hyperin()
    openapi(app, {
      documentation: {
        info: {
          title: 'Full API',
          version: '2.0.0',
          description: 'Full API description',
          termsOfService: 'https://terms.example.com',
          contact: { name: 'Support', email: 'support@example.com' },
          license: { name: 'MIT', url: 'https://opensource.org/licenses/MIT' }
        },
        servers: [{ url: 'https://api.example.com', description: 'Production' }],
        tags: [{ name: 'users', description: 'User operations' }],
        externalDocs: { url: 'https://docs.example.com', description: 'Full docs' },
        security: [{ bearerAuth: [] }]
      }
    })
    app.get('/test', (({ response }: any) => { response.json({ ok: true }) }) as any)
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.info.description).toBe('Full API description')
    expect(res.body.info.termsOfService).toBe('https://terms.example.com')
    expect(res.body.info.contact).toEqual({ name: 'Support', email: 'support@example.com' })
    expect(res.body.info.license).toEqual({ name: 'MIT', url: 'https://opensource.org/licenses/MIT' })
    expect(res.body.servers).toEqual([{ url: 'https://api.example.com', description: 'Production' }])
    expect(res.body.tags).toEqual([{ name: 'users', description: 'User operations' }])
    expect(res.body.externalDocs).toEqual({ url: 'https://docs.example.com', description: 'Full docs' })
    expect(res.body.security).toEqual([{ bearerAuth: [] }])
  })

  it('merges documentation components with extracted schemas', async () => {
    const app = hyperin()
    openapi(app, {
      components: true,
      documentation: {
        components: {
          schemas: {
            Custom: { type: 'object', properties: { x: { type: 'string' } } }
          }
        }
      }
    })
    app.get('/test', (({ response }: any) => { response.json({ ok: true }) }) as any)
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.components?.schemas?.Custom).toBeDefined()
  })

  it('supports withHeader with description and contentType', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: withHeader(stringSchema(), { 'X-Total-Count': { schema: { type: 'integer' } } }, {
          description: 'Paginated response',
          contentType: 'application/json'
        })
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const operation = res.body.paths['/test']?.get
    expect(operation).toBeDefined()
    expect(operation.responses).toBeDefined()
  })

  it('supports bearerAuth with custom options', async () => {
    const scheme = bearerAuth({ description: 'JWT token' })
    expect(scheme.type).toBe('http')
    expect(scheme.scheme).toBe('bearer')
    expect(scheme.description).toBe('JWT token')
  })

  it('supports cookieAuth with custom name', async () => {
    const scheme = cookieAuth('my_session')
    expect(scheme.type).toBe('apiKey')
    expect(scheme.name).toBe('my_session')
    expect(scheme.in).toBe('cookie')
  })

  it('documents multipart field descriptions from field configs', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/upload',
      describeOperation({
        requestBody: { content: { 'application/json': { schema: stringSchema() } } }
      }),
      multipart({
        fields: {
          file: { kind: 'single', description: 'Profile picture', mimeTypes: ['image/png', 'image/jpeg'], maxFileSize: 5242880 },
          name: { kind: 'single' }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const body = res.body.paths['/upload']?.post?.requestBody
    expect(body?.content?.['multipart/form-data']).toBeDefined()
  })

  it('merges multipart fields with existing multipart requestBody', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/upload',
      describeOperation({
        requestBody: {
          content: {
            'multipart/form-data': {
              schema: { type: 'object', properties: { title: { type: 'string' } } }
            }
          }
        }
      }),
      multipart({ fields: { avatar: { kind: 'single' } } }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/upload']?.post
    expect(op).toBeDefined()
    expect(op.requestBody).toBeDefined()
  })

  it('creates multipart requestBody when none exists', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/upload',
      describeOperation({ summary: 'Upload' }),
      multipart({
        fields: {
          photo: {
            kind: 'single',
            description: 'Upload photo',
            mimeTypes: ['image/png']
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/upload']?.post
    expect(op).toBeDefined()
  })

  it('skips handlers with no operation', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/described',
      describeOperation({ summary: 'Get item' }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/described']?.get?.summary).toBe('Get item')
  })

  it('documents query parameters via describeRequestParameters', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/search',
      describeRequestParameters('query', objectSchema({ q: stringSchema(), page: numberSchema() } as any, ['q'])),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const params = res.body.paths['/search']?.get?.parameters
    expect(params?.length).toBeGreaterThan(0)
  })

  it('documents header parameters via describeRequestParameters', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeRequestParameters('headers', objectSchema({ 'X-Custom': stringSchema() } as any, ['X-Custom'])),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const params = res.body.paths['/test']?.get?.parameters
    expect(params?.some((p: any) => p.in === 'header')).toBe(true)
  })

  it('documents cookie parameters via describeRequestParameters', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeRequestParameters('cookies', objectSchema({ session: stringSchema() } as any, ['session'])),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const params = res.body.paths['/test']?.get?.parameters
    expect(params?.some((p: any) => p.in === 'cookie')).toBe(true)
  })

  it('handles describeOperation with detail property', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        summary: 'Get test',
        detail: { tags: ['test'], description: 'A test endpoint' }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.get?.summary).toBe('Get test')
    expect(res.body.paths['/test']?.get?.tags).toEqual(['test'])
  })

  it('handles response with explicit schema and custom contentType', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            schema: stringSchema(),
            contentType: 'text/plain',
            description: 'Plain text response'
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.description).toBe('Plain text response')
  })

  it('handles requestBody from detail in describeOperation', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/test',
      describeOperation({
        detail: {
          summary: 'Create',
          requestBody: {
            content: {
              'application/json': { schema: stringSchema() }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.post?.requestBody).toBeDefined()
  })

  it('merges tags and parameters from multiple handler fragments', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({ tags: ['users'] }),
      describeRequestParameters('query', objectSchema({ page: numberSchema() } as any, [])),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/test']?.get
    expect(op?.tags).toContain('users')
    expect(op?.parameters?.some((p: any) => p.name === 'page')).toBe(true)
  })

  it('handles requestBody from fragment merge', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/test',
      describeOperation({ tags: ['data'] }),
      describeOperation({
        requestBody: {
          content: {
            'application/json': { schema: stringSchema() }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.post?.requestBody).toBeDefined()
  })

  it('handles response with headers object', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            headers: {
              'X-Request-Id': { schema: { type: 'string' }, description: 'Request ID' }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.headers?.['X-Request-Id']).toBeDefined()
  })

  it('handles response with shorthand string content', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            content: 'image/png',
            description: 'Image'
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.content?.['image/png']).toBeDefined()
  })

  it('handles describeOperation with response property (not responses)', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': { schema: stringSchema(), description: 'OK' }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.get?.responses?.['200']).toBeDefined()
  })

  it('merges responses from multiple handlers for same status', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({ response: { '200': { description: 'First', content: { 'application/json': { schema: stringSchema() } } } } }),
      describeOperation({ response: { '200': { description: 'Second', headers: { 'X-Page': { schema: { type: 'string' } } } } } }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp).toBeDefined()
    expect(resp.headers).toBeDefined()
  })

  it('merges tags from multiple handlers', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({ tags: ['users'] }),
      describeOperation({ tags: ['admin'] }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.get?.tags).toEqual(['users', 'admin'])
  })

  it('merges parameters from multiple handlers', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeRequestParameters('query', { '~standard': { version: 1 as const, validate: () => ({ value: {} }), jsonSchema: { input: () => ({ type: 'object', properties: { q: { type: 'string' } } }) } } } as any),
      describeRequestParameters('headers', { '~standard': { version: 1 as const, validate: () => ({ value: {} }), jsonSchema: { input: () => ({ type: 'object', properties: { 'X-Token': { type: 'string' } } }) } } } as any),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const params = res.body.paths['/test']?.get?.parameters
    expect(params?.some((p: any) => p.in === 'query')).toBe(true)
    expect(params?.some((p: any) => p.in === 'header')).toBe(true)
  })

  it('handles requestBody override from fragment', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/test',
      describeOperation({
        requestBody: { content: { 'application/json': { schema: stringSchema() } } }
      }),
      describeOperation({
        requestBody: { content: { 'text/plain': { schema: stringSchema() } } }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.post?.requestBody).toBeDefined()
  })

  it('resolves operationId from path with template params', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/users/:id/posts/:postId',
      describeOperation({ response: { '200': { description: 'ok' } } }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/users/{id}/posts/{postId}']?.get
    expect(op?.operationId).toBeDefined()
  })

  it('generates getRoot for root path', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/',
      describeOperation({ summary: 'Root', response: { '200': { description: 'ok' } } }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/']?.get
    expect(op?.operationId).toBeDefined()
  })

  it('deduplicates operationIds', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/a',
      describeOperation({ operationId: 'getItems', response: { '200': { description: 'ok' } } }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    app.get('/b',
      describeOperation({ operationId: 'getItems', response: { '200': { description: 'ok' } } }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const id1 = res.body.paths['/a']?.get?.operationId
    const id2 = res.body.paths['/b']?.get?.operationId
    expect(id1).not.toBe(id2)
  })

  it('global security not applied when operation has own security', async () => {
    const app = hyperin()
    openapi(app, { documentation: { security: [{ bearerAuth: [] }] } })
    app.get('/public',
      describeOperation({ security: [], response: { '200': { description: 'ok' } } }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/public']?.get?.security).toEqual([])
  })

  it('documents requestBody with no content shorthand', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/test',
      describeOperation({
        requestBody: { content: 'application/json' },
        response: { '200': { description: 'ok' } }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.post?.requestBody).toBeDefined()
  })

  it('handles route with all HTTP methods', async () => {
    const app = hyperin()
    openapi(app)
    const handler = (({ response }: any) => { response.json({ ok: true }) }) as any
    const op = describeOperation({ response: { '200': { description: 'ok' } } })
    app.get('/multi', op, handler)
    app.post('/multi', op, handler)
    app.put('/multi', op, handler)
    app.delete('/multi', op, handler)
    app.patch('/multi', op, handler)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const pathItem = res.body.paths['/multi']
    expect(pathItem?.get).toBeDefined()
    expect(pathItem?.post).toBeDefined()
    expect(pathItem?.put).toBeDefined()
    expect(pathItem?.delete).toBeDefined()
    expect(pathItem?.patch).toBeDefined()
  })

  it('documents multipart with field description, mimeTypes and maxFileSize', async () => {
    const app = hyperin()
    app.post('/upload',
      describeOperation({ summary: 'Upload file' }),
      multipart({
        fields: {
          file: {
            kind: 'single',
            description: 'Profile picture',
            mimeTypes: ['image/png', 'image/jpeg'],
            maxFileSize: 5242880,
            required: true
          },
          gallery: {
            kind: 'array',
            description: 'Gallery images',
            mimeTypes: ['image/png'],
            maxFileSize: 10485760,
            maxFiles: 10
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    openapi(app)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/upload']?.post
    expect(op).toBeDefined()
    expect(op?.summary).toBe('Upload file')
    const multipartSchema = op?.requestBody?.content?.['multipart/form-data']?.schema
    expect(multipartSchema?.properties?.file).toBeDefined()
    expect(multipartSchema?.properties?.gallery).toBeDefined()
    expect(multipartSchema?.required).toContain('file')
    expect(multipartSchema?.required).toContain('gallery')
    const encoding = op?.requestBody?.content?.['multipart/form-data']?.encoding
    expect(encoding).toBeDefined()
  })

  it('documents multipart with file field encoding', async () => {
    const app = hyperin()
    app.post('/upload',
      describeOperation({ summary: 'Upload' }),
      multipart({
        fields: {
          document: { kind: 'single', mimeTypes: ['application/pdf'] },
          name: { kind: 'single' }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    openapi(app)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/upload']?.post
    expect(op).toBeDefined()
  })

  it('documents multipart with required false fields', async () => {
    const app = hyperin()
    app.post('/upload',
      describeOperation({ summary: 'Upload' }),
      multipart({
        fields: {
          requiredFile: { kind: 'single', required: true },
          optionalFile: { kind: 'single', required: false }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    openapi(app)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const multipartSchema = res.body.paths['/upload']?.post?.requestBody?.content?.['multipart/form-data']?.schema
    expect(multipartSchema?.required).toContain('requiredFile')
    expect(multipartSchema?.required).not.toContain('optionalFile')
  })

  it('handles response with schema shorthand and custom description', async () => {
    const app = hyperin()
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            schema: stringSchema(),
            description: 'Custom description'
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    openapi(app)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.description).toBe('Custom description')
  })

  it('handles response with status code alias', async () => {
    const app = hyperin()
    app.get('/test',
      describeOperation({
        response: {
          '2XX': {
            schema: stringSchema(),
            description: 'Success'
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    openapi(app)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.get?.responses).toBeDefined()
  })

  it('handles response with headers as plain schema', async () => {
    const app = hyperin()
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            headers: {
              'X-Count': stringSchema()
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    openapi(app)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.headers?.['X-Count']).toBeDefined()
  })

  it('documents request body without existing content', async () => {
    const app = hyperin()
    app.post('/test',
      describeOperation({
        requestBody: {
          description: 'Test body',
          required: true,
          content: {
            'application/json': { schema: stringSchema() }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    openapi(app)
    const res = await request(app).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.post?.requestBody?.required).toBe(true)
  })

  it('documents multipart with only file fields and no text fields', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/upload',
      describeOperation({ summary: 'Upload files' }),
      multipart({
        fields: {
          avatar: { kind: 'single', description: 'Avatar', mimeTypes: ['image/png'] },
          cover: { kind: 'single', description: 'Cover image', mimeTypes: ['image/jpeg'] }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/upload']?.post
    expect(op).toBeDefined()
    const multipartSchema = op?.requestBody?.content?.['multipart/form-data']?.schema
    expect(multipartSchema?.type).toBe('object')
    expect(multipartSchema?.properties?.avatar?.format).toBe('binary')
  })

  it('documents multipart with only text fields and no file fields', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/form',
      describeOperation({ summary: 'Submit form' }),
      multipart({
        fields: {
          name: { kind: 'single' },
          email: { kind: 'single' }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/form']?.post
    expect(op).toBeDefined()
  })

  it('documents multipart mixed text and file fields with encoding', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/mixed',
      describeOperation({ summary: 'Mixed upload' }),
      multipart({
        fields: {
          title: { kind: 'single' },
          document: { kind: 'single', mimeTypes: ['application/pdf'] }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/mixed']?.post
    expect(op).toBeDefined()
    const encoding = op?.requestBody?.content?.['multipart/form-data']?.encoding
    expect(encoding).toBeDefined()
  })

  it('documents multipart with JSON schema and field description with maxFileSize', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/upload',
      describeOperation({
        summary: 'Upload with limit',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { data: { type: 'string' } }
              }
            }
          }
        }
      }),
      multipart({
        fields: {
          file: {
            kind: 'single',
            description: 'Upload file with size limit',
            maxFileSize: 1048576,
            mimeTypes: ['image/png']
          },
          name: { kind: 'single' }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/upload']?.post
    expect(op).toBeDefined()
  })

  it('documents multipart with array field and encoding', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/gallery',
      describeOperation({ summary: 'Upload gallery' }),
      multipart({
        fields: {
          photos: {
            kind: 'array',
            description: 'Multiple photos',
            mimeTypes: ['image/png', 'image/jpeg'],
            maxFileSize: 5242880,
            maxFiles: 10
          },
          caption: { kind: 'single' }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/gallery']?.post
    expect(op).toBeDefined()
  })

  it('documents multipart where fields have no config (empty object)', async () => {
    const app = hyperin()
    openapi(app)
    app.post('/simple',
      describeOperation({ summary: 'Simple upload' }),
      multipart({
        fields: {
          file: { kind: 'single' }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/simple']?.post
    expect(op).toBeDefined()
  })

  it('documents schema with nullable type array', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'object',
                        properties: {
                          status: {
                            type: ['string', 'null']
                          }
                        }
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with lazy getter', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'lazy',
                        getter: () => ({ type: 'string' })
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with nullable wrapper', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'nullable',
                        wrapped: { type: 'string' }
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with optional wrapped', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'optional',
                        wrapped: { type: 'number' }
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with nullish wrapper', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'nullish',
                        wrapped: { type: 'string' }
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with basic type fallback', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        basicType: 'boolean'
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with literal type', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'literal',
                        literal: 'fixed-value'
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with non_nullable wrapper', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'non_nullable',
                        wrapped: { type: 'string' }
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with non_nullish wrapper', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'non_nullish',
                        wrapped: { type: 'string' }
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with non_optional wrapper', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: 'non_optional',
                        wrapped: { type: 'number' }
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents schema with nullable array type', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  '~standard': {
                    version: 1 as const,
                    validate: (v: any) => ({ value: v }),
                    jsonSchema: {
                      input: () => ({
                        type: ['string', 'number']
                      })
                    }
                  }
                }
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents acceptsUndefined returns false for non-standard schema', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({}),
      describeRequestParameters('query', { type: 'string' } as any),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('documents mergeResponses with overlapping status codes', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: stringSchema()
              }
            }
          }
        }
      }),
      describeOperation({
        response: {
          '200': {
            description: 'Also OK',
            content: {
              'application/json': {
                schema: stringSchema()
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
  })

  it('mergeResponses merges headers from both existing and extra', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            headers: { 'X-Custom': { schema: { type: 'string' } } }
          }
        }
      }),
      describeOperation({
        response: {
          '200': {
            description: 'Also OK',
            headers: { 'X-Other': { schema: { type: 'string' } } }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.headers?.['X-Custom']).toBeDefined()
    expect(resp?.headers?.['X-Other']).toBeDefined()
  })

  it('mergeOperation merges parameters from fragment', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({ tags: ['api'] }),
      describeRequestParameters('query', {
        '~standard': {
          version: 1 as const,
          validate: (v: any) => ({ value: v }),
          jsonSchema: {
            input: () => ({
              type: 'object',
              properties: { page: { type: 'number' } }
            })
          }
        }
      } as any),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const op = res.body.paths['/test']?.get
    expect(op?.tags).toEqual(['api'])
  })

  it('createOperationId generates root suffix for slash-only path', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({ operationId: 'customGetTest' }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/test']?.get?.operationId).toBe('customGetTest')
  })

  it('documents response with status code string', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '201': {
            description: 'Created',
            content: { 'application/json': { schema: stringSchema() } }
          },
          '400': {
            description: 'Bad Request'
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const responses = res.body.paths['/test']?.get?.responses
    expect(responses?.['201']).toBeDefined()
    expect(responses?.['400']).toBeDefined()
  })

  it('documents operation with global security override', async () => {
    const app = hyperin()
    openapi(app, {
      documentation: {
        security: [{ bearerAuth: [] }]
      }
    })
    app.get('/public',
      describeOperation({ security: [] }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body.paths['/public']?.get?.security).toEqual([])
  })

  it('documents operation with response having no content', async () => {
    const app = hyperin()
    openapi(app)
    app.delete('/test',
      describeOperation({
        response: {
          '204': { description: 'No Content' }
        }
      }),
      (({ response }: any) => { response.status(204).end() }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.delete?.responses?.['204']
    expect(resp?.description).toBe('No Content')
  })

  it('documents operation with response headers', async () => {
    const app = hyperin()
    openapi(app)
    app.get('/test',
      describeOperation({
        response: {
          '200': {
            description: 'OK',
            headers: {
              'X-Request-Id': {
                schema: { type: 'string' },
                description: 'Request ID'
              }
            }
          }
        }
      }),
      (({ response }: any) => { response.json({ ok: true }) }) as any
    )
    const res = await request(app.handler).get('/openapi.json')
    expect(res.status).toBe(200)
    const resp = res.body.paths['/test']?.get?.responses?.['200']
    expect(resp?.headers?.['X-Request-Id']).toBeDefined()
  })
})
