const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const crypto = require('node:crypto')
const fs = require('node:fs')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { createGateway } = require('./multi-user')

async function test() {
  const origin = 'https://example.test'
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'wa-users-'))
  const devices = []
  class SocketClient extends EventEmitter {
    constructor(root) {
      super()
      this.root = root
      devices.push(this)
      this.id = String(devices.length)
      this.info = { wid: { _serialized: this.id + '@c.us' }, pushname: 'User ' + this.id }
    }
    async initialize() { this.emit('qr', 'test-device-' + this.id) }
    async getChats() { return [{ id: this.info.wid, name: this.info.pushname }] }
  }
  const records = new Map()
  const users = {
    findOne: async ({ _id }) => records.get(_id),
    async insertOne(doc) {
      if (records.has(doc._id) || [...records.values()].some(u => u.invitation === doc.invitation))
        throw Object.assign(Error('duplicate'), { code: 11000 })
      records.set(doc._id, doc)
    },
    async findOneAndUpdate({ _id, recovery }, patch) {
      const user = records.get(_id)
      if (user?.recovery === recovery) return Object.assign(user, patch.$set)
      return null
    },
  }
  const invite = name => 'mock-invitation-only-' + name
  const server = createGateway({ MCP_PUBLIC_URL: origin, DATA_DIR: dir,
    REGISTRATION_CODES: [invite('alice'), invite('bob')].join(',') },
    { users, secret: crypto.randomUUID() }, { SocketClient })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const base = 'http://127.0.0.1:' + server.address().port
  const client = new Client({ name: 'test', version: '1' })
  const tabs = new Map()
  const get = (path, cookie = '') => fetch(base + path, { redirect: 'manual', headers: { cookie, "x-wa-tab": tabs.get(cookie) || "" } })
  const post = (path, body, cookie = '') => fetch(base + path, { method: 'POST', body,
    redirect: 'manual', headers: { cookie, origin, "x-wa-tab": tabs.get(cookie) || "", ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) } })
  const password = 'local-only-password'
  const account = (action, username, code = '', secret = password) =>
    post('/account/' + action, new URLSearchParams({ username, password: secret, code }))
  const recoveries = new Map()
  async function login(name) {
    const registered = await account('register', name, invite(name))
    assert.equal(registered.status, 201)
    const recovery = (await registered.text()).match(/<code>([^<]+)<\/code>/)[1]
    recoveries.set(name, recovery)
    assert.ok(!JSON.stringify(records.get(name)).includes(recovery))
    assert.ok(!JSON.stringify(records.get(name)).includes(password))
    const res = await account('login', name)
    assert.equal(res.status, 303)
    return res.headers.getSetCookie()[0].split(';')[0]
  }
  try {
    assert.match(await (await get('/')).text(), /Forgot password/)
    assert.equal((await account('register', 'stranger', 'invalid')).status, 403)
    assert.equal((await get('/api/chats')).status, 401)
    const a = await login('alice'), b = await login('bob')
    for (const user of [a, b]) tabs.set(user, (await (await get('/api/auth/check', user)).json()).tab)
    const stale = await fetch(base + '/api/status', { headers: { cookie: b, 'x-wa-tab': tabs.get(a) } })
    assert.equal(stale.status, 401)
    assert.notEqual(devices[0].root, devices[1].root)
    const status = async cookie => (await get('/api/status', cookie)).json()
    const qr = (await status(a)).qrDataUrl
    assert.ok(qr)
    assert.notEqual(qr, (await status(b)).qrDataUrl)
    devices.forEach(d => d.emit('ready'))
    assert.equal((await status(b)).me.name, 'User 2')
    await post('/api/config', JSON.stringify({ theme: 'dark' }), a)
    assert.equal((await status(a)).config.theme, 'dark')
    assert.equal((await status(b)).config.theme, 'light')
    const redirect_uri = 'https://claude.ai/api/mcp/auth_callback'
    const { client_id } = await (await post('/oauth/register', JSON.stringify({ redirect_uris: [redirect_uri] }))).json()
    const code_verifier = 'a'.repeat(43)
    const auth = '/oauth/authorize?' + new URLSearchParams({ client_id, redirect_uri, state: 'test',
      response_type: 'code', code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update(code_verifier).digest('base64url') })
    assert.equal((await get(auth)).status, 401)
    const page = await get(auth, a)
    const nonce = page.headers.get('set-cookie').split(';')[0]
    const form = new URLSearchParams({ choice: 'yes', nonce: nonce.split('=')[1] })
    assert.equal((await post('/oauth/confirm', form, b + '; ' + nonce)).status, 410)
    const ok = await post('/oauth/confirm', form, a + '; ' + nonce)
    const code = new URL(ok.headers.get('location')).searchParams.get('code')
    const tokens = await (await post('/oauth/token', new URLSearchParams({ code, client_id,
      code_verifier, grant_type: 'authorization_code', redirect_uri }))).json()
    const headers = { Authorization: 'Bearer ' + tokens.access_token, Cookie: b }
    await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers } }))
    const result = await client.callTool({ name: 'list_chats', arguments: {} })
    assert.equal(JSON.parse(result.content[0].text).chats[0].name, 'User 1')
    assert.equal((await account('register', 'other', invite('bob'))).status, 403)
    const recovery = recoveries.get('alice')
    const reset = () => account('reset', 'alice', recovery, 'new-test-password')
    assert.equal((await reset()).status, 200)
    assert.equal((await reset()).status, 403)
    assert.equal((await account('login', 'alice')).status, 403)
    assert.equal((await account('login', 'alice', '', 'new-test-password')).status, 303)
    assert.equal((await get('/api/status', a)).status, 401)
    assert.equal((await fetch(base + '/mcp', { headers })).status, 401)
    await post('/api/auth/logout', '{}', a)
    assert.equal((await get('/api/status', a)).status, 401)
    assert.equal((await status(b)).me.name, 'User 2')
    console.log('Account recovery and two-user MCP isolation passed')
  } finally {
    await client.close()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
test().catch(err => { console.error(err); process.exitCode = 1 })
