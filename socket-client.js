// Adapter for small Render instances. Browser mode remains available locally.
const { EventEmitter } = require('node:events')
const fs = require('node:fs/promises')
const path = require('node:path')

const local = (jid) =>
  String(jid || '')
    .replace(/:\d+@/, '@')
    .replace(/@s\.whatsapp\.net$/, '@c.us')
const remote = (id) => local(id).replace(/@c\.us$/, '@s.whatsapp.net')
const wid = (id) => ({ _serialized: local(id), user: local(id).split('@')[0] })
const supported = (id) => /^[\d-]+@(c\.us|g\.us|lid)$/.test(id)
const stamp = (row) => Number(row.messageTimestamp || 0)
const ref = (key) => local(key.remoteJid) + '_' + key.id
const silent = {
  level: 'silent',
  child() {
    return this
  },
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
}
class MessageMedia {
  constructor(mimetype, data, filename) {
    Object.assign(this, { mimetype, data, filename })
  }
}
class Poll {
  constructor(name, values, options) {
    this.poll = {
      name,
      values,
      selectableCount: options.allowMultipleAnswers ? 0 : 1,
    }
  }
}
class Location {
  constructor(degreesLatitude, degreesLongitude, options) {
    this.location = { degreesLatitude, degreesLongitude, ...options }
  }
}

class SocketClient extends EventEmitter {
  constructor(root, lib, vault) {
    super()
    this.engine = 'socket'
    this.dir = path.join(root, 'socket-auth')
    this.lib = lib
    this.vault = vault
    this.warnStorage = () => this.emit('storage_warning')
    this.generation = 0
    this.retries = 0
    this.pendingSave = Promise.resolve()
    this.resetCache()
  }
  resetCache() {
    this.chats = new Map()
    this.contacts = new Map()
    this.aliases = new Map()
    this.names = new Map()
    this.nameRevision = 0
    this.history?.close()
    this.history = new (require('./history'))()
    this.requests = new Map()
    this.rows = new Map()
    this.bytes = 0
    this.info = null
  }
  async initialize() {
    this.retries = 0
    await this.connect()
  }
  async connect() {
    const generation = ++this.generation
    clearTimeout(this.timer)
    clearTimeout(this.codeExpiry)
    this.phone = false
    const lib = (this.lib ||= await import('@whiskeysockets/baileys'))
    if (!this.vault) await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    await this.pendingSave
    if (this.vault) await this.vault.flush()
    const { state, saveCreds } = this.vault
      ? await this.vault.auth(lib).catch(() => { throw Error('Cannot open encrypted WhatsApp storage') })
      : await lib.useMultiFileAuthState(this.dir)
    if (generation !== this.generation) return
    if (!state.creds.account && !state.creds.signalIdentities?.length) {
      this.resetCache()
      // Discard the unfinished phone-code request, never a linked device.
      if (state.creds.pairingCode) {
        delete state.creds.pairingCode
        delete state.creds.me
        await saveCreds()
        if (generation !== this.generation) return
      }
    }
    if (this.vault && state.creds.me?.id && (state.creds.account || state.creds.signalIdentities?.length)) {
      try {
        await this.vault.restore(local(state.creds.me.id), row => {
          if (generation !== this.generation) throw Error('Stopped')
          this.remember(row, true, true)
          this.trimRows()
        })
      } catch { throw Error('Cannot restore encrypted history') }
      if (generation !== this.generation) return
    }
    const sock = (this.sock = lib.default({
      auth: state,
      logger: silent,
      browser: lib.Browsers.macOS('Desktop'),
      markOnlineOnConnect: false,
      syncFullHistory: true,
      shouldSyncHistoryMessage: () => true,
      emitOwnEvents: false,
      connectTimeoutMs: 45000,
      defaultQueryTimeoutMs: 45000,
      getMessage: async (key) => this.history.get(ref(key))?.message,
    }))
    const on = (name, handler) =>
      sock.ev.on(name, (data) => {
        if (this.generation !== generation || this.sock !== sock) return
        try {
          handler(data)
        } catch {
          console.warn('WhatsApp event could not be processed:', name)
        }
      })
    on('creds.update', () => {
      this.pendingSave = this.pendingSave
        .then(saveCreds)
        .catch(() => this.emit('auth_failure', 'Session storage unavailable'))
    })
    on(
      'connection.update',
      ({ connection, qr, lastDisconnect, isNewLogin }) => {
        if (qr && !this.phone) this.emit('qr', qr)
        if (isNewLogin) {
          clearTimeout(this.codeExpiry)
          this.phone = false
          this.emit('authenticated')
        }
        if (connection === 'open') {
          this.retries = 0
          clearTimeout(this.codeExpiry)
          this.phone = false
          this.info = {
            wid: wid(sock.user.id),
            pushname: sock.user.name,
            platform: 'socket',
          }
          if (this.vault && !this.vault.kind) {
            this.vault.restore(local(sock.user.id), row => {
              if (generation !== this.generation || this.sock !== sock) throw Error('Stopped')
              this.remember(row, true, true)
              this.trimRows()
            }).then(async () => {
              if (this.sock !== sock) return
              await this.vault.flush()
              if (this.sock === sock) this.emit('ready')
            }).catch(this.warnStorage)
          } else this.emit('ready')
        }
        if (connection !== 'close') return
        this.sock = null
        clearTimeout(this.codeExpiry)
        const code = Number(lastDisconnect?.error?.output?.statusCode || 0)
        console.log('WhatsApp socket closed, status:', code)
        if (code === 401) {
          this.resetCache()
          this.emit('disconnected', 'Device unlinked. Restart to pair.')
          this.removeAuth().catch(this.warnStorage)
          return
        }
        if ([403, 411, 440, 500].includes(code) || this.retries >= 5) {
          this.emit(
            'disconnected',
            'Connection closed (' +
              code +
              '). Check Linked Devices and restart.',
          )
          return
        }
        // A 515 after pairing is the normal transition to an authenticated socket.
        this.emit('reconnecting', code)
        const delay =
          code === 515 ? 500 : Math.min(2000 * 2 ** this.retries, 30000)
        this.retries++
        this.timer = setTimeout(() => {
          if (generation === this.generation)
            this.connect().catch(() =>
              this.emit('auth_failure', 'Reconnect failed'),
            )
        }, delay)
      },
    )
    const contacts = (items, history = false) => {
      for (const c of items || []) {
        const id = local(c.id)
        if (!supported(id)) continue
        this.linkIds(id, c.lid)
        this.linkIds(id, c.phoneNumber)
        this.noteName(id, c.name, history ? 3 : 5)
        this.noteName(id, c.verifiedName, 2)
        this.noteName(id, c.notify, 1)
        this.contacts.set(id, {
          id: wid(id),
          isWAContact: true,
          isGroup: id.endsWith('@g.us'),
          isMe: id === this.info?.wid._serialized,
        })
      }
      if (!history) this.emit('history')
    }
    on('lid-mapping.update', ({ lid, pn }) => {
      this.linkIds(lid, pn)
      this.emit('history')
    })
    const chats = (items) => {
      for (const c of items || []) {
        const id = local(c.id)
        if (!supported(id)) continue
        const chat = this.chat(id)
        this.linkIds(id, c.pnJid)
        this.linkIds(id, c.lidJid || c.accountLid)
        this.noteName(id, c.subject || c.displayName || c.name, chat.isGroup ? 6 : 3)
        chat.timestamp = Math.max(
          chat.timestamp,
          Number(c.conversationTimestamp || 0),
        )
        if (c.unreadCount != null) chat.unreadCount = Math.max(0, c.unreadCount)
        if (c.archived != null) chat.archived = !!c.archived
        if (c.pinned != null) chat.pinned = !!c.pinned
        if (c.muteEndTime != null)
          chat.isMuted = Number(c.muteEndTime) > Date.now() / 1000
      }
      this.emit('unread_count', {})
    }
    on('contacts.upsert', contacts)
    on('contacts.update', contacts)
    on('chats.upsert', chats)
    on('chats.update', chats)
    on('groups.upsert', chats)
    on('groups.update', chats)
    on('chats.delete', (ids) => ids.forEach((id) => this.drop(local(id), true)))
    // History batches can arrive newest first. Keep recent rows across batches.
    const compact = () => {
      const latest = new Set([...this.chats.values()].map(chat => chat.latest))
      this.rows = new Map([...this.rows].sort((a, b) =>
        Number(latest.has(a[0])) - Number(latest.has(b[0])) ||
        stamp(a[1].row) - stamp(b[1].row)
      ))
      this.trimRows()
    }
    on('messaging-history.set', (data) => {
      for (const { lid, pn } of data.lidPnMappings || []) this.linkIds(lid, pn)
      contacts(data.contacts, true)
      chats(data.chats)
      for (const row of data.messages || []) {
        this.remember(row, true)
        if (this.rows.size >= 6000 || this.bytes > 16 * 1024 * 1024) compact()
      }
      if (data.messages?.length) compact()
      this.emit('history')
    })
    on('messages.upsert', ({ messages, type }) => {
      for (const row of messages) {
        const msg = this.remember(row, type === 'append')
        if (msg && type === 'notify') this.emit('message_create', msg)
      }
      if (type === 'append') {
        compact()
        this.emit('history')
      }
    })
    on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        const item = this.rows.get(ref(key)) || { row: this.history.get(ref(key)) }
        if (!item.row) continue
        if (update.message === null) {
          this.forget(ref(key))
          this.emit('message_revoke_everyone', this.wrap(item.row))
          continue
        }
        if (update.status != null) {
          item.row.status = update.status
          this.history.put(ref(key), local(key.remoteJid), item.row, false)
          this.vault?.mark(ref(key), this.history, this.warnStorage)
          const msg = this.wrap(item.row)
          this.emit('message_ack', msg, msg.ack)
        }
        if (update.message) {
          const msg = this.remember({ ...item.row, ...update })
          if (msg) this.emit('message_edit', msg, msg.body)
        }
      }
    })
    on('messages.delete', (data) => {
      if (data.all) this.drop(local(data.jid))
      else for (const key of data.keys || []) this.forget(ref(key))
      this.emit('history')
    })
  }
  async destroy() {
    ++this.generation
    clearTimeout(this.timer)
    clearTimeout(this.codeExpiry)
    const sock = this.sock
    this.sock = null
    this.phone = false
    if (sock) await sock.end(undefined)
    await this.pendingSave
    await this.vault?.flush()
  }
  removeAuth() {
    this.pendingSave = this.pendingSave.catch(() => {})
      .then(() => this.vault ? this.vault.erase() : fs.rm(this.dir, { recursive: true, force: true }))
      .catch(() => {
        this.emit('auth_failure', 'Could not clear unlinked session')
        if (this.vault) throw Error('Unable to clear encrypted session')
      })
    return this.pendingSave
  }
  async logout() {
    try {
      if (this.sock) await this.sock.logout()
    } finally {
      try { await this.destroy() }
      finally {
        this.resetCache()
        await this.removeAuth()
      }
    }
  }
  async requestPairingCode(phone) {
    if (!this.sock || this.info?.wid?.user)
      throw Error('Device already linked or offline')
    this.phone = true
    const sock = this.sock
    const code = await sock.requestPairingCode(phone)
    if (sock !== this.sock || !this.phone) throw Error('Connection changed')
    clearTimeout(this.codeExpiry)
    this.codeExpiry = setTimeout(() => {
      if (this.phone && this.sock === sock) {
        this.emit('reconnecting', 0)
        this.cancelPairingCode().catch(() =>
          this.emit('auth_failure', 'Pairing expired'),
        )
      }
    }, 180000)
    return code
  }
  async cancelPairingCode() {
    await this.destroy()
    await this.initialize()
  }
  // Resolve display metadata only. Never rewrite a chat's delivery address.
  linkIds(a, b) {
    if (!a || !b) return
    const ids = [local(a), local(b)]
    const lid = ids.find(id => /^\d+@lid$/.test(id))
    const phone = ids.find(id => /^\d+@c\.us$/.test(id))
    if (!lid || !phone) return
    for (const id of [lid, phone]) this.aliases.delete(this.aliases.get(id))
    this.aliases.set(lid, phone)
    this.aliases.set(phone, lid)
  }
  noteName(id, value, rank, time = 0) {
    const name = typeof value === 'string' && value.trim()
    if (!name || name === id || (!id.endsWith('@g.us') && /^\+?[\d ()-]{7,}$/.test(name))) return
    const previous = this.names.get(id)
    if (!previous || rank > previous.rank || (rank === previous.rank && time >= previous.time))
      this.names.set(id, { name, rank, time, revision: ++this.nameRevision })
  }
  display(id) {
    const other = this.aliases.get(id)
    const phone = id.endsWith('@lid') ? other : id
    const number = phone?.split('@')[0] || ''
    const best = [this.names.get(phone), this.names.get(id), this.names.get(other)]
      .filter(Boolean).sort((a, b) => b.rank - a.rank || b.time - a.time || (a.rank === 5 ? b.revision - a.revision : 0))[0]
    return { name: best?.name || number || 'Unknown contact', number }
  }
  chat(id) {
    if (!supported(id)) throw Error('Invalid WhatsApp chat')
    if (!this.chats.has(id))
      this.chats.set(id, {
        id: wid(id),
        isGroup: id.endsWith('@g.us'),
        unreadCount: 0,
        timestamp: 0,
      })
    return this.chats.get(id)
  }
  forget(key, evict = false) {
    if (!evict) {
      this.history.remove(key)
      this.vault?.mark(key, this.history, this.warnStorage)
    }
    const item = this.rows.get(key)
    if (!item) return
    this.bytes -= item.size
    this.rows.delete(key)
    const chat = this.chats.get(local(item.row.key.remoteJid))
    if (!evict && chat?.latest === key) chat.latest = null
  }
  drop(id, remove = false) {
    if (this.vault) for (const key of this.history.ids(id)) this.vault.mark(key, this.history, this.warnStorage)
    this.history.drop(id)
    this.requests.delete(id)
    for (const [key, { row }] of this.rows)
      if (local(row.key.remoteJid) === id) this.forget(key)
    if (remove) this.chats.delete(id)
  }
  trimRows() {
    while (this.rows.size > 5000 || this.bytes > 12 * 1024 * 1024)
      this.forget(this.rows.keys().next().value, true)
  }
  remember(row, history = false, restored = false) {
    const id = local(row?.key?.remoteJid)
    if (
      !supported(id) ||
      !row.key.id ||
      !row.message ||
      row.message.protocolMessage
    )
      return
    const key = ref(row.key),
      chat = this.chat(id)
    const size = Buffer.byteLength(JSON.stringify(row))
    if (!this.history.put(key, id, row, history)) return
    if (!restored) this.vault?.mark(key, this.history, this.warnStorage)
    this.forget(key, true)
    this.rows.set(key, { row, size })
    this.bytes += size
    if (!history) this.trimRows()
    if (!chat.latest || stamp(row) >= chat.latestTime) {
      chat.latestTime = stamp(row)
      chat.latest = key
      chat.timestamp = Math.max(chat.timestamp, stamp(row))
    }
    if (!chat.isGroup) {
      this.linkIds(id, row.key.remoteJidAlt)
      if (!row.key.fromMe) this.noteName(id, row.pushName, 1, stamp(row))
    }
    if (!history) return this.wrap(row)
  }
  wrap(row) {
    const { key } = row,
      id = local(key.remoteJid),
      jid = key.remoteJid
    const content = this.lib.normalizeMessageContent(row.message) || {}
    const kind = this.lib.getContentType(content) || 'unknown'
    const payload = content[kind]
    const own = this.info?.wid._serialized
    const ctx = payload?.contextInfo
    const star = (flag) =>
      this.sock.star(jid, [{ id: key.id, fromMe: key.fromMe }], flag)
    const pin = (type, time) =>
      this.sock.sendMessage(jid, { pin: { key, type, time } })
    return {
      id: { _serialized: ref(key), remote: id },
      fromMe: !!key.fromMe,
      from: key.fromMe ? own : id,
      to: key.fromMe ? id : own,
      timestamp: stamp(row),
      author: local(key.participant) || null,
      ack: row.status == null ? null : Number(row.status) - 1,
      type: ['conversation', 'extendedTextMessage'].includes(kind)
        ? 'chat'
        : kind.replace(/Message$/, ''),
      body:
        content.conversation ||
        payload?.text ||
        payload?.caption ||
        payload?.name ||
        '',
      hasMedia: /^(image|audio|video|document|sticker)Message$/.test(kind),
      hasQuotedMsg: !!ctx?.stanzaId,
      getQuotedMessage: () => this.getMessageById(id + '_' + ctx.stanzaId),
      react: (text) => this.sock.sendMessage(jid, { react: { text, key } }),
      edit: async (text) => {
        await this.sock.sendMessage(jid, { edit: key, text })
        return this.remember({ ...row, message: { conversation: text } })
      },
      delete: async (everyone) => {
        if (everyone) await this.sock.sendMessage(jid, { delete: key })
        else
          await this.sock.chatModify(
            { deleteForMe: { key, deleteMedia: false, timestamp: stamp(row) } },
            jid,
          )
        this.forget(ref(key))
      },
      star: () => star(true),
      unstar: () => star(false),
      pin: (seconds) => pin(1, seconds),
      unpin: () => pin(2, 0),
      forward: (target) =>
        this.sock.sendMessage(remote(target), { forward: row }),
      getInfo: async () =>
        Object.fromEntries(
          ['delivery', 'read', 'played'].map((k) => [
            k,
            (row.userReceipt || [])
              .filter((r) => r[k + 'Timestamp'])
              .map((r) => ({
                id: wid(r.userJid),
                t: Number(r[k + 'Timestamp']),
              })),
          ]),
        ),
      downloadMedia: async () => {
        const stream = await this.lib.downloadMediaMessage(row, 'stream', {})
        const parts = []
        let bytes = 0
        for await (const part of stream) {
          bytes += part.length
          if (bytes > 18 * 1024 * 1024) throw Error('Attachment exceeds 18 MiB')
          parts.push(part)
        }
        return {
          data: Buffer.concat(parts).toString('base64'),
          mimetype: payload.mimetype,
          filename: payload.fileName,
          filesize: bytes,
        }
      },
    }
  }
  async getChats() {
    return [...this.chats.values()].map((c) => {
      const latest = c.latest && (this.rows.get(c.latest)?.row || this.history.get(c.latest))
      return {
      ...c,
      ...this.display(c.id._serialized),
      lastMessage: latest ? this.wrap(latest) : null,
      }
    })
  }
  messages(id) {
    return [...this.rows.values()]
      .map((i) => i.row)
      .filter((r) => !id || local(r.key.remoteJid) === id)
      .sort((a, b) => stamp(a) - stamp(b))
  }
  async modify(id, patch) {
    const lastMessages = this.messages(id).slice(-1)
    if (!lastMessages.length)
      throw Error('Wait for the latest chat message to sync.')
    await this.sock.chatModify({ ...patch, lastMessages }, remote(id))
    return true
  }
  async getChatById(id) {
    const presence = (mode) => this.sock.sendPresenceUpdate(mode, remote(id))
    const clear = async (remove) => {
      await this.modify(id, remove ? { delete: true } : { clear: true })
      this.drop(id, remove)
      return true
    }
    return {
      ...this.chat(id),
      ...this.display(id),
      fetchPage: async (limit, offset) =>
        this.history.page(id, limit, offset).map(r => this.wrap(r)),
      fetchMessages: async ({ limit }) =>
        this.messages(id)
          .slice(-limit)
          .map((r) => this.wrap(r)),
      clearMessages: () => clear(false),
      delete: () => clear(true),
      sendStateTyping: () => presence('composing'),
      sendStateRecording: () => presence('recording'),
      clearState: () => presence('paused'),
    }
  }
  async getContacts() {
    return [...this.contacts.values()].map(c => ({ ...c, ...this.display(c.id._serialized) }))
  }
  async getContactById(id) {
    const c = this.contacts.get(id) || this.contacts.get(this.aliases.get(id))
    return c && { ...c, id: wid(id), ...this.display(id) }
  }
  async getMessageById(id) {
    const row = this.history.get(id)
    return row ? this.wrap(row) : null
  }
  async searchMessages(q, { chatId, limit }) {
    const results = []
    const needle = q.toLowerCase()
    for (const row of this.history.scan(chatId)) {
      const msg = this.wrap(row)
      if (msg.body.toLowerCase().includes(needle)) results.push(msg)
      if (results.length >= limit) break
    }
    return results
  }
  async older(id, before, remaining = 100) {
    const history = this.history
    const oldest = history.oldest(id)
    if (!oldest || !stamp(oldest)) return { status: 'no_anchor', complete: false }
    const result = { oldest: stamp(oldest), count: history.count.get(id).n, complete: false }
    if (before && stamp(oldest) < before) return { ...result, status: 'reached_date' }
    const previous = this.requests.get(id)
    if (previous && previous.until > Date.now() && previous.anchor === ref(oldest.key))
      return { ...result, status: 'waiting', retryAfterSeconds: Math.ceil((previous.until - Date.now()) / 1000) }
    if (!this.sock || !this.info) throw Error('Link the phone first')
    this.requests.set(id, { anchor: ref(oldest.key), until: Date.now() + 30000 })
    const request = this.requests.get(id)
    const generation = this.generation
    try {
      await this.sock.fetchMessageHistory(50, oldest.key, stamp(oldest) * 1000)
    } catch {
      if (this.history === history) this.requests.delete(id)
      return { ...result, status: 'request_failed' }
    }
    if (remaining > 1) {
      const check = () => {
        if (this.generation !== generation || this.history !== history || this.requests.get(id) !== request) return
        const first = history.oldest(id)
        if (!first || stamp(first) < before) return
        if (stamp(first) < result.oldest) {
          this.older(id, before, remaining - 1).catch(() => this.emit('history'))
        } else if (Date.now() < request.until) {
          setTimeout(check, 5000).unref()
        }
      }
      setTimeout(check, 5000).unref()
    }
    return { ...result, status: 'requested', retryAfterSeconds: 5 }
  }
  async datePage(id, start, end, limit, offset) {
    const first = this.history.oldest(id)
    return { oldest: first ? stamp(first) : null,
      rows: this.history.page(id, limit, offset, start, end).map(row => this.wrap(row)) }
  }
  async getNumberId(phone) {
    const found = (await this.sock.onWhatsApp(phone))?.find((r) => r.exists)
    return found ? wid(found.jid) : null
  }
  async getProfilePicUrl(id) {
    return this.sock.profilePictureUrl(remote(id), 'preview', 8000)
  }
  async sendMessage(id, body, opts = {}) {
    const jid = remote(id)
    let content = body
    if (typeof body === 'string') content = { text: body, linkPreview: null }
    if (body instanceof MessageMedia) {
      const type = body.mimetype.split('/')[0]
      const field =
        opts.sendMediaAsDocument || !['image', 'video', 'audio'].includes(type)
          ? 'document'
          : type
      content = {
        [field]: Buffer.from(body.data, 'base64'),
        mimetype: body.mimetype,
        fileName: body.filename || 'attachment',
        caption: opts.caption,
        ptt: !!opts.sendAudioAsVoice,
        viewOnce: !!opts.isViewOnce,
      }
    }
    const sent = await this.sock.sendMessage(jid, content, {
      quoted: opts.quotedMessageId && this.history.get(opts.quotedMessageId),
    })
    if (!sent) throw Error('WhatsApp did not confirm the message')
    const msg = this.remember(sent)
    if (msg) this.emit('message_create', msg)
    return msg || this.wrap(sent)
  }
  async sendSeen(id) {
    const keys = this.messages(id)
      .filter((m) => !m.key.fromMe)
      .slice(-50)
      .map((m) => m.key)
    if (keys.length) await this.sock.readMessages(keys)
    this.chat(id).unreadCount = 0
    return true
  }
  markChatUnread(id) {
    return this.modify(id, { markRead: false })
  }
  archiveChat(id) {
    return this.modify(id, { archive: true })
  }
  unarchiveChat(id) {
    return this.modify(id, { archive: false })
  }
  async pinChat(id) {
    await this.sock.chatModify({ pin: true }, remote(id))
    return true
  }
  async unpinChat(id) {
    await this.sock.chatModify({ pin: false }, remote(id))
    return true
  }
  muteChat(id, until) {
    return this.sock.chatModify({ mute: until?.getTime() || -1 }, remote(id))
  }
  unmuteChat(id) {
    return this.sock.chatModify({ mute: null }, remote(id))
  }
  createGroup(title, ids) {
    return this.sock.groupCreate(title, ids.map(remote))
  }
}
module.exports = { SocketClient, MessageMedia, Poll, Location }
