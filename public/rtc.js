// 視訊與語音（FR-03～05）：每兩個人之間一條 WebRTC 連線，影音不經過伺服器。
// 後加入的人負責發 offer。音訊、視訊、人像三個通道一開始就建好，開關鏡頭或人像只換 track，不必重新協商。
// 人像通道（第 3 段）：操控者送出「左半攝影機｜右半遮罩」的拼接畫面，收到的人自己疊到投影片上（segment.js）。
import { useCamera, switchCamera } from './gesture.js';
import { startBlur, stopBlur } from './segment.js';

const $ = (id) => document.getElementById(id);
const tilesEl = $('tiles'), camBtn = $('cam-toggle'), micBtn = $('mic-toggle'), statusEl = $('status');

const SLOTS = ['audio', 'video', 'portrait', 'screen']; // 通道順序（transceiver 的順序兩邊一致）
const local = { video: null, audio: null, portrait: null, screen: null }; // 正在送出的 track
let camTrack = null, blurTrack = null; // 攝影機原畫面、背景模糊後的畫面（開模糊時送後者）
let screenOwner = null; // 正在分享螢幕的 peerId
const screenView = $('screen-view'), screenBtn = $('screen-toggle');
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
  t.label.textContent = `${peer.peerId === screenOwner ? '🖥 ' : ''}${peer.hand ? '✋ ' : ''}${peer.mic ? '' : '🔇 '}${peer.host ? '⭐ ' : ''}${presenting ? '🎤 ' : ''}${peer.name}${peer.peerId === selfId ? '（我）' : ''}`;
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
  stopScreen(); // 斷線重連：伺服器已經不記得你在分享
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
  updateScreen();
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
  stopScreen();
  for (const id of [...tiles.keys()]) removePeer(id);
  socket = null;
  local.video = local.audio = null;
  camTrack = null;
  setBlurOn(false);
  setScreenOwner(null);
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
    if (slot === 'screen') { t.screen = new MediaStream([track]); updateScreen(); return; }
    const el = slot === 'portrait' ? t.pv : t[slot];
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

function watchCam(track) {
  track.addEventListener('ended', () => { if (camTrack === track) setCam(false); }); // 攝影機被拔掉
}

/** 跟手勢、人像共用同一支攝影機；關掉時若手勢或人像還在用，攝影機不會關，但不再傳給別人 */
export async function setCam(on) {
  remember('cam', on);
  if (!on) {
    camTrack = null;
    setBlurOn(false);
    setLocal('video', null);
    useCamera('call', false);
    return;
  }
  camBtn.disabled = true;
  try {
    const track = (await useCamera('call', true)).srcObject.getVideoTracks()[0];
    if (!socket) return useCamera('call', false); // 等待授權時離開了會議
    camTrack = track;
    watchCam(track);
    await setBlurOn(blurWanted);
    setLocal('video', blurTrack ?? camTrack);
  } catch (e) {
    mediaError('鏡頭', e);
  } finally {
    camBtn.disabled = false;
  }
}

const micConstraints = () => {
  const id = localStorage.getItem('micId');
  return { audio: id ? { deviceId: { ideal: id } } : true };
};

/** 開麥克風；已經開著時再呼叫一次＝換成目前選的麥克風 */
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
    const track = (await navigator.mediaDevices.getUserMedia(micConstraints())).getAudioTracks()[0];
    if (!socket) return track.stop();
    const old = micTrack;
    micTrack = track;
    track.addEventListener('ended', () => { if (micTrack === track) setMic(false); });
    setLocal('audio', track);
    old?.stop();
  } catch (e) {
    mediaError('麥克風', e);
  } finally {
    micBtn.disabled = false;
  }
}

camBtn.addEventListener('click', () => { setCam(!local.video); camBtn.blur(); });
micBtn.addEventListener('click', () => { setMic(!local.audio); micBtn.blur(); });
document.addEventListener('camera-stopped', () => { if (camTrack) setCam(false); }); // 手勢改用影片檔，攝影機被關掉
document.addEventListener('camera-switched', ({ detail: track }) => { // 換了鏡頭
  if (!camTrack) return;
  camTrack = track;
  watchCam(track);
  if (!blurTrack) setLocal('video', track);
});

// --- 背景模糊（第 5 段）：用人像分割把背景糊掉再送出；選擇記在 localStorage ---
let blurWanted = localStorage.getItem('blur') === '1';
const blurBox = $('blur-toggle');
blurBox.checked = blurWanted;

/** 只在鏡頭開著時真的跑分割 */
async function setBlurOn(on) {
  if (on && camTrack && !blurTrack) {
    try {
      blurTrack = await startBlur();
    } catch (e) {
      statusEl.textContent = `背景模糊無法啟動：${e.message}`;
      blurWanted = blurBox.checked = false;
      return;
    }
    if (!camTrack) setBlurOn(false); // 載入模型期間鏡頭被關了
  } else if ((!on || !camTrack) && blurTrack) {
    stopBlur();
    blurTrack = null;
  }
}
blurBox.addEventListener('change', async () => {
  blurWanted = blurBox.checked;
  localStorage.setItem('blur', blurWanted ? '1' : '0');
  await setBlurOn(blurWanted);
  if (camTrack) setLocal('video', blurTrack ?? camTrack);
});

// --- 選擇鏡頭、麥克風（第 5 段）---
const camSelect = $('cam-select'), micSelect = $('mic-select');
async function fillDevices() {
  const list = await navigator.mediaDevices?.enumerateDevices() ?? [];
  for (const [sel, kind, key, name, track] of [[camSelect, 'videoinput', 'camId', '鏡頭', camTrack], [micSelect, 'audioinput', 'micId', '麥克風', micTrack]]) {
    const devs = list.filter((d) => d.kind === kind && d.deviceId); // 還沒授權時 deviceId 是空的
    sel.replaceChildren(...devs.map((d, i) => new Option(d.label || `${name} ${i + 1}`, d.deviceId)));
    if (!devs.length) sel.append(new Option(`（先開一次${name}才看得到清單）`, ''));
    sel.value = track?.getSettings().deviceId ?? localStorage.getItem(key) ?? devs[0]?.deviceId ?? '';
  }
}
$('settings-menu').addEventListener('toggle', (e) => { if (e.newState === 'open') fillDevices(); });
camSelect.addEventListener('change', () => {
  if (camSelect.value) switchCamera(camSelect.value).catch((e) => mediaError('鏡頭', e));
});
micSelect.addEventListener('change', () => {
  if (!micSelect.value) return;
  localStorage.setItem('micId', micSelect.value);
  if (micTrack) setMic(true);
});

// --- 分享螢幕（第 5 段）：同時只有一個人分享，其他人的投影片區改顯示分享的畫面 ---
const screenName = $('screen-name'), screenBox = $('screen-share');

/** 伺服器通知誰在分享（null = 沒人）；被別人接手時停止自己的分享 */
export function setScreenOwner(id) {
  screenOwner = id;
  if (id !== selfId && local.screen) stopScreen();
  for (const t of tiles.values()) updateTile(t);
  updateScreen();
}

function updateScreen() {
  const t = screenOwner !== selfId && tiles.get(screenOwner);
  const stream = (t && t.screen) || null;
  if (screenView.srcObject !== stream) screenView.srcObject = stream;
  screenBox.hidden = !stream;
  screenName.textContent = stream ? `${t.peer.name} 正在分享螢幕` : '';
  if (stream) screenView.play().catch(() => {});
  screenBtn.setAttribute('aria-pressed', String(Boolean(local.screen)));
}

async function startScreen() {
  try {
    const track = (await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })).getVideoTracks()[0];
    if (!socket) return track.stop();
    track.contentHint = 'detail'; // 文字清楚優先於流暢
    track.addEventListener('ended', () => { if (local.screen === track) stopScreen(); }); // 按了瀏覽器的「停止分享」
    setLocal('screen', track);
    socket.emit('screen', { on: true });
  } catch (e) {
    if (e.name !== 'NotAllowedError') mediaError('分享螢幕', e); // 使用者按取消不算錯誤
  }
  updateScreen();
}

function stopScreen() {
  const track = local.screen;
  if (!track) return;
  setLocal('screen', null);
  track.stop();
  socket?.emit('screen', { on: false });
  updateScreen();
}

screenBtn.hidden = !navigator.mediaDevices?.getDisplayMedia; // 手機瀏覽器不支援
screenBtn.addEventListener('click', () => { (local.screen ? stopScreen() : startScreen()); screenBtn.blur(); });
