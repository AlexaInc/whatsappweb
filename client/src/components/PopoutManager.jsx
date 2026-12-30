import { useEffect, useRef } from 'react'
import { Minus, PictureInPicture2, Pin, PinOff, SquareArrowOutUpRight, X } from 'lucide-react'
import Avatar from './Avatar'
import ChatView, { ChatHeader } from './ChatView'
import { cx } from '../utils'

const PINNED_Z = 100000

function subtitleForChat(chat, presence) {
  if (!chat) return ''
  if (presence?.state === 'composing') return 'typing…'
  if (presence?.state === 'recording') return 'recording voice…'
  if (presence?.state === 'available') return 'online'
  if (presence?.lastSeen) {
    const d = new Date(presence.lastSeen * 1000)
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const sameDay = d.getTime() >= today.getTime()
    return `${sameDay ? 'last seen today at' : 'last seen'} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  }
  return chat.isGroup ? 'group' : ''
}

/**
 * One floating pop-out chat window.
 * - draggable by its header, resizable from the corner grip
 * - minimisable to the header bar
 * - pinnable: pinned windows render above everything (max z-index)
 */
function PopoutWindow({
  pop, chat, messages, presence, demo, loadingOlder,
  onPatch, onClose, onFocus, onTogglePin, onOpenMain, onPiP,
  onSendText, onSendMedia, onLoadOlder, onPresence, onMarkRead, onOpenImage, notify,
}) {
  const dragRef = useRef(null)
  const z = pop.pinned ? PINNED_Z + (pop.z % 1000) : pop.z

  const startDrag = (e) => {
    if (e.target.closest('button') || e.target.closest('input, textarea, a')) return
    onFocus(pop.jid)
    dragRef.current = { mode: 'move', dx: e.clientX - pop.x, dy: e.clientY - pop.y, w: pop.w, h: pop.h }
    e.preventDefault()
  }

  const startResize = (e) => {
    e.preventDefault(); e.stopPropagation()
    onFocus(pop.jid)
    dragRef.current = { mode: 'resize', dx: e.clientX, dy: e.clientY, w: pop.w, h: pop.h }
  }

  useEffect(() => {
    const onMove = (e) => {
      const d = dragRef.current
      if (!d) return
      if (d.mode === 'move') {
        const maxX = Math.max(0, window.innerWidth - 120)
        const maxY = Math.max(36, window.innerHeight - 60)
        onPatch(pop.jid, {
          x: Math.min(Math.max(-pop.w + 140, e.clientX - d.dx), maxX),
          y: Math.min(Math.max(0, e.clientY - d.dy), maxY),
        })
      } else {
        onPatch(pop.jid, {
          w: Math.min(760, Math.max(300, d.w + (e.clientX - d.dx))),
          h: Math.min(window.innerHeight - 24, Math.max(320, d.h + (e.clientY - d.dy))),
        })
      }
    }
    const onUp = () => { dragRef.current = null }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [onPatch, pop.jid, pop.w])

  const subtitle = subtitleForChat(chat, presence)

  return (
    <div
      className={cx('popout', pop.pinned && 'pinned', pop.minimized && 'minimized')}
      style={{
        left: pop.x, top: pop.y, width: pop.w,
        height: pop.minimized ? 'auto' : pop.h,
        zIndex: z,
      }}
      onPointerDown={() => onFocus(pop.jid)}
    >
      <div className="popout-header" onPointerDown={startDrag} onDoubleClick={() => onPatch(pop.jid, { minimized: !pop.minimized })}>
        <Avatar jid={chat?.id} name={chat?.name} size={32} fetchPic={!demo && !!chat} />
        <div className="popout-title">
          <div className="popout-name">{chat?.name || pop.jid}</div>
          <div className={cx('popout-sub', (subtitle === 'typing…' || subtitle === 'recording voice…') && 'text-green')}>
            {subtitle}
          </div>
        </div>
        <div className="popout-actions">
          <button
            type="button"
            className={cx('icon-btn small', pop.pinned && 'active')}
            title={pop.pinned ? 'Pinned on top — click to unpin' : 'Pin this pop-out on top of everything'}
            onClick={(e) => { e.stopPropagation(); onTogglePin(pop.jid) }}
          >
            {pop.pinned ? <PinOff size={16} /> : <Pin size={16} />}
          </button>
          {onPiP && (
            <button
              type="button"
              className="icon-btn small"
              title="Pop out into a separate browser window (Picture-in-Picture)"
              onClick={(e) => { e.stopPropagation(); onPiP(pop.jid) }}
            >
              <PictureInPicture2 size={16} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn small"
            title="Open in main window"
            onClick={(e) => { e.stopPropagation(); onOpenMain?.(pop.jid) }}
          >
            <SquareArrowOutUpRight size={15} />
          </button>
          <button
            type="button"
            className="icon-btn small"
            title={pop.minimized ? 'Restore' : 'Minimise'}
            onClick={(e) => { e.stopPropagation(); onPatch(pop.jid, { minimized: !pop.minimized }) }}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            className="icon-btn small"
            title="Close pop-out"
            onClick={(e) => { e.stopPropagation(); onClose(pop.jid) }}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {!pop.minimized && chat ? (
        <ChatView
          chat={chat}
          messages={messages}
          presenceState={presence?.state || null}
          demo={demo}
          compact
          loadingOlder={loadingOlder}
          onSendText={onSendText}
          onSendMedia={onSendMedia}
          onLoadOlder={onLoadOlder}
          onPresence={onPresence}
          onMarkRead={onMarkRead}
          onOpenImage={onOpenImage}
          notify={notify}
        />
      ) : !pop.minimized ? (
        <div className="popout-loading">Loading chat…</div>
      ) : null}

      {!pop.minimized && <div className="popout-resize" onPointerDown={startResize} title="Drag to resize" />}
    </div>
  )
}

export { subtitleForChat }

export default function PopoutManager(props) {
  const { popouts, chatsById, messagesByJid, presenceByJid, loadingOlderMap } = props
  if (!popouts?.length) return null
  return (
    <>
      {popouts.map((pop) => (
        <PopoutWindow
          key={pop.jid}
          pop={pop}
          chat={chatsById?.[pop.jid]}
          messages={messagesByJid?.[pop.jid] || []}
          presence={presenceByJid?.[pop.jid]}
          loadingOlder={!!loadingOlderMap?.[pop.jid]}
          {...props}
        />
      ))}
    </>
  )
}

// Re-export header for the PiP window usage in App (keeps imports tidy)
export { ChatHeader }
