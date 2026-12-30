import { useState } from 'react'
import { KeyRound, Loader2, QrCode, RefreshCw, Sparkles } from 'lucide-react'
import { cx } from '../utils'

/**
 * WhatsApp Web login screen: QR scan (primary, fed live from baileys-mod's
 * connection.update events) with a phone-pairing-code alternative tab.
 */
export default function QrLogin({ status, backendDown = false, demo, onDemo, onPairing, onReconnect, onResetSession }) {
  const [tab, setTab] = useState('qr')
  const [phone, setPhone] = useState('')
  const [pairCode, setPairCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const connection = status?.connection || 'connecting'
  const loggedOut = connection === 'loggedOut'

  const doPairing = async () => {
    setBusy(true); setError('')
    try {
      const code = await onPairing(phone)
      setPairCode(code)
    } catch (e) {
      setError(e.message || 'Could not request a pairing code')
    } finally {
      setBusy(false)
    }
  }

  const formattedPair = pairCode && pairCode.length > 4
    ? `${pairCode.slice(0, 4)}-${pairCode.slice(4)}`
    : pairCode

  return (
    <div className="qr-screen">
      <div className="qr-topband" />
      <div className="qr-card">
        <div className="qr-info">
          <h1>Link this browser as a WhatsApp device</h1>
          <ol>
            <li>Open WhatsApp on your phone</li>
            <li>Tap <b>Menu</b> or <b>Settings</b> → <b>Linked devices</b></li>
            <li>Tap <b>Link a device</b> and scan this QR code</li>
          </ol>
          <p className="qr-note">
            The connection is handled by <code>@alexainc/baileys-mod</code> running right here
            in your browser (no server needed) — exactly like the alexa-v3 bot’s login,
            except the QR is rendered on this page.
          </p>

          {backendDown && (
            <div className="form-error" style={{ marginTop: 14 }}>
              ⚠️ WhatsApp couldn't start in this browser. Hard-refresh the page
              (Ctrl+Shift+R), try the session reset below, or open <b>demo mode</b>.
              (A <code>/api/status 404</code> in the console is expected on static
              hosting — it's just the unused-server probe.)
            </div>
          )}

          <div className="qr-tabs">
            <button type="button" className={cx(tab === 'qr' && 'active')} onClick={() => setTab('qr')}>
              <QrCode size={16} /> QR code
            </button>
            <button type="button" className={cx(tab === 'pair' && 'active')} onClick={() => setTab('pair')}>
              <KeyRound size={16} /> Phone number
            </button>
          </div>

          {tab === 'pair' ? (
            <div className="pair-panel">
              {pairCode || status?.pairingCode ? (
                <>
                  <div className="pair-code">{formattedPair || status.pairingCode}</div>
                  <p className="muted">
                    On your phone: <b>Linked devices → Link a device → Link with phone number</b>,
                    then enter this code.
                  </p>
                </>
              ) : (
                <>
                  <label className="field-label" htmlFor="pair-phone">Phone number (international, no +)</label>
                  <input
                    id="pair-phone"
                    className="text-input"
                    placeholder="94771234567"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    inputMode="tel"
                  />
                  <button type="button" className="primary-btn" disabled={busy || phone.replace(/\D/g, '').length < 7} onClick={doPairing}>
                    {busy ? <Loader2 size={16} className="spin" /> : null} Get pairing code
                  </button>
                </>
              )}
              {error && <div className="form-error">{error}</div>}
            </div>
          ) : (
            <p className="muted small">
              The QR refreshes automatically every ~20 seconds until you scan it.
            </p>
          )}

          <button type="button" className="demo-btn" onClick={onDemo}>
            <Sparkles size={16} /> Explore demo mode first (no phone needed)
          </button>
          {onResetSession && (
            <button type="button" className="demo-btn" onClick={onResetSession}>
              Trouble logging in? Reset saved WhatsApp session
            </button>
          )}
          {loggedOut && (
            <button type="button" className="demo-btn" onClick={onReconnect}>
              <RefreshCw size={16} /> Show a new QR code
            </button>
          )}
        </div>

        <div className="qr-box">
          {status?.qrDataUrl && tab === 'qr' ? (
            <img className="qr-image" src={status.qrDataUrl} alt="WhatsApp QR code — scan with your phone" />
          ) : loggedOut ? (
            <div className="qr-placeholder">
              <p>⏰ This device was logged out.</p>
              <p className="muted">Click “Show a new QR code” to link again.</p>
            </div>
          ) : (
            <div className="qr-placeholder">
              <Loader2 size={34} className="spin" />
              <p>Waiting for the server to start WhatsApp…</p>
              {status?.lastError && <p className="muted small">Last error: {status.lastError}</p>}
            </div>
          )}
          <div className="qr-powered">powered by baileys-mod · {demo ? 'demo' : connection}</div>
        </div>
      </div>
    </div>
  )
}
