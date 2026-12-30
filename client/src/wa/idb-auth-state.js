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

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'k' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('IndexedDB blocked'))
  })
}

async function idbGet(k) {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const rq = tx.objectStore(STORE).get(k)
    rq.onsuccess = () => resolve(rq.result ? rq.result.v : undefined)
    rq.onerror = () => reject(rq.error)
    tx.oncomplete = () => db.close()
  })
}

async function idbPut(k, v) {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put({ k, v })
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })
}

async function idbDel(k) {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(k)
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })
}

async function idbClear() {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).clear()
    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })
}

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
  }
}
