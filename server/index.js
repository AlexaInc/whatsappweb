'use strict'

/**
 * HTTP + WebSocket bridge between the React client and baileys-mod.
 *
 *  WS  /ws                        realtime events (qr, connection, chats, messages, …)
 *  GET /api/status
 *  GET /api/chats
 *  GET /api/chats/:jid/messages?limit=&beforeId=
 *  POST /api/chats/:jid/history   ask WhatsApp for older messages
 *  POST /api/send                 { jid, text, quotedId?, participant? }
 *  POST /api/send-media           { jid, kind, dataBase64, fileName?, mimetype?, caption?, ptt? }
 *  POST /api/presence             { jid, type }     composing|paused|recording|available|unavailable
 *  POST /api/read                 { jid, ids[] }
 *  GET  /api/media/:jid/:msgId    decrypted media bytes (Range supported) · ?download=1
 *  GET  /api/avatar/:jid          { url } profile picture
 *  GET  /api/groups · GET /api/groups/:jid
 *  POST /api/resolve              { phone } → jid (new chat)
 *  POST /api/pairing              { phone } → pairing code (alternative to QR)
 *  POST /api/logout               unlink this device + wipe session
 *  POST /api/call/accept|reject|terminate { callId, from, isVideo? }
 *
 * In production (npm start) this server also serves client/dist.
 * In dev, Vite (client/vite.config.js) proxies /api and /ws here.
 */

const fs = require('fs')
const path = require('path')
const http = require('http')
const express = require('express')
const { WebSocketServer } = require('ws')

const { WhatsAppManager } = require('./whatsapp')
const { normalizeJid } = require('./store')

const PORT = +(process.env.PORT || 3001)
const MAX_MEDIA_BYTES = 25 * 1024 * 1024

const app = express()
app.use(express.json({ limit: '32mb' }))

// CORS so the statically-hosted UI (e.g. GitHub Pages at
// waweb.alexa.dpdns.org) can call this server when it is hosted on a
// different origin. Override with CORS_ORIGIN=https://your.pages.domain
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

// ---------------------------------------------------------------------------
// WebSocket fan-out
// ---------------------------------------------------------------------------

const clients = new Set()
function broadcast(obj) {
  const payload = JSON.stringify(obj)
  for (const ws of clients) {
    if (ws.readyState === 1) {
      try { ws.send(payload) } catch {}
    }
  }
}

const wa = new WhatsAppManager(broadcast)

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function fail(res, err) {
  const status = err.status || 500
  if (status >= 500) console.error('[api]', err)
  res.status(status).json({ error: err.message || String(err) })
}

const paramJid = (req) => normalizeJid(decodeURIComponent(req.params.jid || ''))

// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------

app.get('/api/status', (req, res) => {
  res.json(wa.getStatus())
})

app.get('/api/chats', (req, res) => {
  try { res.json({ chats: wa.getChats() }) } catch (err) { fail(res, err) }
})

app.get('/api/chats/:jid/messages', (req, res) => {
  try {
    const messages = wa.getMessages(paramJid(req), {
      limit: +(req.query.limit || 50),
      beforeId: req.query.beforeId || undefined,
      beforeTs: req.query.beforeTs ? +req.query.beforeTs : undefined,
    })
    res.json({ messages })
  } catch (err) { fail(res, err) }
})

app.post('/api/chats/:jid/history', async (req, res) => {
  try {
    const { messages, fetched } = await wa.loadOlderHistory(paramJid(req), +(req.body?.count || 50))
    res.json({ messages, fetched })
  } catch (err) { fail(res, err) }
})

app.post('/api/send', async (req, res) => {
  try {
    const { jid, text, quotedId } = req.body || {}
    if (!jid) return res.status(400).json({ error: 'jid is required' })
    if (!text || !String(text).trim()) return res.status(400).json({ error: 'text is required' })
    const message = await wa.sendText(jid, String(text), quotedId ? { id: quotedId } : null)
    res.json({ message })
  } catch (err) { fail(res, err) }
})

app.post('/api/send-media', async (req, res) => {
  try {
    const { jid, kind, dataBase64, fileName, mimetype, caption, ptt } = req.body || {}
    if (!jid || !kind || !dataBase64) {
      return res.status(400).json({ error: 'jid, kind and dataBase64 are required' })
    }
    const buffer = Buffer.from(String(dataBase64), 'base64')
    if (!buffer.length) return res.status(400).json({ error: 'empty upload' })
    if (buffer.length > MAX_MEDIA_BYTES) {
      return res.status(413).json({ error: `file too large (max ${MAX_MEDIA_BYTES / 1024 / 1024} MB)` })
    }
    const message = await wa.sendMedia(jid, { kind, buffer, fileName, mimetype, caption, ptt })
    res.json({ message })
  } catch (err) { fail(res, err) }
})

app.post('/api/presence', async (req, res) => {
  try {
    const { jid, type } = req.body || {}
    if (!jid || !type) return res.status(400).json({ error: 'jid and type are required' })
    await wa.setPresence(jid, type)
    res.json({ ok: true })
  } catch (err) { fail(res, err) }
})

app.post('/api/chats/:jid/subscribe', async (req, res) => {
  try {
    await wa.subscribePresence(paramJid(req))
    res.json({ ok: true })
  } catch (err) { fail(res, err) }
})

app.post('/api/read', async (req, res) => {
  try {
    const { jid, ids } = req.body || {}
    if (!jid || !Array.isArray(ids) || !ids.length) return res.json({ ok: true })
    await wa.markRead(jid, ids)
    res.json({ ok: true })
  } catch (err) { fail(res, err) }
})

app.get('/api/media/:jid/:msgId', async (req, res) => {
  try {
    const entry = await wa.downloadMedia(paramJid(req), req.params.msgId)
    const { buf, size, mime } = entry
    const range = req.headers.range
    res.setHeader('Content-Type', mime || 'application/octet-stream')
    res.setHeader('Accept-Ranges', 'bytes')
    if (req.query.download && entry.fileName) {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(entry.fileName)}"`)
    }
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0
        const end = m[2] ? parseInt(m[2], 10) : size - 1
        if (start > end || start >= size) {
          res.setHeader('Content-Range', `bytes */${size}`)
          return res.status(416).end()
        }
        res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
        res.setHeader('Content-Length', String(end - start + 1))
        return res.status(206).end(buf.subarray(start, end + 1))
      }
    }
    res.setHeader('Content-Length', String(size))
    res.end(buf)
  } catch (err) { fail(res, err) }
})

app.get('/api/avatar/:jid', async (req, res) => {
  try {
    const url = await wa.getAvatarUrl(paramJid(req))
    res.json({ url: url || null })
  } catch (err) { res.json({ url: null }) }
})

app.get('/api/groups', async (req, res) => {
  try { res.json({ groups: await wa.getGroups() }) } catch (err) { fail(res, err) }
})

app.get('/api/groups/:jid', async (req, res) => {
  try { res.json({ group: await wa.getGroup(paramJid(req)) }) } catch (err) { fail(res, err) }
})

app.post('/api/resolve', async (req, res) => {
  try { res.json(await wa.resolvePhone(req.body?.phone)) } catch (err) { fail(res, err) }
})

app.post('/api/pairing', async (req, res) => {
  try { res.json({ code: await wa.requestPairing(req.body?.phone) }) } catch (err) { fail(res, err) }
})

app.post('/api/connect', (req, res) => {
  wa.reconnectNow()
  res.json({ ok: true })
})

app.post('/api/logout', async (req, res) => {
  try {
    res.json({ ok: true })
    await wa.logout()
  } catch (err) { fail(res, err) }
})

app.post('/api/call/accept', async (req, res) => {
  try { res.json({ ok: true, result: await wa.acceptCall(req.body.callId, req.body.from, req.body.isVideo) }) }
  catch (err) { fail(res, err) }
})
app.post('/api/call/reject', async (req, res) => {
  try { await wa.rejectCall(req.body.callId, req.body.from); res.json({ ok: true }) }
  catch (err) { fail(res, err) }
})
app.post('/api/call/terminate', async (req, res) => {
  try { await wa.terminateCall(req.body.callId, req.body.from); res.json({ ok: true }) }
  catch (err) { fail(res, err) }
})

// ---------------------------------------------------------------------------
// static client (production) + SPA fallback
// ---------------------------------------------------------------------------

const distDir = path.join(__dirname, '..', 'client', 'dist')
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir))
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next()
    res.sendFile(path.join(distDir, 'index.html'))
  })
} else {
  app.get('/', (req, res) => {
    res.type('text/plain').send(
      'API server running. Run `npm run build` (production) or `npm run dev:client` (Vite dev) for the UI.',
    )
  })
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

const server = http.createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })

wss.on('connection', (ws) => {
  clients.add(ws)
  try {
    ws.send(JSON.stringify({
      type: 'hello',
      status: wa.getStatus(),
      chats: wa.getChats(),
    }))
  } catch {}
  const ping = setInterval(() => { if (ws.readyState === 1) try { ws.ping() } catch {} }, 25000)
  ws.on('close', () => { clearInterval(ping); clients.delete(ws) })
  ws.on('error', () => { clearInterval(ping); clients.delete(ws) })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[whatsappweb] server listening on http://0.0.0.0:${PORT}`)
  wa.connect()
})

process.on('SIGINT', async () => {
  await wa.stop()
  process.exit(0)
})
process.on('SIGTERM', async () => {
  await wa.stop()
  process.exit(0)
})
