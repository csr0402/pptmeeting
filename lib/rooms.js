// 會議室：建立、加入、權限、簡報狀態同步（規格書第 7 節）。狀態只存在記憶體，伺服器重開就沒了。
import crypto from 'node:crypto';
import { Server } from 'socket.io';

export const MAX_PEERS = 4; // 規格書：2～4 人
const EMPTY_ROOM_MS = 10 * 60_000; // 沒人的會議保留多久（講者重新整理、斷線還回得來）
const MAX_INK_POINTS = 200_000;
const MAX_CHAT = 200;      // 聊天記錄保留幾則（後加入的人看得到）
const MAX_WAITING = 10;   // 等候室最多幾人
export const REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉'];

const rooms = new Map();

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const in01 = (v) => num(v) && v >= 0 && v <= 1;

export const getRoom = (id) => rooms.get(id);

export function isHost(room, token) {
  const a = Buffer.from(String(token ?? '')), b = Buffer.from(room.hostToken);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 誰能控制簡報：有主講者時只有主講者，否則是主持人 */
export const canControl = (room, socket) => (room.presenter ? room.presenter === socket.id : socket.data.host === true);

export function createRoom(deck = null) {
  const room = {
    id: crypto.randomBytes(5).toString('hex'),
    hostToken: crypto.randomBytes(16).toString('hex'),
    peers: new Map(), // socket.id → { peerId, name, host }
    presenter: null,  // 主持人指定的主講者 peerId；null = 主持人自己操控
    chat: [],         // [{ peerId, name, text, at }]
    screen: null,     // 正在分享螢幕的 peerId（同時只有一個人）
    waiting: new Map(), // 等候室：socket.id → { id, name }
    admitted: new Set(), // 主持人允許過的通行碼：斷線重連、重新整理不必再等
  };
  resetDeck(room, deck);
  rooms.set(room.id, room);
  expireIfEmpty(room);
  return room;
}

function resetDeck(room, deck) {
  Object.assign(room, { deckId: deck?.deckId ?? null, pageCount: deck?.pageCount ?? 0, page: 1, video: null, black: false });
  clearInk(room);
}

function clearInk(room) {
  room.ink = {}; // 頁碼 → [{ pts: [[x, y], ...], tool? }]
  room.inkPoints = 0;
}

function expireIfEmpty(room) {
  clearTimeout(room.timer);
  if (!room.peers.size) room.timer = setTimeout(() => rooms.delete(room.id), EMPTY_ROOM_MS).unref();
}

/** 影片播放中時，把記錄的時間推算到現在 */
function videoNow({ video }) {
  if (!video) return null;
  const { at, ...v } = video;
  return v.playing ? { ...v, time: v.time + (Date.now() - at) / 1000 } : v;
}

export function attachRooms(httpServer, { iceServers = [] } = {}) {
  const io = new Server(httpServer);

  function leave(socket) {
    const room = rooms.get(socket.data.roomId);
    const peer = room?.peers.get(socket.id);
    if (!peer) return;
    const controlling = canControl(room, socket);
    room.peers.delete(socket.id);
    socket.leave(room.id);
    io.to(room.id).emit('peer-left', peer);
    if (room.presenter === socket.id) { // 主講者離線：操控權回到主持人
      room.presenter = null;
      io.to(room.id).emit('presenter', { peerId: null });
    }
    if (room.screen === socket.id) {
      room.screen = null;
      io.to(room.id).emit('screen', { peerId: null });
    }
    if (controlling && room.video?.playing) { // 操控的人離線：影片先暫停
      room.video = { ...videoNow(room), playing: false, at: Date.now() };
      io.to(room.id).emit('video-state', videoNow(room));
    }
    expireIfEmpty(room);
  }

  const lobby = (room) => `${room.id}:lobby`; // 等候中的人所在的 socket.io 房間（結束會議時一起通知）
  const isFull = (room) => [...room.peers.values()].filter((p) => !p.host).length >= MAX_PEERS - 1; // 永遠留一個位子給講者

  /** 等候名單有變：告訴主持人 */
  function sendWaiting(room) {
    const host = [...room.peers.values()].find((p) => p.host);
    if (host) io.to(host.peerId).emit('waiting', [...room.waiting.values()]);
  }

  function leaveLobby(socket) {
    const room = rooms.get(socket.data.waitingIn);
    socket.data.waitingIn = undefined;
    if (!room?.waiting.delete(socket.id)) return;
    socket.leave(lobby(room));
    sendWaiting(room);
  }

  /** 正式進入會議 */
  function enterRoom(socket, room, name, host) {
    const peer = { peerId: socket.id, name, host, cam: false, mic: false, portrait: null, hand: false };
    socket.data.roomId = room.id;
    socket.data.host = host;
    clearTimeout(room.timer);
    socket.to(room.id).emit('peer-joined', peer);
    socket.emit('room-state', {
      peers: [...room.peers.values()], deckId: room.deckId, pageCount: room.pageCount, page: room.page,
      video: videoNow(room), black: room.black, ink: room.ink, presenter: room.presenter, chat: room.chat, screen: room.screen,
      waiting: host ? [...room.waiting.values()] : [], iceServers,
    });
    room.peers.set(socket.id, peer);
    socket.join(room.id);
  }

  io.on('connection', (socket) => {
    // 加入：主持人直接進；與會者有通行碼（之前被允許過）直接進，否則進等候室等主持人允許
    socket.on('join', (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const room = rooms.get(String(msg?.roomId));
      if (!room) return reply({ error: '會議不存在或已結束' });
      if (socket.data.roomId || socket.data.waitingIn) return reply({ error: '已經在會議中' });
      const host = msg.hostToken != null;
      if (host && !isHost(room, msg.hostToken)) return reply({ error: '講者身分驗證失敗' });
      const name = String(msg.name ?? '').trim().slice(0, 20);
      if (!name) return reply({ error: '請輸入名稱' });

      if (host) { // 講者重新整理或換分頁：新的連線取代舊的
        for (const p of room.peers.values()) {
          const old = p.host && io.sockets.sockets.get(p.peerId);
          if (old) { leave(old); old.emit('replaced'); old.disconnect(); }
        }
      } else if (isFull(room)) {
        return reply({ error: `會議已滿（最多 ${MAX_PEERS} 人）` });
      } else if (!room.admitted.has(msg.guestToken)) {
        if (room.waiting.size >= MAX_WAITING) return reply({ error: '等候的人太多，請稍後再試' });
        room.waiting.set(socket.id, { id: socket.id, name });
        socket.data.waitingIn = room.id;
        socket.data.name = name;
        socket.join(lobby(room));
        sendWaiting(room);
        return reply({ waiting: true });
      }
      socket.data.guestToken = host ? undefined : msg.guestToken;
      enterRoom(socket, room, name, host);
      reply({ ok: true });
    });

    // 主持人允許／拒絕等候中的人
    socket.on('admit', (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const room = rooms.get(socket.data.roomId);
      if (!room?.peers.has(socket.id) || !socket.data.host) return reply({ error: '只有主持人可以這樣做' });
      const guest = room.waiting.has(msg?.id) && io.sockets.sockets.get(msg.id);
      if (!guest) return reply({ error: '對方已經離開等候室' });
      if (msg.allow === true && isFull(room)) return reply({ error: `會議已滿（最多 ${MAX_PEERS} 人）` });
      leaveLobby(guest);
      if (msg.allow !== true) {
        guest.emit('join-denied');
        guest.disconnect(true);
        return reply({ ok: true });
      }
      const guestToken = crypto.randomBytes(16).toString('hex');
      room.admitted.add(guestToken);
      guest.data.guestToken = guestToken;
      guest.emit('admitted', { guestToken });
      enterRoom(guest, room, guest.data.name, false);
      reply({ ok: true });
    });

    // WebRTC 連線資訊：只轉給同一個會議裡的人
    socket.on('signal', (msg) => {
      const peers = rooms.get(socket.data.roomId)?.peers;
      if (!peers?.has(socket.id) || !peers.has(msg?.to) || (!msg.sdp && !msg.candidate)) return;
      io.to(msg.to).emit('signal', { from: socket.id, sdp: msg.sdp, candidate: msg.candidate });
    });
    socket.on('media-state', (msg) => {
      const room = rooms.get(socket.data.roomId);
      const peer = room?.peers.get(socket.id);
      if (!peer) return;
      const p = msg?.portrait; // 人像版面：null = 沒在傳人像
      Object.assign(peer, {
        cam: msg?.cam === true, mic: msg?.mic === true,
        portrait: ['full', 'corner'].includes(p?.layout) && in01(p.opacity) ? { layout: p.layout, opacity: p.opacity } : null,
      });
      const { peerId, cam, mic, portrait } = peer;
      socket.to(room.id).emit('media-state', { peerId, cam, mic, portrait });
    });

    // 主持人指定主講者（peerId = 會議中的與會者），null = 收回
    socket.on('set-presenter', (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.host) return reply({ error: '只有主持人可以指定主講者' });
      const id = msg?.peerId ?? null;
      if (id !== null && (room.peers.get(id)?.host !== false)) return reply({ error: '找不到這位與會者' });
      if (id !== room.presenter) {
        room.presenter = id;
        io.to(room.id).emit('pointer', null);
        io.to(room.id).emit('presenter', { peerId: id });
      }
      reply({ ok: true });
    });

    // --- 溝通：聊天、舉手、表情（所有人都能用，自己也會收到，畫面以伺服器為準）---
    const inRoom = () => {
      const room = rooms.get(socket.data.roomId);
      return room?.peers.has(socket.id) ? room : null;
    };
    socket.on('chat', (msg) => {
      const room = inRoom(), text = String(msg?.text ?? '').trim().slice(0, 500);
      if (!room || !text) return;
      const m = { peerId: socket.id, name: room.peers.get(socket.id).name, text, at: Date.now() };
      room.chat.push(m);
      if (room.chat.length > MAX_CHAT) room.chat.shift();
      io.to(room.id).emit('chat', m);
    });
    // 自己舉手／放下；主持人可以幫別人放下（peerId）
    socket.on('hand', (msg) => {
      const room = inRoom(), id = msg?.peerId ?? socket.id, up = msg?.up === true;
      const peer = room?.peers.get(id);
      if (!peer || (id !== socket.id && (up || !socket.data.host)) || peer.hand === up) return;
      peer.hand = up;
      io.to(room.id).emit('hand', { peerId: id, up });
    });
    socket.on('reaction', (msg) => {
      const room = inRoom(), now = Date.now();
      if (!room || !REACTIONS.includes(msg?.emoji) || now - (socket.data.reactAt ?? 0) < 300) return; // 連按限速
      socket.data.reactAt = now;
      io.to(room.id).emit('reaction', { peerId: socket.id, emoji: msg.emoji });
    });

    // 分享螢幕：同時只有一個人，後來分享的人接手（跟 Google Meet 一樣）
    socket.on('screen', (msg) => {
      const room = inRoom();
      if (!room) return;
      const id = msg?.on === true ? socket.id : room.screen === socket.id ? null : room.screen;
      if (id === room.screen) return;
      room.screen = id;
      io.to(room.id).emit('screen', { peerId: id });
    });

    // --- 主持人管理：把人靜音（只能關，不能幫別人開）、移出會議 ---
    const manage = (event, act) => socket.on(event, (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const room = inRoom(), target = io.sockets.sockets.get(msg?.peerId);
      if (!room || !socket.data.host) return reply({ error: '只有主持人可以這樣做' });
      if (!target || room.peers.get(target.id)?.host !== false) return reply({ error: '找不到這位與會者' });
      act(target);
      reply({ ok: true });
    });
    manage('mute-peer', (target) => target.emit('force-mute'));
    manage('kick-peer', (target) => {
      rooms.get(socket.data.roomId).admitted.delete(target.data.guestToken); // 用原本的連結回來要重新等候
      target.emit('kicked');
      leave(target);
      target.disconnect(true);
    });

    // 控制簡報的事件：只接受目前操控的人（主講者或主持人）、內容要合法，apply 回傳要轉送的內容（undefined = 不合法）
    const control = (event, apply) => socket.on(event, (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const room = rooms.get(socket.data.roomId);
      if (!room || !room.peers.has(socket.id) || !canControl(room, socket)) return reply({ error: '只有主講者可以控制簡報' });
      const out = apply(room, msg);
      if (out === undefined) return reply({ error: '內容不合法' });
      socket.to(room.id).emit(event, out);
      reply({ ok: true });
    });
    const validPage = (room, page) => Number.isInteger(page) && page >= 1 && page <= room.pageCount;

    control('slide-change', (room, m) => {
      if (!validPage(room, m?.page)) return;
      if (m.page !== room.page) room.video = null;
      room.page = m.page;
      return { page: m.page, source: m.source === 'gesture' ? 'gesture' : 'key' };
    });
    control('pointer', (room, m) => {
      if (m === null) return null;
      if (in01(m?.x) && in01(m?.y)) return { x: m.x, y: m.y };
    });
    control('video-state', (room, m) => {
      if (m?.page !== room.page || !Number.isInteger(m.videoIndex) || m.videoIndex < 0 || !num(m.time) || m.time < 0) return;
      const v = { page: m.page, videoIndex: m.videoIndex, playing: m.playing === true, time: m.time };
      room.video = { ...v, at: Date.now() };
      return v;
    });
    control('black', (room, m) => {
      if (typeof m?.on !== 'boolean') return;
      room.black = m.on;
      return { on: m.on };
    });
    // start = 新的一筆，否則接在該頁最後一筆後面
    control('ink', (room, m) => {
      if (!validPage(room, m?.page) || !Array.isArray(m.pts) || !m.pts.length) return;
      if (room.inkPoints + m.pts.length > MAX_INK_POINTS) return;
      if (!m.pts.every((p) => Array.isArray(p) && p.length === 2 && p.every(num))) return;
      const list = (room.ink[m.page] ??= []);
      const start = m.start === true || !list.length;
      const tool = m.tool === 'hl' ? 'hl' : undefined; // 螢光筆；其他值當一般畫筆
      if (start) list.push(tool ? { pts: [], tool } : { pts: [] });
      const { pts } = list.at(-1);
      for (const p of m.pts) pts.push(p);
      room.inkPoints += m.pts.length;
      return { page: m.page, start, pts: m.pts, ...(start && tool ? { tool } : {}) };
    });
    control('ink-clear', (room) => { clearInk(room); return null; });

    socket.on('end-room', () => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.host) return;
      clearTimeout(room.timer);
      rooms.delete(room.id);
      io.to([room.id, lobby(room)]).emit('room-ended');
      io.in([room.id, lobby(room)]).disconnectSockets();
    });
    socket.on('disconnect', () => { leaveLobby(socket); leave(socket); });
  });

  return {
    io,
    /** 講者上傳完成：換簡報並通知所有人 */
    setDeck(room, deck) {
      resetDeck(room, deck);
      io.to(room.id).emit('deck-loaded', deck);
    },
  };
}
