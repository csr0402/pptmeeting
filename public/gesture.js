// 手勢模組：攝影機、MediaPipe Gesture Recognizer、骨架預覽。
// 影像只在瀏覽器內處理，不上傳（NFR-05）。
// 對外只發出事件（document 上的 CustomEvent），不直接呼叫播放器。
import { FilesetResolver, GestureRecognizer, DrawingUtils } from '/mediapipe/vision_bundle.mjs';
import { createRules } from './gesture-rules.js';

/** 所有門檻集中在這裡，實測時調整 */
export const CONFIG = {
  // 模型
  modelUrl: 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/latest/gesture_recognizer.task',
  delegate: 'GPU',              // GPU 失敗會自動改用 CPU
  minHandDetectionConfidence: 0.5,
  minHandPresenceConfidence: 0.5,
  minTrackingConfidence: 0.5,
  camera: { width: 640, height: 480 },
  fileFps: 30,                  // 影片檔逐幀辨識的取樣率（每秒幾幀），通常等於錄影幀率
  fileMirrored: false,          // 影片檔是否已經是鏡像畫面（多數錄影程式存的是未鏡像）

  // 防誤觸（規格書第 6 節）— 里程碑 5 使用
  minConfidence: 0.8,           // 靜態手勢信心值門檻（規格書）
  palmMinConfidence: 0.6,       // Open_Palm（解鎖、揮手）的門檻；實測信心值多在 0.6～0.8，用 0.8 很難解鎖
  stableFrames: 5,              // 連續幾幀同一結果才算數
  cooldownMs: 800,              // 觸發後冷卻
  autoLockMs: 10_000,           // 多久沒觸發動作就自動鎖回
  palmHoldMs: 1000,             // 張開手掌停留多久切換鎖定
  palmHoldMaxMove: 0.05,        // 停留期間手腕可移動的範圍（畫面寬比例），超過就重算

  // 雷射筆：攝影機畫面中間這塊區域對應到整張投影片，手不用伸到畫面邊緣
  pointerRegion: { x0: 0.2, x1: 0.8, y0: 0.15, y1: 0.75 }, // 鏡像後的畫面比例
  pointerSmoothing: 0.5,        // 0 = 不平滑，越接近 1 越穩但越慢
  pointerMaxHz: 20,             // 規格書：雷射筆最多 20 次/秒
  pointStartFrames: 3,          // 連續幾幀指著才出現雷射筆／下筆
  pointReleaseFrames: 4,        // 連續幾幀沒指著（含沒偵測到手）才消失／提筆，偶爾漏一兩幀不會斷筆

  // 傾斜翻頁：張開手掌往講者右邊傾斜 → 下一頁，往左 → 上一頁
  tiltEnabled: true,
  tiltAngle: 35,                // 傾斜超過幾度算數（連續 stableFrames 幀）
  tiltNeutral: 15,              // 回到幾度以內算「扶正」，扶正後才能再觸發

  // 揮手
  swipeEnabled: true,
  swipeWindowMs: 500,           // 記錄最近多久的手腕軌跡
  swipeMinDistance: 0.25,       // 位移至少畫面寬的幾成
  swipeMaxMs: 400,              // 從起點到終點最多幾毫秒（「速度夠快」）
  swipePalmRatio: 0,            // 時間窗內至少幾成的幀是 Open_Palm。0 = 解鎖後只看移動方向
                                //（揮動時手掌會轉向、信心值掉，規格書的「手掌張開才判斷」實測太難觸發）
  swipeMinHorizontal: 2,        // 水平位移至少是垂直位移的幾倍，擋掉斜向放下手臂

  // 模式選單：比 ✌（Victory）叫出「普通｜批註｜螢光筆｜清除」，傾斜移游標、握拳確認（public/annotate.js）
  menuEnabled: true,
  menuTimeoutMs: 6000,          // 選單幾毫秒沒操作自動關閉

  // 人像疊加（FR-20～23，public/segment.js 使用）
  portrait: {
    modelUrl: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
    delegate: 'GPU',
    segWidth: 256,              // 分割輸入解析度（越小越快、邊緣越粗）
    segHeight: 192,
    alternateFrames: false,     // 手勢與人像同時開時隔幀輪流跑（FPS 不足時開）
    layout: 'full',             // 'full' 全畫面 | 'corner' 角落（'off' 由工具列選「關閉」）
    opacity: 1,                 // 0～1
    corner: { height: 0.35, margin: 0.02 }, // 角落模式：左下角，高度佔投影片幾成、離邊多少
    // 遮罩邊緣處理（FR-22），順序 EMA → 去雜點 → 羽化，各自可開關（除錯面板也能即時改）
    edge: {
      ema: { enabled: true, alpha: 0.6 },                                   // 這幀的權重；越小越穩但跟不上快速動作
      denoise: { enabled: true, threshold: 0.3, erode: 1, dilate: 1 },     // 低於閾值歸零；侵蝕、膨脹次數（3×3）
      feather: { enabled: true, blur: 2 },                                  // 模糊半徑（遮罩像素，256×192 下）
    },
  },
};

const $ = (id) => document.getElementById(id);
const video = $('cam-video'), canvas = $('cam-canvas'), label = $('cam-label'), toggleBtn = $('gesture-toggle');
const cam = $('cam'), holdBar = $('cam-hold'), actionEl = $('cam-action'), swipeEl = $('cam-swipe');
const ctx = canvas.getContext('2d');
const drawer = new DrawingUtils(ctx);

let recognizer = null;
let rules = createRules(CONFIG);
let running = false;
let lastTs = -1;
let fps = 0, lastFrameAt = 0;

async function createRecognizer() {
  const fileset = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: CONFIG.modelUrl, delegate },
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: CONFIG.minHandDetectionConfidence,
    minHandPresenceConfidence: CONFIG.minHandPresenceConfidence,
    minTrackingConfidence: CONFIG.minTrackingConfidence,
  });
  try {
    return await GestureRecognizer.createFromOptions(fileset, opts(CONFIG.delegate));
  } catch (e) {
    console.warn('GPU 初始化失敗，改用 CPU：', e);
    return GestureRecognizer.createFromOptions(fileset, opts('CPU'));
  }
}

let source = 'camera'; // 'camera' 或影片檔名
let starting = false;

// --- 共用攝影機：手勢與人像用同一個 video 元素與串流，任一方需要就開，都不需要才關 ---
const owners = new Set(); // 'gesture' | 'portrait' | 'blur' | 'call'
let opening = null; // 正在開啟中的 Promise：同時有兩方要用時只開一次
let camLoop = false;
let frameNo = 0;

function openCamera() {
  return opening ??= startCamera().finally(() => { opening = null; });
}

/** 使用者在「⚙ 裝置」選的鏡頭（localStorage camId），沒選過就用前鏡頭 */
const cameraConstraints = () => {
  const id = localStorage.getItem('camId');
  return { video: { width: CONFIG.camera.width, height: CONFIG.camera.height, ...(id ? { deviceId: { ideal: id } } : { facingMode: 'user' }) }, audio: false };
};

async function startCamera() {
  if (video.srcObject) return;
  const stream = await navigator.mediaDevices.getUserMedia(cameraConstraints());
  if (!owners.size) { // 等待授權時要用的人都關掉了
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('已取消');
  }
  video.srcObject = stream;
  await video.play();
  camLoop = true;
  video.requestVideoFrameCallback(onCameraFrame);
}

function closeCamera() {
  camLoop = false;
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
}

/** 換鏡頭：攝影機開著就換成新的串流，手勢、人像、背景模糊直接沿用；rtc.js 收到 camera-switched 換掉送出的畫面 */
export async function switchCamera(deviceId) {
  localStorage.setItem('camId', deviceId);
  if (!video.srcObject || opening) return;
  const stream = await navigator.mediaDevices.getUserMedia(cameraConstraints());
  if (!video.srcObject) { stream.getTracks().forEach((t) => t.stop()); return; } // 換的途中攝影機被關了
  const old = video.srcObject;
  video.srcObject = stream;
  await video.play();
  old.getTracks().forEach((t) => t.stop());
  document.dispatchEvent(new CustomEvent('camera-switched', { detail: stream.getVideoTracks()[0] }));
}

/** 人像模組借用攝影機：on=true 回傳 video 元素（失敗會丟錯） */
export async function useCamera(owner, on) {
  if (!on) {
    owners.delete(owner);
    if (!owners.size) closeCamera();
    return null;
  }
  if (running && source !== 'camera') throw new Error('影片檔辨識中，請先停止');
  owners.add(owner);
  try {
    await openCamera();
  } catch (e) {
    owners.delete(owner);
    throw e;
  }
  return video;
}

/** 開啟手勢模式。file：用影片檔取代攝影機（T-03 自錄測試影片逐幀辨識） */
export async function startGesture(file) {
  if (starting) return;
  if (running) stopGesture();
  starting = true;
  document.body.classList.add('gesture-on');
  toggleBtn.setAttribute('aria-pressed', 'true');
  try {
    // 先載入模型再開始播放，影片檔才不會漏掉開頭的幀
    if (!recognizer) {
      label.textContent = '載入手勢模型…';
      recognizer = await createRecognizer();
    }
    if (file) {
      if (video.srcObject) { // 影片檔要用同一個 video 元素：先關掉攝影機（人像也會跟著關）
        owners.clear();
        closeCamera();
        document.dispatchEvent(new CustomEvent('camera-stopped'));
      }
      source = file.name;
      video.src = URL.createObjectURL(file);
      await new Promise((ok, fail) => { video.onloadeddata = ok; video.onerror = () => fail(new Error('無法讀取影片檔')); });
    } else {
      source = 'camera';
      label.textContent = '開啟攝影機…';
      owners.add('gesture');
      await openCamera();
    }
  } catch (e) {
    starting = false;
    stopGesture(`無法啟動：${e.message}`);
    return;
  }
  starting = false;
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  rules = createRules(CONFIG); // 每次開啟都從鎖定開始
  showLock(true);
  fps = 0;
  lastFrameAt = 0;
  lastTs = -1;
  running = true;
  document.dispatchEvent(new CustomEvent('gesture-started', { detail: { source } }));
  if (file) stepFile();
}

/**
 * 攝影機每一幀：手勢辨識 + 通知人像模組（camera-frame）。
 * 兩者都開且 alternateFrames 時隔幀輪流：偶數幀跑手勢、奇數幀跑分割（人像每幀仍用最新遮罩重畫）。
 */
function onCameraFrame(now) {
  if (!camLoop) return;
  frameNo++;
  const portrait = owners.has('portrait') || owners.has('blur'); // 兩者都要跑人像分割
  const alt = running && portrait && CONFIG.portrait.alternateFrames;
  if (running && source === 'camera' && (!alt || frameNo % 2 === 0)) processFrame(now, null);
  if (portrait) {
    document.dispatchEvent(new CustomEvent('camera-frame', { detail: { video, t: now, segment: !alt || frameNo % 2 === 1 } }));
  }
  video.requestVideoFrameCallback(onCameraFrame);
}

/**
 * 影片檔：逐幀定位後辨識，不受電腦速度影響、不漏幀（T-03）。
 * 規則用影片時間軸計時，結果與即時播放一致。
 */
async function stepFile() {
  const dt = 1 / CONFIG.fileFps;
  for (let mt = 0; running && mt < video.duration; mt += dt) {
    video.currentTime = mt;
    await new Promise((r) => video.addEventListener('seeked', r, { once: true }));
    if (!running) return;
    processFrame(mt * 1000, mt);
    await new Promise((r) => setTimeout(r)); // 讓畫面有機會更新
  }
  if (running) stopGesture();
}

/** 關閉手勢模式；有 errorMsg 時小視窗留著顯示錯誤 */
export function stopGesture(errorMsg) {
  const wasRunning = running;
  running = false;
  updatePointer(null);
  useCamera('gesture', false); // 人像還在用就不關攝影機
  if (video.src) {
    URL.revokeObjectURL(video.src);
    video.removeAttribute('src');
    video.load();
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  document.body.classList.toggle('gesture-on', Boolean(errorMsg));
  toggleBtn.setAttribute('aria-pressed', 'false');
  label.textContent = errorMsg ?? '';
  if (wasRunning) document.dispatchEvent(new CustomEvent('gesture-stopped', { detail: { source } }));
}

/** t：規則用的時間（攝影機 = performance.now，影片檔 = 影片時間）；mediaTime：影片秒數或 null */
function processFrame(t, mediaTime) {
  const ts = Math.max(t, lastTs + 1); // MediaPipe 要求時間戳遞增
  lastTs = ts;
  const t0 = performance.now();
  const result = recognizer.recognizeForVideo(video, ts);
  const inferMs = performance.now() - t0;

  // FPS：實際處理的幀率（牆上時間），指數移動平均
  const now = performance.now();
  if (lastFrameAt) fps = fps ? fps * 0.9 + (1000 / (now - lastFrameAt)) * 0.1 : 1000 / (now - lastFrameAt);
  lastFrameAt = now;

  const shown = result.landmarks[0];
  // 影片檔若錄成鏡像，座標翻回來，方向判斷才正確（畫骨架仍用原座標）
  const hand = shown && source !== 'camera' && CONFIG.fileMirrored ? shown.map((p) => ({ ...p, x: 1 - p.x })) : shown;
  const top = result.gestures[0]?.[0]; // { categoryName, score }
  const frame = {
    t,
    source,
    mediaTime,
    gesture: hand ? top?.categoryName ?? 'None' : null, // null = 沒偵測到手
    score: top?.score ?? 0,
    wrist: hand ? { x: hand[0].x, y: hand[0].y } : null, // 原始座標（未鏡像）
    indexTip: hand ? { x: hand[8].x, y: hand[8].y } : null,
    tilt: hand ? handTilt(hand) : null,
    pose: hand ? indexOnly(hand) : false,
    fps,
    inferMs,
  };
  const { action, locked, stable, holdProgress, swipe, pointing, menu } = rules.update(frame);
  Object.assign(frame, { action, locked, stable, menu });
  // 批註、螢光筆模式下手沒比 1 也顯示雷射點（pen: false，不下筆），先看到指尖在哪再下筆
  const hover = !pointing && frame.indexTip && document.body.classList.contains('annotating');
  if (pointing) { if (frame.indexTip) updatePointer(frame.indexTip, true); } // 指著但這一幀沒偵測到手：停在原地，不提筆
  else if (hover) updatePointer(frame.indexTip, false);
  else updatePointer(null);

  draw(shown);
  label.textContent = frame.gesture
    ? `${frame.gesture}  ${(frame.score * 100).toFixed(0)}%  ·  傾斜 ${frame.tilt.toFixed(0)}°  ·  ${fps.toFixed(0)} FPS`
    : `沒偵測到手  ·  ${fps.toFixed(0)} FPS`;
  // 揮手診斷：最近 1.5 秒最大的一次水平移動與沒觸發的原因
  swipeEl.textContent = swipe
    ? `揮手 Δx ${swipe.dx.toFixed(2)}／${CONFIG.swipeMinDistance}  Δy ${swipe.dy.toFixed(2)}  ${Math.round(swipe.ms)} ms  ${swipe.reason}`
    : '';
  holdBar.style.width = `${holdProgress * 100}%`;
  if (action) {
    showLock(locked);
    flash(action);
    document.dispatchEvent(new CustomEvent('gesture-action', { detail: { action } }));
  }
  document.dispatchEvent(new CustomEvent('gesture-frame', { detail: frame }));
}

/**
 * 手掌傾斜角度（度）：手腕(0) → 中指根部(9) 與垂直向上的夾角。
 * 正值 = 手指朝講者的右邊。原始畫面未鏡像，講者的右邊在畫面左側（x 變小）。
 * x、y 是各自除以寬高的比例，要乘上長寬比才是真實角度。
 */
function handTilt(hand) {
  const aspect = video.videoWidth / video.videoHeight || 4 / 3;
  const vx = (hand[9].x - hand[0].x) * aspect, vy = hand[9].y - hand[0].y;
  return (Math.atan2(-vx, -vy) * 180) / Math.PI;
}

/**
 * 骨架判斷「只有食指伸直」：食指指尖離手腕比第二關節遠，中指、無名指、小指的指尖比第二關節近（彎起來），
 * 拇指收著（拇指尖離中指根部 < 0.7 個手掌長；比「食指＋拇指」時拇指張開，不算指著）。
 * 不看分類器信心值，手指朝哪個方向都算（Pointing_Up 只認往上指）。z 一起算，手指朝鏡頭時也比較準。
 */
function indexOnly(hand) {
  const aspect = video.videoWidth / video.videoHeight || 4 / 3;
  const d = (a, b) => Math.hypot((hand[a].x - hand[b].x) * aspect, hand[a].y - hand[b].y, (hand[a].z - hand[b].z) * aspect);
  const extended = d(0, 8) > d(0, 6) * 1.15;
  const curled = [[12, 10], [16, 14], [20, 18]].every(([tip, pip]) => d(0, tip) < d(0, pip) * 1.05);
  const thumbIn = d(4, 9) < d(0, 9) * 0.7; // ponytail: 固定比例，實測拇指收著仍被擋掉就調大
  return extended && curled && thumbIn;
}

function draw(hand) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!hand) return;
  drawer.drawConnectors(hand, GestureRecognizer.HAND_CONNECTIONS, { color: '#00e0ff', lineWidth: 3 });
  drawer.drawLandmarks(hand, { color: '#ff3366', lineWidth: 1, radius: 3 });
}

// 雷射筆：食指指尖 → 投影片 0～1 座標，平滑後以最多 pointerMaxHz 發出 gesture-pointer（null = 隱藏）
let pointer = null, lastPointerSent = 0, lastPen = true;
/** pen：這個點要不要下筆（批註、螢光筆模式才有作用）；false 只顯示雷射點 */
function updatePointer(tip, pen = true) {
  const now = performance.now();
  if (!tip) {
    if (pointer) document.dispatchEvent(new CustomEvent('gesture-pointer', { detail: null }));
    pointer = null;
    return;
  }
  const { x0, x1, y0, y1 } = CONFIG.pointerRegion;
  const clamp = (v) => Math.min(1, Math.max(0, v));
  // 人像全畫面時直接對到畫面上看得到的指尖（segment.js 提供），否則用 pointerRegion 放大到整張投影片
  const mapped = CONFIG.portrait.fingerToPage?.(tip);
  const target = mapped ? { x: clamp(mapped.x), y: clamp(mapped.y) }
    : { x: clamp((1 - tip.x - x0) / (x1 - x0)), y: clamp((tip.y - y0) / (y1 - y0)) }; // 1 - x：鏡像，手往右點往右
  const k = pointer ? CONFIG.pointerSmoothing : 0;
  pointer = { x: pointer ? pointer.x * k + target.x * (1 - k) : target.x, y: pointer ? pointer.y * k + target.y * (1 - k) : target.y };
  if (now - lastPointerSent < 1000 / CONFIG.pointerMaxHz && pen === lastPen) return; // 下筆／提筆馬上送，不等節流
  lastPointerSent = now;
  lastPen = pen;
  document.dispatchEvent(new CustomEvent('gesture-pointer', { detail: { ...pointer, pen } }));
}

function showLock(locked) {
  cam.classList.toggle('locked', locked);
}

const ACTION_TEXT = { next: '下一頁 ▶', prev: '◀ 上一頁', unlock: '🔓 已解鎖', lock: '🔒 已鎖定', autoLock: '🔒 自動鎖定', portrait: '👤 人像切換',
  menuOpen: '✌ 模式選單', menuLeft: '◀', menuRight: '▶', menuClose: '選單關閉', modeNormal: '普通模式', modeAnnotate: '✏ 批註模式', modeHighlight: '🖍 螢光筆模式', clearInk: '🧽 清除筆跡' };
let flashTimer;
function flash(action) {
  actionEl.textContent = ACTION_TEXT[action] ?? action;
  actionEl.classList.add('show');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => actionEl.classList.remove('show'), 800);
}

toggleBtn.addEventListener('click', () => (running ? stopGesture() : startGesture()));
