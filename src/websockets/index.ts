import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer
} from 'node:http'
import type { AddressInfo, Socket as NetSocket } from 'node:net'
import type { Duplex } from 'node:stream'

import {
  DEFAULT_MAX_PAYLOAD,
  OP_BINARY,
  OP_CLOSE,
  OP_CONT,
  OP_PING,
  OP_PONG,
  OP_TEXT,
  WS_CLOSED,
  WS_CLOSING,
  WS_CONNECTING,
  WS_OPEN,
  WebSocket,
  acceptWebSocketKey,
  encodeFrame
} from './websocket'
import { RadixRouter, type HttpMethod } from '../router'
import { parseRequestTarget } from '../instance'
import { type Handler, type RouteParams } from '../types'

export type {
  WebSocketOptions
} from './websocket'
export {
  DEFAULT_MAX_PAYLOAD,
  OP_BINARY,
  OP_CLOSE,
  OP_CONT,
  OP_PING,
  OP_PONG,
  OP_TEXT,
  WS_CLOSED,
  WS_CLOSING,
  WS_CONNECTING,
  WS_OPEN,
  WebSocket,
  encodeFrame
}

export interface WebSocketsOptions {
  /**
   * Dedicated HTTP server port exclusively for WebSocket upgrades.
   * When omitted, upgrades are handled on the app's HTTP server port.
   */
  port?: number
  /**
   * Maximum accepted message size in bytes. Default: 1048576 (1 MiB).
   */
  maxPayload?: number
  /**
   * Interval in ms between server ping frames used as heartbeat.
   * Set to 0 to disable. Default: 30000 (30s).
   */
  heartbeatInterval?: number
}

export interface WebSocketContext<
  TParams extends Record<string, string> = Record<string, string>
> {
  /** Connected WebSocket instance for this client. */
  ws: WebSocket
  /** Raw HTTP request that initiated the upgrade. */
  request: IncomingMessage
  /** Route parameters extracted from the registered path. */
  params: TParams
}

export type WebSocketHandler<
  TParams extends Record<string, string> = Record<string, string>
> = (ctx: WebSocketContext<TParams>) => void | Promise<void>

export interface TargetedSend {
  /**
   * Sends a payload to every client targeted by `io.to(...)`.
   * Unknown or non-open ids are silently skipped.
   */
  send(payload: string | Uint8Array): void
  /**
   * Starts the closing handshake with every targeted client.
   */
  close(code?: number, reason?: string): void
  /**
   * Registers an inbound event listener on every targeted client.
   * Unknown ids are silently skipped.
   *
   * ```ts
   * io.to(wsId).on('message', (data, isBinary) => { ... })
   * ```
   */
  on(
    event: 'message',
    listener: (data: Buffer, isBinary: boolean) => void
  ): void
  on(
    event: 'close',
    listener: (code: number, reason: string) => void
  ): void
  on(event: 'error', listener: (error: Error) => void): void
  on(event: 'ping' | 'pong', listener: (payload: Buffer) => void): void
}

export interface WebSocketsApp {
  /**
   * Registers a WebSocket route. Supports the same path syntax as HTTP
   * routes, including `:param` segments and `*` wildcards.
   */
  ws<const TPath extends string>(
    path: TPath,
    handler: WebSocketHandler<RouteParams<TPath>>
  ): WebSocketsApp
  /**
   * Sends a payload to every currently connected client.
   */
  broadcast(payload: string | Uint8Array): void
  /**
   * Targets one or more clients by connection id for follow-up
   * `send()` / `close()` calls.
   *
   * ```ts
   * io.to(wsId).send('only you')
   * io.to(idA, idB).close(1000, 'done')
   * ```
   */
  to(...ids: string[]): TargetedSend
  /**
   * Snapshot of all tracked clients (open, closing or closed).
   */
  clients(): WebSocket[]
  /**
   * Port bound by the dedicated websocket server when the `port` option is
   * set. Useful with `port: 0` to discover the assigned ephemeral port.
   * Returns null in shared-port mode.
   */
  port(): number | null
  /**
   * Registers a global listener invoked on every successful websocket
   * upgrade, before the matching route handler runs.
   *
   * ```ts
   * io.on('connection', ({ ws, params }) => {
   *   console.log('new client', ws.id)
   * })
   * ```
   */
  on(event: 'connection', handler: WebSocketHandler): void
  /**
   * Closes every client, stops the heartbeat and releases the dedicated
   * server (when `port` was configured).
   */
  close(): Promise<void>
}

interface WebSocketsTarget {
  on(
    event: 'upgrade',
    listener: (
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer
    ) => void
  ): unknown
  on(event: 'close', listener: () => void): unknown
  removeListener(event: 'upgrade', listener: () => void): unknown
}

interface WebSocketsCore {
  attachHub?(hub: WebSocketsApp): void
}

const WS_METHOD = 'WS' as unknown as HttpMethod
const ATTACHED_UPGRADE = Symbol.for('hyperin.websockets.upgrade')
const hyperinCoreKey = Symbol.for('hyperin.core')

function isWebSocketUpgrade(request: IncomingMessage): boolean {
  const upgrade = request.headers.upgrade
  // istanbul ignore next -- node itself only emits upgrades carrying this header
  return !!upgrade && upgrade.toLowerCase() === 'websocket'
}

function rejectUpgrade(socket: Duplex, response: string): void {
  socket.end(response)
}

function reportHandlerError(ws: WebSocket, error: unknown): void {
  console.error('[websockets] handler error:', error)
  if (ws.readyState === WS_OPEN) ws.close(1011, 'Internal Server Error')
}

function reportConnectionListenerError(ws: WebSocket, error: unknown): void {
  console.error('[websockets] connection listener error:', error)
}

export function websockets(
  app: WebSocketsTarget,
  options: WebSocketsOptions = {}
): WebSocketsApp {
  const clients = new Set<WebSocket>()
  const clientsById = new Map<string, WebSocket>()
  const connectionListeners: Array<WebSocketHandler> = []
  const router = new RadixRouter()
  const maxPayload = options.maxPayload ?? DEFAULT_MAX_PAYLOAD

  const handleUpgrade = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): void => {
    const key = request.headers['sec-websocket-key']

    if (request.headers['sec-websocket-version'] !== '13') {
      rejectUpgrade(
        socket,
        'HTTP/1.1 426 Upgrade Required\r\n'
        + 'Sec-WebSocket-Version: 13\r\n'
        + 'Connection: close\r\n'
        + '\r\n'
      )
      return
    }

    if (typeof key !== 'string' || !isWebSocketUpgrade(request)) {
      rejectUpgrade(socket, 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      return
    }

    const { path } = parseRequestTarget(request.url)
    const match = router.match(WS_METHOD, path)

    if (!match?.matched) {
      rejectUpgrade(socket, 'HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${acceptWebSocketKey(key)}\r\n`
      + '\r\n'
    )
    ;(socket as NetSocket).setNoDelay(true)
    const wsOptions = options.maxPayload != null
      ? { maxPayload }
      : undefined
    const ws = new WebSocket(socket, head, wsOptions)
    clients.add(ws)
    clientsById.set(ws.id, ws)
    ws.once('close', () => {
      clients.delete(ws)
      clientsById.delete(ws.id)
    })

    const handler = match.handlers[0] as unknown as WebSocketHandler
    const context: WebSocketContext = { ws, request, params: match.params }

    for (const connectionListener of connectionListeners) {
      let connectionResult: void | Promise<void>

      try {
        connectionResult = connectionListener(context)
      } catch (error) {
        reportConnectionListenerError(ws, error)
        continue
      }

      Promise.resolve(connectionResult).catch((error: unknown) => {
        reportConnectionListenerError(ws, error)
      })
    }

    let result: void | Promise<void>

    try {
      result = handler(context)
    } catch (error) {
      reportHandlerError(ws, error)
      return
    }

    Promise.resolve(result).catch((error: unknown) => {
      reportHandlerError(ws, error)
    })
  }

  const previous = (app as WebSocketsTarget & {
    [ATTACHED_UPGRADE]?: typeof handleUpgrade
  })[ATTACHED_UPGRADE]

  if (previous) {
    app.removeListener('upgrade', previous as () => void)
  }

  app.on('upgrade', handleUpgrade)
  ;(app as WebSocketsTarget & { [ATTACHED_UPGRADE]?: typeof handleUpgrade })[
    ATTACHED_UPGRADE
  ] = handleUpgrade

  let dedicatedServer: HttpServer | null = null

  if (options.port != null) {
    dedicatedServer = createServer()
    dedicatedServer.on('upgrade', handleUpgrade)
    dedicatedServer.on('error', (error: Error) => {
      console.error('[websockets] server error:', error)
    })
    dedicatedServer.listen(options.port)
  } else {
    app.on('close', () => {
      // istanbul ignore next -- sockets are always finalized (and removed from
      // the registry) before the server can emit its own close event.
      for (const client of [...clients]) {
        client.close(1001, 'Going Away')
      }
    })
  }

  const heartbeatInterval = options.heartbeatInterval ?? 30_000
  let heartbeat: NodeJS.Timeout | undefined

  if (heartbeatInterval > 0) {
    heartbeat = setInterval(() => {
      for (const client of clients) {
        if (client.readyState === WS_OPEN) client.ping()
      }
    }, heartbeatInterval)
    heartbeat.unref?.()
  }

  const io: WebSocketsApp = {
    ws(path, handler) {
      router.add(WS_METHOD, path, [handler as unknown as Handler])
      return io
    },

    broadcast(payload) {
      for (const client of clients) {
        if (client.readyState === WS_OPEN) client.send(payload)
      }
    },

    clients() {
      return [...clients]
    },

    port() {
      if (!dedicatedServer) return null

      return (dedicatedServer.address() as AddressInfo).port
    },

    on(event: 'connection', handler: WebSocketHandler): void {
      if (event !== 'connection') {
        throw new TypeError(`Unsupported event: ${String(event)}`)
      }

      connectionListeners.push(handler)
    },

    to(...ids: string[]) {
      return {
        send(payload: string | Uint8Array): void {
          for (const id of ids) {
            const client = clientsById.get(id)
            if (client?.readyState === WS_OPEN) client.send(payload)
          }
        },

        close(code?: number, reason?: string): void {
          for (const id of ids) {
            clientsById.get(id)?.close(code, reason)
          }
        },

        on(
          event:
            | 'message'
            | 'close'
            | 'error'
            | 'ping'
            | 'pong',
          listener: (...args: never[]) => void
        ): void {
          for (const id of ids) {
            clientsById
              .get(id)
              ?.on(event, listener as (...args: unknown[]) => void)
          }
        }
      }
    },

    async close() {
      if (heartbeat) {
        clearInterval(heartbeat)
        heartbeat = undefined
      }

      for (const client of [...clients]) {
        client.close(1001, 'Going Away')
      }

      await new Promise((resolve) => setTimeout(resolve, 0))

      for (const client of [...clients]) {
        client.terminate()
      }

      app.removeListener('upgrade', handleUpgrade as () => void)

      if (dedicatedServer) {
        const server = dedicatedServer
        dedicatedServer = null
        server.closeAllConnections()

        await new Promise<void>((resolve) => {
          server.close((error?: Error | null) => {
            void error
            resolve()
          })
        })
      }
    }
  }

  const core = Reflect.get(app as object, hyperinCoreKey) as
    | WebSocketsCore
    | undefined

  if (
    core
    && typeof core === 'object'
    && typeof core.attachHub === 'function'
  ) {
    core.attachHub(io)
  }

  const hub = app as unknown as Record<string, unknown>
  hub.ws = io.ws
  hub.broadcast = io.broadcast
  hub.clients = io.clients
  hub.to = io.to

  return io
}

export default websockets
