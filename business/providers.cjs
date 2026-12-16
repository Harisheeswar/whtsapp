'use strict'
const crypto = require('node:crypto')
const fail = (message = 'Provider request rejected', status = 400) => {
  throw Object.assign(new Error(message), { status })
}
function matches(a, b) {
  if (!a || !b) return false
  const left = Buffer.from(a),
    right = Buffer.from(b)
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}
function verify(body, secret, signature, encoding = 'hex') {
  if (!secret || !matches(crypto.createHmac('sha256', secret).update(body).digest(encoding), signature))
    fail('Invalid signature', 403)
}
function provider(env, request = fetch) {
  const org = env.RELAY_WORKSPACE
  const numbers = (env.META_PHONE_IDS || '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => /^\d+$/.test(v))
  const meta = !!(numbers.length && env.META_APP_SECRET && env.META_VERIFY_TOKEN)
  const status = (id) =>
    id === org && org
      ? {
          inbound: meta,
          send: !!(
            meta &&
            env.META_TOKEN &&
            /^v\d+\.\d+$/.test(env.META_VERSION) &&
            env.RELAY_ENABLE_SEND === 'yes'
          ),
          sheets: !!(env.SHEETS_TOKEN && env.SHEETS_ID),
          shopify: !!(env.SHOPIFY_SECRET && env.SHOPIFY_HOST),
          billing: !!(
            env.RAZORPAY_KEY?.startsWith('rzp_test_') &&
            env.RAZORPAY_SECRET &&
            env.RAZORPAY_HOOK_SECRET &&
            env.RAZORPAY_PLAN
          ),
        }
      : {}
  async function post(url, auth, data) {
    try {
      const r = await request(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (!r.ok) throw Error()
      return await r.json()
    } catch {
      fail('Provider result unknown. Check the provider before retrying.', 502)
    }
  }
  function challenge(q) {
    if (
      !org ||
      !meta ||
      q.get('hub.mode') !== 'subscribe' ||
      !matches(env.META_VERIFY_TOKEN, q.get('hub.verify_token'))
    )
      fail('Invalid challenge', 403)
    return q.get('hub.challenge') || ''
  }
  function receive(kind, headers, raw, w) {
    const enabled = status(w.id)
    if (!org || w.id !== org) fail()
    w.events ||= []
    let changed = false
    function once(key, fn) {
      const digest = crypto.createHash('sha256').update(key).digest('hex')
      if (w.events.includes(digest)) return
      fn()
      changed = true
      w.events.push(digest)
      if (w.events.length > 10000) w.events.shift()
    }
    if (kind === 'meta' && enabled.inbound) {
      const signature = headers['x-hub-signature-256'] || ''
      if (!signature.startsWith('sha256=')) fail('Invalid signature', 403)
      verify(raw, env.META_APP_SECRET, signature.slice(7))
      for (const entry of JSON.parse(raw).entry || [])
        for (const change of entry.changes || []) {
          const v = change.value,
            number = v.metadata?.phone_number_id
          if (!numbers.includes(number)) continue
          for (const m of v.messages || []) {
            if (!m.id || !/^\d{6,16}$/.test(m.from)) continue
            once('meta:' + m.id, () => {
              const body = String(m.text?.body || m[m.type]?.caption || '[' + m.type + ']').slice(
                0,
                3000,
              )
              let t = w.tickets.find((x) => x.line === number && x.phone === m.from)
              if (!t) {
                const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name || m.from
                t = { ...requireTicket(name, m.from, body), messages: [], line: number }
                w.tickets.unshift(t)
              }
              const time = Math.min(Date.now(), Number(m.timestamp) * 1000 || 0)
              t.messages.push({ side: 'in', time, body, external: m.id })
              t.lastInbound = Math.max(t.lastInbound || 0, time)
              t.status = 'Open'
              if (/^(stop|unsubscribe|cancel)$/i.test(body.trim())) {
                t.blocked = true
                t.consent = false
                for (const j of w.jobs)
                  if (j.ticket === t.id && j.state === 'Scheduled') j.state = 'Cancelled'
              }
              const rule = w.rules.find((r) => body.toLowerCase().includes(r.keyword))
              if (rule)
                Object.assign(t, { category: rule.category, owner: rule.owner, priority: 'High' })
            })
          }
          for (const s of v.statuses || []) {
            for (const t of w.tickets.filter((t) => t.line === number)) {
              const msg = t.messages.find((m) => m.side === 'live' && m.external === s.id)
              if (msg && Number(s.timestamp) >= (msg.statusAt || 0))
                once('receipt:' + s.id + s.status, () => {
                  msg.delivery = s.status
                  msg.statusAt = Number(s.timestamp)
                })
            }
          }
        }
    } else if (kind === 'shopify' && enabled.shopify) {
      verify(raw, env.SHOPIFY_SECRET, headers['x-shopify-hmac-sha256'], 'base64')
      if (
        headers['x-shopify-shop-domain'] !== env.SHOPIFY_HOST ||
        !['orders/create', 'orders/updated', 'orders/paid'].includes(headers['x-shopify-topic'])
      )
        fail()
      const o = JSON.parse(raw)
      if (!o.id || o.currency !== 'INR' || !Number.isFinite(Number(o.total_price))) fail()
      once('shop:' + crypto.createHash('sha256').update(raw).digest('hex'), () => {
        let t = w.tickets.find((x) => x.shopId === String(o.id))
        if (!t) {
          t = requireTicket(
            [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(' ') ||
              'Store customer',
            o.phone || '',
            'Order ' + o.name,
          )
          t.shopId = String(o.id)
          w.tickets.unshift(t)
        }
        const stamp = Date.parse(o.updated_at) || 0
        if (t.shopTime > stamp) return
        t.shopTime = stamp
        t.order = String(o.name)
        t.category = 'Sales'
        t.stage = o.fulfillment_status === 'fulfilled' ? 'Shipped' : 'Confirmed'
        const balance = Number(
          o.total_outstanding ?? (o.financial_status === 'pending' ? o.total_price : 0),
        )
        if (!Number.isFinite(balance)) fail()
        t.amount = Math.max(0, balance)
      })
    } else if (kind === 'razorpay' && enabled.billing) {
      verify(raw, env.RAZORPAY_HOOK_SECRET, headers['x-razorpay-signature'])
      const event = JSON.parse(raw),
        sub = event.payload?.subscription?.entity
      if (!sub || !w.subscription || sub.id !== w.subscription.id || sub.plan_id !== env.RAZORPAY_PLAN)
        fail()
      once('billing:' + sub.id + event.event + event.created_at, () => {
        if (event.created_at >= (w.subscription.at || 0)) {
          w.subscription.status = sub.status
          w.subscription.at = event.created_at
        }
      })
    } else fail('Provider disabled', 404)
    return changed
  }
  async function send(w, t, text) {
    if (
      !status(w.id).send ||
      !numbers.includes(t.line) ||
      !t.consent ||
      t.blocked ||
      t.status === 'Resolved' ||
      !t.lastInbound ||
      Date.now() - t.lastInbound >= 86400000
    )
      fail('Reply requires an eligible inbound message in the last 24 hours and consent.')
    const result = await post(
      'https://graph.facebook.com/' + env.META_VERSION + '/' + t.line + '/messages',
      'Bearer ' + env.META_TOKEN,
      {
        messaging_product: 'whatsapp',
        to: t.phone,
        type: 'text',
        text: { body: text, preview_url: false },
      },
    )
    if (!result.messages?.[0]?.id) fail('Check delivery before retrying.', 502)
    return result.messages[0].id
  }
  async function sheets(w) {
    if (!status(w.id).sheets) fail()
    const values = w.tickets.map((t) => [
      t.id,
      t.name,
      t.order,
      t.category,
      t.status,
      t.amount,
      t.due,
      t.owner,
    ])
    if (!values.length) fail('No records to export')
    await post(
      'https://sheets.googleapis.com/v4/spreadsheets/' +
        encodeURIComponent(env.SHEETS_ID) +
        '/values/A:H:append?valueInputOption=RAW',
      'Bearer ' + env.SHEETS_TOKEN,
      { values },
    )
  }
  async function subscribe(w) {
    if (!status(w.id).billing || w.subscription) fail()
    const sub = await post(
      'https://api.razorpay.com/v1/subscriptions',
      'Basic ' + Buffer.from(env.RAZORPAY_KEY + ':' + env.RAZORPAY_SECRET).toString('base64'),
      { plan_id: env.RAZORPAY_PLAN, total_count: 12, quantity: 1, customer_notify: 0 },
    )
    if (!sub.id || !/^https:\/\/(rzp\.io|[a-z.]*razorpay\.com)\//.test(sub.short_url))
      fail('Check Razorpay test dashboard.', 502)
    return { id: sub.id, url: sub.short_url, status: sub.status }
  }
  return { status, challenge, receive, send, sheets, subscribe, org }
}
function requireTicket(name, phone, body) {
  return require('./server.cjs').ticket(name, phone, 'General', body)
}
module.exports = provider
