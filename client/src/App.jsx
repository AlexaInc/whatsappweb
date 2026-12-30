import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Loader2, Lock, MessageCircle, Phone, PhoneMissed, Pin, PictureInPicture2, Video, X,
} from 'lucide-react'
import { api, subscribeEvents, clearAvatarCache, setMediaResolver, setAvatarResolver } from './api'
import { buildDemoData } from './demo'
import Avatar from './components/Avatar'
import ChatList, { WaRail } from './components/ChatList'
import ChatView, { ChatHeader } from './components/ChatView'
import PopoutManager, { subtitleForChat } from './components/PopoutManager'
import QrLogin from './components/QrLogin'
import { WA_BUNDLE_FILE } from './wa/bundle-version.js'
import { cx, nowSec, uid, userPart } from './utils'

const LS_POPOUTS = 'wa-popouts-v1'
const LS_PINS = 'wa-local-pins-v1'
const LS_SELECTED = 'wa-selected-v1'

const indexChats = (arr) => Object.fromEntries((arr || []).map((c) => [c.id, c]))

function loadJSON(key, fallback) {
  try {
    const v = localStorage.getItem(key)
    return v ? JSON.parse(v) : fallback
  } catch {
    return fallback
  }
}

function mergeList(cur, incoming) {
  const byId = new Map((cur || []).map((m) => [m.id, m]))
  for (const m of incoming || []) {
    const old = byId.get(m.id)
    byId.set(m.id, old ? { ...old, ...m } : m)
  }
  const arr = [...byId.values()]
  arr.sort((a, b) => a.timestamp - b.timestamp) // stable: keeps insertion order within a second
  return arr.slice(-800)
}

export default function App() {
  const [demo, setDemo] = useState(false)
  const [waStatus, setWaStatus] = useState({
    connection: 'init', qrDataUrl: null, pairingCode: null, me: null, lastError: null,
  })
  // True when no baileys server answers at all (e.g. a static GitHub Pages
  // build with no VITE_API_BASE_URL configured) — shown on the login screen.
  const [backendDown, setBackendDown] = useState(false)
  // 'server' = hosted baileys over REST/WS · 'browser' = baileys in-page
  // (wa-bundle.js, IndexedDB session) when no server is reachable.
  const [waMode, setWaMode] = useState(null)
  const [chatsById, setChatsById] = useState({})
  const [messagesByJid, setMessagesByJid] = useState({})
  const [selectedJid, setSelectedJid] = useState(() => loadJSON(LS_SELECTED, null))
  const [popouts, setPopouts] = useState(() => {
    const saved = loadJSON(LS_POPOUTS, [])
    return (Array.isArray(saved) ? saved : []).map((p) => ({
      ...p,
      x: Math.min(p.x || 100, window.innerWidth - 200),
      y: Math.min(p.y || 80, window.innerHeight - 120),
    }))
  })
  const [localPins, setLocalPins] = useState(() => new Set(loadJSON(LS_PINS, [])))
  const [presenceByJid, setPresenceByJid] = useState({})
  const [loadingOlderMap, setLoadingOlderMap] = useState({})
  const [lightbox, setLightbox] = useState(null)
  const [callInfo, setCallInfo] = useState(null)
  const [toasts, setToasts] = useState([])
  const [newChatOpen, setNewChatOpen] = useState(false)
  const [pipWin, setPipWin] = useState(null) // { win, jid }

  const demoRef = useRef(demo)
  demoRef.current = demo
  const waRef = useRef(null) // in-browser service instance (browser mode)
  const waModeRef = useRef(null)
  waModeRef.current = waMode
  const browserStartRef = useRef(false)
  const startBrowserModeRef = useRef(null)
  const zRef = useRef(popouts.reduce((mx, p) => Math.max(mx, p.z || 0), 1000))
  const loadingOlderRef = useRef(new Set())
  const exhaustedRef = useRef(new Set())
  const fetchedRef = useRef(new Set())
  const demoRepliesRef = useRef([])
  const contactsTimerRef = useRef(null)

  const notify = useCallback((text) => {
    const id = uid('toast')
    setToasts((t) => [...t, { id, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500)
  }, [])

  // -------------------------------------------------------------------------
  // derived state
  // -------------------------------------------------------------------------

  const chats = useMemo(() => {
    const list = Object.values(chatsById).filter((c) => c && !c.archived)
    list.sort((a, b) => {
      const pa = a.pinned || localPins.has(a.id)
      const pb = b.pinned || localPins.has(b.id)
      if (pa !== pb) return pa ? -1 : 1
      return (b.timestamp || 0) - (a.timestamp || 0)
    })
    return list
  }, [chatsById, localPins])

  const selectedChat = selectedJid ? chatsById[selectedJid] : null
  const poppedOutIds = useMemo(() => new Set(popouts.map((p) => p.jid)), [popouts])

  const popoutFor = useCallback((jid) => popouts.find((p) => p.jid === jid), [popouts])

  // -------------------------------------------------------------------------
  // persistence
  // -------------------------------------------------------------------------

  useEffect(() => { localStorage.setItem(LS_POPOUTS, JSON.stringify(popouts)) }, [popouts])
  useEffect(() => { localStorage.setItem(LS_PINS, JSON.stringify([...localPins])) }, [localPins])
  useEffect(() => {
    if (selectedJid) localStorage.setItem(LS_SELECTED, JSON.stringify(selectedJid))
    else localStorage.removeItem(LS_SELECTED)
  }, [selectedJid])

  // -------------------------------------------------------------------------
  // message store helpers
  // -------------------------------------------------------------------------

  const mergeMessages = useCallback((jid, incoming) => {
    if (!jid || !incoming?.length) return
    setMessagesByJid((prev) => ({ ...prev, [jid]: mergeList(prev[jid] || [], incoming) }))
  }, [])

  const patchMessage = useCallback((jid, id, patch) => {
    setMessagesByJid((prev) => {
      const list = prev[jid] || []
      if (!list.some((m) => m.id === id)) return prev
      return {
        ...prev,
        [jid]: list.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      }
    })
  }, [])

  const replaceTemp = useCallback((jid, tempId, real) => {
    if (!real) return
    setMessagesByJid((prev) => {
      const list = (prev[jid] || []).filter((m) => m.id !== tempId)
      return { ...prev, [jid]: mergeList(list, [real]) }
    })
  }, [])

  const patchChatPreview = useCallback((jid, msg) => {
    setChatsById((prev) => {
      const c = prev[jid]
      if (!c) return prev
      return {
        ...prev,
        [jid]: {
          ...c,
          timestamp: msg.timestamp || c.timestamp,
          lastMessage: {
            id: msg.id,
            kind: msg.kind,
            text: msg.fromMe ? (msg.text || '') : (msg.text || ''),
            fromMe: !!msg.fromMe,
            senderName: msg.senderName || '',
            participant: msg.participant || '',
            timestamp: msg.timestamp,
            status: msg.status ?? 2,
          },
        },
      }
    })
  }, [])

  const fetchChats = useCallback(() => {
    if (demoRef.current || waModeRef.current === 'browser') return
    api.chats()
      .then((list) => setChatsById((prev) => ({ ...prev, ...indexChats(list) })))
      .catch(() => {})
  }, [])

  const ensureMessages = useCallback((jid) => {
    if (!jid || demoRef.current || fetchedRef.current.has(jid)) return
    fetchedRef.current.add(jid)
    if (waRef.current) {
      waRef.current.getMessages(jid, { limit: 50 }).then((msgs) => mergeMessages(jid, msgs)).catch(() => fetchedRef.current.delete(jid))
    } else {
      api.messages(jid, { limit: 50 })
        .then((msgs) => mergeMessages(jid, msgs))
        .catch(() => fetchedRef.current.delete(jid))
    }
  }, [mergeMessages])

  // -------------------------------------------------------------------------
  // WebSocket events → state
  // -------------------------------------------------------------------------

  const handleEvent = useCallback((evt) => {
    if (demoRef.current) return
    switch (evt.type) {
      case '_wsopen':
        fetchChats()
        break
      case 'hello':
        if (evt.status) setWaStatus((s) => ({ ...s, ...evt.status }))
        if (evt.chats?.length) setChatsById((prev) => ({ ...prev, ...indexChats(evt.chats) }))
        fetchChats()
        break
      case 'connection':
        setWaStatus((s) => ({
          ...s,
          connection: evt.connection || s.connection,
          qrDataUrl: evt.qrDataUrl !== undefined ? evt.qrDataUrl : s.qrDataUrl,
          pairingCode: evt.pairingCode !== undefined ? evt.pairingCode : s.pairingCode,
          me: evt.me !== undefined && evt.me !== null ? evt.me : (evt.connection === 'open' ? s.me : evt.me),
          lastError: evt.lastError !== undefined ? evt.lastError : s.lastError,
        }))
        if (evt.connection === 'open') {
          fetchedRef.current.clear()
          fetchChats()
        }
        break
      case 'chats':
        setChatsById(indexChats(evt.chats || []))
        break
      case 'chat':
        if (evt.chat?.id) setChatsById((prev) => ({ ...prev, [evt.chat.id]: evt.chat }))
        break
      case 'chatDelete': {
        const ids = new Set(evt.ids || [])
        setChatsById((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !ids.has(k))))
        setPopouts((prev) => prev.filter((p) => !ids.has(p.jid)))
        break
      }
      case 'contacts':
        clearTimeout(contactsTimerRef.current)
        contactsTimerRef.current = setTimeout(fetchChats, 600)
        break
      case 'messages': {
        mergeMessages(evt.jid, evt.messages)
        const last = evt.messages?.[evt.messages.length - 1]
        if (last) patchChatPreview(evt.jid, last)
        fetchedRef.current.add(evt.jid)
        break
      }
      case 'messageUpdate':
        for (const u of evt.updates || []) {
          const patch = {}
          if (typeof u.status === 'number') patch.status = u.status
          if (u.edited) {
            patch.edited = true
            if (u.kind) patch.kind = u.kind
            if (u.text !== undefined) patch.text = u.text
            if (u.media !== undefined) patch.media = u.media
            if (u.extra !== undefined) patch.extra = u.extra
          }
          patchMessage(u.jid, u.id, patch)
        }
        break
      case 'messagesDelete':
        setMessagesByJid((prev) => {
          const list = prev[evt.jid] || []
          const ids = new Set(evt.ids || [])
          const next = evt.all ? [] : list.filter((m) => !ids.has(m.id))
          return { ...prev, [evt.jid]: next }
        })
        break
      case 'reaction':
        patchMessage(evt.jid, evt.targetId, { reactions: evt.reactions || [] })
        break
      case 'presence': {
        const entries = Object.entries(evt.presences || {})
        if (!entries.length) break
        setPresenceByJid((prev) => {
          const next = { ...prev }
          let agg = null
          for (const [participant, p] of entries) {
            const entry = {
              state: p.lastKnownPresence || 'unavailable',
              lastSeen: p.lastSeen ? Math.floor(p.lastSeen / 1000) : 0,
            }
            next[participant] = entry
            if (!agg) agg = entry
            if (entry.state === 'composing' || entry.state === 'recording') agg = entry
            else if (entry.state === 'available' && agg.state !== 'composing' && agg.state !== 'recording') agg = entry
          }
          if (agg && evt.jid) next[evt.jid] = agg
          return next
        })
        break
      }
      case 'call':
        if (evt.call?.status === 'offer') {
          setCallInfo(evt.call)
        } else if (evt.call && (evt.call.status === 'terminate' || evt.call.status === 'timeout' || evt.call.status === 'reject')) {
          setCallInfo((cur) => (cur && cur.id === evt.call.id ? null : cur))
        }
        break
      default:
        break
    }
  }, [fetchChats, mergeMessages, patchChatPreview, patchMessage])

  useEffect(() => {
    if (demo) return undefined
    // 1) Try the hosted server (REST probe). If it answers → server mode.
    // 2) Otherwise run baileys fully in-browser (wa-bundle.js) — the site
    //    then works stand-alone on any static host with the session kept
    //    in IndexedDB on this device.
    let alive = true
    let unsub = null
    const startBrowserMode = async () => {
      if (browserStartRef.current || waRef.current) return
      browserStartRef.current = true
      try {
        // Resolve against the page URL (not this module's /assets/ path):
        // the wa bundle sits next to index.html at the site root. Its
        // filename carries a content hash (scripts/build-wa-bundle.mjs)
        // so deploys never serve a stale cached copy.
        const loadMod = (file) =>
          import(/* @vite-ignore */ new URL(file, document.baseURI).href)
        let mod
        try {
          mod = await loadMod(WA_BUNDLE_FILE)
        } catch {
          mod = await loadMod('wa-bundle.js') // dev fallback (unhashed build)
        }
        const create = mod.createBrowserWhatsApp || mod.default?.createBrowserWhatsApp
        if (!create) throw new Error('wa bundle missing createBrowserWhatsApp')
        const wa = create(handleEvent)
        waRef.current = wa
        setMediaResolver((jid, id) => wa.downloadMediaUrl(jid, id))
        setAvatarResolver((jid) => wa.getAvatarUrl(jid))
        setWaMode('browser')
        setBackendDown(false)
        await wa.connect()
      } catch (err) {
        browserStartRef.current = false
        if (alive) {
          setBackendDown(true)
          setWaStatus((s) => ({
            ...s,
            lastError: `In-browser WhatsApp failed to start: ${err?.message || err}`,
          }))
        }
        console.error('[wa] in-browser mode failed:', err)
      }
    }
    startBrowserModeRef.current = startBrowserMode
    api.status()
      .then((s) => {
        if (!alive) return
        setBackendDown(false)
        if (s) setWaStatus((p) => ({ ...p, ...s }))
        setWaMode('server')
        unsub = subscribeEvents(handleEvent)
        fetchChats()
      })
      .catch(() => { if (alive) startBrowserMode() })
    return () => { alive = false; unsub?.() }
  }, [demo, handleEvent, fetchChats])

  // selected chat: subscribe presence + fetch history slice
  useEffect(() => {
    if (!selectedJid) return
    if (!demo && !waRef.current) api.subscribePresence(selectedJid)
    ensureMessages(selectedJid)
  }, [selectedJid, demo, ensureMessages])

  // pop-outs: make sure their messages are loaded
  useEffect(() => {
    for (const p of popouts) ensureMessages(p.jid)
  }, [popouts, ensureMessages])

  // -------------------------------------------------------------------------
  // sending
  // -------------------------------------------------------------------------

  const scheduleDemoReply = useCallback((jid) => {
    const replies = demoRepliesRef.current
    if (!replies.length) return
    const text = replies[Math.floor(Math.random() * replies.length)]
    const t1 = setTimeout(() => {
      setPresenceByJid((prev) => ({ ...prev, [jid]: { state: 'composing', lastSeen: 0 } }))
    }, 1100)
    const t2 = setTimeout(() => {
      const m = {
        id: uid('DEMO'), jid, fromMe: false, participant: '', participantAlt: '',
        timestamp: nowSec(), kind: 'text', text, media: null, extra: {},
        quoted: null, edited: false, pushName: '', senderName: '', status: 4, reactions: [],
      }
      mergeMessages(jid, [m])
      patchChatPreview(jid, m)
      setPresenceByJid((prev) => ({ ...prev, [jid]: { state: 'available', lastSeen: 0 } }))
      setChatsById((prev) => {
        const c = prev[jid]
        if (!c) return prev
        const visible = selectedJid === jid || popouts.some((p) => p.jid === jid && !p.minimized)
        return { ...prev, [jid]: { ...c, unreadCount: visible ? c.unreadCount : (c.unreadCount || 0) + 1 } }
      })
      void t1
    }, 2400)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [mergeMessages, patchChatPreview, popouts, selectedJid])

  const sendText = useCallback((jid, text, quotedMsg) => {
    const temp = {
      id: uid('tmp'), jid, fromMe: true, participant: '', participantAlt: '',
      timestamp: nowSec(), kind: 'text', text, media: null, extra: {},
      quoted: quotedMsg
        ? {
            id: quotedMsg.id,
            participant: quotedMsg.participant || quotedMsg.jid,
            text: quotedMsg.text || quotedMsg.media?.caption || '',
            kind: quotedMsg.kind,
          }
        : null,
      edited: false, pushName: '', senderName: '', status: 1, reactions: [],
    }
    mergeMessages(jid, [temp])
    patchChatPreview(jid, temp)

    if (demoRef.current) {
      setTimeout(() => patchMessage(jid, temp.id, { status: 2 }), 300)
      setTimeout(() => patchMessage(jid, temp.id, { status: 3 }), 900)
      scheduleDemoReply(jid)
      return
    }
    ;(waRef.current
      ? waRef.current.sendText(jid, text, quotedMsg?.id)
      : api.sendText(jid, text, quotedMsg?.id)
    )
      .then((real) => replaceTemp(jid, temp.id, real))
      .catch((e) => {
        patchMessage(jid, temp.id, { status: 0 })
        notify(`Could not send message: ${e.message}`)
      })
  }, [mergeMessages, patchChatPreview, patchMessage, replaceTemp, scheduleDemoReply, notify])

  const sendMedia = useCallback((jid, payload) => {
    const { previewUrl, seconds, fakeDuration } = payload
    const temp = {
      id: uid('tmp'), jid, fromMe: true, participant: '', participantAlt: '',
      timestamp: nowSec(), kind: payload.kind,
      text: payload.caption || '',
      media: {
        kind: payload.kind,
        mimetype: payload.mimetype || '',
        fileName: payload.fileName || '',
        caption: payload.caption || '',
        seconds: seconds || fakeDuration || 0,
        width: 0, height: 0,
        fileLength: payload.dataBase64 ? Math.floor(payload.dataBase64.length * 0.75) : 0,
        isAnimated: (payload.mimetype || '').includes('gif'),
      },
      extra: { ptt: !!payload.ptt, previewUrl, demoUrl: demoRef.current ? previewUrl : undefined },
      quoted: null, edited: false, pushName: '', senderName: '', status: 1, reactions: [],
    }
    mergeMessages(jid, [temp])
    patchChatPreview(jid, temp)

    if (demoRef.current) {
      setTimeout(() => patchMessage(jid, temp.id, { status: 3 }), 700)
      scheduleDemoReply(jid)
      return
    }
    const { previewUrl: _omit, fakeDuration: _fd, ...rest } = payload
    ;(waRef.current
      ? waRef.current.sendMedia(jid, rest)
      : api.sendMedia({ jid, ...rest })
    )
      .then((real) => replaceTemp(jid, temp.id, real))
      .catch((e) => {
        patchMessage(jid, temp.id, { status: 0 })
        notify(`Could not send media: ${e.message}`)
      })
  }, [mergeMessages, patchChatPreview, patchMessage, replaceTemp, scheduleDemoReply, notify])

  const onPresence = useCallback((jid, type) => {
    if (demoRef.current) return
    if (waRef.current) waRef.current.setPresence(jid, type)
    else api.presence(jid, type)
  }, [])

  const onMarkRead = useCallback((jid, ids) => {
    if (!ids?.length) return
    setChatsById((prev) => {
      const c = prev[jid]
      if (!c || !c.unreadCount) return prev
      return { ...prev, [jid]: { ...c, unreadCount: 0 } }
    })
    if (!demoRef.current) {
      if (waRef.current) waRef.current.markRead(jid, ids)
      else api.markRead(jid, ids)
    }
  }, [])

  const loadOlder = useCallback((jid) => {
    if (!jid || demoRef.current) return
    if (loadingOlderRef.current.has(jid) || exhaustedRef.current.has(jid)) return
    loadingOlderRef.current.add(jid)
    setLoadingOlderMap((m) => ({ ...m, [jid]: true }))
    ;(waRef.current
      ? waRef.current.loadOlderHistory(jid, 50)
      : api.loadHistory(jid, 50)
    ).then((res) => {
        if (res?.messages?.length) mergeMessages(jid, res.messages)
        if (!res?.fetched) exhaustedRef.current.add(jid)
      })
      .catch(() => {})
      .finally(() => {
        loadingOlderRef.current.delete(jid)
        setLoadingOlderMap((m) => ({ ...m, [jid]: false }))
      })
  }, [mergeMessages])

  // -------------------------------------------------------------------------
  // pop-outs
  // -------------------------------------------------------------------------

  const focusPopout = useCallback((jid) => {
    zRef.current += 1
    const z = zRef.current
    setPopouts((prev) => prev.map((p) => (p.jid === jid ? { ...p, z } : p)))
  }, [])

  const openPopout = useCallback((jid) => {
    if (!jid) return
    ensureMessages(jid)
    setPopouts((prev) => {
      const existing = prev.find((p) => p.jid === jid)
      zRef.current += 1
      if (existing) {
        return prev.map((p) => (p.jid === jid ? { ...p, minimized: false, z: zRef.current } : p))
      }
      const idx = prev.length % 5
      const w = Math.min(370, window.innerWidth - 32)
      return [
        ...prev,
        {
          jid,
          x: Math.max(8, window.innerWidth - w - 20 - idx * 26),
          y: 64 + idx * 34,
          w, h: 540,
          pinned: false, minimized: false, z: zRef.current,
        },
      ]
    })
  }, [ensureMessages])

  const togglePopout = useCallback((jid) => {
    setPopouts((prev) => {
      if (prev.some((p) => p.jid === jid)) return prev.filter((p) => p.jid !== jid)
      return prev
    })
    if (!popouts.some((p) => p.jid === jid)) openPopout(jid)
  }, [openPopout, popouts])

  const patchPopout = useCallback((jid, patch) => {
    setPopouts((prev) => prev.map((p) => (p.jid === jid ? { ...p, ...patch } : p)))
  }, [])

  const togglePinPopout = useCallback((jid) => {
    setPopouts((prev) => prev.map((p) => {
      if (p.jid !== jid) return p
      zRef.current += 1
      return { ...p, pinned: !p.pinned, minimized: false, z: zRef.current }
    }))
    const p = popouts.find((x) => x.jid === jid)
    notify(p?.pinned ? 'Pop-out unpinned' : '📌 Pop-out pinned on top')
  }, [popouts, notify])

  const closePopout = useCallback((jid) => {
    setPopouts((prev) => prev.filter((p) => p.jid !== jid))
  }, [])

  const onOpenMain = useCallback((jid) => {
    setSelectedJid(jid)
  }, [])

  const toggleLocalPin = useCallback((jid) => {
    setLocalPins((prev) => {
      const next = new Set(prev)
      if (next.has(jid)) next.delete(jid); else next.add(jid)
      return next
    })
  }, [])

  // -------------------------------------------------------------------------
  // Picture-in-Picture pop-out window (Chrome/Edge)
  // -------------------------------------------------------------------------

  const openPiP = useCallback(async (jid) => {
    if (!('documentPictureInPicture' in window)) {
      notify('Pop-out windows (Picture-in-Picture) need Chrome or Edge — the floating pop-out works everywhere')
      return
    }
    try {
      const win = await window.documentPictureInPicture.requestWindow({ width: 400, height: 620 })
      for (const node of document.querySelectorAll('style, link[rel="stylesheet"]')) {
        try { win.document.head.appendChild(node.cloneNode(true)) } catch {}
      }
      win.document.body.style.margin = '0'
      win.document.body.style.background = '#111b21'
      win.document.title = chatsById[jid]?.name || 'Chat'
      win.addEventListener('pagehide', () => setPipWin(null))
      setPipWin({ win, jid })
    } catch (e) {
      notify(`Could not open pop-out window: ${e.message}`)
    }
  }, [chatsById, notify])

  // -------------------------------------------------------------------------
  // demo mode / logout / new chat

  const enterDemo = useCallback(() => {
    const d = buildDemoData()
    demoRepliesRef.current = d.replies
    fetchedRef.current.clear()
    exhaustedRef.current.clear()
    setWaStatus((s) => ({ ...s, connection: 'open', me: d.me, qrDataUrl: null }))
    setChatsById(indexChats(d.chats))
    setMessagesByJid(d.messages)
    setPresenceByJid({})
    setPopouts((prev) => prev.filter((p) => d.messages[p.jid]))
    setSelectedJid((prev) => (prev && d.messages[prev] ? prev : '94771234567@s.whatsapp.net'))
    setDemo(true)
    notify('Demo mode — messages and replies are simulated locally')
  }, [notify])

  const exitDemo = useCallback(() => {
    setDemo(false)
    setChatsById({})
    setMessagesByJid({})
    setPresenceByJid({})
    setPopouts([])
    setSelectedJid(null)
    setWaStatus({ connection: 'connecting', qrDataUrl: null, pairingCode: null, me: null, lastError: null })
    fetchedRef.current.clear()
    exhaustedRef.current.clear()
    clearAvatarCache()
  }, [])

  const toggleDemo = useCallback(() => {
    if (demoRef.current) exitDemo(); else enterDemo()
  }, [enterDemo, exitDemo])

  // Wipe the saved WhatsApp session (IndexedDB) and start over with a
  // fresh QR — the recovery path when stored creds are corrupted/stale
  // and every reconnect gets closed. Unlike logout this does not ask
  // WhatsApp to unlink; it just forgets the local session.
  const handleResetSession = useCallback(async () => {
    fetchedRef.current.clear()
    setChatsById({})
    setMessagesByJid({})
    setPopouts([])
    setSelectedJid(null)
    setPresenceByJid({})
    clearAvatarCache()
    if (waRef.current) {
      await waRef.current.resetSession()
    } else if (waModeRef.current === 'browser') {
      browserStartRef.current = false
      await startBrowserModeRef.current?.()
    } else {
      try { await api.logout() } catch {}
    }
    notify('Saved session reset — scan the QR code to link again')
  }, [notify])

  const handleLogout = useCallback(async () => {
    if (demoRef.current) { exitDemo(); return }
    try {
      if (waRef.current) await waRef.current.logout()
      else await api.logout()
      clearAvatarCache()
      fetchedRef.current.clear()
      setChatsById({})
      setMessagesByJid({})
      setPopouts([])
      setSelectedJid(null)
      setPresenceByJid({})
      notify('Device unlinked — scan the new QR code to log in again')
    } catch (e) {
      notify(`Logout failed: ${e.message}`)
    }
  }, [exitDemo, notify])

  const createChatFromPhone = useCallback(async (phone) => {
    const digits = String(phone || '').replace(/\D/g, '')
    if (digits.length < 7) throw new Error('Enter a full phone number with country code')
    if (demoRef.current) {
      const jid = `${digits}@s.whatsapp.net`
      setChatsById((prev) => prev[jid] || {
        ...prev,
        [jid]: {
          id: jid, name: `+${digits}`, isGroup: false, isLid: false,
          unreadCount: 0, pinned: false, archived: false, muteEndTime: 0,
          timestamp: nowSec(), lastMessage: null,
        },
      })
      setMessagesByJid((prev) => prev[jid] || { ...prev, [jid]: [] })
      setSelectedJid(jid)
      return
    }
    const res = waRef.current
      ? await waRef.current.resolvePhone(digits)
      : await api.resolvePhone(digits)
    if (!res.exists) throw new Error('That number is not on WhatsApp')
    const jid = res.jid
    setChatsById((prev) => prev[jid] || {
      ...prev,
      [jid]: {
        id: jid, name: `+${userPart(jid)}`, isGroup: false, isLid: false,
        unreadCount: 0, pinned: false, archived: false, muteEndTime: 0,
        timestamp: nowSec(), lastMessage: null,
      },
    })
    fetchedRef.current.delete(jid)
    setSelectedJid(jid)
    ensureMessages(jid)
  }, [ensureMessages])

  // -------------------------------------------------------------------------
  // render
  // -------------------------------------------------------------------------

  const meObj = demo ? waStatus.me : (waStatus.me || { id: '', name: '', phone: '' })
  const connected = demo || waStatus.connection === 'open'
  const showLogin = !demo && !waStatus.me && ['init', 'qr', 'loggedOut'].includes(waStatus.connection)

  if (showLogin) {
    return (
      <>
        <QrLogin
          status={waStatus}
          backendDown={backendDown}
          demo={demo}
          onDemo={enterDemo}
          onPairing={(phone) => (waRef.current ? waRef.current.requestPairing(phone) : api.requestPairing(phone))}
          onReconnect={() => (waRef.current ? waRef.current.reconnectNow() : api.reconnect())}
          onResetSession={handleResetSession}
        />
        <Toasts toasts={toasts} />
      </>
    )
  }

  const headerSubtitle = selectedChat
    ? subtitleForChat(selectedChat, presenceByJid[selectedJid])
    : ''

  return (
    <div className={cx('wa-app', selectedJid && 'chat-open')}>
      <WaRail
        me={meObj}
        demo={demo}
        onNotify={notify}
        onLogout={handleLogout}
        onToggleDemo={toggleDemo}
      />

      <aside className="sidebar">
        <ChatList
          chats={chats}
          selectedJid={selectedJid}
          onSelect={setSelectedJid}
          presenceByJid={presenceByJid}
          localPins={localPins}
          onToggleLocalPin={toggleLocalPin}
          poppedOutIds={poppedOutIds}
          onTogglePopout={togglePopout}
          onNewChat={() => setNewChatOpen(true)}
          demo={demo}
        />
      </aside>

      <main className="main-pane">
        {!connected && (
          <div className="reconnect-banner">
            <Loader2 size={15} className="spin" />
            {waStatus.connection === 'close' ? 'Connection closed — reconnecting to WhatsApp…' : 'Connecting to WhatsApp…'}
            <button type="button" onClick={enterDemo}>or open demo</button>
            <button type="button" onClick={handleResetSession}>reset session</button>
          </div>
        )}
        {selectedChat ? (
          <>
            <ChatHeader
              chat={selectedChat}
              subtitle={headerSubtitle}
              demo={demo}
              poppedOut={poppedOutIds.has(selectedJid)}
              popoutPinned={!!popoutFor(selectedJid)?.pinned}
              onTogglePopout={togglePopout}
              onTogglePinPopout={togglePinPopout}
              onPiP={openPiP}
              onBack={() => setSelectedJid(null)}
              onNotify={notify}
            />
            <ChatView
              chat={selectedChat}
              messages={messagesByJid[selectedJid] || []}
              presenceState={presenceByJid[selectedJid]?.state || null}
              demo={demo}
              loadingOlder={!!loadingOlderMap[selectedJid]}
              onSendText={sendText}
              onSendMedia={sendMedia}
              onLoadOlder={loadOlder}
              onPresence={onPresence}
              onMarkRead={onMarkRead}
              onOpenImage={setLightbox}
              notify={notify}
            />
          </>
        ) : (
          <div className="welcome">
            <div className="welcome-icon"><MessageCircle size={54} /></div>
            <h2>{demo ? 'Demo mode' : connected ? 'WhatsApp Web' : 'Connecting…'}</h2>
            <p className="welcome-sub">
              {demo
                ? 'This is simulated data. Everything — sending, pop-outs, pinning — works exactly like the real client.'
                : connected
                  ? 'Pick a chat on the left, or pop one out and pin it on top while you browse the list.'
                  : 'Waiting for the baileys-mod connection… scan the QR again if it stays here.'}
            </p>
            <ul className="welcome-list">
              <li><PictureInPicture2 size={17} /> Pop any chat into a floating window</li>
              <li><Pin size={17} /> Pin pop-outs on top of everything else</li>
              <li><MessageCircle size={17} /> Send text, photos, voice notes &amp; documents</li>
              <li><Lock size={17} /> Linked as a device via @alexainc/baileys-mod</li>
            </ul>
            <button type="button" className="primary-btn" onClick={() => setNewChatOpen(true)}>
              Start a new chat
            </button>
          </div>
        )}
      </main>

      <PopoutManager
        popouts={popouts}
        chatsById={chatsById}
        messagesByJid={messagesByJid}
        presenceByJid={presenceByJid}
        loadingOlderMap={loadingOlderMap}
        demo={demo}
        onPatch={patchPopout}
        onClose={closePopout}
        onFocus={focusPopout}
        onTogglePin={togglePinPopout}
        onOpenMain={onOpenMain}
        onPiP={openPiP}
        onSendText={sendText}
        onSendMedia={sendMedia}
        onLoadOlder={loadOlder}
        onPresence={onPresence}
        onMarkRead={onMarkRead}
        onOpenImage={setLightbox}
        notify={notify}
      />

      {pipWin && createPortal(
        <div className="pip-root">
          <div className="chat-header pip-header">
            <Avatar jid={pipWin.jid} name={chatsById[pipWin.jid]?.name} size={38} fetchPic={!demo} />
            <div className="chat-header-meta">
              <div className="chat-header-name">{chatsById[pipWin.jid]?.name || pipWin.jid}</div>
              <div className="chat-header-sub">
                {subtitleForChat(chatsById[pipWin.jid], presenceByJid[pipWin.jid])}
              </div>
            </div>
            <button type="button" className="icon-btn" title="Close pop-out window" onClick={() => { try { pipWin.win.close() } catch {} setPipWin(null) }}>
              <X size={19} />
            </button>
          </div>
          {chatsById[pipWin.jid] ? (
            <ChatView
              chat={chatsById[pipWin.jid]}
              messages={messagesByJid[pipWin.jid] || []}
              presenceState={presenceByJid[pipWin.jid]?.state || null}
              demo={demo}
              compact
              loadingOlder={!!loadingOlderMap[pipWin.jid]}
              onSendText={sendText}
              onSendMedia={sendMedia}
              onLoadOlder={loadOlder}
              onPresence={onPresence}
              onMarkRead={onMarkRead}
              onOpenImage={setLightbox}
              notify={notify}
            />
          ) : (
            <div className="popout-loading">Loading chat…</div>
          )}
        </div>,
        pipWin.win.document.body,
      )}

      {callInfo && (
        <div className="call-toast">
          <Avatar jid={callInfo.from} name={chatsById[callInfo.from]?.name} size={44} fetchPic={!demo} />
          <div className="call-toast-text">
            <div className="call-toast-name">{chatsById[callInfo.from]?.name || userPart(callInfo.from)}</div>
            <div className="call-toast-sub">
              {callInfo.isVideo ? 'Incoming video call…' : 'Incoming voice call…'}
            </div>
          </div>
          <button
            type="button"
            className="call-btn reject"
            title="Reject call"
            onClick={async () => {
              setCallInfo(null)
              if (!demo) { try { await (waRef.current ? waRef.current.rejectCall(callInfo.id, callInfo.from) : api.call('reject', { callId: callInfo.id, from: callInfo.from })) } catch {} }
            }}
          >
            <PhoneMissed size={19} />
          </button>
          <button
            type="button"
            className="call-btn accept"
            title="Accept call"
            onClick={async () => {
              setCallInfo(null)
              if (!demo) {
                try {
                  await (waRef.current ? waRef.current.acceptCall(callInfo.id, callInfo.from, callInfo.isVideo) : api.call('accept', { callId: callInfo.id, from: callInfo.from, isVideo: callInfo.isVideo }))
                  notify('Call answered via baileys-mod — media streaming runs on the server (see baileys-mod CALLS.md); this browser UI does not play call audio yet.')
                } catch (e) { notify(`Could not accept call: ${e.message}`) }
              }
            }}
          >
            {callInfo.isVideo ? <Video size={19} /> : <Phone size={19} />}
          </button>
        </div>
      )}

      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="attachment" />
          <button type="button" className="lightbox-close" onClick={() => setLightbox(null)}><X size={22} /></button>
        </div>
      )}

      {newChatOpen && (
        <NewChatModal
          onClose={() => setNewChatOpen(false)}
          onSubmit={async (phone) => { await createChatFromPhone(phone); setNewChatOpen(false) }}
        />
      )}

      <Toasts toasts={toasts} />
    </div>
  )
}

function Toasts({ toasts }) {
  if (!toasts.length) return null
  return (
    <div className="toasts">
      {toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}
    </div>
  )
}

function NewChatModal({ onClose, onSubmit }) {
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    setBusy(true); setError('')
    try { await onSubmit(phone) } catch (e) { setError(e.message || 'Could not start chat') } finally { setBusy(false) }
  }
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>New chat</h3>
          <button type="button" className="icon-btn small" onClick={onClose}><X size={18} /></button>
        </div>
        <label className="field-label" htmlFor="new-chat-phone">Phone number (country code + number)</label>
        <input
          id="new-chat-phone"
          className="text-input"
          placeholder="94771234567"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submit() }}
          autoFocus
        />
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="ghost-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="primary-btn" disabled={busy} onClick={submit}>
            {busy ? <Loader2 size={16} className="spin" /> : null} Start chat
          </button>
        </div>
      </div>
    </div>
  )
}
