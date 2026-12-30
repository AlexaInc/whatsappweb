// API + WebSocket layer for the baileys-mod server (server/index.js).
// All paths are relative: in production the Express server serves the built
// client, in dev Vite proxies /api and /ws to :3001.

async function request(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

// ---------------------------------------------------------------------------
// WebSocket (server → client event stream, auto-reconnects with backoff)
// ---------------------------------------------------------------------------

let ws = null
let wsTimer = null
let wsHandler = null
let wsClosedByUser = false

function wsConnect() {
  if (wsClosedByUser) return
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = `${proto}//${location.host}/ws`
  try {
    ws = new WebSocket(url)
  } catch {
    scheduleWsReconnect()
    return
  }
  ws.onmessage = (ev) => {
    try {
      const data = JSON.parse(ev.data)
      wsHandler?.(data)
    } catch {}
  }
  ws.onopen = () => wsHandler?.({ type: '_wsopen' })
  ws.onclose = () => { ws = null; scheduleWsReconnect() }
  ws.onerror = () => { try { ws.close() } catch {} }
}

function scheduleWsReconnect() {
  if (wsClosedByUser || wsTimer) return
  wsTimer = setTimeout(() => { wsTimer = null; wsConnect() }, 2000)
  if (wsTimer.unref) wsTimer.unref()
}

export function subscribeEvents(handler) {
  wsHandler = handler
  wsClosedByUser = false
  if (!ws) wsConnect()
  return () => {
    wsHandler = null
    wsClosedByUser = true
    clearTimeout(wsTimer)
    wsTimer = null
    try { ws?.close() } catch {}
    ws = null
  }
}

// ---------------------------------------------------------------------------
// REST
// ---------------------------------------------------------------------------

export const api = {
  status: () => request('/api/status'),
  chats: () => request('/api/chats').then((d) => d.chats || []),
  messages: (jid, { limit = 50, beforeId } = {}) => {
    const q = new URLSearchParams({ limit: String(limit) })
    if (beforeId) q.set('beforeId', beforeId)
    return request(`/api/chats/${encodeURIComponent(jid)}/messages?${q}`).then((d) => d.messages || [])
  },
  loadHistory: (jid, count = 50) =>
    request(`/api/chats/${encodeURIComponent(jid)}/history`, {
      method: 'POST',
      body: JSON.stringify({ count }),
    }),
  sendText: (jid, text, quotedId) =>
    request('/api/send', {
      method: 'POST',
      body: JSON.stringify({ jid, text, quotedId: quotedId || undefined }),
    }).then((d) => d.message),
  sendMedia: (payload) =>
    request('/api/send-media', { method: 'POST', body: JSON.stringify(payload) }).then((d) => d.message),
  presence: (jid, type) =>
    request('/api/presence', { method: 'POST', body: JSON.stringify({ jid, type }) }).catch(() => {}),
  subscribePresence: (jid) =>
    request(`/api/chats/${encodeURIComponent(jid)}/subscribe`, { method: 'POST', body: '{}' }).catch(() => {}),
  markRead: (jid, ids) =>
    request('/api/read', { method: 'POST', body: JSON.stringify({ jid, ids }) }).catch(() => {}),
  resolvePhone: (phone) => request('/api/resolve', { method: 'POST', body: JSON.stringify({ phone }) }),
  requestPairing: (phone) =>
    request('/api/pairing', { method: 'POST', body: JSON.stringify({ phone }) }).then((d) => d.code),
  logout: () => request('/api/logout', { method: 'POST', body: '{}' }),
  reconnect: () => request('/api/connect', { method: 'POST', body: '{}' }).catch(() => {}),
  call: (action, payload) =>
    request(`/api/call/${action}`, { method: 'POST', body: JSON.stringify(payload) }),
}

// media bytes (decrypted on the server via downloadMediaMessage)
export const mediaUrl = (jid, msgId, download = false) =>
  `/api/media/${encodeURIComponent(jid)}/${encodeURIComponent(msgId)}${download ? '?download=1' : ''}`

// profile pictures, cached for the session
const avatarCache = new Map()
export function getAvatarUrl(jid) {
  if (!jid) return Promise.resolve(null)
  if (avatarCache.has(jid)) return avatarCache.get(jid)
  const p = fetch(apiPath(`/api/avatar/${encodeURIComponent(jid)}`))
    .then((r) => r.json())
    .then((d) => d.url || null)
    .catch(() => null)
  avatarCache.set(jid, p)
  return p
}
export function clearAvatarCache() {
  avatarCache.clear()
}
