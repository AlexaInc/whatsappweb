'use strict'

/**
 * WhatsApp connection manager built on @alexainc/baileys-mod
 * (github:alexainc/baileys-mod) — the same library the alexa-v3 bot uses.
 *
 * Socket setup follows the bot's src/index.js pattern:
 *   useMultiFileAuthState + makeCacheableSignalKeyStore + fetchLatestBaileysVersion
 *   sock.ev.on('connection.update') for QR/reconnect, sock.ev.on('creds.update', saveCreds)
 *
 * Differences: QR is forwarded to the browser (rendered as a data-URL image)
 * instead of printed in a terminal, and every baileys event is normalised
 * and pushed to connected React clients through `onEvent`.
 */

const fs = require('fs')
const path = require('path')
const QRCode = require('qrcode')
const P = require('pino')

const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  makeInMemoryStore,
  downloadMediaMessage,
  jidNormalizedUser,
} = require('@alexainc/baileys-mod')

const {
  normalizeJid,
  normalizeMessage,
  buildChatSummaries,
  summaryForChat,
  sliceMessages,
  messageListOf,
  rawMessagesOf,
  tsSec,
  isBroadcastJid,
} = require('./store')

const logger = P({ level: process.env.LOG_LEVEL || 'info' })
const AUTH_DIR = process.env.AUTH_DIR
  ? path.resolve(process.env.AUTH_DIR)
  : path.join(__dirname, '..', 'auth_info')

const MEDIA_CACHE_MAX_BYTES = 64 * 1024 * 1024
const AVATAR_TTL_MS = 10 * 60 * 1000

function debounce(fn, ms) {
  let t = null
  return (...args) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...args), ms)
  }
}

class WhatsAppManager {
  /**
   * @param {(evt: object) => void} onEvent  broadcast hook (WebSocket fan-out)
   */
  constructor(onEvent) {
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {}
    this.sock = null
    this.store = null
    this.state = {
      connection: 'init', // init | connecting | qr | open | close | loggedOut
      qrString: null,
      qrDataUrl: null,
      pairingCode: null,
      me: null, // { id, phone, name, lid }
      lastError: null,
    }
    this.reconnectTimer = null
    this.stopping = false
    this.presences = new Map() // jid -> { state, lastSeen }
    this.reactions = new Map() // targetMsgId -> Map<senderJid, emoji>
    this.avatarCache = new Map() // jid -> { url, ts }
    this.mediaCache = new Map() // key -> { buf, mime, size, ts }
    this.mediaCacheBytes = 0

    this.broadcastChatsSoon = debounce(() => this.pushChats(), 350)
    this.broadcastChatSoon = debounce((ids) => {
      for (const id of ids) this.pushChat(id)
    }, 250)
  }

  // -------------------------------------------------------------------------
  // status / serialization
  // -------------------------------------------------------------------------

  getStatus() {
    return {
      connection: this.state.connection,
      connected: this.state.connection === 'open',
      qrDataUrl: this.state.qrDataUrl,
      pairingCode: this.state.pairingCode,
      me: this.state.me,
      lastError: this.state.lastError,
    }
  }

  emit(obj) {
    try { this.onEvent(obj) } catch (e) { logger.error({ err: e }, 'broadcast failed') }
  }

  emitConnection() {
    this.emit({ type: 'connection', ...this.getStatus() })
  }

  ctx() {
    return {
      meJid: this.state.me?.id ? normalizeJid(this.state.me.id) : undefined,
      presences: this.presences,
      reactionsFor: (msgId) => this.reactionsFor(msgId),
    }
  }

  reactionsFor(msgId) {
    const m = this.reactions.get(msgId)
    if (!m) return []
    return [...m.entries()].map(([sender, emoji]) => ({ sender, emoji }))
  }

  pushChats() {
    if (!this.store) return
    try {
      this.emit({ type: 'chats', chats: buildChatSummaries(this.store, this.ctx()) })
    } catch (e) { logger.error({ err: e }, 'buildChatSummaries failed') }
  }

  pushChat(jid) {
    if (!this.store || !jid) return
    try {
      const summary = summaryForChat(this.store, jid, this.ctx())
      if (summary) this.emit({ type: 'chat', chat: summary })
    } catch (e) { logger.error({ err: e }, 'pushChat failed') }
  }

  normalize(raw) {
    return normalizeMessage(raw, {
      contacts: this.store?.contacts,
      meJid: this.ctx().meJid,
      reactions: this.reactionsFor(raw?.key?.id),
    })
  }

  // -------------------------------------------------------------------------
  // connection lifecycle
  // -------------------------------------------------------------------------

  async connect() {
    if (this.sock || this.stopping) return
    this.state.connection = 'connecting'
    this.emitConnection()

    try {
      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
      const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }))

      this.store = makeInMemoryStore({ logger: P({ level: 'silent' }) })

      const sock = makeWASocket({
        version,
        logger: P({ level: process.env.LOG_LEVEL || 'info' }),
        printQRInTerminal: false, // QR is rendered in the browser instead
        browser: ['WhatsAppWebClone', 'Chrome', '1.0.0'],
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'fatal' })),
        },
        // resolve quoted / edited originals from our store
        getMessage: async (key) => {
          const list = messageListOf(this.store, key.remoteJid)
          return list?.get?.(key.id)
        },
        syncFullHistory: true,
        markOnlineOnConnect: false,
      })
      this.sock = sock
      this.store.bind(sock.ev)
      this.bindEvents(sock, saveCreds)
    } catch (err) {
      logger.error({ err }, 'failed to create socket')
      this.state.connection = 'close'
      this.state.lastError = err.message
      this.emitConnection()
      this.scheduleReconnect()
    }
  }

  bindEvents(sock, saveCreds) {
    sock.ev.on('creds.update', saveCreds)

    sock.ev.on('connection.update', async (update) => {
      if (this.sock && this.sock !== sock) return // stale socket from a previous connect()
      const { connection, lastDisconnect, qr } = update

      if (qr) {
        this.state.qrString = qr
        this.state.connection = 'qr'
        try {
          this.state.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 1 })
        } catch { this.state.qrDataUrl = null }
        this.emitConnection()
      }

      if (connection === 'open') {
        this.state.connection = 'open'
        this.state.qrString = null
        this.state.qrDataUrl = null
        this.state.pairingCode = null
        this.state.lastError = null
        const me = sock.authState?.creds?.me
        const meId = me?.id || sock.user?.id || ''
        this.state.me = meId
          ? {
              id: normalizeJid(meId),
              phone: normalizeJid(meId).split('@')[0].split(':')[0],
              name: me?.name || sock.user?.name || '',
              lid: me?.lid ? normalizeJid(me.lid) : null,
            }
          : null
        logger.info({ me: this.state.me }, 'WhatsApp connected')
        this.emitConnection()
        this.pushChats()
        // seed group subjects so group chats get proper names in the list
        try {
          const groups = await sock.groupFetchAllParticipating()
          if (this.store?.groupMetadata) {
            for (const [jid, meta] of Object.entries(groups)) this.store.groupMetadata[jid] = meta
          }
          this.pushChats()
        } catch (e) { logger.warn({ err: e.message }, 'groupFetchAllParticipating failed') }
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode
        const errMsg = lastDisconnect?.error?.message || 'connection closed'
        logger.warn({ statusCode, errMsg }, 'connection closed')
        this.state.lastError = errMsg
        const loggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401
        this.state.connection = loggedOut ? 'loggedOut' : 'close'
        this.state.qrDataUrl = null
        this.state.me = null
        this.emitConnection()
        this.teardownSocket()
        if (!loggedOut && !this.stopping) this.scheduleReconnect()
      }
    })

    // ---- chats / contacts -------------------------------------------------
    sock.ev.on('chats.upsert', (chats) => {
      this.broadcastChatSoon(chats.map((c) => c.id).filter(Boolean))
    })
    sock.ev.on('chats.update', (updates) => {
      this.broadcastChatSoon(updates.map((c) => c.id).filter(Boolean))
    })
    sock.ev.on('chats.delete', (ids) => {
      this.emit({ type: 'chatDelete', ids: (ids || []).map((i) => normalizeJid(typeof i === 'string' ? i : i.id)) })
    })
    sock.ev.on('contacts.upsert', (contacts) => {
      this.emit({
        type: 'contacts',
        contacts: contacts.map((c) => ({
          id: normalizeJid(c.id),
          name: c.name || '',
          notify: c.notify || '',
          verifiedName: c.verifiedName || '',
          phoneNumber: c.phoneNumber ? normalizeJid(c.phoneNumber) : '',
          lid: c.lid ? normalizeJid(c.lid) : '',
        })),
      })
      this.broadcastChatsSoon()
    })
    sock.ev.on('contacts.update', (updates) => {
      this.emit({
        type: 'contacts',
        contacts: updates.map((c) => ({
          id: normalizeJid(c.id),
          name: c.name || '',
          notify: c.notify || '',
          verifiedName: c.verifiedName || '',
          phoneNumber: c.phoneNumber ? normalizeJid(c.phoneNumber) : '',
          lid: c.lid ? normalizeJid(c.lid) : '',
        })),
      })
      this.broadcastChatsSoon()
    })

    // ---- history sync ------------------------------------------------------
    sock.ev.on('messaging-history.set', ({ chats, messages, isLatest, progress }) => {
      logger.info({ chats: chats?.length, messages: messages?.length, isLatest, progress }, 'history sync')
      // push the freshly-synced messages for the affected chats
      const byJid = new Map()
      for (const m of messages || []) {
        const jid = normalizeJid(m.key?.remoteJid || '')
        if (!jid || isBroadcastJid(jid)) continue
        if (!byJid.has(jid)) byJid.set(jid, [])
        byJid.get(jid).push(m)
      }
      for (const [jid, msgs] of byJid) {
        const normalized = msgs.map((m) => this.normalize(m)).filter(Boolean)
        if (normalized.length) {
          this.emit({ type: 'messages', jid, messages: normalized, upsertType: 'history' })
        }
      }
      this.broadcastChatsSoon()
    })

    // ---- messages ----------------------------------------------------------
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      const byJid = new Map()
      for (const raw of messages || []) {
        const jid = normalizeJid(raw.key?.remoteJid || '')
        if (!jid || isBroadcastJid(jid)) continue
        if (!byJid.has(jid)) byJid.set(jid, [])
        byJid.get(jid).push(raw)
      }
      for (const [jid, raws] of byJid) {
        const normalized = raws.map((m) => this.normalize(m)).filter(Boolean)
        if (normalized.length) {
          this.emit({ type: 'messages', jid, messages: normalized, upsertType: type })
        }
      }
      if (type === 'notify') {
        this.broadcastChatSoon([...byJid.keys()])
      }
    })

    sock.ev.on('messages.update', (updates) => {
      const out = []
      for (const { key, update } of updates || []) {
        const jid = normalizeJid(key?.remoteJid || '')
        if (!jid || !key?.id) continue
        const item = { jid, id: key.id }
        if (typeof update?.status === 'number') item.status = update.status
        if (update?.message) {
          const n = this.normalize({ key, message: update.message, messageTimestamp: update.messageTimestamp })
          if (n) { item.kind = n.kind; item.text = n.text; item.media = n.media; item.extra = n.extra; item.edited = true }
        }
        out.push(item)
      }
      if (out.length) this.emit({ type: 'messageUpdate', updates: out })
    })

    sock.ev.on('messages.delete', (item) => {
      if (item?.jid && item.all) {
        this.emit({ type: 'messagesDelete', jid: normalizeJid(item.jid), ids: [], all: true })
      } else if (Array.isArray(item?.keys)) {
        const byJid = new Map()
        for (const k of item.keys) {
          const jid = normalizeJid(k.remoteJid || '')
          if (!byJid.has(jid)) byJid.set(jid, [])
          byJid.get(jid).push(k.id)
        }
        for (const [jid, ids] of byJid) this.emit({ type: 'messagesDelete', jid, ids })
      }
    })

    sock.ev.on('messages.reaction', (payload) => {
      const items = Array.isArray(payload) ? payload : payload?.reactions || []
      for (const r of items) {
        const key = r.key || {}
        const targetId = key.id
        const sender = normalizeJid(r.participant || key.participant || '')
        const emoji = r.reaction?.text || ''
        if (!targetId || !sender) continue
        if (!this.reactions.has(targetId)) this.reactions.set(targetId, new Map())
        const m = this.reactions.get(targetId)
        if (emoji) m.set(sender, emoji); else m.delete(sender)
        if (!m.size) this.reactions.delete(targetId)
        this.emit({
          type: 'reaction',
          jid: normalizeJid(key.remoteJid || ''),
          targetId,
          reactions: [...m.entries()].map(([s, e]) => ({ sender: s, emoji: e })),
        })
      }
    })

    // ---- presence / groups / calls -----------------------------------------
    sock.ev.on('presence.update', ({ id, presences }) => {
      const jid = normalizeJid(id || '')
      if (!jid) return
      for (const [participant, p] of Object.entries(presences || {})) {
        const state = p.lastKnownPresence || 'unavailable'
        const lastSeen = p.lastSeen ? Math.floor(p.lastSeen / 1000) : 0
        this.presences.set(normalizeJid(participant), { state, lastSeen })
      }
      this.emit({ type: 'presence', jid, presences })
    })

    sock.ev.on('groups.upsert', (groups) => {
      this.broadcastChatSoon((groups || []).map((g) => g.id).filter(Boolean))
    })
    sock.ev.on('groups.update', (updates) => {
      this.broadcastChatSoon((updates || []).map((g) => g.id).filter(Boolean))
    })

    sock.ev.on('call', (calls) => {
      for (const call of calls || []) {
        this.emit({
          type: 'call',
          call: {
            id: call.id,
            from: normalizeJid(call.from || call.chatId || ''),
            status: call.status,
            isVideo: !!call.isVideo,
            isGroup: !!call.isGroup,
            date: call.date || null,
          },
        })
      }
    })
  }

  teardownSocket() {
    try { this.sock?.ev?.removeAllListeners?.() } catch {}
    try { this.sock?.end?.(undefined) } catch {}
    this.sock = null
  }

  scheduleReconnect(delayMs = 3000) {
    if (this.reconnectTimer || this.stopping) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delayMs)
    if (this.reconnectTimer.unref) this.reconnectTimer.unref()
  }

  async stop() {
    this.stopping = true
    clearTimeout(this.reconnectTimer)
    this.teardownSocket()
  }

  /** Log this device out, wipe the session, and restart so a fresh QR appears. */
  async logout() {
    const sock = this.sock
    this.stopping = true
    try { await sock?.logout?.() } catch {}
    this.teardownSocket()
    try { fs.rmSync(AUTH_DIR, { recursive: true, force: true }) } catch {}
    this.store = null
    this.presences.clear()
    this.reactions.clear()
    this.avatarCache.clear()
    this.state = {
      connection: 'loggedOut', qrString: null, qrDataUrl: null,
      pairingCode: null, me: null, lastError: 'logged out',
    }
    this.emitConnection()
    this.emit({ type: 'chats', chats: [] })
    this.stopping = false
    setTimeout(() => this.connect(), 800)
  }

  // -------------------------------------------------------------------------
  // reads
  // -------------------------------------------------------------------------

  getChats() {
    if (!this.store) return []
    return buildChatSummaries(this.store, this.ctx())
  }

  getMessages(jid, opts = {}) {
    if (!this.store) return []
    return sliceMessages(this.store, normalizeJid(jid), opts, this.ctx())
  }

  rawMessage(jid, id) {
    if (!this.store) return null
    const list = messageListOf(this.store, jid)
    return list?.get?.(id) || null
  }

  /** Ask WhatsApp for older history on demand, then return the (now longer) slice. */
  async loadOlderHistory(jid, count = 50) {
    if (!this.sock || this.state.connection !== 'open') {
      return { messages: this.getMessages(jid, { limit: count }), fetched: false }
    }
    const normJid = normalizeJid(jid)
    const before = rawMessagesOf(this.store, normJid)
    const oldest = before[0]
    if (!oldest?.key) return { messages: this.getMessages(jid, { limit: count }), fetched: false }
    try {
      await this.sock.fetchMessageHistory(count, oldest.key, tsSec(oldest) * 1000)
    } catch (e) {
      logger.warn({ err: e.message }, 'fetchMessageHistory failed')
      return { messages: this.getMessages(jid, { limit: count }), fetched: false }
    }
    // history arrives asynchronously via messaging-history.set — poll briefly
    const deadline = Date.now() + 6000
    while (Date.now() < deadline) {
      const now = rawMessagesOf(this.store, normJid)
      if (now.length > before.length) break
      await new Promise((r) => setTimeout(r, 400))
    }
    return { messages: this.getMessages(jid, { limit: count }), fetched: true }
  }

  async getAvatarUrl(jid) {
    const key = normalizeJid(jid)
    const hit = this.avatarCache.get(key)
    if (hit && Date.now() - hit.ts < AVATAR_TTL_MS) return hit.url
    let url = null
    if (this.sock && this.state.connection === 'open') {
      try { url = (await this.sock.profilePictureUrl(key)) || null } catch { url = null }
    }
    this.avatarCache.set(key, { url, ts: Date.now() })
    return url
  }

  async getGroup(jid) {
    if (!this.sock) return null
    return this.sock.groupMetadata(normalizeJid(jid))
  }

  async getGroups() {
    if (!this.sock || this.state.connection !== 'open') return []
    const groups = await this.sock.groupFetchAllParticipating()
    return Object.values(groups).map((g) => ({
      id: normalizeJid(g.id),
      subject: g.subject || '',
      size: g.participants?.length || 0,
      desc: g.desc || '',
    }))
  }

  // -------------------------------------------------------------------------
  // writes
  // -------------------------------------------------------------------------

  requireOpen() {
    if (!this.sock || this.state.connection !== 'open') {
      const err = new Error('WhatsApp is not connected. Scan the QR code first.')
      err.status = 409
      throw err
    }
    return this.sock
  }

  async sendText(jid, text, quotedRef) {
    const sock = this.requireOpen()
    const options = {}
    if (quotedRef) {
      const raw = this.rawMessage(jid, quotedRef.id)
      if (raw) options.quoted = raw
    }
    const sent = await sock.sendMessage(normalizeJid(jid), { text }, options)
    return this.normalize(sent)
  }

  /**
   * kind: 'image' | 'video' | 'audio' | 'document' | 'sticker'
   * buffer: Buffer (already decoded from base64 by the API layer)
   */
  async sendMedia(jid, { kind, buffer, fileName, mimetype, caption, ptt }) {
    const sock = this.requireOpen()
    let content
    switch (kind) {
      case 'image':
        content = { image: buffer, caption: caption || undefined, mimetype: mimetype || undefined }
        break
      case 'video':
        content = { video: buffer, caption: caption || undefined, mimetype: mimetype || undefined, gifPlayback: mimetype === 'image/gif' }
        break
      case 'audio':
        content = { audio: buffer, mimetype: mimetype || 'audio/ogg; codecs=opus', ptt: !!ptt }
        break
      case 'sticker':
        content = { sticker: buffer }
        break
      case 'document':
      default:
        content = { document: buffer, fileName: fileName || 'file', mimetype: mimetype || 'application/octet-stream', caption: caption || undefined }
        break
    }
    const sent = await sock.sendMessage(normalizeJid(jid), content)
    return this.normalize(sent)
  }

  async setPresence(jid, type) {
    const sock = this.requireOpen()
    await sock.sendPresenceUpdate(type, normalizeJid(jid))
  }

  async subscribePresence(jid) {
    if (!this.sock || this.state.connection !== 'open') return
    try { await this.sock.presenceSubscribe(normalizeJid(jid)) } catch {}
  }

  async markRead(jid, ids) {
    const sock = this.requireOpen()
    const normJid = normalizeJid(jid)
    const keys = []
    for (const id of ids || []) {
      const raw = this.rawMessage(normJid, id)
      if (raw?.key) keys.push(raw.key)
      else keys.push({ remoteJid: normJid, id, fromMe: false })
    }
    if (keys.length) await sock.readMessages(keys)
    this.broadcastChatSoon([normJid])
  }

  /** Resolve a phone number to a WhatsApp JID (checks the number is on WhatsApp). */
  async resolvePhone(phone) {
    const sock = this.requireOpen()
    const digits = String(phone || '').replace(/\D/g, '')
    if (!digits) { const e = new Error('Phone number required'); e.status = 400; throw e }
    const jid = `${digits}@s.whatsapp.net`
    const res = await sock.onWhatsApp(jid)
    const found = res?.[0]
    return { jid: found?.jid || jid, exists: !!found?.exists }
  }

  /** Link with an 8-char pairing code instead of QR. */
  async requestPairing(phone) {
    const sock = this.sock
    if (!sock) { const e = new Error('Socket not ready yet — wait for the QR screen, then try again'); e.status = 409; throw e }
    if (sock.authState?.creds?.registered) {
      const e = new Error('Already linked. Log out first to use a pairing code.')
      e.status = 409; throw e
    }
    const digits = String(phone || '').replace(/\D/g, '')
    if (!digits) { const e = new Error('Phone number required'); e.status = 400; throw e }
    const code = await sock.requestPairingCode(digits)
    this.state.pairingCode = code
    this.emitConnection()
    return code
  }

  // calls (baileys-mod extras) ------------------------------------------------
  async acceptCall(callId, from, isVideo) {
    const sock = this.requireOpen()
    return sock.acceptCall(callId, normalizeJid(from), { isVideo: !!isVideo })
  }

  async rejectCall(callId, from) {
    const sock = this.requireOpen()
    return sock.rejectCall(callId, normalizeJid(from))
  }

  async terminateCall(callId, from) {
    const sock = this.requireOpen()
    return sock.terminateCall(callId, normalizeJid(from), 'user hangup')
  }

  // -------------------------------------------------------------------------
  // media download (for rendering images/video/audio in the browser)
  // -------------------------------------------------------------------------

  async downloadMedia(jid, msgId) {
    const cacheKey = `${normalizeJid(jid)}|${msgId}`
    const hit = this.mediaCache.get(cacheKey)
    if (hit) {
      hit.ts = Date.now()
      return hit
    }
    const sock = this.requireOpen()
    const raw = this.rawMessage(jid, msgId)
    if (!raw) {
      const e = new Error('Message not in local store (history may not have synced yet)')
      e.status = 404; throw e
    }
    const normalized = this.normalize(raw)
    const buf = await downloadMediaMessage(raw, 'buffer', {}, {
      logger: P({ level: 'silent' }),
      reuploadRequest: sock.updateMediaMessage,
    })
    const buffer = Buffer.from(buf)
    const mime = normalized?.media?.mimetype || 'application/octet-stream'
    const entry = {
      buf: buffer,
      mime,
      fileName: normalized?.media?.fileName || '',
      size: buffer.length,
      ts: Date.now(),
    }
    this.mediaCache.set(cacheKey, entry)
    this.mediaCacheBytes += buffer.length
    // simple eviction: oldest first until under budget
    while (this.mediaCacheBytes > MEDIA_CACHE_MAX_BYTES && this.mediaCache.size > 1) {
      const oldestKey = this.mediaCache.keys().next().value
      if (oldestKey === cacheKey) break
      const old = this.mediaCache.get(oldestKey)
      this.mediaCache.delete(oldestKey)
      this.mediaCacheBytes -= old.size
    }
    return entry
  }
}

module.exports = { WhatsAppManager, AUTH_DIR }
