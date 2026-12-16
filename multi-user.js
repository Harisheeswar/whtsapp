'use strict'
const http = require('node:http')
const crypto = require('node:crypto')
const path = require('node:path')
const { createAppServer } = require('./server')
const { createMcp } = require('./mcp')
const random = () => crypto.randomBytes(32).toString('base64url')
const hash = value => crypto.createHash('sha256').update(value).digest('base64url')
const cookie = (req, key) => req.headers.cookie?.split(/; */).find(x => x.startsWith(key + '='))?.slice(key.length + 1)
const setCookie = (key, value, seconds) =>
  key + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds

function createGateway(env, db, adapter = require('./socket-client')) {
  const origin = (env.MCP_PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '')
  const { createAccounts, page } = require('./accounts')
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin)) throw Error('Configure HTTPS MCP_PUBLIC_URL')
  const authenticate = createAccounts(db.users, env.REGISTRATION_CODES)
  const sessions = new Map(), users = new Map()
  const capacity = Math.max(1, Number.parseInt(env.MAX_ACTIVE_USERS, 10) || 2)
  const current = req => {
    const session = sessions.get(hash(cookie(req, '__Host-waUser') || ''))
    return session?.expires > Date.now() ? session : undefined
  }
  const mcp = createMcp({
    origin, password: db.secret,
    identify: req => current(req)?.user,
    match: (a, b) => crypto.timingSafeEqual(Buffer.from(hash(a || '')), Buffer.from(hash(b || ''))),
  })
  function remove(key) {
    const session = sessions.get(key)
    sessions.delete(key)
    if (session) for (const stream of session.streams) stream.end()
  }
  const timer = setInterval(() => {
    for (const [key, s] of sessions) if (s.expires <= Date.now()) remove(key)
  }, 60000)
  timer.unref()
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'strict-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    const end = (status, body = '', type = 'text/plain') => {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
      res.end(body)
    }
    const go = location => { res.writeHead(303, { Location: location }); res.end() }
    try {
      const url = new URL(req.url, origin)
      const route = url.pathname
      const get = req.method === 'GET'
      if (url.origin !== origin || !req.url.startsWith('/') || req.url.startsWith('//')) return end(400)
      if (await mcp.handle(req, res, url) !== false) return
      if (req.headers.origin && req.headers.origin !== origin) return end(403)
      if (!get && req.headers.origin !== origin) return end(403)
      if (get && route === '/api/health') return end(200, '{"ok":true}', 'application/json')
      const action = /^\/account\/(register|login|reset)$/.exec(route)?.[1]
      if (action || (get && route === '/' && !current(req))) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
        res.setHeader('Referrer-Policy', 'strict-origin')
        if (get) return end(200, page(action || 'login'), 'text/html')
        if (req.method !== 'POST') return end(405)
        const { status, name, key, recovery } = await authenticate(action, req)
        if (status >= 400) return end(status, page(action, status), 'text/html')
        if (recovery) {
          const existing = users.get(key)
          if (existing) {
            existing.revokeConnectors()
            for (const [id, session] of sessions) if (session.user === existing) remove(id)
          }
          return end(status, page(action, status, recovery), 'text/html')
        }
        let user = users.get(key)
        if (!user) {
          if (users.size >= capacity) return end(503, 'Account capacity reached.')
          const dir = path.resolve(env.DATA_DIR || 'PersonalWA', 'users', key)
          const client = new adapter.SocketClient(dir, undefined, db.vaultFor?.(key))
          user = createAppServer({ client, WAWebJS: adapter, privateTenant: origin,
            dataDir: path.join(dir, 'settings'), appPassword: random() })
          user.username = name
          users.set(key, user)
          user.startClient()
        }
        remove(hash(cookie(req, '__Host-waUser') || ''))
        const id = random()
        sessions.set(hash(id), { user, tab: random(), expires: Date.now() + 86400000, streams: new Set() })
        res.setHeader('Set-Cookie', [setCookie('__Host-waUser', id, 86400)])
        return go('/')
      }
      if (route === '/api/auth/logout' && req.method === 'POST') {
        remove(hash(cookie(req, '__Host-waUser') || ''))
        res.setHeader('Set-Cookie', setCookie('__Host-waUser', '', 0))
        return end(200, '{"ok":true}', 'application/json')
      }
      const session = current(req)
      if (!session) return end(401, '{"error":"Sign in first"}', 'application/json')
      if (route === '/api/auth/check' && get) return end(200, JSON.stringify({ authenticated: true, authRequired: true, tab: session.tab }), 'application/json')
      if (route.startsWith('/api/auth/')) return end(403)
      // A different user may have signed in through another tab.
      if (route.startsWith('/api/')) {
        const tab = route === '/api/events' ? url.searchParams.get('tab') : req.headers['x-wa-tab']
        if (tab !== session.tab) return end(401, '{"error":"Reload this tab"}', 'application/json')
      }
      if (route === '/api/events') {
        session.streams.add(res)
        res.once('close', () => session.streams.delete(res))
      }
      session.user.server.emit('request', req, res)
    } catch {
      if (!res.headersSent) end(400, 'Request failed. Return to the home page and try again.')
      else res.end()
    }
  })
  server.shutdown = async () => {
    server.close()
    for (const id of sessions.keys()) remove(id)
    const results = await Promise.allSettled([...users.values()].map(user => user.shutdown()))
    if (results.some(r => r.status === 'rejected')) throw Error('Could not flush all users')
  }
  server.once('close', () => clearInterval(timer))
  return server
}
module.exports = { createGateway }
