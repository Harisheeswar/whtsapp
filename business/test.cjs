'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  vm = require('node:vm')
const create = require('./server.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'))
const password = crypto.randomBytes(20).toString('hex')
let server, url
const calls = []
async function mock(address, options) {
  calls.push([address, JSON.parse(options.body)])
  return {
    ok: true,
    json: async () => ({
      messages: [{ id: 'mock-message' }],
      id: 'sub_test',
      short_url: 'https://rzp.io/example',
      status: 'created',
    }),
  }
}
async function start(env = {}) {
  server = create(dir, env, mock)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = 'http://127.0.0.1:' + server.address().port
}
const close = () => new Promise((resolve) => server.close(resolve))
function client() {
  let cookie = '',
    state = {}
  return async (action, body = {}, status = 200, origin = url) => {
    const r = await fetch(url + '/api/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin, cookie },
      body: JSON.stringify({ rev: state.rev, tab: state.tab, ...body }),
    })
    const result = await r.json()
    assert.equal(r.status, status, action + ': ' + r.status + ' ' + result.error)
    if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
    if (action === 'state' && status === 200) state = result
    return result
  }
}
async function ui(state) {
  const app = { innerHTML: '' },
    dialog = { addEventListener() {}, close() {}, replaceChildren() {} }
  const document = {
    querySelector: (s) => (s === '#app' ? app : s === '#modal' ? dialog : null),
    addEventListener() {},
  }
  const ctx = vm.createContext({ document, fetch: async () => ({ ok: true, json: async () => state }) })
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'ui.js'), 'utf8'), ctx)
  await new Promise((r) => setImmediate(r))
  for (const page of vm.runInContext('Object.keys(pages)', ctx)) {
    vm.runInContext('page=' + JSON.stringify(page) + ';render()', ctx)
    assert.ok(app.innerHTML.includes('<main>'), page)
    assert.ok(app.innerHTML.includes("Holistic · Resourceful · Hosting"))
    assert.ok(!app.innerHTML.includes('<script>'), page)
  }
  assert.ok(app.innerHTML.includes('data-value="WhatsApp"'))
  for (const name of ['Gmail', 'Instagram', 'Shopify', 'WhatsApp']) {
    vm.runInContext('page=' + JSON.stringify(name) + '; render()', ctx)
    assert.match(app.innerHTML, new RegExp('data-value="' + name + '"'))
    const items = ctx.filtered()
    assert.equal(
      items.length,
      state.tickets.filter((t) => (t.line ? 'WhatsApp' : t.shopId ? 'Shopify' : t.channel) === name)
        .length,
    )
  }
  ctx.fetch = () => {
    throw Error('Archive must never make a network request')
  }
  vm.runInContext("page='WhatsApp';historyView.mode='archive';render()", ctx)
  const raw = [
    '01/07/26, 09:01 - Team: <script>sample</script>',
    'second line',
    '[02/07/2026, 10:01:22 AM] Member: receipt',
    ...Array.from({ length: 6000 }, (_, i) => '01/12/26, 10:01 - Team: Item ' + i),
  ].join('\n')
  await ctx.readExports({ files: [{ name: 'test.txt', size: raw.length, text: async () => raw }] })
  assert.equal(ctx.archiveMatches().length, 6002)
  assert.equal(ctx.archiveMatches()[0].date, '2026-07-01')
  assert.ok(app.innerHTML.includes('&lt;script&gt;sample'))
  assert.ok(app.innerHTML.includes('second line'))
  assert.equal(ctx.parseExport('[7/1/26, 9:12:43 PM] A: hi', 'MDY')[0].date, '2026-07-01')
  ctx.archiveAction('waPage', '6000')
  assert.ok(app.innerHTML.includes('Item 5999'))
  vm.runInContext(
    "historyView.from='2026-07-02';historyView.to='2026-07-02';historyView.sender='Member';historyView.search='receipt';historyView.offset=0",
    ctx,
  )
  assert.equal(ctx.archiveMatches().length, 1)
  ctx.archiveAction('waStar', '0')
  ctx.archiveAction('waReset', '')
  ctx.archiveAction('waStars', '')
  assert.equal(ctx.archiveMatches().length, 1)
  ctx.archiveAction('waClear', '')
  assert.equal(ctx.archiveMatches().length, 0)
}
async function test() {
  await start()
  const admin = client(),
    agent = client(),
    other = client()
  const email = 'owner@example.test'
  await admin('state', {}, 401)
  await admin(
    'demo',
    { email, password, name: 'Owner', company: 'River Demo' },
    403,
    'https://invalid.test',
  )
  await admin('demo', { email, password, name: 'Owner', company: 'River Demo' })
  let w = await admin('state')
  assert.equal(w.tickets.length, 5)
  await ui(w)
  const id = w.tickets[0].id
  await admin('out', { id, body: 'hello' }, 400)
  await admin('edit', { ...w.tickets[0], consent: true, amount: 731.5 })
  await admin('edit', { ...w.tickets[0] }, 409)
  w = await admin('state')
  await admin('schedule', { id, when: Date.now() + 100, body: 'demo only' })
  await new Promise((r) => setTimeout(r, 150))
  w = await admin('state')
  assert.equal(w.jobs[0].state, 'Simulated')
  assert.equal(w.tickets[0].messages.at(-1).body, 'demo only')
  const user = { name: 'Agent', email: 'agent@example.test', password }
  const { invite } = await admin('invite', { email: user.email, role: 'Agent' })
  await agent('join', { ...user, invite })
  const a = await agent('state')
  assert.equal(a.workspace, undefined)
  assert.deepEqual(a.log, [])
  await ui(a)
  await agent('delete', { id }, 403)
  await agent('invite', { email, role: 'Manager' }, 403)
  await other('register', { company: 'Other', email: 'other@example.test', password, name: 'Other' })
  assert.equal((await other('state')).tickets.length, 0)
  await other('in', { id, body: 'cross-company' }, 404)
  await other('state', {}, 200)
  await other('create', { tab: a.tab, name: 'x', category: 'General', body: 'x', phone: '' }, 403)
  await admin('state')
  await admin('rule', { keyword: 'refund', category: 'Return', owner: user.email })
  await agent('state')
  await agent('create', { name: '<script>', category: 'Sales', phone: '', body: 'refund request' })
  w = await admin('state')
  assert.equal(w.tickets[0].owner, user.email)
  await ui(w)
  const reply = await admin('assist', { id, task: 'Reply' })
  assert.ok(reply.text)
  await admin('toggle', { email: user.email })
  await agent('state', {}, 401)
  await admin('state')
  await admin('live', { id, confirm: '', body: 'test' }, 400)
  assert.equal(calls.length, 0)
  await close()
  assert.ok(!fs.readFileSync(path.join(dir, 'relay.db')).includes('River Demo'))
  const secret = crypto.randomBytes(24).toString('hex')
  const env = {
    RELAY_WORKSPACE: w.workspace,
    META_PHONE_IDS: '100,101',
    META_APP_SECRET: secret,
    META_VERIFY_TOKEN: secret,
    META_TOKEN: 'mock',
    META_VERSION: 'v1.0',
    RELAY_ENABLE_SEND: 'yes',
    SHOPIFY_SECRET: secret,
    SHOPIFY_HOST: 'mock.test',
    SHEETS_TOKEN: 'mock',
    SHEETS_ID: 'test',
    RAZORPAY_KEY: 'rzp_test_mock',
    RAZORPAY_SECRET: 'mock',
    RAZORPAY_HOOK_SECRET: secret,
    RAZORPAY_PLAN: 'plan_test',
  }
  await start(env)
  await admin('state', {}, 401)
  await admin('login', { email, password })
  w = await admin('state')
  assert.equal(w.tickets.find((t) => t.id === id).amount, 731.5)
  assert.equal(w.providers.send, true)
  assert.equal(
    await (
      await fetch(
        url + '/hooks/meta?hub.mode=subscribe&hub.verify_token=' + secret + '&hub.challenge=123',
      )
    ).text(),
    '123',
  )
  async function hook(kind, data, invalid = false) {
    const body = JSON.stringify(data)
    const sig = crypto
      .createHmac('sha256', invalid ? 'bad' : secret)
      .update(body)
      .digest(kind === 'shopify' ? 'base64' : 'hex')
    const headers = {
      'x-hub-signature-256': 'sha256=' + sig,
      'x-razorpay-signature': sig,
      'x-shopify-hmac-sha256': sig,
      'x-shopify-shop-domain': 'mock.test',
      'x-shopify-topic': 'orders/create',
    }
    const r = await fetch(url + '/hooks/' + kind, { method: 'POST', body, headers })
    assert.equal(r.status, invalid ? 403 : 200)
  }
  const msg = (id, body) => ({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: '100' },
              messages: [
                { id, from: '123456789', timestamp: Math.floor(Date.now() / 1000), text: { body } },
              ],
            },
          },
        ],
      },
    ],
  })
  const incoming = msg('one', 'New request')
  await hook('meta', incoming, true)
  await hook('meta', incoming)
  await hook('meta', incoming)
  w = await admin('state')
  const t = w.tickets[0]
  assert.equal(t.messages.length, 1)
  assert.equal(t.line, '100')
  const real = { id: t.id, confirm: t.phone, body: 'test' }
  await admin('live', real, 400)
  await admin('edit', { ...t, consent: true })
  await admin('state')
  await admin('live', real)
  assert.equal(calls[0][1].to, t.phone)
  await hook('meta', msg('two', 'STOP'))
  await admin('state')
  await admin('live', real, 400)
  const order = {
    id: 10,
    currency: 'INR',
    total_price: '320',
    name: 'ORD-1',
    financial_status: 'pending',
  }
  await hook('shopify', order)
  await hook('shopify', order)
  w = await admin('state')
  assert.equal(w.tickets.filter((t) => t.shopId === '10').length, 1)
  assert.equal(w.tickets[0].amount, 320)
  await admin('sheets')
  await admin('state')
  await admin('subscribe')
  await hook('razorpay', {
    created_at: 10,
    event: 'subscription.activated',
    payload: { subscription: { entity: { id: 'sub_test', plan_id: 'plan_test', status: 'active' } } },
  })
  w = await admin('state')
  assert.equal(w.subscription.status, 'active')
  assert.equal(calls.length, 3)
  const reportKey = (await admin('reportKey')).secret
  const report = async () =>
    fetch(url + '/reports/summary', { headers: { Authorization: 'Bearer ' + reportKey } })
  const summary = await (await report()).json()
  assert.equal(summary.tickets, w.tickets.length)
  assert.ok(!JSON.stringify(summary).includes('owner@example'))
  await admin('state')
  await admin('reportKey', { remove: true })
  assert.equal((await report()).status, 401)
  await admin('state')
  const otp = require('./otp.cjs')
  assert.equal(otp.code('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082')
  const { setup } = await admin('otpStart')
  const { recovery } = await admin('otpFinish', {
    code: otp.code(setup, Math.floor(Date.now() / 30000)),
  })
  w = await admin('state')
  assert.ok(w.mfa)
  assert.ok(!JSON.stringify(w).includes(setup))
  await admin('logout')
  await admin('login', { email, password }, 401)
  await admin('login', { email, password, otp: recovery })
  assert.equal((await admin('state')).mfa, false)
  const handle = require('./assistant.cjs')
  const toolList = await handle({ id: 1, method: 'tools/list' })
  assert.equal(toolList.result.tools[0].name, 'relay_summary')
  await ui(w)
  console.log(
    'Passed local API, UI rendering, two-company isolation, roles, schedule, persistence and mocked provider tests.',
  )
}
test()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    if (server?.listening) await close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
