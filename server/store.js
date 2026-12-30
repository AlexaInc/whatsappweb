'use strict'

/**
 * Normalization helpers: turn raw baileys-mod objects
 * (WAMessage / WAChat / WAContact from lib/Store) into the small JSON shape
 * the React client renders. Kept free of socket/network code so it stays
 * easy to test and reuse.
 */

// ---------------------------------------------------------------------------
// tiny helpers
// ---------------------------------------------------------------------------

function toNum(v) {
  if (v == null) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber()
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** messageTimestamp is in seconds in WAProto (handle ms just in case). */
function tsSec(msg) {
  const t = toNum(msg && msg.messageTimestamp)
  if (!t) return 0
  return t > 1e11 ? Math.floor(t / 1000) : t
}

/** Strip the `:device` suffix, like baileys' jidNormalizedUser. */
function normalizeJid(jid) {
  if (!jid || typeof jid !== 'string') return jid
  return jid.replace(/:\d+@/, '@')
}

const isGroupJid = (jid) => typeof jid === 'string' && jid.endsWith('@g.us')
const isLidJid = (jid) => typeof jid === 'string' && jid.endsWith('@lid')
const isBroadcastJid = (jid) => typeof jid === 'string' && jid.endsWith('@broadcast')

function userPart(jid) {
  return normalizeJid(jid || '').split('@')[0] || ''
}

function prettyPhone(jidOrNumber) {
  const digits = String(jidOrNumber || '').replace(/\D/g, '')
  if (!digits) return String(jidOrNumber || '')
  // +94 77 123 4567 style: country code kept, rest grouped loosely
  return '+' + digits
}

// ---------------------------------------------------------------------------
// message content extraction
// ---------------------------------------------------------------------------

/** Unwrap ephemeral / view-once / document-with-caption wrappers. */
function unwrapContent(message) {
  let msg = message || {}
  let seen = 0
  while (msg && seen++ < 6) {
    if (msg.ephemeralMessage?.message) { msg = msg.ephemeralMessage.message; continue }
    if (msg.viewOnceMessage?.message) { msg = msg.viewOnceMessage.message; continue }
    if (msg.viewOnceMessageV2?.message) { msg = msg.viewOnceMessageV2.message; continue }
    if (msg.viewOnceMessageV2Extension?.message) { msg = msg.viewOnceMessageV2Extension.message; continue }
    if (msg.documentWithCaptionMessage?.message) { msg = msg.documentWithCaptionMessage.message; continue }
    break
  }
  return msg
}

function mediaLite(m, kind) {
  if (!m) return null
  return {
    kind,
    mimetype: m.mimetype || '',
    fileName: m.fileName || '',
    caption: m.caption || '',
    seconds: toNum(m.seconds) || 0,
    width: toNum(m.width) || 0,
    height: toNum(m.height) || 0,
    fileLength: toNum(m.fileLength) || 0,
    isAnimated: !!m.gifPlayback,
  }
}

/**
 * Extract the display payload of a (possibly wrapped) message content object.
 * Returns { kind, text, media, extra }.
 */
function extractContent(rawMessage) {
  let msg = unwrapContent(rawMessage)

  // Edited messages arrive as protocolMessage.editedMessage
  let edited = false
  if (msg.protocolMessage?.editedMessage) {
    edited = true
    msg = unwrapContent(msg.protocolMessage.editedMessage)
  }

  const out = { kind: 'unknown', text: '', media: null, extra: {}, edited }

  if (!msg || typeof msg !== 'object') return out

  if (msg.protocolMessage) {
    // type 0 = MESSAGE_EDIT, 1 = REVOKE (delete for everyone), others = system
    const t = msg.protocolMessage.type
    if (t === 1) { out.kind = 'revoked'; out.text = 'This message was deleted'; return out }
    out.kind = 'protocol'; out.text = ''; return out
  }
  if (typeof msg.conversation === 'string' && msg.conversation) {
    out.kind = 'text'; out.text = msg.conversation; return out
  }
  if (msg.extendedTextMessage) {
    const m = msg.extendedTextMessage
    out.kind = 'text'; out.text = m.text || ''
    out.extra.mentionedJid = m.contextInfo?.mentionedJid || []
    out.extra.matchText = m.matchText || ''
    return out
  }
  if (msg.imageMessage) { out.kind = 'image'; out.media = mediaLite(msg.imageMessage, 'image'); out.text = out.media.caption; return out }
  if (msg.videoMessage) { out.kind = 'video'; out.media = mediaLite(msg.videoMessage, 'video'); out.text = out.media.caption; out.extra.seconds = toNum(msg.videoMessage.seconds); return out }
  if (msg.audioMessage) { out.kind = 'audio'; out.media = mediaLite(msg.audioMessage, 'audio'); out.extra.ptt = !!msg.audioMessage.ptt; out.extra.waveform = Array.isArray(msg.audioMessage.waveform) ? msg.audioMessage.waveform : null; return out }
  if (msg.documentMessage) { out.kind = 'document'; out.media = mediaLite(msg.documentMessage, 'document'); out.text = out.media.caption; return out }
  if (msg.stickerMessage) { out.kind = 'sticker'; out.media = mediaLite(msg.stickerMessage, 'sticker'); return out }
  if (msg.locationMessage) {
    out.kind = 'location'
    out.extra = {
      latitude: toNum(msg.locationMessage.degreesLatitude),
      longitude: toNum(msg.locationMessage.degreesLongitude),
      name: msg.locationMessage.name || '',
      address: msg.locationMessage.address || '',
      comment: msg.locationMessage.comment || '',
    }
    return out
  }
  if (msg.liveLocationMessage) {
    out.kind = 'location'
    out.extra = {
      latitude: toNum(msg.liveLocationMessage.degreesLatitude),
      longitude: toNum(msg.liveLocationMessage.degreesLongitude),
      name: 'Live location',
      address: msg.liveLocationMessage.caption || '',
      live: true,
    }
    return out
  }
  if (msg.contactMessage) {
    out.kind = 'contact'
    out.extra = { displayName: msg.contactMessage.displayName || msg.contactMessage.vcard?.split('\n')[0]?.replace(/^FN:/, '') || 'Contact', vcard: msg.contactMessage.vcard || '' }
    return out
  }
  if (msg.contactsArrayMessage) {
    out.kind = 'contacts'
    out.extra = {
      displayName: msg.contactsArrayMessage.displayName || 'Contacts',
      contacts: (msg.contactsArrayMessage.contacts || []).map((c) => ({
        displayName: c.displayName || '',
        vcard: c.vcard || '',
      })),
    }
    return out
  }
  if (msg.reactionMessage) { out.kind = 'reaction'; out.text = msg.reactionMessage.text || ''; out.extra.key = msg.reactionMessage.key || {}; return out }
  if (msg.pollCreationMessage || msg.pollCreationMessageV2 || msg.pollCreationMessageV3) {
    const p = msg.pollCreationMessage || msg.pollCreationMessageV2 || msg.pollCreationMessageV3
    out.kind = 'poll'
    out.extra = {
      name: p.name || 'Poll',
      options: (p.options || []).map((o) => (typeof o === 'string' ? o : o.optionName || '')),
      selectableCount: toNum(p.selectableCount) || 1,
    }
    return out
  }
  if (msg.buttonsResponseMessage) { out.kind = 'text'; out.text = msg.buttonsResponseMessage.selectedDisplayText || msg.buttonsResponseMessage.selectedButtonId || ''; return out }
  if (msg.listResponseMessage) { out.kind = 'text'; out.text = msg.listResponseMessage.singleSelectReply?.selectedRowId || msg.listResponseMessage.title || ''; return out }
  if (msg.interactiveResponseMessage) {
    const body = msg.interactiveResponseMessage.body || {}
    out.kind = 'text'
    out.text = body.text || body.nativeFlowResponseMessage?.paramsJson || ''
    return out
  }
  if (msg.templateButtonReplyMessage) { out.kind = 'text'; out.text = msg.templateButtonReplyMessage.selectedDisplayText || ''; return out }
  if (msg.groupInviteMessage) {
    out.kind = 'groupInvite'
    out.extra = { groupJid: msg.groupInviteMessage.groupJid || '', groupName: msg.groupInviteMessage.groupName || '', inviteCode: msg.groupInviteMessage.inviteCode || '', inviteCaption: msg.groupInviteMessage.caption || '' }
    return out
  }
  if (msg.eventMessage) { out.kind = 'event'; out.extra = { name: msg.eventMessage.name || 'Event', description: msg.eventMessage.description || '' }; return out }
  if (msg.call) { out.kind = 'calllog'; out.text = '🚫 Missed call'; return out }
  if (msg.albumMessage) { out.kind = 'album'; out.text = 'Photo album'; return out }

  // keys we deliberately don't render as bubbles
  const firstKey = Object.keys(msg)[0]
  out.kind = 'unknown'
  out.extra.rawType = firstKey || ''
  return out
}

/** quoted-message lite info from contextInfo (used when the original isn't in the store). */
function extractQuoted(message) {
  const ctx =
    message?.extendedTextMessage?.contextInfo ||
    message?.imageMessage?.contextInfo ||
    message?.videoMessage?.contextInfo ||
    message?.documentMessage?.contextInfo ||
    message?.audioMessage?.contextInfo ||
    message?.stickerMessage?.contextInfo ||
    message?.conversationContextInfo?.contextInfo
  if (!ctx?.quotedMessage) return null
  const q = extractContent(ctx.quotedMessage)
  return {
    id: ctx.stanzaId || '',
    participant: ctx.participant || '',
    text: q.text || '',
    kind: q.kind,
    caption: q.media?.caption || '',
  }
}

// ---------------------------------------------------------------------------
// public normalizers
// ---------------------------------------------------------------------------

/**
 * @param {object} raw WAMessage from baileys-mod
 * @param {object} ctx { contacts: Map|object, meJid?: string, reactions?: Array<{sender,emoji}> }
 */
function normalizeMessage(raw, ctx = {}) {
  if (!raw?.key?.id) return null
  const key = raw.key
  const jid = normalizeJid(key.remoteJid || '')
  if (!jid) return null

  // group/activity stubs and pure protocol frames aren't chat bubbles
  if (raw.messageStubType && !raw.message) {
    return {
      id: key.id, jid, fromMe: !!key.fromMe, participant: key.participant || '',
      timestamp: tsSec(raw), kind: 'stub', text: '',
      stubType: raw.messageStubType, stubParams: raw.messageStubParameters || [],
      pushName: raw.pushName || '', senderName: '',
      status: raw.status ?? 0, media: null, extra: {}, quoted: null, edited: false,
      reactions: ctx.reactions || [],
    }
  }

  const content = extractContent(raw.message)
  if (content.kind === 'protocol') return null

  const contacts = ctx.contacts
  const getContact = (id) => {
    if (!id) return null
    if (contacts instanceof Map) return contacts.get(id) || contacts.get(normalizeJid(id))
    return contacts?.[id] || contacts?.[normalizeJid(id)]
  }

  const participant = key.participant || ''
  const senderJid = raw.fromMe ? ctx.meJid || '' : participant || jid
  const senderContact = getContact(senderJid)
  const senderName =
    senderContact?.name || senderContact?.notify || senderContact?.verifiedName ||
    raw.pushName || ''

  const quoted = extractQuoted(raw.message)
  if (quoted) {
    const qc = getContact(quoted.participant)
    quoted.senderName = qc?.name || qc?.notify || qc?.verifiedName || ''
    quoted.fromMe = !!quoted.participant && userPart(quoted.participant) === userPart(ctx.meJid || '')
  }

  return {
    id: key.id,
    jid,
    fromMe: !!key.fromMe,
    participant: normalizeJid(participant),
    participantAlt: normalizeJid(key.participantAlt || ''),
    timestamp: tsSec(raw),
    kind: content.kind,
    text: content.text || '',
    media: content.media,
    extra: content.extra || {},
    quoted,
    edited: !!content.edited,
    pushName: raw.pushName || '',
    senderName,
    status: typeof raw.status === 'number' ? raw.status : 0,
    reactions: ctx.reactions || [],
    starred: !!raw.starred,
  }
}

/** Short one-line preview for the chat list. */
function previewText(msg) {
  if (!msg) return ''
  switch (msg.kind) {
    case 'text': return msg.text
    case 'image': return msg.media?.caption ? `📷 ${msg.media.caption}` : '📷 Photo'
    case 'video': return msg.media?.caption ? `🎥 ${msg.media.caption}` : '🎥 Video'
    case 'audio': return msg.extra?.ptt ? '🎤 Voice message' : '🎵 Audio'
    case 'document': return `📄 ${msg.media?.fileName || 'Document'}`
    case 'sticker': return 'Sticker'
    case 'location': return '📍 Location'
    case 'contact': return `👤 ${msg.extra?.displayName || 'Contact'}`
    case 'contacts': return `👥 ${msg.extra?.displayName || 'Contacts'}`
    case 'poll': return `📊 ${msg.extra?.name || 'Poll'}`
    case 'reaction': return 'Reaction'
    case 'revoked': return '🚫 This message was deleted'
    case 'groupInvite': return '👥 Group invite'
    case 'event': return `📅 ${msg.extra?.name || 'Event'}`
    case 'calllog': return msg.text
    case 'stub': return ''
    default: return msg.text || msg.media?.caption || ''
  }
}

// ---------------------------------------------------------------------------
// store reading (baileys-mod makeInMemoryStore shape)
// store.chats: KeyedDB (.all(), .get(id)) · store.contacts: {} ·
// store.messages[jid]: { array, get(id) } · store.groupMetadata: {}
// ---------------------------------------------------------------------------

function contactOf(store, jid) {
  if (!store?.contacts || !jid) return null
  return store.contacts[jid] || store.contacts[normalizeJid(jid)] || null
}

/** Find the messages dictionary for a jid, tolerating PN/LID key variants. */
function messageListOf(store, jid) {
  if (!store?.messages) return null
  const direct = store.messages[jid] || store.messages[normalizeJid(jid)]
  if (direct) return direct
  const wanted = normalizeJid(jid)
  for (const key of Object.keys(store.messages)) {
    if (normalizeJid(key) === wanted) return store.messages[key]
  }
  return null
}

function rawMessagesOf(store, jid) {
  const list = messageListOf(store, jid)
  if (!list) return []
  if (Array.isArray(list.array)) return list.array
  if (Array.isArray(list)) return list
  return []
}

function lidToPhoneMap(store) {
  const map = new Map()
  const contacts = store?.contacts || {}
  for (const c of Object.values(contacts)) {
    const id = normalizeJid(c.id || '')
    const phone = normalizeJid(c.phoneNumber || '')
    if (id && phone) map.set(id, phone)
    if (c.lid && phone) map.set(normalizeJid(c.lid), phone)
  }
  return map
}

function resolveChatName(store, chat, lidMap) {
  const id = chat.id
  if (isGroupJid(id)) {
    return store.groupMetadata?.[id]?.subject || chat.name || chat.displayName || 'Group'
  }
  const contact = contactOf(store, id)
  const phoneJid = contact?.phoneNumber || lidMap?.get(normalizeJid(id))
  return (
    contact?.name ||
    contact?.notify ||
    contact?.verifiedName ||
    chat.name ||
    chat.displayName ||
    (phoneJid ? prettyPhone(phoneJid) : '') ||
    (isLidJid(id) ? 'Unknown (LID)' : prettyPhone(id))
  )
}

function allChatsOf(store) {
  try {
    if (typeof store.chats?.all === 'function') return store.chats.all()
  } catch {}
  try {
    if (store.chats instanceof Map) return [...store.chats.values()]
  } catch {}
  return []
}

/**
 * Build the chat-list summaries the client renders.
 * ctx: { reactionsFor(id, jid) => Array, presences: Map<jid,{state,lastSeen}>, meJid }
 */
function buildChatSummaries(store, ctx = {}) {
  const lidMap = lidToPhoneMap(store)
  const summaries = []
  for (const chat of allChatsOf(store)) {
    const id = normalizeJid(chat.id || '')
    if (!id || isBroadcastJid(id)) continue
    const rawList = rawMessagesOf(store, id)
    const lastRaw = rawList.length ? rawList[rawList.length - 1] : null
    const lastMessage = lastRaw
      ? normalizeMessage(lastRaw, {
          contacts: store.contacts,
          meJid: ctx.meJid,
          reactions: ctx.reactionsFor ? ctx.reactionsFor(lastRaw.key.id, id) : [],
        })
      : null
    const ts =
      lastMessage?.timestamp ||
      toNum(chat.conversationTimestamp) ||
      toNum(chat.lastMessageRecvTimestamp) ||
      0
    summaries.push({
      id,
      name: resolveChatName(store, chat, lidMap),
      isGroup: isGroupJid(id),
      isLid: isLidJid(id),
      unreadCount: toNum(chat.unreadCount) || 0,
      pinned: !!chat.pinned,
      archived: !!chat.archived,
      muteEndTime: chat.muteEndTime ? toNum(chat.muteEndTime) : 0,
      timestamp: ts,
      lastMessage: lastMessage
        ? {
            id: lastMessage.id,
            kind: lastMessage.kind,
            text: previewText(lastMessage),
            fromMe: lastMessage.fromMe,
            senderName: lastMessage.senderName,
            participant: lastMessage.participant,
            timestamp: lastMessage.timestamp,
            status: lastMessage.status,
          }
        : null,
      presence: ctx.presences?.get(id) || null,
    })
  }
  summaries.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.timestamp - a.timestamp
  })
  return summaries
}

function summaryForChat(store, chatId, ctx = {}) {
  const id = normalizeJid(chatId || '')
  let chat = null
  try { chat = store.chats?.get?.(id) || store.chats?.get?.(chatId) } catch {}
  if (!chat) {
    // synthesize a minimal chat so the client can show the conversation
    chat = { id }
  }
  const all = buildChatSummaries(
    { ...store, chats: { all: () => [chat], get: () => chat } },
    ctx,
  )
  return all[0] || null
}

/**
 * Slice of normalized messages for one chat, oldest → newest.
 * opts: { limit, beforeId, beforeTs }
 */
function sliceMessages(store, jid, opts = {}, ctx = {}) {
  let arr = rawMessagesOf(store, jid)
  if (!arr.length) return []
  if (opts.beforeId) {
    const idx = arr.findIndex((m) => m.key?.id === opts.beforeId)
    if (idx > 0) arr = arr.slice(0, idx)
  } else if (opts.beforeTs) {
    arr = arr.filter((m) => tsSec(m) < opts.beforeTs)
  }
  const limit = Math.min(Math.max(opts.limit || 50, 1), 200)
  const slice = arr.slice(-limit)
  const out = []
  for (const raw of slice) {
    const n = normalizeMessage(raw, {
      contacts: store.contacts,
      meJid: ctx.meJid,
      reactions: ctx.reactionsFor ? ctx.reactionsFor(raw.key.id, normalizeJid(jid)) : [],
    })
    if (n) out.push(n)
  }
  return out
}

module.exports = {
  toNum,
  tsSec,
  normalizeJid,
  isGroupJid,
  isLidJid,
  isBroadcastJid,
  userPart,
  prettyPhone,
  unwrapContent,
  extractContent,
  normalizeMessage,
  previewText,
  contactOf,
  messageListOf,
  rawMessagesOf,
  buildChatSummaries,
  summaryForChat,
  sliceMessages,
  allChatsOf,
}
