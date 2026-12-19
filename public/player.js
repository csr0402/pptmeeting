// 簡報播放器：PDF.js 顯示、連結層、翻頁。
// 所有翻頁都經過 goToPage(page, source)。會議同步在 meeting.js，只用這裡匯出的函式和 DOM 事件。
import * as pdfjsLib from '/pdfjs/build/pdf.mjs';

globalThis.pdfjsLib = pdfjsLib; // pdf_viewer.mjs 需要
const { PDFLinkService, LinkTarget, EventBus } = await import('/pdfjs/web/pdf_viewer.mjs');
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';

const $ = (id) => document.getElementById(id);
const stage = $('stage'), pageEl = $('page'), canvas = $('canvas'), annotDiv = $('annotations');

export const state = {
  deckId: null, pdf: null, meta: null, page: 1,
  readOnly: false, // 與會者：只有 source 為 'remote' 的翻頁有效
  room: null,      // 會議中的講者：{ uploadUrl, headers }
};

export function setReadOnly(on) {
  state.readOnly = on;
  document.body.classList.toggle('viewer', on);
  for (const v of videosEl.querySelectorAll('video')) v.controls = !on; // 主講者換人時更新
}

// 外部連結開新分頁；內部連結（跳到第 N 頁）也走 goToPage
const linkService = new PDFLinkService({ eventBus: new EventBus(), externalLinkTarget: LinkTarget.BLANK });
linkService.setViewer({
  get currentPageNumber() { return state.page; },
  set currentPageNumber(n) { goToPage(n, 'key'); },
  scrollPageIntoView: ({ pageNumber }) => goToPage(pageNumber, 'key'),
  pageLabelToPageNumber: () => null,
  pagesRotation: 0,
  isInPresentationMode: false,
});

let loadSeq = 0;
export async function loadDeck(deckId, page = 1) {
  const seq = ++loadSeq;
  const [pdf, meta] = await Promise.all([
    pdfjsLib.getDocument({
      url: `/decks/${deckId}/deck.pdf`,
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, // 中文字型的 PDF 需要
      standardFontDataUrl: '/pdfjs/standard_fonts/',
    }).promise,
    fetch(`/decks/${deckId}/meta.json`).then((r) => r.json()),
  ]);
  if (seq !== loadSeq) return pdf.loadingTask.destroy(); // 載入期間又換了簡報
  state.pdf?.loadingTask.destroy();
  clearVideos();
  Object.assign(state, { deckId, pdf, meta, page: Math.min(Math.max(1, page), pdf.numPages) });
  linkService.setDocument(pdf);
  document.dispatchEvent(new CustomEvent('deck-change', { detail: { deckId } }));
  await render();
}

/** 唯一的翻頁入口。source: "gesture" | "key" | "remote"（會議中講者翻頁） */
export function goToPage(page, source) {
  if (!state.pdf || (state.readOnly && source !== 'remote')) return;
  page = Math.min(Math.max(1, page), state.pdf.numPages);
  if (page === state.page) return;
  const from = state.page;
  state.page = page;
  clearVideos(); // 立刻停掉舊頁的影片，不等新頁畫完
  render(transitionFor(from, page));
  document.dispatchEvent(new CustomEvent('slide-change', { detail: { page, source } }));
}

let renderTask = null;
let renderSeq = 0;
async function render(transition = null) {
  const seq = ++renderSeq;
  const page = await state.pdf.getPage(state.page);
  if (seq !== renderSeq) return; // 已有更新的翻頁

  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(stage.clientWidth / base.width, stage.clientHeight / base.height) * 0.98;
  const viewport = page.getViewport({ scale });
  const dpr = window.devicePixelRatio || 1;

  // 同一個 canvas 不能同時 render：先取消舊的並等它真的結束
  if (renderTask) {
    renderTask.cancel();
    await renderTask.promise.catch(() => {});
    if (seq !== renderSeq) return;
  }
  const ghost = transition && pageEl.classList.contains('loaded') ? snapshot() : null;
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  pageEl.style.setProperty('--total-scale-factor', scale);
  pageEl.style.setProperty('--scale-factor', scale);

  renderTask = page.render({
    canvasContext: canvas.getContext('2d'),
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
  });
  try {
    await renderTask.promise;
  } catch (e) {
    ghost?.remove();
    if (e.name !== 'RenderingCancelledException') throw e;
    return;
  }
  if (seq !== renderSeq) return ghost?.remove();
  if (ghost) playTransition(ghost, transition);

  annotDiv.replaceChildren();
  const layer = new pdfjsLib.AnnotationLayer({
    div: annotDiv, page, viewport: viewport.clone({ dontFlip: true }), linkService,
    accessibilityManager: null, annotationCanvasMap: null, annotationEditorUIManager: null, structTreeLayer: null,
  });
  await layer.render({ annotations: await page.getAnnotations(), renderForms: false, enableScripting: false });

  if (videosEl.dataset.page !== String(state.page)) renderVideos(); // resize 時不重建，播放不中斷
  pageEl.classList.add('loaded');
  $('page-num').textContent = `${state.page} / ${state.pdf.numPages}`;
}

// --- 換頁轉場（FR-19）：舊頁拍成 ghost canvas，新頁畫在底下，再用 Web Animations（CSS 屬性動畫）演出 ---
const SUPPORTED = new Set(['fade', 'push', 'wipe', 'cover', 'pull', 'split', 'zoom', 'cut']);
const DIRS = { l: [-1, 0], r: [1, 0], u: [0, -1], d: [0, 1], lu: [-1, -1], ru: [1, -1], ld: [-1, 1], rd: [1, 1] };
let running = [];

/** 往後翻用目標頁的轉場；往前翻倒著演剛離開那頁的轉場。PDF 一律淡入；.pptx 沒設轉場就直接切換 */
function transitionFor(from, to) {
  const back = to < from;
  if (state.meta?.source !== 'pptx') return { type: 'fade', duration: 300, back };
  const tr = state.meta.pages[(back ? from : to) - 1]?.transition;
  if (!tr) return null;
  return SUPPORTED.has(tr.type) ? { ...tr, back } : { type: 'fade', duration: tr.duration, back };
}

function snapshot() {
  running.forEach((a) => a.finish()); // 上一個轉場還沒演完：直接跳到結尾
  const g = document.createElement('canvas');
  g.className = 'ghost';
  g.width = canvas.width;
  g.height = canvas.height;
  g.style.width = canvas.style.width;
  g.style.height = canvas.style.height;
  g.getContext('2d').drawImage(canvas, 0, 0);
  pageEl.append(g);
  return g;
}

function playTransition(ghost, { type, dir, orient, duration, back }) {
  const opt = { duration, easing: 'ease-in-out', fill: 'forwards' };
  let [vx, vy] = DIRS[dir] ?? DIRS.l;
  if (back) [vx, vy] = [-vx, -vy];
  const move = (x, y) => `translate(${x * 100}%, ${y * 100}%)`;
  const under = () => ghost.classList.add('under'); // 新頁要蓋在舊頁上面的轉場
  // split/zoom 的 dir 是 in/out（預設 split=out、zoom=in）；往前翻時反過來
  const out = ((dir ?? (type === 'zoom' ? 'in' : 'out')) === 'out') !== Boolean(back);
  const anims = [];

  switch (type) {
    case 'cut':
      break;
    case 'push':
      anims.push(ghost.animate([{ transform: move(0, 0) }, { transform: move(vx, vy) }], opt));
      anims.push(canvas.animate([{ transform: move(-vx, -vy) }, { transform: move(0, 0) }], opt));
      break;
    case 'cover':
      under();
      anims.push(canvas.animate([{ transform: move(-vx, -vy) }, { transform: move(0, 0) }], opt));
      break;
    case 'pull':
      anims.push(ghost.animate([{ transform: move(0, 0) }, { transform: move(vx, vy) }], opt));
      break;
    case 'wipe': { // 朝 dir 方向擦去舊頁
      const side = vx > 0 ? 3 : vx < 0 ? 1 : vy > 0 ? 0 : 2; // inset 的 上 右 下 左
      const inset = (p) => `inset(${[0, 1, 2, 3].map((i) => (i === side ? `${p}%` : '0')).join(' ')})`;
      anims.push(ghost.animate([{ clipPath: inset(0) }, { clipPath: inset(100) }], opt));
      break;
    }
    case 'split': {
      const half = orient === 'horz' ? 'inset(50% 0 50% 0)' : 'inset(0 50% 0 50%)';
      if (out) { // 新頁從中間打開
        under();
        anims.push(canvas.animate([{ clipPath: half }, { clipPath: 'inset(0)' }], opt));
      } else { // 舊頁往中間收
        anims.push(ghost.animate([{ clipPath: 'inset(0)' }, { clipPath: half }], opt));
      }
      break;
    }
    case 'zoom':
      if (!out) { // in：新頁從小放大
        under();
        anims.push(canvas.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], opt));
      } else { // out：舊頁放大淡出
        anims.push(ghost.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }], opt));
      }
      break;
    default: // fade 與所有不支援的類型
      anims.push(ghost.animate([{ opacity: 1 }, { opacity: 0 }], opt));
  }

  if (!anims.length) return ghost.remove();
  pageEl.classList.add('transitioning');
  running = anims;
  Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => {
    anims.forEach((a) => a.cancel()); // 清掉 fill: forwards 留下的樣式
    ghost.remove();
    if (running === anims) {
      running = [];
      pageEl.classList.remove('transitioning');
    }
  });
}

// --- 影片疊加（FR-17）。播放狀態只經過 setVideoState / onVideoEvent 兩處 ---
const videosEl = $('videos');

function clearVideos() {
  videosEl.querySelectorAll('video').forEach((v) => v.pause());
  videosEl.replaceChildren();
  delete videosEl.dataset.page;
}

function toEmbedUrl(url) {
  const u = new URL(url);
  const yt = u.hostname.includes('youtu.be') ? u.pathname.slice(1)
    : u.hostname.includes('youtube.com') && u.searchParams.get('v');
  return yt ? `https://www.youtube.com/embed/${yt}` : url;
}

function renderVideos() {
  clearVideos();
  videosEl.dataset.page = state.page;
  const videos = state.meta?.pages[state.page - 1]?.videos ?? [];
  videos.forEach((v, i) => {
    let el;
    if (/^https?:/i.test(v.src)) {
      el = document.createElement('iframe');
      el.src = toEmbedUrl(v.src);
      el.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
      el.allowFullscreen = true;
    } else {
      el = document.createElement('video');
      el.src = `/decks/${state.deckId}/${v.src}`;
      el.controls = !state.readOnly; // 與會者的影片由講者控制
      el.preload = 'metadata';
      el.dataset.index = i;
      for (const t of ['play', 'pause', 'seeked']) el.addEventListener(t, onVideoEvent);
      el.addEventListener('error', () => {
        const msg = document.createElement('div');
        msg.className = 'video-error';
        msg.textContent = `瀏覽器無法播放此影片格式（${v.src.split('.').pop()}）`;
        msg.style.cssText = el.style.cssText;
        el.replaceWith(msg);
      });
    }
    Object.assign(el.style, { left: `${v.x * 100}%`, top: `${v.y * 100}%`, width: `${v.w * 100}%`, height: `${v.h * 100}%` });
    videosEl.append(el);
  });
  document.dispatchEvent(new CustomEvent('videos-ready'));
}

// 本機操作影片 → 發出 video-state（會議中轉送給與會者）
function onVideoEvent(e) {
  const v = e.target;
  if (!v.isConnected) return; // 翻頁時移除舊影片也會觸發 pause，那不是新頁的影片
  document.dispatchEvent(new CustomEvent('video-state', {
    detail: { page: state.page, videoIndex: Number(v.dataset.index), playing: !v.paused, time: v.currentTime },
  }));
}

/** 斷線重連後補送目前頁正在播放的影片狀態 */
export function resendVideos() {
  videosEl.querySelectorAll('video').forEach((v) => { if (!v.paused) onVideoEvent({ target: v }); });
}

/** 套用遠端的影片狀態（收到 video-state 時呼叫） */
export function setVideoState({ page, videoIndex, playing, time }) {
  if (page !== state.page) return;
  const v = videosEl.querySelector(`video[data-index="${videoIndex}"]`);
  if (!v) return;
  if (Math.abs(v.currentTime - time) > 0.5) v.currentTime = time;
  if (!playing) return v.pause();
  v.play().catch((e) => { // 瀏覽器擋下有聲音的自動播放：改成靜音播放
    if (e.name !== 'NotAllowedError') return;
    v.muted = true;
    v.play().catch(() => {});
  });
}

// --- 介面：上傳、按鈕、方向鍵（手勢的備援，FR-08）---
$('upload-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const status = $('status');
  const fd = new FormData(e.target);
  status.textContent = /\.pptx$/i.test(fd.get('file').name) ? '上傳並轉檔中（約 10～30 秒）…' : '上傳中…';
  try {
    const { room } = state;
    const res = await fetch(room?.uploadUrl ?? '/api/deck', { method: 'POST', body: fd, headers: room?.headers });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    if (!room) { // 會議中由 deck-loaded 事件通知所有人（含講者）載入
      await loadDeck(data.deckId);
      history.replaceState(null, '', `?deck=${data.deckId}`);
    }
    status.textContent = `完成：${data.pageCount} 頁`;
  } catch (err) {
    status.textContent = `錯誤：${err.message}`;
  }
});

$('prev').addEventListener('click', () => goToPage(state.page - 1, 'key'));
$('next').addEventListener('click', () => goToPage(state.page + 1, 'key'));
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key)) goToPage(state.page + 1, 'key');
  else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) goToPage(state.page - 1, 'key');
  else if (e.key === 'b' || e.key === 'B' || e.key === '.') setBlack(blackEl.hidden); // 同 PowerPoint
  else return;
  e.preventDefault();
});

// --- 雷射筆（FR-12）與黑屏（FR-15）。會議中收到 pointer、black 事件時同樣呼叫這兩個函式 ---
const pointerEl = $('pointer'), blackEl = $('black');

/** p：{ x, y }（0～1，相對投影片）或 null */
export function setPointer(p) {
  pointerEl.hidden = !p;
  if (p) Object.assign(pointerEl.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%` });
}

export const isBlack = () => !blackEl.hidden;

export function setBlack(on) {
  if (on === isBlack()) return;
  blackEl.hidden = !on;
  document.dispatchEvent(new CustomEvent('black-change', { detail: { on } }));
}

// 手勢模組只發事件，播放器決定怎麼做
document.addEventListener('gesture-action', ({ detail: { action } }) => {
  if (action === 'next') goToPage(state.page + 1, 'gesture');
  else if (action === 'prev') goToPage(state.page - 1, 'gesture');
  else if (action === 'blackout') setBlack(blackEl.hidden);
});
document.addEventListener('gesture-pointer', ({ detail }) => setPointer(detail));

let resizeTimer;
new ResizeObserver(() => { // 視窗縮放、進出會議多一欄視訊、工具列換行都會改變大小
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.pdf && render(), 150);
}).observe(stage);

// 重新整理後保留目前簡報
const deckParam = new URLSearchParams(location.search).get('deck');
if (deckParam && /^[0-9a-f]{16}$/.test(deckParam)) loadDeck(deckParam).catch(() => {});
