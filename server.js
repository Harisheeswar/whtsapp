const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const QR = require('qrcode')
const { createStore } = require('./store')
const { createAssistant, widId } = require('./core')
const { createBulkManager } = require('./bulk')

const MAX_BODY_BYTES = 25 * 1024 * 1024 // 25 MB for media attachments

function loadAsset(relPath) {
  return fs.readFileSync(path.join(__dirname, relPath))
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(Error('Payload too large (max 25 MB)'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function parseCookies(cookieHeader) {
  const map = {}
  if (!cookieHeader) return map
  for (const part of String(cookieHeader).split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0) {
      const k = part.slice(0, eq).trim()
      const v = part.slice(eq + 1).trim()
      map[k] = decodeURIComponent(v)
    }
  }
  return map
}

function timingSafeMatch(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8')
  const bufB = Buffer.from(String(b || ''), 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

const AUTH_TIMEOUT_MS = 120000

function storageFailure(err) {
  return /invariant #56367|getUserPrefsTable|getStorage/i.test(String(err?.message || err))
}

function startupTimedOut(err) {
  return err?.name === 'TimeoutError' ||
    /^(auth timeout|ready timeout|Waiting failed: [0-9]+ms exceeded)$/i.test(String(err?.message || err))
}

function createAppServer(options = {}) {
  const store = options.store || createStore(options.dataDir)
  const port = Number(options.port ?? process.env.PORT ?? 38761)
  const host = options.host || process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1')
  const appPassword = String(options.appPassword ?? process.env.APP_PASSWORD ?? '').trim()
  const sessionSecret = crypto.createHash('sha256').update(appPassword || crypto.randomUUID()).digest()
  const client = options.client
  if (!client) throw Error('WhatsApp client instance is required')

  const sseClients = new Set()
  function emit(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of sseClients) {
      try {
        res.write(payload)
      } catch {
        sseClients.delete(res)
      }
    }
  }

  const assistant = createAssistant(client, { store, WAWebJS: options.WAWebJS })
  const bulk = createBulkManager(client, assistant, { store, emit, sleep: options.sleep })

  const state = {
    status: 'Starting…',
    phase: 'starting',
    qr: '',
    pairingCode: '',
    loadingPercent: null,
    loadingMessage: '',
    me: null,
    lastError: ''
  }

  let pendingStart = null
  let startedAt = 0 // set on each start; cleared once the first QR is logged
  let pairBusy = false
  let phoneActive = false
  let stopping = false

  function startClient(restart = false) {
    if (stopping || pendingStart || pairBusy) return false
    phoneActive = false
    startedAt = Date.now()
    updateState({ phase: 'starting', status: restart ? 'Restarting WhatsApp…' : 'Starting WhatsApp…',
      qr: '', pairingCode: '', lastError: '' })
    pendingStart = Promise.resolve().then(async () => {
      if (restart) await client.destroy()
      else if (options.prepareProfile) options.prepareProfile()
      if (stopping) return
      try {
        await client.initialize()
      } catch (err) {
        // Never recycle a browser that has already entered pairing or connected.
        if (stopping || state.phase === 'ready') return
        if ((!startupTimedOut(err) && !storageFailure(err)) || state.phase !== 'starting') throw err
        updateState({ status: 'WhatsApp did not finish starting. Retrying once…' })
        await client.destroy()
        if (stopping) return
        updateState({ phase: 'starting', status: 'Retrying WhatsApp startup (2 of 2)…',
          lastError: '', loadingPercent: null, loadingMessage: '' })
        await client.initialize()
      }
    }).catch(err => {
      if (stopping || state.phase === 'ready') return
      updateState({ phase: 'auth_failure', status: 'WhatsApp startup failed',
        qr: '', pairingCode: '',
        lastError: storageFailure(err) ? 'WhatsApp storage failed to initialize. Restart and wait for a fresh QR code.' : startupTimedOut(err)
          ? 'WhatsApp Web did not finish loading. Click Restart or check the Render logs.'
          : String(err?.message || err || 'Could not initialize WhatsApp') })
      console.error('WhatsApp startup failed:', err?.name || 'Error', err?.message || err)
    }).finally(() => {
      pendingStart = null
      if (state.phase === 'qr') emitState().catch(() => {})
    })
    return true
  }

  async function shutdown() {
    if (stopping) return
    stopping = true
    server.close()
    for (const response of sseClients) response.end()
    if (options.privateTenant) {
      await client.destroy()
      if (pendingStart) {
        await pendingStart
        await client.destroy()
      }
      return
    }
    const timeout = setTimeout(() => process.exit(1), 20000)
    try {
      await client.destroy()
      if (pendingStart) {
        await pendingStart
        await client.destroy()
      }
      clearTimeout(timeout)
      process.exit(0)
    } catch (err) {
      console.error('WhatsApp shutdown failed:', err.message)
      process.exit(1)
    }
  }

  function updateState(patch) {
    if (patch.phase && patch.phase !== state.phase && process.env.RENDER === 'true') {
      console.log('WhatsApp phase:', patch.phase, 'Node RSS MiB:', Math.round(process.memoryUsage().rss / 1048576))
    }
    Object.assign(state, patch)
    emitState().catch(() => {})
  }

  async function buildStatusPayload() {
    const current = { ...state }
    let qrDataUrl = ''
    if (current.qr) {
      try {
        qrDataUrl = await QR.toDataURL(current.qr, { width: 512, margin: 4 })
      } catch {
        qrDataUrl = ''
      }
    }
    return {
      status: current.status,
      phase: current.phase,
      canPair: !pairBusy && !pendingStart && !stopping && ['qr', 'pairing'].includes(current.phase),
      qrDataUrl,
      pairingCode: current.pairingCode,
      loadingPercent: current.loadingPercent,
      loadingMessage: current.loadingMessage,
      me: current.me,
      lastError: current.lastError,
      config: store.getConfig(),
      history: store.getCampaignHistory()
    }
  }

  async function emitState() {
    const qr = state.qr
    const payload = await buildStatusPayload()
    if (state.qr === qr && state.phase === payload.phase) emit('state', payload)
  }

  client.on('qr', qr => {
    if (phoneActive || ['ready','authenticated'].includes(state.phase)) return
    if (!qr || /^(null|undefined)?,/.test(qr)) return
    if (startedAt) {
      console.log(`First QR code ready ${Math.round((Date.now() - startedAt) / 1000)}s after start`)
      startedAt = 0
    }
    updateState({
      status: 'Scan QR code with WhatsApp Linked Devices',
      phase: 'qr',
      qr,
      pairingCode: '',
      lastError: ''
    })
  })

  client.on('code', code => {
    if (!phoneActive || !code || !['qr','pairing'].includes(state.phase)) return
    updateState({
      status: 'Enter pairing code on your phone',
      phase: 'pairing',
      pairingCode: code,
      qr: ''
    })
  })

  client.on('loading_screen', (percent, message) => {
    // A late progress event must not replace the QR or pairing instructions.
    const linking = ['qr', 'pairing'].includes(state.phase)
    updateState({
      status: linking ? state.status : `Loading WhatsApp (${percent}%)…`,
      loadingPercent: Number(percent) || 0,
      loadingMessage: String(message || '')
    })
  })

  client.on('reconnecting', code => {
    phoneActive = false
    updateState({ phase: 'starting', qr: '', pairingCode: '', lastError: '', me: null,
      status: code === 515 ? 'Phone linked. Finishing setup…' : 'Reconnecting to WhatsApp…' })
  })
  client.on('storage_warning', () => emit('storage_warning', {}))
  client.on('history', () => emit('unread_count', {}))

  client.on('authenticated', () => {
    phoneActive = false
    updateState({
      status: 'Authenticated. Synchronising chats…',
      phase: 'authenticated',
      qr: '',
      pairingCode: '',
      lastError: ''
    })
  })

  client.on('ready', async () => {
    phoneActive = false
    const wid = widId(client.info?.wid)
    updateState({
      status: 'Ready',
      phase: 'ready',
      qr: '',
      pairingCode: '',
      loadingPercent: 100,
      loadingMessage: '',
      me: {
        id: wid,
        name: client.info?.pushname || 'Me',
        phone: client.info?.wid?.user || '',
        platform: client.info?.platform || '',
        avatar: ''
      }
    })
    if (!wid) return
    const avatar = await assistant.getAvatar(wid).catch(() => '')
    if (avatar && state.phase === 'ready' && state.me) updateState({ me: { ...state.me, avatar } })
  })

  client.on('auth_failure', msg => {
    phoneActive = false
    updateState({
      status: 'Login failed. Restart or rescan QR.',
      phase: 'auth_failure',
      qr: '', pairingCode: '',
      lastError: 'WhatsApp authentication failed. Restart and try a fresh QR code.'
    })
  })

  client.on('disconnected', reason => {
    phoneActive = false
    mcp.reset()
    updateState({
      status: 'Disconnected: ' + String(reason || 'unknown'),
      phase: 'disconnected',
      qr: '', pairingCode: '',
      me: null
    })
  })

  client.on('change_state', waState => {
    emit('wa_state', { state: waState })
  })

  client.on('message_create', async msg => {
    try {
      const serialized = await assistant.enrichMessage(msg)
      emit('message', serialized)
    } catch {
      emit('message', assistant.serializeMessage(msg))
    }
  })

  client.on('message_ack', (msg, ack) => {
    const id = msg?.id?._serialized || ''
    const chatId = msg?.id?.remote || (msg?.fromMe ? msg?.to : msg?.from) || ''
    if (id) {
      bulk.handleMessageAck(id, ack)
      emit('message_ack', { id, chatId, ack })
    }
  })

  client.on('message_edit', (msg, newBody) => {
    const id = msg?.id?._serialized || ''
    const chatId = msg?.id?.remote || (msg?.fromMe ? msg?.to : msg?.from) || ''
    if (id) emit('message_edit', { id, chatId, body: newBody })
  })

  client.on('message_revoke_everyone', msg => {
    const id = msg?.id?._serialized || ''
    const chatId = msg?.id?.remote || ''
    if (id) emit('message_revoke', { id, chatId })
  })

  client.on('message_revoke_me', msg => {
    const id = msg?.id?._serialized || ''
    const chatId = msg?.id?.remote || ''
    if (id) emit('message_revoke', { id, chatId })
  })

  client.on('message_reaction', reaction => {
    emit('message_reaction', {
      msgId: widId(reaction?.msgId),
      chatId: reaction?.msgId?.remote || '',
      reaction: reaction?.reaction || '',
      senderId: reaction?.senderId || ''
    })
  })

  client.on('unread_count', chat => {
    emit('unread_count', {
      chatId: chat?.id?._serialized || '',
      unreadCount: chat?.unreadCount || 0
    })
  })

  function signSessionToken(expiresAt) {
    const payload = String(expiresAt)
    const sig = crypto.createHmac('sha256', sessionSecret).update(payload).digest('hex')
    return `${payload}.${sig}`
  }

  function verifySessionToken(token) {
    if (!token || typeof token !== 'string') return false
    const parts = token.split('.')
    if (parts.length !== 2) return false
    const [expiresAtStr, sig] = parts
    const expiresAt = Number(expiresAtStr)
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false
    const expected = crypto.createHmac('sha256', sessionSecret).update(expiresAtStr).digest('hex')
    return timingSafeMatch(sig, expected)
  }

  function isRequestAuthenticated(req, url, cfg) {
    if (options.privateTenant) return true
    if (!appPassword) {
      if (cfg.apiToken && url.pathname.startsWith('/api/')) {
        const tokenHeader = req.headers['x-api-key'] || url.searchParams.get('token') || ''
        const proto = req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted ? 'https' : 'http'
        const sameOrigin = !req.headers.origin || req.headers.origin === `${proto}://${req.headers.host}`
        if (!sameOrigin && !timingSafeMatch(tokenHeader, cfg.apiToken)) return false
      }
      return true
    }

    const cookies = parseCookies(req.headers.cookie)
    if (verifySessionToken(cookies.wa_session)) return true

    const headerKey = req.headers['x-api-key'] || url.searchParams.get('token') || ''
    if (headerKey && (timingSafeMatch(headerKey, appPassword) || (cfg.apiToken && timingSafeMatch(headerKey, cfg.apiToken)))) {
      return true
    }
    return false
  }

  // Browsers attach Origin to cross-site requests. allowAnyEmbed only controls
  // framing; it never lets another site call the API.
  function originAllowed(req, cfg) {
    const origin = req.headers.origin
    if (options.privateTenant) return !origin || origin === options.privateTenant
    if (!origin || cfg.embedOrigins.includes(origin)) return true
    try { return new URL(origin).host === req.headers.host } catch { return false }
  }

  const loginFailures = new Map() // ip -> { count, until }

  function applyHeaders(req, res) {
    const cfg = store.getConfig()
    res.setHeader('Cache-Control', 'no-store')

    const frameAncestors = cfg.allowAnyEmbed
      ? '*'
      : ["'self'", ...cfg.embedOrigins].join(' ')

    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; frame-ancestors ${frameAncestors}; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob:; connect-src 'self' http: https:`
    )

    const origin = req.headers.origin
    if (origin) {
      if (originAllowed(req, cfg)) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        res.setHeader('Access-Control-Allow-Credentials', 'true')
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Local, X-API-Key')
      }
    }
  }

  function sendJson(res, statusCode, data, extraHeaders = {}) {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders })
    res.end(JSON.stringify(data))
  }

  function requireReady() {
    if (state.phase !== 'ready') throw Error('WhatsApp is not connected yet (' + state.status + ')')
  }

  let generation = 0
  const mcp = options.privateTenant ? { reset() { generation++ } } : require('./mcp').createMcp({
    origin: options.mcpOrigin || process.env.MCP_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL,
    password: appPassword,
    assistant,
    match: timingSafeMatch,
    account: () => state.phase === 'ready' ? state.me?.id : null
  })

  const server = http.createServer(async (req, res) => {
    let url
    try { url = new URL(req.url, 'http://localhost') }
    catch { return sendJson(res, 400, { error: 'Invalid URL' }) }
    const pathname = url.pathname
    try {
      if (!options.privateTenant && await mcp.handle(req, res, url) !== false) return
    } catch {
      if (!res.headersSent) return sendJson(res, 400, { error: 'Invalid MCP request' })
      return res.end()
    }
    applyHeaders(req, res)
    if (!originAllowed(req, store.getConfig())) return sendJson(res, 403, { error: 'Origin not allowed' })
    if (req.method === 'OPTIONS') return res.writeHead(204).end()

    try {
      // Static frontend routes
      if (req.method === 'GET' && pathname === '/') {
        const html = options.staticAssets?.html || loadAsset('index.html')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        return res.end(html)
      }
      if (req.method === 'GET' && pathname === '/public/styles.css') {
        const css = options.staticAssets?.css || loadAsset('public/styles.css')
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })
        return res.end(css)
      }
      if (req.method === 'GET' && pathname === '/public/app.js') {
        const js = options.staticAssets?.js || loadAsset('public/app.js')
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
        return res.end(js)
      }

      // Public health & auth endpoints
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, phase: state.phase, engine: client.engine || 'browser' })
      }

      const cfg = store.getConfig()
      if (req.method === 'GET' && pathname === '/api/auth/check') {
        return sendJson(res, 200, {
          authRequired: Boolean(appPassword),
          authenticated: isRequestAuthenticated(req, url, cfg)
        })
      }

      if (req.method === 'POST' && pathname === '/api/auth/login') {
        if (!appPassword) return sendJson(res, 200, { ok: true })
        const body = await readJsonBody(req)
        const ip = req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress
        const now = Date.now()
        let failed = loginFailures.get(ip)
        if (!failed || failed.until <= now) failed = { count: 0, until: now + 60000 }
        if (failed.count >= 6) return sendJson(res, 429, { error: 'Too many attempts. Try again in one minute.' })
        if (!timingSafeMatch(body.password || '', appPassword)) {
          failed.count++
          if (loginFailures.size >= 1000) loginFailures.clear()
          loginFailures.set(ip, failed)
          return sendJson(res, 401, { error: 'Incorrect password' })
        }
        const expiresAt = Date.now() + 7 * 24 * 3600 * 1000
        const token = signSessionToken(expiresAt)
        const isHttps = req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted
        const cookieFlags = isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax'
        const cookie = `wa_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Max-Age=604800; ${cookieFlags}`
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie })
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        const isHttps = req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted
        const cookieFlags = isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax'
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': `wa_session=; Path=/; HttpOnly; Max-Age=0; ${cookieFlags}` })
      }

      // Require authentication for all remaining /api/ routes
      if (pathname.startsWith('/api/') && !isRequestAuthenticated(req, url, cfg)) {
        return sendJson(res, 401, { error: 'Authentication required' })
      }

      // SSE Stream
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        })
        res.write(`event: state\ndata: ${JSON.stringify(await buildStatusPayload())}\n\n`)
        sseClients.add(res)
        const ping = setInterval(() => {
          try { res.write(': ping\n\n') } catch { clearInterval(ping) }
        }, 25000)
        req.on('close', () => {
          clearInterval(ping)
          sseClients.delete(res)
        })
        return
      }

      // Status & Auth
      if (req.method === 'GET' && pathname === '/api/status') {
        return sendJson(res, 200, await buildStatusPayload())
      }

      if (req.method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, store.getConfig())
      }

      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await readJsonBody(req)
        const updated = store.updateConfig(body)
        emitState().catch(() => {})
        return sendJson(res, 200, updated)
      }

      if (req.method === 'POST' && ['/api/pair-code', '/api/pair-cancel'].includes(pathname)) {
        const body = await readJsonBody(req)
        if (pendingStart || pairBusy || stopping || !['qr', 'pairing'].includes(state.phase)) {
          return sendJson(res, 409, { error: 'Wait for WhatsApp to finish loading and show a QR code.' })
        }
        const cancel = pathname === '/api/pair-cancel'
        const phone = String(body.phone || '').replace(/[ +()-]/g, '')
        if (!cancel && !/^[1-9]\d{7,14}$/.test(phone)) {
          return sendJson(res, 400, { error: 'Enter 8 to 15 digits including your country code.' })
        }
        if (cancel && !phoneActive) return sendJson(res, 200, { ok: true })
        // The website can receive codes through status/events. Keep the original
        // synchronous response for callers that do not request background pairing.
        const background = body.background === true
        if (background) sendJson(res, 202, { accepted: true })
        const reply = (status, data) => {
          if (!background) sendJson(res, status, data)
        }
        pairBusy = true
        let timer
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Pairing deadline exceeded')), 90000)
        })
        try {
          if (cancel) {
            phoneActive = false
            updateState({ phase: 'starting', qr: '', pairingCode: '', status: 'Getting a fresh QR code…' })
            await Promise.race([client.cancelPairingCode(), timeout])
            return reply(200, { ok: true })
          }
          phoneActive = true
          updateState({ phase: 'pairing', qr: '', pairingCode: '', status: 'Requesting a phone code…' })
          const code = await Promise.race([client.requestPairingCode(phone, true), timeout])
          if (!phoneActive || state.phase !== 'pairing') return reply(409, { error: 'Pairing state changed.' })
          if (!code) throw Error('Empty code')
          updateState({ pairingCode: code, status: 'Enter this code in WhatsApp on your phone.' })
          return reply(200, { code })
        } catch (err) {
          phoneActive = false
          if (background && ['starting', 'pairing'].includes(state.phase)) {
            emit('pair_error', { message: storageFailure(err)
              ? 'WhatsApp storage was not ready. Wait for a fresh QR code.'
              : 'Pairing failed. Wait for the new QR code before trying again.' })
          }
          if (['starting','pairing'].includes(state.phase)) {
            // The library starts a recurring phone-code timer even if the first request fails.
            // Dispose of that browser before resuming QR mode. Never remove LocalAuth data.
            pairBusy = false
            startClient(true)
          }
          const error = storageFailure(err) ? 'WhatsApp storage was not ready. Wait for the new QR code.' :
            'Could not switch pairing mode. Wait for a fresh QR code and try again.'
          return reply(503, { error })
        } finally {
          clearTimeout(timer)
          pairBusy = false
          if (['qr', 'pairing'].includes(state.phase)) emitState().catch(() => {})
        }
      }

      if (req.method === 'POST' && pathname === '/api/logout') {
        mcp.reset()
        try { await client.logout() }
        catch {
          if (client.vault) return sendJson(res, 503, { error: 'Logout incomplete. Check Atlas and Linked Devices, then retry.' })
        }
        updateState({ phase: 'disconnected', status: 'Logged out. Restart helper to link a new device.', me: null, qr: '' })
        return sendJson(res, 200, { ok: true })
      }

      if (req.method === 'POST' && pathname === '/api/restart') {
        if (!startClient(true)) return sendJson(res, 409, { error: 'WhatsApp is already starting or stopping.' })
        return sendJson(res, 200, { ok: true })
      }

      if (req.method === 'POST' && pathname === '/api/stop') {
        sendJson(res, 200, { ok: true })
        setTimeout(shutdown, 150)
        return
      }

      // Templates & Bulk History
      if (req.method === 'GET' && pathname === '/api/templates') {
        return sendJson(res, 200, store.getTemplates())
      }
      if (req.method === 'POST' && pathname === '/api/templates') {
        const body = await readJsonBody(req)
        return sendJson(res, 200, store.saveTemplate(body))
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/templates/')) {
        const id = decodeURIComponent(pathname.slice('/api/templates/'.length))
        return sendJson(res, 200, store.deleteTemplate(id))
      }

      if (req.method === 'GET' && pathname === '/api/bulk') {
        return sendJson(res, 200, { active: bulk.listCampaigns(), history: store.getCampaignHistory() })
      }

      // Ready-only WhatsApp operations below
      if (req.method === 'GET' && pathname === '/api/chats') {
        requireReady()
        const filter = url.searchParams.get('filter') || 'all'
        const search = url.searchParams.get('search') || ''
        return sendJson(res, 200, await assistant.getChats({ filter, search }))
      }

      if (req.method === 'GET' && pathname === '/api/avatar') {
        requireReady()
        const id = url.searchParams.get('id') || ''
        if (!id) return sendJson(res, 200, { url: '' })
        return sendJson(res, 200, { url: await assistant.getAvatar(id) })
      }

      if (req.method === 'GET' && pathname === '/api/contacts') {
        requireReady()
        return sendJson(res, 200, await assistant.getContacts())
      }

      if (req.method === 'POST' && pathname === '/api/contacts/resolve') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.resolveTarget(body.target))
      }

      if (req.method === 'POST' && pathname === '/api/contacts/validate') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.validateNumbers(body.phones, store.getConfig().defaultCountryCode))
      }

      if (req.method === 'POST' && pathname === '/api/groups') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.createGroup(body.title, body.participants))
      }

      if (req.method === 'GET' && pathname === '/api/search') {
        requireReady()
        const q = url.searchParams.get('q') || ''
        const chatId = url.searchParams.get('chatId') || ''
        return sendJson(res, 200, await assistant.searchMessages(q, chatId))
      }

      const chatMatch = pathname.match(/^\/api\/chats\/([^/]+)(?:\/([a-z-]+))?$/)
      if (chatMatch) {
        requireReady()
        const chatId = decodeURIComponent(chatMatch[1])
        const sub = chatMatch[2] || ''
        if (req.method === 'POST' && sub === 'older')
          return sendJson(res, 200, await assistant.requestOlder(chatId))
        if (req.method === 'GET' && sub === 'messages') {
          const limit = Number(url.searchParams.get('limit')) || 40
          return sendJson(res, 200, await assistant.getMessages(chatId, limit, url.searchParams.get('offset')))
        }
        if (req.method === 'GET' && sub === 'details') {
          return sendJson(res, 200, await assistant.getChatDetails(chatId))
        }
        if (req.method === 'POST' && sub === 'seen') {
          return sendJson(res, 200, await assistant.sendSeen(chatId))
        }
        if (req.method === 'POST' && sub === 'unread') {
          return sendJson(res, 200, await assistant.markUnread(chatId))
        }
        if (req.method === 'POST' && sub === 'pin') {
          const body = await readJsonBody(req)
          return sendJson(res, 200, await assistant.togglePin(chatId, body.pin !== false))
        }
        if (req.method === 'POST' && sub === 'archive') {
          const body = await readJsonBody(req)
          return sendJson(res, 200, await assistant.toggleArchive(chatId, body.archive !== false))
        }
        if (req.method === 'POST' && sub === 'mute') {
          const body = await readJsonBody(req)
          return sendJson(res, 200, await assistant.toggleMute(chatId, body.mute !== false, body.hours))
        }
        if (req.method === 'POST' && sub === 'clear') {
          return sendJson(res, 200, await assistant.clearChat(chatId))
        }
        if (req.method === 'DELETE' && sub === '') {
          return sendJson(res, 200, await assistant.deleteChat(chatId))
        }
        if (req.method === 'POST' && sub === 'typing') {
          const body = await readJsonBody(req)
          return sendJson(res, 200, await assistant.sendTyping(chatId, body.mode))
        }
      }

      if (req.method === 'POST' && pathname === '/api/messages/send') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.sendMessage(body))
      }
      if (req.method === 'POST' && pathname === '/api/messages/poll') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.sendPoll(body))
      }
      if (req.method === 'POST' && pathname === '/api/messages/location') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.sendLocation(body))
      }
      if (req.method === 'POST' && pathname === '/api/messages/react') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.reactMessage(body.messageId, body.reaction))
      }
      if (req.method === 'POST' && pathname === '/api/messages/edit') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.editMessage(body.messageId, body.text))
      }
      if (req.method === 'POST' && pathname === '/api/messages/delete') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.deleteMessage(body.messageId, body.everyone))
      }
      if (req.method === 'POST' && pathname === '/api/messages/star') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.starMessage(body.messageId, body.star !== false))
      }
      if (req.method === 'POST' && pathname === '/api/messages/pin') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.pinMessage(body.messageId, body.pin !== false, body.duration))
      }
      if (req.method === 'POST' && pathname === '/api/messages/forward') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, await assistant.forwardMessage(body.messageId, body.targetChatId))
      }

      const msgMatch = pathname.match(/^\/api\/messages\/([^/]+)\/(info|media)$/)
      if (req.method === 'GET' && msgMatch) {
        requireReady()
        const messageId = decodeURIComponent(msgMatch[1])
        const kind = msgMatch[2]
        if (kind === 'info') return sendJson(res, 200, await assistant.getMessageInfo(messageId))
        if (kind === 'media') return sendJson(res, 200, await assistant.downloadMedia(messageId))
      }

      if (req.method === 'POST' && pathname === '/api/bulk/start') {
        requireReady()
        const body = await readJsonBody(req)
        return sendJson(res, 200, bulk.startCampaign(body))
      }

      const bulkMatch = pathname.match(/^\/api\/bulk\/([^/]+)\/(pause|resume|cancel)$/)
      if (req.method === 'POST' && bulkMatch) {
        return sendJson(res, 200, bulk.controlCampaign(decodeURIComponent(bulkMatch[1]), bulkMatch[2]))
      }

      return sendJson(res, 404, { error: 'Not found' })
    } catch (err) {
      // Log the route group only: full paths contain phone numbers.
      console.error('Request failed:', req.method, pathname.split('/').slice(0, 3).join('/'), err?.message || err)
      return sendJson(res, 400, { error: err?.message || 'Request failed' })
    }
  })

  return {
    account: () => state.phase === 'ready' ? state.me?.id : null,
    revokeConnectors: () => mcp.reset(),
    get generation() { return generation },
    server,
    assistant,
    bulk,
    store,
    startClient,
    shutdown,
    setStateForTest: updateState,
    listen: () => new Promise(resolve => server.listen(port, host, resolve))
  }
}

if (require.main === module && process.env.AUTH_MODE === 'accounts') {
  require('./accounts').openAccounts(process.env).then(db => {
    const gateway = require('./multi-user').createGateway(process.env, db)
    process.once('SIGTERM', async () => {
      const deadline = setTimeout(() => process.exit(1), 25000)
      try {
        await gateway.shutdown()
        await db.close()
        clearTimeout(deadline)
        process.exit(0)
      } catch {
        console.error('Account shutdown could not finish pending writes')
        process.exit(1)
      }
    })
    gateway.listen(Number(process.env.PORT || 38761), process.env.HOST || '0.0.0.0')
  }).catch(() => {
    console.error('Unable to start account service. Check MongoDB and HTTPS origin settings.')
    process.exit(1)
  })
} else if (require.main === module) {
  const useSocket = (process.env.WA_ENGINE || (process.env.RENDER === 'true' ? 'socket' : 'browser')) === 'socket'
  const WAWebJS = useSocket ? require('./socket-client') : require('whatsapp-web.js')
  const { Client, LocalAuth } = WAWebJS
  if (process.env.RENDER === 'true' && !process.env.APP_PASSWORD?.trim()) {
    throw Error('Set APP_PASSWORD before linking WhatsApp on Render')
  }
  console.log('WhatsApp connection mode:', useSocket ? 'socket' : 'browser')
  const port = Number(process.env.PORT || 38761)
  const host = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1')
  const profilePath = process.env.DATA_DIR
    ? path.join(process.env.DATA_DIR, 'profile')
    : path.join(process.env.LOCALAPPDATA || __dirname, 'PersonalWA', 'profile')

  const puppeteerOpts = {
    headless: true,
    timeout: AUTH_TIMEOUT_MS,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  }
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    puppeteerOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH
  }

  const client = useSocket ? new WAWebJS.SocketClient(profilePath) : new Client({
    webVersionCache: { type: 'none' },
    // The library's default claims Chrome 101 (2022). Current WhatsApp Web can
    // stall or refuse such an old browser, so identify as a current Chrome.
    userAgent: process.env.WA_USER_AGENT ||
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    authTimeoutMs: AUTH_TIMEOUT_MS,
    authStrategy: new LocalAuth({ dataPath: profilePath }),
    puppeteer: puppeteerOpts
  })

  function prepareProfile() {
    if (useSocket) return
    if (process.platform !== 'linux' || process.env.RENDER !== 'true' || !process.env.DATA_DIR) return
    const { recoverRenderLock } = require('./profile-lock')
    if (recoverRenderLock(path.resolve(profilePath, 'session'))) {
      console.log('Removed stale Chromium profile lock from a previous deployment')
    }
  }

  const app = createAppServer({ client, WAWebJS, host, port, prepareProfile })
  process.once('SIGTERM', app.shutdown)
  process.once('SIGINT', app.shutdown)
  app.listen().then(() => {
    console.log(`WhatsApp Helper running at http://${host}:${port}/`)
    app.startClient()
  })
}

module.exports = { createAppServer }
