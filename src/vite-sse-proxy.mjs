import http from 'http'

// Express dev-server coordinates. Shared by the Vite config's proxy block and
// the SSE pass-through plugin below. Lives under src/core/ so the public-repo
// sync (rsync src/core/ -> src/) carries it; both the root and the public
// template vite.config import from here, so the workaround has a single home.
export const EXPRESS_HOST = 'localhost'
export const EXPRESS_PORT = parseInt(process.env.PORT ?? '3100', 10)
export const EXPRESS_TARGET = `http://${EXPRESS_HOST}:${EXPRESS_PORT}`
const SSE_PATH = '/api/scanner/stream'

// Vite's http-proxy buffers long-lived responses before forwarding, which
// prevents SSE from streaming to the browser in dev. This plugin intercepts
// the SSE path and creates a direct pipe to Express, bypassing the proxy.
export function sseProxyPlugin() {
  // Dedicated agent keeps SSE sockets isolated from the shared http.globalAgent
  // used by Vite's built-in proxy (/auth, /api). Without isolation, the
  // upstream.destroy() calls on SSE teardown can corrupt the global pool and
  // cause subsequent proxy requests to hang.
  const sseAgent = new http.Agent({ keepAlive: false })
  return {
    name: 'sse-proxy',
    configureServer(server) {
      server.middlewares.use(SSE_PATH, (req, res) => {
        const upstream = http.request(
          { hostname: EXPRESS_HOST, port: EXPRESS_PORT, path: SSE_PATH, method: 'GET', headers: req.headers, agent: sseAgent },
          (upstreamRes) => {
            const headers = { ...upstreamRes.headers }
            delete headers.connection
            delete headers['transfer-encoding']
            res.writeHead(upstreamRes.statusCode ?? 200, headers)
            res.flushHeaders()
            upstreamRes.pipe(res)
          }
        )
        upstream.on('error', () => res.destroy())
        req.on('close', () => upstream.destroy())
        upstream.end()
      })
    },
  }
}
