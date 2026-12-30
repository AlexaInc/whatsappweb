import { useMemo, useState } from 'react'
import {
  BellOff, ChevronDown, LogOut, MessageCircle, MessageSquarePlus, Phone, Pin, PinOff,
  PictureInPicture2, Search, Settings, Sparkles, Users,
} from 'lucide-react'
import Avatar from './Avatar'
import { Ticks } from './MessageBubble'
import { cx, formatChatTime } from '../utils'

// ---------------------------------------------------------------------------
// Slim left rail (WhatsApp Web style icon column)
// ---------------------------------------------------------------------------

export function WaRail({ me, demo, onNotify, onLogout, onToggleDemo }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const stub = (label) => onNotify(`${label} — not part of this clone's core chat UI`)
  return (
    <div className="wa-rail">
      <button type="button" className="rail-btn active" title="Chats"><MessageCircle size={23} /></button>
      <button type="button" className="rail-btn" title="Calls" onClick={() => stub('Calls tab')}><Phone size={21} /></button>
      <button type="button" className="rail-btn" title="Communities" onClick={() => stub('Communities')}><Users size={22} /></button>
      <div className="rail-spacer" />
      <button type="button" className="rail-btn" title="Settings" onClick={() => stub('Settings')}><Settings size={22} /></button>
      <div className="menu-wrap rail-avatar-wrap">
        <button type="button" className="rail-avatar-btn" title="Profile / account" onClick={() => setMenuOpen((v) => !v)}>
          <Avatar jid={me?.id} name={me?.name || 'You'} size={38} fetchPic={!demo} />
        </button>
        {menuOpen && (
          <>
            <div className="menu-overlay" onClick={() => setMenuOpen(false)} />
            <div className="dropdown-menu rail-menu">
              <div className="rail-menu-head">
                <div className="rail-menu-name">{me?.name || 'Linked account'}</div>
                <div className="rail-menu-sub">{demo ? 'Demo mode — no device linked' : `+${me?.phone || ''}`}</div>
              </div>
              <button
                type="button"
                onClick={() => { setMenuOpen(false); onToggleDemo?.() }}
              >
                <Sparkles size={16} /> {demo ? 'Exit demo mode' : 'Try demo mode'}
              </button>
              {!demo && (
                <button
                  type="button"
                  onClick={() => { setMenuOpen(false); onLogout?.() }}
                >
                  <LogOut size={16} /> Log out (unlink device)
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Chat list
// ---------------------------------------------------------------------------

function previewPrefix(chat) {
  const lm = chat.lastMessage
  if (!lm) return ''
  if (chat.isGroup && !lm.fromMe && lm.senderName) return `${lm.senderName}: `
  return ''
}

export default function ChatList({
  chats, selectedJid, onSelect, presenceByJid,
  localPins, onToggleLocalPin, poppedOutIds, onTogglePopout, onNewChat, demo,
}) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return chats
    return chats.filter((c) =>
      c.name.toLowerCase().includes(q) ||
      (c.lastMessage?.text || '').toLowerCase().includes(q),
    )
  }, [chats, query])

  return (
    <div className="chatlist">
      <div className="chatlist-head">
        <div className="chatlist-title">Chats</div>
        <button type="button" className="icon-btn" title="New chat" onClick={onNewChat}>
          <MessageSquarePlus size={22} />
        </button>
      </div>
      <div className="chatlist-search">
        <Search size={16} className="search-icon" />
        <input
          placeholder="Search or start a new chat"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button type="button" className="search-clear" onClick={() => setQuery('')}>×</button>
        )}
      </div>

      <div className="chatlist-scroll">
        {filtered.length === 0 && (
          <div className="chatlist-empty">
            {query ? 'No chats match your search.' : 'No chats yet — link your device with the QR code.'}
          </div>
        )}
        {filtered.map((chat) => {
          const lm = chat.lastMessage
          const presence = presenceByJid?.[chat.id]
          const typingNow = presence && (presence.state === 'composing' || presence.state === 'recording')
          const pinned = chat.pinned || localPins.has(chat.id)
          const popped = poppedOutIds.has(chat.id)
          return (
            <div
              key={chat.id}
              className={cx('chat-row', selectedJid === chat.id && 'selected')}
              onClick={() => onSelect(chat.id)}
            >
              <Avatar jid={chat.id} name={chat.name} size={49} fetchPic={!demo} />
              <div className="chat-row-main">
                <div className="chat-row-top">
                  <span className="chat-row-name">{chat.name}</span>
                  <span className={cx('chat-row-time', chat.unreadCount > 0 && 'unread')}>
                    {formatChatTime(chat.timestamp)}
                  </span>
                </div>
                <div className="chat-row-bottom">
                  {typingNow ? (
                    <span className="preview typing-text">
                      {presence.state === 'recording' ? '🎤 recording…' : 'typing…'}
                    </span>
                  ) : (
                    <span className="preview">
                      {lm?.fromMe && <Ticks status={lm.status} size={16} />}
                      {previewPrefix(chat)}{lm?.text || (lm ? '' : 'No messages yet')}
                    </span>
                  )}
                  <span className="chat-row-badges">
                    {chat.muteEndTime > Date.now() / 1000 && <BellOff size={15} className="muted-icon" />}
                    {pinned && <Pin size={14} className="pin-icon" />}
                    {chat.unreadCount > 0 && <span className="unread-badge">{chat.unreadCount}</span>}
                  </span>
                </div>
              </div>
              <div className="chat-row-actions">
                <button
                  type="button"
                  className={cx('mini-btn', pinned ? 'on' : '')}
                  title={pinned ? 'Unpin chat from top' : 'Pin chat to top of list'}
                  onClick={(e) => { e.stopPropagation(); onToggleLocalPin(chat.id) }}
                >
                  {pinned ? <PinOff size={16} /> : <Pin size={16} />}
                </button>
                <button
                  type="button"
                  className={cx('mini-btn', popped ? 'on' : '')}
                  title={popped ? 'Close pop-out' : 'Pop out this chat (floating window, pinnable on top)'}
                  onClick={(e) => { e.stopPropagation(); onTogglePopout(chat.id) }}
                >
                  <PictureInPicture2 size={16} />
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="chatlist-foot">
        <ChevronDown size={14} className="foot-arrow" />
        Pop-out tip: hover a chat 📌 — pinned pop-outs stay on top of every window.
      </div>
    </div>
  )
}
