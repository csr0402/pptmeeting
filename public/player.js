// 簡報播放器：PDF.js 顯示、連結層、翻頁。
// 所有翻頁都經過 goToPage(page, source)；第二階段在這裡送出 slide-change。
import * as pdfjsLib from '/pdfjs/build/pdf.mjs';

globalThis.pdfjsLib = pdfjsLib; // pdf_viewer.mjs 需要
const { PDFLinkService, LinkTarget, EventBus } = await import('/pdfjs/web/pdf_viewer.mjs');
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';

const $ = (id) => document.getElementById(id);
const stage = $('stage'), pageEl = $('page'), canvas = $('canvas'), annotDiv = $('annotations');

const state = { deckId: null, pdf: null, meta: null, page: 1 };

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

export async function loadDeck(deckId) {
  const [pdf, meta] = await Promise.all([
    pdfjsLib.getDocument({
      url: `/decks/${deckId}/deck.pdf`,
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, // 中文字型的 PDF 需要
      standardFontDataUrl: '/pdfjs/standard_fonts/',
    }).promise,
    fetch(`/decks/${deckId}/meta.json`).then((r) => r.json()),
  ]);
  state.pdf?.destroy();
  Object.assign(state, { deckId, pdf, meta, page: 1 });
  linkService.setDocument(pdf);
  await render();
}

/** 唯一的翻頁入口。source: "gesture" | "key" */
export function goToPage(page, source) {
  if (!state.pdf) return;
  page = Math.min(Math.max(1, page), state.pdf.numPages);
  if (page === state.page) return;
  state.page = page;
  clearVideos(); // 立刻停掉舊頁的影片，不等新頁畫完
  render();
  document.dispatchEvent(new CustomEvent('slide-change', { detail: { page, source } }));
}

let renderTask = null;
let renderSeq = 0;
async function render() {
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
  try { await renderTask.promise; } catch (e) { if (e.name !== 'RenderingCancelledException') throw e; return; }
  if (seq !== renderSeq) return;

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
      el.controls = true;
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
}

// 本機操作影片 → 發出 video-state（第二階段轉送給與會者）
function onVideoEvent(e) {
  const v = e.target;
  document.dispatchEvent(new CustomEvent('video-state', {
    detail: { page: state.page, videoIndex: Number(v.dataset.index), playing: !v.paused, time: v.currentTime },
  }));
}

/** 套用遠端的影片狀態（第二階段收到 video-state 時呼叫） */
export function setVideoState({ page, videoIndex, playing, time }) {
  if (page !== state.page) return;
  const v = videosEl.querySelector(`video[data-index="${videoIndex}"]`);
  if (!v) return;
  if (Math.abs(v.currentTime - time) > 0.5) v.currentTime = time;
  playing ? v.play().catch(() => {}) : v.pause();
}

// --- 介面：上傳、按鈕、方向鍵（手勢的備援，FR-08）---
$('upload-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const status = $('status');
  const fd = new FormData(e.target);
  status.textContent = /\.pptx$/i.test(fd.get('file').name) ? '上傳並轉檔中（約 10～30 秒）…' : '上傳中…';
  try {
    const res = await fetch('/api/deck', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    await loadDeck(data.deckId);
    status.textContent = `完成：${data.pageCount} 頁`;
    history.replaceState(null, '', `?deck=${data.deckId}`);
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
  else return;
  e.preventDefault();
});

// 手勢模組只發事件，播放器決定怎麼翻頁
document.addEventListener('gesture-action', ({ detail: { action } }) => {
  if (action === 'next') goToPage(state.page + 1, 'gesture');
  else if (action === 'prev') goToPage(state.page - 1, 'gesture');
});

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.pdf && render(), 150);
});

// 重新整理後保留目前簡報
const deckParam = new URLSearchParams(location.search).get('deck');
if (deckParam && /^[0-9a-f]{16}$/.test(deckParam)) loadDeck(deckParam).catch(() => {});
