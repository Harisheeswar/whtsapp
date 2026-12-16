'use strict'
const crypto = require('node:crypto')
const scrypt = require('node:util').promisify(crypto.scrypt)
const random = () => crypto.randomBytes(24).toString('base64url')
const hash = value => crypto.createHash('sha256').update(value).digest('hex')
const derive = (password, salt) => scrypt(password, salt, 32, {
  N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024,
})

async function openAccounts(env) {
  if (!env.MONGODB_URI) throw Error('Set MONGODB_URI for account storage')
  const { MongoClient } = require('mongodb')
  const db = new MongoClient(env.MONGODB_URI, { maxPoolSize: 5, serverSelectionTimeoutMS: 10000 })
  const store = db.db('whatsapp_helper')
  const users = store.collection('users')
  await users.createIndex({ invitation: 1 }, { unique: true })
  const config = await store.collection('settings').findOneAndUpdate(
    { _id: 'mcp' }, { $setOnInsert: { secret: random() } }, { upsert: true, returnDocument: 'after' })
  let vaultFor
  if (env.WA_STORAGE_KEY) {
    const collection = store.collection('wa_vault')
    vaultFor = require('./vault').openVaults(collection, env.WA_STORAGE_KEY)
    await collection.createIndex({ owner: 1, kind: 1 })
  }
  return { users, vaultFor, secret: config.secret, close: () => db.close() }
}

function createAccounts(users, codes) {
  const invites = new Set((codes || '').split(',').map(s => s.trim()).filter(s => s.length >= 16).map(hash))
  const attempts = new Map()
  let busy = false
  async function authenticate(action, req) {
    if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return { status: 415 }
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 4096) return { status: 413 }
    }
    const data = new URLSearchParams(body)
    const name = (data.get('username') || '').trim().toLowerCase()
    const password = data.get('password') || ''
    const code = (data.get('code') || '').trim()
    if (!/^[a-z0-9_.-]{3,32}$/.test(name) || password.length < 12 || password.length > 128)
      return { status: 400 }
    const now = Date.now()
    const ip = req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress
    for (const [key, item] of attempts) if (item.until <= now) attempts.delete(key)
    if (busy || attempts.size > 4096) return { status: 429 }
    for (const key of ['ip:' + ip, 'user:' + name]) {
      const item = attempts.get(key) || { count: 0, until: now + 300000 }
      attempts.set(key, item)
      if (++item.count > (key.startsWith('ip:') ? 30 : 10)) return { status: 429 }
    }
    // One memory-intensive password operation at a time on the small instance.
    busy = true
    try {
      if (action === 'login') {
        const row = await users.findOne({ _id: name })
        const value = await derive(password, row?.salt || random())
        if (!row || !crypto.timingSafeEqual(value, Buffer.from(row.digest, 'hex'))) return { status: 403 }
        return { status: 200, name, key: row.key }
      }
      if (action === 'register' && !invites.has(hash(code))) return { status: 403 }
      const recovery = random(), salt = random()
      const fields = { salt, digest: (await derive(password, salt)).toString('hex'), recovery: hash(recovery) }
      if (action === 'register') {
        try {
          await users.insertOne({ _id: name, key: random(), invitation: hash(code), ...fields })
        } catch (err) {
          if (err.code === 11000) return { status: 403 }
          throw err
        }
        return { status: 201, recovery }
      }
      const row = await users.findOneAndUpdate({ _id: name, recovery: hash(code) },
        { $set: fields }, { returnDocument: 'after' })
      return row ? { status: 200, key: row.key, recovery } : { status: 403 }
    } finally { busy = false }
  }
  return authenticate
}

function page(action, status = 200, recovery) {
  const title = { login: 'Sign in', register: 'Create account', reset: 'Reset password' }[action]
  const error = status === 429 ? 'Too many requests. Please try again later.'
    : status === 400 ? 'Check your username and password length.'
    : status >= 400 ? 'Details could not be verified. Please check and try again.' : ''
  return `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · WhatsApp Tool</title>
  <style>*{box-sizing:border-box}body{display:grid;place-items:center;min-height:100dvh;margin:0;background:linear-gradient(145deg,#cbf4e6,#f3f7f6 65%);color:#143b34;font:16px/1.5 system-ui}
  main{padding:32px;background:white;border-radius:22px;width:min(92vw,430px);box-shadow:0 15px 50px #06392f12}h1{font-size:26px;margin:12px 0}
  strong,a{color:#006d56}label{display:block;font-weight:600;font-size:14px;margin-top:12px}input,button,code{font:inherit;border-radius:10px;display:block;width:100%;padding:12px;border:1px solid #b9cfc8;margin:5px 0}
  code{font-family:monospace;overflow-wrap:anywhere;background:#e8faf3}button{background:#006d56;color:white;cursor:pointer;font-weight:600;margin:22px 0 16px}
  nav{display:flex;justify-content:space-between;font-size:14px}[role=alert]{color:#a12d18}</style>
  <main><strong>WhatsApp Tool</strong>${recovery ? `<h1>Save your recovery code</h1>
  <p>Store this code in a password manager. It appears only once and lets you reset your password. Never share it.</p>
  <code>${recovery}</code><p>Any previous recovery code has expired.</p><a href="/">Continue to sign in</a>` :
  `<h1>${title}</h1>${error ? '<p role="alert">' + error + '</p>' : ''}
  <form method="post" action="/account/${action}">
  <label>Username<input required name="username" autocomplete="username" minlength="3" maxlength="32" pattern="[A-Za-z0-9_.\\-]{3,32}"></label>
  ${action === 'login' ? '' : '<small>3–32 letters, digits, dots, underscores or hyphens</small><label>' +
    (action === 'register' ? 'Invitation code' : 'Recovery code') + '<input required name="code" type="password" autocomplete="off"></label>'}
  <label>${action === 'reset' ? 'New password' : 'Password'}<input required name="password" type="password" minlength="12" maxlength="128" autocomplete="${action === 'login' ? 'current' : 'new'}-password"></label>
  ${action === 'login' ? '' : '<small>Use at least 12 characters.</small>'}
  <button>${title}</button></form><nav>${action === 'login' ? '<a href="/account/register">Register</a><a href="/account/reset">Forgot password?</a>' : '<a href="/">Back to sign in</a>'}</nav>`}</main></html>`
}
module.exports = { openAccounts, createAccounts, page }
