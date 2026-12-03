import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, threshold, erodeDilate } from './mask-ops.js';

test('EMA：第一幀直接複製，之後加權平均', () => {
  const a = ema(new Float32Array([1, 0]), null, 0.6);
  assert.deepEqual([...a], [1, 0]);
  const b = ema(new Float32Array([0, 1]), a, 0.6);
  assert.deepEqual([...b].map((v) => +v.toFixed(2)), [0.4, 0.6]);
});

test('閾值：低於門檻歸零，其餘保留原值', () => {
  assert.deepEqual([...threshold(new Float32Array([0.1, 0.5, 0.75]), 0.3)], [0, 0.5, 0.75]);
});

test('開運算：孤立雜點被去掉，大塊區域保留', () => {
  const w = 7, h = 7, m = new Float32Array(w * h);
  m[0 * w + 6] = 1; // 右上角一個雜點
  for (let y = 2; y < 7; y++) for (let x = 0; x < 5; x++) m[y * w + x] = 1; // 左下 5×5 方塊
  erodeDilate(m, w, h, 1, 1);
  assert.equal(m[0 * w + 6], 0);
  assert.equal(m[4 * w + 2], 1); // 方塊中心
  assert.equal(m[2 * w + 0], 1); // 方塊角落補回來
});
