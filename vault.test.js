'use strict'
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { EventEmitter, once } = require('node:events')
const { openVaults } = require('./vault')
const { SocketClient } = require('./socket-client')

async function test() {
  const lib = await import('@whiskeysockets/baileys')
  const docs = new Map()
  const match = (r, q) => Object.entries(q).every(([k, v]) =>
    v instanceof RegExp ? v.test(r[k]) : v.$in ? v.$in.includes(r[k]) : v === r[k])
  const db = {
    find(q) {
      const rows = [...docs.values()].filter(r => match(r, q))
      rows.batchSize = () => rows
      return rows
    },
    async findOne(q) { return this.find(q)[0] },
    async deleteMany(q) { for (const row of this.find(q)) docs.delete(row._id) },
    async bulkWrite(ops) {
      if (this.fail) throw Error('offline')
      for (const op of ops) {
        if (op.deleteOne) docs.delete(op.deleteOne.filter._id)
        else docs.set(op.replaceOne.filter._id, op.replaceOne.replacement)
      }
    },
  }
  const secret = randomBytes(32).toString('hex')
  assert.throws(() => openVaults(db, 'weak'))
  const vaultFor = openVaults(db, secret)
  const a = vaultFor('a'), b = vaultFor('b')
  const auth = await a.auth(lib)
  const phone = '12121212@s.whatsapp.net'
  auth.state.creds.me = { id: phone }
  auth.state.creds.account = { test: true }
  await auth.saveCreds()
  const key = randomBytes(32)
  await auth.state.keys.set({ session: { privateId: key } })
  const restored = await vaultFor('a').auth(lib)
  assert.deepEqual((await restored.state.keys.get('session', ['privateId'])).privateId, key)
  assert.equal((await b.auth(lib)).state.creds.me, undefined)
  await assert.rejects(openVaults(db, randomBytes(32).toString('hex'))('a').auth(lib))
  const group = '12345@g.us'
  const mock = { ...lib, default: () => ({ user: { id: phone }, ev: new EventEmitter(), end() {} }) }
  const start = async owner => {
    const client = new SocketClient('.', mock, vaultFor(owner))
    await client.initialize()
    const ready = once(client, 'ready')
    client.sock.ev.emit('connection.update', { connection: 'open' })
    await ready
    return client
  }
  const client = await start('a')
  const row = { key: { remoteJid: group, id: 'row1' }, messageTimestamp: 1700000000,
    message: { conversation: 'confidential message' } }
  client.remember(row)
  db.fail = true
  await assert.rejects(client.vault.flush())
  db.fail = false
  await client.destroy()
  const dump = JSON.stringify([...docs.values()])
  for (const privateData of [phone, group, 'confidential message', 'privateId'])
    assert.equal(dump.includes(privateData), false)
  const other = await start('b')
  assert.equal(other.history.oldest(group), undefined)
  const second = await start('a')
  assert.equal(second.history.oldest(group).message.conversation, 'confidential message')
  second.sock.ev.emit('messages.delete', {keys: [row.key]})
  await second.destroy()
  const third = await start('a')
  assert.equal(third.history.oldest(group), undefined)
  other.remember(row)
  await other.destroy()
  third.sock.ev.emit('connection.update', {connection:'close', lastDisconnect:{error:{output:{statusCode:401}}}})
  await third.pendingSave
  assert.equal(db.find({owner:a.owner}).length, 0)
  assert.equal(db.find({owner:b.owner}).length, 1)
  console.log('Encrypted device and history restart tests passed')
}
test().catch(err => { console.error(err); process.exitCode = 1 })
