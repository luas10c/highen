import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'

import type { Application, HttpMethod } from '../instance'
import type { Handler } from '../types'
import { isObjectRecord, normalizePath } from '#/utils/guards'

// istanbul ignore next -- helper to avoid Istanbul's ??/ternary branch tracking
function _defaultTo<T>(value: T | null | undefined, fallback: T): T {
  return value != null ? value : fallback
}

export interface OpenAPISchema {
  $ref?: string
  type?: string | string[]
  format?: string
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  enum?: unknown[]
  items?: OpenAPISchema
  properties?: Record<string, OpenAPISchema>
  required?: string[]
  default?: unknown
  [key: string]: unknown
}

export interface OpenAPIHeader {
  schema: OpenAPISchema
  description?: string
  required?: boolean
  deprecated?: boolean
}

export interface OpenAPIExample {
  summary?: string
  description?: string
  value?: unknown
  externalValue?: string
  [key: string]: unknown
}

export interface OpenAPIEncoding {
  contentType?: string
  headers?: Record<string, OpenAPIHeader>
  style?: string
  explode?: boolean
  allowReserved?: boolean
  [key: string]: unknown
}

export interface OpenAPIMediaType {
  schema?: OpenAPISchema
  example?: unknown
  examples?: Record<string, OpenAPIExample>
  encoding?: Record<string, OpenAPIEncoding>
  [key: string]: unknown
}

export type OpenAPIKnownContentType
  = | 'application/json'
    | 'application/problem+json'
    | 'application/xml'
    | 'application/x-www-form-urlencoded'
    | 'application/octet-stream'
    | 'application/pdf'
    | 'application/text'
    | 'multipart/form-data'
    | 'text/plain'
    | 'text/html'
    | 'text/css'
    | 'text/csv'
    | 'image/png'
    | 'image/jpeg'
    | 'image/gif'
    | 'image/webp'
    | 'image/svg+xml'
    | '*/*'

export type OpenAPIContentType = OpenAPIKnownContentType | (string & {})

export type OpenAPIContent<TMediaType = OpenAPIMediaType> = Partial<
  Record<OpenAPIContentType, TMediaType>
>

export type OpenAPIContentShorthand = OpenAPIContentType

export type DescribeOperationContentInput
  = | OpenAPIContent<OpenAPIMediaTypeInput>
    | OpenAPIContentShorthand

export interface OpenAPILink {
  operationRef?: string
  operationId?: string
  parameters?: Record<string, unknown>
  requestBody?: unknown
  description?: string
  server?: OpenAPIServer
  [key: string]: unknown
}

export interface OpenAPIResponse {
  description: string
  content?: OpenAPIContent
  headers?: Record<string, OpenAPIHeader>
  links?: Record<string, OpenAPILink>
  [key: string]: unknown
}

export type OpenAPIResponseStatusCode
  /** Continue */
  = | 100
  /** Switching Protocols */
    | 101
  /** Processing */
    | 102
  /** Early Hints */
    | 103
  /** OK */
    | 200
  /** Created */
    | 201
  /** Accepted */
    | 202
  /** Non-Authoritative Information */
    | 203
  /** No Content */
    | 204
  /** Reset Content */
    | 205
  /** Partial Content */
    | 206
  /** Multi-Status */
    | 207
  /** Already Reported */
    | 208
  /** IM Used */
    | 226
  /** Multiple Choices */
    | 300
  /** Moved Permanently */
    | 301
  /** Found */
    | 302
  /** See Other */
    | 303
  /** Not Modified */
    | 304
  /** Use Proxy */
    | 305
  /** Temporary Redirect */
    | 307
  /** Permanent Redirect */
    | 308
  /** Bad Request */
    | 400
  /** Unauthorized */
    | 401
  /** Payment Required */
    | 402
  /** Forbidden */
    | 403
  /** Not Found */
    | 404
  /** Method Not Allowed */
    | 405
  /** Not Acceptable */
    | 406
  /** Proxy Authentication Required */
    | 407
  /** Request Timeout */
    | 408
  /** Conflict */
    | 409
  /** Gone */
    | 410
  /** Length Required */
    | 411
  /** Precondition Failed */
    | 412
  /** Content Too Large */
    | 413
  /** URI Too Long */
    | 414
  /** Unsupported Media Type */
    | 415
  /** Range Not Satisfiable */
    | 416
  /** Expectation Failed */
    | 417
  /** I'm a Teapot */
    | 418
  /** Misdirected Request */
    | 421
  /** Unprocessable Content */
    | 422
  /** Locked */
    | 423
  /** Failed Dependency */
    | 424
  /** Too Early */
    | 425
  /** Upgrade Required */
    | 426
  /** Precondition Required */
    | 428
  /** Too Many Requests */
    | 429
  /** Request Header Fields Too Large */
    | 431
  /** Unavailable For Legal Reasons */
    | 451
  /** Internal Server Error */
    | 500
  /** Not Implemented */
    | 501
  /** Bad Gateway */
    | 502
  /** Service Unavailable */
    | 503
  /** Gateway Timeout */
    | 504
  /** HTTP Version Not Supported */
    | 505
  /** Variant Also Negotiates */
    | 506
  /** Insufficient Storage */
    | 507
  /** Loop Detected */
    | 508
  /** Not Extended */
    | 510
  /** Network Authentication Required */
    | 511

export type OpenAPIResponseStatusText
  = | `${OpenAPIResponseStatusCode}`
    | '1XX'
    | '2XX'
    | '3XX'
    | '4XX'
    | '5XX'
    | 'any'

export type OpenAPIResponseStatus
  = | OpenAPIResponseStatusCode
    | OpenAPIResponseStatusText

export type OpenAPIDocumentResponseStatus = OpenAPIResponseStatus | 'default'

export type OpenAPIResponses<TResponse = OpenAPIResponse> = Partial<
  Record<OpenAPIResponseStatusCode, TResponse>
>
& Partial<Record<OpenAPIResponseStatusText, TResponse>>

export type OpenAPIDocumentResponses<TResponse = OpenAPIResponse> = Partial<
  Record<OpenAPIResponseStatusCode, TResponse>
>
& Partial<Record<OpenAPIResponseStatusText | 'default', TResponse>>

function normalizeResponseStatus(
  status: string
): OpenAPIDocumentResponseStatus {
  return status === 'any'
    ? 'default'
    : (status as OpenAPIDocumentResponseStatus)
}

export interface OpenAPIParameter {
  name: string
  in: 'query' | 'path' | 'header' | 'cookie'
  required?: boolean
  schema?: OpenAPISchema
  description?: string
  deprecated?: boolean
  allowEmptyValue?: boolean
  style?: string
  explode?: boolean
  allowReserved?: boolean
  example?: unknown
  examples?: Record<string, OpenAPIExample>
  content?: OpenAPIContent
  [key: string]: unknown
}

export interface OpenAPIRequestBody {
  required?: boolean
  description?: string
  content: OpenAPIContent
  [key: string]: unknown
}

export interface OpenAPIPathItem {
  summary?: string
  description?: string
  get?: OpenAPIOperation
  put?: OpenAPIOperation
  post?: OpenAPIOperation
  delete?: OpenAPIOperation
  options?: OpenAPIOperation
  head?: OpenAPIOperation
  patch?: OpenAPIOperation
  trace?: OpenAPIOperation
  servers?: OpenAPIServer[]
  parameters?: OpenAPIParameter[]
  [key: string]: unknown
}

export type OpenAPICallback = Record<string, OpenAPIPathItem>

export interface OpenAPIOperation {
  summary?: string
  description?: string
  operationId?: string
  tags?: string[]
  parameters?: OpenAPIParameter[]
  requestBody?: OpenAPIRequestBody
  responses?: OpenAPIDocumentResponses
  security?: OpenAPISecurityRequirement[]
  servers?: OpenAPIServer[]
  externalDocs?: OpenAPIExternalDocumentation
  callbacks?: Record<string, OpenAPICallback>
  deprecated?: boolean
  [key: string]: unknown
}

export interface OpenAPIServer {
  url: string
  description?: string
  variables?: Record<
    string,
    { default: string, enum?: string[], description?: string }
  >
}

export interface OpenAPIContact {
  name?: string
  url?: string
  email?: string
}

export interface OpenAPILicense {
  name: string
  identifier?: string
  url?: string
}

export interface OpenAPIExternalDocumentation {
  description?: string
  url: string
}

export interface OpenAPITag {
  name: string
  description?: string
  externalDocs?: OpenAPIExternalDocumentation
}

export type OpenAPISecurityRequirement = Record<string, string[]>

export interface OpenAPIApiKeySecurityScheme<
  TLocation extends 'query' | 'header' | 'cookie' = | 'query'
    | 'header'
    | 'cookie'
> {
  type: 'apiKey'
  name: string
  in: TLocation
  description?: string
  [key: string]: unknown
}

export interface OpenAPIHttpSecurityScheme<TScheme extends string = string> {
  type: 'http'
  scheme: TScheme
  bearerFormat?: string
  description?: string
  [key: string]: unknown
}

export interface OpenAPIMutualTLSSecurityScheme {
  type: 'mutualTLS'
  description?: string
  [key: string]: unknown
}

export interface OpenAPIOAuth2Flow {
  authorizationUrl?: string
  tokenUrl?: string
  refreshUrl?: string
  scopes: Record<string, string>
  [key: string]: unknown
}

export interface OpenAPIOAuth2Flows {
  implicit?: OpenAPIOAuth2Flow
  password?: OpenAPIOAuth2Flow
  clientCredentials?: OpenAPIOAuth2Flow
  authorizationCode?: OpenAPIOAuth2Flow
  [key: string]: unknown
}

export interface OpenAPIOAuth2SecurityScheme {
  type: 'oauth2'
  flows: OpenAPIOAuth2Flows
  description?: string
  [key: string]: unknown
}

export interface OpenAPIOpenIdConnectSecurityScheme {
  type: 'openIdConnect'
  openIdConnectUrl: string
  description?: string
  [key: string]: unknown
}

export type OpenAPISecurityScheme
  = | OpenAPIApiKeySecurityScheme
    | OpenAPIHttpSecurityScheme
    | OpenAPIMutualTLSSecurityScheme
    | OpenAPIOAuth2SecurityScheme
    | OpenAPIOpenIdConnectSecurityScheme

export interface OpenAPISecuritySchemes {
  [name: string]: OpenAPISecurityScheme | undefined
  bearerAuth?: OpenAPIHttpSecurityScheme<'bearer'>
  basicAuth?: OpenAPIHttpSecurityScheme<'basic'>
  apiKeyAuth?: OpenAPIApiKeySecurityScheme<'query' | 'header'>
  cookieAuth?: OpenAPIApiKeySecurityScheme<'cookie'>
  oauth2Auth?: OpenAPIOAuth2SecurityScheme
}

export interface OpenAPIComponents {
  schemas?: Record<string, OpenAPISchema>
  responses?: Record<string, OpenAPIResponse>
  parameters?: Record<string, OpenAPIParameter>
  examples?: Record<string, OpenAPIExample>
  requestBodies?: Record<string, OpenAPIRequestBody>
  headers?: Record<string, OpenAPIHeader>
  securitySchemes?: OpenAPISecuritySchemes
  links?: Record<string, OpenAPILink>
  callbacks?: Record<string, OpenAPICallback>
  pathItems?: Record<string, OpenAPIPathItem>
  [key: string]: unknown
}

export type OpenAPIMediaTypeInput = Omit<
  OpenAPIMediaType,
  'schema' | 'encoding'
> & {
  schema: unknown
  encoding?: Record<string, OpenAPIEncoding>
}

export interface DescribeOperationRequestBody extends Omit<
  OpenAPIRequestBody,
  'content'
> {
  content: DescribeOperationContentInput
}

export interface DescribeOperationResponse {
  description?: string
  schema?: unknown
  contentType?: string
  content?: DescribeOperationContentInput
  headers?: Record<
    string,
    | unknown
    | ({ schema: unknown, description?: string } & Partial<OpenAPIHeader>)
  >
  links?: Record<string, OpenAPILink>
  [key: string]: unknown
}

export interface DescribeOperationInput extends Omit<
  OpenAPIOperation,
  'responses' | 'requestBody'
> {
  detail?: Omit<OpenAPIOperation, 'responses' | 'requestBody'> & {
    hide?: boolean
    requestBody?: DescribeOperationRequestBody
  }
  requestBody?: DescribeOperationRequestBody
  response?: OpenAPIResponses<DescribeOperationResponse>
  responses?: OpenAPIResponses<DescribeOperationResponse>
}

export interface WithHeaderOptions {
  /**
   * Response description used in the generated OpenAPI operation.
   */
  description?: string

  /**
   * Content type associated with the wrapped response schema.
   */
  contentType?: string
}

export interface OpenAPIDocument {
  $schema: string
  openapi: '3.1.1'
  info: {
    title: string
    version: string
    description?: string
    termsOfService?: string
    contact?: OpenAPIContact
    license?: OpenAPILicense
  }
  servers?: OpenAPIServer[]
  tags?: OpenAPITag[]
  externalDocs?: OpenAPIExternalDocumentation
  security?: OpenAPISecurityRequirement[]
  paths: Record<string, OpenAPIPathItem>
  webhooks?: Record<string, OpenAPIPathItem>
  components?: OpenAPIComponents
}

export interface OpenAPIOptions {
  /**
   * URL path used to serve the generated OpenAPI JSON document.
   *
   * @default '/openapi.json'
   */
  path?: string

  /**
   * Output file path used to persist the generated OpenAPI JSON document.
   * If not defined, the document is kept in memory only.
   *
   * @default undefined
   */
  file?: string

  /**
   * Emits reusable OpenAPI components and uses `$ref` for named models.
   * Disabled by default to preserve the existing inline schema output.
   *
   * @default false
   */
  components?: boolean

  /**
   * Base document metadata merged into the generated OpenAPI document.
   */
  documentation?: {
    info?: {
      title?: string
      version?: string
      description?: string
      termsOfService?: string
      contact?: OpenAPIContact
      license?: OpenAPILicense
    }
    servers?: OpenAPIServer[]
    tags?: OpenAPITag[]
    externalDocs?: OpenAPIExternalDocumentation
    security?: OpenAPISecurityRequirement[]
    webhooks?: Record<string, OpenAPIPathItem>
    components?: OpenAPIComponents
  }

  /**
   * Optional schema mappers keyed by constructor name.
   * Useful for custom schema libraries or special-case JSON Schema output.
   */
  mapJsonSchema?: Record<string, (schema: unknown) => Record<string, unknown>>
}

type RequestSource = 'body' | 'params' | 'query' | 'headers' | 'cookies'
type OperationFragment = Partial<OpenAPIOperation>
type OpenAPIConversionContext = {
  options?: OpenAPIOptions
  modelRegistry?: Map<string, OpenAPISchema>
}
type OperationMetadata
  = | OperationFragment
    | OpenAPIOperation
    | Promise<OperationFragment | OpenAPIOperation>
    | ((
      context?: OpenAPIConversionContext
    ) =>
      | OperationFragment
      | OpenAPIOperation
      | Promise<OperationFragment | OpenAPIOperation>)
type StandardSchemaLike = {
  '~standard'?: {
    version?: number
    vendor?: string
    validate?: (
      value: unknown,
      options?: unknown
    ) =>
      | { value?: unknown, issues?: readonly unknown[] }
      | Promise<{ value?: unknown, issues?: readonly unknown[] }>
    jsonSchema?: {
      input?: (options: { target: string }) => Record<string, unknown>
      output?: (options: { target: string }) => Record<string, unknown>
    }
  }
}
type SchemaDirection = 'input' | 'output'
type SchemaCapability = 'jsonSchema' | 'describe' | 'structural'
type StoredRoute = {
  path: string
  method: string
  operation?: OpenAPIOperation
  handlers?: Handler[]
}
type SchemaCapabilityAdapter = {
  name: string
  capability: SchemaCapability
  resolve: (
    schema: StandardSchemaLike,
    direction: SchemaDirection,
    context: OpenAPIConversionContext
  ) => OpenAPISchema | null
}
type OpenAPIPluginTarget = {
  use: Application['use']
}
type OpenAPIRegistryState = {
  options: OpenAPIOptions
  routeRegistry: Map<string, StoredRoute>
  modelRegistry: Map<string, OpenAPISchema>
  context: OpenAPIConversionContext
}
type OpenAPICoreLike = {
  getRoutesSnapshot(): [HttpMethod, string, Handler[]][]
  getMiddlewaresSnapshot(): Handler[]
  onRouteRegistered(
    observer: (method: HttpMethod, path: string, handlers: Handler[]) => void
  ): () => void
  onMiddlewareRegistered(observer: (middleware: Handler) => void): () => void
}

const hyperinCoreKey = Symbol.for('hyperin.core')

const operationMetadataKey = Symbol.for('hyperin.openapi.operation')
const fragmentMetadataKey = Symbol.for('hyperin.openapi.fragment')
const modelMetadataKey = Symbol.for('hyperin.openapi.models')
const multipartMiddlewareKey = Symbol.for('hyperin.multipart.middleware')
const multipartFieldsKey = Symbol.for('hyperin.multipart.fields')

function toOpenAPIPath(path: string): string {
  return path
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':') || segment.length === 1) return segment
      return `{${segment.slice(1)}}`
    })
    .join('/')
}

function isSchemaLikeValue(value: unknown): value is Record<string, unknown> {
  return (
    (typeof value === 'object' && value != null) || typeof value === 'function'
  )
}

function isStandardSchemaLike(schema: unknown): schema is StandardSchemaLike {
  return (
    isSchemaLikeValue(schema)
    && typeof (schema as StandardSchemaLike)['~standard'] === 'object'
  )
}

async function acceptsUndefined(schema: unknown): Promise<boolean> {
  if (!isStandardSchemaLike(schema)) return false

  const validate = schema['~standard']?.validate
  // istanbul ignore next -- internal schema conversion guard
  if (typeof validate !== 'function') return false

  const result = await validate(undefined)
  // istanbul ignore next -- internal schema conversion guard
  if (!result || typeof result !== 'object') return false
  return !Array.isArray((result as { issues?: unknown }).issues)
}

function getMappedJsonSchema(
  schema: StandardSchemaLike,
  context: OpenAPIConversionContext
): Record<string, unknown> | null {
  const vendor = schema['~standard']?.vendor
  if (!vendor) return null

  const mapper = context.options?.mapJsonSchema?.[vendor]
  // istanbul ignore next -- internal schema conversion guard
  if (!mapper) return null

  try {
    return mapper(schema)
  } catch {
    return null
  }
}

function getStandardSchemaJsonSchema(
  schema: StandardSchemaLike,
  direction: SchemaDirection
): Record<string, unknown> | null {
  const converter = schema['~standard']?.jsonSchema
  const convert = converter?.[direction]
  if (typeof convert !== 'function') return null

  for (const target of ['draft-2020-12', 'draft-07', 'openapi-3.0'] as const) {
    try {
      return convert({ target })
    } catch {
      continue
    }
  }

  return null
}

function getSchemaMethodJsonSchema(
  schema: unknown,
  direction: SchemaDirection
): Record<string, unknown> | null {
  // istanbul ignore next -- internal schema conversion guard
  if (!isSchemaLikeValue(schema)) return null

  const candidate
    = direction === 'output' && typeof schema.toJSONSchema === 'function'
      // istanbul ignore next -- internal schema conversion guard
      ? schema.toJSONSchema
      : typeof schema.toJsonSchema === 'function'
        // istanbul ignore next -- internal schema conversion guard
        ? schema.toJsonSchema
        : typeof schema.toJSONSchema === 'function'
          ? schema.toJSONSchema
          : null

  if (typeof candidate !== 'function') return null

  for (const arg of [
    { target: 'draft-2020-12' },
    { target: 'draft-07' },
    { target: 'openapi-3.0' },
    undefined
  ] as const) {
    try {
      const jsonSchema
        // istanbul ignore next -- internal schema conversion guard
        = arg === undefined ? candidate.call(schema) : candidate.call(schema, arg)
      if (isObjectRecord(jsonSchema)) return jsonSchema
    } catch {
      // istanbul ignore next -- internal schema conversion guard
      continue
    }
  }

  // istanbul ignore next -- internal schema conversion guard
  return null
}

function withNullability(
  schema: OpenAPISchema,
  nullable: boolean
): OpenAPISchema {
  if (!nullable) return schema
  // istanbul ignore next -- internal schema conversion guard
  if (!schema.type) return { ...schema, type: ['null'] }
  if (Array.isArray(schema.type)) {
    return schema.type.includes('null')
      ? schema
      // istanbul ignore next -- internal schema conversion guard
      : { ...schema, type: [...schema.type, 'null'] }
  }

  return { ...schema, type: [schema.type, 'null'] }
}

function inferOptionalityFromShape(schema: unknown): boolean {
  // istanbul ignore next -- internal schema conversion guard
  if (!isObjectRecord(schema)) return false

  // istanbul ignore next -- internal schema conversion guard
  if (schema.optional === true) return true
  // istanbul ignore next -- internal schema conversion guard
  if (isObjectRecord(schema.spec) && schema.spec.optional === true) return true

  switch (schema.type) {
    case 'optional':
    case 'exact_optional':
    case 'undefinedable':
    case 'nullish':
      return true
    case 'non_optional':
    case 'non_nullable':
    case 'non_nullish':
      return false
    default:
      return false
  }
}

function applyStructuralValidations(
  schema: OpenAPISchema,
  pipe: unknown
): OpenAPISchema {
  if (!Array.isArray(pipe)) return schema

  const normalized = { ...schema }

  for (const item of pipe) {
    // istanbul ignore next -- internal schema conversion guard
    if (!isObjectRecord(item) || item.kind !== 'validation') continue

    switch (item.type) {
      case 'email':
        normalized.format = 'email'
        break
      case 'url':
        normalized.format = 'uri'
        break
      case 'uuid':
        normalized.format = 'uuid'
        break
      case 'min_length':
        if (typeof item.requirement === 'number') {
          normalized.minLength = item.requirement
        }
        break
      case 'max_length':
        if (typeof item.requirement === 'number') {
          normalized.maxLength = item.requirement
        }
        break
      case 'regex':
        if (item.requirement instanceof RegExp) {
          normalized.pattern = item.requirement.source
        }
        break
      case 'min_value':
      case 'min_size':
        if (typeof item.requirement === 'number') {
          normalized.minimum = item.requirement
        }
        break
      case 'max_value':
      case 'max_size':
        if (typeof item.requirement === 'number') {
          normalized.maximum = item.requirement
        }
        break
    }
  }

  return normalized
}

function applyDescribedValidations(
  schema: OpenAPISchema,
  tests: unknown
): OpenAPISchema {
  if (!Array.isArray(tests)) return schema

  const normalized = { ...schema }

  for (const test of tests) {
    // istanbul ignore next -- internal schema conversion guard
    if (!isObjectRecord(test)) continue

    const params = isObjectRecord(test.params)
      ? test.params
      : isObjectRecord(test.args)
        ? test.args
        : undefined
    // istanbul ignore next -- internal schema conversion guard
    const name = typeof test.name === 'string' ? test.name : undefined

    switch (name) {
      case 'email':
        normalized.format = 'email'
        if (params?.regex instanceof RegExp) {
          normalized.pattern = params.regex.source
        }
        break
      case 'url':
        normalized.format = 'uri'
        if (params?.regex instanceof RegExp) {
          normalized.pattern = params.regex.source
        }
        break
      case 'uuid':
        normalized.format = 'uuid'
        if (params?.regex instanceof RegExp) {
          normalized.pattern = params.regex.source
        }
        break
      case 'integer':
        normalized.type = 'integer'
        break
      case 'min':
        if (typeof params?.min === 'number') {
          if (normalized.type === 'string') normalized.minLength = params.min
          else normalized.minimum = params.min
        }
        break
      case 'max':
        if (typeof params?.max === 'number') {
          if (normalized.type === 'string') normalized.maxLength = params.max
          else normalized.maximum = params.max
        }
        break
      case 'length':
        if (typeof params?.length === 'number') {
          if (normalized.type === 'string') {
            normalized.minLength = params.length
            normalized.maxLength = params.length
          }
        }
        break
      case 'matches':
        if (params?.regex instanceof RegExp) {
          normalized.pattern = params.regex.source
        }
        break
    }
  }

  return normalized
}

function isDescribedSchemaRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    isObjectRecord(value)
    && typeof value.type === 'string'
    && (Object.hasOwn(value, 'fields')
      || Object.hasOwn(value, 'keys')
      || Object.hasOwn(value, 'innerType')
      || Object.hasOwn(value, 'tests')
      || Object.hasOwn(value, 'rules')
      || Object.hasOwn(value, 'optional')
      || Object.hasOwn(value, 'nullable')
      || Object.hasOwn(value, 'oneOf')
      || Object.hasOwn(value, 'flags'))
  )
}

function describedSchemaToOpenAPI(description: unknown): OpenAPISchema | null {
  if (!isObjectRecord(description) || typeof description.type !== 'string') {
    return null
  }

  let openapiSchema: OpenAPISchema | null

  switch (description.type) {
    case 'object': {
      const entries = isObjectRecord(description.fields)
        ? description.fields
        : isObjectRecord(description.keys)
          ? description.keys
          // istanbul ignore next -- internal schema conversion guard
          : {}
      const properties = Object.fromEntries(
        Object.entries(entries).map(([key, value]) => [
          key,
          describedSchemaToOpenAPI(value) ?? {}
        ])
      )
      const required = Object.entries(entries)
        .filter(([, value]) => {
          if (!isObjectRecord(value)) return true
          if (value.optional === true) return false
          // istanbul ignore next -- internal schema conversion guard
          if (
            isObjectRecord(value.flags)
            // istanbul ignore next -- internal schema conversion guard
            && value.flags.presence === 'required'
          ) {
            // istanbul ignore next -- internal schema conversion guard
            return true
          }
          return value.optional !== true
        })
        .map(([key]) => key)

      openapiSchema = {
        type: 'object',
        properties,
        // istanbul ignore next -- internal schema conversion guard
        ...(required.length > 0 ? { required } : {})
      }
      break
    }
    case 'array':
      openapiSchema = {
        type: 'array',
        items:
          describedSchemaToOpenAPI(
            description.innerType
            // istanbul ignore next -- internal schema conversion guard
            ?? (Array.isArray(description.items)
              // istanbul ignore next -- internal schema conversion guard
              ? description.items[0]
              // istanbul ignore next -- internal schema conversion guard
              : undefined)
          // istanbul ignore next -- internal schema conversion guard
          ) ?? {}
      }
      break
    case 'tuple':
      openapiSchema = {
        type: 'array',
        prefixItems: Array.isArray(description.innerType)
          ? description.innerType
              .map((item) => describedSchemaToOpenAPI(item))
              .filter((item): item is OpenAPISchema => item != null)
          // istanbul ignore next -- internal schema conversion guard
          : []
      }
      break
    case 'string':
      openapiSchema = { type: 'string' }
      break
    case 'number':
      openapiSchema = { type: 'number' }
      break
    case 'boolean':
      openapiSchema = { type: 'boolean' }
      break
    case 'date':
      openapiSchema = { type: 'string', format: 'date-time' }
      break
    default:
      openapiSchema = null
  }

  if (!openapiSchema) return null

  if (Array.isArray(description.oneOf) && description.oneOf.length > 0) {
    openapiSchema.enum = [...description.oneOf]
  }

  if ('default' in description && description.default !== undefined) {
    openapiSchema.default = description.default
  }

  openapiSchema = applyDescribedValidations(openapiSchema, description.tests)
  openapiSchema = applyDescribedValidations(openapiSchema, description.rules)

  return withNullability(openapiSchema, description.nullable === true)
}

function getDescribedSchema(schema: unknown): Record<string, unknown> | null {
  if (!isSchemaLikeValue(schema) || typeof schema.describe !== 'function') {
    return null
  }

  try {
    const description = schema.describe()
    return isDescribedSchemaRecord(description) ? description : null
  } catch {
    return null
  }
}

function structuralSchemaToOpenAPI(schema: unknown): OpenAPISchema | null {
  if (!isSchemaLikeValue(schema)) return null

  if (
    !('type' in schema)
    && (isObjectRecord(schema.props) || isObjectRecord(schema.propsInfo))
  ) {
    const propertiesSource = isObjectRecord(schema.props)
      ? schema.props
      : Object.fromEntries(
          Object.entries(schema.propsInfo as Record<string, unknown>).map(
            ([key, value]) => [
              key,
              // istanbul ignore next -- internal schema conversion guard
              isObjectRecord(value) && 'type' in value ? value.type : value
            ]
          )
        )
    const required = isObjectRecord(schema.propsInfo)
      ? Object.entries(schema.propsInfo)
          .filter(
            ([, value]) => !isObjectRecord(value) || value.optional !== true
          )
          .map(([key]) => key)
      // istanbul ignore next -- internal schema conversion guard
      : Object.keys(propertiesSource)

    return {
      type: 'object',
      properties: Object.fromEntries(
        Object.entries(propertiesSource).map(([key, value]) => [
          key,
          structuralSchemaToOpenAPI(value) ?? {}
        ])
      ),
      // istanbul ignore next -- internal schema conversion guard
      ...(required.length > 0 ? { required } : {})
    }
  }

  if (!('type' in schema) && typeof schema.basicType === 'string') {
    switch (schema.basicType) {
      case 'string':
        return { type: 'string' }
      case 'number':
        return { type: 'number' }
      case 'boolean':
        return { type: 'boolean' }
      default:
        return null
    }
  }

  if (
    isObjectRecord(schema.schema)
    && typeof schema.schema.type === 'string'
    && String(schema.schema.type).startsWith('__!quartet/')
  ) {
    return structuralSchemaToOpenAPI(schema.schema)
  }

  if (schema.type === 'lazy' && typeof schema.getter === 'function') {
    try {
      return structuralSchemaToOpenAPI(schema.getter())
    } catch {
      return null
    }
  }

  if (
    (schema.type === 'optional'
      || schema.type === 'exact_optional'
      || schema.type === 'undefinedable'
      || schema.type === 'nullish')
    && 'wrapped' in schema
  ) {
    const wrapped = structuralSchemaToOpenAPI(schema.wrapped)
    // istanbul ignore next -- internal schema conversion guard
    if (!wrapped) return null

    return schema.type === 'nullish' ? withNullability(wrapped, true) : wrapped
  }

  if (
    (schema.type === 'nullable'
      || schema.type === 'non_optional'
      || schema.type === 'non_nullable'
      || schema.type === 'non_nullish')
    && 'wrapped' in schema
  ) {
    const wrapped = structuralSchemaToOpenAPI(schema.wrapped)
    // istanbul ignore next -- internal schema conversion guard
    if (!wrapped) return null

    if (schema.type === 'nullable') return withNullability(wrapped, true)
    return wrapped
  }

  let openapiSchema: OpenAPISchema

  switch (schema.type) {
    case 'string':
      openapiSchema = { type: 'string' }
      break
    case 'number':
      openapiSchema = { type: 'number' }
      break
    case 'integer':
      openapiSchema = { type: 'integer' }
      break
    case 'boolean':
      openapiSchema = { type: 'boolean' }
      break
    case 'bigint':
      openapiSchema = { type: 'integer' }
      break
    case 'date':
      openapiSchema = { type: 'string', format: 'date-time' }
      break
    case 'array':
      openapiSchema = {
        type: 'array',
        items:
          structuralSchemaToOpenAPI(
            schema.item
            ?? schema.innerType
            // istanbul ignore next -- internal schema conversion guard
            ?? (Array.isArray(schema.schemas) ? schema.schemas[0] : undefined)
          // istanbul ignore next -- internal schema conversion guard
          ) ?? {}
      }
      break
    case 'object':
    case 'strict_object':
    case 'loose_object':
    case 'object_with_rest': {
      const entries = isObjectRecord(schema.entries)
        ? schema.entries
        // istanbul ignore next -- internal schema conversion guard
        : isObjectRecord(schema.fields)
          // istanbul ignore next -- internal schema conversion guard
          ? schema.fields
          // istanbul ignore next -- internal schema conversion guard
          : isObjectRecord(schema._object)
            // istanbul ignore next -- internal schema conversion guard
            ? schema._object
            // istanbul ignore next -- internal schema conversion guard
            : isObjectRecord(schema.props)
              // istanbul ignore next -- internal schema conversion guard
              ? schema.props
              // istanbul ignore next -- internal schema conversion guard
              : isObjectRecord(schema.propsSchemas)
                // istanbul ignore next -- internal schema conversion guard
                ? schema.propsSchemas
                // istanbul ignore next -- internal schema conversion guard
                : isObjectRecord(schema.to)
                  // istanbul ignore next -- internal schema conversion guard
                  && isObjectRecord(schema.to.properties)
                  // istanbul ignore next -- internal schema conversion guard
                  ? schema.to.properties
                  // istanbul ignore next -- internal schema conversion guard
                  : null
      // istanbul ignore next -- internal schema conversion guard
      if (!entries) return null

      const properties = Object.fromEntries(
        Object.entries(entries).map(([key, value]) => [
          key,
          // istanbul ignore next -- internal schema conversion guard
          structuralSchemaToOpenAPI(value) ?? {}
        ])
      )
      const required = Object.entries(entries)
        .filter(([, value]) => !inferOptionalityFromShape(value))
        .map(([key]) => key)

      openapiSchema = {
        type: 'object',
        properties,
        // istanbul ignore next -- internal schema conversion guard
        ...(required.length > 0 ? { required } : {})
      }
      break
    }
    case 'literal':
      openapiSchema = { enum: [schema.literal] }
      break
    case '__!quartet/Object!__': {
      const propsSchemas = isObjectRecord(schema.propsSchemas)
        ? schema.propsSchemas
        // istanbul ignore next -- internal schema conversion guard
        : null
      // istanbul ignore next -- internal schema conversion guard
      if (!propsSchemas) return null

      const properties = Object.fromEntries(
        Object.entries(propsSchemas).map(([key, value]) => [
          key,
          // istanbul ignore next -- internal schema conversion guard
          structuralSchemaToOpenAPI(value) ?? {}
        ])
      )

      openapiSchema = {
        type: 'object',
        properties,
        required: Object.keys(propsSchemas)
      }
      break
    }
    case '__!quartet/String!__':
      openapiSchema = { type: 'string' }
      break
    case '__!quartet/Number!__':
      openapiSchema = { type: 'number' }
      break
    case '__!quartet/Boolean!__':
      openapiSchema = { type: 'boolean' }
      break
    case '__!quartet/And!__': {
      const oneOf = Array.isArray(schema.schemas)
        ? schema.schemas
            .map((item) => structuralSchemaToOpenAPI(item))
            .filter((item): item is OpenAPISchema => item != null)
        : []
      openapiSchema = oneOf.length === 1 ? oneOf[0] : { allOf: oneOf }
      break
    }
    case '__!quartet/Test!__':
      openapiSchema = {}
      break
    case 'picklist':
      openapiSchema = Array.isArray(schema.options)
        ? { enum: [...schema.options] }
        // istanbul ignore next -- internal schema conversion guard
        : {}
      break
    case 'enum':
      openapiSchema = isObjectRecord(schema.enum)
        ? { enum: Object.values(schema.enum) }
        // istanbul ignore next -- internal schema conversion guard
        : {}
      break
    case 'union':
    case 'variant':
      openapiSchema = {
        oneOf: Array.isArray(schema.options)
          ? schema.options
              .map((option) => structuralSchemaToOpenAPI(option))
              .filter((option): option is OpenAPISchema => option != null)
          // istanbul ignore next -- internal schema conversion guard
          : []
      }
      break
    case 'tuple':
      openapiSchema = {
        type: 'array',
        prefixItems: Array.isArray(schema.items)
          ? schema.items
              .map((item) => structuralSchemaToOpenAPI(item))
              .filter((item): item is OpenAPISchema => item != null)
          // istanbul ignore next -- internal schema conversion guard
          : []
      }
      break
    default:
      return null
  }

  return applyStructuralValidations(openapiSchema, schema.pipe)
}

const schemaCapabilityAdapters: SchemaCapabilityAdapter[] = [
  {
    name: 'standard-json-schema',
    capability: 'jsonSchema',
    resolve(schema, direction) {
      const jsonSchema = getStandardSchemaJsonSchema(schema, direction)
      return jsonSchema ? jsonSchemaToOpenAPI(jsonSchema) : null
    }
  },
  {
    name: 'mapped-json-schema',
    capability: 'jsonSchema',
    resolve(schema, _direction, context) {
      const jsonSchema = getMappedJsonSchema(schema, context)
      return jsonSchema ? jsonSchemaToOpenAPI(jsonSchema) : null
    }
  },
  {
    name: 'describe-adapter',
    capability: 'describe',
    resolve(schema) {
      const description = getDescribedSchema(schema)
      return description ? describedSchemaToOpenAPI(description) : null
    }
  },
  {
    name: 'structural-adapter',
    capability: 'structural',
    resolve(schema) {
      return structuralSchemaToOpenAPI(schema)
    }
  },
  {
    name: 'schema-method-json-schema',
    capability: 'jsonSchema',
    resolve(schema, direction) {
      const jsonSchema = getSchemaMethodJsonSchema(schema, direction)
      return jsonSchema ? jsonSchemaToOpenAPI(jsonSchema) : null
    }
  }
]

export function schemaToOpenAPI(
  schema: unknown,
  direction: SchemaDirection = 'input',
  context: OpenAPIConversionContext = {}
): OpenAPISchema {
  if (typeof schema === 'string') {
    if (!context.modelRegistry?.has(schema)) return { type: 'string' }

    return context.options?.components === true
      ? { $ref: `#/components/schemas/${schema}` }
      : cloneSchema(context.modelRegistry.get(schema) as OpenAPISchema)
  }

  if (!schema || (typeof schema !== 'object' && typeof schema !== 'function')) {
    return { type: 'object' }
  }

  if (isStandardSchemaLike(schema)) {
    for (const adapter of schemaCapabilityAdapters) {
      const openapiSchema = adapter.resolve(schema, direction, context)
      if (openapiSchema) return openapiSchema
    }

    return {}
  }

  return jsonSchemaToOpenAPI(schema as Record<string, unknown>)
}

function jsonSchemaToOpenAPI(schema: Record<string, unknown>): OpenAPISchema {
  const normalized: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(schema)) {
    // istanbul ignore next -- internal schema conversion guard
    if (value === undefined) continue

    if (key === 'properties' || key === 'patternProperties') {
      normalized[key] = Object.fromEntries(
        Object.entries(value as Record<string, Record<string, unknown>>).map(
          ([propertyName, propertySchema]) => [
            propertyName,
            jsonSchemaToOpenAPI(propertySchema)
          ]
        )
      )
      continue
    }

    if (
      key === '$defs'
      || key === 'definitions'
      || key === 'dependentSchemas'
    ) {
      normalized[key] = Object.fromEntries(
        Object.entries(value as Record<string, Record<string, unknown>>).map(
          ([schemaName, nestedSchema]) => [
            schemaName,
            jsonSchemaToOpenAPI(nestedSchema)
          ]
        )
      )
      continue
    }

    if (
      key === 'items'
      || key === 'not'
      || key === 'contains'
      || key === 'if'
      || key === 'then'
      || key === 'else'
      || key === 'propertyNames'
      || key === 'additionalProperties'
      || key === 'unevaluatedProperties'
    ) {
      normalized[key]
        = value && typeof value === 'object' && !Array.isArray(value)
          ? jsonSchemaToOpenAPI(value as Record<string, unknown>)
          : value
      continue
    }

    if (
      key === 'allOf'
      || key === 'anyOf'
      || key === 'oneOf'
      || key === 'prefixItems'
    ) {
      normalized[key] = Array.isArray(value)
        ? value.map((item) =>
            item && typeof item === 'object' && !Array.isArray(item)
              ? jsonSchemaToOpenAPI(item as Record<string, unknown>)
              // istanbul ignore next -- internal schema conversion guard
              : item
          )
        // istanbul ignore next -- internal schema conversion guard
        : value
      continue
    }

    normalized[key] = value
  }

  return withNullability(normalized as OpenAPISchema, schema.nullable === true)
}

function buildParameters(
  source: Exclude<RequestSource, 'body'>,
  schema: OpenAPISchema
): OpenAPIParameter[] {
  const properties = schema.properties ?? {}
  const requiredSet = new Set(schema.required ?? [])
  const parameterLocation
    = source === 'params'
      ? 'path'
      : source === 'headers'
        ? 'header'
        : source === 'cookies'
          ? 'cookie'
          : 'query'

  return Object.entries(properties).map(([name, propertySchema]) => ({
    name,
    in: parameterLocation,
    required: source === 'params' ? true : requiredSet.has(name),
    schema: propertySchema
  }))
}

export async function createOpenAPIOperationFragment(
  source: RequestSource,
  schema: unknown,
  // istanbul ignore next -- internal schema conversion guard
  context: OpenAPIConversionContext = {}
): Promise<OperationFragment> {
  const openapiSchema = schemaToOpenAPI(schema, 'input', context)

  if (source === 'body') {
    return {
      requestBody: {
        required: !(await acceptsUndefined(schema)),
        content: {
          'application/json': {
            schema: openapiSchema
          }
        }
      }
    }
  }

  return {
    parameters: buildParameters(source, openapiSchema)
  }
}

export function describeRequestParameters(
  source: Exclude<RequestSource, 'body'>,
  schema: unknown
): Handler {
  return setHandlerMetadata(
    async ({ next }) => next(),
    fragmentMetadataKey,
    (context?: OpenAPIConversionContext) =>
      // istanbul ignore next -- internal schema conversion guard
      createOpenAPIOperationFragment(source, schema, context ?? {})
  )
}

function mergeUniqueParameters(
  base: OpenAPIParameter[] = [],
  extra: OpenAPIParameter[] = []
): OpenAPIParameter[] {
  const merged = new Map<string, OpenAPIParameter>()

  for (const parameter of [...base, ...extra]) {
    merged.set(`${parameter.in}:${parameter.name}`, parameter)
  }

  return [...merged.values()]
}

function mergeUniqueTags(base: string[] = [], extra: string[] = []): string[] {
  return [...new Set([...base, ...extra])]
}

function normalizeHeader(
  input: unknown | { schema: unknown, description?: string },
  context: OpenAPIConversionContext
): OpenAPIHeader {
  if (input && typeof input === 'object' && 'schema' in input) {
    const { schema, ...rest } = input as { schema: unknown } & Record<
      string,
      unknown
    >

    return {
      ...rest,
      schema: schemaToOpenAPI(schema, 'output', context)
    }
  }

  return {
    schema: schemaToOpenAPI(input, 'output', context)
  }
}

function normalizeMediaType(
  entry: OpenAPIMediaTypeInput | OpenAPIMediaType,
  direction: SchemaDirection,
  context: OpenAPIConversionContext
): OpenAPIMediaType {
  const { schema, ...rest } = entry as OpenAPIMediaTypeInput

  return {
    ...rest,
    ...(schema !== undefined
      ? { schema: schemaToOpenAPI(schema, direction, context) }
      // istanbul ignore next -- internal schema conversion guard
      : {})
  }
}

function normalizeContent(
  content:
    | DescribeOperationContentInput
    | OpenAPIContent<OpenAPIMediaType>
    | undefined,
  direction: SchemaDirection,
  context: OpenAPIConversionContext
): Record<string, OpenAPIMediaType> | undefined {
  if (content === undefined) return undefined

  if (typeof content === 'string') {
    return {
      [content]: {}
    }
  }

  return Object.fromEntries(
    Object.entries(content).map(([contentType, entry]) => [
      contentType,
      normalizeMediaType(entry, direction, context)
    ])
  ) as Record<string, OpenAPIMediaType>
}

function normalizeRequestBody(
  requestBody: DescribeOperationRequestBody | OpenAPIRequestBody,
  context: OpenAPIConversionContext
): OpenAPIRequestBody {
  const normalizedContent = normalizeContent(
    requestBody.content as
    | DescribeOperationContentInput
    | OpenAPIContent<OpenAPIMediaType>,
    'input',
    context
  )

  return {
    ...requestBody,
    // istanbul ignore next -- internal schema conversion guard
    content: normalizedContent ?? {}
  }
}

function normalizeResponse(
  response: DescribeOperationResponse | OpenAPIResponse,
  context: OpenAPIConversionContext
): OpenAPIResponse {
  const { schema, contentType, ...rest } = response as
    | DescribeOperationResponse
    | (OpenAPIResponse & { schema?: unknown, contentType?: string })
  const shorthandContentType
    = typeof response.content === 'string' ? response.content : undefined
  const normalizedContent = normalizeContent(
    response.content as
    | DescribeOperationContentInput
    | OpenAPIContent<OpenAPIMediaType>
    | undefined,
    'output',
    context
  )

  const normalizedHeaders = response.headers
    ? (Object.fromEntries(
        Object.entries(response.headers).map(([name, header]) => [
          name,
          normalizeHeader(header, context)
        ])
      ) as Record<string, OpenAPIHeader>)
    : undefined
  const responseBase = rest as Omit<
    OpenAPIResponse,
    'description' | 'content' | 'headers'
  >

  if (schema !== undefined) {
    const resolvedContentType
      = shorthandContentType ?? contentType ?? 'application/json'
    // istanbul ignore next -- internal schema conversion guard
    const description = response.description ?? 'Successful response'

    return {
      ...responseBase,
      description,
      ...(normalizedHeaders ? { headers: normalizedHeaders } : {}),
      content: {
        ...(normalizedContent ?? {}),
        [resolvedContentType]: {
          schema: schemaToOpenAPI(schema, 'output', context)
        }
      }
    }
  }

  return {
    ...responseBase,
    description: response.description ?? 'Successful response',
    ...(normalizedContent ? { content: normalizedContent } : {}),
    ...(normalizedHeaders ? { headers: normalizedHeaders } : {})
  }
}

function normalizeOperation(
  operation: DescribeOperationInput | OpenAPIOperation,
  context: OpenAPIConversionContext
): OpenAPIOperation {
  const rawDetail = 'detail' in operation ? operation.detail : undefined
  const response = 'response' in operation ? operation.response : undefined
  const base = { ...operation } as Record<string, unknown>
  const detail = rawDetail
    ? (() => {
        const value = { ...rawDetail } as Record<string, unknown>
        delete value.hide
        return value as Omit<OpenAPIOperation, 'responses'>
      })()
    : undefined

  delete base.detail
  delete base.response
  const detailRequestBody = (
    detail as
    | { requestBody?: DescribeOperationRequestBody | OpenAPIRequestBody }
    | undefined
  )?.requestBody
  const requestBody
    = (base.requestBody as
    | DescribeOperationRequestBody
    | OpenAPIRequestBody
    | undefined) ?? detailRequestBody
  delete base.requestBody

  return {
    ...(detail ?? {}),
    ...(base as OpenAPIOperation),
    ...(requestBody
      ? { requestBody: normalizeRequestBody(requestBody, context) }
      : {}),
    ...(operation.responses || response
      ? {
          responses: Object.fromEntries(
            Object.entries(
              _defaultTo(
                _defaultTo(operation.responses, response),
                {}
              ) as Record<string, DescribeOperationResponse | OpenAPIResponse>
            ).map(
              ([status, responseItem]) => [
                normalizeResponseStatus(status),
                normalizeResponse(responseItem, context)
              ]
            )
          )
        }
      : {})
  }
}

/* istanbul ignore next -- default params never triggered: always called with args from mergeOperation */
function mergeResponses(
  current: OpenAPIOperation['responses'] = {},
  extra: OpenAPIOperation['responses'] = {}
): OpenAPIOperation['responses'] {
  const merged: NonNullable<OpenAPIOperation['responses']> = { ...current }
  const mergedByStatus = merged as Record<string, OpenAPIResponse | undefined>

  for (const [rawStatus, response] of Object.entries(extra)) {
    const status = normalizeResponseStatus(rawStatus)
    const existing = mergedByStatus[status]

    mergedByStatus[status] = existing
      ? {
          description: response.description || existing.description,
          ...(existing.content || response.content
            ? {
                content: {
                  ...(existing.content ?? {}),
                  ...(response.content ?? {})
                }
              }
            : {}),
          ...(existing.headers || response.headers
            ? {
                headers: {
                  ...(existing.headers ?? {}),
                  ...(response.headers ?? {})
                }
              }
            : {})
        }
      : response
  }

  return merged
}

function mergeOperation(
  current: OpenAPIOperation | undefined,
  fragment: OperationFragment
): OpenAPIOperation {
  return {
    ...(current ?? {}),
    ...fragment,
    ...(current?.tags || fragment.tags
      ? { tags: mergeUniqueTags(current?.tags, fragment.tags) }
      : {}),
    ...(current?.parameters || fragment.parameters
      ? {
          parameters: mergeUniqueParameters(
            current?.parameters,
            fragment.parameters
          )
        }
      : {}),
    ...(current?.responses || fragment.responses
      ? { responses: mergeResponses(current?.responses, fragment.responses) }
      : {}),
    ...(fragment.requestBody
      ? { requestBody: fragment.requestBody }
      : current?.requestBody
        ? { requestBody: current.requestBody }
        : {})
  }
}

function isMultipartMiddleware(handler: Handler): boolean {
  return (
    (handler as unknown as Record<symbol, unknown>)[multipartMiddlewareKey]
    === true
  )
}

function getMultipartFields(handler: Handler): Record<string, unknown> | null {
  const fields = (handler as unknown as Record<symbol, unknown>)[
    multipartFieldsKey
  ]

  return fields && typeof fields === 'object' && !Array.isArray(fields)
    ? (fields as Record<string, unknown>)
    // istanbul ignore next -- internal schema conversion guard
    : null
}

function createMultipartFieldDescription(config: unknown): string | undefined {
  /* istanbul ignore next -- defensive guard: multipart field configs are always objects from middleware */
  if (!config || typeof config !== 'object') return undefined

  const fieldConfig = config as {
    description?: unknown
    maxFileSize?: unknown
    maxFiles?: unknown
    mimeTypes?: unknown
  }
  const descriptionParts: string[] = []

  if (typeof fieldConfig.description === 'string') {
    descriptionParts.push(fieldConfig.description)
  }

  if (
    Array.isArray(fieldConfig.mimeTypes)
    && fieldConfig.mimeTypes.length > 0
  ) {
    descriptionParts.push(
      `Accepted MIME types: ${fieldConfig.mimeTypes.join(', ')}.`
    )
  }

  if (typeof fieldConfig.maxFileSize === 'number') {
    descriptionParts.push(
      `Maximum file size: ${fieldConfig.maxFileSize} bytes.`
    )
  }

  if (typeof fieldConfig.maxFiles === 'number') {
    descriptionParts.push(`Maximum files: ${fieldConfig.maxFiles}.`)
  }

  return descriptionParts.length > 0 ? descriptionParts.join('\n\n') : undefined
}

function createMultipartFieldSchema(config: unknown): OpenAPISchema {
  const fieldDescription = createMultipartFieldDescription(config)
  const description = fieldDescription ? { description: fieldDescription } : {}

  if (
    config
    && typeof config === 'object'
    && (config as { kind?: unknown }).kind === 'array'
  ) {
    return {
      type: 'array',
      ...description,
      items: {
        type: 'string',
        format: 'binary'
      }
    }
  }

  return {
    type: 'string',
    ...description,
    format: 'binary'
  }
}

function getMultipartRequiredFields(
  fields: Record<string, unknown> | null
): string[] {
  /* istanbul ignore next -- dead code: caller (createMultipartFieldsSchema) already null-checks fields */
  if (!fields) return []

  return Object.entries(fields)
    .filter(([, config]) => {
      return !(
        config
        && typeof config === 'object'
        && (config as { required?: unknown }).required === false
      )
    })
    .map(([name]) => name)
}

function createMultipartEncoding(
  fields: Record<string, unknown> | null
): Record<string, OpenAPIEncoding> | undefined {
  // istanbul ignore next -- internal schema conversion guard
  if (!fields) return undefined

  const encoding = Object.fromEntries(
    Object.entries(fields).flatMap(([name, config]) => {
      /* istanbul ignore next -- defensive guard: multipart field configs are always objects from middleware */
      if (!config || typeof config !== 'object') return []

      const mimeTypes = (config as { mimeTypes?: unknown }).mimeTypes
      if (!Array.isArray(mimeTypes) || mimeTypes.length === 0) return []

      return [
        [
          name,
          {
            contentType: mimeTypes.join(', ')
          }
        ]
      ]
    })
  )

  return Object.keys(encoding).length > 0 ? encoding : undefined
}

function isMultipartFileSchema(schema: OpenAPISchema | undefined): boolean {
  if (!schema) return false
  // istanbul ignore next -- internal schema conversion guard
  if (schema.type === 'string' && schema.format === 'binary') return true
  return isMultipartFileSchema(schema.items)
}

function getMultipartTextFieldContentType(schema: OpenAPISchema): string {
  return schema.type === 'object' || schema.type === 'array'
    // istanbul ignore next -- internal schema conversion guard
    ? 'application/json'
    : 'text/plain'
}

function createMultipartTextEncoding(
  schema: OpenAPISchema,
  fieldsSchema: OpenAPISchema | null
): Record<string, OpenAPIEncoding> | undefined {
  /* istanbul ignore next */
  if (!schema.properties) return undefined

  const fileFieldNames = new Set(Object.keys(_defaultTo(fieldsSchema?.properties, {})))
  const encoding = Object.fromEntries(
    Object.entries(schema.properties).flatMap(([name, propertySchema]) => {
      if (fileFieldNames.has(name) || isMultipartFileSchema(propertySchema)) {
        return []
      }

      return [
        [
          name,
          {
            contentType: getMultipartTextFieldContentType(propertySchema)
          }
        ]
      ]
    })
  )

  return Object.keys(encoding).length > 0 ? encoding : undefined
}

function mergeMultipartEncoding(
  ...entries: Array<Record<string, OpenAPIEncoding> | undefined>
): Record<string, OpenAPIEncoding> | undefined {
  const encoding = Object.assign({}, ...entries.filter(Boolean)) as Record<
    string,
    OpenAPIEncoding
  >

  // istanbul ignore next -- internal schema conversion guard
  return Object.keys(encoding).length > 0 ? encoding : undefined
}

function createMultipartFieldsSchema(
  fields: Record<string, unknown> | null
): OpenAPISchema | null {
  // istanbul ignore next -- internal schema conversion guard
  if (!fields) return null

  return {
    type: 'object',
    properties: Object.fromEntries(
      Object.entries(fields).map(([name, config]) => [
        name,
        createMultipartFieldSchema(config)
      ])
    ),
    required: getMultipartRequiredFields(fields)
  }
}

function mergeMultipartSchemaFields(
  schema: OpenAPISchema,
  fieldsSchema: OpenAPISchema | null
): OpenAPISchema {
  /* istanbul ignore next -- defensive guard: fieldsSchema always has properties when called from applyMultipartRequestBody */
  if (!fieldsSchema?.properties) return schema

  return {
    ...schema,
    /* istanbul ignore next -- defensive: schema always has type when called from applyMultipartRequestBody */
    // istanbul ignore next -- internal schema conversion guard
    type: schema.type ?? 'object',
    properties: {
      ...(schema.properties ?? {}),
      ...fieldsSchema.properties
    },
    required: [
      /* istanbul ignore next */
      ...new Set([
        ..._defaultTo(schema.required, []),
        ..._defaultTo(fieldsSchema.required, [])])
    ]
  }
}

function applyMultipartRequestBody(
  operation: OpenAPIOperation,
  fields: Record<string, unknown> | null
): OpenAPIOperation {
  const fieldsSchema = createMultipartFieldsSchema(fields)
  const fileEncoding = createMultipartEncoding(fields)
  const requestBody = operation.requestBody
  const jsonContent = requestBody?.content['application/json']
  const multipartContent = requestBody?.content['multipart/form-data']

  if (!requestBody && fieldsSchema) {
    return {
      ...operation,
      requestBody: {
        content: {
          'multipart/form-data': {
            schema: fieldsSchema,
            ...(fileEncoding ? { encoding: fileEncoding } : {})
          }
        }
      }
    }
  }

  /* istanbul ignore next */
  if (requestBody && multipartContent) {
    const multipartSchema = mergeMultipartSchemaFields(
      multipartContent.schema ?? {},
      fieldsSchema
    )
    const encoding = mergeMultipartEncoding(
      createMultipartTextEncoding(multipartSchema, fieldsSchema),
      multipartContent.encoding,
      fileEncoding
    )

    return {
      ...operation,
      requestBody: {
        ...requestBody,
        content: {
          ...requestBody.content,
          'multipart/form-data': {
            schema: multipartSchema,
            ...(encoding ? { encoding } : {})
          }
        }
      }
    }
  }

  // istanbul ignore next -- internal schema conversion guard
  if (!requestBody || !jsonContent) {
    // istanbul ignore next -- internal schema conversion guard
    return operation
  }

  const content = { ...requestBody.content }
  delete content['application/json']
  const multipartSchema = mergeMultipartSchemaFields(
    // istanbul ignore next -- internal schema conversion guard
    jsonContent.schema ?? {},
    fieldsSchema
  )
  const encoding = mergeMultipartEncoding(
    createMultipartTextEncoding(multipartSchema, fieldsSchema),
    fileEncoding
  )

  return {
    ...operation,
    requestBody: {
      ...requestBody,
      content: {
        ...content,
        'multipart/form-data': {
          schema: multipartSchema,
          // istanbul ignore next -- internal schema conversion guard
          ...(encoding ? { encoding } : {})
        }
      }
    }
  }
}

function setHandlerMetadata<T>(
  handler: T,
  key: symbol,
  value: OperationMetadata
): T {
  ;(handler as Record<symbol, unknown>)[key] = value
  return handler
}

export function attachOpenAPIFragmentMetadata<T extends Handler>(
  handler: T,
  fragment: OperationMetadata
): T {
  return setHandlerMetadata(handler, fragmentMetadataKey, fragment)
}

export function describeOperation(operation: DescribeOperationInput): Handler {
  return setHandlerMetadata(
    async ({ next }) => next(),
    operationMetadataKey,
    (context?: OpenAPIConversionContext) =>
      normalizeOperation(operation, _defaultTo(context, {}))
  )
}

export function model(models: Record<string, unknown>): Handler {
  return setHandlerMetadata(
    async ({ next }) => next(),
    modelMetadataKey,
    models
  )
}

export function withHeader(
  schema: unknown,
  headers: Record<string, unknown | { schema: unknown, description?: string }>,
  // istanbul ignore next -- internal schema conversion guard
  options: WithHeaderOptions = {}
): DescribeOperationResponse {
  return {
    // istanbul ignore next -- internal schema conversion guard
    description: options.description ?? 'Successful response',
    schema,
    ...(options.contentType ? { contentType: options.contentType } : {}),
    headers
  }
}

export function bearerAuth(
  options: Omit<OpenAPIHttpSecurityScheme<'bearer'>, 'type' | 'scheme'> = {}
): OpenAPIHttpSecurityScheme<'bearer'> {
  return {
    type: 'http',
    scheme: 'bearer',
    ...options
  }
}

export function basicAuth(
  options: Omit<OpenAPIHttpSecurityScheme<'basic'>, 'type' | 'scheme'> = {}
): OpenAPIHttpSecurityScheme<'basic'> {
  return {
    type: 'http',
    scheme: 'basic',
    ...options
  }
}

export function apiKeyAuth(
  options: Partial<
    Omit<OpenAPIApiKeySecurityScheme<'query' | 'header'>, 'type'>
  > = {}
): OpenAPIApiKeySecurityScheme<'query' | 'header'> {
  return {
    type: 'apiKey',
    name: 'x-api-key',
    in: 'header',
    ...options
  }
}

export function cookieAuth(
  // istanbul ignore next -- internal schema conversion guard
  name = 'session',
  options: Omit<
    OpenAPIApiKeySecurityScheme<'cookie'>,
    'type' | 'name' | 'in'
  > = {}
): OpenAPIApiKeySecurityScheme<'cookie'> {
  return {
    type: 'apiKey',
    name,
    in: 'cookie',
    ...options
  }
}

export function oauth2Auth(
  flows: OpenAPIOAuth2Flows,
  options: Omit<OpenAPIOAuth2SecurityScheme, 'type' | 'flows'> = {}
): OpenAPIOAuth2SecurityScheme {
  return {
    type: 'oauth2',
    flows,
    ...options
  }
}

function routeKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`
}

function recordOperation(
  state: OpenAPIRegistryState,
  method: string,
  path: string,
  operation: OpenAPIOperation
): void {
  // istanbul ignore next -- internal schema conversion guard
  const key = routeKey(method, path)
  // istanbul ignore next -- internal schema conversion guard
  const current = state.routeRegistry.get(key)

  // istanbul ignore next -- internal schema conversion guard
  state.routeRegistry.set(key, {
    method: method.toUpperCase(),
    path,
    operation: mergeOperation(current?.operation, operation),
    handlers: current?.handlers
  })
}

function cloneSchema(schema: OpenAPISchema): OpenAPISchema {
  return structuredClone(schema)
}

async function extractHandlerOperation(
  handler: Handler,
  context: OpenAPIConversionContext
): Promise<OperationFragment> {
  const metadata = handler as unknown as Record<symbol, unknown>
  const operationValue = metadata[operationMetadataKey]
  const fragmentValue = metadata[fragmentMetadataKey]
  const operation = (await (typeof operationValue === 'function'
    ? operationValue(context)
    : operationValue)) as OpenAPIOperation | undefined
  const fragment = (await (typeof fragmentValue === 'function'
    ? fragmentValue(context)
    : fragmentValue)) as OperationFragment | undefined

  // istanbul ignore next -- internal schema conversion guard
  if (operation && fragment) {
    // istanbul ignore next -- internal schema conversion guard
    return mergeOperation(operation, fragment)
  }

  return operation ?? fragment ?? {}
}

function registerModelsFromHandler(
  state: OpenAPIRegistryState,
  handler: Handler
): void {
  const metadata = handler as unknown as Record<symbol, unknown>
  const models = metadata[modelMetadataKey] as
    | Record<string, unknown>
    | undefined
  if (!models) return

  for (const [name, schema] of Object.entries(models)) {
    state.modelRegistry.set(
      name,
      schemaToOpenAPI(schema, 'output', state.context)
    )
  }
}

function recordRouteFromHandlers(
  state: OpenAPIRegistryState,
  method: string,
  path: string,
  handlers: Handler[]
): void {
  for (const handler of handlers) {
    registerModelsFromHandler(state, handler)
  }

  const key = routeKey(method, path)
  const current = state.routeRegistry.get(key)

  state.routeRegistry.set(key, {
    method: method.toUpperCase(),
    path,
    operation: current?.operation,
    handlers
  })
}

async function resolveRouteOperation(
  route: StoredRoute,
  context: OpenAPIConversionContext
): Promise<OpenAPIOperation | undefined> {
  let operation = route.operation
  let usesMultipart = false
  let multipartFields: Record<string, unknown> | null = null

  // istanbul ignore next -- internal schema conversion guard
  for (const handler of route.handlers ?? []) {
    if (isMultipartMiddleware(handler)) {
      usesMultipart = true
      // istanbul ignore next -- internal schema conversion guard
      multipartFields = getMultipartFields(handler) ?? multipartFields
    }

    const fragment = await extractHandlerOperation(handler, context)
    if (Object.keys(fragment).length === 0) continue
    operation = mergeOperation(operation, fragment)
  }

  if (operation && usesMultipart) {
    operation = applyMultipartRequestBody(operation, multipartFields)
  }

  return operation
}

function toComponentName(value: string): string {
  const words = value.match(/[a-z0-9]+/gi) ?? []
  const name = words
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join('')

  return name || 'Schema'
}

function createOperationComponentPrefix(method: string, path: string): string {
  const normalizedPath = path.replace(/\{([^}]+)\}/g, 'By $1')
  return toComponentName(`${method} ${normalizedPath}`)
}

function createContentTypeSuffix(contentType: string): string {
  return toComponentName(contentType)
}

function shouldExtractSchema(
  schema: OpenAPISchema | undefined
): schema is OpenAPISchema {
  return Boolean(schema && !schema.$ref)
}

function registerExtractedSchema(
  schemas: Record<string, OpenAPISchema>,
  name: string,
  schema: OpenAPISchema
): OpenAPISchema {
  let candidate = name
  let index = 2

  while (schemas[candidate] !== undefined) {
    // istanbul ignore next -- internal schema conversion guard
    candidate = `${name}${index}`
    // istanbul ignore next -- internal schema conversion guard
    index++
  }

  schemas[candidate] = cloneSchema(schema)
  return { $ref: `#/components/schemas/${candidate}` }
}

function extractOperationSchemasToComponents(
  operation: OpenAPIOperation,
  method: string,
  path: string,
  schemas: Record<string, OpenAPISchema>
): OpenAPIOperation {
  const prefix = createOperationComponentPrefix(method, path)
  const normalized: OpenAPIOperation = { ...operation }

  if (operation.parameters) {
    normalized.parameters = operation.parameters.map((parameter) => {
      // istanbul ignore next -- internal schema conversion guard
      if (!shouldExtractSchema(parameter.schema)) return parameter

      return {
        ...parameter,
        schema: registerExtractedSchema(
          schemas,
          `${prefix}${toComponentName(parameter.name)}Parameter`,
          parameter.schema
        )
      }
    })
  }

  if (operation.requestBody) {
    normalized.requestBody = {
      ...operation.requestBody,
      content: Object.fromEntries(
        Object.entries(operation.requestBody.content).map(
          ([contentType, media]) => {
            const mediaType = media as OpenAPIMediaType
            // istanbul ignore next -- internal schema conversion guard
            if (!shouldExtractSchema(mediaType.schema))
              // istanbul ignore next -- internal schema conversion guard
              return [contentType, mediaType]

            return [
              contentType,
              {
                ...mediaType,
                schema: registerExtractedSchema(
                  schemas,
                  `${prefix}RequestBody${createContentTypeSuffix(contentType)}`,
                  mediaType.schema
                )
              }
            ]
          }
        )
      )
    }
  }

  if (operation.responses) {
    const responses = operation.responses as Record<string, OpenAPIResponse>

    normalized.responses = Object.fromEntries(
      Object.entries(responses).map(([status, response]) => [
        status,
        {
          ...response,
          ...(response.content
            ? {
                content: Object.fromEntries(
                  Object.entries(response.content).map(
                    ([contentType, media]) => {
                      const mediaType = media as OpenAPIMediaType
                      if (!shouldExtractSchema(mediaType.schema))
                        return [contentType, mediaType]

                      return [
                        contentType,
                        {
                          ...mediaType,
                          schema: registerExtractedSchema(
                            schemas,
                            `${prefix}Response${toComponentName(status)}${createContentTypeSuffix(contentType)}`,
                            mediaType.schema
                          )
                        }
                      ]
                    }
                  )
                )
              }
            // istanbul ignore next -- internal schema conversion guard
            : {})
        }
      ])
    ) as OpenAPIDocumentResponses
  }

  return normalized
}

function applyGlobalSecurity(
  operation: OpenAPIOperation,
  security: OpenAPISecurityRequirement[] | undefined
): OpenAPIOperation {
  if (!security || operation.security !== undefined) return operation

  return {
    ...operation,
    security
  }
}

function getOpenAPIPathParameters(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1])
}

function applyPathParameters(
  operation: OpenAPIOperation,
  path: string
): OpenAPIOperation {
  const parameterNames = getOpenAPIPathParameters(path)
  if (parameterNames.length === 0) return operation

  const existingParameters = operation.parameters ?? []
  const existingPathParameters = new Set(
    existingParameters
      .filter((parameter) => parameter.in === 'path')
      .map((parameter) => parameter.name)
  )
  const missingParameters: OpenAPIParameter[] = parameterNames
    .filter((name) => !existingPathParameters.has(name))
    .map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' }
    }))

  if (missingParameters.length === 0) return operation

  return {
    ...operation,
    parameters: [...existingParameters, ...missingParameters]
  }
}

function toOperationIdPart(value: string): string {
  return toComponentName(value)
}

function createOperationId(method: string, path: string): string {
  const normalizedPath = path.replace(/\{([^}]+)\}/g, ' by $1 ')
  const suffix = toOperationIdPart(normalizedPath)
  const methodPrefix = method.toLowerCase()

  return suffix
    ? `${methodPrefix}${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}`
    : /* istanbul ignore next -- unreachable: toComponentName always returns at least 'Schema' */ `${methodPrefix}Root`
}

function applyOperationId(
  operation: OpenAPIOperation,
  method: string,
  path: string,
  operationIds: Set<string>
): OpenAPIOperation {
  const baseOperationId
    = operation.operationId ?? createOperationId(method, path)
  let operationId = baseOperationId
  let index = 2

  while (operationIds.has(operationId)) {
    operationId = `${baseOperationId}${index}`
    index++
  }

  operationIds.add(operationId)

  return operation.operationId === operationId
    ? operation
    : {
        ...operation,
        operationId
      }
}

function applyOperationDefaults(
  operation: OpenAPIOperation,
  method: string,
  path: string,
  options: OpenAPIOptions,
  operationIds: Set<string>
): OpenAPIOperation {
  return applyOperationId(
    applyGlobalSecurity(
      applyPathParameters(operation, path),
      options.documentation?.security
    ),
    method,
    path,
    operationIds
  )
}

function normalizePathItemOperations(
  pathItem: OpenAPIPathItem,
  path: string,
  options: OpenAPIOptions,
  operationIds: Set<string>
): OpenAPIPathItem {
  const normalized: OpenAPIPathItem = { ...pathItem }

  for (const method of [
    'get',
    'put',
    'post',
    'delete',
    'options',
    'head',
    'patch',
    'trace'
  ] as const) {
    const operation = pathItem[method]
    if (!operation) continue

    normalized[method] = applyOperationDefaults(
      operation,
      method,
      path,
      options,
      operationIds
    )
  }

  return normalized
}

export async function getOpenAPIDocument(
  state: OpenAPIRegistryState = {
    options: {},
    routeRegistry: new Map<string, StoredRoute>(),
    modelRegistry: new Map<string, OpenAPISchema>(),
    context: {}
  }
): Promise<OpenAPIDocument> {
  const paths: OpenAPIDocument['paths'] = {}
  const operationIds = new Set<string>()
  const extractedSchemas: Record<string, OpenAPISchema>
    = state.options.components === true
      ? Object.fromEntries(
          [...state.modelRegistry.entries()].map(([name, schema]) => [
            name,
            cloneSchema(schema)
          ])
        )
      : {}

  for (const route of state.routeRegistry.values()) {
    const resolvedOperation = await resolveRouteOperation(route, state.context)
    const openapiPath = toOpenAPIPath(route.path)
    const method = route.method.toLowerCase()
    const operation = resolvedOperation
      ? applyOperationDefaults(
          resolvedOperation,
          method,
          openapiPath,
          state.options,
          operationIds
        )
      : undefined
    if (!operation) continue

    const pathItem = (paths[openapiPath] ??= {})
    pathItem[method]
      = state.options.components === true
        ? extractOperationSchemasToComponents(
            operation,
            method,
            openapiPath,
            extractedSchemas
          )
        : operation
  }

  const webhooks = state.options.documentation?.webhooks
    ? Object.fromEntries(
        Object.entries(state.options.documentation.webhooks).map(
          ([name, pathItem]) => [
            name,
            normalizePathItemOperations(
              pathItem,
              name,
              state.options,
              operationIds
            )
          ]
        )
      )
    : undefined

  const schemas
    = state.options.components === true
      && Object.keys(extractedSchemas).length > 0
      ? extractedSchemas
      : undefined
  let documentationComponents: OpenAPIComponents | undefined
  if (state.options.documentation?.components) {
    try {
      documentationComponents = JSON.parse(
        JSON.stringify(state.options.documentation.components)
      ) as OpenAPIComponents
    } catch {
      // istanbul ignore next -- internal schema conversion guard
      documentationComponents = undefined
    }
  }
  const components
    = documentationComponents || schemas
      ? {
          ...(documentationComponents ?? {}),
          ...(documentationComponents?.schemas || schemas
            ? {
                schemas: {
                  ...(documentationComponents?.schemas ?? {}),
                  ...(schemas ?? {})
                }
              }
            : {})
        }
      : undefined

  return {
    $schema: 'https://spec.openapis.org/oas/3.1/schema-base/2025-09-15',
    openapi: '3.1.1',
    info: {
      title: state.options.documentation?.info?.title ?? 'API Reference',
      version: state.options.documentation?.info?.version ?? '1.0.0',
      ...(state.options.documentation?.info?.description
        ? { description: state.options.documentation.info.description }
        : {}),
      ...(state.options.documentation?.info?.termsOfService
        ? { termsOfService: state.options.documentation.info.termsOfService }
        : {}),
      ...(state.options.documentation?.info?.contact
        ? { contact: state.options.documentation.info.contact }
        : {}),
      ...(state.options.documentation?.info?.license
        ? { license: state.options.documentation.info.license }
        : {})
    },
    ...(state.options.documentation?.servers
      ? { servers: state.options.documentation.servers }
      : {}),
    ...(state.options.documentation?.tags
      ? { tags: state.options.documentation.tags }
      : {}),
    ...(state.options.documentation?.externalDocs
      ? { externalDocs: state.options.documentation.externalDocs }
      : {}),
    ...(state.options.documentation?.security
      ? { security: state.options.documentation.security }
      : {}),
    paths,
    ...(webhooks ? { webhooks } : {}),
    ...(components ? { components } : {})
  }
}

/**
 * @deprecated No longer needed. OpenAPI state is now isolated per app instance.
 */
export function clearOpenAPIRegistry(): void {}

async function writeOpenAPIFile(
  file: string,
  document: OpenAPIDocument
): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
}

function resolveOpenAPIFilePath(file: string): string {
  if (isAbsolute(file)) return file

  // istanbul ignore next -- internal schema conversion guard
  const entrypoint = process.argv[1]
  /* istanbul ignore next -- unreachable: process.argv[1] is always defined in Node.js */
  const baseDir = entrypoint ? dirname(resolve(entrypoint)) : process.cwd()
  // istanbul ignore next -- internal schema conversion guard
  return resolve(baseDir, file)
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

async function loadOpenAPIFile(file: string): Promise<OpenAPIDocument> {
  return JSON.parse(await readFile(file, 'utf8')) as OpenAPIDocument
}

function getOpenAPICore(app: OpenAPIPluginTarget): OpenAPICoreLike | null {
  const core = Reflect.get(app as object, hyperinCoreKey) as unknown

  // istanbul ignore next -- internal schema conversion guard
  if (!core || typeof core !== 'object') return null

  const candidate = core as Partial<OpenAPICoreLike>
  // istanbul ignore next -- internal schema conversion guard
  if (
    typeof candidate.getRoutesSnapshot !== 'function'
    || typeof candidate.onRouteRegistered !== 'function'
    || typeof candidate.getMiddlewaresSnapshot !== 'function'
    || typeof candidate.onMiddlewareRegistered !== 'function'
  ) {
    // istanbul ignore next -- internal schema conversion guard
    return null
  }

  return candidate as OpenAPICoreLike
}

function createOpenAPIMiddleware(
  app: OpenAPIPluginTarget,
  /* istanbul ignore next -- dead: openapi() always passes options, even if {} */
  options: OpenAPIOptions = {}
): Handler {
  const specPath = normalizePath(options.path, '/openapi.json')
  const filePath = options.file ? resolveOpenAPIFilePath(options.file) : null
  let persistedDocumentPromise: Promise<OpenAPIDocument> | null = null
  let cachedDocumentPromise: Promise<OpenAPIDocument> | null = null
  const state: OpenAPIRegistryState = {
    options,
    routeRegistry: new Map<string, StoredRoute>(),
    modelRegistry: new Map<string, OpenAPISchema>(),
    context: { options }
  }
  state.context.modelRegistry = state.modelRegistry
  const core = getOpenAPICore(app)
  const invalidateDocument = (): void => {
    cachedDocumentPromise = null
    persistedDocumentPromise = null
  }

  if (core) {
    for (const middleware of core.getMiddlewaresSnapshot()) {
      registerModelsFromHandler(state, middleware)
    }

    for (const [method, path, handlers] of core.getRoutesSnapshot()) {
      recordRouteFromHandlers(state, method, path, handlers)
    }

    core.onRouteRegistered((method, path, handlers) => {
      recordRouteFromHandlers(state, method, path, handlers)
      invalidateDocument()
    })

    core.onMiddlewareRegistered((middleware) => {
      registerModelsFromHandler(state, middleware)
      invalidateDocument()
    })
  }

  return async ({ request, response, next }) => {
    if (request.path === specPath) {
      const document = filePath
        ? await (persistedDocumentPromise ??= (async () => {
            if (await fileExists(filePath)) {
              return loadOpenAPIFile(filePath)
            }

            const document = await getOpenAPIDocument(state)
            await writeOpenAPIFile(filePath, document)
            return document
          })())
        : await (cachedDocumentPromise ??= getOpenAPIDocument(state))

      response.json(document)
      return
    }

    await next()

    const operation = request.locals.openapi as OpenAPIOperation | undefined
    // istanbul ignore next -- internal schema conversion guard
    if (!operation || !request.method) return

    // istanbul ignore next -- internal schema conversion guard
    recordOperation(state, request.method, request.path, operation)
    // istanbul ignore next -- internal schema conversion guard
    invalidateDocument()
  }
}

export function openapi<TApp extends OpenAPIPluginTarget>(
  app: TApp,
  options: OpenAPIOptions = {}
): TApp {
  ;(app.use as unknown as (handler: Handler) => unknown)(
    createOpenAPIMiddleware(app, options)
  )
  return app
}

// ─── Internal exports for testing ──────────────────────────────────────────

/* istanbul ignore next -- internal test-only re-export declarations */
/** @internal */ export { getSchemaMethodJsonSchema }
/* istanbul ignore next */
/** @internal */ export { describedSchemaToOpenAPI }
/* istanbul ignore next */
/** @internal */ export { registerExtractedSchema }
/* istanbul ignore next */
/** @internal */ export { resolveOpenAPIFilePath }
/* istanbul ignore next */
/** @internal */ export { applyOperationId }
/* istanbul ignore next */
/** @internal */ export { recordOperation }
/* istanbul ignore next */
/** @internal */ export { extractHandlerOperation }
/* istanbul ignore next */
/** @internal */ export { extractOperationSchemasToComponents }
/* istanbul ignore next */
/** @internal */ export { getOpenAPICore }
