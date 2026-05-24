import {
  readBody,
  getContentEncoding,
  readDecodedBody,
  parseLimit
} from '#/utils/body'

import type { Request, RequestBody } from '#/request'
import type { Response } from '#/response'
import type { Middleware } from '#/types'

function isUnsafePropertyKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

function createSafeRecord<T = unknown>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function sanitizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = sanitizeJsonValue(value[i])
    }
    return value
  }

  if (!value || typeof value !== 'object') return value
  if (!isPlainObject(value)) return value

  const safe = createSafeRecord()
  for (const [key, nestedValue] of Object.entries(value)) {
    if (isUnsafePropertyKey(key)) continue
    safe[key] = sanitizeJsonValue(nestedValue)
  }

  return safe
}

export interface BodyParserOptions {
  /**
   * Maximum body size.
   * Examples: `'100kb'`, `'1mb'`.
   * @default '100kb'
   */
  limit?: string | number

  /**
   * Default charset. Supports 'utf-8' and 'latin1' / 'iso-8859-1'.
   * @default 'utf-8'
   */
  defaultCharset?: 'utf-8' | 'latin1'

  /**
   * Allows inflating compressed request bodies (`gzip`, `deflate`, `br`).
   * @default true
   */
  inflate?: boolean

  /**
   * Verifies the raw body before parsing.
   * Throw an error to abort parsing.
   */
  verify?: (req: Request, res: Response, buf: Buffer, encoding: string) => void

  /**
   * Accepted Content-Type matcher.
   * Can be a string, string array or custom predicate.
   * Default for JSON: `'application/json'`.
   * Default for URL-encoded: `'application/x-www-form-urlencoded'`.
   */
  type?: string | string[] | ((req: Request) => boolean)
}

export interface JsonOptions extends BodyParserOptions {
  /**
   * Only accepts objects or arrays at the top level of the JSON payload.
   * @default true
   */
  strict?: boolean

  /**
   * Reviver passed to `JSON.parse`.
   */
  reviver?: (key: string, value: unknown) => unknown
}

const JSON_DEFAULT_LIMIT = '100kb'
const URLENCODED_DEFAULT_LIMIT = '100kb'

export interface UrlencodedOptions extends BodyParserOptions {
  /**
   * Enables the rich parser that supports nested objects and arrays.
   * When `false`, only flat string and string[] values are produced.
   * @default false
   */
  extended?: boolean

  /**
   * Maximum nesting depth when `extended` mode is enabled.
   * @default 32
   */
  depth?: number

  /**
   * Maximum number of parameters.
   * @default 1000
   */
  parameterLimit?: number
}

// ── helpers internos ──────────────────────────────────────────

/** Extracts the charset from Content-Type, e.g. 'utf-8', 'iso-8859-1' */
function indexOfCharset(contentType: string): number {
  for (let i = 0; i <= contentType.length - 8; i++) {
    if (
      contentType.charCodeAt(i) === 99 &&
      contentType.charCodeAt(i + 1) === 104 &&
      contentType.charCodeAt(i + 2) === 97 &&
      contentType.charCodeAt(i + 3) === 114 &&
      contentType.charCodeAt(i + 4) === 115 &&
      contentType.charCodeAt(i + 5) === 101 &&
      contentType.charCodeAt(i + 6) === 116 &&
      contentType.charCodeAt(i + 7) === 61
    ) {
      return i
    }
  }

  const lower = contentType.toLowerCase()
  return lower.indexOf('charset=')
}

function getCharset(contentType: string, fallback: string): string {
  const charsetIndex = indexOfCharset(contentType)
  if (charsetIndex === -1) return fallback

  let start = charsetIndex + 8
  while (start < contentType.length && contentType.charCodeAt(start) === 32) {
    start++
  }

  const quoted = contentType.charCodeAt(start) === 34
  if (quoted) start++

  let end = start
  while (end < contentType.length) {
    const code = contentType.charCodeAt(end)
    if ((quoted && code === 34) || (!quoted && (code === 59 || code === 32))) {
      break
    }
    end++
  }

  const raw = contentType.slice(start, end).toLowerCase()
  // Normaliza aliases do latin1
  if (raw === 'iso-8859-1' || raw === 'iso8859-1' || raw === 'latin1')
    return 'latin1'
  return raw
}

function getJsonCharset(
  contentType: string | string[] | undefined,
  fallback: string
): string {
  const source = Array.isArray(contentType) ? contentType[0] : contentType
  if (!source) return fallback

  if (source === 'application/json') return fallback

  const separator = source.indexOf(';')
  if (separator === -1) return fallback

  return getCharset(source, fallback)
}

type ContentTypeMatcher = (req: Request) => boolean

type CompiledContentType = {
  type: string | null
  subtype: string | null
  extension: string | null
}

function getMimeType(value: string | string[] | undefined): string {
  const source = Array.isArray(value) ? value[0] : value
  if (!source) return ''

  const separator = source.indexOf(';')
  return (separator === -1 ? source : source.slice(0, separator))
    .trim()
    .toLowerCase()
}

function compileType(type: string): CompiledContentType {
  const normalized = type.trim().toLowerCase()
  const slashIndex = normalized.indexOf('/')

  if (slashIndex === -1) {
    return { type: null, subtype: null, extension: normalized }
  }

  return {
    type: normalized.slice(0, slashIndex),
    subtype: normalized.slice(slashIndex + 1),
    extension: null
  }
}

function matchesExactContentType(
  value: string | string[] | undefined,
  expected: string
): boolean {
  const source = Array.isArray(value) ? value[0] : value
  if (!source) return false

  if (source === expected) return true

  if (source.startsWith(expected)) {
    const next = source.charCodeAt(expected.length)
    if (next === 59 || next === 32) return true
  }

  return getMimeType(value) === expected
}

function matchesCompiledType(
  contentType: string,
  compiled: CompiledContentType
): boolean {
  if (!contentType) return false

  if (compiled.extension) {
    return (
      contentType.endsWith(`/${compiled.extension}`) ||
      contentType.endsWith(`+${compiled.extension}`)
    )
  }

  const slashIndex = contentType.indexOf('/')
  if (slashIndex === -1) return false

  const requestType = contentType.slice(0, slashIndex)
  const requestSubtype = contentType.slice(slashIndex + 1)

  return (
    (compiled.type === '*' || compiled.type === requestType) &&
    (compiled.subtype === '*' || compiled.subtype === requestSubtype)
  )
}

/** Checa se o Content-Type bate com o `type` configurado */
function compileTypeMatcher(
  type: string | string[] | ((req: Request) => boolean)
): ContentTypeMatcher {
  if (typeof type === 'function') return type

  if (!Array.isArray(type)) {
    const normalized = type.trim().toLowerCase()
    const slashIndex = normalized.indexOf('/')
    if (
      slashIndex !== -1 &&
      normalized.indexOf('*') === -1 &&
      normalized === type
    ) {
      return (req) =>
        matchesExactContentType(req.headers['content-type'], normalized)
    }

    const compiled = compileType(type)
    return (req) =>
      matchesCompiledType(getMimeType(req.headers['content-type']), compiled)
  }

  const compiledTypes = type.map(compileType)
  return (req) => {
    const contentType = getMimeType(req.headers['content-type'])
    for (let i = 0; i < compiledTypes.length; i++) {
      if (matchesCompiledType(contentType, compiledTypes[i]!)) return true
    }

    return false
  }
}

function getFirstJsonToken(buf: Buffer): string | undefined {
  for (let i = 0; i < buf.length; i++) {
    const code = buf[i]!
    if (code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09) {
      continue
    }

    return String.fromCharCode(code)
  }

  return undefined
}

/** Reads and decompresses the body, respecting the limit */
function readRawBody(
  req: Request,
  options: { inflate: boolean; limit: number }
): Promise<Buffer> {
  const rawEncoding = req.headers['content-encoding']

  if (rawEncoding === undefined) {
    return readBody(req, options.limit)
  }

  if (!options.inflate) {
    const encoding = getContentEncoding(req)

    if (encoding !== 'identity') {
      throw Object.assign(
        new Error(`Unsupported Content-Encoding: ${encoding}`),
        { status: 415, type: 'encoding.unsupported' }
      )
    }

    return readBody(req, options.limit)
  }

  return readDecodedBody(req, options.limit)
}

/** Resolve the limit in bytes from a string or number */
function resolveLimit(
  limit: string | number | undefined,
  fallback: string
): number {
  if (limit === undefined) return parseLimit(fallback)
  if (typeof limit === 'number') return limit
  return parseLimit(limit)
}

// ─────────────────────────────────────────────────────────────
// json()
// ─────────────────────────────────────────────────────────────

export function json(options: JsonOptions = {}): Middleware {
  const inflate = options.inflate ?? true
  const strict = options.strict ?? true
  const defaultCharset = options.defaultCharset ?? 'utf-8'
  const reviver = options.reviver
  const verify = options.verify
  const limit = resolveLimit(options.limit, JSON_DEFAULT_LIMIT)
  const type = options.type ?? 'application/json'
  const matchesType = compileTypeMatcher(type)

  return async ({ request, response, next }) => {
    // 0. Skip rápido se não há body esperado (GET, HEAD, etc.)
    if (
      !request.headers['content-length'] &&
      !request.headers['transfer-encoding']
    ) {
      return next()
    }

    // 1. Only processes if the Content-Type matches.
    if (!matchesType(request)) {
      return next()
    }

    // 2. Charset — JSON accepts only utf-8 / utf-16 / utf-32 (RFC 4627)
    //    Na prática, só permitimos utf-8 e latin1 como fallback.
    const charset = getJsonCharset(
      request.headers['content-type'],
      defaultCharset
    )

    if (charset !== 'utf-8' && charset !== 'latin1') {
      return void response.status(415).json({
        error: `Unsupported charset: ${charset}`,
        type: 'charset.unsupported'
      })
    }

    // 3. Read the body
    let buf: Buffer
    try {
      buf = await readRawBody(request, { inflate, limit })
    } catch (err) {
      const e = err as { status?: number; type?: string; message: string }
      return void response
        .status(e.status === 413 ? 413 : e.status === 415 ? 415 : 400)
        .json({ error: e.message, type: e.type })
    }

    // 4. Body vazio
    if (buf.length === 0) {
      return next()
    }

    // 5. verify hook
    if (verify) {
      try {
        verify(request, response, buf, charset)
      } catch (err) {
        const e = err as { status?: number; message: string; type?: string }
        return void response
          .status(e.status ?? 403)
          .json({ error: e.message, type: e.type ?? 'entity.verify.failed' })
      }
    }

    // 6. strict mode: só aceita objeto ou array no topo
    if (strict) {
      const first = getFirstJsonToken(buf)
      if (first !== '{' && first !== '[') {
        return void response.status(400).json({
          error: 'Invalid JSON — strict mode only accepts objects and arrays',
          type: 'entity.parse.failed'
        })
      }
    }

    // 7. Decodifica bytes → string
    const text = buf.toString(charset as BufferEncoding)

    // 8. Parseia
    try {
      request.body = sanitizeJsonValue(JSON.parse(text, reviver)) as RequestBody
    } catch {
      return void response
        .status(400)
        .json({ error: 'Invalid JSON body', type: 'entity.parse.failed' })
    }

    await next()
  }
}

// ─────────────────────────────────────────────────────────────
// urlencoded()
// ─────────────────────────────────────────────────────────────

/** Simple parser (extended: false) — equivalent to the native `querystring`.
 * Supports only string and string[] per key.
 */
function parseSimple(
  text: string,
  parameterLimit: number
): Record<string, string | string[]> {
  const result = createSafeRecord<string | string[]>()
  const pairs = text.split('&')

  if (pairs.length > parameterLimit) {
    const err = Object.assign(new Error('Too many parameters'), {
      status: 413,
      type: 'parameters.too.many'
    })
    throw err
  }

  for (const pair of pairs) {
    if (!pair) continue
    const eqIdx = pair.indexOf('=')
    const decode = (str: string) => decodeURIComponent(str.replace(/\+/g, ' '))

    const key = decode(eqIdx === -1 ? pair : pair.slice(0, eqIdx))
    const value = eqIdx === -1 ? '' : decode(pair.slice(eqIdx + 1))

    if (!key) continue
    if (isUnsafePropertyKey(key)) continue

    const existing = result[key]
    if (existing === undefined) {
      result[key] = value
    } else if (Array.isArray(existing)) {
      existing.push(value)
    } else {
      result[key] = [existing, value]
    }
  }

  return result
}

/** Rich parser (extended: true) — supports nested objects and arrays.
 * Example: `user[name]=John&user[age]=30&tags[]=a&tags[]=b`
 */
function parseExtended(
  text: string,
  parameterLimit: number,
  maxDepth: number
): Record<string, unknown> {
  const flat = parseSimple(text, parameterLimit)
  const result = createSafeRecord()

  for (const [rawKey, rawVal] of Object.entries(flat)) {
    const values = Array.isArray(rawVal) ? rawVal : [rawVal]
    for (const val of values) {
      assignDeep(result, rawKey, val, maxDepth)
    }
  }

  return result
}

/** Assigns `value` to `obj` following the notation `key[sub][sub2]` */
function assignDeep(
  obj: Record<string, unknown>,
  key: string,
  value: string,
  maxDepth: number,
  depth = 0
): void {
  if (depth > maxDepth) {
    const err = Object.assign(
      new Error(`Object depth limit (${maxDepth}) exceeded`),
      { status: 400, type: 'parameters.depth.exceeded' }
    )
    throw err
  }

  const bracketIdx = key.indexOf('[')

  // Simple key: no brackets
  if (bracketIdx === -1) {
    const existing = obj[key]
    if (existing === undefined) {
      obj[key] = value
    } else if (Array.isArray(existing)) {
      ;(existing as string[]).push(value)
    } else {
      obj[key] = [existing, value]
    }
    return
  }

  const head = key.slice(0, bracketIdx)
  const rest = key.slice(bracketIdx + 1, key.indexOf(']', bracketIdx))
  const tail = key.slice(key.indexOf(']', bracketIdx) + 1)

  if (isUnsafePropertyKey(head) || (rest !== '' && isUnsafePropertyKey(rest))) {
    return
  }

  // tags[] -> array
  if (rest === '') {
    if (!Array.isArray(obj[head])) obj[head] = []
    ;(obj[head] as unknown[]).push(value)
    return
  }

  // user[name] -> object
  if (!obj[head] || typeof obj[head] !== 'object') {
    obj[head] = createSafeRecord()
  }

  assignDeep(
    obj[head] as Record<string, unknown>,
    rest + tail,
    value,
    maxDepth,
    depth + 1
  )
}

export function urlencoded(options: UrlencodedOptions = {}): Middleware {
  const inflate = options.inflate ?? true
  const extended = options.extended ?? false
  const parameterLimit = options.parameterLimit ?? 1000
  const depth = options.depth ?? 32
  const defaultCharset = options.defaultCharset ?? 'utf-8'
  const verify = options.verify
  const limit = resolveLimit(options.limit, URLENCODED_DEFAULT_LIMIT)
  const type = options.type ?? 'application/x-www-form-urlencoded'
  const matchesType = compileTypeMatcher(type)

  return async ({ request, response, next }) => {
    // 0. Skip quickly if there is no expected body (GET, HEAD, etc.)
    if (
      !request.headers['content-length'] &&
      !request.headers['transfer-encoding']
    ) {
      return next()
    }

    // 1. Content-Type
    if (!matchesType(request)) {
      return next()
    }

    // 2. Charset — urlencoded supports utf-8 and latin1
    const charset = getCharset(
      request.headers['content-type'] || '',
      defaultCharset
    )

    if (charset !== 'utf-8' && charset !== 'latin1') {
      return void response.status(415).json({
        error: `Unsupported charset: ${charset}`,
        type: 'charset.unsupported'
      })
    }

    // 3. Lê o body
    let buf: Buffer
    try {
      buf = await readRawBody(request, { inflate, limit })
    } catch (err) {
      const e = err as { status?: number; type?: string; message: string }
      return void response
        .status(e.status === 413 ? 413 : e.status === 415 ? 415 : 400)
        .json({ error: e.message, type: e.type })
    }

    // 4. Body vazio
    if (buf.length === 0) {
      return next()
    }

    // 5. verify hook
    if (verify) {
      try {
        verify(request, response, buf, charset)
      } catch (err) {
        const e = err as { status?: number; message: string; type?: string }
        return void response
          .status(e.status ?? 403)
          .json({ error: e.message, type: e.type ?? 'entity.verify.failed' })
      }
    }

    // 6. Decodifica
    const text = buf.toString(charset as BufferEncoding)

    // 7. Parseia
    try {
      request.body = extended
        ? parseExtended(text, parameterLimit, depth)
        : parseSimple(text, parameterLimit)
    } catch (err) {
      const e = err as { status?: number; type?: string; message: string }
      return void response
        .status(e.status ?? 400)
        .json({ error: e.message, type: e.type ?? 'entity.parse.failed' })
    }

    await next()
  }
}
