// 遮罩邊緣處理（FR-22）的純運算部分，在低解析度信心值遮罩（0～1 的 Float32Array）上做。
// 順序：時間平滑（EMA）→ 去雜點（閾值 + 侵蝕 / 膨脹）。羽化是 canvas blur，在 segment.js。

/** EMA：out = alpha × 這幀 + (1 − alpha) × 上一幀。prev 為 null 時直接複製 */
export function ema(cur, prev, alpha, out = new Float32Array(cur.length)) {
  if (!prev) { out.set(cur); return out; }
  for (let i = 0; i < cur.length; i++) out[i] = alpha * cur[i] + (1 - alpha) * prev[i];
  return out;
}

/** 低於閾值的像素歸零（去掉低信心的雜點、背景殘影） */
export function threshold(m, t) {
  for (let i = 0; i < m.length; i++) if (m[i] < t) m[i] = 0;
  return m;
}

/** 3×3 灰階侵蝕（取最小）或膨脹（取最大），可分離成水平、垂直兩趟；tmp 為同大小暫存 */
function morph(m, w, h, pick, tmp) {
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      let v = m[r + x];
      if (x > 0) v = pick(v, m[r + x - 1]);
      if (x < w - 1) v = pick(v, m[r + x + 1]);
      tmp[r + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = tmp[i];
      if (y > 0) v = pick(v, tmp[i - w]);
      if (y < h - 1) v = pick(v, tmp[i + w]);
      m[i] = v;
    }
  }
  return m;
}

/** 先侵蝕 erode 次（去掉孤立雜點）再膨脹 dilate 次（把人形補回來）＝ 形態學開運算 */
export function erodeDilate(m, w, h, erode, dilate, tmp = new Float32Array(m.length)) {
  for (let i = 0; i < erode; i++) morph(m, w, h, Math.min, tmp);
  for (let i = 0; i < dilate; i++) morph(m, w, h, Math.max, tmp);
  return m;
}
