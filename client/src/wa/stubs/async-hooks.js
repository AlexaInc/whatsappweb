// Minimal AsyncLocalStorage for the browser: baileys uses it only to
// batch signal-store transactions. Without a real async context tracker
// every call simply runs outside a transaction, which its code handles.
export class AsyncLocalStorage {
  run(_store, callback, ...args) {
    return callback(...args)
  }
  getStore() {
    return undefined
  }
  enterWith() {}
  exit(callback, ...args) {
    return callback(...args)
  }
  disable() {}
  static snapshot() {
    return (callback, ...args) => callback(...args)
  }
}

export default { AsyncLocalStorage }
