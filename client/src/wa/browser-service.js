// In-browser WhatsApp service: runs @alexainc/baileys-mod entirely in the
// page (bundled separately by scripts/build-wa-bundle.mjs and lazy-loaded),
// with the linked-device session stored in IndexedDB. No server involved.
//
// It emits exactly the same event shapes as server/whatsapp.js so the React
// app can treat both transports identically.
//
// Connection lifecycle mirrors alexa-v3's proven flow
// (startWhatsAppConnection in AlexaInc/alexa-v3):
//  - First-ever login uses a minimal pairing socket (creds only, no keys
//    store). On open it is discarded and the connection restarts into the
//    normal full-config flow with creds re-read from storage.
//  - A fresh pairing surfaces as `isNewLogin` on connection.update (the
//    server expects a restart with the registered creds) — we restart.
//  - Any other close restarts after 5s; 401 wipes the stored session.

import { Buffer } from 'buffer'
import QRCode from 'qrcode'
import makeWASocket from '@alexainc/baileys-mod/lib/Socket/index.js'
import { DisconnectReason } from '@alexainc/baileys-mod/lib/Types/index.js'
import { initAuthCreds, makeCacheableSignalKeyStore } from '@alexainc/baileys-mod/lib/Utils/auth-utils.js'
import { makeInMemoryStore } from '@alexainc/baileys-mod/lib/Store/make-in-memory-store.js'
import { downloadMediaMessage } from '@alexainc/baileys-mod/lib/Utils/messages.js'
import { fetchLatestBaileysVersion } from '@alexainc/baileys-mod/lib/Utils/generics.js'
import { createBrowserAuthState } from './idb-auth-state.js'
import storePkg from '../../../server/store.js'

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
} = storePkg

const noop = () => {}
const fakeLogger = {
  level: 'silent',
  trace: noop, debug: noop, info: noop, warn: noop, error: noop, fatal: noop,
  child() { return this },
  silent: noop,
}

function debounce(fn, ms) {
  let t = null
  return (...args) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...args), ms)
  }
}

const AVATAR_TTL_MS = 10 * 60 * 1000

// Latest WhatsApp protocol version, fetched once per page load (as
// alexa-v3 and server mode do). The fork's bundled default version goes
// stale, and WhatsApp closes post-login connections presenting it —
// surfacing as endless "connection closed — reconnecting" loops.
let waVersionPromise = null
function latestWaVersion() {
  if (!waVersionPromise) {
    waVersionPromise = fetchLatestBaileysVersion()
      .then((r) => r?.version || null)
      .catch(() => null)
  }
  return waVersionPromise
}

export class BrowserWhatsApp {
  constructor(onEvent) {
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {}
    this.sock = null
    this.store = null
    this.auth = null
    this.state = {
      connection: 'init',
      qrString: null,
      qrDataUrl: null,
      pairingCode: null,
      me: null,
      lastError: null,
    }
    this.stopping = false
    this.reconnectTimer = null
    this.restartTimer = null
    this.connectPromise = null
    this.closesWithoutOpen = 0 // consecutive closes before ever reaching 'open'
    this.presences = new Map()
    this.reactions = new Map()
    this.avatarCache = new Map()
    this.mediaUrls = new Map() // "jid|id" -> Promise<string>|string(blob url)

    this.broadcastChatsSoon = debounce(() => this.pushChats(), 350)
    this.broadcastChatSoon = debounce((ids) => {
      for (const id of ids) this.pushChat(id)
    }, 250)
  }

  // ------------------------------------------------------------------ misc
  getStatus() {
    return {
      connection: this.state.connection,
      connected: this.state.connection === 'open',
      qrDataUrl: this.state.qrDataUrl,
      qrString: this.state.qrString,
      pairingCode: this.state.pairingCode,
      me: this.state.me,
      lastError: this.state.lastError,
    }
  }

  emit(obj) {
    try { this.onEvent(obj) } catch {}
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
    } catch {}
  }

  pushChat(jid) {
    if (!this.store || !jid) return
    try {
      const summary = summaryForChat(this.store, jid, this.ctx())
      if (summary) this.emit({ type: 'chat', chat: summary })
    } catch {}
  }

  normalize(raw) {
    return normalizeMessage(raw, {
      contacts: this.store?.contacts,
      meJid: this.ctx().meJid,
      reactions: this.reactionsFor(raw?.key?.id),
    })
  }

  async handleQr(qr) {
    this.state.qrString = qr
    this.state.connection = 'qr'
    try {
      this.state.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 1 })
    } catch {
      // No canvas available (embedded webviews, tests): fall back to an
      // SVG data URI, which the qrcode lib renders in pure JS.
      try {
        const svg = await QRCode.toString(qr, { type: 'svg', margin: 1 })
        this.state.qrDataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`
      } catch {
        this.state.qrDataUrl = null
      }
    }
    this.emitConnection()
  }

  // -------------------------------------------------------------- lifecycle
  async connect() {
    if (this.connectPromise) return this.connectPromise
    if (this.sock || this.stopping) return
    this.connectPromise = this._connect()
      .catch(() => {})
      .finally(() => { this.connectPromise = null })
    return this.connectPromise
  }

  async _connect() {
    if (this.sock || this.stopping) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.state.connection = 'connecting'
    this.emitConnection()

    try {
      this.auth = await createBrowserAuthState({
        initAuthCreds,
        makeCacheableSignalKeyStore,
        logger: fakeLogger,
      })
      this.store = makeInMemoryStore({ logger: fakeLogger })

      if (!this.auth.hadSavedCreds) {
        // First-ever login: minimal pairing socket (creds only, no keys
        // store) — exactly like alexa-v3's first-time QR flow. It exists
        // only to get the device paired and creds persisted; on open it
        // is discarded and replaced by the full-config socket below.
        const sock = makeWASocket({
          logger: fakeLogger,
          printQRInTerminal: false,
          browser: ['WhatsAppWebClone', 'Chrome', '1.0.0'],
          auth: { creds: this.auth.creds },
        })
        this.sock = sock
        this.bindFirstLoginEvents(sock, this.auth.saveCreds)
        return
      }

      const version = await latestWaVersion()

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        logger: fakeLogger,
        printQRInTerminal: false,
        browser: ['WhatsAppWebClone', 'Chrome', '1.0.0'],
        auth: {
          creds: this.auth.creds,
          keys: this.auth.keys,
        },
        getMessage: async (key) => {
          const list = messageListOf(this.store, key.remoteJid)
          return list?.get?.(key.id)
        },
        // No full-history sync in the browser: the post-login sync storm
        // (pure-JS crypto) can stall the tab longer than the keepalive
        // tolerance and get the connection killed. History loads on
        // demand instead (loadOlderHistory via fetchMessageHistory).
        syncFullHistory: false,
        markOnlineOnConnect: false,
        // alexa-v3's proven tolerances: the pure-JS in-browser handshake
        // needs a long connect timeout, and a 5s keepalive ping (10s of
        // silence tolerated) survives stalls that kill the 30s default
        // (35s tolerance, but only ~5s of margin after each ping).
        connectTimeoutMs: 120000,
        defaultQueryTimeoutMs: 90000,
        keepAliveIntervalMs: 5000,
      })
      this.sock = sock
      this.store.bind(sock.ev)
      this.bindEvents(sock, this.auth.saveCreds)
    } catch (err) {
      this.state.connection = 'close'
      this.state.lastError = err?.message || String(err)
      this.emitConnection()
      this.scheduleReconnect()
    }
  }

  // First-login pairing socket events (alexa-v3 first-time flow): render
  // QRs, and on open discard this socket and restart into the normal
  // full-config connection with creds re-read from storage.
  bindFirstLoginEvents(sock, saveCreds) {
    sock.ev.on('creds.update', saveCreds)

    sock.ev.on('connection.update', async (update) => {
      if (this.sock && this.sock !== sock) return // stale socket
      const { connection, lastDisconnect, qr } = update

      if (qr) await this.handleQr(qr)

      if (connection === 'open') {
        // Pairing finished — the server expects a restart with the
        // registered creds. Flush pending creds writes so the next
        // socket reads the completed registration, drop this socket,
        // and reconnect (now via the normal full-config flow).
        try { await this.auth?.flushWrites?.() } catch {}
        this.teardownSocket()
        this.connect()
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode
        const loggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401
        const errMsg = lastDisconnect?.error?.message || 'connection closed'
        this.state.lastError = statusCode ? `${errMsg} (${statusCode})` : errMsg
        this.state.connection = loggedOut ? 'loggedOut' : 'close'
        this.state.qrDataUrl = null
        this.state.me = null
        this.emitConnection()
        this.teardownSocket()
        if (loggedOut) {
          // Dead session: wipe stored creds and restart clean (fresh
          // QR), like alexa-v3 deleting its auth folder on 401.
          try { await this.auth?.clear?.() } catch {}
          if (!this.stopping) this.connect()
        } else if (!this.stopping) {
          // Retry via the normal entry point — it re-evaluates whether a
          // saved session now exists (alexa-v3 does the same).
          this.scheduleReconnect()
        }
      }
    })
  }

  bindEvents(sock, saveCreds) {
    sock.ev.on('creds.update', saveCreds)

    sock.ev.on('connection.update', async (update) => {
      if (this.sock && this.sock !== sock) return // stale socket
      const { connection, lastDisconnect, qr, isNewLogin } = update

      if (qr) await this.handleQr(qr)

      if (connection === 'open') {
        this.closesWithoutOpen = 0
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
        this.emitConnection()
        this.pushChats()
        try {
          const groups = await sock.groupFetchAllParticipating()
          if (this.store?.groupMetadata) {
            for (const [jid, meta] of Object.entries(groups)) this.store.groupMetadata[jid] = meta
          }
          this.pushChats()
        } catch {}
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode
        const loggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401
        const errMsg = lastDisconnect?.error?.message || 'connection closed'
        this.state.lastError = statusCode ? `${errMsg} (${statusCode})` : errMsg
        this.state.connection = loggedOut ? 'loggedOut' : 'close'
        this.state.qrDataUrl = null
        this.state.me = null
        this.emitConnection()
        this.teardownSocket()
        if (loggedOut) {
          // Dead session (device unlinked on the phone): wipe the stored
          // creds so the next login starts clean — mirrors alexa-v3
          // deleting its auth folder on 401.
          try { await this.auth?.clear?.() } catch {}
        } else if (!this.stopping) {
          this.closesWithoutOpen++
          if (this.closesWithoutOpen >= 5) {
            // The saved session repeatedly fails to complete a handshake
            // (never reaches open) — assume it's corrupt/poisoned: wipe
            // it and fall back to a fresh QR login instead of looping
            // on "connection closed — reconnecting" forever.
            this.closesWithoutOpen = 0
            this.state.lastError =
              'Saved WhatsApp session appears invalid — it was cleared. Please scan the QR code to link again.'
            try { await this.auth?.clear?.() } catch {}
            this.connect()
          } else {
            this.scheduleReconnect()
          }
        }
      }

      if (isNewLogin) {
        // Fresh pairing just completed on this socket (pair-success):
        // WhatsApp expects a restart with the registered creds, exactly
        // as alexa-v3 restarts here. The replacement socket loads creds
        // from storage and does not re-flag a new login, so this fires
        // once per pairing.
        this.scheduleRestart(5000)
      }
    })

    sock.ev.on('chats.upsert', (chats) => this.broadcastChatSoon(chats.map((c) => c.id).filter(Boolean)))
    sock.ev.on('chats.update', (updates) => this.broadcastChatSoon(updates.map((c) => c.id).filter(Boolean)))
    sock.ev.on('chats.delete', (ids) => {
      this.emit({ type: 'chatDelete', ids: (ids || []).map((i) => normalizeJid(typeof i === 'string' ? i : i.id)) })
    })
    const emitContacts = (contacts) => {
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
    }
    sock.ev.on('contacts.upsert', emitContacts)
    sock.ev.on('contacts.update', emitContacts)

    sock.ev.on('messaging-history.set', ({ messages }) => {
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
      if (type === 'notify') this.broadcastChatSoon([...byJid.keys()])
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
        const jid = normalizeJid(key.remoteJid || '')
        const targetId = key.id
        if (!jid || !targetId) continue
        const sender = normalizeJid(r.participant || key.participant || '')
        const emoji = r.reaction?.text || ''
        if (!this.reactions.has(targetId)) this.reactions.set(targetId, new Map())
        const m = this.reactions.get(targetId)
        if (emoji) m.set(sender, emoji); else m.delete(sender)
        if (!m.size) this.reactions.delete(targetId)
        this.emit({
          type: 'reaction',
          jid,
          targetId,
          reactions: [...m.entries()].map(([s, e]) => ({ sender: s, emoji: e })),
        })
      }
    })

    sock.ev.on('presence.update', ({ id, presences }) => {
      const jid = normalizeJid(id || '')
      if (!jid) return
      for (const [participant, p] of Object.entries(presences || {})) {
        this.presences.set(normalizeJid(participant), {
          state: p.lastKnownPresence || 'unavailable',
          lastSeen: p.lastSeen ? Math.floor(p.lastSeen / 1000) : 0,
        })
      }
      this.emit({ type: 'presence', jid, presences })
    })

    sock.ev.on('groups.upsert', (groups) => this.broadcastChatSoon((groups || []).map((g) => g.id).filter(Boolean)))
    sock.ev.on('groups.update', (updates) => this.broadcastChatSoon((updates || []).map((g) => g.id).filter(Boolean)))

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
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    try { this.sock?.ev?.removeAllListeners?.() } catch {}
    try { this.sock?.end?.(undefined) } catch {}
    this.sock = null
  }

  scheduleReconnect(delayMs = 5000) {
    if (this.reconnectTimer || this.stopping) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delayMs)
  }

  // Restart the current connection after a delay (used after a fresh
  // pairing / isNewLogin, as alexa-v3 does): flush creds writes, drop
  // the socket, and reconnect with creds re-read from storage. A close
  // arriving first cancels this via teardownSocket().
  scheduleRestart(delayMs = 5000) {
    if (this.restartTimer || this.stopping) return
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      ;(async () => {
        try { await this.auth?.flushWrites?.() } catch {}
        this.teardownSocket()
        this.connect()
      })()
    }, delayMs)
  }

  reconnectNow() {
    this.stopping = false
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.state.connection === 'open') return
    this.teardownSocket()
    this.connect()
  }

  async stop() {
    this.stopping = true
    clearTimeout(this.reconnectTimer)
    this.teardownSocket()
  }

  // Forget the locally stored session (IndexedDB) and start over with a
  // fresh QR login — without asking WhatsApp to unlink the device. The
  // manual recovery path for a corrupted/stale saved session.
  async resetSession() {
    this.stopping = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.teardownSocket()
    try { await this.auth?.clear?.() } catch {}
    if (!this.auth) {
      try {
        const fresh = await createBrowserAuthState({
          initAuthCreds,
          makeCacheableSignalKeyStore,
          logger: fakeLogger,
        })
        await fresh.clear()
      } catch {}
    }
    this.auth = null
    this.store = null
    this.closesWithoutOpen = 0
    this.presences.clear()
    this.reactions.clear()
    this.avatarCache.clear()
    this.clearMediaUrls()
    this.state = {
      connection: 'connecting', qrString: null, qrDataUrl: null,
      pairingCode: null, me: null,
      lastError: 'Saved session cleared — scan the QR code to link again.',
    }
    this.emitConnection()
    this.emit({ type: 'chats', chats: [] })
    this.stopping = false
    this.connect()
  }

  async logout() {
    const sock = this.sock
    this.stopping = true
    try { await sock?.logout?.() } catch {}
    this.teardownSocket()
    try { await this.auth?.clear?.() } catch {}
    this.store = null
    this.presences.clear()
    this.reactions.clear()
    this.avatarCache.clear()
    this.clearMediaUrls()
    this.auth = null
    this.state = {
      connection: 'loggedOut', qrString: null, qrDataUrl: null,
      pairingCode: null, me: null, lastError: 'logged out',
    }
    this.emitConnection()
    this.emit({ type: 'chats', chats: [] })
    this.stopping = false
    setTimeout(() => this.connect(), 800)
  }

  clearMediaUrls() {
    for (const v of this.mediaUrls.values()) {
      if (typeof v === 'string') {
        try { URL.revokeObjectURL(v) } catch {}
      }
    }
    this.mediaUrls.clear()
  }

  // ------------------------------------------------------------------ reads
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

  async loadOlderHistory(jid, count = 50) {
    if (!this.sock || this.state.connection !== 'open') {
      return { messages: this.getMessages(jid, { limit: count }), fetched: false }
    }
    const normJid = normalizeJid(jid)
    const before = rawMessagesOf(this.store, normJid)
    const oldest = before[0]
    if (!oldest?.key) return { messages: this.getMessages(jid, { limit: count }), fetched: false }
    const oldestId = oldest.key.id
    try {
      await this.sock.fetchMessageHistory(count, oldest.key, tsSec(oldest) * 1000)
    } catch {
      return { messages: this.getMessages(jid, { limit: count }), fetched: false }
    }
    const deadline = Date.now() + 6000
    let grew = false
    while (Date.now() < deadline) {
      if (rawMessagesOf(this.store, normJid).length > before.length) { grew = true; break }
      await new Promise((r) => setTimeout(r, 400))
    }
    if (grew && oldestId) {
      return {
        messages: sliceMessages(this.store, normJid, { limit: count, beforeId: oldestId }, this.ctx()),
        fetched: true,
      }
    }
    return { messages: this.getMessages(jid, { limit: count }), fetched: false }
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

  // ------------------------------------------------------------------ writes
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

  async sendMedia(jid, { kind, buffer: rawBuffer, fileName, mimetype, caption, ptt }) {
    const buffer = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer)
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
    const sent = await this.requireOpen().sendMessage(normalizeJid(jid), content)
    return this.normalize(sent)
  }

  async setPresence(jid, type) {
    await this.requireOpen().sendPresenceUpdate(type, normalizeJid(jid))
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
      keys.push(raw?.key || { remoteJid: normJid, id, fromMe: false })
    }
    if (keys.length) await sock.readMessages(keys)
    this.broadcastChatSoon([normJid])
  }

  async resolvePhone(phone) {
    const sock = this.requireOpen()
    const digits = String(phone || '').replace(/\D/g, '')
    if (!digits) {
      const e = new Error('Phone number required')
      e.status = 400
      throw e
    }
    const jid = `${digits}@s.whatsapp.net`
    const res = await sock.onWhatsApp(jid)
    const found = res?.[0]
    return { jid: found?.jid || jid, exists: !!found?.exists }
  }

  async requestPairing(phone) {
    const sock = this.sock
    if (!sock) {
      const e = new Error('Socket not ready yet — wait for the QR screen, then try again')
      e.status = 409
      throw e
    }
    if (sock.authState?.creds?.registered) {
      const e = new Error('Already linked. Log out first to use a pairing code.')
      e.status = 409
      throw e
    }
    const digits = String(phone || '').replace(/\D/g, '')
    if (!digits) {
      const e = new Error('Phone number required')
      e.status = 400
      throw e
    }
    const code = await sock.requestPairingCode(digits)
    this.state.pairingCode = code
    this.emitConnection()
    return code
  }

  async acceptCall(callId, from, isVideo) {
    return this.requireOpen().acceptCall(callId, normalizeJid(from), { isVideo: !!isVideo })
  }

  async rejectCall(callId, from) {
    return this.requireOpen().rejectCall(callId, normalizeJid(from))
  }

  // ------------------------------------------------------------------ media
  /** Resolve a blob: URL for a message's decrypted media (cached, deduped). */
  async downloadMediaUrl(jid, msgId) {
    const key = `${normalizeJid(jid)}|${msgId}`
    const hit = this.mediaUrls.get(key)
    if (hit) return hit

    const promise = (async () => {
      const sock = this.requireOpen()
      const raw = this.rawMessage(jid, msgId)
      if (!raw) throw new Error('Message not in local store yet')
      const normalized = this.normalize(raw)
      const buf = await downloadMediaMessage(raw, 'buffer', {}, {
        logger: fakeLogger,
        reuploadRequest: sock.updateMediaMessage,
      })
      const mime = normalized?.media?.mimetype || 'application/octet-stream'
      const url = URL.createObjectURL(new Blob([buf], { type: mime }))
      // cap the cache: evict oldest blob URLs (revoked ones are re-downloadable)
      while (this.mediaUrls.size > 40) {
        const oldestKey = this.mediaUrls.keys().next().value
        const old = this.mediaUrls.get(oldestKey)
        this.mediaUrls.delete(oldestKey)
        if (typeof old === 'string') {
          try { URL.revokeObjectURL(old) } catch {}
        }
      }
      this.mediaUrls.set(key, url)
      return url
    })()
    // don't cache failures forever
    promise.catch(() => {
      if (this.mediaUrls.get(key) === promise) this.mediaUrls.delete(key)
    })
    this.mediaUrls.set(key, promise)
    return promise
  }
}

export function createBrowserWhatsApp(onEvent) {
  return new BrowserWhatsApp(onEvent)
}

// keep Buffer referenced for bundle injectors that expect the global
void Buffer
