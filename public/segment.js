// 人像模組（FR-20～23）：MediaPipe Image Segmenter 摳出講者，畫在簡報最上層的透明 canvas。
// 簡報 DOM 圖層完全不動；canvas 設 pointer-events: none，點擊穿透到超連結與影片（FR-23）。
// 攝影機與手勢共用（gesture.js 的 useCamera），每幀由 camera-frame 事件驅動。
import { FilesetResolver, ImageSegmenter } from '/mediapipe/vision_bundle.mjs';
import { CONFIG, useCamera } from './gesture.js';
import { ema, threshold, erodeDilate } from './mask-ops.js';

const P = CONFIG.portrait;
const $ = (id) => document.getElementById(id);
const out = $('portrait'), toggleBtn = $('portrait-toggle'), statusEl = $('status');
const layoutSel = $('portrait-layout'), opacityIn = $('portrait-opacity'), segLive = $('seg-live'), altBox = $('seg-alt');
const octx = out.getContext('2d');

// 分割輸入：先縮到 segWidth×segHeight 再送模型，遮罩也是這個大小
const segIn = document.createElement('canvas');
const sctx = segIn.getContext('2d', { willReadFrequently: true });
const maskCanvas = document.createElement('canvas');
const mctx = maskCanvas.getContext('2d');
// 羽化：遮罩先畫到加邊框的 padCanvas（邊緣往外延伸，畫面邊上的人不會被模糊掉一圈），再用 blur 畫到 featherCanvas
const padCanvas = document.createElement('canvas'), pctx = padCanvas.getContext('2d');
const featherCanvas = document.createElement('canvas'), fctx = featherCanvas.getContext('2d');
let maskImg = null;
let rawMask = null, procMask = null, prevMask = null, tmpMask = null; // Float32Array，segWidth×segHeight

let segmenter = null;
let on = false, starting = false;
let lastTs = -1;
let hasMask = false;
// 效能量測（第 4 段）：segMs = 模型推論＋讀回遮罩，postMs = 邊緣處理，segFps = 實際分割幀率（指數平均）
export const perf = { segMs: 0, postMs: 0, segFps: 0 };
let lastSegAt = 0;

async function createSegmenter() {
  const fileset = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: P.modelUrl, delegate },
    runningMode: 'VIDEO',
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  });
  try {
    return await ImageSegmenter.createFromOptions(fileset, opts(P.delegate));
  } catch (e) {
    console.warn('人像 GPU 初始化失敗，改用 CPU：', e);
    return ImageSegmenter.createFromOptions(fileset, opts('CPU'));
  }
}

export async function startPortrait() {
  if (on || starting) return;
  starting = true;
  toggleBtn.setAttribute('aria-pressed', 'true');
  layoutSel.value = P.layout;
  try {
    if (!segmenter) {
      statusEl.textContent = '載入人像模型…';
      segmenter = await createSegmenter();
    }
    await useCamera('portrait', true);
    statusEl.textContent = '';
  } catch (e) {
    starting = false;
    toggleBtn.setAttribute('aria-pressed', 'false');
    layoutSel.value = 'off';
    statusEl.textContent = `人像無法啟動：${e.message}`;
    return;
  }
  starting = false;
  for (const c of [segIn, maskCanvas]) { c.width = P.segWidth; c.height = P.segHeight; }
  maskImg = mctx.createImageData(P.segWidth, P.segHeight);
  const n = P.segWidth * P.segHeight;
  rawMask = new Float32Array(n); procMask = new Float32Array(n); prevMask = null; tmpMask = new Float32Array(n);
  hasMask = false;
  lastTs = -1;
  lastSegAt = 0;
  perf.segFps = 0;
  on = true;
  out.hidden = false;
}

export function stopPortrait() {
  if (!on) return;
  on = false;
  toggleBtn.setAttribute('aria-pressed', 'false');
  layoutSel.value = 'off';
  useCamera('portrait', false);
  out.hidden = true;
  octx.clearRect(0, 0, out.width, out.height);
}

/** 跑一次分割；信心值遮罩經邊緣處理（EMA → 去雜點 → 羽化）後成為合成用的 alpha */
function segment(video, t) {
  const ts = Math.max(t, lastTs + 1); // 時間戳要遞增
  lastTs = ts;
  const t0 = performance.now();
  sctx.drawImage(video, 0, 0, segIn.width, segIn.height);
  const result = segmenter.segmentForVideo(segIn, ts);
  const mask = result.confidenceMasks?.[0];
  if (mask) rawMask.set(mask.getAsFloat32Array());
  result.close();
  const t1 = performance.now();
  if (mask) {
    processMask();
    hasMask = true;
  }
  const now = performance.now();
  perf.segMs = t1 - t0;
  perf.postMs = now - t1;
  if (lastSegAt) perf.segFps = perf.segFps ? perf.segFps * 0.9 + (1000 / (now - lastSegAt)) * 0.1 : 1000 / (now - lastSegAt);
  lastSegAt = now;
  segLive.textContent = `人像：分割 ${perf.segMs.toFixed(1)} ms・邊緣處理 ${perf.postMs.toFixed(1)} ms・${perf.segFps.toFixed(1)} FPS`;
}

function processMask() {
  const E = P.edge, w = P.segWidth, h = P.segHeight;
  // 1. 時間平滑：跟上一幀（處理前、去雜點前）加權平均，減少邊緣閃爍
  if (E.ema.enabled) {
    ema(rawMask, prevMask, E.ema.alpha, procMask);
    prevMask = (prevMask ?? new Float32Array(procMask.length));
    prevMask.set(procMask);
  } else {
    procMask.set(rawMask);
    prevMask = null;
  }
  // 2. 去雜點：閾值 + 侵蝕／膨脹
  if (E.denoise.enabled) {
    threshold(procMask, E.denoise.threshold);
    erodeDilate(procMask, w, h, E.denoise.erode, E.denoise.dilate, tmpMask);
  }
  const px = maskImg.data;
  for (let i = 0; i < procMask.length; i++) {
    px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255;
    px[i * 4 + 3] = procMask[i] * 255;
  }
  mctx.putImageData(maskImg, 0, 0);
  // 3. 羽化：模糊遮罩，邊緣由硬變軟
  if (E.feather.enabled && E.feather.blur > 0) {
    const pad = Math.ceil(E.feather.blur * 3);
    if (padCanvas.width !== w + pad * 2 || padCanvas.height !== h + pad * 2) {
      for (const c of [padCanvas, featherCanvas]) { c.width = w + pad * 2; c.height = h + pad * 2; }
    } else {
      pctx.clearRect(0, 0, padCanvas.width, padCanvas.height);
      fctx.clearRect(0, 0, featherCanvas.width, featherCanvas.height);
    }
    pctx.drawImage(maskCanvas, 0, 0, w + pad * 2, h + pad * 2); // 拉伸版墊底＝邊緣往外延伸
    pctx.clearRect(pad, pad, w, h);
    pctx.drawImage(maskCanvas, pad, pad);
    fctx.filter = `blur(${E.feather.blur}px)`;
    fctx.drawImage(padCanvas, 0, 0);
  }
}

/** 處理後的遮罩（羽化開啟時含邊框，回傳來源矩形） */
function finalMask() {
  const E = P.edge;
  if (!(E.feather.enabled && E.feather.blur > 0)) return [maskCanvas, 0, 0, P.segWidth, P.segHeight];
  const pad = Math.ceil(E.feather.blur * 3);
  return [featherCanvas, pad, pad, P.segWidth, P.segHeight];
}

/** 合成：鏡像的攝影機畫面，用遮罩當 alpha（destination-in），畫在透明 canvas */
function composite(video) {
  const W = out.clientWidth * devicePixelRatio | 0, H = out.clientHeight * devicePixelRatio | 0;
  if (out.width !== W || out.height !== H) { out.width = W; out.height = H; }
  octx.clearRect(0, 0, W, H);
  if (!hasMask || !W || !H) return;
  const { x, y, w, h } = placement(W, H, video.videoWidth / video.videoHeight);
  octx.save();
  octx.setTransform(-1, 0, 0, 1, W, 0); // 水平鏡像，跟手勢小視窗一樣
  const mx = W - x - w;                  // 鏡像座標系裡的 x
  octx.drawImage(video, mx, y, w, h);
  octx.globalCompositeOperation = 'destination-in';
  octx.drawImage(...finalMask(), mx, y, w, h);
  octx.restore();
}

/** 版面：全畫面 = 縮放到投影片高度、水平置中貼齊底部；角落 = 左下角縮小 */
function placement(W, H, aspect) {
  if (P.layout === 'corner') {
    const m = P.corner.margin * H, h = P.corner.height * H;
    return { x: m, y: H - m - h, w: h * aspect, h };
  }
  return { x: (W - H * aspect) / 2, y: 0, w: H * aspect, h: H };
}

/** 切換版面：'off' 關閉人像，其他值設定版面（人像沒開就順便開） */
export function setLayout(layout) {
  if (layout === 'off') return stopPortrait();
  P.layout = layout;
  layoutSel.value = layout;
  if (!on) startPortrait();
}

export function setOpacity(v) {
  P.opacity = Math.min(1, Math.max(0, Math.round(v * 20) / 20));
  opacityIn.value = P.opacity * 100;
  out.style.opacity = P.opacity;
}

document.addEventListener('camera-frame', ({ detail }) => {
  if (!on) return;
  if (detail.segment) segment(detail.video, detail.t);
  composite(detail.video);
});
document.addEventListener('camera-stopped', stopPortrait); // 手勢改用影片檔時攝影機被關掉

toggleBtn.addEventListener('click', () => (on ? stopPortrait() : startPortrait()));
layoutSel.addEventListener('change', () => { setLayout(layoutSel.value); layoutSel.blur(); }); // blur：方向鍵留給翻頁
opacityIn.addEventListener('input', () => setOpacity(opacityIn.value / 100));
opacityIn.addEventListener('change', () => opacityIn.blur());
layoutSel.value = 'off';
setOpacity(P.opacity);
const LAYOUTS = ['full', 'corner', 'off'];

altBox.checked = P.alternateFrames;
altBox.addEventListener('change', () => { P.alternateFrames = altBox.checked; altBox.blur(); });

// 除錯面板的邊緣處理開關與參數：data-edge="ema.alpha" 對應 CONFIG.portrait.edge.ema.alpha，雙向同步
for (const el of document.querySelectorAll('[data-edge]')) {
  const [group, key] = el.dataset.edge.split('.');
  const box = el.type === 'checkbox';
  if (box) el.checked = P.edge[group][key]; else el.value = P.edge[group][key];
  el.addEventListener('change', () => {
    const v = box ? el.checked : Number(el.value);
    if (!box && !Number.isFinite(v)) return;
    P.edge[group][key] = v;
    if (group === 'ema') prevMask = null; // 開關或改 α 時重新開始平滑
    el.blur();
  });
}
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, select, textarea') || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === 'p' || e.key === 'P') on ? stopPortrait() : startPortrait();
  else if (e.key === 'l' || e.key === 'L') setLayout(LAYOUTS[(LAYOUTS.indexOf(on ? P.layout : 'off') + 1) % 3]);
  else if (e.key === '[') setOpacity(P.opacity - 0.1);
  else if (e.key === ']') setOpacity(P.opacity + 0.1);
});
