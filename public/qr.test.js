import test from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix } from './qr.js';

// 完整解碼驗證用 OpenCV 做過（30 組連結全部解得出來）；這裡只守住結構，改壞時會失敗
test('QR：版本隨長度增加、三個定位圖形、太長丟錯', () => {
  const finder = (m, x0, y0) => [0, 1, 2, 3, 4, 5, 6].every((y) => [0, 1, 2, 3, 4, 5, 6].every((x) => {
    const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
    return m[y0 + y][x0 + x] === (d !== 2);
  }));
  for (const [text, size] of [['hi', 21], ['https://abc.trycloudflare.com/?room=a4289c5755', 33], ['x'.repeat(200), 57]]) {
    const m = qrMatrix(text), n = m.length;
    assert.equal(n, size, text);
    assert.ok(finder(m, 0, 0) && finder(m, n - 7, 0) && finder(m, 0, n - 7));
  }
  assert.throws(() => qrMatrix('x'.repeat(300)));
});
