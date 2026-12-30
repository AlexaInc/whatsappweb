# WhatsApp Web Clone

A personal WhatsApp Web client built with **React** and Node.js. The server
holds a persistent WhatsApp linked-device session using
[`@alexainc/baileys-mod`](https://github.com/AlexaInc/baileys-mod) (installed
from GitHub), and the browser UI talks to it over REST + WebSocket.

## Features

- **QR login** with automatic refresh, plus a phone **pairing-code** alternative
- **Chat list** — search, unread badges, pinned chats, typing indicators, profile pictures
- **Message list** — date separators, group sender names, quoted replies, reactions, edited/deleted states, delivery/read ticks
- **Composer** — send button, emoji picker, photo/video/document/audio attachments, in-browser **voice-note recording**, reply-by-hover
- **Pop-out chats pinned on top** — open any chat as a floating window: drag it anywhere, resize it, minimise it, keep several open. Pin a pop-out and it stays above everything else. Layout persists across reloads. A Picture-in-Picture pop-out window is also supported where available (Chrome/Edge)
- **Incoming call notifications** with accept/reject via the baileys-mod call APIs
- **Demo mode** — a simulated inbox (same data shape as the real server) so the UI can be explored without linking a device

## Quick start

Requirements: **Node.js >= 20**

```bash
git clone https://github.com/<owner>/<repo>.git
cd <repo>
npm install

# Production: build the client and serve everything from one port
npm run build
npm start            # http://localhost:3001

# Development (two terminals, hot reload)
npm run dev:server   # API/WebSocket + baileys on :3001
npm run dev:client   # Vite on :5173, proxies /api and /ws to :3001
```

Open the page and scan the QR code with your phone
(WhatsApp → **Settings → Linked devices → Link a device**). Chats, groups and
message history sync in, and the session persists in `./auth_info` so the QR
only needs to be scanned once. **Log out** from the rail avatar menu to unlink
the device and clear the session.

No phone handy? The login screen's demo-mode button loads a simulated inbox.

## How it works

```
Browser (React)  ── WebSocket events ──▶  Node server (Express)
                 ◀── REST actions ────       │
                                              │  @alexainc/baileys-mod
                                              ▼
                                    WhatsApp linked-device session
```

- The server creates the socket with `useMultiFileAuthState` +
  `makeCacheableSignalKeyStore` + `fetchLatestBaileysVersion`, and forwards
  `connection.update` QR codes to the browser instead of a terminal.
- It subscribes to the Baileys event map (`messaging-history.set`, `chats.*`,
  `contacts.*`, `messages.upsert/update/delete/reaction`, `presence.update`,
  `groups.*`, `call`), normalises everything into a small JSON shape, and
  pushes changes to connected clients in real time.
- Sending, media upload, presence, read receipts, history loading
  (`fetchMessageHistory`), avatars and group metadata are exposed as REST
  endpoints. Media is decrypted on the server (`downloadMediaMessage`) and
  served as bytes the browser can render/play.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | Server port |
| `LOG_LEVEL` | `info` | Log level (`fatal`, `error`, `warn`, `info`, `debug`) |
| `AUTH_DIR` | `./auth_info` | Session storage directory (contains the linked-device credentials — it is git-ignored) |
| `CORS_ORIGIN` | `*` | `Access-Control-Allow-Origin` for cross-origin API calls from a statically hosted UI |
| `WA_API_BASE_URL` | _(empty)_ | Repository variable used by the Pages workflow to point the static UI at a hosted server (see below) |

See `.env.example`.

## Pop-out chats

- Pop out a chat from the chat-list hover button, the header pop-out icon, or the header menu.
- Drag by the pop-out header, resize from the bottom-right grip, minimise with − (or double-click the header).
- **Pin on top** keeps the floating window above all other windows; unpin to return it to normal stacking.
- Every pop-out is a full chat: sending, media, voice notes, replies, typing presence and read receipts all work.
- The ▣ button inside a pop-out opens a separate operating-system-level pop-out window (Document Picture-in-Picture) where supported.
- Positions, sizes, pins and minimised state persist in `localStorage`.

Note there are two kinds of pin: pinning a **chat** (chat-list row) keeps it at
the top of the list, while pinning a **pop-out** keeps the floating window on top.

## Deploying the UI to GitHub Pages

`.github/workflows/deploy-pages.yml` builds the client and publishes it to
GitHub Pages on every push to `main`.

GitHub Pages serves static files only — and that is enough. When no API
server answers, the UI automatically runs baileys-mod fully in the browser:
`scripts/build-wa-bundle.mjs` bundles the client-side service
(`client/src/wa/`) into `wa-bundle.js`, which the app lazy-loads only when a
connection is needed. The WhatsApp session is stored in IndexedDB on the
device, so soft reloads stay logged in without any server. This is the
default for the Pages deployment (and for any static host).

Optionally, the workflow can instead point the UI at a separately hosted
server (server mode):

1. Host the server (`npm start`) anywhere reachable over HTTPS and note its
   base URL, e.g. `https://api.example.com`.
2. In the repository, go to **Settings → Secrets and variables → Actions →
   Variables** and add `WA_API_BASE_URL` set to that URL.
3. Re-run the workflow (or push to `main`). The value is baked into the build
   as `VITE_API_BASE_URL`; the server sends CORS headers for cross-origin use.

### Custom domain

- Set your domain in the `CNAME` files at the repository root and in
  `client/public/CNAME` (Vite copies the latter into the published site), or
  delete both files to use the default `<owner>.github.io/<repo>/` URL.
- Point DNS at GitHub Pages: a `CNAME` record `<subdomain>` → `<owner>.github.io`.
  DNS-only (unproxied) records let GitHub provision HTTPS encryption for the
  domain automatically.

Without `WA_API_BASE_URL`, the Pages deployment uses in-browser mode (no
server): scan the QR code, chat, send media — everything runs locally in
the tab, with the session kept in IndexedDB. Demo mode is also available
from the login screen.

## API

WebSocket `/ws` streams: `hello`, `connection`, `chats`, `chat`, `chatDelete`,
`contacts`, `messages`, `messageUpdate`, `messagesDelete`, `reaction`,
`presence`, `call`.

REST endpoints (JSON):

```
GET  /api/status                          connection state, QR, account, pairing code
GET  /api/chats                           chat-list summaries
GET  /api/chats/:jid/messages             ?limit=&beforeId=
POST /api/chats/:jid/history              {count} — fetch older history on demand
POST /api/send                            {jid, text, quotedId?}
POST /api/send-media                      {jid, kind, dataBase64, fileName?, mimetype?, caption?, ptt?} (max 25 MB)
POST /api/presence                        {jid, type} — composing|paused|recording|available|unavailable
POST /api/read                            {jid, ids[]}
GET  /api/media/:jid/:msgId               decrypted media bytes (Range supported, ?download=1)
GET  /api/avatar/:jid                     {url} profile picture
GET  /api/groups[/:jid]                   group metadata
POST /api/resolve                         {phone} → {jid, exists} (start a chat by number)
POST /api/pairing                         {phone} → pairing code
POST /api/logout                          unlink device and clear session
POST /api/connect                         restart connection (fresh QR)
POST /api/call/accept|reject|terminate    {callId, from, isVideo?}
```

## Project structure

```
server/
  index.js       Express REST API + WebSocket fan-out + static client serving
  whatsapp.js    baileys-mod manager: socket lifecycle, events, send/media/presence/history
  store.js       Normalisation of WAMessage/WAChat objects into client JSON
client/
  vite.config.js Dev server proxy for /api and /ws (plus relative production base)
  public/CNAME   Custom Pages domain (edit or remove for the default github.io URL)
  src/
    App.jsx        State hub: WebSocket events, optimistic sends, pop-outs, demo mode
    api.js         WebSocket client + REST helpers (optional VITE_API_BASE_URL)
    demo.js        Simulated inbox for demo mode (same JSON shape as the server)
    utils.js       Time formatting, link/mention splitting, file helpers
    components/
      ChatList.jsx       Sidebar and account rail
      ChatView.jsx       Message list + composer (shared by main pane, pop-outs, PiP)
      MessageBubble.jsx  All message kinds, ticks, reactions, media playback
      PopoutManager.jsx  Floating draggable/resizable/pinnable chat windows
      QrLogin.jsx        QR + pairing-code login screen
      Avatar.jsx         Profile picture with initials fallback
    wa/
      browser-service.js In-browser baileys service (same event shapes as server/whatsapp.js)
      idb-auth-state.js  IndexedDB-backed baileys auth state (session storage)
      stubs/             Browser replacements for ws, url, async_hooks and Node-only modules
scripts/
  build-wa-bundle.mjs    esbuild bundling of client/src/wa → client/public/wa-bundle.js
.github/workflows/deploy-pages.yml   Build and publish the UI to GitHub Pages
```

## Known limits

- One WhatsApp account per server process (`AUTH_DIR`); run separate
  instances with different `AUTH_DIR` values for multiple accounts.
- In-browser mode keeps the WhatsApp connection in the open tab; closing it
  disconnects (the IndexedDB session lets you reconnect without scanning a
  QR code again).
- Incoming call media is not played in the browser; signalling and
  accept/reject use the baileys-mod call APIs on the server.
- History depends on WhatsApp history sync; older messages load on demand
  when scrolling to the top of a chat.
- The API server does not implement its own authentication; deployment
  should be limited to trusted networks or placed behind authenticated
  reverse-proxy access.
