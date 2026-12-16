const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'hosted-'))
const origin = 'https://relay.example.test'
const server = require('./server.cjs')(dir, { RELAY_PUBLIC_DEMO: 'yes', RENDER_EXTERNAL_URL: origin })
let cookie = ''
function send(action, data = {}, source = origin) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        path: '/api/' + action,
        method: 'POST',
        headers: {
          Host: 'relay.example.test',
          Origin: source,
          Cookie: cookie,
          'Content-Type': 'application/json',
        },
      },
      (res) => {
        let text = ''
        res.on('data', (buf) => (text += buf))
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            cookie: res.headers['set-cookie']?.[0],
            data: JSON.parse(text),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(data))
  })
}
server.listen(0, '127.0.0.1', async () => {
  try {
    assert.equal((await send('demo', {}, 'https://wrong.test')).status, 403)
    const login = await send('demo', {
      company: 'Test',
      name: 'Sample',
      email: 'guest@example.test',
      password: require('node:crypto').randomUUID(),
    })
    assert.match(login.cookie, /Secure/)
    cookie = login.cookie.split(';')[0]
    const { data } = await send('state')
    assert.equal(data.tickets.length, 5)
    assert.deepEqual(
      data.tickets.map((t) => t.channel),
      ['WhatsApp', 'Gmail', 'Shopify', 'Instagram', 'WhatsApp'],
    )
    const update = async (a, body, expected = 200) => {
      const { data: state } = await send('state')
      const response = await send(a, { ...body, rev: state.rev, tab: state.tab })
      assert.equal(response.status, expected)
      return (await send('state')).data.tickets[0]
    }
    const customer = { name: 'Test', phone: '', category: 'General', body: 'Sample message' }
    await update('create', { ...customer, channel: 'Gmail', address: 'invalid', subject: 'Test' }, 400)
    const mail = await update('create', {
      ...customer,
      channel: 'Gmail',
      address: 'customer@example.test',
      subject: 'Invoice',
    })
    assert.equal(mail.subject, 'Invoice')
    const social = await update('create', {
      ...customer,
      channel: 'Instagram',
      address: '@test',
      kind: 'Comment',
    })
    assert.equal(social.kind, 'Comment')
    assert.equal((await update('flag', { id: social.id, key: 'archived' })).archived, true)
    const changed = await update('in', { id: social.id, body: 'Any update?' })
    assert.equal(changed.archived, false)
    assert.equal(changed.unread, true)
    await update('flag', { id: social.id, key: 'line' }, 400)
    const order = { ...customer, channel: 'Shopify', order: 'SO-93', amount: '901.50' }
    const shop = await update('create', order)
    await update('create', order, 409)
    const updated = await update('edit', { ...shop, tracking: 'TEST-01', returnState: 'Received' })
    assert.equal(updated.amount, 901.5)
    assert.equal(updated.tracking, 'TEST-01')
    assert.equal(updated.returnState, 'Received')
    for (const name of ['plan', 'live', 'subscribe', 'sheets', 'reportKey'])
      assert.equal((await send(name)).status, 403)
    console.log('Hosted demo checks passed')
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    server.close(() => fs.rmSync(dir, { recursive: true, force: true }))
  }
})
