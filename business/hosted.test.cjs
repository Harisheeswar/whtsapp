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
