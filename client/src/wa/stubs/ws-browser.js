// Minimal 'ws'-package compatible wrapper around the native browser
// WebSocket, for bundling baileys-mod for the browser. baileys uses
// EventEmitter-style .on('open'|'message'|'close'|'error'|'pong'), .send(),
// .ping(), .close(), .readyState, .binaryType and static OPEN/CLOSED.
import { EventEmitter } from 'events'

// Named constants baileys destructures from require('ws')
export const CONNECTING = 0
export const OPEN = 1
export const CLOSING = 2
export const CLOSED = 3

export class WebSocket extends EventEmitter {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3

  constructor(url, _protocols, _opts) {
    super()
    this.binaryType = 'arraybuffer'
    const native = new window.WebSocket(url)
    this._native = native
    native.binaryType = this.binaryType
    native.onopen = () => {
      this.readyState = 1
      this.emit('open')
    }
    native.onmessage = (ev) => {
      const data = ev.data instanceof ArrayBuffer
        ? Buffer.from(new Uint8Array(ev.data))
        : ev.data
      this.emit('message', data, false)
    }
    native.onerror = (ev) => this.emit('error', ev?.error || new Error('WebSocket error'))
    native.onclose = (ev) => {
      this.readyState = 3
      this.emit('close', ev?.code, ev?.reason || '')
    }
  }

  get readyState() { return this._native?.readyState ?? 3 }
  set readyState(_v) { /* native socket owns state */ }

  send(data, cb) {
    // baileys promisifies send(data, cb) and waits for cb — always invoke it
    try {
      if (this._native?.readyState === 1) {
        this._native.send(data)
        cb?.()
      } else {
        cb?.(new Error('WebSocket is not open'))
      }
    } catch (err) {
      cb?.(err)
    }
  }

  ping() { this.emit('pong') }
  pong() {}

  close(code, reason) {
    try { this._native?.close(code, reason) } catch {}
  }

  terminate() {
    try { this._native?.close() } catch {}
  }

  isOpen() { return this._native?.readyState === 1 }
  isClosed() { return this._native?.readyState === 3 || this._native?.readyState === 2 }
}

export default WebSocket
