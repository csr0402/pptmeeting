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

  // 防誤觸（規格書第 6 節）— 里程碑 5 使用
  minConfidence: 0.8,           // 靜態手勢信心值門檻（規格書）
  palmMinConfidence: 0.6,       // Open_Palm（解鎖、揮手）的門檻；實測信心值多在 0.6～0.8，用 0.8 很難解鎖
  stableFrames: 5,              // 連續幾幀同一結果才算數
  cooldownMs: 800,              // 觸發後冷卻
  autoLockMs: 10_000,           // 多久沒觸發動作就自動鎖回
  palmHoldMs: 1000,             // 張開手掌停留多久切換鎖定
  palmHoldMaxMove: 0.05,        // 停留期間手腕可移動的範圍（畫面寬比例），超過就重算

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

export async function startGesture() {
  if (running || video.srcObject) return;
  document.body.classList.add('gesture-on');
  toggleBtn.setAttribute('aria-pressed', 'true');
  try {
    label.textContent = '開啟攝影機…';
    video.srcObject = await navigator.mediaDevices.getUserMedia({
      video: { width: CONFIG.camera.width, height: CONFIG.camera.height }, audio: false,
    });
    await video.play();
    if (!recognizer) {
      label.textContent = '載入手勢模型…';
      recognizer = await createRecognizer();
    }
  } catch (e) {
    stopGesture(`無法啟動：${e.message}`);
    return;
  }
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  rules = createRules(CONFIG); // 每次開啟都從鎖定開始
  showLock(true);
  running = true;
  video.requestVideoFrameCallback(onFrame);
}

/** 關閉手勢模式；有 errorMsg 時小視窗留著顯示錯誤 */
export function stopGesture(errorMsg) {
  running = false;
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  document.body.classList.toggle('gesture-on', Boolean(errorMsg));
  toggleBtn.setAttribute('aria-pressed', 'false');
  label.textContent = errorMsg ?? '';
}

function onFrame(now) {
  if (!running) return;
  const ts = Math.max(now, lastTs + 1); // MediaPipe 要求時間戳遞增
  lastTs = ts;
  const result = recognizer.recognizeForVideo(video, ts);

  // FPS：指數移動平均
  if (lastFrameAt) fps = fps ? fps * 0.9 + (1000 / (now - lastFrameAt)) * 0.1 : 1000 / (now - lastFrameAt);
  lastFrameAt = now;

  const hand = result.landmarks[0];
  const top = result.gestures[0]?.[0]; // { categoryName, score }
  const frame = {
    t: now,
    gesture: hand ? top?.categoryName ?? 'None' : null, // null = 沒偵測到手
    score: top?.score ?? 0,
    wrist: hand ? { x: hand[0].x, y: hand[0].y } : null, // 原始座標（未鏡像）
    indexTip: hand ? { x: hand[8].x, y: hand[8].y } : null,
    tilt: hand ? handTilt(hand) : null,
    fps,
  };
  const { action, locked, holdProgress, swipe } = rules.update(frame);
  Object.assign(frame, { action, locked });

  draw(hand);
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

  video.requestVideoFrameCallback(onFrame);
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

function draw(hand) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!hand) return;
  drawer.drawConnectors(hand, GestureRecognizer.HAND_CONNECTIONS, { color: '#00e0ff', lineWidth: 3 });
  drawer.drawLandmarks(hand, { color: '#ff3366', lineWidth: 1, radius: 3 });
}

function showLock(locked) {
  cam.classList.toggle('locked', locked);
}

const ACTION_TEXT = { next: '下一頁 ▶', prev: '◀ 上一頁', unlock: '🔓 已解鎖', lock: '🔒 已鎖定', autoLock: '🔒 自動鎖定' };
let flashTimer;
function flash(action) {
  actionEl.textContent = ACTION_TEXT[action] ?? action;
  actionEl.classList.add('show');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => actionEl.classList.remove('show'), 800);
}

toggleBtn.addEventListener('click', () => (running ? stopGesture() : startGesture()));
