// Browser bundle entry (built separately by scripts/build-wa-bundle.mjs
// into client/public/wa-bundle.js and lazy-loaded by the app only when a
// connection is needed — the main UI bundle stays small and fast).
import { createBrowserWhatsApp, BrowserWhatsApp } from './browser-service.js'

export { createBrowserWhatsApp, BrowserWhatsApp }
export default { createBrowserWhatsApp, BrowserWhatsApp }
