import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronDown, ChevronLeft, FileText, Image as ImageIcon, Lock, Mic, MoreVertical,
  Music2, Paperclip, Phone, Pin, PinOff, PictureInPicture2, Send, Smile, Square,
  Sticker as StickerIcon, Video, X,
} from 'lucide-react'
import Avatar from './Avatar'
import MessageBubble from './MessageBubble'
import { isGroupJid, cx, formatDateLabel, isSameDay, blobToBase64, readFileAsBase64, formatDuration } from '../utils'

const EMOJIS = ['😀', '😂', '😍', '🥰', '😘', '😎', '🤔', '😴', '😭', '😡', '👍', '👏', '🙏', '🔥', '❤️', '💯', '🎉', '👌', '💪', '🙌']

// ---------------------------------------------------------------------------
// Header (shared by the main pane, floating pop-outs and the PiP window)
// ---------------------------------------------------------------------------

export function ChatHeader({
  chat, subtitle, demo, poppedOut = false, popoutPinned = false,
  onTogglePopout, onTogglePinPopout, onPiP, onOpenMain, onBack, onNotify, inPopout = false,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  if (!chat) return null
  const callTip = () => onNotify?.('Calling from the clone is not wired up yet — incoming calls pop up here so you can accept/reject them with baileys-mod.')
  return (
    <div className="chat-header">
      {onBack && (
        <button type="button" className="icon-btn mobile-only" onClick={onBack} title="Back">
          <ChevronLeft size={22} />
        </button>
      )}
      <Avatar jid={chat.id} name={chat.name} size={40} fetchPic={!demo} />
      <div className="chat-header-meta">
        <div className="chat-header-name">{chat.name}</div>
        <div className={cx('chat-header-sub', subtitle === 'typing…' || subtitle === 'recording voice…' ? 'text-green' : '')}>
          {subtitle || (chat.isGroup ? 'group' : '')}
        </div>
      </div>
      <div className="chat-header-actions">
        <button type="button" className="icon-btn" title="Voice call" onClick={callTip}><Phone size={20} /></button>
        <button type="button" className="icon-btn" title="Video call" onClick={callTip}><Video size={21} /></button>
        {!inPopout && (
          <button
            type="button"
            className={cx('icon-btn', poppedOut ? 'active' : '')}
            title={poppedOut ? 'Pop-out is open — click to close it' : 'Pop out this chat into a floating window'}
            onClick={() => onTogglePopout?.(chat.id)}
          >
            <PictureInPicture2 size={20} />
          </button>
        )}
        {inPopout && onOpenMain && (
          <button type="button" className="icon-btn" title="Open in main window" onClick={() => onOpenMain(chat.id)}>
            <ChevronDown size={20} className="rotate-n" />
          </button>
        )}
        {poppedOut && (
          <button
            type="button"
            className={cx('icon-btn', popoutPinned ? 'active' : '')}
            title={popoutPinned ? 'Pinned on top — click to unpin' : 'Pin this pop-out on top of everything'}
            onClick={() => onTogglePinPopout?.(chat.id)}
          >
            {popoutPinned ? <PinOff size={19} /> : <Pin size={19} />}
          </button>
        )}
        <div className="menu-wrap">
          <button type="button" className="icon-btn" title="Menu" onClick={() => setMenuOpen((v) => !v)}>
            <MoreVertical size={20} />
          </button>
          {menuOpen && (
            <>
              <div className="menu-overlay" onClick={() => setMenuOpen(false)} />
              <div className="dropdown-menu">
                {!inPopout && (
                  <button type="button" onClick={() => { setMenuOpen(false); onTogglePopout?.(chat.id) }}>
                    {poppedOut ? 'Close pop-out' : 'Pop out chat'}
                  </button>
                )}
                {poppedOut && (
                  <button type="button" onClick={() => { setMenuOpen(false); onTogglePinPopout?.(chat.id) }}>
                    {popoutPinned ? 'Unpin pop-out from top' : 'Pin pop-out on top'}
                  </button>
                )}
                {onPiP && (
                  <button type="button" onClick={() => { setMenuOpen(false); onPiP(chat.id) }}>
                    Open in pop-out window
                  </button>
                )}
                <button type="button" onClick={() => { setMenuOpen(false); onNotify?.(chat.isGroup ? `${chat.name} · group chat` : `Chat with ${chat.name}`) }}>
                  View contact info
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// ChatView: message list + composer (reused in main pane, pop-outs, PiP)
// ---------------------------------------------------------------------------

export default function ChatView({
  chat, messages = [], presenceState = null, demo = false,
  onSendText, onSendMedia, onLoadOlder, loadingOlder = false,
  onPresence, onMarkRead, onOpenImage, notify, compact = false,
}) {
  const jid = chat?.id || ''
  const listRef = useRef(null)
  const stickRef = useRef(true)
  const prevRef = useRef({ jid: '', firstId: null, scrollHeight: 0, scrollTop: 0 })
  const markedRef = useRef(new Set())
  const loadingRef = useRef(false)
  loadingRef.current = loadingOlder

  const [text, setText] = useState('')
  const [replyTo, setReplyTo] = useState(null)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [attachOpen, setAttachOpen] = useState(false)
  const [recording, setRecording] = useState(null) // { seconds } | null
  const recorderRef = useRef(null)
  const chunksRef = useRef([])
  const cancelRecRef = useRef(false)
  const taRef = useRef(null)

  // -- scrolling: stick to bottom, preserve position when prepending older --
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    const prev = prevRef.current
    if (prev.jid !== jid) {
      el.scrollTop = el.scrollHeight
      stickRef.current = true
    } else if (stickRef.current) {
      el.scrollTop = el.scrollHeight
    } else if (prev.firstId && messages[0] && messages[0].id !== prev.firstId && el.scrollHeight > prev.scrollHeight) {
      el.scrollTop = prev.scrollTop + (el.scrollHeight - prev.scrollHeight)
    }
    prevRef.current = { jid, firstId: messages[0]?.id || null, scrollHeight: el.scrollHeight, scrollTop: el.scrollTop }
  }, [messages, jid])

  const handleScroll = () => {
    const el = listRef.current
    if (!el) return
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140
    if (el.scrollTop < 70 && !loadingRef.current) onLoadOlder?.(jid)
  }

  // -- mark incoming messages read while this view is visible --
  useEffect(() => {
    if (!jid) return
    const fresh = []
    for (const m of messages) {
      const key = `${jid}|${m.id}`
      if (!m.fromMe && !markedRef.current.has(key)) {
        markedRef.current.add(key)
        fresh.push(m.id)
      }
    }
    if (fresh.length) onMarkRead?.(jid, fresh.slice(-30))
  }, [messages, jid, onMarkRead])

  // -- presence: composing while typing --
  const wasComposingRef = useRef(false)
  useEffect(() => {
    if (!jid) return undefined
    const typingNow = !!text.trim()
    if (typingNow) {
      onPresence?.(jid, 'composing')
      wasComposingRef.current = true
      const t = setInterval(() => onPresence?.(jid, 'composing'), 4000)
      return () => clearInterval(t)
    }
    if (wasComposingRef.current) {
      wasComposingRef.current = false
      onPresence?.(jid, 'paused')
    }
    return undefined
  }, [text, jid, onPresence])

  // -- textarea autosize --
  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 130)}px`
  }, [text])

  const doSendText = () => {
    const value = text.trim()
    if (!value) return
    onSendText?.(jid, value, replyTo)
    setText('')
    setReplyTo(null)
    stickRef.current = true
    requestAnimationFrame(() => listRef.current && (listRef.current.scrollTop = listRef.current.scrollHeight))
  }

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      doSendText()
    }
  }

  // -- file attach --
  const pickAndSend = async (kind, file) => {
    if (!file) return
    if (file.size > 25 * 1024 * 1024) { notify?.('File is larger than 25 MB'); return }
    setAttachOpen(false)
    try {
      const { dataBase64, previewUrl } = await readFileAsBase64(file)
      onSendMedia?.(jid, {
        kind,
        dataBase64,
        mimetype: file.type || '',
        fileName: file.name,
        caption: '',
        previewUrl: kind === 'image' || kind === 'sticker' || kind === 'video' ? previewUrl : undefined,
        seconds: kind === 'audio' ? 0 : undefined,
      })
      stickRef.current = true
    } catch {
      notify?.('Could not read that file')
    }
  }

  // -- voice recording --
  const startRecording = async () => {
    if (demo) {
      setRecording({ seconds: 0 })
      const t0 = Date.now()
      const iv = setInterval(() => setRecording((r) => (r ? { seconds: Math.floor((Date.now() - t0) / 1000) } : null)), 250)
      recorderRef.current = { fakeTimer: iv }
      onPresence?.(jid, 'recording')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      chunksRef.current = []
      cancelRecRef.current = false
      const rec = new MediaRecorder(stream)
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data) }
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        clearInterval(recorderRef.current?.timer)
        const secs = recorderRef.current?.seconds || 0
        setRecording(null)
        onPresence?.(jid, 'paused')
        if (cancelRecRef.current) return
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
        const dataBase64 = await blobToBase64(blob)
        onSendMedia?.(jid, { kind: 'audio', dataBase64, mimetype: blob.type, fileName: '', ptt: true, seconds: secs })
        stickRef.current = true
      }
      rec.start()
      const t0 = Date.now()
      const timer = setInterval(
        () => setRecording((r) => (r ? { seconds: Math.floor((Date.now() - t0) / 1000) } : null)),
        250,
      )
      recorderRef.current = { rec, stream, timer, seconds: 0 }
      setRecording({ seconds: 0 })
      onPresence?.(jid, 'recording')
    } catch {
      notify?.('Microphone access was denied')
    }
  }

  const stopRecording = (send) => {
    cancelRecRef.current = !send
    const cur = recorderRef.current
    if (!cur) { setRecording(null); return }
    if (cur.fakeTimer) {
      clearInterval(cur.fakeTimer)
      const secs = recording?.seconds || 0
      setRecording(null)
      onPresence?.(jid, 'paused')
      if (send) onSendMedia?.(jid, { kind: 'audio', dataBase64: '', mimetype: 'audio/ogg', fileName: '', ptt: true, seconds: secs, fakeDuration: secs })
      return
    }
    if (cur.rec && cur.rec.state !== 'inactive') {
      cur.seconds = recording?.seconds || 0
      cur.rec.stop()
    } else {
      setRecording(null)
    }
  }

  const insertEmoji = (e) => {
    setText((t) => t + e)
    setEmojiOpen(false)
    requestAnimationFrame(() => taRef.current?.focus())
  }

  // -- render message rows with date separators + sender grouping --
  const rows = []
  let prev = null
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (!prev || !isSameDay(msg.timestamp, prev.timestamp)) {
      rows.push(
        <div key={`date-${msg.timestamp}-${i}`} className="date-sep">
          <span>{formatDateLabel(msg.timestamp)}</span>
        </div>,
      )
    }
    if (msg.kind === 'stub') {
      rows.push(
        <div key={msg.id} className="date-sep">
          <span>{(msg.stubParams || []).join(' · ') || 'Conversation event'}</span>
        </div>,
      )
    } else if (msg.kind !== 'reaction') {
      const showSender =
        isGroupJid(jid) && !msg.fromMe &&
        (!prev || prev.fromMe || prev.participant !== msg.participant || msg.timestamp - prev.timestamp > 300)
      rows.push(
        <MessageBubble
          key={msg.id}
          msg={msg}
          showSender={showSender}
          onReply={(m) => { setReplyTo(m); taRef.current?.focus() }}
          onOpenImage={onOpenImage}
          notify={notify}
        />,
      )
    }
    prev = msg
  }

  const typing = presenceState === 'composing' || presenceState === 'recording'
  const quotedPreview = replyTo
    ? replyTo.text || replyTo.media?.caption || `[${replyTo.kind}]`
    : ''

  return (
    <div className={cx('chatview', compact ? 'compact' : '')}>
      <div className="msg-list" ref={listRef} onScroll={handleScroll}>
        <div className="msg-list-inner">
          <div className="date-sep">
            <span className="encrypt-note">
              <Lock size={12} />
              Messages are end-to-end encrypted. This clone connects as a linked device via baileys-mod.
            </span>
          </div>
          {loadingOlder && <div className="loading-older">Loading older messages…</div>}
          {messages.length === 0 && (
            <div className="empty-chat">
              <div className="empty-chat-emoji">👋</div>
              <p>No messages in this chat yet.</p>
              <p className="muted">Say hello — or pop this chat out and pin it on top 📌</p>
            </div>
          )}
          {rows}
          {typing && (
            <div className="msg-row other">
              <div className="bubble typing-bubble">
                <span /><span /><span />
              </div>
            </div>
          )}
        </div>
      </div>

      {replyTo && (
        <div className="reply-bar">
          <Reply size={16} />
          <div className="reply-bar-text">
            <div className="reply-bar-name">{replyTo.fromMe ? 'You' : replyTo.senderName || 'Message'}</div>
            <div className="reply-bar-preview">{quotedPreview}</div>
          </div>
          <button type="button" className="icon-btn small" onClick={() => setReplyTo(null)} title="Cancel reply">
            <X size={16} />
          </button>
        </div>
      )}

      {recording ? (
        <div className="composer recording-bar">
          <span className="rec-dot" />
          <span className="rec-time">{formatDuration(recording.seconds)}</span>
          <span className="rec-label">{demo ? 'Voice message (demo)' : 'Recording voice message…'}</span>
          <span className="composer-spacer" />
          <button type="button" className="icon-btn" title="Discard" onClick={() => stopRecording(false)}>
            <X size={20} />
          </button>
          <button type="button" className="send-btn" title="Send voice message" onClick={() => stopRecording(true)}>
            <Send size={19} />
          </button>
        </div>
      ) : (
        <div className="composer">
          <div className="menu-wrap">
            <button
              type="button"
              className={cx('icon-btn', emojiOpen ? 'active' : '')}
              title="Emoji"
              onClick={() => { setEmojiOpen((v) => !v); setAttachOpen(false) }}
            >
              <Smile size={24} />
            </button>
            {emojiOpen && (
              <div className="emoji-pop">
                {EMOJIS.map((e) => (
                  <button key={e} type="button" onClick={() => insertEmoji(e)}>{e}</button>
                ))}
              </div>
            )}
          </div>

          <div className="menu-wrap">
            <button
              type="button"
              className={cx('icon-btn', attachOpen ? 'active' : '')}
              title="Attach"
              onClick={() => { setAttachOpen((v) => !v); setEmojiOpen(false) }}
            >
              <Paperclip size={23} />
            </button>
            {attachOpen && (
              <div className="attach-menu">
                <label>
                  <ImageIcon size={18} /> Photo / Video
                  <input type="file" accept="image/*,video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; const kind = f?.type.startsWith('video') ? 'video' : 'image'; pickAndSend(kind, f); e.target.value = '' }} />
                </label>
                <label>
                  <FileText size={18} /> Document
                  <input type="file" hidden onChange={(e) => { pickAndSend('document', e.target.files?.[0]); e.target.value = '' }} />
                </label>
                <label>
                  <Music2 size={18} /> Audio file
                  <input type="file" accept="audio/*" hidden onChange={(e) => { pickAndSend('audio', e.target.files?.[0]); e.target.value = '' }} />
                </label>
                <label>
                  <StickerIcon size={18} /> Sticker (webp)
                  <input type="file" accept="image/webp,image/*" hidden onChange={(e) => { pickAndSend('sticker', e.target.files?.[0]); e.target.value = '' }} />
                </label>
              </div>
            )}
          </div>

          <textarea
            ref={taRef}
            className="composer-input"
            placeholder="Type a message"
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
          />

          {text.trim() ? (
            <button type="button" className="send-btn" title="Send" onClick={doSendText}>
              <Send size={20} />
            </button>
          ) : (
            <button type="button" className="icon-btn mic-btn" title="Record voice message" onClick={startRecording}>
              <Mic size={24} />
            </button>
          )}
          {recording && <Square size={0} className="hidden-icon" />}
        </div>
      )}
    </div>
  )
}
