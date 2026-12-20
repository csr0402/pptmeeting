// 會議：建立／加入、簡報同步（規格書第 7 節）。視訊語音在 rtc.js。
// 講者：聽播放器與批註發出的 DOM 事件，轉送到伺服器。與會者：收到事件後呼叫播放器的函式，自己不能控制簡報。
import {
  state, loadDeck, goToPage, setVideoState, setPointer, setBlack, isBlack, setReadOnly, resendVideos,
} from './player.js';
import { addInk, clearInk, loadInk, getInk, setMode } from './annotate.js';
import {
  enter, addPeer, removePeer, setPeerState, setPresenter, setScreenOwner, onSignal, leaveCall, setCam, setMic, wanted,
} from './rtc.js';
import { stopGesture } from './gesture.js';
import { stopPortrait } from './segment.js';
import { attachPanel } from './panel.js';
import { drawQr } from './qr.js';

const { io } = globalThis; // /socket.io/socket.io.js
const $ = (id) => document.getElementById(id);
const statusEl = $('status'), dialog = $('join-dialog'), joinMsg = $('join-msg'), joinForm = $('join-form');
const createBtn = $('meeting-create'), copyBtn = $('meeting-copy'), leaveBtn = $('meeting-leave');

let socket = null;
let me = null;       // { roomId, name, hostToken }
let joined = false;
let finished = false; // 會議結束或被取代：不再重連
let synced = false;  // 講者：本機狀態已經跟伺服器一致過（斷線重連時以本機為準）
let mediaStarted = false;
let presenter = null; // 主持人指定的主講者 peerId；null = 主持人自己操控
const peers = new Map();
// 會議目前的簡報狀態；簡報還在載入時先記在這裡，載完再套用
const room = { deckId: null, page: 1, video: null, videoAt: 0 };

const isHost = () => Boolean(me?.hostToken);
/** 目前能不能控制簡報：有主講者時只有主講者，否則是主持人 */
const isController = () => (presenter ? presenter === socket?.id : isHost());

/** 主講者換人：切換自己能不能控制簡報；失去操控權時關掉手勢、批註、人像 */
function applyPresenter(id) {
  const was = !state.readOnly;
  presenter = id;
  setPresenter(id);
  setPointer(null);
  const now = isController();
  setReadOnly(!now);
  if (was && !now) { stopGesture(); setMode('normal'); stopPortrait(); }
}
const tokenKey = (id) => `host:${id}`; // sessionStorage：只有這個分頁是講者
const guestKey = (id) => `guest:${id}`; // sessionStorage：主持人允許過的通行碼

// --- 連線 ---
function connect() {
  socket = io();
  attachPanel(socket, { peers, isHost, presenter: () => presenter, notify });
  socket.on('connect', () => {
    socket.emit('join', me, (res) => {
      if (res.error) return fail(res.error);
      if (res.waiting) { // 等候室：等主持人允許（admitted 事件）
        joinForm.hidden = true;
        joinMsg.textContent = '已送出加入要求，等待主持人允許…';
        if (!dialog.open) dialog.showModal();
        return;
      }
      onJoined();
    });
  });
  socket.on('admitted', ({ guestToken }) => {
    me.guestToken = guestToken;
    sessionStorage.setItem(guestKey(me.roomId), guestToken); // 重新整理、斷線重連不必再等
    onJoined();
  });
  socket.on('join-denied', () => {
    sessionStorage.removeItem(guestKey(me.roomId));
    fail('主持人沒有讓你加入會議');
  });
  socket.on('disconnect', () => {
    joined = false;
    if (!finished) statusEl.textContent = '連線中斷，重新連線中…';
  });
  socket.on('connect_error', () => { statusEl.textContent = '連不上伺服器，重試中…'; });

  socket.on('room-state', async (s) => {
    peers.clear();
    for (const p of s.peers) peers.set(p.peerId, p);
    const self = { peerId: socket.id, name: me.name, host: isHost(), hand: false };
    enter({ socket, self, peers: s.peers, ice: s.iceServers });
    peers.set(socket.id, self);
    applyPresenter(s.presenter ?? null);
    setScreenOwner(s.screen ?? null);
    if (!mediaStarted) { // 斷線重連時沿用原本的鏡頭與麥克風
      mediaStarted = true;
      if (wanted('cam')) setCam(true);
      if (wanted('mic')) setMic(true);
    }
    statusEl.textContent = idleText();
    // 主持人剛建立會議或斷線重連（沒有主講者時）：本機的簡報就是會議的簡報，以本機為準
    if (isController() && state.deckId && state.deckId === s.deckId) {
      Object.assign(room, { deckId: s.deckId, page: state.page });
      synced = true;
      return;
    }
    Object.assign(room, { deckId: s.deckId, page: s.page });
    setVideo(s.video);
    loadInk(s.deckId, s.ink);
    setBlack(s.black);
    await applyDeck();
  });

  socket.on('peer-joined', (p) => { peers.set(p.peerId, p); addPeer(p); notify(`${p.name} 加入了`); });
  socket.on('peer-left', (p) => {
    peers.delete(p.peerId);
    removePeer(p.peerId);
    notify(p.host ? '講者離線了' : `${p.name} 離開了`);
    if (p.host) setPointer(null);
  });

  socket.on('media-state', setPeerState);
  socket.on('presenter', ({ peerId }) => {
    applyPresenter(peerId);
    const p = peers.get(peerId);
    notify(peerId === socket.id ? '你現在是主講者，可以翻頁、用雷射筆和批註' : p ? `${p.name} 成為主講者` : '主持人收回了操控權');
  });
  socket.on('signal', onSignal);
  socket.on('screen', ({ peerId }) => {
    setScreenOwner(peerId);
    const p = peers.get(peerId);
    if (p && peerId !== socket.id) notify(`${p.name} 開始分享螢幕`);
  });

  socket.on('deck-loaded', ({ deckId }) => {
    Object.assign(room, { deckId, page: 1 });
    setVideo(null);
    setBlack(false);
    setPointer(null);
    applyDeck();
  });
  socket.on('slide-change', ({ page }) => {
    room.page = page;
    setVideo(null);
    if (state.deckId === room.deckId) goToPage(page, 'remote');
  });
  socket.on('video-state', (v) => { setVideo(v); applyVideo(); });
  socket.on('pointer', setPointer);
  socket.on('black', ({ on }) => setBlack(on));
  socket.on('ink', (m) => addInk(room.deckId, m));
  socket.on('ink-clear', clearInk);

  socket.on('room-ended', () => finish('會議已結束'));
  socket.on('kicked', () => finish('主持人已將你移出會議'));
  socket.on('replaced', () => finish('你已在另一個分頁以講者身分加入，這個分頁已離線'));
}

function onJoined() {
  joined = true;
  joinForm.hidden = false;
  dialog.close();
  document.body.classList.add('in-meeting');
  if (isController() && synced) pushLocalState();
  synced = true;
}

/** 載入會議的簡報；載入期間可能又翻頁或換簡報，載完以最新狀態為準 */
async function applyDeck() {
  const want = room.deckId;
  if (!want) { statusEl.textContent = idleText(); return; }
  try {
    if (state.deckId !== want) await loadDeck(want, room.page);
  } catch (e) {
    if (room.deckId === want) statusEl.textContent = `簡報載入失敗：${e.message}`;
    return;
  }
  if (room.deckId !== want || state.deckId !== want) return;
  if (!isHost()) statusEl.textContent = idleText();
  goToPage(room.page, 'remote');
  applyVideo();
}

function setVideo(v) {
  room.video = v;
  room.videoAt = performance.now();
}

/** 套用影片狀態；播放中的話把收到之後經過的時間補上 */
function applyVideo() {
  const v = room.video;
  if (v) setVideoState({ ...v, time: v.time + (v.playing ? (performance.now() - room.videoAt) / 1000 : 0) });
}
document.addEventListener('videos-ready', () => { if (joined && !isHost()) applyVideo(); });

// --- 講者 → 伺服器 ---
const send = (event, msg) => { if (joined && isController()) socket.emit(event, msg); };
const inRoomDeck = () => state.deckId === room.deckId;

document.addEventListener('slide-change', ({ detail: { page, source } }) => {
  if (source === 'remote' || !inRoomDeck()) return;
  room.page = page;
  send('slide-change', { page, source });
});
document.addEventListener('gesture-pointer', ({ detail }) => send('pointer', detail));
document.addEventListener('video-state', ({ detail }) => { if (inRoomDeck()) send('video-state', detail); });
document.addEventListener('black-change', ({ detail }) => send('black', detail));
document.addEventListener('ink-change', ({ detail }) => { if (inRoomDeck()) send('ink', detail); });
document.addEventListener('ink-cleared', () => send('ink-clear', null));

/** 斷線期間講者可能翻過頁、畫過線：整份補送 */
function pushLocalState() {
  if (!state.deckId || !inRoomDeck()) return;
  send('slide-change', { page: state.page, source: 'key' });
  send('black', { on: isBlack() });
  send('ink-clear', null);
  for (const { page, pts } of getInk(state.deckId)) send('ink', { page, start: true, pts });
  resendVideos();
}

// --- 介面 ---
/** 沒有新通知時狀態列顯示什麼 */
function idleText() {
  if (isController()) return '';
  if (!presenter && ![...peers.values()].some((p) => p.host)) return '講者不在線上，等待講者回來…';
  return room.deckId ? '' : '等待講者上傳簡報…';
}

let notifyTimer;
function notify(text) {
  statusEl.textContent = text;
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => { if (statusEl.textContent === text) statusEl.textContent = idleText(); }, 4000);
}

/** 加入失敗：還沒進過會議就讓使用者重填，否則視為會議結束 */
function fail(error) {
  if (isHost() || synced) return finish(error);
  socket.disconnect();
  socket = null;
  joinForm.hidden = false;
  joinMsg.textContent = error;
  if (!dialog.open) dialog.showModal();
}

function finish(text) {
  finished = true;
  joined = false;
  socket?.disconnect();
  leaveCall();
  sessionStorage.removeItem(tokenKey(me.roomId));
  joinForm.hidden = true;
  $('join-end').hidden = false;
  joinMsg.textContent = text;
  if (!dialog.open) dialog.showModal();
}

function start({ roomId, name, hostToken }) {
  me = { roomId, name, hostToken, guestToken: hostToken ? undefined : sessionStorage.getItem(guestKey(roomId)) ?? undefined };
  document.body.classList.toggle('guest', !hostToken);
  if (hostToken) state.room = { uploadUrl: `/api/rooms/${roomId}/deck`, headers: { 'x-host-token': hostToken } };
  else setReadOnly(true);
  leaveBtn.textContent = hostToken ? '結束會議' : '離開';
  connect();
}

createBtn.addEventListener('click', async () => {
  createBtn.disabled = true;
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deckId: state.deckId }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { roomId, hostToken, joinUrl } = await res.json();
    sessionStorage.setItem(tokenKey(roomId), hostToken);
    history.replaceState(null, '', joinUrl);
    synced = true; // 建立前翻到的頁、畫的筆跡一併帶進會議
    start({ roomId, name: '講者', hostToken });
    invite.showPopover();
  } catch (e) {
    statusEl.textContent = `無法建立會議：${e.message}`;
    createBtn.disabled = false;
  }
});

const joinUrl = () => `${location.origin}/?room=${me.roomId}`; // 給別人的會議連結（不含講者身分）

// 邀請框：會議連結的 QR code，手機掃描就能加入；建立會議後自動打開一次
const invite = $('invite');
invite.addEventListener('toggle', (e) => {
  if (e.newState !== 'open' || !me) return;
  drawQr($('invite-qr'), joinUrl(), 5);
  $('invite-link').textContent = joinUrl();
  $('invite-warn').hidden = !/^(localhost|127\.|\[::1\])/.test(location.hostname);
});

copyBtn.addEventListener('click', async () => {
  const url = joinUrl();
  try {
    await navigator.clipboard.writeText(url);
    notify('已複製連結');
  } catch {
    prompt('複製這個連結：', url); // 非 HTTPS 的網址不能直接寫剪貼簿
  }
});

leaveBtn.addEventListener('click', () => {
  if (isHost()) {
    if (confirm('結束會議？所有人都會離線。')) socket.emit('end-room');
  } else {
    finish('你已離開會議');
  }
});

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('join-name').value.trim();
  if (!name || socket) return;
  localStorage.setItem('name', name);
  for (const k of ['cam', 'mic']) sessionStorage.setItem(k, $(`join-${k}`).checked ? '1' : '0');
  joinMsg.textContent = '加入中…';
  start({ roomId, name });
});
document.addEventListener('presenter-pick', ({ detail }) => {
  if (joined && isHost()) socket.emit('set-presenter', { peerId: detail }, (res) => res.error && notify(res.error));
});
dialog.addEventListener('cancel', (e) => e.preventDefault()); // Esc 不關閉
$('join-end').addEventListener('click', () => { location.href = '/'; });

// 與會者不能控制簡報：快捷鍵在最前面就擋掉（翻頁、黑屏、批註、人像…）
window.addEventListener('keydown', (e) => {
  if (state.readOnly && !e.target.matches?.('input, select, textarea')) e.stopImmediatePropagation();
}, true);

// --- 用連結進來 ---
const roomId = new URLSearchParams(location.search).get('room');
if (roomId) {
  const hostToken = sessionStorage.getItem(tokenKey(roomId));
  if (hostToken) {
    start({ roomId, name: '講者', hostToken }); // 講者重新整理：直接回到會議
  } else {
    setReadOnly(true);
    $('join-name').value = localStorage.getItem('name') ?? '';
    for (const k of ['cam', 'mic']) $(`join-${k}`).checked = wanted(k);
    dialog.showModal();
  }
}
