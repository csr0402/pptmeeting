// 除錯面板與實測紀錄（規格書第 8 節 T-03～T-06 的資料來源）。
// 只聽 gesture-frame / gesture-started / gesture-stopped 事件，不碰手勢模組內部。
// 人像開啟時，每列另外記錄分割耗時與邊緣處理設定（T-09、T-10）。
import { CONFIG, startGesture } from './gesture.js';
import { perf } from './segment.js';

const $ = (id) => document.getElementById(id);
const panel = $('debug'), out = $('dbg-live'), recBtn = $('dbg-rec'), stats = $('dbg-stats');
const labelSel = $('dbg-label');

// 標註：按數字鍵設定「現在正確的答案」，寫進 CSV 的 label 欄
const LABELS = ['None', 'Open_Palm', 'Pointing_Up', 'Closed_Fist', 'Next', 'Prev'];
labelSel.innerHTML = '<option value="">（未標註）</option>' +
  LABELS.map((l, i) => `<option value="${l}">${i}：${l}</option>`).join('');

const COLUMNS = ['timestamp', 't_ms', 'source', 'media_time_s', 'label', 'gesture', 'score', 'stable',
  'tilt_deg', 'wrist_x', 'wrist_y', 'locked', 'triggered', 'action', 'fps', 'infer_ms',
  'portrait', 'seg_ms', 'seg_post_ms', 'seg_fps', 'seg_alternate', 'seg_ema', 'seg_threshold', 'seg_erode', 'seg_dilate', 'seg_blur'];

/** 人像欄位：人像關閉時全空；邊緣處理關閉的項目記 off */
function portraitCols() {
  if (!perf.on) return [0, '', '', '', '', '', '', '', '', ''];
  const { ema, denoise, feather } = CONFIG.portrait.edge;
  const off = (on, v) => (on ? v : 'off');
  return [1, fmt(perf.segMs, 2), fmt(perf.postMs, 2), fmt(perf.segFps, 2), CONFIG.portrait.alternateFrames ? 1 : 0,
    off(ema.enabled, ema.alpha), off(denoise.enabled, denoise.threshold), off(denoise.enabled, denoise.erode),
    off(denoise.enabled, denoise.dilate), off(feather.enabled, feather.blur)];
}

let rows = [];
let recording = false;
let recStart = 0;
let fpsSum = 0;
let actions = 0;

function setRecording(on) {
  recording = on;
  recBtn.textContent = on ? '■ 停止記錄（R）' : '● 開始記錄（R）';
  panel.classList.toggle('recording', on);
}

const fmt = (v, d) => (v == null ? '' : v.toFixed(d));

document.addEventListener('gesture-frame', ({ detail: f }) => {
  out.textContent = [
    `FPS ${fmt(f.fps, 1)}　推論 ${fmt(f.inferMs, 1)} ms`,
    `手勢 ${f.gesture ?? '（沒偵測到手）'}　${f.gesture ? `${(f.score * 100).toFixed(0)}%` : ''}`,
    `確認 ${f.stable ?? '-'}　傾斜 ${f.tilt == null ? '-' : `${f.tilt.toFixed(0)}°`}`,
    `狀態 ${f.locked ? '🔒 鎖定' : '🔓 解鎖'}${f.action ? `　→ ${f.action}` : ''}`,
  ].join('\n');

  if (!recording) return;
  if (!rows.length) recStart = performance.now();
  rows.push([
    new Date().toISOString(),
    Math.round(performance.now() - recStart), // 牆上時間；影片檔的影片時間看 media_time_s
    f.source,
    fmt(f.mediaTime, 3),
    labelSel.value,
    f.gesture ?? 'NoHand',
    fmt(f.score, 4),
    f.stable ?? '',
    fmt(f.tilt, 1),
    fmt(f.wrist?.x, 4),
    fmt(f.wrist?.y, 4),
    f.locked ? 1 : 0,
    f.action ? 1 : 0,
    f.action ?? '',
    fmt(f.fps, 2),
    fmt(f.inferMs, 2),
    ...portraitCols(),
  ]);
  fpsSum += f.fps;
  if (f.action) actions++;
  if (rows.length % 10 === 0 || f.action) showStats();
});

function showStats() {
  const secs = rows.length ? rows.at(-1)[1] / 1000 : 0;
  stats.textContent = `${rows.length} 幀・${secs.toFixed(0)} 秒・觸發 ${actions} 次・平均 ${rows.length ? (fpsSum / rows.length).toFixed(1) : '-'} FPS`;
}

function clearRows() {
  rows = [];
  fpsSum = 0;
  actions = 0;
  showStats();
}

function exportCsv() {
  if (!rows.length) return;
  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const csv = [COLUMNS, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' })); // BOM：Excel 才認得 UTF-8
  a.download = `gesture-log-${stamp}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// 影片檔：檔名開頭是標籤名稱時自動帶入（例如 Open_Palm_小明_亮_0.5m.mp4）
$('dbg-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const auto = LABELS.find((l) => file.name.toLowerCase().startsWith(l.toLowerCase()));
  if (auto) labelSel.value = auto;
  startGesture(file);
  e.target.value = '';
});
document.addEventListener('gesture-started', ({ detail }) => {
  if (detail.source !== 'camera' && $('dbg-autorec').checked) setRecording(true);
});
document.addEventListener('gesture-stopped', ({ detail }) => {
  if (detail.source !== 'camera' && recording) setRecording(false); // 影片播完自動停止記錄
  showStats();
});

$('dbg-mirrored').addEventListener('change', (e) => { CONFIG.fileMirrored = e.target.checked; });
$('dbg-fps').addEventListener('change', (e) => { CONFIG.fileFps = Number(e.target.value) || 30; });
recBtn.addEventListener('click', () => setRecording(!recording));
$('dbg-export').addEventListener('click', exportCsv);
$('dbg-clear').addEventListener('click', clearRows);
$('debug-toggle').addEventListener('click', () => {
  const open = panel.toggleAttribute('hidden') === false;
  $('debug-toggle').setAttribute('aria-pressed', String(open));
});

// 快捷鍵（面板開著時）：0～5 標註、- 取消標註、R 開始/停止記錄
document.addEventListener('keydown', (e) => {
  if (panel.hidden || e.target.matches?.('input, select, textarea') || e.ctrlKey || e.altKey || e.metaKey) return;
  if (/^[0-9]$/.test(e.key) && LABELS[e.key]) labelSel.value = LABELS[e.key];
  else if (e.key === '-') labelSel.value = '';
  else if (e.key === 'r' || e.key === 'R') setRecording(!recording);
  else return;
  e.preventDefault();
});

showStats();
