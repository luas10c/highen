import http from 'node:http'

// Legacy integration suites create many http servers and a few never call
// `.close()`. Idle servers (and their per-connection keep-alive timers)
// accumulate inside jest-workers, delaying graceful exit until the main
// process force-exits them — which also discards those workers' coverage.
// Unref'ing every server created in tests keeps them functional while
// connections are active, but stops idle ones from blocking worker shutdown.
const originalListen = http.Server.prototype.listen

http.Server.prototype.listen = function unrefedListen(...args: unknown[]) {
  const result = (originalListen as (...a: unknown[]) => unknown).apply(
    this,
    args
  )

  this.unref()

  return result
} as typeof http.Server.prototype.listen

// Superagent/supertest pool client sockets too; disabling keep-alive makes
// each client socket close together with its response.
http.globalAgent = new http.Agent({ keepAlive: false })
