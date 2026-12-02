// 用法：npm test（需先執行 python samples/make-video-pptx.py 產生測試檔）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parsePptx } from './pptx.js';

test('video-test.pptx：跳過隱藏頁、影片位置、線上影片', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pptx-test-'));
  const buf = await fs.readFile(new URL('../samples/video-test.pptx', import.meta.url));
  const { pages } = await parsePptx(buf, dir);

  assert.equal(pages.length, 4); // 5 張投影片，1 張隱藏
  assert.deepEqual(pages[0].videos, []);
  assert.equal(pages[1].videos.length, 1);
  const v = pages[1].videos[0];
  assert.equal(v.src, 'media/media1.mp4');
  assert.ok(Math.abs(v.x - 0.55) < 0.01 && Math.abs(v.y - 0.5) < 0.01, JSON.stringify(v));
  assert.ok(Math.abs(v.w - 0.4) < 0.01 && Math.abs(v.h - 0.4) < 0.01, JSON.stringify(v));
  assert.equal(pages[2].videos.length, 2);
  assert.match(pages[3].videos[0].src, /^https:\/\/www\.youtube\.com\//);
  await fs.access(path.join(dir, 'media1.mp4'));
  await fs.rm(dir, { recursive: true });
});
