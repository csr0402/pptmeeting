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

test('transition-test.pptx：一般轉場、方向、速度、mc:AlternateContent 的 p14 轉場', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pptx-test-'));
  const buf = await fs.readFile(new URL('../samples/transition-test.pptx', import.meta.url));
  const t = (await parsePptx(buf, dir)).pages.map((p) => p.transition);
  await fs.rm(dir, { recursive: true });

  assert.equal(t[0], null);
  assert.deepEqual(t[1], { type: 'fade', dir: null, orient: null, duration: 750 });
  assert.deepEqual(t[2], { type: 'push', dir: 'u', orient: null, duration: 800 }); // p14:dur 優先於 spd
  assert.equal(t[3].duration, 1000);
  assert.equal(t[4].dir, 'ld');
  assert.deepEqual(t[6], { type: 'split', dir: 'out', orient: 'vert', duration: 500 });
  assert.equal(t[8].type, 'cut');
  assert.deepEqual(t[9], { type: 'vortex', dir: 'r', orient: null, duration: 3000 }); // 取 mc:Choice
  assert.deepEqual(t[10], { type: 'push', dir: 'l', orient: null, duration: 1200 });
});
