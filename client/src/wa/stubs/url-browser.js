// Node's 'url' builtin → native WHATWG URL available in every browser.
// (The npm 'url' polyfill does not export the URL constructor baileys needs.)
export const URL = globalThis.URL
export const URLSearchParams = globalThis.URLSearchParams

export function parse(input, _parseQuery, _slashesDenoteHost) {
  try {
    return new URL(String(input))
  } catch {
    return null
  }
}

export function format(url) {
  if (url instanceof URL) return url.href
  if (url && typeof url === 'object' && url.href) return url.href
  return String(url)
}

export function resolve(from, to) {
  return new URL(String(to), String(from)).href
}

export default { URL, URLSearchParams, parse, format, resolve }
