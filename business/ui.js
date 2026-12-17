'use strict'
const $ = (s) => document.querySelector(s),
  app = $('#app'),
  modal = $('#modal')
const h = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const hosted = typeof location !== 'undefined' && location.protocol === 'https:'
const brand = '<div class="hrh-logo"><div class="brand"><span class="mark" aria-hidden="true">↗</span>HRH</div><span class="hrh-name">Holistic · Resourceful · Hosting</span></div>'
const categories = ['Delivery', 'Payment', 'Return', 'Sales', 'General']
const statuses = ['Open', 'Waiting', 'Resolved']
const pages = {
  Overview: 'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z',
  WhatsApp: 'M4 17a9 9 0 1 1 3 3l-5 2zM8 7c0 5 4 9 9 9l1-2-3-2-1 1c-2-1-3-2-3-3l1-1-2-3z',
  Instagram: 'M8 3h8q5 0 5 5v8q0 5-5 5H8q-5 0-5-5V8q0-5 5-5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 7h1',
  Gmail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  Shopify: 'M5 8h14l2 13H3zM8 10V7a4 4 0 0 1 8 0v3',
  Inbox: 'M3 5h18v14H3zM3 12h5l2 3h4l2-3h5',
  Customers:
    'M16 20v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4q6 3 0 6M18 14q4 1 3 6',
  Orders: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
  Schedule: 'M3 5h18v16H3zM7 3v5M17 3v5M3 11h18M7 15h4',
  Automations: 'M13 2L4 14h7l-1 8 10-13h-8z',
  Reports: 'M4 4v16h17M9 16V9M14 16V5M19 16v-4',
  Team: 'M4 4h16v16H4zM8 9h8M8 15h8',
  Settings: 'M3 7h18M3 17h18M8 4v6M16 14v6',
}
let w,
  page = 'Overview',
  active = '',
  query = '',
  filter = 'All',
  day = '',
  toastTimer,
  mode = 'demo',
  busy = false
const drafts = new Map()
const money = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })
const time = (n) => new Date(n).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
const localDate = (n) => {
  const d = new Date(n)
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
const due = (t) => t.due && t.due <= localDate(Date.now()) && t.status !== 'Resolved'
const btn = (name, action, value = '', css = '') =>
  `<button type="button" class="${css}" data-do="${action}" data-value="${h(value)}">${h(name)}</button>`
const field = (title, key, v = '', type = 'text', extra = '') =>
  `<label>${h(title)}<input name="${key}" type="${type}" value="${h(v)}" ${extra}></label>`
const area = (title, key, v = '') =>
  `<label>${h(title)}<textarea maxlength="3000" name="${key}">${h(v)}</textarea></label>`
function select(title, key, options, v) {
  return `<label>${h(title)}<select name="${key}">${options
    .map((o) => {
      const [id, label] = Array.isArray(o) ? o : [o, o]
      return `<option value="${h(id)}" ${id === v ? 'selected' : ''}>${h(label)}</option>`
    })
    .join('')}</select></label>`
}
const submit = (name) => `<button class="primary">${h(name)}</button>`
const tag = (v, css = '') => `<span class="tag ${css}">${h(v)}</span>`
const owner = () => w.me.role === 'Owner'
const manager = () => w.me.role !== 'Agent'
const agents = () => [
  ['', 'Unassigned'],
  ...w.team.filter((x) => x.active).map((x) => [x.email, x.name]),
]
const person = (email) => w.team.find((x) => x.email === email)?.name || 'Unassigned'
const current = () => w.tickets.find((t) => t.id === active)
const empty = '<p class="muted">No matching records.</p>'
function toast(message) {
  if (modal.open) {
    modal.querySelector('.notice').textContent = message
    return
  }
  $('#toast').textContent = message
  $('#toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 4500)
}
function popup(title, body) {
  modal.innerHTML = `<div class="between"><h2>${h(title)}</h2>${btn('Close', 'close')}</div>${body}<p role="alert" class="notice"></p>`
  if (!modal.open) modal.showModal()
}
async function api(action, body = {}) {
  const r = await fetch('/api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rev: w?.rev, tab: w?.tab, ...body }),
  })
  const data = await r.json()
  if (!r.ok) {
    if (r.status === 401 && w) {
      clearSession()
      login('login')
    }
    throw Error(data.error)
  }
  return data
}
function clearSession() {
  resetHistory(true)
  w = null
  page = 'Overview'
  query = active = day = ''
  filter = 'All'
  drafts.clear()
  modal.close()
  modal.replaceChildren()
}
function login(action) {
  mode = action
  const names = {
    demo: 'Try sample data',
    register: 'Create company',
    join: 'Join a team',
    login: 'Sign in',
  }
  app.innerHTML = `<div class="welcome"><div class="hero">${brand}<h1>Every order.<br>Every follow-up.<br><em>One inbox.</em></h1>
 <p>Assign customer questions, track returns and see which payments need a follow-up.</p><small>${hosted ? 'ONLINE DEMO' : 'LOCAL PILOT'} &nbsp; / &nbsp; Simulated messaging · No charges</small></div>
 <div class="signin"><div><h1>${names[action]}</h1><p class="muted">${action === 'demo' ? 'Create a test account with five fictional conversations.' : 'Use test information only.'}</p></div>
 ${hosted ? '<p class="muted">Use fictional details and a unique test password. All accounts and data can disappear when this demo restarts.</p>' : ''}
 <form data-action="${action}">
 ${['register', 'demo'].includes(action) ? field('Company', 'company', action === 'demo' ? 'Riverstone Supply' : '', 'text', 'required') : ''}
 ${action === 'join' ? field('Invitation code', 'invite', '', 'text', 'required') : ''}
 ${action !== 'login' ? field('Your name', 'name', action === 'demo' ? 'Demo owner' : '', 'text', 'required') : ''}
 ${field('Email', 'email', action === 'demo' ? (hosted ? 'tester-' + crypto.randomUUID().slice(0, 8) + '@example.test' : 'owner@example.test') : '', 'email', 'required')}
 ${field('Password · 12 characters minimum', 'password', '', 'password', 'required minlength="12" maxlength="128"')}
 ${action === 'login' ? field('Authenticator or recovery code (if enabled)', 'otp') : ''}
 ${submit(action === 'demo' ? 'Open sample workspace' : names[action])}</form>
 <div class="row">${Object.keys(names)
   .filter((k) => k !== action)
   .map((k) => btn(names[k], 'login', k, 'link'))
   .join('')}</div></div></div>`
}
function table(head, rows) {
  return rows.length
    ? `<div class="table"><table><thead><tr>${head.map((x) => '<th>' + h(x) + '</th>').join('')}</tr></thead><tbody>${rows.map((r) => '<tr>' + r.map((x) => '<td>' + x + '</td>').join('') + '</tr>').join('')}</tbody></table></div>`
    : empty
}
const card = (name, body) => `<div class="card"><h2>${h(name)}</h2>${body}</div>`
const link = (t) => btn(t.name, 'ticket', t.id, 'link')
const channelPages = ['WhatsApp', 'Instagram', 'Gmail', 'Shopify']
const isInbox = () => page === 'Inbox' || channelPages.includes(page)
const channelOf = (t) => (t.line ? 'WhatsApp' : t.shopId ? 'Shopify' : t.channel || 'Manual')
function channelPage() {
  const rows = w.tickets.filter((t) => channelOf(t) === page)
  const description = {
    Gmail: 'Test email threads, subject search and reply drafts.',
    Instagram: 'Test direct messages, comments and story replies.',
    Shopify: 'Track orders, deliveries, returns and balances.',
  }
  const summary =
    page === 'Shopify'
      ? money(rows.reduce((n, t) => n + t.amount, 0)) + ' due'
      : rows.filter((t) => t.unread).length + ' unread'
  return (
    '<div class="stack">' +
    card(
      page +
        ' · ' +
        (page === 'Shopify' && w.providers.shopify ? 'Order webhook configured' : 'Simulation'),
      '<p>' +
        description[page] +
        '</p><div class="between"><span>' +
        rows.length +
        ' records · ' +
        summary +
        '</span>' +
        btn('Export filtered CSV', 'csv') +
        '</div>',
    ) +
    inbox() +
    '</div>'
  )
}
function newTicket(channel) {
  const specific = {
    Gmail:
      field('Sender email', 'address', '', 'email', 'required') +
      field('Subject', 'subject', '', 'text', 'required'),
    Instagram:
      field('Instagram handle', 'address', '', 'text', 'required') +
      select('Interaction', 'kind', ['Direct message', 'Comment', 'Story reply']),
    Shopify:
      field('Order number', 'order', '', 'text', 'required') +
      field('Balance due · ₹', 'amount', 0, 'number', 'min="0" step="0.01"'),
  }
  return popup(
    'New ' + channel + ' ticket',
    '<form data-action="create">' +
      select('Channel', 'channel', ['Manual', ...channelPages], channel) +
      field('Customer name', 'name', '', 'text', 'required') +
      field('Phone (optional)', 'phone') +
      (specific[channel] || '') +
      select('Category', 'category', categories, channel === 'Shopify' ? 'Sales' : 'General') +
      area('Customer message', 'body') +
      submit('Create ticket') +
      '</form>',
  )
}
function entry(t) {
  return `<button class="entry ${t.id === active && isInbox() ? 'selected' : ''}" data-do="ticket" data-value="${t.id}">
 <div class="between"><b>${t.starred ? '★ ' : ''}${t.unread ? '● ' : ''}${h(t.name)}</b>${tag(t.status, due(t) ? 'red' : t.status === 'Waiting' ? 'warn' : '')}</div>
 <p>${h(t.subject || t.messages.at(-1).body)}</p><small>${h(channelOf(t))} · ${h(t.category)} · ${h(person(t.owner))} ${t.due ? ' · ' + h(t.due) : ''}</small></button>`
}
function overview() {
  const ts = w.tickets,
    count = (x) => ts.filter((t) => t.status === x).length
  const stats = [
    ['Unresolved', ts.length - count('Resolved'), 'All active tickets'],
    ['Due now', ts.filter(due).length, 'Today and overdue'],
    ['Outstanding', money(ts.reduce((s, t) => s + t.amount, 0)), 'Recorded balances'],
    ['Resolved', count('Resolved'), 'All time'],
  ]
  const workload = agents().map(([id, name]) => [
    h(name),
    ...statuses.map((s) => ts.filter((t) => t.owner === id && t.status === s).length),
  ])
  const chart = categories
    .map((c) => {
      const n = ts.filter((t) => t.category === c).length
      return `<div class="between">${c}<b>${n}</b></div><progress max="${ts.length || 1}" value="${n}"></progress>`
    })
    .join('')
  return `<div class="stack"><div class="stats">${stats.map(([a, b, c]) => `<div class="card stat"><small>${a}</small><strong>${b}</strong><small>${c}</small></div>`).join('')}</div>
 <div class="grid">${card(
   'Needs attention',
   ts
     .filter((t) => t.status !== 'Resolved')
     .sort(
       (a, b) =>
         Number(!!due(b)) - Number(!!due(a)) ||
         Number(b.priority === 'High') - Number(a.priority === 'High'),
     )
     .slice(0, 5)
     .map(entry)
     .join('') || empty,
 )}
 ${card('Tickets by category', chart)}</div>${card('Team workload', table(['Assigned to', ...statuses], workload))}</div>`
}
function filtered() {
  return w.tickets.filter(
    (t) =>
      (!channelPages.includes(page) || channelOf(t) === page) &&
      (filter === 'Archived' || !t.archived || page === 'Reports') &&
      (filter === 'All' ||
        (filter === 'Starred' && t.starred) ||
        (filter === 'Unread' && t.unread) ||
        (filter === 'Archived' && t.archived) ||
        filter === t.status ||
        (filter === 'Mine' && t.owner === w.me.email) ||
        (filter === 'Due' && due(t)) ||
        (filter === 'Unassigned' && !t.owner)) &&
      (!day || t.messages.some((m) => localDate(m.time) === day)) &&
      [
        channelOf(t),
        t.address,
        t.subject,
        t.kind,
        t.tracking,
        t.returnState,
        t.id,
        t.name,
        t.phone,
        t.order,
        t.category,
        ...t.messages.map((m) => m.body),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  )
}
function editor(t) {
  return `<form data-action="edit"><div class="pair">
 ${select('Assigned to', 'owner', agents(), t.owner)}${select('Status', 'status', statuses, t.status)}
 ${select('Category', 'category', categories, t.category)}${select('Priority', 'priority', ['Normal', 'High'], t.priority)}
 ${field('Follow-up', 'due', t.due, 'date')}${field('Order / invoice', 'order', t.order)}
 ${select('Order stage', 'stage', ['New', 'Confirmed', 'Shipped', 'Delivered', 'Returned'], t.stage)}
 ${field('Balance due · ₹', 'amount', t.amount, 'number', 'min="0" step="0.01"')}</div>
 ${channelOf(t) === 'Shopify' ? field('Tracking number', 'tracking', t.tracking || '') + select('Return status', 'returnState', ['None', 'Requested', 'Approved', 'Received', 'Refunded', 'Declined'], t.returnState) : ''}
 ${area('Internal note', 'note', t.note)}
 <label><input type="checkbox" name="consent" ${t.consent ? 'checked' : ''}> Customer agreed to messages</label>
 ${submit('Save details')}${owner() ? btn('Delete ticket', 'delete', t.id, 'danger') : ''}</form>`
}
function inbox() {
  const items = filtered()
  if (!items.some((t) => t.id === active)) active = items[0]?.id || ''
  const t = current()
  const queue = `<div class="card stack">${field('Search tickets or messages', 'query', query, 'search') + select('Show', 'filter', ['All', ...statuses, 'Mine', 'Due', 'Unassigned', 'Unread', 'Starred', 'Archived'], filter) + field('Message date', 'day', day, 'date')}
 <div class="queue">${items.map(entry).join('') || empty}</div></div>`
  if (!t)
    return `<div class="inbox">${queue}${card('Inbox', 'Change the filters or add a ticket.')}</div>`
  return `<div class="inbox">${queue}<div class="stack"><div class="card">
 <div class="between"><div><h2>${h(t.name)}</h2><small>${h(t.phone)} · #${t.id} · ${h(t.category)}</small></div>${btn('Edit details', 'edit')}</div>
 <p>${h([channelOf(t), t.address, t.kind, t.subject, t.order, t.tracking, t.returnState].filter(Boolean).join(' · '))}</p>
 <div class="row">${btn(t.starred ? 'Unstar' : 'Star', 'flag', 'starred', 'link') + btn(t.unread ? 'Mark read' : 'Mark unread', 'flag', 'unread', 'link') + btn(t.archived ? 'Restore' : 'Archive', 'flag', 'archived', 'link')}</div>
 <div class="thread">${t.messages.map((m) => `<div class="bubble ${m.side}">${h(m.body)}<br><small>${m.side === 'in' ? 'Customer' : m.side === 'live' ? 'Cloud API · ' + h(m.delivery) : 'Simulated reply'} · ${time(m.time)}</small></div>`).join('')}</div>
 <form data-action="compose">
 ${select('Assistant language', 'language', ['English', 'Tamil', 'Tanglish'])}
 <div class="row">${btn('Summary', 'assist', 'Summary') + btn('Draft reply', 'assist', 'Reply')}<small>${w.ai ? 'Local AI' : 'Rule-based'}</small></div>
 ${select('Saved replies', 'template', [['', 'Choose a template'], ...w.templates.map((v, i) => [String(i), v.slice(0, 55)])], '')}
 ${area('Message', 'body', drafts.get(t.id) || '')}
 <div class="pair">${select('Action', 'kind', [...(t.line ? [] : [['in', 'Simulate incoming']]), ['out', 'Simulate reply'], ['schedule', 'Schedule reply']], t.consent || t.line ? 'out' : 'in')}
 ${field('Schedule time · local', 'when', '', 'datetime-local')}</div>
 <small>${t.consent ? 'Consent recorded.' : 'Edit details to record consent before replying.'} No messages leave HRH.</small>
 ${submit('Run simulation')}</form>${t.line && owner() && w.providers.send ? btn('Send live WhatsApp reply', 'live', t.id, 'danger') : ''}</div>
 ${card('Ticket summary', `<div class="row">${tag(t.status)} ${tag(t.priority, t.priority === 'High' ? 'warn' : '')} ${h(person(t.owner))} · ${h(t.due || 'No follow-up')}</div><p>${h(t.order)} · ${h(t.stage)} · ${money(t.amount)} due</p><p>${h(t.note)}</p>`)}
 </div></div>`
}
function orders() {
  return card(
    'Orders and collections',
    table(
      ['Customer', 'Reference', 'Stage', 'Due', 'Follow-up', 'Action'],
      w.tickets.map((t) => [
        link(t),
        h(t.order || '—'),
        h(t.stage),
        money(t.amount),
        h(t.due || '—'),
        t.amount ? btn('Draft reminder', 'remind', t.id) : '—',
      ]),
    ),
  )
}
function customers() {
  const groups = new Map()
  for (const t of w.tickets) {
    const key = t.phone.replace(/\D/g, '') || t.name.toLowerCase()
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(t)
  }
  return card(
    'Customer directory',
    table(
      ['Customer', 'Phone', 'Tickets', 'Outstanding', 'History'],
      [...groups.values()].map((ts) => [
        h(ts[0].name),
        h(ts[0].phone || '—'),
        ts.length,
        money(ts.reduce((sum, t) => sum + t.amount, 0)),
        ts.map((t) => btn('#' + t.id, 'ticket', t.id, 'link')).join(' '),
      ]),
    ),
  )
}
function schedule() {
  return `<div class="stack">${card(
    'Follow-ups',
    w.tickets
      .filter((t) => t.due && t.status !== 'Resolved')
      .sort((a, b) => a.due.localeCompare(b.due))
      .map(entry)
      .join('') || empty,
  )}
 ${card(
   'Scheduled simulations',
   table(
     ['Customer', 'Local time', 'Message', 'Status', ''],
     w.jobs.map((j) => [
       link(w.tickets.find((t) => t.id === j.ticket)),
       time(j.when),
       h(j.body.slice(0, 60)),
       h(j.state),
       j.state === 'Scheduled' && (manager() || j.by === w.me.email)
         ? btn('Cancel', 'cancel', j.id)
         : '',
     ]),
   ),
 )}</div>`
}
function automations() {
  const list = (items, key) =>
    items
      .map(
        (v, i) =>
          `<div class="entry between"><span>${h(v)}</span>${manager() ? btn('Remove', 'remove', key + '-' + i) : ''}</div>`,
      )
      .join('') || empty
  return `<div class="pair">${card(
    'Route incoming messages',
    `<p class="muted">The first keyword match assigns the ticket and sets high priority.</p>${list(
      w.rules.map((r) => r.keyword + ' → ' + r.category + ' · ' + person(r.owner)),
      'rules',
    )}
 ${manager() ? `<form data-action="rule">${field('Keyword', 'keyword') + select('Category', 'category', categories) + select('Assign to', 'owner', agents()) + submit('Add rule')}</form>` : ''}`,
  )}
 ${card('Reply templates', list(w.templates, 'templates') + (manager() ? `<form data-action="template">${area('New template', 'body') + submit('Save template')}</form>` : ''))}</div>`
}
function team() {
  return `<div class="stack">${card(
    'Team members',
    table(
      ['Name', 'Email', 'Role', 'Status', ''],
      w.team.map((u) => [
        h(u.name),
        h(u.email),
        h(u.role),
        u.active ? 'Active' : 'Disabled',
        owner() && u.role !== 'Owner' ? btn(u.active ? 'Disable' : 'Enable', 'toggle', u.email) : '',
      ]),
    ),
  )}
 ${owner() ? card('Invite a teammate', `<form data-action="invite"><div class="pair">${field('Email', 'email', '', 'email', 'required') + select('Permissions', 'role', ['Agent', 'Manager'])}</div><small>The code is valid for 24 hours. Share it privately. No invitation email is sent.</small>${submit('Generate invitation')}</form>`) : ''}</div>`
}
function reports() {
  const items = filtered()
  return `<div class="stack">${card(
    'Daily operations',
    `<div class="pair">${field('Message date', 'day', day, 'date') + select('Show', 'filter', ['All', ...statuses, 'Mine', 'Due', 'Unassigned', 'Unread', 'Starred', 'Archived'], filter)}</div>
 <div class="between"><p>${items.length} tickets · ${money(items.reduce((s, t) => s + t.amount, 0))} outstanding</p>${btn('Export CSV', 'csv')}</div>
 ${table(
   ['Customer', 'Category', 'Assigned to', 'Status', 'Last activity'],
   items.map((t) => [
     link(t),
     h(t.category),
     h(person(t.owner)),
     h(t.status),
     time(t.messages.at(-1).time),
   ]),
 )}`,
  )}
 ${
   manager()
     ? card(
         'Activity log',
         table(
           ['Time', 'Member', 'Action'],
           w.log.map((x) => [time(x.time), h(x.actor), h(x.action)]),
         ),
       )
     : ''
 }</div>`
}
function settings() {
  const p = w.providers
  const flag = (k) => (p[k] ? 'Configured' : 'Off')
  return (
    '<div class="stack">' +
    card(
      'Workspace',
      '<p>' +
        h(w.company) +
        ' · ' +
        h(w.me.email) +
        ' · ' +
        h(w.me.role) +
        '</p>' +
        (owner()
          ? '<form data-action="brand">' +
            field('Company', 'company', w.company) +
            field('Product name', 'brand', w.brand || 'HRH') +
            submit('Save branding') +
            '</form><small>Workspace ID for local configuration</small><p>' +
            h(w.workspace) +
            '</p>'
          : ''),
    ) +
    card(
      'Account security',
      w.mfa
        ? '<form data-action="otpDisable">' +
            field('Fresh authenticator code', 'code') +
            submit('Disable authenticator') +
            '</form>'
        : btn('Set up authenticator', 'otpStart'),
    ) +
    (owner() && !hosted
      ? card(
          'Read-only reporting',
          '<p>Share aggregate totals with a local desktop assistant. Creating a key replaces the previous one.</p>' +
            btn('Generate key', 'reportKey') +
            (w.reporting ? btn('Revoke key', 'revoke') : ''),
        )
      : '') +
    card(
      'Assistant · ' + (w.ai ? 'Local Ollama' : 'Rule-based'),
      manager()
        ? '<form data-action="knowledge"><label>Reference for local AI<textarea name="knowledge" maxlength="6000">' +
            h(w.knowledge) +
            '</textarea></label>' +
            submit('Save reference') +
            '</form>'
        : 'Ask a manager to update the reference.',
    ) +
    (hosted
      ? card(
          'Online demo',
          'Only sample messaging is available. Temporary storage resets on service replacement.',
        )
      : card(
          'Integrations',
          table(
            ['Provider', 'Status'],
            [
              ['WhatsApp inbound', flag('inbound')],
              ['WhatsApp replies', flag('send')],
              ['Shopify orders', flag('shopify')],
              ['Google Sheets', flag('sheets')],
              ['Razorpay test', flag('billing')],
            ],
          ) +
            (owner() && p.sheets ? btn('Append report to Sheets', 'sheets') : '') +
            '<p class="muted">Configure providers privately on the server. See README.md.</p>',
        ) +
        card(
          'Plan simulator',
          '<p>Current demo plan · ' +
            h(w.plan) +
            '. No charges.</p>' +
            (owner()
              ? '<form data-action="plan">' +
                select('Plan', 'plan', ['Starter', 'Professional', 'Business'], w.plan) +
                submit('Save demo plan') +
                '</form>'
              : '') +
            (w.subscription
              ? '<p>Razorpay test · ' +
                h(w.subscription.status) +
                '</p><a target="_blank" rel="noreferrer" href="' +
                h(w.subscription.url) +
                '">Test checkout</a>'
              : owner() && p.billing
                ? btn('Create test subscription', 'subscribe')
                : ''),
        )) +
    '</div>'
  )
}
// Exports are read only in this tab. Never put them in CRM state, telemetry or API calls.
function parseExport(raw, order = 'DMY') {
  const rows = []
  for (const original of raw.split(/\r\n?|\n/)) {
    const line = original
      .replace(/[\u200e\u200f\ufeff\u202a-\u202e]/g, '')
      .replace(/[\u202f\u00a0]/g, ' ')
    const m = line.match(
      /^\[?(\d{1,4})[\/.-](\d{1,2})[\/.-](\d{1,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?\s*m\.?)?(?:\]\s*|\s+[-–]\s+)(.*)$/i,
    )
    if (m) {
      const [, a, b, c, hr, min, sec, period, tail] = m
      let [y, month, d] = a.length === 4 ? [+a, +b, +c] : order === 'MDY' ? [+c, +a, +b] : [+c, +b, +a]
      if (y < 100) y += 2000
      if (month > 12 && d <= 12 && a.length !== 4) [month, d] = [d, month]
      const date = new Date(Date.UTC(y, month - 1, d))
      if (
        date.getUTCFullYear() === y &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === d &&
        +min < 60 &&
        Number(sec || 0) < 60 &&
        (period ? +hr >= 1 && +hr <= 12 : +hr < 24)
      ) {
        const split = tail.indexOf(': ')
        rows.push({
          date: date.toISOString().slice(0, 10),
          clock: hr + ':' + min + (sec ? ':' + sec : '') + (period ? ' ' + period : ''),
          sender: split > 0 ? tail.slice(0, split) : 'System',
          body: split > 0 ? tail.slice(split + 2) : tail,
        })
        continue
      }
    }
    if (!rows.length) rows.push({ date: '', clock: '', sender: 'Unparsed', body: original })
    else rows.at(-1).body += '\n' + original
  }
  return rows
}
const historyView = {
  files: [],
  index: 0,
  mode: 'inbox',
  search: '',
  sender: '',
  from: '',
  to: '',
  offset: 0,
  starred: false,
  order: 'DMY',
}
function resetHistory(clear = false) {
  Object.assign(historyView, { search: '', sender: '', from: '', to: '', offset: 0, starred: false })
  if (clear) Object.assign(historyView, { files: [], index: 0, mode: 'inbox' })
}
function archiveMatches() {
  const state = historyView,
    file = state.files[state.index]
  if (!file) return []
  const query = state.search.toLowerCase(),
    sender = state.sender.toLowerCase()
  return file.rows.filter(
    (m) =>
      (!state.starred || file.stars.has(m)) &&
      (!state.from || m.date >= state.from) &&
      (!state.to || (m.date && m.date <= state.to)) &&
      m.sender.toLowerCase().includes(sender) &&
      (!query || (m.sender + ' ' + m.body).toLowerCase().includes(query)),
  )
}
function archivePanel() {
  const v = historyView,
    file = v.files[v.index]
  const load = card(
    'Open WhatsApp history',
    `<p>In WhatsApp on your phone, export each chat without media. Extract ZIP files first. Select one or more .txt files here.</p>
 <div class="pair">${select(
   'Date order in the file',
   'waOrder',
   [
     ['DMY', 'Day / month / year'],
     ['MDY', 'Month / day / year'],
   ],
   v.order,
 )}
 <label>Chat exports<input type="file" multiple accept=".txt,text/plain" name="waFiles"></label></div>
 <small>Read-only · 25 MiB per file, 50 MiB total. Files stay in this browser tab until refresh or sign-out. Only use chats you have permission to open. Missing messages and media cannot be recovered here.</small>`,
  )
  if (!file) return load
  const matches = archiveMatches()
  const size = 60,
    last = Math.max(0, Math.floor((matches.length - 1) / size) * size)
  v.offset = Math.min(v.offset, last)
  const pageRows = matches.slice(v.offset, v.offset + size)
  const files = v.files
    .map(
      (x, i) =>
        `<button class="entry ${i === v.index ? 'selected' : ''}" data-do="waFile" data-value="${i}"><b>${h(x.name)}</b><small>${x.count.toLocaleString()} dated entries · ${h(x.first)} – ${h(x.last)}</small></button>`,
    )
    .join('')
  const nav = `<div class="row">${btn('Oldest', 'waPage', 0) + btn('Previous', 'waPage', Math.max(0, v.offset - size)) + btn('Next', 'waPage', Math.min(last, v.offset + size)) + btn('Latest', 'waPage', last)}</div>`
  return `<div class="stack">${load}<div class="inbox"><div class="card"><h2>Opened files · ${v.files.length}</h2><div class="queue">${files}</div>${btn('Clear files', 'waClear', '', 'danger')}</div>
 <div class="card stack"><div class="between"><h2>${h(file.name)}</h2>${btn('Save original .txt', 'waSave')}</div>
 <small>${file.first ? file.first + ' through ' + file.last + ' · ' + file.order + ' · Dates as exported' : 'Dates not recognized. Try a different date order and reopen the file. Raw text follows.'}</small>
 <div class="pair">${field('Search messages', 'waSearch', v.search, 'search') + field('Sender', 'waSender', v.sender, 'search') + field('From', 'waFrom', v.from, 'date') + field('Through', 'waTo', v.to, 'date')}</div>
 <div class="row">${btn(v.starred ? 'Show all' : 'Starred only', 'waStars') + btn('Reset filters', 'waReset')}</div>
 <p>${matches.length ? v.offset + 1 + '–' + (v.offset + pageRows.length) + ' of ' : ''}${matches.length.toLocaleString()} matching entries</p>${nav}
 <div class="thread archive">${pageRows.map((m, i) => `<div class="bubble"><div class="between"><b>${h(m.sender)}</b>${btn(file.stars.has(m) ? '★ Unstar' : '☆ Star', 'waStar', i, 'link')}</div><small>${h(m.date)} ${h(m.clock)}</small><div>${h(m.body)}</div></div>`).join('') || empty}</div></div></div></div>`
}
function whatsapp() {
  const archived = historyView.mode === 'archive'
  return `<div class="stack"><div class="card between"><div><h2>WhatsApp</h2><p>${w.providers.inbound ? 'Business API configured' : 'API not connected · Practice with simulated chats or open an exported chat.'}</p></div>
 <div class="row">${btn('Chats', 'waMode', 'inbox', archived ? '' : 'primary') + btn('Older chats', 'waMode', 'archive', archived ? 'primary' : '') + btn('API setup', 'waSetup')}</div></div>
 ${archived ? archivePanel() : inbox()}</div>`
}
async function readExports(input) {
  const v = historyView,
    files = Array.from(input.files),
    session = w?.tab,
    collection = v.files
  let total = collection.reduce((n, f) => n + f.file.size, 0)
  for (const f of files) {
    if (!/\.txt$/i.test(f.name) || f.size > 25 * 1024 * 1024 || total + f.size > 50 * 1024 * 1024) {
      toast('Choose .txt files within the size limits.')
      continue
    }
    const order = v.order,
      raw = await f.text()
    if (w?.tab !== session || collection !== v.files) return
    const rows = parseExport(raw, order)
    let first = '',
      last = '',
      count = 0
    for (const m of rows)
      if (m.date) {
        count++
        if (!first || m.date < first) first = m.date
        if (m.date > last) last = m.date
      }
    v.files.push({ file: f, order, name: f.name, rows, first, last, count, stars: new Set() })
    total += f.size
    v.index = v.files.length - 1
  }
  resetHistory()
  render()
}
function archiveAction(a, value) {
  const v = historyView,
    file = v.files[v.index]
  if (a === 'waSetup')
    return popup(
      'WhatsApp Business API',
      '<p>Live WhatsApp is disabled in this demo. You can test the inbox and browse exported chats without an API.</p><p>Later, connect an official business number and verified webhook on a separate production service. Do not paste access tokens here. A future connection cannot guarantee previous history.</p>',
    )
  if (a === 'waMode') v.mode = value
  if (a === 'waFile') {
    v.index = Number(value)
    resetHistory()
  }
  if (a === 'waClear') {
    resetHistory(true)
    v.mode = 'archive'
  }
  if (a === 'waPage') v.offset = Number(value)
  if (a === 'waReset') resetHistory()
  if (a === 'waStars') {
    v.starred = !v.starred
    v.offset = 0
  }
  if (a === 'waStar') {
    const m = archiveMatches()[v.offset + Number(value)]
    if (file.stars.has(m)) file.stars.delete(m)
    else file.stars.add(m)
  }
  if (a === 'waSave') {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file.file)
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 2000)
    return
  }
  const top = $('.archive')?.scrollTop
  render()
  if (a === 'waStar' && $('.archive')) $('.archive').scrollTop = top
}

function render() {
  const body = {
    Overview: overview,
    WhatsApp: whatsapp,
    Instagram: channelPage,
    Gmail: channelPage,
    Shopify: channelPage,
    Inbox: inbox,
    Orders: orders,
    Customers: customers,
    Schedule: schedule,
    Automations: automations,
    Reports: reports,
    Team: team,
    Settings: settings,
  }[page]()
  app.innerHTML = `<div class="shell"><aside>${w.brand && !['hrh','relay','protocal'].includes(w.brand.trim().toLowerCase()) ? '<div class="brand">' + h(w.brand) + '</div>' : brand}<div class="org">${h(w.company)}<br><small>${h(w.plan)} · Pilot</small></div>
 <nav>${Object.entries(pages)
   .map(
     ([name, path]) =>
       `<button data-do="nav" data-value="${name}" class="${name === page ? 'active' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="${path}"/></svg>${name}</button>`,
   )
   .join('')}</nav>
 <footer><div>${h(w.me.name)}<br><small>${h(w.me.role)}</small></div>${btn('Sign out', 'logout')}</footer></aside>
 <main><div class="between"><small>${h(w.company)} / ${page}</small>${tag(w.providers.send ? 'Cloud API enabled · Owner only' : hosted ? 'Temporary demo · Simulated sends' : 'Local pilot · Simulated sends', 'warn')}</div>
 <header><h1>${page === 'Overview' ? 'Good day, ' + h(w.me.name.split(' ')[0]) : page}</h1><div class="row">${btn('Refresh', 'refresh') + btn('+ New ticket', 'new', '', 'primary')}</div></header>${body}</main></div>`
  const thread = $('.thread')
  if (thread && !thread.classList.contains('archive')) thread.scrollTop = thread.scrollHeight
}
function csv() {
  const rows = [
    [
      'Ticket',
      'Channel',
      'Address',
      'Subject',
      'Interaction',
      'Tracking',
      'Return',
      'Customer',
      'Phone',
      'Order',
      'Category',
      'Status',
      'Assigned to',
      'Balance INR',
      'Due',
      'Stage',
      'Priority',
    ],
    ...filtered().map((t) => [
      t.id,
      channelOf(t),
      t.address || '',
      t.subject || '',
      t.kind || '',
      t.tracking || '',
      t.returnState || '',
      t.name,
      t.phone,
      t.order,
      t.category,
      t.status,
      person(t.owner),
      t.amount,
      t.due,
      t.stage,
      t.priority,
    ]),
  ]
  const content = rows
    .map((r) =>
      r
        .map((v) => '"' + (/^\s*[=+@-]/.test(v) ? "'" : '') + String(v).replaceAll('"', '""') + '"')
        .join(','),
    )
    .join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\ufeff', content], { type: 'text/csv' }))
  a.download = 'HRH-' + localDate(Date.now()) + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
async function reload() {
  const next = await api('state')
  if (w && w.tab !== next.tab) clearSession()
  w = next
  render()
}
async function save(action, data) {
  const result = await api(action, data)
  if (['in', 'out', 'schedule', 'delete'].includes(action)) drafts.delete(data.id)
  modal.close()
  w = await api('state')
  if (action === 'create') {
    if (channelPages.includes(page)) page = channelPages.includes(data.channel) ? data.channel : 'Inbox'
    if (!isInbox()) page = 'Inbox'
    historyView.mode = 'inbox'
    query = day = ''
    filter = 'All'
    active = w.tickets[0].id
  }
  render()
  if (result.recovery || result.secret)
    popup(
      result.recovery ? 'Save your recovery code' : 'Save your report key',
      '<p>Store this privately. It is shown only once. A recovery code disables the authenticator on login.</p><textarea readonly>' +
        h(result.recovery || result.secret) +
        '</textarea>',
    )
  else if (result.invite)
    popup(
      'One-time invitation',
      `<p>Sign out or open a private window on this computer. Choose Join a team and use the invited email.</p><textarea readonly>${h(result.invite)}</textarea>`,
    )
  else toast('Saved')
}
async function work(fn) {
  if (busy) return
  busy = true
  try {
    await fn()
  } catch (err) {
    toast(err.message)
  } finally {
    busy = false
  }
}
modal.addEventListener('close', () => {
  if (!modal.open) modal.replaceChildren()
})
document.addEventListener('submit', (e) => {
  e.preventDefault()
  const f = e.target,
    b = Object.fromEntries(new FormData(f))
  let a = f.dataset.action
  work(async () => {
    if (!w) {
      await api(a, b)
      return reload()
    }
    if (a === 'edit') {
      b.id = active
      b.consent = !!b.consent
    }
    if (a === 'compose') {
      a = b.kind
      b.id = active
      b.when = Date.parse(b.when)
    }
    await save(a, b)
  })
})
document.addEventListener('input', (e) => {
  if (e.target.name === 'body' && e.target.form?.dataset.action === 'compose')
    drafts.set(active, e.target.value)
  if (['waSender', 'waSearch'].includes(e.target.name)) {
    const target = e.target
    historyView[target.name === 'waSender' ? 'sender' : 'search'] = target.value
    historyView.offset = 0
    const pos = target.selectionStart
    render()
    const next = $('[name=' + target.name + ']')
    next.focus()
    next.setSelectionRange(pos, pos)
    return
  }
  if (e.target.name === 'query') {
    query = e.target.value
    const pos = e.target.selectionStart
    render()
    const q = $('[name=query]')
    q.focus()
    q.setSelectionRange(pos, pos)
  }
})
document.addEventListener('change', (e) => {
  const { name, value } = e.target
  if (name === 'channel') return newTicket(value)
  if (name === 'waFiles') return work(() => readExports(e.target))
  if (name === 'waOrder') {
    historyView.order = value
    return
  }
  if (name === 'waFrom' || name === 'waTo') {
    historyView[name === 'waFrom' ? 'from' : 'to'] = value
    historyView.offset = 0
    render()
    return
  }
  if (name === 'day' || name === 'filter') {
    if (name === 'day') day = value
    else filter = value
    render()
  }
  if (name === 'template' && value !== '') {
    drafts.set(active, w.templates[Number(value)])
    $('[name=body]').value = drafts.get(active)
  }
})
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-do]')
  if (!b) return
  const { do: a, value: v } = b.dataset
  work(async () => {
    if (a === 'login') return login(v)
    if (a === 'close') return modal.close()
    if (a === 'logout') {
      await api(a)
      clearSession()
      return login('login')
    }
    if (a === 'refresh') return reload()
    if (a === 'reportKey' && confirm('Replace any existing reporting key?')) return save(a, {})
    if (a === 'revoke') return save('reportKey', { remove: true })
    if (a === 'otpStart') {
      const result = await api(a)
      return popup(
        'Set up an authenticator',
        '<p>Add this secret manually in an authenticator app using time-based codes. Confirm within five minutes.</p><code>' +
          h(result.setup) +
          '</code><form data-action="otpFinish">' +
          field('Six-digit code', 'code') +
          submit('Enable authenticator') +
          '</form>',
      )
    }
    if (a.startsWith('wa')) return archiveAction(a, v)
    if (a === 'nav') {
      page = v
      query = day = ''
      filter = 'All'
      return render()
    }
    if (a === 'ticket' || a === 'remind') {
      if (!isInbox()) {
        query = day = ''
        filter = 'All'
      }
      if (!isInbox()) page = 'Inbox'
      active = v
      if (current()?.archived) filter = 'Archived'
      if (a === 'remind') {
        const t = current()
        drafts.set(
          v,
          'Hi ' +
            t.name +
            ', please confirm the payment status for ' +
            (t.order || 'your order') +
            '. The outstanding amount is ' +
            money(t.amount) +
            '. Thank you.',
        )
      }
      return render()
    }
    if (a === 'edit') return popup('Ticket details', editor(current()))
    if (a === 'flag') return save('flag', { id: active, key: v })
    if (a === 'new') return newTicket(channelPages.includes(page) ? page : 'Manual')
    if (a === 'delete' && confirm('Delete this ticket and all its scheduled items?')) {
      drafts.delete(v)
      return save(a, { id: v })
    }
    if (a === 'toggle') return save(a, { email: v })
    if (a === 'remove') {
      const [list, i] = v.split('-')
      return save(a, { list, index: Number(i) })
    }
    if (a === 'cancel') return save(a, { job: v })
    if (a === 'csv') return csv()
    if (a === 'sheets' && confirm('Append all ticket summaries to the configured Google Sheet?'))
      return save(a, {})
    if (a === 'subscribe' && confirm('Create a Razorpay test subscription for 12 plan cycles?'))
      return save(a, {})
    if (a === 'live') {
      const t = current(),
        body = $('[name=body]').value
      if (!body.trim()) return toast('Write a reply first.')
      if (confirm('Send a real WhatsApp message to ' + t.phone + '?\n\n' + body)) {
        await save('live', { id: t.id, confirm: t.phone, body })
        drafts.delete(t.id)
        render()
      }
      return
    }
    if (a === 'assist') {
      toast('Preparing ' + v.toLowerCase() + '…')
      const ticketId = active
      const { text } = await api(a, { id: active, task: v, language: $('[name=language]').value })
      if (active !== ticketId) return toast('Conversation changed. Draft discarded.')
      if (v === 'Summary') return popup('Conversation summary', `<p>${h(text)}</p>`)
      drafts.set(active, text)
      $('[name=body]').value = text
      $('[name=kind]').value = 'out'
      toast('Review the draft before simulating a reply.')
    }
  })
})
reload().catch((err) => {
  if (!w) {
    login('demo')
    if (err.message !== 'Sign in again') toast(err.message)
  }
})
