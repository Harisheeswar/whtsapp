const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const adapter = require('./socket-client')
const { createAssistant } = require('./core')
const { createAppServer } = require('./server')
async function test() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-engine-'))
  const b = await import('@whiskeysockets/baileys')
  let sock,
    sent = 0
  const api = {
    ...b,
    default: (opts) => {
      assert.equal(opts.syncFullHistory, true)
      assert.equal(opts.shouldSyncHistoryMessage({ syncType: b.proto.HistorySync.HistorySyncType.FULL }), true)
      sock = {
        ev: new EventEmitter(),
        end: async () => {},
        requestPairingCode: async () => 'TESTCODE',
        profilePictureUrl: async () => '',
        sendMessage: async (jid, content) => {
          sent++
          return {
            key: { id: 'sent', remoteJid: jid, fromMe: true },
            message: { conversation: content.text },
            messageTimestamp: 101,
          }
        },
      }
      return sock
    },
  }
  const client = new adapter.SocketClient(dir, api)
  const app = createAppServer({
    client,
    WAWebJS: adapter,
    port: 0,
    host: '127.0.0.1',
    dataDir: dir,
    appPassword: '',
  })
  await app.listen()
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/'
  const status = async () => (await fetch(base + 'status')).json()
  try {
    await client.initialize()
    sock.ev.emit('connection.update', { qr: 'test-qr' })
    assert.equal((await status()).phase, 'qr')
    const pair = await fetch(base + 'pair-code', {
      method: 'POST',
      body: JSON.stringify({ background: true, phone: '919999999999' }),
    })
    assert.equal(pair.status, 202)
    assert.equal((await status()).pairingCode, 'TESTCODE')
    const old = sock
    await fetch(base + 'pair-cancel', { method: 'POST', body: '{}' })
    old.ev.emit('connection.update', { qr: 'old' })
    assert.equal((await status()).phase, 'starting')
    sock.ev.emit('connection.update', { qr: 'new' })
    sock.ev.emit('connection.update', { isNewLogin: true })
    assert.equal((await status()).phase, 'authenticated')
    sock.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 515 } } },
    })
    const previous = sock
    for (let i = 0; i < 50 && sock === previous; i++)
      await new Promise((r) => setTimeout(r, 50))
    assert.notEqual(sock, previous)
    sock.user = { id: '123:1@s.whatsapp.net', name: 'Tester' }
    sock.ev.emit('connection.update', { connection: 'open' })
    assert.equal((await status()).phase, 'ready')
    const jid = '987654321@s.whatsapp.net',
      chatId = '987654321@c.us'
    sock.ev.emit('messaging-history.set', {
      chats: [{ id: jid, unreadCount: 2 }],
      contacts: [{ id: jid, name: 'Test' }],
      messages: [
        {
          key: { remoteJid: jid, id: 'first' },
          messageTimestamp: 100,
          message: { conversation: 'Hello' },
        },
      ],
    })
    const a = createAssistant(client, { WAWebJS: adapter })
    assert.equal((await a.getChats({ filter: 'unread' }))[0].name, 'Test')
    assert.equal((await a.getMessages(chatId))[0].body, 'Hello')
    assert.equal((await a.getContacts())[0].id, chatId)
    assert.equal((await a.sendMessage({ chatId, text: 'OK' })).body, 'OK')
    assert.equal(sent, 1)
    sock.ev.emit('chats.upsert', [{ id: '12345@g.us', archived: true }])
    assert.equal((await a.getChats()).length, 2)
    assert.equal((await a.getChats({ filter: 'active' })).length, 1)
    assert.equal((await a.getMessages(chatId, 1, 1))[0].body, 'Hello')
    assert.equal((await a.searchMessages('Hello', chatId)).length, 1)
    const lid = '123456789012345@lid'
    const byId = async id => (await a.getChats()).find(c => c.id === id)
    sock.ev.emit('messaging-history.set', {
      chats: [{ id: lid, name: '123456789012345' }],
      contacts: [{ id: lid }],
      messages: [{ key: { remoteJid: lid, id: 'lid1' }, pushName: 'Nickname',
        messageTimestamp: 20, message: { conversation: 'Not the contact name' } }],
    })
    assert.equal((await byId(lid)).name, 'Nickname')
    sock.ev.emit('lid-mapping.update', { lid, pn: jid })
    assert.equal((await byId(lid)).name, 'Test')
    assert.equal((await byId(lid)).user, '987654321')
    sock.ev.emit('contacts.update', [{ id: jid, name: 'Saved name' }])
    sock.ev.emit('contacts.update', [{ id: jid, notify: 'Profile' }])
    sock.ev.emit('messaging-history.set', {
      lidPnMappings: [{ lid, pn: jid }],
      contacts: [{ id: lid, name: 'Old history' }],
    })
    assert.equal((await byId(lid)).name, 'Saved name')
    assert.equal((await client.getChatById(lid)).name, 'Saved name')
    assert.equal((await client.getContactById(lid)).name, 'Saved name')
    assert.equal((await byId(lid)).id, lid)
    for (let i = 0; i < 6000; i++)
      client.remember({
        key: { remoteJid: jid, id: String(i) },
        message: { conversation: 'x'.repeat(3000) },
        messageTimestamp: 102 + i,
      })
    sock.ev.emit('messaging-history.set', {
      messages: Array.from({ length: 6001 }, (_, i) => ({
        key: { remoteJid: jid, id: 'older-' + i },
        messageTimestamp: 100 - (i % 100),
        message: { conversation: 'old' },
      })),
    })
    assert.equal((await a.getMessages(chatId, 1))[0].timestamp, 6101)
    assert.equal((await a.getMessages(chatId, 1, 6005))[0].body, 'old')
    const group = '12345678@g.us'
    const batch = ts => sock.ev.emit('messaging-history.set', { messages: [
      {key: {remoteJid: group, id: 'group-' + ts}, messageTimestamp: ts, message: {conversation: 'past'}},
    ] })
    const calls = []
    sock.fetchMessageHistory = async (count, key, time) => calls.push([count, key.remoteJid, time])
    batch(1800000000)
    await a.requestOlder(group)
    batch(1700000000)
    await new Promise(resolve => setTimeout(resolve, 5100))
    assert.deepEqual(calls, [[50, group, 1800000000000], [50, group, 1700000000000]])
    let requested
    sock.fetchMessageHistory = async (...args) => { requested = args }
    assert.equal((await a.requestOlder(chatId)).status, 'requested')
    assert.equal(requested[2], 1000)
    assert.equal((await a.requestOlder(chatId)).status, 'waiting')
    sock.ev.emit('messages.upsert', { type: 'append', messages: [
      {key: {remoteJid: jid, id: 'older-0'}, messageTimestamp: 100, message: {conversation: 'duplicate'}},
    ] })
    assert.equal((await a.requestOlder(chatId)).status, 'waiting')
    const midnight = Date.parse('2026-07-01T00:00:00+05:30') / 1000
    for (const delta of [-1, 0, 86399, 86400]) {
      client.remember({ key: {remoteJid: jid, id: 'day' + delta},
        messageTimestamp: midnight + delta, message: {conversation: 'test'} })
    }
    const day = await a.readDay(chatId, '2026-07-01', 1)
    assert.equal(day.nextOffset, 1)
    assert.equal(day.messages[0].timestamp, midnight + 86399)
    assert.equal((await a.readDay(chatId, '2026-07-01', 1, 1)).messages[0].timestamp, midnight)
    assert.ok(client.rows.size <= 5000 && client.bytes <= 12 * 1024 * 1024)
    sock.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    })
    assert.equal((await status()).phase, 'disconnected')
    assert.equal(client.rows.size, 0)
    console.log(
      'Socket adapter tests passed. Peak RSS MiB:',
      Math.round(process.resourceUsage().maxRSS / 1024),
    )
  } finally {
    await client.destroy()
    app.server.close()
    await fs.rm(dir, { force: true, recursive: true })
  }
}
test().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
