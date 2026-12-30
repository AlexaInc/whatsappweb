// Stub for Node-only modules that must not reach the browser bundle
// (fs, child_process, native wrtc, terminal QR, optional image libs...).
// Features touching these (calls media, file persistence) are disabled
// in browser mode; the rest of baileys-mod does not call them.
export default {}
export const RTCPeerConnection = undefined
export const RTCSessionDescription = undefined
export const RTCIceCandidate = undefined
export function createMocks() { return {} }
export const constants = {}
export const promises = {}
