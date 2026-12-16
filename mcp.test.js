const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { createAppServer } = require('./server')
const origin = 'https://example.test'
const resource = origin + '/mcp'
const redirect_uri = 'https://chatgpt.com/connector_platform_oauth_redirect'
const password = 'only-in-test'
const form = (fields) => ({ method: 'POST', body: new URLSearchParams(fields) })
async function test() {
  const dir = fs.mkdtempSync(
    require('node:path').join(require('node:os').tmpdir(), 'wa-mcp-'),
  )
  const wa = new EventEmitter()
  const app = createAppServer({
    client: wa,
    appPassword: password,
    mcpOrigin: origin,
    port: 0,
    host: '127.0.0.1',
    dataDir: dir,
  })
  await app.listen()
  const base = 'http://127.0.0.1:' + app.server.address().port
  const request = (path, opts) => fetch(base + path, opts)
  const client = new Client({ name: 'test', version: '1' })
  try {
    const unauthorized = await request('/mcp')
    assert.equal(unauthorized.status, 401)
    assert.match(
      unauthorized.headers.get('www-authenticate'),
      /oauth-protected-resource\/mcp/,
    )
    assert.equal(
      (
        await (
          await request('/.well-known/oauth-protected-resource/mcp')
        ).json()
      ).resource,
      resource,
    )
    const metadata = await (
      await request('/.well-known/oauth-authorization-server')
    ).json()
    assert.equal(metadata.issuer, origin)
    const register = (redirect) =>
      request('/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ redirect_uris: [redirect] }),
      })
    assert.equal((await register('https://other.invalid/')).status, 400)
    const { client_id } = await (await register(redirect_uri)).json()
    const code_verifier = crypto.randomBytes(32).toString('base64url')
    const code_challenge = crypto
      .createHash('sha256')
      .update(code_verifier)
      .digest('base64url')
    const authorize = () =>
      request(
        '/oauth/authorize?' +
          new URLSearchParams({
            resource,
            redirect_uri,
            client_id,
            response_type: 'code',
            state: 'example',
            code_challenge,
            code_challenge_method: 'S256',
          }),
      )
    async function confirmation(page) {
      assert.equal(page.headers.get('referrer-policy'), 'strict-origin')
      const cookie = page.headers.get('set-cookie').split(';')[0]
      const html = await page.text()
      const nonce = html.match(/name="nonce" value="([^"]+)"/)[1]
      return {
        html,
        cookie,
        submit: (secret, choice = 'yes', headers = { cookie, origin }) =>
          request('/oauth/confirm', {
            ...form({ nonce, password: secret, choice }),
            redirect: 'manual',
            headers,
          }),
      }
    }
    const claude = 'https://claude.ai/api/mcp/auth_callback'
    assert.equal((await register(claude + '?unexpected=1')).status, 400)
    for (const method of [
      'none',
      'client_secret_post',
      'client_secret_basic',
    ]) {
      const registered = await request('/oauth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://claude.ai',
        },
        body: JSON.stringify({
          redirect_uris: [claude],
          token_endpoint_auth_method: method,
        }),
      })
      assert.equal(registered.status, 201)
      const c = await registered.json()
      const params = {
        client_id: c.client_id,
        redirect_uri: claude,
        code_challenge,
        code_challenge_method: 'S256',
        state: 'test-state',
        response_type: 'code',
      }
      const begin = (overrides) =>
        request(
          '/oauth/authorize?' +
            new URLSearchParams({ ...params, ...overrides }),
        )
      assert.equal((await begin({ redirect_uri })).status, 400)
      assert.equal(
        (await begin({ resource: 'https://other.invalid/mcp' })).status,
        400,
      )
      const formPage = await confirmation(await begin({}))
      assert.match(formPage.html, /Connect Claude/)
      assert.match(formPage.html, /sending texts, new reports, files and existing WhatsApp attachments directly/)
      const approved = await formPage.submit(password)
      const target = new URL(approved.headers.get('location'))
      assert.equal(target.origin + target.pathname, claude)
      assert.equal(target.searchParams.get('state'), 'test-state')
      const fields = {
        grant_type: 'authorization_code',
        code: target.searchParams.get('code'),
        code_verifier,
        redirect_uri: claude,
        client_id: c.client_id,
      }
      if (method !== 'none')
        assert.equal((await request('/oauth/token', form(fields))).status, 401)
      const headers = {}
      if (method === 'client_secret_post')
        fields.client_secret = c.client_secret
      if (method === 'client_secret_basic') {
        delete fields.client_id
        headers.Authorization =
          'Basic ' +
          Buffer.from(c.client_id + ':' + c.client_secret).toString('base64')
      }
      const tokens = await request('/oauth/token', { ...form(fields), headers })
      assert.equal(tokens.status, 200)
      assert.ok((await tokens.json()).access_token)
    }
    const consent = await confirmation(await authorize())
    assert.match(consent.html, /sending texts, new reports, files and existing WhatsApp attachments directly/)
    for (const headers of [
      { origin: 'null', cookie: consent.cookie },
      { origin: 'https://other.invalid', cookie: consent.cookie },
      { origin },
    ]) {
      const denied = await consent.submit(password, 'yes', headers)
      assert.equal(denied.status, 403)
      assert.equal(denied.headers.get('location'), null)
    }
    assert.equal((await consent.submit('incorrect')).status, 403)
    const result = await consent.submit(password)
    assert.equal(result.status, 303)
    const location = new URL(result.headers.get('location'))
    assert.equal(location.searchParams.get('iss'), origin)
    assert.equal(location.searchParams.get('state'), 'example')
    const exchange = {
      client_id,
      resource,
      redirect_uri,
      code_verifier,
      code: location.searchParams.get('code'),
      grant_type: 'authorization_code',
    }
    const token = (fields) => request('/oauth/token', form(fields))
    const { access_token, refresh_token } = await (await token(exchange)).json()
    assert.ok(access_token && refresh_token)
    assert.equal((await token(exchange)).status, 400)
    const bad = await (await confirmation(await authorize())).submit(password)
    assert.equal(
      (
        await token({
          ...exchange,
          code: new URL(bad.headers.get('location')).searchParams.get('code'),
          code_verifier: 'a'.repeat(43),
        })
      ).status,
      400,
    )
    const renew = {
      client_id,
      resource,
      grant_type: 'refresh_token',
      refresh_token,
    }
    assert.equal((await token(renew)).status, 200)
    assert.equal((await token(renew)).status, 400)
    const headers = { Authorization: 'Bearer ' + access_token }
    await client.connect(
      new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
        requestInit: { headers },
      }),
    )
    const { tools } = await client.listTools()
    assert.equal(tools.length, 12)
    const direct = tools.find(t => t.name === 'send_message')
    assert.equal(direct.annotations.readOnlyHint, false)
    assert.equal(direct.annotations.idempotentHint, false)
    const call = (name, args = {}) => client.callTool({ name, arguments: args })
    assert.equal((await call('list_chats')).isError, true)
    const chatId = '12345678@c.us'
    const payload = { chatId, text: 'Test direct send' }
    assert.equal((await call('send_message', payload)).isError, true)
    app.setStateForTest({ phase: 'ready', me: { id: 'owner' } })
    app.assistant.getAvatar = async id => id === chatId ? 'https://example.test/photo' : ''
    const photo = await call('get_profile_picture', { chatId })
    assert.equal(JSON.parse(photo.content[0].text).url, 'https://example.test/photo')
    let sends = 0
    app.assistant.getChats = async () => [
      { id: chatId, name: 'Demo', unreadCount: 2 },
    ]
    app.assistant.sendMessage = async (data) => {
      assert.equal(data.chatId, chatId)
      sends++
    }
    assert.match(
      (await call('list_chats', { filter: 'unread' })).content[0].text,
      /Demo/,
    )
    app.assistant.getMessages = async () => [
      { id: 'demo', chatId, body: 'Test result' },
    ]
    app.assistant.searchMessages = app.assistant.getMessages
    app.assistant.getContacts = async () => [
      { id: chatId, name: 'Test result', number: '12345678' },
    ]
    app.assistant.downloadMedia = async () => ({
      data: 'VGVzdA==',
      mimetype: 'text/plain',
    })
    assert.equal(
      JSON.parse((await call('connection_status')).content[0].text).ready,
      true,
    )
    for (const [name, args] of [
      ['read_messages', { chatId }],
      ['search_messages', { query: 'Test' }],
      ['search_contacts', { query: 'Test' }],
    ]) {
      assert.match((await call(name, args)).content[0].text, /Test result/)
    }
    assert.equal(
      (await call('get_attachment', { messageId: 'demo' })).content[0].resource
        .blob,
      'VGVzdA==',
    )
    const draft = JSON.parse(
      (await call('prepare_message', { chatId, text: '<hello>' })).content[0]
        .text,
    )
    const review = await confirmation(
      await request(draft.reviewUrl.slice(origin.length)),
    )
    assert.match(review.html, /&lt;hello&gt;/)
    assert.equal(sends, 0)
    assert.equal((await review.submit('incorrect')).status, 403)
    assert.equal(sends, 0)
    assert.equal((await review.submit(password)).status, 200)
    assert.equal((await review.submit(password)).status, 410)
    assert.equal(sends, 1)
    app.assistant.sendMessage = async data => {
      assert.deepEqual(data, payload)
      sends++
      return { id: 'mock-id' }
    }
    assert.equal((await call('send_message', { chatId, text: ' ' })).isError, true)
    const sent = await call('send_message', payload)
    assert.deepEqual(JSON.parse(sent.content[0].text), {
      sent: true, chatId, messageId: 'mock-id',
    })
    assert.equal(sends, 2)
    app.assistant.sendMessage = async () => { throw Error('timeout') }
    assert.equal((await call('send_message', payload)).isError, true)
    const file = { mimetype: 'application/pdf', filename: 'test.pdf', data: 'JVBERi0=' }
    const args = { sourceChatId: '99999999@c.us', messageId: 'test', chatId, caption: 'invoice' }
    app.assistant.downloadMedia = async (id, source) => {
      assert.equal(id, args.messageId)
      assert.equal(source, args.sourceChatId)
      return file
    }
    let forwarded
    app.assistant.sendMessage = async data => { forwarded = data; return { id: 'sent-file' } }
    const attachmentResult = await call('send_attachment', args)
    assert.equal(JSON.parse(attachmentResult.content[0].text).messageId, 'sent-file')
    assert.equal(forwarded.media.filename, 'test.pdf')
    assert.equal(forwarded.chatId, chatId)
    assert.equal(forwarded.text, 'invoice')
    forwarded = null
    app.assistant.downloadMedia = async () => null
    assert.equal((await call('send_attachment', args)).isError, true)
    assert.equal(forwarded, null)
    const sample = {chatId, title:'Example returns', format:'xlsx', headers:['Invoice','Qty'],
      rows:Array.from({length:6},(_,i)=>['000'+i,-i-1])}
    const badReport = await call('send_table_report',{...sample,rows:[['a']]})
    assert.equal(badReport.isError,true)
    assert.equal(forwarded,null)
    for (const [format,signature] of [['xlsx','504b0304'],['png','89504e47'],['pdf','25504446']]) {
      const r = await call('send_table_report',{...sample,format})
      assert.equal(JSON.parse(r.content[0].text).sent,true)
      assert.equal(forwarded.chatId,chatId)
      assert.equal(forwarded.media.filename,'Example returns.'+format)
      assert.equal(Buffer.from(forwarded.media.data,'base64').subarray(0,4).toString('hex'),signature)
      assert.equal(forwarded.options.sendMediaAsDocument,format!=='png')
    }
    const upload = {chatId,title:'New file',format:'pdf',data:forwarded.media.data}
    forwarded=null
    assert.equal((await call('send_new_file',{...upload,format:'png'})).isError,true)
    assert.equal(forwarded,null)
    await call('send_new_file',upload)
    assert.equal(forwarded.media.data,upload.data)
    wa.emit('disconnected', 'test')
    assert.equal((await request('/mcp', { headers })).status, 401)
    console.log('MCP OAuth, transport and approval tests passed')
  } finally {
    await client.close()
    app.server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
test().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
