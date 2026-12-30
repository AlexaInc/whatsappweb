// Demo dataset in exactly the JSON shape the server sends, so the full UI
// (chat list, pop-outs, pins, sending) works before you link a real device.

const now = () => Math.floor(Date.now() / 1000)
const ago = (sec) => now() - sec

const ME = '94771112233@s.whatsapp.net'
const NIMAL = '94771234567@s.whatsapp.net'
const AMMA = '94779876543@s.whatsapp.net'
const KASUN = '94765551234@s.whatsapp.net'
const SANDUNI = '94770001122@s.whatsapp.net'
const FAMILY = '120363407628540320@g.us'
const DEV = '120363429485478824@g.us'

const svgPhoto = (label, c1, c2) =>
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420">
       <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
         <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>
       </linearGradient></defs>
       <rect width="640" height="420" fill="url(#g)"/>
       <circle cx="480" cy="110" r="55" fill="#ffffff" opacity="0.75"/>
       <text x="320" y="225" font-family="Arial" font-size="34" fill="#ffffff" text-anchor="middle" font-weight="bold">${label}</text>
     </svg>`,
  )

let seq = 0
function msg(jid, over = {}) {
  seq += 1
  return {
    id: `DEMO${seq}`,
    jid,
    fromMe: false,
    participant: '',
    participantAlt: '',
    timestamp: ago(3600),
    kind: 'text',
    text: '',
    media: null,
    extra: {},
    quoted: null,
    edited: false,
    pushName: '',
    senderName: '',
    status: 4,
    reactions: [],
    starred: false,
    ...over,
  }
}

export function buildDemoData() {
  const m = {}

  m[NIMAL] = [
    msg(NIMAL, { text: 'Machan, did you finish the baileys-mod integration?', timestamp: ago(7200) }),
    msg(NIMAL, { fromMe: true, text: 'Yes! QR login, send button, message list — all working 😄', timestamp: ago(7000), status: 4 }),
    msg(NIMAL, {
      text: '', timestamp: ago(6900),
      quoted: { id: 'DEMO1', participant: NIMAL, text: 'Machan, did you finish the baileys-mod integration?', kind: 'text', caption: '' },
      kind: 'text',
    }),
    // fix the quoted one: give it its own text
    msg(NIMAL, { text: 'Nice! Try the pop-out button — pin a chat on top while you scroll the main list', timestamp: ago(6850) }),
    msg(NIMAL, {
      kind: 'image', timestamp: ago(6800),
      media: { kind: 'image', mimetype: 'image/jpeg', fileName: 'sigiriya.jpg', caption: 'Sigiriya sunrise 🌅', seconds: 0, width: 640, height: 420, fileLength: 0, isAnimated: false },
      extra: { demoUrl: svgPhoto('Sigiriya Sunrise', '#f59e0b', '#0ea5e9') },
      text: 'Sigiriya sunrise 🌅',
    }),
    msg(NIMAL, { fromMe: true, text: 'Wow 🔥', timestamp: ago(6700), status: 3 }),
    msg(NIMAL, { kind: 'sticker', text: '', timestamp: ago(6600), extra: { emoji: '🐼' }, media: { kind: 'sticker', mimetype: 'image/webp', fileName: '', caption: '', seconds: 0, width: 0, height: 0, fileLength: 0, isAnimated: false } }),
    msg(NIMAL, { text: 'That sticker 😂 ok call me when you deploy', timestamp: ago(6500) }),
  ]
  // give the quoted-reply message its text
  m[NIMAL][2].text = 'Will do — popping out this chat now 📌'

  m[AMMA] = [
    msg(AMMA, { text: 'Putta, did you eat?', timestamp: ago(200000), pushName: 'Amma' }),
    msg(AMMA, { fromMe: true, text: 'Yes amma, just had lunch 😊', timestamp: ago(199900), status: 4 }),
    msg(AMMA, { text: 'Good. Call when free ❤️', timestamp: ago(199800), pushName: 'Amma' }),
    msg(AMMA, { fromMe: true, text: 'Sure! Love you amma ❤️', timestamp: ago(199700), status: 4, reactions: [{ sender: AMMA, emoji: '❤️' }] }),
  ]

  m[KASUN] = [
    msg(KASUN, { text: 'Standup moved to 10:30 tomorrow', timestamp: ago(90000) }),
    msg(KASUN, { fromMe: true, text: 'Noted 👍', timestamp: ago(89900), status: 4 }),
    msg(KASUN, {
      kind: 'document', timestamp: ago(89800), text: 'Q3-plan.pdf',
      media: { kind: 'document', mimetype: 'application/pdf', fileName: 'Q3-plan.pdf', caption: '', seconds: 0, width: 0, height: 0, fileLength: 248000, isAnimated: false },
    }),
    msg(KASUN, { text: 'Please review the doc before the meeting 🙏', timestamp: ago(89700) }),
  ]

  m[FAMILY] = [
    msg(FAMILY, { text: 'Sunday trip plan is ON 🏖️', timestamp: ago(300000), participant: NIMAL, senderName: 'Nimal Perera' }),
    msg(FAMILY, { text: 'I will bring the cooler box!', timestamp: ago(299900), participant: AMMA, senderName: 'Amma' }),
    msg(FAMILY, { fromMe: true, text: 'I am driving. Leave by 7 AM sharp 🚗', timestamp: ago(299800), status: 4 }),
    msg(FAMILY, { text: 'Beach + BBQ, best combo 🌊🍖', timestamp: ago(299700), participant: SANDUNI, senderName: 'Sanduni', reactions: [{ sender: ME, emoji: '🔥' }] }),
    msg(FAMILY, { text: 'Who is bringing the cricket bat? 🏏', timestamp: ago(299600), participant: NIMAL, senderName: 'Nimal Perera' }),
  ]

  m[DEV] = [
    msg(DEV, { text: 'baileys-mod v7.3.2 just dropped 🚀', timestamp: ago(5000), participant: KASUN, senderName: 'Kasun' }),
    msg(DEV, { fromMe: true, text: 'Already testing it — sendMessage + store.bind work great', timestamp: ago(4900), status: 4 }),
    msg(DEV, {
      text: 'Check this out', timestamp: ago(4800), participant: KASUN, senderName: 'Kasun',
      kind: 'poll', extra: { name: 'Which UI first?', options: ['Pop-out chats', 'Calls', 'Status viewer'], selectableCount: 1 },
    }),
    msg(DEV, { text: 'Pop-outs first, obviously 📌', timestamp: ago(4700), participant: SANDUNI, senderName: 'Sanduni' }),
    msg(DEV, { fromMe: true, text: 'Agreed 😄 pinning this chat on top now', timestamp: ago(4600), status: 3 }),
  ]

  m[SANDUNI] = [
    msg(SANDUNI, { text: 'Your pop-out implementation idea is genius btw', timestamp: ago(1200) }),
    msg(SANDUNI, { text: 'Floating mini-chats pinned on top = productivity hack', timestamp: ago(1100) }),
  ]

  const chats = [
    {
      id: NIMAL, name: 'Nimal Perera', isGroup: false, isLid: false,
      unreadCount: 2, pinned: true, archived: false, muteEndTime: 0, timestamp: ago(6500),
      lastMessage: { id: 'DEMO8', kind: 'text', text: 'That sticker 😂 ok call me when you deploy', fromMe: false, senderName: '', participant: '', timestamp: ago(6500), status: 4 },
    },
    {
      id: SANDUNI, name: 'Sanduni', isGroup: false, isLid: false,
      unreadCount: 1, pinned: false, archived: false, muteEndTime: 0, timestamp: ago(1100),
      lastMessage: { id: 'S2', kind: 'text', text: 'Floating mini-chats pinned on top = productivity hack', fromMe: false, senderName: '', participant: '', timestamp: ago(1100), status: 4 },
    },
    {
      id: DEV, name: 'Dev Squad 👨‍💻', isGroup: true, isLid: false,
      unreadCount: 0, pinned: false, archived: false, muteEndTime: 0, timestamp: ago(4600),
      lastMessage: { id: 'D5', kind: 'text', text: 'Agreed 😄 pinning this chat on top now', fromMe: true, senderName: '', participant: '', timestamp: ago(4600), status: 3 },
    },
    {
      id: KASUN, name: 'Work — Kasun', isGroup: false, isLid: false,
      unreadCount: 0, pinned: false, archived: false, muteEndTime: 0, timestamp: ago(89700),
      lastMessage: { id: 'K4', kind: 'text', text: 'Please review the doc before the meeting 🙏', fromMe: false, senderName: '', participant: '', timestamp: ago(89700), status: 4 },
    },
    {
      id: FAMILY, name: 'Weekend Trip 🏖️', isGroup: true, isLid: false,
      unreadCount: 5, pinned: false, archived: false, muteEndTime: 0, timestamp: ago(299600),
      lastMessage: { id: 'F5', kind: 'text', text: 'Who is bringing the cricket bat? 🏏', fromMe: false, senderName: 'Nimal Perera', participant: NIMAL, timestamp: ago(299600), status: 4 },
    },
    {
      id: AMMA, name: 'Amma ❤️', isGroup: false, isLid: false,
      unreadCount: 0, pinned: false, archived: false, muteEndTime: 0, timestamp: ago(199700),
      lastMessage: { id: 'A4', kind: 'text', text: 'Sure! Love you amma ❤️', fromMe: true, senderName: '', participant: '', timestamp: ago(199700), status: 4 },
    },
  ]

  return {
    me: { id: ME, phone: '94771112233', name: 'You (Demo)', lid: null },
    chats,
    messagesByJid: m,
    replies: [
      'Haha true 😄',
      'Got it! 👍',
      'Nice — try popping this chat out and pinning it 📌',
      'Let me check and reply in a bit',
      '🔥🔥🔥',
    ],
  }
}
