// 人像模組（FR-20～23）：MediaPipe Image Segmenter 摳出講者，畫在簡報最上層的透明 canvas。
// 簡報 DOM 圖層完全不動；canvas 設 pointer-events: none，點擊穿透到超連結與影片（FR-23）。
// 攝影機與手勢共用（gesture.js 的 useCamera），每幀由 camera-frame 事件驅動。
import { FilesetResolver, ImageSegmenter } from '/mediapipe/vision_bundle.mjs';
import { CONFIG, useCamera } from './gesture.js';

const P = CONFIG.portrait;
const $ = (id) => document.getElementById(id);
const out = $('portrait'), toggleBtn = $('portrait-toggle'), statusEl = $('status');
const octx = out.getContext('2d');

// 分割輸入：先縮到 segWidth×segHeight 再送模型，遮罩也是這個大小
const segIn = document.createElement('canvas');
const sctx = segIn.getContext('2d', { willReadFrequently: true });
const maskCanvas = document.createElement('canvas');
const mctx = maskCanvas.getContext('2d');
let maskImg = null;

let segmenter = null;
let on = false, starting = false;
let lastTs = -1;
let hasMask = false;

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
    statusEl.textContent = `人像無法啟動：${e.message}`;
    return;
  }
  starting = false;
  for (const c of [segIn, maskCanvas]) { c.width = P.segWidth; c.height = P.segHeight; }
  maskImg = mctx.createImageData(P.segWidth, P.segHeight);
  hasMask = false;
  lastTs = -1;
  on = true;
  out.hidden = false;
}

export function stopPortrait() {
  if (!on) return;
  on = false;
  toggleBtn.setAttribute('aria-pressed', 'false');
  useCamera('portrait', false);
  out.hidden = true;
  octx.clearRect(0, 0, out.width, out.height);
}

/** 跑一次分割，信心值遮罩 → maskCanvas 的 alpha */
function segment(video, t) {
  const ts = Math.max(t, lastTs + 1); // 時間戳要遞增
  lastTs = ts;
  sctx.drawImage(video, 0, 0, segIn.width, segIn.height);
  const result = segmenter.segmentForVideo(segIn, ts);
  const mask = result.confidenceMasks?.[0];
  if (mask) {
    const conf = mask.getAsFloat32Array();
    const px = maskImg.data;
    for (let i = 0; i < conf.length; i++) {
      px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255;
      px[i * 4 + 3] = conf[i] * 255;
    }
    mctx.putImageData(maskImg, 0, 0);
    hasMask = true;
  }
  result.close();
}

/** 合成：鏡像的攝影機畫面，用遮罩當 alpha（destination-in），畫在透明 canvas */
function composite(video) {
  const W = out.clientWidth * devicePixelRatio | 0, H = out.clientHeight * devicePixelRatio | 0;
  if (out.width !== W || out.height !== H) { out.width = W; out.height = H; }
  octx.clearRect(0, 0, W, H);
  if (!hasMask || !W || !H) return;
  // 全畫面：攝影機畫面縮放到投影片高度，水平置中、貼齊底部
  const h = H, w = h * video.videoWidth / video.videoHeight, x = (W - w) / 2, y = H - h;
  octx.save();
  octx.setTransform(-1, 0, 0, 1, W, 0); // 水平鏡像，跟手勢小視窗一樣
  const mx = W - x - w;                  // 鏡像座標系裡的 x
  octx.drawImage(video, mx, y, w, h);
  octx.globalCompositeOperation = 'destination-in';
  octx.drawImage(maskCanvas, mx, y, w, h);
  octx.restore();
}

document.addEventListener('camera-frame', ({ detail }) => {
  if (!on) return;
  if (detail.segment) segment(detail.video, detail.t);
  composite(detail.video);
});
document.addEventListener('camera-stopped', stopPortrait); // 手勢改用影片檔時攝影機被關掉

toggleBtn.addEventListener('click', () => (on ? stopPortrait() : startPortrait()));
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, select, textarea') || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === 'p' || e.key === 'P') on ? stopPortrait() : startPortrait();
});
