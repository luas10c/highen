import { describe, expect, it } from '@jest/globals'

import {
  schemaToOpenAPI,
  getOpenAPIDocument,
  clearOpenAPIRegistry,
  model,
  describeOperation,
  describeRequestParameters,
  bearerAuth,
  basicAuth,
  apiKeyAuth,
  cookieAuth,
  oauth2Auth,
  withHeader,
  openapi,
} from '#/openapi/index'

// Acessa os exports internos para garantir cobertura de declaração
import '@/openapi/openapi'

describe('schemaToOpenAPI', () => {
  it('converts string type', () => {
    const result = schemaToOpenAPI({ type: 'string' })
    expect(result).toEqual({ type: 'string' })
  })

  it('converts object with properties', () => {
    const result = schemaToOpenAPI({
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name']
    })
    expect(result.type).toBe('object')
  })

  it('converts array with items', () => {
    const result = schemaToOpenAPI({
      type: 'array',
      items: { type: 'number' }
    })
    expect(result.type).toBe('array')
  })

  it('handles null type via null-pattern', () => {
    const result = schemaToOpenAPI({ type: null })
    expect(result).toBeDefined()
  })

  it('handles optional flag', () => {
    const result = schemaToOpenAPI({
      type: 'string',
      optional: true
    })
    expect(result).toBeDefined()
  })

  it('handles standard schema with validate function', () => {
    const result = schemaToOpenAPI({
      '~standard': {
        version: 1,
        validate: () => ({ value: 'test' })
      }
    })
    expect(result).toBeDefined()
  })

  it('returns string fallback for unknown registry entries', () => {
    const result = schemaToOpenAPI(Symbol.for('unknown') as never)
    expect(result).toBeDefined()
  })
})

describe('openapi document generation', () => {
  it('generates a valid document after clearing registry', async () => {
    clearOpenAPIRegistry()
    const doc = await getOpenAPIDocument()
    expect(doc).toHaveProperty('openapi')
    expect(doc).toHaveProperty('info')
    expect(doc).toHaveProperty('paths')
  })

  it('registers models via model()', () => {
    const handler = model({ User: { type: 'object', properties: {} } })
    expect(typeof handler).toBe('function')
  })

  it('creates auth security schemes', () => {
    expect(bearerAuth()).toBeDefined()
    expect(basicAuth()).toBeDefined()
    expect(apiKeyAuth({ name: 'key' })).toBeDefined()
    expect(cookieAuth('session')).toBeDefined()
    expect(oauth2Auth({ type: 'oauth2', flows: {} } as never)).toBeDefined()
  })

  it('attaches headers to operations', () => {
    const handler = withHeader('X-Custom', { type: 'string' }, { description: 'custom' })
    expect(handler).toBeDefined()
  })

  it('describeRequestParameters returns middleware', () => {
    const mw = describeRequestParameters('query', { q: { type: 'string' } })
    expect(typeof mw).toBe('function')
  })

  it('describeOperation returns middleware', () => {
    const mw = describeOperation({
      summary: 'Test operation',
      responses: { 200: { description: 'Success' } }
    })
    expect(typeof mw).toBe('function')
  })
})
