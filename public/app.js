'use strict'
const $ = (id) => document.getElementById(id)
const all = (s) => [...document.querySelectorAll(s)]
const show = (id, on = true) => $(id).classList.toggle('hidden', !on)
const make = (tag, text) => {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}
const value = (id) => $(id).value.trim()
const enc = encodeURIComponent
let tabId,
  toastTimer,
  stream,
  ready = false,
  phoneMode = false,
  switching = false,
  lastState
function toast(message) {
  $('toast').textContent = message
  show('toast')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => show('toast', false), 5000)
}
const run = (fn) => async (e) => {
  try {
    await fn(e)
  } catch (err) {
    toast(err.message)
  }
}
const click = (id, fn) => ($(id).onclick = run(fn))
function screen(name) {
  for (const id of ['startup', 'loginScreen', 'authScreen', 'appShell'])
    show(id, id === name)
}
async function api(path, body, method = body ? 'POST' : 'GET') {
  const label = path.split(/[/?]/)[0]
  let res
  try {
    res = await fetch('/api/' + path, {
      cache: 'no-store',
      signal: AbortSignal.timeout(method === 'GET' ? 30000 : 120000),
      method,
      headers: {
        Accept: 'application/json',
        ...(tabId ? { 'X-WA-Tab': tabId } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: JSON.stringify(body),
    })
  } catch {
    throw Error(
      'Connection lost during ' + label + '. Check the result before retrying.',
    )
  }
  if (!res.headers.get('content-type')?.includes('application/json'))
    throw Error(
      'Unexpected response for ' +
        label +
        ' (HTTP ' +
        res.status +
        '). Check the connection.',
    )
  if (res.status === 401 && path !== 'auth/login') {
    stream?.close()
    screen('loginScreen')
    location.reload()
    throw Error('Session expired')
  }
  const data = await res.json()
  if (!res.ok) throw Error(data.error || 'Request failed')
  return data
}
let pollTimer,
  pollFailures = 0,
  stateRevision = 0
function pollPairing(delay = 5000) {
  clearTimeout(pollTimer)
  if (ready || !lastState) return
  pollTimer = setTimeout(async () => {
    if (document.hidden) return
    const revision = stateRevision
    try {
      const next = await api('status')
      if (revision === stateRevision && !ready) renderState(next)
    } catch (err) {
      if (revision !== stateRevision || ready) return
      pollFailures++
      $('authStatusText').textContent = err.message + ' Reconnecting…'
      show('qrBox', false)
      show('pairCodeDisplay', false)
      $('requestPairBtn').disabled = $('togglePairModeBtn').disabled = true
      pollPairing(Math.min(15000, 2000 * pollFailures))
    }
  }, delay)
}
async function boot() {
  const check = await api('auth/check')
  if (tabId && tabId !== check.tab) return location.reload()
  tabId = check.tab
  if (!check.authenticated) {
    screen('loginScreen')
    $('loginPasswordInput').focus()
    return
  }
  all('.lock').forEach((b) => {
    b.classList.toggle('hidden', !check.authRequired)
    b.onclick = run(async () => {
      await api('auth/logout', {})
      stream?.close()
      location.reload()
    })
  })
  renderState(await api('status'))
  stream?.close()
  stream = new EventSource('/api/events' + (tabId ? '?tab=' + enc(tabId) : ''))
  stream.addEventListener('state', (e) => renderState(JSON.parse(e.data)))
  stream.addEventListener('pair_error', (e) =>
    toast(JSON.parse(e.data).message),
  )
  stream.addEventListener('bulk_update', (e) => track(JSON.parse(e.data)))
  for (const type of [
    'message',
    'message_ack',
    'message_edit',
    'message_revoke',
    'unread_count',
  ])
    stream.addEventListener(type, () => scheduleRefresh())
  const current = stream
  stream.onerror = () => {
    if (current !== stream) return
    if (!ready) pollPairing(1000)
    if (current.readyState === EventSource.CLOSED) {
      setTimeout(() => {
        if (current === stream) start()
      }, 5000)
    }
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && lastState && !ready) pollPairing(0)
})
async function start() {
  try {
    await boot()
  } catch (err) {
    screen('startup')
    $('startup').textContent = err.message + ' Retrying…'
    setTimeout(start, 5000)
  }
}
$('loginForm').onsubmit = async (e) => {
  e.preventDefault()
  const input = $('loginPasswordInput'),
    button = e.target.querySelector('button')
  button.disabled = true
  $('loginError').textContent = ''
  try {
    await api('auth/login', { password: input.value })
    await start()
  } catch (err) {
    $('loginError').textContent = err.message
  } finally {
    input.value = ''
    button.disabled = false
  }
}
let lastPairPhase
function renderState(state) {
  stateRevision++
  pollFailures = 0
  lastState = state
  const wasReady = ready
  ready = state.phase === 'ready'
  pollPairing()
  if (wasReady && !ready) {
    location.reload()
    return
  }
  if (!ready) clearPreviews()
  screen(ready ? 'appShell' : 'authScreen')
  if (ready) {
    if (state.me) avatar($('meAvatar'), state.me)
    $('meName').textContent = state.me?.name || 'WhatsApp'
    $('mePhone').textContent = state.me?.id?.split('@')[0] || 'Connected'
    $('qrImage').removeAttribute('src')
    $('pairCodeDisplay').textContent = ''
    scheduleRefresh()
    return
  }
  if (state.phase === 'pairing') phoneMode = true
  if (
    state.phase !== 'pairing' &&
    (state.phase !== 'qr' || lastPairPhase === 'pairing')
  )
    phoneMode = false
  lastPairPhase = state.phase
  $('requestPairBtn').disabled = switching || !state.canPair
  $('togglePairModeBtn').disabled = switching || !state.canPair
  $('authStatusText').textContent = state.lastError ||
    (phoneMode && state.phase === 'qr' ? 'Enter your phone number with the country code.' : state.status)
  show('loadingBarWrap', state.loadingPercent != null &&
    ['starting', 'authenticated'].includes(state.phase))
  $('loadingBarFill').style.width = Number(state.loadingPercent) + '%'
  show('qrBox', !phoneMode && !!state.qrDataUrl)
  if (state.qrDataUrl) $('qrImage').src = state.qrDataUrl
  else $('qrImage').removeAttribute('src')
  show('pairBox', phoneMode)
  $('togglePairModeBtn').textContent = phoneMode
    ? 'Use QR code'
    : 'Link with phone number instead'
  $('pairCodeDisplay').textContent = state.pairingCode || ''
  show('pairCodeDisplay', !!state.pairingCode)
}
async function switchPairing(path, body) {
  switching = true
  renderState(lastState)
  try {
    await api(path, { ...body, background: true })
  } finally {
    switching = false
    // Reconcile dropped replies with a read. Never auto-repeat a pairing request.
    if (!ready) pollPairing(300)
  }
}
click('togglePairModeBtn', async () => {
  if (lastState.phase === 'pairing') {
    await switchPairing('pair-cancel', {})
    return
  }
  phoneMode = !phoneMode
  renderState(lastState)
})
click('requestPairBtn', () =>
  switchPairing('pair-code', { phone: value('pairPhoneInput') }),
)
click('restartBtn', () => api('restart', {}))
click('stopAuthBtn', async () => {
  if (confirm('Stop this helper for all connected browsers?')) {
    await api('stop', {})
    stream.close()
    clearTimeout(pollTimer)
    screen('startup')
    $('startup').textContent = 'Helper stopped. Reload to reconnect.'
  }
})
click(
  'themeBtn',
  () =>
    (document.body.dataset.theme =
      document.body.dataset.theme === 'dark' ? 'light' : 'dark'),
)
click('embedSettingsBtn', () => {
  $('modalTitle').textContent = 'Account'
  const logout = make('button', 'Unlink WhatsApp')
  logout.onclick = run(async () => {
    if (confirm('Unlink this WhatsApp device for everyone?')) {
      await api('logout', {})
      location.reload()
    }
  })
  $('modalBody').replaceChildren(
    make(
      'p',
      'Use Lock to end this browser session. Unlinking also disconnects the server.',
    ),
    logout,
  )
  show('modalOverlay')
})
click('closeModalBtn', () => show('modalOverlay', false))
let chat,
  filter = 'all',
  historyOffset = 0,
  limit = 40,
  chatSeq = 0,
  msgSeq = 0,
  refreshTimer,
  reply
const pathFor = (c) => 'chats/' + enc(c.id)
function scheduleRefresh() {
  // Do not restart a pending timer, or steady traffic postpones it forever.
  if (refreshTimer) return
  refreshTimer = setTimeout(
    run(async () => {
      refreshTimer = null
      if (ready) await Promise.all([loadChats(), loadMessages()])
    }),
    300,
  )
}
const photoCache = new Map()
const pendingPhotos = new Map()
let fetchingPhotos = 0
function paintPhoto(el, url) {
  if (!url?.startsWith('https://')) return
  const image = new Image()
  image.alt = ''
  image.referrerPolicy = 'no-referrer'
  image.onerror = () => image.remove()
  image.src = url
  el.append(image)
}
async function pumpPhotos() {
  for (const [id, targets] of pendingPhotos) {
    if (fetchingPhotos >= 3) return
    if (targets.loading) continue
    if (![...targets].some(el => el.isConnected && el.dataset.photo === id)) {
      pendingPhotos.delete(id)
      continue
    }
    targets.loading = true
    fetchingPhotos++
    try {
      const { url } = await api('avatar?id=' + enc(id))
      photoCache.set(id, { url, expires: Date.now() + (url ? 300000 : 60000) })
      for (const el of targets)
        if (el.isConnected && el.dataset.photo === id) paintPhoto(el, url)
    } catch {
      // Keep initials when a photo is unavailable.
    } finally {
      fetchingPhotos--
      pendingPhotos.delete(id)
    }
  }
}
const photos = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue
    photos.unobserve(target)
    const id = target.dataset.photo
    const cached = photoCache.get(id)
    if (cached?.expires > Date.now()) paintPhoto(target, cached.url)
    else {
      if (!pendingPhotos.has(id)) pendingPhotos.set(id, new Set())
      pendingPhotos.get(id).add(target)
    }
  }
  pumpPhotos()
}, { rootMargin: '120px' })
function avatar(el, c) {
  el.className = 'avatar'
  el.textContent = Array.from(c.name || '?')[0].toUpperCase()
  el.dataset.photo = c.id
  if (c.avatar) paintPhoto(el, c.avatar)
  else if (c.id) photos.observe(el)
  return el
}
async function loadChats() {
  const seq = ++chatSeq
  const chats = await api(
    'chats?filter=' + filter + '&search=' + enc(value('chatSearchInput')),
  )
  if (seq !== chatSeq) return
  const selected = chats.find(c => c.id === chat?.id)
  if (selected && selected.name !== chat.name) {
    chat = selected
    $('activeChatName').textContent = chat.name
    avatar($('activeAvatar'), chat)
  }
  for (const el of all('#chatList .avatar')) photos.unobserve(el)
  $('chatList').replaceChildren(
    ...chats.map((c) => {
      const b = make('button', '')
      const info = make('span', '')
      info.append(
        make('strong', c.name + (c.unreadCount ? ' · ' + c.unreadCount : '')),
        make('small', (c.archived ? 'Archived · ' : '') + (c.lastMessage?.body || c.user)),
      )
      b.append(avatar(make('span', ''), c), info)
      b.classList.toggle('selected', chat?.id === c.id)
      b.onclick = run(() => select(c))
      return b
    }),
  )
  if (!chats.length) $('chatList').textContent = 'No chats found'
  const n = chats.reduce((sum, c) => sum + c.unreadCount, 0)
  $('totalUnreadPill').textContent = n
  show('totalUnreadPill', n > 0)
}
function select(c) {
  clearPreviews()
  chat = c
  historyOffset = 0
  limit = 40
  clearDraft()
  $('inChatSearchInput').value = ''
  $('messageList').replaceChildren()
  $('activeChatName').textContent = c.name
  avatar($('activeAvatar'), c)
  $('chatsView').classList.add('open')
  show('activeChatWrap')
  show('emptyStage', false)
  show('chatMenu', false)
  if (c.unreadCount && lastState.config?.autoMarkSeen !== false)
    run(async () => {
      await api(pathFor(c) + '/seen', {})
      scheduleRefresh()
    })()
  return loadMessages()
}
click('mobileBackBtn', () => $('chatsView').classList.remove('open'))
click('refreshChatsBtn', loadChats)
$('chatSearchInput').oninput = run(loadChats)
all('[data-filter]').forEach(
  (b) =>
    (b.onclick = run(() => {
      filter = b.dataset.filter
      all('[data-filter]').forEach((el) =>
        el.classList.toggle('active', el === b),
      )
      return loadChats()
    })),
)
$('chatSearchInput').onkeydown = run(async (e) => {
  if (e.key !== 'Enter' || !value('chatSearchInput')) return
  const results = await api('search?q=' + enc(value('chatSearchInput')))
  show('globalSearchPanel')
  $('globalSearchList').replaceChildren(
    ...results.map((m) => {
      const b = make('button', m.body)
      b.onclick = run(() => select({ id: m.chatId, name: m.chatId }))
      return b
    }),
  )
  if (!results.length) $('globalSearchList').textContent = 'No results'
})
click('closeGlobalSearchBtn', () => show('globalSearchPanel', false))
const previews = new Map()
function discardPreview(id) {
  const entry = previews.get(id)
  entry.observer?.disconnect()
  if (entry.url) URL.revokeObjectURL(entry.url)
  previews.delete(id)
}
function clearPreviews() {
  for (const id of previews.keys()) discardPreview(id)
}
function attachmentName(m) {
  const extension = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp','application/pdf':'pdf',
    'audio/ogg':'ogg','audio/mpeg':'mp3','video/mp4':'mp4'}[m.mimetype?.split(';')[0]]
  return m.filename || (extension ? 'attachment.' + extension : m.type)
}
function attachmentCard(m) {
  if (m.restricted) return make('small', 'Open this private attachment in WhatsApp')
  if (previews.has(m.id)) return previews.get(m.id).node
  const node = make('div', '')
  node.className = 'attachment-card'
  const entry = { node }
  previews.set(m.id, entry)
  const title = make('strong', attachmentName(m) +
    (m.filesize ? ' · ' + Math.ceil(m.filesize / 1024).toLocaleString() + ' KB' : ''))
  const open = make('button', 'Preview file')
  node.append(title, open)
  const preview = async () => {
    if (open.disabled || previews.get(m.id) !== entry) return
    entry.observer?.disconnect()
    open.disabled = true
    open.textContent = 'Loading…'
    try {
      const media = await api('messages/' + enc(m.id) + '/media')
      if (previews.get(m.id) !== entry) return
      const raw = atob(media.data)
      const mime = (media.mimetype || '').split(';')[0].trim().toLowerCase()
      const image = /^image\/(jpeg|png|webp|gif)$/.test(mime)
      const pdf = mime === 'application/pdf' && raw.startsWith('%PDF-')
      const player = /^(audio\/(ogg|mpeg|mp4|wav|webm)|video\/(mp4|webm))$/.test(mime)
      const blob = new Blob([Uint8Array.from(raw, c => c.charCodeAt(0))],
        { type: image || pdf || player ? mime : 'application/octet-stream' })
      entry.url = URL.createObjectURL(blob)
      const download = make('a', 'Download')
      download.href = entry.url
      download.download = media.filename || attachmentName({ ...m, mimetype: mime })
      const box = $('messageList')
      const bottom = box.scrollHeight - box.scrollTop - box.clientHeight < 50
      if (image || pdf || player) {
        const el = make(image ? 'img' : pdf ? 'object' : mime.split('/')[0], '')
        if (pdf) {
          el.type = 'application/pdf'
          el.data = entry.url
          el.textContent = 'PDF preview unavailable in this browser.'
        } else {
          if (image) el.alt = attachmentName(m)
          else el.controls = true
          el.src = entry.url
        }
        node.insertBefore(el, open)
      }
      open.replaceWith(download)
      if (bottom) box.scrollTop = box.scrollHeight
    } catch {
      open.disabled = false
      open.textContent = 'Preview unavailable · Retry'
    }
  }
  open.onclick = preview
  if (['image','sticker'].includes(m.type) && m.filesize <= 3 * 1024 * 1024 && window.IntersectionObserver) {
    entry.observer = new IntersectionObserver(([item]) => {
      if (item.isIntersecting) preview()
    }, { root: $('messageList') })
    entry.observer.observe(node)
  }
  return node
}
function ticks(n) {
  return n >= 2 ? '✓✓' : n === 1 ? '✓' : n === 0 ? '◷' : ''
}
async function loadMessages() {
  if (!chat) return
  const seq = ++msgSeq
  const messages = await api(pathFor(chat) + '/messages?limit=' + limit + '&offset=' + historyOffset)
  if (seq !== msgSeq) return
  show('latestMsgsBtn', historyOffset > 0)
  $('loadMoreMsgsBtn').disabled = messages.length < limit
  const box = $('messageList'),
    bottom = box.scrollHeight - box.scrollTop - box.clientHeight < 50,
    oldHeight = box.scrollHeight
  const query = value('inChatSearchInput').toLowerCase()
  box.replaceChildren(
    ...messages
      .filter((m) => (m.body + ' ' + (m.filename || '')).toLowerCase().includes(query))
      .map((m) => {
        const a = make('article', m.body || (m.hasMedia ? '' : '[' + m.type + ']'))
        if (m.hasMedia) a.prepend(attachmentCard(m))
        if (m.fromMe) a.className = 'mine'
        if (m.author) a.prepend(make('small', m.author.split('@')[0]))
        const meta = make(
          'small',
          new Date(m.timestamp * 1000).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          }) +
            ' ' +
            (m.fromMe ? ticks(m.ack) : ''),
        )
        if (m.ack >= 3) meta.className = 'blue'
        const btn = make('button', '⋯')
        btn.title = 'Message actions'
        btn.onclick = run(() => messageActions(m))
        meta.append(btn)
        a.append(meta)
        return a
      }),
  )
  for (const [id, entry] of previews) if (!entry.node.isConnected) discardPreview(id)
  if (bottom) box.scrollTop = box.scrollHeight
  else if (oldHeight < box.scrollHeight && limit > 40)
    box.scrollTop += box.scrollHeight - oldHeight
}
function messageActions(m) {
  $('modalTitle').textContent = 'Message actions'
  const actions = {
    Reply: () => {
      reply = m.id
      $('replyBannerText').textContent = m.body
      show('replyBar')
      $('composerInput').focus()
    },
    React: () => change('react', 'reaction', 'Emoji'),
    Forward: () =>
      change('forward', 'targetChatId', 'Recipient phone or chat ID'),
    Star: () => api('messages/star', { messageId: m.id, star: !m.isStarred }),
    Delete: () =>
      confirm('Delete this message for me?') &&
      api('messages/delete', { messageId: m.id, everyone: false }),
    Info: async () =>
      alert(
        JSON.stringify(await api('messages/' + enc(m.id) + '/info'), null, 2),
      ),
  }
  function change(action, key, label) {
    const input = prompt(label)
    if (input)
      return api('messages/' + action, { messageId: m.id, [key]: input })
  }
  if (m.fromMe) actions.Edit = () => change('edit', 'text', 'New text')
  if (m.hasMedia && !m.restricted)
    actions.Download = async () => {
      const media = await api('messages/' + enc(m.id) + '/media')
      const a = make('a', 'Download')
      a.download = media.filename || attachmentName(m)
      a.href = 'data:application/octet-stream;base64,' + media.data
      a.click()
    }
  $('modalBody').replaceChildren(
    ...Object.entries(actions).map(([label, fn]) => {
      const b = make('button', label)
      b.onclick = run(async () => {
        show('modalOverlay', false)
        await fn()
        scheduleRefresh()
      })
      return b
    }),
  )
  show('modalOverlay')
}
click('loadMoreMsgsBtn', () => {
  if (limit < 300) limit = Math.min(300, limit + 40)
  else {
    historyOffset += 260
    $('messageList').replaceChildren()
  }
  return loadMessages()
})
click('latestMsgsBtn', () => {
  historyOffset = 0
  limit = 40
  $('messageList').replaceChildren()
  return loadMessages()
})
click('searchInChatBtn', () => show('inChatSearchBar'))
$('inChatSearchInput').oninput = run(loadMessages)
click('closeInChatSearchBtn', () => {
  show('inChatSearchBar', false)
  $('inChatSearchInput').value = ''
  return loadMessages()
})
for (const id of ['openInfoBtn', 'chatInfoToggleBtn'])
  click(id, async () =>
    alert(JSON.stringify(await api(pathFor(chat) + '/details'), null, 2)),
  )
click('chatMenuBtn', () => $('chatMenu').classList.toggle('hidden'))
all('[data-chat-action]').forEach(
  (b) =>
    (b.onclick = run(async () => {
      const c = chat,
        action = b.dataset.chatAction
      show('chatMenu', false)
      if (
        ['clear', 'delete'].includes(action) &&
        !confirm(action + ' chat ' + c.name + '?')
      )
        return
      if (action === 'delete') {
        await api(pathFor(c), undefined, 'DELETE')
        location.reload()
        return
      }
      const flag = { pin: 'pinned', archive: 'archived', mute: 'isMuted' }[
        action
      ]
      const next = !c[flag]
      await api(pathFor(c) + '/' + action, flag ? { [action]: next } : {})
      if (flag) c[flag] = next
      scheduleRefresh()
    })),
)
click('newChatBtn', async () => {
  const target = prompt('Phone with country code')
  if (target) {
    const result = await api('contacts/resolve', { target })
    await select({ id: result.chatId, name: target })
  }
})
click('newGroupBtn', async () => {
  const title = prompt('Group name'),
    numbers = title && prompt('Participant phone numbers, separated by commas')
  if (numbers) {
    await api('groups', {
      title,
      participants: numbers.split(',').map((s) => s.trim()),
    })
    scheduleRefresh()
  }
})
function clearDraft() {
  $('composerInput').value = ''
  $('mediaFileInput').value = ''
  reply = null
  for (const id of ['attachBar', 'replyBar', 'emojiPicker', 'attachMenu'])
    show(id, false)
  for (const id of ['optAsVoice', 'optAsDoc', 'optViewOnce'])
    $(id).checked = false
}
function mediaFile(id) {
  const file = $(id).files[0]
  if (!file) return null
  if (file.size > 18 * 1024 * 1024) throw Error('Choose a file under 18 MB')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () =>
      resolve({
        filename: file.name,
        mimetype: file.type || 'application/octet-stream',
        data: reader.result.split(',')[1],
      })
    reader.readAsDataURL(file)
  })
}
click('cancelReplyBtn', () => {
  reply = null
  show('replyBar', false)
})
click('cancelAttachBtn', () => {
  $('mediaFileInput').value = ''
  show('attachBar', false)
})
click('attachMenuBtn', () => $('attachMenu').classList.toggle('hidden'))
click('pickMediaBtn', () => {
  show('attachMenu', false)
  $('mediaFileInput').click()
})
$('mediaFileInput').onchange = () => {
  $('attachName').textContent = $('mediaFileInput').files[0]?.name
  show('attachBar', !!$('mediaFileInput').files.length)
}
click('emojiBtn', () => $('emojiPicker').classList.toggle('hidden'))
for (const emoji of ['🙂', '👍', '❤️', '😂', '🙏', '🎉']) {
  const b = make('button', emoji)
  b.onclick = () => {
    $('composerInput').value += emoji
    show('emojiPicker', false)
  }
  $('emojiPicker').append(b)
}
click('openPollModalBtn', () => {
  show('attachMenu', false)
  const question = prompt('Poll question'),
    options = question && prompt('Options, separated by commas')
  if (options)
    return api('messages/poll', {
      chatId: chat.id,
      question,
      options: options.split(','),
    })
})
click('openLocationModalBtn', () => {
  show('attachMenu', false)
  const coords = prompt('Latitude, longitude')
  if (coords && coords.includes(',')) {
    const [latitude, longitude] = coords.split(',')
    return api('messages/location', { chatId: chat.id, latitude, longitude })
  }
})
click('sendBtn', async () => {
  if (!value('composerInput') && !$('mediaFileInput').files.length) return
  const target = chat
  $('sendBtn').disabled = $('composerInput').disabled = true
  try {
    const options = {
      quotedMessageId: reply,
      sendMediaAsDocument: $('optAsDoc').checked,
      sendAudioAsVoice: $('optAsVoice').checked,
      isViewOnce: $('optViewOnce').checked,
    }
    await api('messages/send', {
      chatId: target.id,
      text: value('composerInput'),
      options,
      media: await mediaFile('mediaFileInput'),
    })
    if (chat === target) clearDraft()
    scheduleRefresh()
  } finally {
    $('sendBtn').disabled = $('composerInput').disabled = false
    $('composerInput').focus()
  }
})
$('composerInput').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    $('sendBtn').click()
  }
}

// Campaign controls
const recipients = new Map()
let choices = [],
  campaign
function activate(button, selector) {
  all(selector).forEach((b) => b.classList.toggle('active', b === button))
}
all('[data-view]').forEach(
  (b) =>
    (b.onclick = run(async () => {
      const bulk = b.dataset.view === 'bulk'
      activate(b, '[data-view]')
      show('bulkView', bulk)
      show('chatsView', !bulk)
      if (!bulk) return
      choices = await api('chats?filter=active')
      drawChoices()
      await templates()
      const { active } = await api('bulk')
      if (active.length) track(active[0])
    })),
)
all('[data-source]').forEach(
  (b) =>
    (b.onclick = () => {
      activate(b, '[data-source]')
      for (const name of ['Chats', 'Paste', 'Csv'])
        show('bulkSource' + name, name.toLowerCase() === b.dataset.source)
    }),
)
function filtered() {
  return choices.filter((c) =>
    c.name.toLowerCase().includes(value('bulkChatFilter').toLowerCase()),
  )
}
function drawChoices() {
  $('bulkChatChecklist').replaceChildren(
    ...filtered().map((c) => {
      const label = make('label', ' ' + c.name),
        box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = recipients.has(c.id)
      box.onchange = () => {
        if (box.checked) recipients.set(c.id, { target: c.id, name: c.name })
        else recipients.delete(c.id)
        queue()
      }
      label.prepend(box)
      return label
    }),
  )
}
function queue() {
  $('bulkCount').textContent = recipients.size
  $('selectedRecipientsList').replaceChildren(
    ...Array.from(recipients, ([key, r]) => {
      const b = make('button', r.name + ' ×')
      b.onclick = () => {
        recipients.delete(key)
        queue()
        drawChoices()
      }
      return b
    }),
  )
  preview()
}
$('bulkChatFilter').oninput = drawChoices
click('selectAllChatsBtn', () => {
  for (const c of filtered())
    recipients.set(c.id, { target: c.id, name: c.name })
  drawChoices()
  queue()
})
click('clearRecipientsBtn', () => {
  recipients.clear()
  drawChoices()
  queue()
})
function importNumbers(input, header) {
  const rows = input
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const cells = []
      let quoted = false,
        cell = ''
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') {
          if (quoted && line[i + 1] === '"') {
            cell += '"'
            i++
          } else quoted = !quoted
        } else if (line[i] === ',' && !quoted) {
          cells.push(cell.trim())
          cell = ''
        } else cell += line[i]
      }
      if (quoted) throw Error('Use one CSV record per line')
      return [...cells, cell.trim()]
    })
  const fields = header
    ? rows.shift()?.map((s) => s.toLowerCase())
    : ['phone', 'name']
  if (!fields?.some((k) => ['number', 'phone'].includes(k)))
    throw Error('Missing phone column')
  const items = rows.map((row) => {
    const vars = Object.fromEntries(fields.map((k, i) => [k, row[i] || '']))
    const phone = (vars.phone || vars.number || '').replace(/[ +()-]/g, '')
    if (!/^\d{8,15}$/.test(phone))
      throw Error('Use international phone numbers with country codes')
    return { target: phone, name: vars.name || phone, vars }
  })
  for (const item of items) recipients.set(item.target + '@c.us', item)
  queue()
  drawChoices()
  return items.length
}
click('applyPasteBtn', () => {
  importNumbers(value('bulkPasteInput'), false)
  $('bulkPasteInput').value = ''
})
$('bulkCsvInput').onchange = run(async (e) => {
  if (e.target.files.length)
    $('csvPreview').textContent =
      importNumbers(await e.target.files[0].text(), true) + ' rows imported'
})
click('validateBulkBtn', async () => {
  const phones = [...recipients.values()]
    .map((r) => r.target)
    .filter((n) => !n.includes('@'))
  if (!phones.length) return toast('Add phone numbers to verify')
  const results = await api('contacts/validate', { phones })
  alert(results.map((r) => r.phone + ' — ' + r.reason).join('\n'))
})
async function templates() {
  const list = await api('templates')
  $('templateSelect').replaceChildren(
    new Option('Load template…', ''),
    ...list.map((t) => new Option(t.name, t.text)),
  )
}
function preview() {
  const r = recipients.values().next().value
  const vars = { ...r?.vars, name: r?.name, phone: r?.target.split('@')[0] }
  $('bulkPreviewBox').textContent = value('bulkTemplateInput').replace(
    /\{\{(\w+)\}\}/g,
    (s, k) => (Object.hasOwn(vars, k) ? vars[k] || s : s),
  )
}
$('templateSelect').onchange = (e) => {
  $('bulkTemplateInput').value = e.target.value
  preview()
}
$('bulkTemplateInput').oninput = preview
all('[data-var]').forEach(
  (b) =>
    (b.onclick = () => {
      $('bulkTemplateInput').value += b.dataset.var
      preview()
    }),
)
click('saveTemplateBtn', async () => {
  const name = prompt('Template name')
  if (name) {
    await api('templates', { name, text: value('bulkTemplateInput') })
    await templates()
  }
})
$('bulkMediaInput').onchange = () =>
  show('clearBulkMediaBtn', !!$('bulkMediaInput').files.length)
click('clearBulkMediaBtn', () => {
  $('bulkMediaInput').value = ''
  show('clearBulkMediaBtn', false)
})
click('startBulkBtn', async () => {
  if (!recipients.size) return toast('Select recipients first')
  if (!confirm('Send to ' + recipients.size + ' selected recipients?')) return
  $('startBulkBtn').disabled = true
  try {
    track(
      await api('bulk/start', {
        recipients: [...recipients.values()],
        template: value('bulkTemplateInput'),
        name: value('bulkNameInput'),
        minDelaySec: value('bulkMinDelay'),
        maxDelaySec: value('bulkMaxDelay'),
        batchSize: value('bulkBatchSize'),
        batchPauseSec: value('bulkBatchPause'),
        media: await mediaFile('bulkMediaInput'),
      }),
    )
  } finally {
    $('startBulkBtn').disabled = false
  }
})
for (const action of ['pause', 'resume', 'cancel'])
  click(action + 'BulkBtn', async () =>
    track(await api('bulk/' + enc(campaign.id) + '/' + action, {})),
  )
function track(c) {
  if (campaign && campaign.createdAt > c.createdAt) return
  campaign = c
  show('bulkTracker')
  show('exportBulkCsvBtn')
  show('pauseBulkBtn', c.state === 'running')
  show('resumeBulkBtn', c.state === 'paused')
  show('cancelBulkBtn', ['running', 'paused'].includes(c.state))
  show('startBulkBtn', !['running', 'paused'].includes(c.state))
  for (const field of ['Total', 'Sent', 'Delivered', 'Read', 'Failed'])
    $('st' + field).textContent = c.counts[field.toLowerCase()]
  $('bulkProgressFill').style.width =
    100 * (1 - c.counts.pending / c.counts.total) + '%'
  $('bulkTableBody').replaceChildren(
    ...c.items.map((i) => {
      const tr = document.createElement('tr')
      for (const x of [
        i.index + 1,
        i.name,
        i.status,
        ticks(i.ack),
        i.sentAt ? new Date(i.sentAt).toLocaleString() : '',
        i.error,
      ])
        tr.append(make('td', x))
      if (i.ack >= 3) tr.children[3].className = 'blue'
      return tr
    }),
  )
}
click('exportBulkCsvBtn', () => {
  const quote = (s) =>
    '"' +
    String(s ?? '')
      .replace(/^\s*[=+@\x2d]/, "'$&")
      .replaceAll('"', '""') +
    '"'
  const rows = [
    ['Recipient', 'Target', 'Status', 'Ack', 'Time', 'Error'],
    ...campaign.items.map((i) => [
      i.name,
      i.target,
      i.status,
      i.ack,
      i.sentAt,
      i.error,
    ]),
  ]
  const a = make('a', 'Report')
  a.href = URL.createObjectURL(
    new Blob([rows.map((row) => row.map(quote).join(',')).join('\r\n')], {
      type: 'text/csv',
    }),
  )
  a.download = 'report.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
})
start()
