import { describe, expect, it } from '@jest/globals'
import request from 'supertest'
import hyperin from '#/instance'

import {
  schemaToOpenAPI,
  getOpenAPIDocument,
  clearOpenAPIRegistry,
  model,
  openapi,
  describeOperation,
  describeRequestParameters,
  bearerAuth,
  basicAuth,
  apiKeyAuth,
  cookieAuth,
  oauth2Auth,
  withHeader,
} from '#/openapi/index'
import type { OpenAPIRegistryState } from '#/openapi/openapi'

// Importa o módulo para garantir execução das declarações @internal
import '#/openapi/openapi'

describe('schemaToOpenAPI string references', () => {
  it('returns string type for unregistered model names', () => {
    const result = schemaToOpenAPI('UnknownModel')
    expect(result).toEqual({ type: 'string' })
  })

  it('returns $ref when components option is enabled', () => {
    const registry: OpenAPIRegistryState = {
      options: { components: true },
      modelRegistry: new Map([['User', { type: 'object' }]]),
      routeRegistry: new Map(),
      context: { options: { components: true } }
    }
    const result = schemaToOpenAPI('User', 'input', {
      modelRegistry: registry.modelRegistry,
      options: { components: true }
    })
    expect(result).toEqual({ $ref: '#/components/schemas/User' })
  })

  it('returns inline clone when components is disabled', () => {
    const result = schemaToOpenAPI('User', 'input', {
      modelRegistry: new Map([['User', { type: 'object', properties: {} }]]),
      options: {}
    })
    expect(result).toEqual({ type: 'object', properties: {} })
  })

  it('returns object for null/undefined/primitive inputs', () => {
    expect(schemaToOpenAPI(null)).toEqual({ type: 'object' })
    expect(schemaToOpenAPI(undefined)).toEqual({ type: 'object' })
    expect(schemaToOpenAPI(42)).toEqual({ type: 'object' })
    expect(schemaToOpenAPI(true)).toEqual({ type: 'object' })
  })
})

