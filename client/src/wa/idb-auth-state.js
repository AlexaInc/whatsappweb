// Browser auth state for baileys-mod: creds + Signal keys persisted in
// IndexedDB (the browser equivalent of useMultiFileAuthState on a server).
// The session lives entirely on this device/browser profile — nothing is
// sent to any server we operate.
//
// Values are deep-serialized with Buffers tagged as { __buf: <base64> } so
// keypairs/sessions survive the round trip through structured storage.

import { Buffer } from 'buffer'

const DB_NAME = 'waweb-auth-db'
const DB_VERSION = 1
const STORE = 'kv'

// One shared connection for the page lifetime. Opening/closing per
// operation is slow and — worse — lets concurrent writes (baileys fires
// creds.update without awaiting saveCreds) complete OUT OF ORDER, so a
// stale creds snapshot could overwrite the just-registered one and every
// reconnect after pairing would present dead credentials. All writes are
// funneled through a promise queue to land in call order.
let dbPromise = null
let writeChain = Promise.resolve()

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'k' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => { dbPromise = null; reject(req.error) }
      req.onblocked = () => { dbPromise = null; reject(new Error('IndexedDB blocked')) }
    })
  }
  return dbPromise
}

function enqueueWrite(task) {
  const run = writeChain.then(task)
  writeChain = run.catch(() => {})
  return run
}

async function idbGet(k) {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const rq = tx.objectStore(STORE).get(k)
    rq.onsuccess = () => resolve(rq.result ? rq.result.v : undefined)
    rq.onerror = () => reject(rq.error)
    tx.onerror = () => reject(tx.error)
  })
}

function idbRunWrite(mode) {
  return enqueueWrite(async () => {
    const db = await openDB()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE)[mode.op](mode.arg === undefined ? undefined : mode.arg)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  })
}

const idbPut = (k, v) => idbRunWrite({ op: 'put', arg: { k, v } })
const idbDel = (k) => idbRunWrite({ op: 'delete', arg: k })
const idbClear = () => idbRunWrite({ op: 'clear' })

// ---------------------------------------------------------------------------
// serialization (Buffer ⇄ base64-tagged plain objects)
// ---------------------------------------------------------------------------

export function serialize(value) {
  if (value == null || typeof value !== 'object') return value
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { __buf: Buffer.from(value).toString('base64') }
  }
  if (Array.isArray(value)) return value.map(serialize)
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = serialize(v)
  return out
}

export function deserialize(value) {
  if (value == null || typeof value !== 'object') return value
  if (typeof value.__buf === 'string' && Object.keys(value).length === 1) {
    return Buffer.from(value.__buf, 'base64')
  }
  if (Array.isArray(value)) return value.map(deserialize)
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = deserialize(v)
  return out
}

// ---------------------------------------------------------------------------
// baileys-compatible auth state backed by IndexedDB
// ---------------------------------------------------------------------------

export async function createBrowserAuthState({ initAuthCreds, makeCacheableSignalKeyStore, logger }) {
  const savedCreds = await idbGet('creds')
  let creds = savedCreds !== undefined ? deserialize(savedCreds) : initAuthCreds()

  const rawKeyStore = {
    async get(type, ids) {
      const out = {}
      for (const id of ids) {
        const v = await idbGet(`key:${type}.${id}`)
        if (v !== undefined) out[id] = deserialize(v)
      }
      return out
    },
    async set(data) {
      for (const type of Object.keys(data || {})) {
        for (const id of Object.keys(data[type])) {
          const key = `key:${type}.${id}`
          const val = data[type][id]
          if (val === undefined) await idbDel(key)
          else await idbPut(key, serialize(val))
        }
      }
    },
  }

  const keys = makeCacheableSignalKeyStore(rawKeyStore, logger)

  const saveCreds = async (updated) => {
    if (updated && typeof updated === 'object') creds = updated
    try {
      await idbPut('creds', serialize(creds))
    } catch {
      /* storage full/blocked — session simply won't persist */
    }
  }

  if (savedCreds === undefined) await saveCreds()

  return {
    creds,
    keys,
    saveCreds,
    clear: idbClear,
    // Was there a persisted session before this load? Drives the
    // first-login (minimal pairing socket) vs normal flow split.
    hadSavedCreds: savedCreds !== undefined,
    // Resolves once every queued write has landed — call before
    // re-reading creds for a restart (e.g. right after pairing).
    flushWrites: () => writeChain,
  }
}
