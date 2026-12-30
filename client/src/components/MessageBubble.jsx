import { memo, useEffect, useState } from 'react'
import {
  Check, CheckCheck, Clock, Copy, Reply, MapPin, User, Users,
  FileText, Download, PhoneMissed, Ban, CalendarDays, Mic, Music2, Play, Pause, Eye, BarChart3,
} from 'lucide-react'
import { mediaUrl, resolveMediaUrl, hasMediaResolver } from '../api'
import { cx, formatBytes, formatDuration, formatTime, splitRichText, colorFor } from '../utils'

export function Ticks({ status, size = 15 }) {
  if (status === 0) return <Clock size={size} className="tick tick-pending" />
  if (status === 1) return <Clock size={size} className="tick tick-pending" />
  if (status === 2) return <Check size={size} className="tick" />
  if (status === 3) return <CheckCheck size={size} className="tick" />
  return <CheckCheck size={size} className="tick tick-read" />
}

function RichText({ text }) {
  const parts = splitRichText(text || '')
  return (
    <span className="msg-text">
      {parts.map((p, i) => {
        if (p.href) return <a key={i} href={p.href} target="_blank" rel="noreferrer">{p.text}</a>
        if (p.mention) return <span key={i} className="mention">{p.text}</span>
        return <span key={i}>{p.text}</span>
      })}
    </span>
  )
}

function AudioPlayer({ src, seconds, ptt }) {
  const [playing, setPlaying] = useState(false)
  const [el, setEl] = useState(null)
  const toggle = () => {
    if (!el) return
    if (playing) { el.pause() } else { el.play().catch(() => {}) }
  }
  return (
    <div className="audio-row">
      <button type="button" className="audio-play" onClick={toggle} title={ptt ? 'Voice message' : 'Audio'}>
        {playing ? <Pause size={18} /> : <Play size={18} />}
      </button>
      <div className="audio-bars" aria-hidden="true">
        {[10, 18, 13, 22, 16, 26, 12, 20, 15, 24, 11, 19, 14, 21, 9, 17, 23, 12].map((h, i) => (
          <span key={i} style={{ height: h }} />
        ))}
      </div>
      <span className="audio-dur">{formatDuration(seconds)}</span>
      {ptt ? <Mic size={16} className="audio-kind" /> : <Music2 size={16} className="audio-kind" />}
      {!!src && (
        <audio
          ref={setEl}
          src={src}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
      )}
    </div>
  )
}

function useResolvedMediaSrc(msg) {
  const direct = msg.extra?.demoUrl || msg.extra?.previewUrl || ''
  const [src, setSrc] = useState(() => direct || (hasMediaResolver() ? '' : mediaUrl(msg.jid, msg.id)))
  useEffect(() => {
    if (direct) { setSrc(direct); return undefined }
    if (!hasMediaResolver()) { setSrc(mediaUrl(msg.jid, msg.id)); return undefined }
    let alive = true
    resolveMediaUrl(msg.jid, msg.id)
      .then((u) => { if (alive) setSrc(u || '') })
      .catch(() => { if (alive) setSrc('') })
    return () => { alive = false }
  }, [msg.jid, msg.id, direct])
  return src
}

function MediaContent({ msg, onOpenImage }) {
  const src = useResolvedMediaSrc(msg)
  const media = msg.media || {}
  switch (msg.kind) {
    case 'image':
      return (
        <button type="button" className="media-image-btn" onClick={() => src && onOpenImage?.(src)}>
          <img className="media-image" src={src} alt={media.caption || 'attachment'} loading="lazy" />
        </button>
      )
    case 'video':
      return <video className="media-video" src={src} controls preload="metadata" playsInline />
    case 'audio':
      return <AudioPlayer src={msg.extra?.demoUrl ? '' : src} seconds={media.seconds} ptt={msg.extra?.ptt} />
    case 'sticker':
      if (msg.extra?.emoji) return <div className="sticker-emoji">{msg.extra.emoji}</div>
      return <img className="media-sticker" src={src} alt="sticker" loading="lazy" />
    case 'document': {
      const href = msg.extra?.demoUrl
        ? undefined
        : (src && src.startsWith('blob:') ? src : mediaUrl(msg.jid, msg.id, true))
      return (
        <div className="doc-card">
          <FileText size={34} className="doc-icon" />
          <div className="doc-meta">
            <div className="doc-name">{media.fileName || 'Document'}</div>
            <div className="doc-sub">{formatBytes(media.fileLength) || media.mimetype}</div>
          </div>
          {href && (
            <a className="doc-dl" href={href} target="_blank" rel="noreferrer" title="Download">
              <Download size={18} />
            </a>
          )}
        </div>
      )
    }
    case 'location': {
      const { latitude, longitude, name, address } = msg.extra || {}
      const q = `${latitude},${longitude}`
      return (
        <a
          className="loc-card"
          href={`https://www.google.com/maps?q=${encodeURIComponent(q)}`}
          target="_blank"
          rel="noreferrer"
        >
          <div className="loc-map">
            <MapPin size={30} />
          </div>
          <div className="loc-meta">
            <div>{name || address || 'Location'}</div>
            <div className="loc-sub">{address || q}</div>
          </div>
        </a>
      )
    }
    case 'contact':
      return (
        <div className="contact-card">
          <User size={22} />
          <span>{msg.extra?.displayName || 'Contact'}</span>
        </div>
      )
    case 'contacts': {
      const list = msg.extra?.contacts || []
      return (
        <div className="contact-list">
          <div className="contact-card"><Users size={22} /><span>{msg.extra?.displayName || 'Contacts'}</span></div>
          {list.slice(0, 4).map((c, i) => <div key={i} className="contact-sub">{c.displayName}</div>)}
          {list.length > 4 && <div className="contact-sub">+{list.length - 4} more</div>}
        </div>
      )
    }
    case 'poll':
      return (
        <div className="poll-card">
          <div className="poll-title"><BarChart3 size={16} /> {msg.extra?.name || 'Poll'}</div>
          {(msg.extra?.options || []).map((o, i) => (
            <div key={i} className="poll-option"><span className="poll-radio" />{o}</div>
          ))}
        </div>
      )
    case 'groupInvite':
      return (
        <div className="contact-card">
          <Users size={22} />
          <span>{msg.extra?.groupName || 'Group invite'}{msg.extra?.inviteCaption ? ` — ${msg.extra.inviteCaption}` : ''}</span>
        </div>
      )
    case 'event':
      return (
        <div className="contact-card">
          <CalendarDays size={22} />
          <span>{msg.extra?.name || 'Event'}{msg.extra?.description ? ` — ${msg.extra.description}` : ''}</span>
        </div>
      )
    case 'calllog':
      return (
        <div className="calllog-row">
          <PhoneMissed size={18} className="missed" /> <span>{msg.text || 'Missed call'}</span>
        </div>
      )
    case 'revoked':
      return (
        <div className="revoked-row">
          <Ban size={15} /> <span>{msg.text || 'This message was deleted'}</span>
        </div>
      )
    default:
      return (
        <span className="unsupported">
          <Eye size={14} /> Unsupported message{msg.extra?.rawType ? ` (${msg.extra.rawType})` : ''}
        </span>
      )
  }
}

const MessageBubble = memo(function MessageBubble({ msg, showSender, onReply, onOpenImage, notify }) {
  if (msg.kind === 'stub') return null // rendered as system chip by ChatView
  if (msg.kind === 'protocol') return null

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(msg.text || msg.media?.caption || '')
      notify?.('Copied to clipboard')
    } catch {
      notify?.('Could not copy')
    }
  }

  const quotedText = msg.quoted
    ? msg.quoted.text || msg.quoted.caption || (msg.quoted.kind ? `[${msg.quoted.kind}]` : '')
    : ''

  return (
    <div className={cx('msg-row', msg.fromMe ? 'me' : 'other')}>
      <div className={cx('bubble', `kind-${msg.kind}`)}>
        <div className="bubble-tools">
          <button type="button" title="Reply" onClick={() => onReply?.(msg)}>
            <Reply size={15} />
          </button>
          {(msg.text || msg.media?.caption) && (
            <button type="button" title="Copy" onClick={copyText}>
              <Copy size={15} />
            </button>
          )}
        </div>

        {showSender && !msg.fromMe && (
          <div className="bubble-sender" style={{ color: colorFor(msg.participant || msg.senderName) }}>
            {msg.senderName || msg.pushName || ''}
          </div>
        )}

        {msg.quoted && (
          <div className={cx('quoted', msg.quoted.fromMe ? 'quoted-me' : '')}>
            {msg.quoted.participant && (
              <div className="quoted-name" style={{ color: colorFor(msg.quoted.participant) }}>
                {msg.quoted.senderName || ''}
              </div>
            )}
            <div className="quoted-text">{quotedText}</div>
          </div>
        )}

        <MediaContent msg={msg} onOpenImage={onOpenImage} />

        {msg.kind === 'text' && msg.text && <RichText text={msg.text} />}
        {msg.media?.caption && msg.kind !== 'text' && <RichText text={msg.media.caption} />}

        <div className="bubble-meta">
          {msg.edited && <span className="edited">edited</span>}
          <span className="bubble-time">{formatTime(msg.timestamp)}</span>
          {msg.fromMe && <Ticks status={msg.status} />}
        </div>

        {msg.reactions?.length > 0 && (
          <div className="bubble-reactions">
            {msg.reactions.map((r, i) => (
              <span key={i} className="reaction-chip" title={r.sender}>{r.emoji}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
})

export default MessageBubble
