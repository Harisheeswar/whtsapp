'use strict'
const crypto = require('node:crypto')
const { serialize, deserialize } = require('node:v8')

function openVaults(collection, secret) {
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw Error('Invalid WA_STORAGE_KEY')
  const master = Buffer.from(secret, 'hex')
  return account => new Vault(collection, master, account)
}

class Vault {
  constructor(collection, master, account) {
    this.db = collection
    this.key = crypto.hkdfSync('sha256', master, account, 'wa-storage-v1', 32)
    this.owner = crypto.createHash('sha256').update('wa-owner:' + account).digest('hex')
    this.tail = Promise.resolve()
    this.dirty = new Map()
  }
  tag(...parts) {
    return crypto.createHmac('sha256', this.key).update(JSON.stringify(parts)).digest('hex')
  }
  seal(kind, id, data) {
    const _id = this.tag(kind, id)
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(_id))
    const body = Buffer.concat([cipher.update(serialize({ id, data })), cipher.final()])
    return { _id, owner: this.owner, kind,
      blob: Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64') }
  }
  open(kind, doc) {
    const bytes = Buffer.from(doc.blob, 'base64')
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(doc._id))
    decipher.setAuthTag(bytes.subarray(12, 28))
    const record = deserialize(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]))
    if (doc.owner !== this.owner || doc._id !== this.tag(kind, record.id)) throw Error('Invalid record')
    return record
  }
  write(fn) {
    const result = this.tail.then(fn)
    this.tail = result.catch(() => {})
    return result
  }
  op(kind, id, data) {
    const filter = { owner: this.owner, _id: this.tag(kind, id) }
    if (data == null) return { deleteOne: { filter } }
    return { replaceOne: { filter, replacement: this.seal(kind, id, data), upsert: true } }
  }
  async auth(lib) {
    await this.tail
    const db = this.db, owner = this.owner
    const doc = await db.findOne({ owner, kind: 'device' })
    const encode = value => JSON.stringify(value, lib.BufferJSON.replacer)
    const decode = (kind, row) => {
      const { id, data } = this.open(kind, row)
      let value = JSON.parse(data, lib.BufferJSON.reviver)
      if (kind === 'key:app-state-sync-key') value = lib.proto.Message.AppStateSyncKeyData.fromObject(value)
      return [id, value]
    }
    const creds = doc ? decode('device', doc)[1] : lib.initAuthCreds()
    const epoch = this.epoch = Symbol()
    const apply = fn => this.write(() => {
      if (this.epoch !== epoch) throw Error('Closed session')
      return fn()
    })
    const list = async function* (type) {
      await this.tail
      const kind = 'key:' + type
      for await (const row of db.find({ owner, kind })) yield decode(kind, row)
    }.bind(this)
    const keys = {
      get: async (type, ids) => {
        await this.tail
        const kind = 'key:' + type
        const rows = db.find({ owner, kind, _id: { $in: ids.map(id => this.tag(kind, id)) } })
        const result = Object.create(null)
        for await (const row of rows) {
          const [id, value] = decode(kind, row)
          result[id] = value
        }
        return result
      },
      set: data => {
        const ops = []
        for (const [type, values] of Object.entries(data))
          for (const [id, value] of Object.entries(values))
            ops.push(this.op('key:' + type, id, value == null ? null : encode(value)))
        return apply(async () => { if (ops.length) await db.bulkWrite(ops) })
      },
      clear: () => apply(() => db.deleteMany({ owner, kind: /^key:/ })),
      list,
      async *listIds(type) { for await (const [id] of list(type)) yield id },
    }
    return { state: { creds, keys }, saveCreds: () => {
      const op = this.op('device', 'creds', encode(creds))
      return apply(() => db.bulkWrite([op]))
    } }
  }
  async restore(phone, consume) {
    const kind = 'history:' + this.tag(phone)
    if (this.kind === kind) return
    await this.tail
    for await (const doc of this.db.find({ owner: this.owner, kind }).batchSize(100))
      consume(this.open(kind, doc).data)
    this.kind = kind
  }
  mark(id, history, warn) {
    this.dirty.set(id, history)
    this.schedule(warn, 250)
  }
  schedule(warn, delay) {
    if (this.timer || !this.kind) return
    this.timer = setTimeout(() => {
      this.flush().catch(() => {
        warn()
        this.schedule(warn, 15000)
      })
    }, delay).unref()
  }
  flush() {
    clearTimeout(this.timer)
    this.timer = null
    const kind = this.kind
    return this.write(async () => {
      if (kind && this.kind === kind && this.dirty.size) {
        const batch = []
        for (const [id, history] of this.dirty) {
          batch.push([id, history])
          if (batch.length === 100) break
        }
        const ops = batch.map(([id, history]) => this.op(kind, id, history.get(id)))
        for (const [id] of batch) this.dirty.delete(id)
        try { await this.db.bulkWrite(ops) }
        catch (err) {
          if (this.kind === kind) for (const [id, h] of batch) this.dirty.set(id, h)
          throw err
        }
        // Yield to pending device key operations between batches.
      }
    }).then(() => this.dirty.size && this.kind ? this.flush() : undefined)
  }
  erase() {
    this.epoch = null
    this.kind = null
    clearTimeout(this.timer)
    this.timer = null
    this.dirty.clear()
    return this.write(() => this.db.deleteMany({ owner: this.owner }))
  }
}
module.exports = { openVaults }
