// Bundles the in-browser baileys client (client/src/wa/entry.js) into
// client/public/wa-bundle.js — a single lazy-loaded ESM file the Pages /
// static deployment serves alongside the UI. Uses esbuild (fast, low
// memory) with Node polyfills + stubs for native-only modules:
//   - ws            -> browser WebSocket wrapper (stubs/ws-browser.js)
//   - url           -> native WHATWG URL (stubs/url-browser.js)
//   - async_hooks   -> minimal AsyncLocalStorage (stubs/async-hooks.js)
//   - crypto/stream/zlib/path/events/util/buffer/assert/http(s) -> polyfills
//   - fs, child_process, @roamhq/wrtc, audio/image helpers -> empty stubs
//     (their features — call media, file auth state — are not used in-browser;
//      the session lives in IndexedDB instead)

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stub = (name) => path.join(root, 'client/src/wa/stubs', name)

await esbuild.build({
  entryPoints: [path.join(root, 'client/src/wa/entry.js')],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  minify: true,
  outfile: path.join(root, 'client/public/wa-bundle.js'),
  define: { global: 'globalThis' },
  inject: [stub('inject.js')],
  alias: {
    ws: stub('ws-browser.js'),
    url: stub('url-browser.js'),
    async_hooks: stub('async-hooks.js'),
    crypto: 'crypto-browserify',
    stream: 'stream-browserify',
    zlib: 'browserify-zlib',
    path: 'path-browserify',
    events: 'events',
    util: 'util',
    buffer: 'buffer',
    assert: 'assert',
    http: 'stream-http',
    https: 'stream-http',
    fs: stub('empty.js'),
    'fs/promises': stub('empty.js'),
    os: stub('empty.js'),
    child_process: stub('empty.js'),
    readline: stub('empty.js'),
    'qrcode-terminal': stub('empty.js'),
    'audio-decode': stub('empty.js'),
    lamejs: stub('empty.js'),
    'music-metadata': stub('empty.js'),
    'unfurl.js': stub('empty.js'),
    sharp: stub('empty.js'),
    jimp: stub('empty.js'),
    '@roamhq/wrtc': stub('empty.js'),
  },
  logLevel: 'warning',
})

console.log('[wa-bundle] built client/public/wa-bundle.js')
