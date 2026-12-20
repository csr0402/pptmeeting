// 視訊與語音（FR-03～05）：每兩個人之間一條 WebRTC 連線，影音不經過伺服器。
// 後加入的人負責發 offer。音訊、視訊、人像三個通道一開始就建好，開關鏡頭或人像只換 track，不必重新協商。
// 人像通道（第 3 段）：操控者送出「左半攝影機｜右半遮罩」的拼接畫面，收到的人自己疊到投影片上（segment.js）。
import { useCamera } from './gesture.js';

const $ = (id) => document.getElementById(id);
const tilesEl = $('tiles'), camBtn = $('cam-toggle'), micBtn = $('mic-toggle'), statusEl = $('status');

const SLOTS = ['audio', 'video', 'portrait']; // 通道順序（transceiver 的順序兩邊一致）
const local = { video: null, audio: null, portrait: null }; // 正在送出的 track
let portraitInfo = null; // 自己送出的人像版面 { layout, opacity }，null = 沒在傳
let micTrack = null;
let socket = null, selfId = null, iceServers = [];
let selfHost = false, presenterId = null;
const tiles = new Map(); // peerId → { el, video, audio, peer, pc, queue }

// --- 人員格子 ---
function makeTile(peer) {
  const el = document.createElement('div');
  el.className = 'tile';
  const video = document.createElement('video');
  video.muted = video.playsInline = video.autoplay = true; // 聲音走獨立的 audio 元素，鏡頭關著也聽得到
  const audio = document.createElement('audio');
  const pv = document.createElement('video'); // 收到的人像拼接畫面，不顯示，由 segment.js 畫到投影片上
  pv.muted = pv.playsInline = pv.autoplay = true;
  const label = document.createElement('span'), state = document.createElement('em');
  el.append(video, audio, state, label);
  if (selfHost && !peer.host && peer.peerId !== selfId) { // 主持人：每位與會者的格子上有指定／收回主講者的按鈕
    const pick = document.createElement('button');
    pick.className = 'pick';
    pick.addEventListener('click', () => document.dispatchEvent(new CustomEvent('presenter-pick',
      { detail: presenterId === peer.peerId ? null : peer.peerId })));
    el.append(pick);
  }
  el.classList.toggle('self', peer.peerId === selfId);
  tilesEl.append(el);
  return { el, video, audio, pv, label, state, peer, pc: null, queue: Promise.resolve() };
}

function updateTile(t) {
  const { peer } = t, presenting = peer.peerId === presenterId;
  t.label.textContent = `${peer.hand ? '✋ ' : ''}${peer.mic ? '' : '🔇 '}${peer.host ? '⭐ ' : ''}${presenting ? '🎤 ' : ''}${peer.name}${peer.peerId === selfId ? '（我）' : ''}`;
  t.el.classList.toggle('presenting', presenting);
  const pick = t.el.querySelector('.pick');
  if (pick) pick.textContent = presenting ? '收回主講' : '設為主講者';
  t.el.classList.toggle('cam-off', !peer.cam);
  const s = t.pc?.connectionState;
  t.state.textContent = !t.pc || s === 'connected' ? (peer.cam ? '' : '鏡頭關閉')
    : s === 'failed' ? '影音連不上，重試中…' : '連線中…';
  document.dispatchEvent(new Event('peers-changed')); // 側欄的參與者清單跟著更新
}

/** panel.js：舉手狀態改了，重畫格子 */
export function refreshTile(peerId) {
  const t = tiles.get(peerId);
  if (t) updateTile(t);
}

// --- 說話中：每 0.1 秒量一次音量，超過門檻的格子亮綠框（放開後留 0.5 秒，免得字和字之間閃爍）---
const SPEAK_RMS = 0.02, SPEAK_HOLD_MS = 500;
let actx = null;
function meter(t, track) {
  t.meter?.disconnect();
  t.meter = null;
  if (!track) return;
  actx ??= new AudioContext();
  actx.resume().catch(() => {}); // 還沒點過頁面時會被擋，下面 pointerdown 再試
  const an = actx.createAnalyser();
  an.fftSize = 512;
  actx.createMediaStreamSource(new MediaStream([track])).connect(an);
  t.meter = an;
}
const buf = new Float32Array(512);
setInterval(() => {
  const now = performance.now();
  for (const t of tiles.values()) {
    if (t.meter && t.peer.mic) {
      t.meter.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      if (Math.sqrt(sum / buf.length) > SPEAK_RMS) t.loudAt = now;
    }
    t.el.classList.toggle('speaking', t.peer.mic && now - (t.loudAt ?? -Infinity) < SPEAK_HOLD_MS);
  }
}, 100);
document.addEventListener('pointerdown', () => actx?.resume().catch(() => {}));

/** 重新進入會議：關掉舊連線，對會議裡的每個人發起新連線 */
export function enter({ socket: s, self, peers, ice }) {
  for (const id of [...tiles.keys()]) removePeer(id);
  socket = s; selfId = self.peerId; iceServers = ice ?? []; selfHost = self.host;
  Object.assign(self, { cam: Boolean(local.video), mic: Boolean(local.audio) });
  const t = makeTile(self);
  tiles.set(selfId, t);
  updateTile(t);
  showSelf();
  meter(t, local.audio);
  for (const p of peers) addPeer(p, true);
  sendState();
}

export function addPeer(peer, offer = false) {
  const t = makeTile(peer);
  tiles.set(peer.peerId, t);
  openConnection(t, offer);
  updateTile(t);
}

export function removePeer(peerId) {
  const t = tiles.get(peerId);
  if (!t) return;
  t.pc?.close();
  meter(t, null);
  t.video.srcObject = t.audio.srcObject = t.pv.srcObject = null;
  t.el.remove();
  tiles.delete(peerId);
  document.dispatchEvent(new Event('peers-changed'));
  updateRemotePortrait();
}

/** 要顯示誰的人像：目前操控的人（主講者，沒有的話是主持人），而且不是自己、對方正在傳 */
function updateRemotePortrait() {
  const ctl = presenterId ?? [...tiles.values()].find((t) => t.peer.host)?.peer.peerId;
  const t = ctl !== selfId && tiles.get(ctl);
  const detail = t && t.peer.portrait && t.pv.srcObject ? { video: t.pv, ...t.peer.portrait } : null;
  document.dispatchEvent(new CustomEvent('remote-portrait', { detail }));
}

/** segment.js 呼叫：開始／停止傳人像（track = 拼接畫面），或只是換版面、透明度 */
export function setPortrait(track, info) {
  portraitInfo = track ? info : null;
  if (track !== local.portrait) setLocal('portrait', track);
  else sendState();
}

/** 主講者換人（null = 主持人自己操控） */
export function setPresenter(peerId) {
  presenterId = peerId;
  for (const t of tiles.values()) updateTile(t);
  updateRemotePortrait();
}

export function setPeerState({ peerId, cam, mic, portrait = null }) {
  const t = tiles.get(peerId);
  if (!t) return;
  Object.assign(t.peer, { cam, mic, portrait });
  updateTile(t);
  if (peerId !== selfId) updateRemotePortrait();
}

/** 離開會議：關掉所有連線、鏡頭與麥克風 */
export function leaveCall() {
  for (const id of [...tiles.keys()]) removePeer(id);
  socket = null;
  local.video = local.audio = null;
  updateRemotePortrait();
  useCamera('call', false);
  micTrack?.stop();
  micTrack = null;
}

// --- WebRTC ---
function openConnection(t, offer) {
  const to = t.peer.peerId;
  const pc = t.pc = new RTCPeerConnection({ iceServers });
  const signal = (msg) => socket?.emit('signal', { to, ...msg });
  pc.onicecandidate = ({ candidate }) => { if (candidate) signal({ candidate }); };
  pc.ontrack = ({ track, transceiver }) => {
    const slot = SLOTS[pc.getTransceivers().indexOf(transceiver)];
    const el = slot === 'portrait' ? t.pv : t[track.kind];
    el.srcObject = new MediaStream([track]);
    if (slot === 'audio') { playAudio(t.audio); meter(t, track); }
    if (slot === 'portrait') { t.pv.play().catch(() => {}); updateRemotePortrait(); }
  };
  pc.onconnectionstatechange = () => {
    updateTile(t);
    if (offer && pc.connectionState === 'failed') pc.restartIce(); // 會再觸發 negotiationneeded
  };
  if (!offer) return; // 另一邊等 offer
  pc.onnegotiationneeded = async () => {
    try {
      await pc.setLocalDescription();
      signal({ sdp: pc.localDescription });
    } catch (e) { if (pc.signalingState !== 'closed') console.warn('建立連線失敗：', e); }
  };
  for (const slot of SLOTS) pc.addTransceiver(local[slot] ?? (slot === 'audio' ? 'audio' : 'video'), { direction: 'sendrecv' });
}

/** 收到對方的 sdp 或 candidate；同一個人的訊息依序處理 */
export function onSignal({ from, sdp, candidate }) {
  const t = tiles.get(from);
  if (!t?.pc) return;
  const { pc } = t;
  t.queue = t.queue.then(async () => {
    if (candidate) return pc.addIceCandidate(candidate);
    await pc.setRemoteDescription(sdp);
    if (sdp.type !== 'offer') return;
    for (const [i, tr] of pc.getTransceivers().entries()) {
      tr.direction = 'sendrecv';
      await tr.sender.replaceTrack(local[SLOTS[i]] ?? null);
    }
    await pc.setLocalDescription();
    socket?.emit('signal', { to: from, sdp: pc.localDescription });
  }).catch((e) => { if (pc.signalingState !== 'closed') console.warn('處理連線資訊失敗：', e); });
}

function setLocal(slot, track) {
  local[slot] = track;
  for (const { pc } of tiles.values()) {
    pc?.getTransceivers()[SLOTS.indexOf(slot)]?.sender.replaceTrack(track).catch(() => {}); // 連線剛好關閉
  }
  if (slot === 'video') showSelf();
  if (slot === 'audio' && tiles.has(selfId)) meter(tiles.get(selfId), track);
  sendState();
}

function showSelf() {
  const t = tiles.get(selfId);
  if (t) t.video.srcObject = local.video && new MediaStream([local.video]);
}

function sendState() {
  const cam = Boolean(local.video), mic = Boolean(local.audio);
  camBtn.setAttribute('aria-pressed', String(cam));
  micBtn.setAttribute('aria-pressed', String(mic));
  setPeerState({ peerId: selfId, cam, mic, portrait: portraitInfo });
  socket?.emit('media-state', { cam, mic, portrait: portraitInfo });
}

/** 瀏覽器可能擋下有聲音的自動播放（例如剛重新整理）：等使用者點一下頁面再播 */
function playAudio(audio) {
  audio.play().catch((e) => {
    if (e.name !== 'NotAllowedError') return;
    statusEl.textContent = '點一下畫面開始播放聲音';
    document.addEventListener('pointerdown', () => {
      statusEl.textContent = '';
      for (const t of tiles.values()) t.audio.play().catch(() => {});
    }, { once: true });
  });
}

// --- 自己的鏡頭與麥克風（FR-04）---
const remember = (kind, on) => sessionStorage.setItem(kind, on ? '1' : '0');
/** 上次的選擇（重新整理後沿用），預設開 */
export const wanted = (kind) => sessionStorage.getItem(kind) !== '0';

function mediaError(what, e) {
  const why = e.name === 'NotAllowedError' ? '沒有權限' : e.name === 'NotFoundError' ? '找不到裝置'
    : e.name === 'NotReadableError' ? '被其他程式占用' : e.message;
  statusEl.textContent = navigator.mediaDevices ? `無法開啟${what}：${why}` : `無法開啟${what}：網址必須是 HTTPS 或 localhost`;
}

/** 跟手勢、人像共用同一支攝影機；關掉時若手勢或人像還在用，攝影機不會關，但不再傳給別人 */
export async function setCam(on) {
  remember('cam', on);
  if (!on) {
    setLocal('video', null);
    useCamera('call', false);
    return;
  }
  camBtn.disabled = true;
  try {
    const track = (await useCamera('call', true)).srcObject.getVideoTracks()[0];
    if (!socket) return useCamera('call', false); // 等待授權時離開了會議
    track.addEventListener('ended', () => { if (local.video === track) setCam(false); }); // 攝影機被拔掉
    setLocal('video', track);
  } catch (e) {
    mediaError('鏡頭', e);
  } finally {
    camBtn.disabled = false;
  }
}

export async function setMic(on) {
  remember('mic', on);
  if (!on) {
    setLocal('audio', null);
    micTrack?.stop();
    micTrack = null;
    return;
  }
  micBtn.disabled = true;
  try {
    const track = (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0];
    if (!socket) return track.stop();
    micTrack = track;
    track.addEventListener('ended', () => { if (micTrack === track) setMic(false); });
    setLocal('audio', track);
  } catch (e) {
    mediaError('麥克風', e);
  } finally {
    micBtn.disabled = false;
  }
}

camBtn.addEventListener('click', () => { setCam(!local.video); camBtn.blur(); });
micBtn.addEventListener('click', () => { setMic(!local.audio); micBtn.blur(); });
document.addEventListener('camera-stopped', () => { if (local.video) setCam(false); }); // 手勢改用影片檔，攝影機被關掉
