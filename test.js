const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const EventEmitter = require('node:events')

const { createStore } = require('./store')
const { createAssistant, normalizePhoneDigits, interpolateTemplate } = require('./core')
const { createBulkManager } = require('./bulk')
const { createAppServer } = require('./server')

class MockMessageMedia {
  constructor(mimetype, data, filename, filesize) {
    this.mimetype = mimetype
    this.data = data
    this.filename = filename
    this.filesize = filesize
  }
}

function makeMockClient() {
  const client = new EventEmitter()
  const sentCalls = []
  let seq = 1

  client.info = {
    pushname: 'Test User',
    wid: { user: '919999999999', _serialized: '919999999999@c.us' },
    platform: 'android'
  }

  const msgA = {
    id: { _serialized: 'true_911111111111@c.us_M1', remote: '911111111111@c.us', fromMe: true, id: 'M1' },
    from: '919999999999@c.us',
    to: '911111111111@c.us',
    fromMe: true,
    body: 'Hello Alice',
    type: 'chat',
    timestamp: 1700000100,
    ack: 3,
    hasMedia: false,
    hasQuotedMsg: false,
    hasReaction: false,
    getInfo: async () => ({
      delivery: [{ id: { _serialized: '911111111111@c.us' }, t: 1700000101 }],
      read: [{ id: { _serialized: '911111111111@c.us' }, t: 1700000105 }],
      played: [],
      deliveryRemaining: 0,
      readRemaining: 0,
      playedRemaining: 0
    }),
    react: async () => {},
    edit: async text => ({ ...msgA, body: text, latestEditSenderTimestampMs: Date.now() }),
    delete: async () => {},
    star: async () => {},
    unstar: async () => {},
    pin: async () => true,
    unpin: async () => true,
    forward: async () => {}
  }

  client.getNumberId = async digits => {
    if (digits.endsWith('0000')) return null
    return { _serialized: digits + '@c.us' }
  }

  client.getChats = async () => [
    {
      id: { user: '911111111111', _serialized: '911111111111@c.us' },
      name: 'Alice',
      isGroup: false,
      unreadCount: 2,
      timestamp: 1700000100,
      pinned: false,
      archived: false,
      isMuted: false,
      lastMessage: msgA
    },
    {
      id: { user: '120363000001', _serialized: '120363000001@g.us' },
      name: 'Team Group',
      isGroup: true,
      unreadCount: 0,
      timestamp: 1700000200,
      pinned: true,
      archived: false,
      isMuted: false,
      lastMessage: null
    }
  ]

  client.getChatById = async id => ({
    id: { user: id.split('@')[0], _serialized: id },
    name: id === '911111111111@c.us' ? 'Alice' : 'Chat',
    isGroup: id.endsWith('@g.us'),
    unreadCount: 0,
    timestamp: 1700000100,
    pinned: false,
    archived: false,
    isMuted: false,
    fetchMessages: async () => [msgA],
    clearMessages: async () => true,
    delete: async () => true,
    sendStateTyping: async () => {},
    sendStateRecording: async () => {},
    clearState: async () => {}
  })

  client.getMessageById = async id => (id === msgA.id._serialized ? msgA : null)
  client.getProfilePicUrl = async () => ''
  client.sendSeen = async () => true
  client.sendMessage = async (targetId, content, options) => {
    const id = 'true_' + targetId + '_MSG' + seq++
    sentCalls.push({ targetId, content, options, id })
    return {
      id: { _serialized: id, remote: targetId, fromMe: true, id },
      from: client.info.wid._serialized,
      to: targetId,
      fromMe: true,
      body: typeof content === 'string' ? content : (options?.caption || ''),
      type: typeof content === 'string' ? 'chat' : 'document',
      timestamp: Math.floor(Date.now() / 1000),
      ack: 1,
      hasMedia: typeof content !== 'string'
    }
  }

  return { client, sentCalls }
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-helper-test-'))

  try {
    // 1. Store tests
    if (process.platform === 'linux') {
      const { recoverRenderLock } = require('./profile-lock')
      const session = path.join(tmpDir, 'session')
      const proc = path.join(tmpDir, 'proc')
      fs.mkdirSync(session)
      fs.mkdirSync(path.join(proc, '42'), { recursive: true })
      const lock = path.join(session, 'SingletonLock')
      const socket = path.join(session, 'SingletonSocket')
      const cmd = path.join(proc, '42', 'cmdline')
      fs.writeFileSync(path.join(session, 'Preferences'), 'preserved')
      fs.symlinkSync('previous-container-42', lock)
      fs.writeFileSync(cmd, 'chromium\0--user-data-dir=' + session + '\0')
      assert.equal(recoverRenderLock(session, proc), false)
      fs.writeFileSync(cmd, 'node')
      fs.writeFileSync(socket, 'busy')
      assert.equal(recoverRenderLock(session, proc), false)
      fs.unlinkSync(socket)
      assert.equal(recoverRenderLock(session, proc), true)
      assert.equal(recoverRenderLock(session, proc), false)
      assert.equal(fs.readFileSync(path.join(session, 'Preferences'), 'utf8'), 'preserved')
      fs.symlinkSync(os.hostname() + '-42', lock)
      assert.equal(recoverRenderLock(session, proc), false)
    }
    const store = createStore(tmpDir)
    assert.equal(store.getConfig().allowAnyEmbed, false)
    const updatedCfg = store.updateConfig({ defaultCountryCode: '+91', allowAnyEmbed: false, embedOrigins: ['https://mysite.com'] })
    assert.equal(updatedCfg.defaultCountryCode, '91')
    assert.equal(updatedCfg.allowAnyEmbed, false)
    assert.deepEqual(updatedCfg.embedOrigins, ['https://mysite.com'])

    const tpl = store.saveTemplate({ name: 'Promo', text: 'Hi {{name}}, code {{code}}' })
    assert.equal(store.getTemplates().some(t => t.id === tpl.id), true)
    store.deleteTemplate(tpl.id)
    assert.equal(store.getTemplates().some(t => t.id === tpl.id), false)

    // 2. Core helpers & assistant tests
    assert.equal(normalizePhoneDigits('+91 98765-43210'), '919876543210')
    assert.equal(normalizePhoneDigits('9876543210', '91'), '919876543210')
    assert.equal(interpolateTemplate('Hi {{Name}}, order #{{order_id}}', { name: 'Ravi', order_id: 42 }), 'Hi Ravi, order #42')

    const { client, sentCalls } = makeMockClient()
    const assistant = createAssistant(client, { store, WAWebJS: { MessageMedia: MockMessageMedia } })

    const chats = await assistant.getChats({ filter: 'all' })
    assert.equal(chats.length, 2)
    assert.equal(chats[0].id, '120363000001@g.us') // pinned group first

    const unreadChats = await assistant.getChats({ filter: 'unread' })
    assert.equal(unreadChats.length, 1)
    assert.equal(unreadChats[0].id, '911111111111@c.us')

    const info = await assistant.getMessageInfo('true_911111111111@c.us_M1')
    assert.equal(info.ack, 3)
    assert.equal(info.read.length, 1)

    const sent = await assistant.sendMessage({ chatId: '9876543210', text: 'Test msg' })
    assert.equal(sent.chatId, '919876543210@c.us')
    assert.equal(sent.ack, 1)

    const sentMedia = await assistant.sendMessage({
      chatId: '911111111111@c.us',
      text: 'Pic',
      media: { mimetype: 'image/png', data: 'data:image/png;base64,AAAA', filename: 'a.png' }
    })
    assert.equal(sentMedia.hasMedia, true)
    assert.equal(sentCalls.length, 2)

    // 3. Bulk manager & live Blue Ticks tests
    const events = []
    const bulk = createBulkManager(client, assistant, {
      store,
      emit: (ev, data) => events.push({ ev, data }),
      sleep: async () => {}
    })

    const started = bulk.startCampaign({
      name: 'Test Bulk',
      template: 'Hello {{name}} ({{tier}})',
      minDelaySec: 0,
      maxDelaySec: 0,
      recipients: [
        { phone: '9876543211', name: 'One', vars: { tier: 'Gold' } },
        { phone: '9876540000', name: 'Bad', vars: { tier: 'Silver' } }
      ]
    })
    assert.equal(started.counts.total, 2)

    await new Promise(r => setTimeout(r, 30))
    const done = bulk.getCampaign(started.id)
    assert.equal(done.state, 'completed')
    assert.equal(done.counts.sent, 1)
    assert.equal(done.counts.failed, 1)
    assert.equal(done.counts.read, 0)

    const firstMsgId = done.items[0].messageId
    assert.equal(bulk.handleMessageAck(firstMsgId, 3), true)
    assert.equal(bulk.getCampaign(started.id).counts.read, 1)

    // 4. Server HTTP + Embed + Blue Tick ACK tests
    store.updateConfig({ allowAnyEmbed: true })
    const app = createAppServer({
      client,
      store,
      WAWebJS: { MessageMedia: MockMessageMedia },
      port: 0,
      sleep: async () => {}
    })
    await app.listen()
    const addr = app.server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      const homeRes = await fetch(baseUrl + '/')
      assert.equal(homeRes.status, 200)
      const csp = homeRes.headers.get('content-security-policy') || ''
      assert.equal(csp.includes('frame-ancestors *'), true)

      const cssRes = await fetch(baseUrl + '/public/styles.css')
      assert.equal(cssRes.status, 200)
      const jsRes = await fetch(baseUrl + '/public/app.js')
      assert.equal(jsRes.status, 200)

      let release, starts = 0, closes = 0
      client.initialize = () => new Promise(resolve => { starts++; release = resolve })
      client.destroy = async () => { closes++ }
      assert.equal(app.startClient(), true)
      const restart = () => fetch(baseUrl + '/api/restart', { method: 'POST' })
      assert.equal((await restart()).status, 409)
      release()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal((await restart()).status, 200)
      assert.equal((await restart()).status, 409)
      assert.equal(starts, 2)
      assert.equal(closes, 1)
      release()

      await new Promise(resolve => setImmediate(resolve))
      const lifecycle = []
      client.destroy = async () => { lifecycle.push('close') }
      client.initialize = async () => {
        lifecycle.push('start')
        if (lifecycle.length === 2) throw Error('Waiting failed: 30000ms exceeded')
        client.emit('qr', 'test-qr')
      }
      assert.equal(app.startClient(true), true)
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(lifecycle, ['close', 'start', 'close', 'start'])
      const status = async () => (await fetch(baseUrl + '/api/status')).json()
      assert.equal((await status()).phase, 'qr')
      assert.equal((await status()).lastError, '')

      const pair = (path, phone = '919999999999') => fetch(baseUrl + '/api/' + path, {
        method: 'POST', body: JSON.stringify({ phone })
      })
      client.requestPairingCode = async () => { client.emit('code', 'TESTCODE'); return 'TESTCODE' }
      client.cancelPairingCode = async () => { client.emit('qr', 'new-qr') }
      assert.equal((await pair('pair-code','bad')).status, 400)
      assert.equal((await pair('pair-code')).status, 200)
      client.emit('qr', 'delayed-qr')
      assert.equal((await status()).pairingCode, 'TESTCODE')
      assert.equal((await status()).qrDataUrl, '')
      assert.equal((await pair('pair-cancel')).status, 200)
      client.emit('code', 'OLD-CODE')
      assert.equal((await status()).phase, 'qr')
      assert.ok((await status()).qrDataUrl.startsWith('data:image/png'))
      assert.equal((await status()).pairingCode, '')
      let finishPair
      client.requestPairingCode = () => new Promise(resolve => { finishPair = resolve })
      const accepted = await fetch(baseUrl + '/api/pair-code', {
        method: 'POST', body: JSON.stringify({ phone: '919999999999', background: true }),
        signal: AbortSignal.timeout(2000)
      })
      assert.equal(accepted.status, 202)
      assert.deepEqual(await accepted.json(), { accepted: true })
      assert.equal((await status()).canPair, false)
      assert.equal((await pair('pair-code')).status, 409)
      finishPair('TESTCODE')
      await new Promise(resolve => setImmediate(resolve))
      assert.equal((await status()).pairingCode, 'TESTCODE')
      assert.equal((await status()).canPair, true)
      assert.equal((await pair('pair-cancel')).status, 200)
      client.requestPairingCode = async () => { throw Error('Invariant Violation: Minified invariant #56367 getStorage') }
      const failed = await pair('pair-code')
      assert.equal(failed.status, 503)
      assert.doesNotMatch(await failed.text(), /56367/)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal((await status()).phase, 'qr')

      let attempts = 0
      client.initialize = async () => { attempts++; throw 'auth timeout' }
      assert.equal(app.startClient(true), true)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(attempts, 2)
      assert.equal((await status()).phase, 'auth_failure')
      assert.equal((await pair('pair-code')).status, 409)
      assert.match((await status()).lastError, /Restart/)
      client.initialize = async () => { client.emit('authenticated') }
      assert.equal(app.startClient(true), true)
      await new Promise(resolve => setImmediate(resolve))

      // Before ready, /api/chats returns 400
      const notReadyRes = await fetch(baseUrl + '/api/chats')
      assert.equal(notReadyRes.status, 400)

      // Emit ready
      client.emit('ready')
      await new Promise(r => setTimeout(r, 20))

      const chatsRes = await fetch(baseUrl + '/api/chats')
      assert.equal(chatsRes.status, 200)
      const chatRows = await chatsRes.json()
      assert.equal(chatRows.length, 2)

      const bulkRes = await fetch(baseUrl + '/api/bulk/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'HTTP Bulk',
          template: 'Hi {{name}}',
          minDelaySec: 0,
          maxDelaySec: 0,
          recipients: [{ phone: '9876543212', name: 'HTTP User' }]
        })
      })
      assert.equal(bulkRes.status, 200)
      const camp = await bulkRes.json()
      await new Promise(r => setTimeout(r, 30))

      const bulkState = await (await fetch(baseUrl + '/api/bulk')).json()
      const latestCamp = bulkState.active.find(c => c.id === camp.id)
      const sentId = latestCamp.items[0].messageId
      client.emit('message_ack', { id: { _serialized: sentId, remote: '919876543212@c.us' } }, 3)

      const afterAck = await (await fetch(baseUrl + '/api/bulk')).json()
      const updatedCamp = afterAck.active.find(c => c.id === camp.id)
      assert.equal(updatedCamp.counts.read, 1)
    } finally {
      app.server.close()
    }

    // 5. Password protection tests for live public hosting
    const securedApp = createAppServer({
      client,
      store,
      WAWebJS: { MessageMedia: MockMessageMedia },
      port: 0,
      appPassword: 'secret-live-password',
      sleep: async () => {}
    })
    await securedApp.listen()
    const secBase = `http://127.0.0.1:${securedApp.server.address().port}`
    try {
      const health = await (await fetch(secBase + '/api/health')).json()
      assert.equal(health.ok, true)

      const unauthCheck = await (await fetch(secBase + '/api/auth/check')).json()
      assert.equal(unauthCheck.authRequired, true)
      assert.equal(unauthCheck.authenticated, false)

      const blockedRes = await fetch(secBase + '/api/status')
      assert.equal(blockedRes.status, 401)

      const badLogin = await fetch(secBase + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' })
      })
      assert.equal(badLogin.status, 401)

      const goodLogin = await fetch(secBase + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'secret-live-password' })
      })
      assert.equal(goodLogin.status, 200)
      const setCookie = goodLogin.headers.get('set-cookie') || ''
      const cookiePair = setCookie.split(';')[0]
      assert.equal(cookiePair.startsWith('wa_session='), true)

      const authedStatus = await fetch(secBase + '/api/status', {
        headers: { Cookie: cookiePair }
      })
      assert.equal(authedStatus.status, 200)

      // Another website must not be able to use a logged-in session
      const crossSite = await fetch(secBase + '/api/config', {
        method: 'POST',
        headers: { Cookie: cookiePair, Origin: 'https://evil.example', 'Content-Type': 'text/plain' },
        body: '{"theme":"dark"}'
      })
      assert.equal(crossSite.status, 403)
      const sameSite = await fetch(secBase + '/api/status', { headers: { Cookie: cookiePair, Origin: secBase } })
      assert.equal(sameSite.status, 200)

      const attempts = []
      for (let i = 0; i < 7; i++) {
        attempts.push((await fetch(secBase + '/api/auth/login', { method: 'POST', body: '{"password":"wrong"}' })).status)
      }
      assert.equal(attempts.at(-1), 429)
    } finally {
      securedApp.server.close()
    }

    // Blank delay boxes use the defaults; a blank CSV name falls back to the number
    const texts = []
    const paced = createBulkManager(client, { sendMessage: async m => { texts.push(m.text); return { id: 'x' } } }, { sleep: async () => {} })
    const run = paced.startCampaign({ template: 'Hi {{name}}', minDelaySec: '', maxDelaySec: '', batchPauseSec: '',
      recipients: [{ target: '919876543210', name: '919876543210', vars: { name: '' } }] })
    assert.deepEqual([run.minDelayMs, run.maxDelayMs, run.batchPauseMs], [4000, 8000, 30000])
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(texts, ['Hi 919876543210'])

    // Newer WhatsApp Web IDs use $1 instead of _serialized
    const newStyle = { getNumberId: async () => ({ $1: '919876543210@c.us' }) }
    assert.equal(await require('./core').resolveChatTarget(newStyle, '919876543210'), '919876543210@c.us')

    // One broken chat must not empty the whole list
    const flaky = {
      getChats: async () => { throw Error('r: r') },
      pupPage: { evaluate: async () => [{ id: { $1: '919876543210@c.us', user: '919876543210' }, formattedTitle: 'Ravi', isGroup: false }] }
    }
    const recovered = await require('./core').createAssistant(flaky).getChats()
    assert.equal(recovered[0].id, '919876543210@c.us')
    assert.equal(recovered[0].name, 'Ravi')

    console.log('All WhatsApp Helper tests passed!')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

runTests().catch(err => {
  console.error(err)
  process.exitCode = 1
})
