import { useEffect, useState } from 'react'
import { getAvatarUrl } from '../api'
import { colorFor, initials, isGroupJid, cx } from '../utils'

/**
 * Circular avatar: profile picture from the server when available,
 * otherwise a coloured initials disc (like WhatsApp's fallback).
 */
export default function Avatar({ jid, name, size = 40, fetchPic = true, className = '' }) {
  const [url, setUrl] = useState(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!fetchPic || !jid) return undefined
    let alive = true
    getAvatarUrl(jid).then((u) => { if (alive) setUrl(u) }).catch(() => {})
    return () => { alive = false }
  }, [jid, fetchPic])

  if (url && !failed) {
    return (
      <img
        className={cx('avatar-img', className)}
        src={url}
        alt={name || ''}
        width={size}
        height={size}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    )
  }

  return (
    <div
      className={cx('avatar-fallback', className)}
      style={{ width: size, height: size, background: colorFor(jid || name), fontSize: Math.max(11, size * 0.36) }}
      title={name || jid || ''}
    >
      {isGroupJid(jid) && !name ? '👥' : initials(name || jid)}
    </div>
  )
}
