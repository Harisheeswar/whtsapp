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

function createGateway(env = process.env, request = fetch, adapter = require('./socket-client')) {
  const origin = (env.MCP_PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '')
  const client_id = env.GOOGLE_CLIENT_ID
  const client_secret = env.GOOGLE_CLIENT_SECRET
  const allowed = new Set((env.GOOGLE_ALLOWED_EMAILS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean))
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) || !client_id || !client_secret || !allowed.size)
    throw Error('Configure HTTPS MCP_PUBLIC_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_ALLOWED_EMAILS')
  const redirect_uri = origin + '/auth/google/callback'
  const sessions = new Map(), states = new Map(), users = new Map()
  const current = req => {
    const session = sessions.get(hash(cookie(req, '__Host-waUser') || ''))
    return session?.expires > Date.now() ? session : undefined
  }
  const mcp = createMcp({
    origin, password: hash('wa-registration:' + client_secret),
    identify: req => current(req)?.user,
    match: (a, b) => crypto.timingSafeEqual(Buffer.from(hash(a || '')), Buffer.from(hash(b || ''))),
  })
  function remove(key) {
    const session = sessions.get(key)
    sessions.delete(key)
    if (session) for (const stream of session.streams) stream.end()
  }
  const timer = setInterval(() => {
    for (const [key, s] of states) if (s.expires <= Date.now()) states.delete(key)
    for (const [key, s] of sessions) if (s.expires <= Date.now()) remove(key)
  }, 60000)
  timer.unref()
  async function google(url, options) {
    const res = await request(url, { ...options, signal: AbortSignal.timeout(15000), redirect: 'error' })
    if (!res.ok) throw Error('Google rejected sign-in')
    return res.json()
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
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
      if (get && route === '/auth/google') {
        if (states.size >= 512) return end(429)
        const state = random(), verifier = random()
        states.set(state, { verifier, expires: Date.now() + 300000 })
        res.setHeader('Set-Cookie', setCookie('__Host-waState', state, 300))
        return go('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
          client_id, redirect_uri, state, response_type: 'code', scope: 'openid email',
          prompt: 'select_account', code_challenge: hash(verifier), code_challenge_method: 'S256',
        }))
      }
      if (get && route === '/auth/google/callback') {
        const state = url.searchParams.get('state'), code = url.searchParams.get('code')
        const pending = states.get(state)
        if (!pending || pending.expires <= Date.now() || !code || cookie(req, '__Host-waState') !== state)
          return end(403, 'Sign-in expired. Return to the home page and try again.')
        states.delete(state)
        const token = await google('https://oauth2.googleapis.com/token', {
          method: 'POST', body: new URLSearchParams({ code, client_id, client_secret, redirect_uri,
            code_verifier: pending.verifier, grant_type: 'authorization_code' }),
        })
        if (!token.access_token) return end(403)
        const profile = await google('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { Authorization: 'Bearer ' + token.access_token },
        })
        const email = profile.email?.toLowerCase()
        if (!profile.sub || profile.email_verified !== true || !allowed.has(email))
          return end(403, 'This Google account has not been invited.')
        const key = hash('google:' + profile.sub)
        let user = users.get(key)
        if (!user) {
          if (users.size >= allowed.size) return end(503, 'Account capacity reached.')
          const dir = path.resolve(env.DATA_DIR || 'PersonalWA', 'users', key)
          const client = new adapter.SocketClient(dir)
          user = createAppServer({ client, WAWebJS: adapter, privateTenant: origin,
            dataDir: path.join(dir, 'settings'), appPassword: random() })
          user.email = email
          users.set(key, user)
          user.startClient()
        }
        remove(hash(cookie(req, '__Host-waUser') || ''))
        const id = random()
        sessions.set(hash(id), { user, tab: random(), expires: Date.now() + 86400000, streams: new Set() })
        res.setHeader('Set-Cookie', [setCookie('__Host-waState', '', 0), setCookie('__Host-waUser', id, 86400)])
        return go('/')
      }
      if (route === '/api/auth/logout' && req.method === 'POST') {
        remove(hash(cookie(req, '__Host-waUser') || ''))
        res.setHeader('Set-Cookie', setCookie('__Host-waUser', '', 0))
        return end(200, '{"ok":true}', 'application/json')
      }
      const session = current(req)
      if (!session) {
        if (get && route === '/') {
          res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
          return end(200, `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
          <title>WhatsApp Tool</title><style>body{display:grid;place-items:center;min-height:95vh;background:#edf5f2;color:#143b34;font:16px system-ui}main{padding:36px;background:white;border-radius:22px;max-width:320px}a{display:block;background:#006d56;color:white;padding:14px;text-align:center;text-decoration:none;border-radius:10px}</style>
          <main><h1>WhatsApp Tool</h1><p>Sign in with your invited Google account to open your own chats and linked devices.</p><a href="/auth/google">Sign in with Google</a></main>`, 'text/html')
        }
        return end(401, '{"error":"Sign in first"}', 'application/json')
      }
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
  server.once('close', () => clearInterval(timer))
  return server
}
module.exports = { createGateway }
