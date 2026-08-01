import { IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'
import type { ParsedUrlQuery } from 'node:querystring'

import { normalizeIp } from '#/utils/trust-proxy'

export type RequestParams = Record<string, unknown>
export type RequestQuery = ParsedUrlQuery | Record<string, unknown>
export type RequestFiles = Record<string, unknown>
export type RequestBody
  = | Record<string, string>
    | Record<string, unknown>
    | Record<string, string | string[]>
    | string
    | undefined

type RequestState<TQuery extends RequestQuery = RequestQuery> = {
  parsedUrl: URL | null
  path: string | null
  query: TQuery | null
  rawQuery: string | null
  abortController: AbortController | null
  abortListening: boolean
  abortReason?: unknown
  params?: RequestParams
  body?: unknown
  files?: RequestFiles
  cookies?: Record<string, string>
  signedCookies?: Record<string, string>
  locals?: Record<string, unknown>
}

const requestStateKey = Symbol('hyperin.request.state')

type RequestWithState = object & {
  [requestStateKey]?: RequestState
}

function initRequestState<TQuery extends RequestQuery>(
  request: RequestWithState
): RequestState<TQuery> {
  let state = request[requestStateKey] as RequestState<TQuery> | undefined
  if (!state) {
    state = {
      parsedUrl: null,
      path: null,
      query: null,
      rawQuery: null,
      abortController: null,
      abortListening: false
    }
    request[requestStateKey] = state as RequestState
  }

  return state
}

export function attachRequestMethods(request: IncomingMessage): Request {
  Object.setPrototypeOf(request, Request.prototype)
  initRequestState(request)
  return request as Request
}

function isUnsafePropertyKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

// ─────────────────────────────────────────────────────────────
// Request
// ─────────────────────────────────────────────────────────────

export class Request<
  TBody = RequestBody,
  TParams extends RequestParams = RequestParams,
  TQuery extends RequestQuery = RequestQuery,
  TFiles extends RequestFiles = RequestFiles
> extends IncomingMessage {
  static #extractPathname(rawUrl: string): string {
    if (!rawUrl) return '/'

    let pathStart = 0

    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      const authorityStart = rawUrl.indexOf('//')
      const firstSlash = rawUrl.indexOf('/', authorityStart + 2)

      if (firstSlash === -1) return '/'
      pathStart = firstSlash
    }

    let pathEnd = rawUrl.length
    const queryStart = rawUrl.indexOf('?', pathStart)
    if (queryStart !== -1 && queryStart < pathEnd) pathEnd = queryStart

    const hashStart = rawUrl.indexOf('#', pathStart)
    if (hashStart !== -1 && hashStart < pathEnd) pathEnd = hashStart

    const pathname = rawUrl.slice(pathStart, pathEnd)
    if (!pathname) return '/'
    return pathname.charCodeAt(0) === 47 ? pathname : `/${pathname}`
  }

  static #decodeQueryComponent(value: string): string {
    const normalized = value.includes('+') ? value.replace(/\+/g, ' ') : value

    try {
      return decodeURIComponent(normalized)
    } catch {
      return normalized
    }
  }

  static #parseQueryString(query: string): ParsedUrlQuery {
    const parsed: ParsedUrlQuery = {}
    let index = 0

    while (index < query.length) {
      let separator = query.indexOf('&', index)
      if (separator === -1) separator = query.length

      if (separator > index) {
        const entry = query.slice(index, separator)
        const equals = entry.indexOf('=')
        const rawKey = equals === -1 ? entry : entry.slice(0, equals)

        if (rawKey) {
          const key = Request.#decodeQueryComponent(rawKey)
          if (isUnsafePropertyKey(key)) {
            index = separator + 1
            continue
          }
          const value
            = equals === -1
              ? ''
              : Request.#decodeQueryComponent(entry.slice(equals + 1))
          const current = parsed[key]

          if (current === undefined) {
            parsed[key] = value
          } else if (Array.isArray(current)) {
            current.push(value)
          } else {
            parsed[key] = [current, value]
          }
        }
      }

      index = separator + 1
    }

    return parsed
  }

  constructor(socket: Socket) {
    super(socket)
    initRequestState(this)
  }

  /** Parsed route params e.g. /users/:id -> req.params.id */
  get params(): TParams {
    const state = initRequestState(this)
    return (state.params ??= {}) as TParams
  }

  set params(value: TParams) {
    initRequestState(this).params = value
  }

  /** Parsed body (requires json middleware) */
  get body(): TBody {
    return initRequestState(this).body as TBody
  }

  set body(value: TBody) {
    initRequestState(this).body = value
  }

  /** Uploaded files (requires multipart middleware) */
  get files(): TFiles {
    const state = initRequestState(this)
    return (state.files ??= {}) as TFiles
  }

  set files(value: TFiles) {
    initRequestState(this).files = value
  }

  /** Parsed cookies (requires cookies middleware) */
  get cookies(): Record<string, string> {
    const state = initRequestState(this)
    return (state.cookies ??= {})
  }

  set cookies(value: Record<string, string>) {
    initRequestState(this).cookies = value
  }

  /** Parsed and verified signed cookies (requires cookies middleware) */
  get signedCookies(): Record<string, string> {
    const state = initRequestState(this)
    return (state.signedCookies ??= {})
  }

  set signedCookies(value: Record<string, string>) {
    initRequestState(this).signedCookies = value
  }

  /** Custom state bag for middleware communication */
  get locals(): Record<string, unknown> {
    const state = initRequestState(this)
    return (state.locals ??= {})
  }

  set locals(value: Record<string, unknown>) {
    initRequestState(this).locals = value
  }

  get parsedUrl(): URL {
    const state = initRequestState(this)
    if (!state.parsedUrl) {
      state.parsedUrl = new URL(
        this.url || '/',
        `http://${this.headers.host || 'localhost'}`
      )
    }
    return state.parsedUrl
  }

  get abortSignal(): AbortSignal {
    const state = initRequestState(this)
    if (!state.abortController) {
      state.abortController = new AbortController()
      if (state.abortReason !== undefined) {
        state.abortController.abort(state.abortReason)
      }
    }

    if (!state.abortListening) {
      state.abortListening = true
      this.once('aborted', () => {
        this.abort(new Error('Request aborted'))
      })
    }

    return state.abortController.signal
  }

  abort(reason?: unknown): void {
    const state = initRequestState(this)
    state.abortReason = reason
    if (state.abortController && !state.abortController.signal.aborted) {
      state.abortController.abort(reason)
    }
  }

  get query(): TQuery {
    const state = initRequestState<TQuery>(this)
    if (state.query === null) {
      state.query = (
        state.rawQuery ? Request.#parseQueryString(state.rawQuery) : {}
      ) as TQuery
    }

    return state.query
  }

  set query(value: TQuery) {
    const state = initRequestState<TQuery>(this)
    state.query = value
    state.rawQuery = null
  }

  setParsedTarget(path: string | null, rawQuery: string | null): void {
    const state = initRequestState(this)
    state.path = path
    state.query = null
    state.rawQuery = rawQuery
  }

  resetParsedUrl(): void {
    const state = initRequestState(this)
    state.parsedUrl = null
    state.path = null
    state.query = null
    state.rawQuery = null
  }

  get path(): string {
    const state = initRequestState(this)
    if (state.path === null) {
      state.path = Request.#extractPathname(this.url || '/')
    }

    return state.path
  }

  get ipAddress(): string {
    const locals = this.locals as {
      trustedClientIp?: string
    }

    return (
      locals.trustedClientIp ?? normalizeIp(this.socket?.remoteAddress) ?? ''
    )
  }

  get(header: string): string | string[] | undefined {
    return this.headers[header.toLowerCase()]
  }

  is(type: string): boolean {
    const contentType = this.headers['content-type'] || ''
    return contentType.includes(type)
  }
}
