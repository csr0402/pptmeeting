import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import config from './config.js';
import { convertToPdf } from './lib/soffice.js';
import { parsePptx } from './lib/pptx.js';
import { attachRooms, createRoom, getRoom, isHost } from './lib/rooms.js';

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMB * 1024 * 1024, files: 1 },
});

// 副檔名、MIME、檔頭三者都要對上
const TYPES = {
  '.pdf': { mimes: ['application/pdf'], magic: '%PDF' },
  '.pptx': {
    mimes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/octet-stream'],
    magic: 'PK\x03\x04',
  },
};

function checkFile(file) {
  if (!file) return '沒有收到檔案';
  const ext = path.extname(file.originalname).toLowerCase();
  const t = TYPES[ext];
  if (!t) return '只接受 .pdf 或 .pptx';
  if (!t.mimes.includes(file.mimetype)) return `MIME 類型不符：${file.mimetype}`;
  if (file.buffer.subarray(0, 4).toString('latin1') !== t.magic) return '檔案內容與副檔名不符';
  return null;
}

async function countPages(pdfBuf) {
  const task = pdfjs.getDocument({ data: new Uint8Array(pdfBuf), verbosity: 0 });
  try {
    return (await task.promise).numPages;
  } finally {
    await task.destroy();
  }
}

/** 檢查、轉檔、存檔；成功回傳 { deckId, pageCount }，失敗已回應錯誤並回傳 null */
async function processDeck(req, res) {
  const err = checkFile(req.file);
  if (err) {
    res.status(400).json({ error: err });
    return null;
  }

  const deckId = crypto.randomBytes(8).toString('hex');
  const dir = path.join(config.decksDir, deckId);
  try {
    await fs.mkdir(dir, { recursive: true });
    const ext = path.extname(req.file.originalname).toLowerCase();
    let pdfBuf = req.file.buffer;
    let meta = null;
    if (ext === '.pptx') {
      meta = await parsePptx(req.file.buffer, path.join(dir, 'media')).catch((e) => {
        console.warn('pptx 解析失敗，影片與轉場略過：', e.message);
        return null;
      });
      // 保留原檔：里程碑 3、7 要從裡面讀影片與轉場
      const src = path.join(dir, 'source.pptx');
      await fs.writeFile(src, req.file.buffer);
      pdfBuf = await fs.readFile(await convertToPdf(src));
      await fs.rm(path.join(dir, 'source.pdf'));
    }
    const pageCount = await countPages(pdfBuf).catch(() => null);
    if (!pageCount) {
      await fs.rm(dir, { recursive: true, force: true });
      res.status(400).json({ error: '無法讀取這個 PDF（檔案可能損毀）' });
      return null;
    }
    await fs.writeFile(path.join(dir, 'deck.pdf'), pdfBuf);
    // PDF 沒有轉場與影片：transition null = 播放器一律淡入
    const empty = () => ({ transition: null, videos: [] });
    if (meta && meta.pages.length !== pageCount) {
      console.warn(`meta 頁數 ${meta.pages.length} ≠ PDF 頁數 ${pageCount}，以 PDF 為準`);
    }
    meta = {
      source: ext.slice(1), // 'pdf' | 'pptx'：PDF 一律淡入，.pptx 照原轉場
      pages: Array.from({ length: pageCount }, (_, i) => meta?.pages[i] ?? empty()),
    };
    await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    return { deckId, pageCount };
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true });
    console.error(e);
    res.status(500).json({ error: `處理失敗：${e.message}` });
    return null;
  }
}

// 單機使用（沒有會議）
app.post('/api/deck', upload.single('file'), async (req, res) => {
  const deck = await processDeck(req, res);
  if (deck) res.json(deck);
});

// 建立會議。body.deckId：把目前開著的簡報帶進會議
app.post('/api/rooms', express.json(), async (req, res) => {
  const deckId = req.body?.deckId;
  let deck = null;
  if (typeof deckId === 'string' && /^[0-9a-f]{16}$/.test(deckId)) {
    const meta = await fs.readFile(path.join(config.decksDir, deckId, 'meta.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (meta) deck = { deckId, pageCount: meta.pages.length };
  }
  const room = createRoom(deck);
  // joinUrl 是相對路徑，前端補上目前網址（走 HTTPS 通道時伺服器不知道對外網址）
  res.json({ roomId: room.id, hostToken: room.hostToken, joinUrl: `/?room=${room.id}` });
});

// 會議中上傳：先驗證講者身分再收檔案
app.post('/api/rooms/:roomId/deck', (req, res, next) => {
  const room = getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: '會議不存在或已結束' });
  if (!isHost(room, req.get('x-host-token'))) return res.status(403).json({ error: '只有講者可以上傳簡報' });
  req.room = room;
  next();
}, upload.single('file'), async (req, res) => {
  const deck = await processDeck(req, res);
  if (!deck) return;
  meetings.setDeck(req.room, deck);
  res.json(deck);
});

// multer 的錯誤（例如超過 50 MB）轉成 JSON
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? `檔案超過 ${config.maxUploadMB} MB` : err.message;
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
  }
  next(err);
});

app.use('/decks', express.static(config.decksDir));
app.use('/pdfjs', express.static(path.join(import.meta.dirname, 'node_modules/pdfjs-dist')));
app.use('/mediapipe', express.static(path.join(import.meta.dirname, 'node_modules/@mediapipe/tasks-vision')));
app.use(express.static(path.join(import.meta.dirname, 'public')));

const server = app.listen(config.port, (err) => {
  if (err) {
    console.error(err.code === 'EADDRINUSE' ? `port ${config.port} 已被使用（是不是已經開了一個 server？）` : err);
    process.exit(1);
  }
  console.log(`http://localhost:${config.port}/`);
});
const meetings = attachRooms(server, { iceServers: config.iceServers }); // 同時提供 /socket.io/socket.io.js
