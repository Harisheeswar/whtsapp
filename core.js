/**
 * Core WhatsApp Web service helpers wrapping whatsapp-web.js Client.
 */

function safeGet(fn, fallback = null) {
  try {
    return fn()
  } catch {
    return fallback
  }
}

/**
 * Reads a WhatsApp ID. Newer WhatsApp Web builds name the field $1 instead of
 * _serialized, and some library results pass it through unchanged.
 */
function widId(id) {
  if (typeof id === 'string') return id
  return id?._serialized || id?.$1 || (id?.user && id?.server ? id.user + '@' + id.server : '')
}

/**
 * Normalizes a phone string into digits-only suitable for WhatsApp JID lookup.
 */
function normalizePhoneDigits(rawPhone, defaultCountryCode = '') {
  let digits = String(rawPhone || '').trim()
  if (!digits) return ''
  if (digits.includes('@')) return digits.split('@')[0].replace(/\D+/g, '')
  digits = digits.replace(/\D+/g, '')
  if (!digits) return ''
  if (digits.startsWith('00')) digits = digits.slice(2)
  const cc = String(defaultCountryCode || '').replace(/\D+/g, '')
  if (cc && digits.length <= 10) {
    if (digits.startsWith('0')) digits = digits.slice(1)
    if (!digits.startsWith(cc)) digits = cc + digits
  }
  return digits
}

/**
 * Converts a target phone or serialized chatId into a WhatsApp chatId.
 */
async function resolveChatTarget(client, target, defaultCountryCode = '') {
  const raw = String(target || '').trim()
  if (!raw) throw Error('Target chat or phone number is required')
  if (/@(c\.us|g\.us|lid|broadcast)$/.test(raw)) return raw
  const digits = normalizePhoneDigits(raw, defaultCountryCode)
  if (!digits || digits.length < 6) throw Error('Invalid phone number: ' + raw)
  if (typeof client.getNumberId === 'function') {
    const info = await client.getNumberId(digits)
    const id = widId(info)
    if (!id) throw Error('Number is not registered on WhatsApp: ' + raw)
    return id
  }
  return digits + '@c.us'
}

/**
 * Renders {{variable}} placeholders using recipient data.
 */
function interpolateTemplate(template, vars = {}) {
  return String(template || '').replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key) => {
    const lower = key.toLowerCase()
    for (const [k, v] of Object.entries(vars)) {
      if (k.toLowerCase() === lower && v !== undefined && v !== null) {
        return String(v)
      }
    }
    return ''
  })
}

function resolveMessageChatId(msg) {
  if (msg?.id?.remote) return msg.id.remote
  if (msg?.fromMe) return msg.to || msg.from
  return msg?.from || msg?.to || ''
}

function serializeMessage(msg, extra = {}) {
  if (!msg) return null
  return {
    id: msg.id?._serialized || String(msg.id || ''),
    chatId: resolveMessageChatId(msg),
    from: msg.from || '',
    to: msg.to || '',
    author: msg.author || null,
    fromMe: Boolean(msg.fromMe),
    body: msg.body || '',
    type: msg.type || 'chat',
    timestamp: Number(msg.timestamp) || Math.floor(Date.now() / 1000),
    ack: typeof msg.ack === 'number' ? msg.ack : (msg.fromMe ? 0 : null),
    hasMedia: Boolean(msg.hasMedia),
    hasQuotedMsg: Boolean(msg.hasQuotedMsg),
    hasReaction: Boolean(msg.hasReaction),
    isForwarded: Boolean(msg.isForwarded),
    isStarred: Boolean(msg.isStarred),
    isGif: Boolean(msg.isGif),
    isEphemeral: Boolean(msg.isEphemeral),
    edited: Boolean(msg.latestEditSenderTimestampMs),
    duration: msg.duration || null,
    location: msg.location || null,
    vCards: Array.isArray(msg.vCards) ? msg.vCards : [],
    pollName: msg.pollName || null,
    pollOptions: Array.isArray(msg.pollOptions) ? msg.pollOptions : [],
    allowMultipleAnswers: Boolean(msg.allowMultipleAnswers),
    links: Array.isArray(msg.links) ? msg.links : [],
    quotedMsg: extra.quotedMsg || null,
    reactions: extra.reactions || [],
    authorName: extra.authorName || null
  }
}

function serializeChat(chat) {
  const id = chat.id?._serialized || ''
  return {
    id,
    user: chat.number ?? (chat.id?.user || id.split('@')[0] || ''),
    name: chat.name || chat.id?.user || 'Unnamed',
    isGroup: Boolean(chat.isGroup),
    unreadCount: Number(chat.unreadCount) || 0,
    timestamp: Number(chat.timestamp) || 0,
    pinned: Boolean(chat.pinned),
    archived: Boolean(chat.archived),
    isMuted: Boolean(chat.isMuted),
    isReadOnly: Boolean(chat.isReadOnly),
    lastMessage: chat.lastMessage ? serializeMessage(chat.lastMessage) : null
  }
}

function buildMessageMedia(WAWebJS, mediaPayload) {
  if (!mediaPayload || !mediaPayload.data || !mediaPayload.mimetype) return null
  const { MessageMedia } = WAWebJS
  if (!MessageMedia) throw Error('MessageMedia helper unavailable')
  let base64 = String(mediaPayload.data)
  const commaIdx = base64.indexOf(',')
  if (base64.startsWith('data:') && commaIdx !== -1) {
    base64 = base64.slice(commaIdx + 1)
  }
  return new MessageMedia(
    String(mediaPayload.mimetype),
    base64,
    mediaPayload.filename || null,
    mediaPayload.filesize || null
  )
}

/**
 * The library's getChats() fails as a whole if WhatsApp cannot build any one
 * chat. In that case, read them one by one and skip the broken ones.
 */
async function readChats(client) {
  try {
    return await client.getChats()
  } catch (err) {
    if (!client.pupPage) throw err
    console.error('getChats failed, reading chats one by one:', err?.message || err)
    const models = await client.pupPage.evaluate(async () => {
      const chats = window.require('WAWebCollections').Chat.getModelsArray()
      const results = await Promise.allSettled(chats.map(chat => window.WWebJS.getChatModel(chat)))
      return results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value)
    })
    if (!models.length) throw err
    const ChatFactory = require('whatsapp-web.js/src/factories/ChatFactory')
    return models.map(model => ChatFactory.create(client, model))
  }
}

function createAssistant(client, deps = {}) {
  const WAWebJS = deps.WAWebJS || safeGet(() => require('whatsapp-web.js'), {})
  const store = deps.store
  const avatarCache = new Map()
  const contactNameCache = new Map()

  async function resolveAuthorName(authorId) {
    if (!authorId) return null
    if (contactNameCache.has(authorId)) return contactNameCache.get(authorId)
    try {
      const contact = await client.getContactById(authorId)
      const label = contact?.name || contact?.pushname || contact?.number || authorId.split('@')[0]
      contactNameCache.set(authorId, label)
      return label
    } catch {
      return authorId.split('@')[0]
    }
  }

  async function enrichMessage(msg) {
    let quotedMsg = null
    if (msg.hasQuotedMsg && typeof msg.getQuotedMessage === 'function') {
      try {
        const q = await msg.getQuotedMessage()
        if (q) {
          quotedMsg = {
            id: q.id?._serialized || '',
            fromMe: Boolean(q.fromMe),
            author: q.author || q.from || '',
            body: q.body || '[' + (q.type || 'message') + ']',
            type: q.type || 'chat'
          }
        }
      } catch { /* ignore unavailable quote */ }
    }
    let reactions = []
    if (msg.hasReaction && typeof msg.getReactions === 'function') {
      try {
        const rList = await msg.getReactions()
        if (Array.isArray(rList)) {
          reactions = rList.map(r => ({
            emoji: r.aggregateEmoji,
            count: Array.isArray(r.senders) ? r.senders.length : 1,
            hasMe: Boolean(r.hasReactionByMe)
          }))
        }
      } catch { /* ignore */ }
    }
    const authorName = msg.author ? await resolveAuthorName(msg.author) : null
    return serializeMessage(msg, { quotedMsg, reactions, authorName })
  }

  async function getChats({ filter = 'all', search = '' } = {}) {
    const raw = await readChats(client)
    let list = raw
      .filter(c => c?.id?._serialized && /@(c\.us|g\.us|lid)$/.test(c.id._serialized))
      .map(serializeChat)

    if (filter === 'unread') list = list.filter(c => c.unreadCount > 0 && !c.archived)
    else if (filter === 'direct') list = list.filter(c => !c.isGroup && !c.archived)
    else if (filter === 'groups') list = list.filter(c => c.isGroup && !c.archived)
    else if (filter === 'archived') list = list.filter(c => c.archived)
    else if (filter !== 'all') list = list.filter(c => !c.archived)

    const q = String(search || '').trim().toLowerCase()
    if (q) {
      list = list.filter(c =>
        c.name.toLowerCase().includes(q) ||
        c.user.toLowerCase().includes(q) ||
        (c.lastMessage?.body || '').toLowerCase().includes(q)
      )
    }

    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return (b.timestamp || 0) - (a.timestamp || 0)
    })
    return list
  }

  async function getMessages(chatId, limit = 40, offset = 0) {
    const chat = await client.getChatById(chatId)
    const count = Math.min(Math.max(Math.floor(Number(limit)) || 40, 1), 300)
    const skip = Math.max(0, Math.min(chat.fetchPage ? 2147483647 : 5000, Math.floor(Number(offset) || 0)))
    const raw = chat.fetchPage
      ? await chat.fetchPage(count, skip)
      : (await chat.fetchMessages({ limit: count + skip })).slice(-count - skip, skip ? -skip : undefined)
    const out = []
    for (const msg of raw) {
      out.push(await enrichMessage(msg))
    }
    return out
  }

  async function sendMessagePayload({ chatId, text = '', media = null, options = {} }) {
    const cfg = store ? store.getConfig() : {}
    const targetId = await resolveChatTarget(client, chatId, cfg.defaultCountryCode)
    const sendOpts = {
      linkPreview: options.linkPreview !== false,
      sendSeen: Boolean(options.sendSeen)
    }
    if (options.quotedMessageId) sendOpts.quotedMessageId = options.quotedMessageId
    if (options.sendAudioAsVoice) sendOpts.sendAudioAsVoice = true
    if (options.sendMediaAsDocument) sendOpts.sendMediaAsDocument = true
    if (options.sendVideoAsGif) sendOpts.sendVideoAsGif = true
    if (options.isViewOnce) sendOpts.isViewOnce = true

    const builtMedia = buildMessageMedia(WAWebJS, media)
    let sent
    if (builtMedia) {
      if (text && text.trim()) sendOpts.caption = text
      sent = await client.sendMessage(targetId, builtMedia, sendOpts)
    } else {
      const cleanText = String(text || '')
      if (!cleanText.trim()) throw Error('Message text or media is required')
      sent = await client.sendMessage(targetId, cleanText, sendOpts)
    }
    if (!sent?.id) throw Error('Message send failed')
    return serializeMessage(sent)
  }

  async function sendPoll({ chatId, question, options = [], allowMultipleAnswers = false }) {
    const { Poll } = WAWebJS
    if (!Poll) throw Error('Poll is not supported in this runtime')
    const cleanQ = String(question || '').trim()
    const cleanOpts = options.map(o => String(o || '').trim()).filter(Boolean).slice(0, 12)
    if (!cleanQ || cleanOpts.length < 2) throw Error('Poll question and at least 2 options required')
    const cfg = store ? store.getConfig() : {}
    const targetId = await resolveChatTarget(client, chatId, cfg.defaultCountryCode)
    const poll = new Poll(cleanQ, cleanOpts, { allowMultipleAnswers: Boolean(allowMultipleAnswers) })
    const sent = await client.sendMessage(targetId, poll)
    return serializeMessage(sent)
  }

  async function sendLocation({ chatId, latitude, longitude, name = '', address = '' }) {
    const { Location } = WAWebJS
    if (!Location) throw Error('Location is not supported in this runtime')
    const lat = Number(latitude), lng = Number(longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw Error('Valid latitude and longitude required')
    const cfg = store ? store.getConfig() : {}
    const targetId = await resolveChatTarget(client, chatId, cfg.defaultCountryCode)
    const loc = new Location(lat, lng, { name: name || undefined, address: address || undefined })
    const sent = await client.sendMessage(targetId, loc)
    return serializeMessage(sent)
  }

  async function getMessageByIdOrThrow(messageId) {
    const msg = await client.getMessageById(messageId)
    if (!msg) throw Error('Message not found in cache')
    return msg
  }

  async function getMessageInfo(messageId) {
    const msg = await getMessageByIdOrThrow(messageId)
    const info = await msg.getInfo()
    return {
      ack: typeof msg.ack === 'number' ? msg.ack : null,
      delivery: (info?.delivery || []).map(x => ({ id: widId(x.id), t: x.t })),
      read: (info?.read || []).map(x => ({ id: widId(x.id), t: x.t })),
      played: (info?.played || []).map(x => ({ id: widId(x.id), t: x.t })),
      deliveryRemaining: info?.deliveryRemaining ?? 0,
      readRemaining: info?.readRemaining ?? 0,
      playedRemaining: info?.playedRemaining ?? 0
    }
  }

  async function downloadMedia(messageId) {
    const msg = await getMessageByIdOrThrow(messageId)
    const media = await msg.downloadMedia()
    if (!media) throw Error('Media unavailable')
    return {
      mimetype: media.mimetype,
      data: media.data,
      filename: media.filename || null,
      filesize: media.filesize || null
    }
  }

  async function getAvatar(id) {
    const now = Date.now()
    const cached = avatarCache.get(id)
    if (cached && cached.expires > now) return cached.url
    try {
      const url = (await client.getProfilePicUrl(id)) || ''
      avatarCache.set(id, { url, expires: now + 5 * 60 * 1000 })
      return url
    } catch {
      avatarCache.set(id, { url: '', expires: now + 60 * 1000 })
      return ''
    }
  }

  async function getChatDetails(chatId) {
    const chat = await client.getChatById(chatId)
    const base = serializeChat(chat)
    let about = null
    let formattedNumber = null
    let participants = []
    let description = chat.description || null
    let inviteCode = null

    if (!chat.isGroup && typeof chat.getContact === 'function') {
      try {
        const contact = await chat.getContact()
        about = await contact.getAbout().catch(() => null)
        formattedNumber = await contact.getFormattedNumber().catch(() => null)
        base.isBlocked = Boolean(contact.isBlocked)
        base.isBusiness = Boolean(contact.isBusiness)
      } catch { /* ignore */ }
    } else if (chat.isGroup && Array.isArray(chat.participants)) {
      participants = await Promise.all(
        chat.participants.slice(0, 100).map(async p => {
          const pid = p.id?._serialized || ''
          return {
            id: pid,
            name: await resolveAuthorName(pid),
            isAdmin: Boolean(p.isAdmin),
            isSuperAdmin: Boolean(p.isSuperAdmin)
          }
        })
      )
      if (typeof chat.getInviteCode === 'function') {
        inviteCode = await chat.getInviteCode().catch(() => null)
      }
    }

    return { ...base, about, formattedNumber, description, participants, inviteCode }
  }

  async function getContacts() {
    const raw = await client.getContacts()
    return raw
      .filter(c => c?.isWAContact && !c.isGroup && c.id?._serialized && !c.isMe)
      .map(c => ({
        id: c.id._serialized,
        number: c.number ?? (c.id.user || ''),
        name: c.name || c.pushname || c.number || 'Unnamed',
        pushname: c.pushname || '',
        isMyContact: Boolean(c.isMyContact),
        isBusiness: Boolean(c.isBusiness)
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async function validateNumbers(phones = [], defaultCountryCode = '') {
    const results = []
    for (const item of phones.slice(0, 500)) {
      const raw = typeof item === 'string' ? item : item.phone
      const digits = normalizePhoneDigits(raw, defaultCountryCode)
      if (!digits || digits.length < 6) {
        results.push({ phone: raw, valid: false, reason: 'Invalid format' })
        continue
      }
      try {
        const wid = await client.getNumberId(digits)
        results.push({
          phone: raw,
          digits,
          valid: Boolean(widId(wid)),
          chatId: widId(wid) || null,
          reason: widId(wid) ? 'Registered' : 'Not on WhatsApp'
        })
      } catch (err) {
        results.push({ phone: raw, digits, valid: false, reason: err.message || 'Lookup failed' })
      }
    }
    return results
  }

  return {
    serializeMessage,
    serializeChat,
    enrichMessage,
    getChats,
    getMessages,
    async requestOlder(chatId, date) {
      if (!client.older) return { status: 'unsupported', complete: false }
      return client.older(chatId, date ? Date.parse(date + 'T00:00:00+05:30') / 1000 : 0)
    },
    async readDay(chatId, date, limit = 20, offset = 0) {
      if (!client.datePage) return { status: 'unsupported', complete: false, messages: [] }
      const start = Date.parse(date + 'T00:00:00+05:30') / 1000
      const { rows, oldest } = await client.datePage(chatId, start, start + 86400, limit + 1, offset)
      const more = rows.length > limit
      if (more) rows.shift()
      return { date, timezone: 'Asia/Kolkata', oldest, complete: false,
        status: !oldest ? 'no_anchor' : oldest >= start ? 'request_older_messages' : 'synced_results_only',
        nextOffset: more ? offset + limit : null, messages: rows.map(m => serializeMessage(m)) }
    },
    sendMessage: sendMessagePayload,
    sendPoll,
    sendLocation,
    reactMessage: async (messageId, reaction) => {
      const msg = await getMessageByIdOrThrow(messageId)
      await msg.react(String(reaction || ''))
      return { ok: true }
    },
    editMessage: async (messageId, text) => {
      const msg = await getMessageByIdOrThrow(messageId)
      const edited = await msg.edit(String(text || ''))
      return edited ? serializeMessage(edited) : { ok: true }
    },
    deleteMessage: async (messageId, everyone = false) => {
      const msg = await getMessageByIdOrThrow(messageId)
      await msg.delete(Boolean(everyone))
      return { ok: true }
    },
    starMessage: async (messageId, star = true) => {
      const msg = await getMessageByIdOrThrow(messageId)
      if (star) await msg.star()
      else await msg.unstar()
      return { ok: true, isStarred: Boolean(star) }
    },
    pinMessage: async (messageId, pin = true, duration = 604800) => {
      const msg = await getMessageByIdOrThrow(messageId)
      const result = pin ? await msg.pin(Number(duration) || 604800) : await msg.unpin()
      return { ok: Boolean(result) }
    },
    forwardMessage: async (messageId, targetChatId) => {
      const msg = await getMessageByIdOrThrow(messageId)
      const cfg = store ? store.getConfig() : {}
      const targetId = await resolveChatTarget(client, targetChatId, cfg.defaultCountryCode)
      await msg.forward(targetId)
      return { ok: true, targetId }
    },
    getMessageInfo,
    downloadMedia,
    sendSeen: async chatId => ({ ok: await client.sendSeen(chatId) }),
    markUnread: async chatId => {
      await client.markChatUnread(chatId)
      return { ok: true }
    },
    togglePin: async (chatId, pin) => ({ pinned: pin ? await client.pinChat(chatId) : !(await client.unpinChat(chatId)) }),
    toggleArchive: async (chatId, archive) => ({ archived: archive ? await client.archiveChat(chatId) : !(await client.unarchiveChat(chatId)) }),
    toggleMute: async (chatId, mute, hours = 8) => {
      if (!mute) return client.unmuteChat(chatId)
      const until = hours > 0 ? new Date(Date.now() + hours * 3600 * 1000) : undefined
      return client.muteChat(chatId, until)
    },
    clearChat: async chatId => {
      const chat = await client.getChatById(chatId)
      return { ok: await chat.clearMessages() }
    },
    deleteChat: async chatId => {
      const chat = await client.getChatById(chatId)
      return { ok: await chat.delete() }
    },
    sendTyping: async (chatId, mode = 'typing') => {
      const chat = await client.getChatById(chatId)
      if (mode === 'recording') await chat.sendStateRecording()
      else if (mode === 'clear') await chat.clearState()
      else await chat.sendStateTyping()
      return { ok: true }
    },
    searchMessages: async (query, chatId) => {
      const msgs = await client.searchMessages(String(query || ''), { chatId: chatId || undefined, limit: 40 })
      return msgs.map(m => serializeMessage(m))
    },
    resolveTarget: async target => {
      const cfg = store ? store.getConfig() : {}
      const chatId = await resolveChatTarget(client, target, cfg.defaultCountryCode)
      return { chatId }
    },
    getAvatar,
    getChatDetails,
    getContacts,
    validateNumbers,
    createGroup: async (title, participants = []) => {
      const cleanTitle = String(title || '').trim()
      if (!cleanTitle) throw Error('Group title is required')
      const cfg = store ? store.getConfig() : {}
      const resolved = []
      for (const p of participants) {
        resolved.push(await resolveChatTarget(client, p, cfg.defaultCountryCode))
      }
      return client.createGroup(cleanTitle, resolved)
    }
  }
}

module.exports = {
  createAssistant,
  widId,
  normalizePhoneDigits,
  resolveChatTarget,
  interpolateTemplate,
  serializeMessage,
  serializeChat
}
