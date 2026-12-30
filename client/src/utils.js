// Shared formatting helpers for the WhatsApp Web UI.

export const cx = (...parts) => parts.filter(Boolean).join(' ')

export const isGroupJid = (jid) => typeof jid === 'string' && jid.endsWith('@g.us')
export const userPart = (jid) => String(jid || '').split('@')[0].split(':')[0]

const DAY = 86400

export function startOfDay(tsSec) {
  const d = new Date(tsSec * 1000)
  d.setHours(0, 0, 0, 0)
  return Math.floor(d.getTime() / 1000)
}

export function isSameDay(a, b) {
  return startOfDay(a) === startOfDay(b)
}

export function isYesterday(tsSec) {
  return startOfDay(tsSec) === startOfDay(Date.now() / 1000) - DAY
}

export function formatTime(tsSec) {
  if (!tsSec) return ''
  const d = new Date(tsSec * 1000)
  let h = d.getHours()
  const m = String(d.getMinutes()).padStart(2, '0')
  const ampm = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${m} ${ampm}`
}

/** Chat-list timestamp: time today, "Yesterday", weekday this week, else date. */
export function formatChatTime(tsSec) {
  if (!tsSec) return ''
  const now = Date.now() / 1000
  const today = startOfDay(now)
  if (isSameDay(tsSec, now)) return formatTime(tsSec)
  if (isYesterday(tsSec)) return 'Yesterday'
  if (tsSec >= today - 6 * DAY) {
    return new Date(tsSec * 1000).toLocaleDateString(undefined, { weekday: 'short' })
  }
  const d = new Date(tsSec * 1000)
  return `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')}/${String(d.getFullYear()).slice(2)}`
}

export function formatDateLabel(tsSec) {
  if (isSameDay(tsSec, Date.now() / 1000)) return 'Today'
  if (isYesterday(tsSec)) return 'Yesterday'
  return new Date(tsSec * 1000).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

export function formatDuration(sec) {
  const s = Math.round(+sec || 0)
  if (!s) return '0:00'
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

export function formatBytes(n) {
  const b = +n || 0
  if (!b) return ''
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
  return `${(b / (1024 * 1024)).toFixed(1)} MB`
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

const AVATAR_COLORS = [
  '#00a884', '#25d366', '#128c7e', '#075e54', '#0ea5e9', '#8b5cf6',
  '#ec4899', '#f59e0b', '#ef4444', '#14b8a6', '#6366f1', '#e879f9',
]

export function colorFor(seed) {
  const s = String(seed || '?')
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}

/** Split text into link / mention / plain segments for rich rendering. */
export function splitRichText(text) {
  if (!text) return []
  const out = []
  const re = /(https?:\/\/[^\s<]+|www\.[^\s<]+)|(@\d{7,15})/g
  let last = 0
  let m
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) })
    if (m[1]) {
      const href = m[1].startsWith('http') ? m[1] : `https://${m[1]}`
      out.push({ text: m[1], href })
    } else if (m[2]) {
      out.push({ text: m[2], mention: true })
    }
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

export function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve({ dataBase64: result.split(',')[1] || '', previewUrl: result })
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '')
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

export const nowSec = () => Math.floor(Date.now() / 1000)
export const uid = (p = 'tmp') => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
