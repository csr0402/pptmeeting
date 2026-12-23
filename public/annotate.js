// 批註模式：在投影片上用畫筆標記；螢光筆模式：半透明粗筆（tool: 'hl'），疊在字上還看得到字。
// 手勢：比 ✌ 叫出模式選單（普通｜批註｜螢光筆｜清除），傾斜移游標、握拳確認（規則在 gesture-rules.js）；
//       批註模式下食指指向（Pointing_Up）就是下筆，換手勢或放下手就提筆。
// 滑鼠：批註模式下直接在投影片上拖曳。每頁的筆跡各自保留（只存在記憶體，重新整理就沒了）。
import { MENU } from './gesture-rules.js';
import { state } from './player.js';

const $ = (id) => document.getElementById(id);
const pageEl = $('page'), ink = $('ink'), ctx = ink.getContext('2d');
const toggleBtn = $('annotate-toggle'), hlBtn = $('highlight-toggle'), clearBtn = $('ink-clear'), menuEl = $('mode-menu');

const PEN = { color: '#ff1744', width: 0.006 }; // 線寬：投影片高度的比例
const HL = { color: '#ffeb3b', width: 0.035, alpha: 0.4 }; // 半透明：淺色、深色投影片上都看得到，字也透得出來
const drawing = () => mode === 'annotate' || mode === 'highlight';

let mode = 'normal';
const strokes = new Map(); // `${deckId}:${page}` → [{ pts: [[x, y], ...], tool? }]，座標是投影片的 0～1 比例；tool 'hl' = 螢光筆
let current = null;         // 正在畫的那一筆

const key = (deckId = state.deckId, page = state.page) => `${deckId}:${page}`;
const strokesAt = (k) => strokes.get(k) ?? strokes.set(k, []).get(k);

function redraw() {
  const W = Math.round(ink.clientWidth * devicePixelRatio), H = Math.round(ink.clientHeight * devicePixelRatio);
  if (ink.width !== W || ink.height !== H) { ink.width = W; ink.height = H; }
  ctx.clearRect(0, 0, W, H);
  for (const s of strokes.get(key()) ?? []) drawStroke(s, 0);
}

/** 從第 from 點開始畫（新增點時只補畫最後一段）。螢光筆是半透明，分段補畫接縫會變深，所以整頁重畫 */
function drawStroke(s, from) {
  if (s.tool === 'hl' && from > 0) { redraw(); return; }
  const W = ink.width, H = ink.height, p = s.pts, pen = s.tool === 'hl' ? HL : PEN;
  ctx.globalAlpha = pen.alpha ?? 1;
  ctx.strokeStyle = pen.color;
  ctx.fillStyle = pen.color;
  ctx.lineWidth = pen.width * H;
  ctx.lineCap = ctx.lineJoin = 'round';
  if (p.length === 1) { // 單點：畫一個圓點
    ctx.beginPath();
    ctx.arc(p[0][0] * W, p[0][1] * H, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(p[Math.max(0, from - 1)][0] * W, p[Math.max(0, from - 1)][1] * H);
  for (let i = Math.max(1, from); i < p.length; i++) ctx.lineTo(p[i][0] * W, p[i][1] * H);
  ctx.stroke();
}

function penMove(x, y) {
  if (!drawing()) return;
  const start = !current;
  const tool = mode === 'highlight' ? 'hl' : undefined;
  if (start) {
    current = tool ? { pts: [[x, y]], tool } : { pts: [[x, y]] };
    strokesAt(key()).push(current);
    drawStroke(current, 0);
  } else {
    current.pts.push([x, y]);
    drawStroke(current, current.pts.length - 1);
  }
  document.dispatchEvent(new CustomEvent('ink-change', { detail: { page: state.page, start, pts: [[x, y]], ...(start && tool ? { tool } : {}) } }));
}
const penUp = () => { current = null; };

export function setMode(m) {
  mode = m;
  penUp();
  document.body.classList.toggle('annotating', drawing());
  toggleBtn.setAttribute('aria-pressed', String(m === 'annotate'));
  hlBtn.setAttribute('aria-pressed', String(m === 'highlight'));
}

export function clearInk() {
  penUp();
  strokes.clear();
  redraw();
  document.dispatchEvent(new CustomEvent('ink-cleared'));
}

// --- 會議同步（meeting.js）---
/** 收到講者的筆跡：start = 新的一筆，否則接在最後一筆後面 */
export function addInk(deckId, { page, start, pts, tool }) {
  const list = strokesAt(key(deckId, page));
  if (start || !list.length) list.push(tool === 'hl' ? { pts: [], tool } : { pts: [] });
  const s = list.at(-1), from = s.pts.length;
  for (const p of pts) s.pts.push(p);
  if (key(deckId, page) === key()) drawStroke(s, from);
}

/** 中途加入：換成伺服器上的整份筆跡 { 頁碼: [{ pts }] } */
export function loadInk(deckId, ink) {
  penUp();
  strokes.clear();
  for (const [page, list] of Object.entries(ink)) strokes.set(key(deckId, page), list);
  redraw();
}

/** 某份簡報的所有筆跡 [{ page, pts, tool? }] */
export function getInk(deckId) {
  return [...strokes].filter(([k]) => k.startsWith(`${deckId}:`))
    .flatMap(([k, list]) => list.map(({ pts, tool }) => ({ page: Number(k.split(':')[1]), pts, ...(tool ? { tool } : {}) })));
}

// --- 手勢 ---
// pen: false = 手沒比 1，只顯示雷射點、不下筆
document.addEventListener('gesture-pointer', ({ detail }) => (detail?.pen !== false && detail ? penMove(detail.x, detail.y) : penUp()));
document.addEventListener('gesture-action', ({ detail: { action } }) => {
  if (action === 'modeNormal') setMode('normal');
  else if (action === 'modeAnnotate') setMode('annotate');
  else if (action === 'modeHighlight') setMode('highlight');
  else if (action === 'clearInk') clearInk();
});

// 模式選單：gesture-frame 帶著選單狀態，開著就顯示並標出游標所在的選項
const items = MENU.map((m) => menuEl.querySelector(`[data-mode="${m}"]`));
function showMenu(menu) {
  menuEl.hidden = !menu;
  if (!menu) return;
  items.forEach((el, i) => {
    el.classList.toggle('selected', MENU[i] === menu.choice);
    el.classList.toggle('current', MENU[i] === mode);
  });
}
document.addEventListener('gesture-frame', ({ detail }) => showMenu(detail.menu));
document.addEventListener('gesture-stopped', () => { showMenu(null); penUp(); });

// --- 滑鼠 ---
function toPage(e) {
  const r = ink.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}
ink.addEventListener('pointerdown', (e) => {
  if (!drawing() || e.button !== 0) return;
  ink.setPointerCapture(e.pointerId);
  penMove(...toPage(e));
});
ink.addEventListener('pointermove', (e) => { if (current && ink.hasPointerCapture(e.pointerId)) penMove(...toPage(e)); });
ink.addEventListener('pointerup', penUp);
ink.addEventListener('pointercancel', penUp);

// --- 換頁、縮放 ---
for (const t of ['slide-change', 'deck-change']) document.addEventListener(t, () => { penUp(); redraw(); });
new ResizeObserver(redraw).observe(pageEl);

// --- 工具列與鍵盤 ---
toggleBtn.addEventListener('click', () => { setMode(mode === 'annotate' ? 'normal' : 'annotate'); toggleBtn.blur(); });
hlBtn.addEventListener('click', () => { setMode(mode === 'highlight' ? 'normal' : 'highlight'); hlBtn.blur(); });
clearBtn.addEventListener('click', () => { clearInk(); clearBtn.blur(); });
document.addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, select, textarea') || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === 'a' || e.key === 'A') setMode(mode === 'annotate' ? 'normal' : 'annotate');
  else if (e.key === 'h' || e.key === 'H') setMode(mode === 'highlight' ? 'normal' : 'highlight');
  else if (e.key === 'c' || e.key === 'C') clearInk();
});
