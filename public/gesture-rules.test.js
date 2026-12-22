// npm test：用合成的幀序列驗證手勢規則
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRules } from './gesture-rules.js';

const CFG = {
  minConfidence: 0.8, palmMinConfidence: 0.6, stableFrames: 5, cooldownMs: 800, autoLockMs: 10_000,
  palmHoldMs: 1000, palmHoldMaxMove: 0.05,
  swipeEnabled: true, swipeWindowMs: 500, swipeMinDistance: 0.25, swipeMaxMs: 400, swipePalmRatio: 0, swipeMinHorizontal: 2,
  tiltEnabled: true, tiltAngle: 35, tiltNeutral: 15,
  menuEnabled: true, menuTimeoutMs: 6000,
  pointStartFrames: 3, pointReleaseFrames: 4,
};
const DT = 1000 / 30;

/** 餵 n 幀，wrist.x 從 x0 線性移到 x1，回傳觸發過的動作 */
function feed(r, clock, { n, gesture = 'Open_Palm', score = 0.95, x0 = 0.5, x1 = x0, y0 = 0.5, y1 = y0, tilt = 0, hand = true }) {
  const actions = [];
  for (let i = 0; i < n; i++) {
    clock.t += DT;
    const k = i / Math.max(1, n - 1);
    const x = x0 + (x1 - x0) * k, y = y0 + (y1 - y0) * k;
    const out = r.update(hand
      ? { t: clock.t, gesture, score, wrist: { x, y }, tilt }
      : { t: clock.t, gesture: null, score: 0, wrist: null });
    if (out.action) actions.push(out.action);
  }
  return actions;
}

function unlocked(cfg = CFG) {
  const r = createRules(cfg), clock = { t: 0 };
  assert.deepEqual(feed(r, clock, { n: 40 }), ['unlock']); // 停留 1 秒以上
  feed(r, clock, { n: 5, hand: false });                    // 放下手
  clock.t += CFG.cooldownMs;                                // 等解鎖後的冷卻結束
  return { r, clock };
}

test('預設鎖定：鎖定時揮手不翻頁', () => {
  const r = createRules(CFG), clock = { t: 0 };
  assert.equal(r.locked, true);
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.8, x1: 0.3 }), []);
});

test('張開手掌停留 1 秒解鎖，繼續舉著不會反覆切換', () => {
  const r = createRules(CFG), clock = { t: 0 };
  assert.deepEqual(feed(r, clock, { n: 33 }), []);           // 未滿 5 幀確認 + 1 秒
  assert.deepEqual(feed(r, clock, { n: 100 }), ['unlock']);  // 再舉 3 秒也只觸發一次
  assert.equal(r.locked, false);
});

test('Open_Palm 信心值 0.6～0.8 也能解鎖；在門檻上下跳動也不中斷', () => {
  const r = createRules(CFG), clock = { t: 0 };
  const actions = [];
  for (let i = 0; i < 45; i++) {
    clock.t += DT;
    const score = [0.65, 0.78, 0.71, 0.82, 0.62][i % 5];
    const out = r.update({ t: clock.t, gesture: 'Open_Palm', score, wrist: { x: 0.5, y: 0.5 } });
    if (out.action) actions.push(out.action);
  }
  assert.deepEqual(actions, ['unlock']);
});

test('其他手勢仍用 0.8 門檻：信心值 0.7 的握拳不算數', () => {
  const r = createRules(CFG), clock = { t: 0 };
  let out;
  for (let i = 0; i < 10; i++) {
    clock.t += DT;
    out = r.update({ t: clock.t, gesture: 'Closed_Fist', score: 0.7, wrist: { x: 0.5, y: 0.5 } });
  }
  assert.equal(out.stable, 'None');
});

test('停留期間手移動太多就重新計時', () => {
  const r = createRules(CFG), clock = { t: 0 };
  feed(r, clock, { n: 20, x0: 0.5 });
  assert.deepEqual(feed(r, clock, { n: 20, x0: 0.6 }), []); // 跳到別處，重新算
  assert.deepEqual(feed(r, clock, { n: 20, x0: 0.6 }), ['unlock']);
});

test('往講者右邊揮（原始 x 變小）→ next；往左 → prev', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.8, x1: 0.4 }), ['next']);
  feed(r, clock, { n: 5, hand: false });
  clock.t += 1000;
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.3, x1: 0.7 }), ['prev']);
});

test('揮完手停在半空不會鎖定；放下手再舉起停留才會鎖定', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.8, x1: 0.4 }), ['next']);
  assert.deepEqual(feed(r, clock, { n: 90, x0: 0.4 }), [], '揮完停 3 秒');
  assert.equal(r.locked, false);
  clock.t += 1000;
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.4, x1: 0.8 }), ['prev'], '舉著手可以繼續揮');
  feed(r, clock, { n: 5, hand: false });
  assert.deepEqual(feed(r, clock, { n: 40, x0: 0.6 }), ['lock']);
});

test('傾斜翻頁：往右傾 → next；一直傾著只翻一次；扶正後再傾才會再翻；往左 → prev', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 60, tilt: 45 }), ['next'], '傾著 2 秒');
  assert.deepEqual(feed(r, clock, { n: 10, tilt: 5 }), [], '扶正');
  assert.deepEqual(feed(r, clock, { n: 10, tilt: 50 }), ['next']);
  feed(r, clock, { n: 10, tilt: 0 });
  assert.deepEqual(feed(r, clock, { n: 10, tilt: -40 }), ['prev']);
});

test('傾斜翻頁：傾斜時被認成 None（手掌轉向）照樣翻頁', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 10, tilt: 40, gesture: 'None', score: 0.5 }), ['next']);
});

test('傾斜翻頁：鎖定時不動作；明確握拳不算；傾角不夠不算', () => {
  const r = createRules(CFG), clock = { t: 0 };
  assert.deepEqual(feed(r, clock, { n: 30, tilt: 45 }), [], '鎖定中');
  const u = unlocked();
  assert.deepEqual(feed(u.r, u.clock, { n: 30, tilt: 45, gesture: 'Closed_Fist' }), ['portrait'], '握拳傾斜：只切人像、不翻頁');
  feed(u.r, u.clock, { n: 5, hand: false });
  assert.deepEqual(feed(u.r, u.clock, { n: 30, tilt: 25 }), [], '只傾 25°');
});

test('傾斜翻頁後扶正停住不會鎖定；傾斜時不累計停留時間', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 10, tilt: 45 }), ['next']);
  assert.deepEqual(feed(r, clock, { n: 90, tilt: 0 }), [], '扶正停 3 秒');
  assert.equal(r.locked, false);
  const r2 = createRules(CFG), c2 = { t: 0 };
  assert.deepEqual(feed(r2, c2, { n: 60, tilt: 45 }), [], '鎖定時傾斜停 2 秒不會解鎖');
  assert.deepEqual(feed(r2, c2, { n: 40, tilt: 20 }), ['unlock'], '自然的 20° 仍可解鎖');
});

test('握拳黑屏：握一次觸發一次，放開再握才會再觸發；鎖定時不動作；信心值低不算', () => {
  const r = createRules(CFG), c = { t: 0 };
  assert.deepEqual(feed(r, c, { n: 30, gesture: 'Closed_Fist' }), [], '鎖定中');
  const { r: u, clock } = unlocked();
  assert.deepEqual(feed(u, clock, { n: 60, gesture: 'Closed_Fist' }), ['portrait'], '握 2 秒只觸發一次');
  feed(u, clock, { n: 5, hand: false });
  clock.t += 1000;
  assert.deepEqual(feed(u, clock, { n: 10, gesture: 'Closed_Fist' }), ['portrait'], '放開再握');
  feed(u, clock, { n: 5, hand: false });
  clock.t += 1000;
  assert.deepEqual(feed(u, clock, { n: 10, gesture: 'Closed_Fist', score: 0.6 }), []);
});

test('食指指向：解鎖且確認 Pointing_Up 才顯示雷射筆；指著不會自動鎖回', () => {
  const r = createRules(CFG), c = { t: 0 };
  let out;
  for (let i = 0; i < 10; i++) { c.t += DT; out = r.update({ t: c.t, gesture: 'Pointing_Up', score: 0.9, wrist: { x: 0.5, y: 0.5 } }); }
  assert.equal(out.pointing, false, '鎖定中');
  const { r: u, clock } = unlocked();
  const pts = [];
  for (let i = 0; i < 400; i++) { // 指 13 秒，超過自動鎖回的 10 秒
    clock.t += DT;
    pts.push(u.update({ t: clock.t, gesture: 'Pointing_Up', score: 0.9, wrist: { x: 0.5, y: 0.5 } }).pointing);
  }
  assert.deepEqual(pts.slice(0, 2), [false, false], '前 2 幀還沒確認');
  assert.ok(pts.slice(2).every(Boolean));
  assert.equal(u.locked, false);
});

test('畫筆不斷筆：信心值掉、手指沒往上（骨架判斷）、漏幾幀偵測都繼續；真的換手勢才提筆', () => {
  const { r, clock } = unlocked();
  const step = (f) => { clock.t += DT; return r.update({ t: clock.t, wrist: { x: 0.5, y: 0.5 }, score: 0.9, ...f }).pointing; };
  const seq = [];
  for (let i = 0; i < 5; i++) seq.push(step({ gesture: 'Pointing_Up' }));
  for (let i = 0; i < 10; i++) seq.push(step({ gesture: 'None', score: 0.4, pose: true }));   // 手指往下畫，分類器認不出
  for (let i = 0; i < 3; i++) seq.push(step({ gesture: null, wrist: null }));                // 漏偵測 3 幀
  for (let i = 0; i < 3; i++) seq.push(step({ gesture: 'Pointing_Up', score: 0.5 }));        // 信心值低
  assert.ok(seq.slice(2).every(Boolean), JSON.stringify(seq));
  const after = [];
  for (let i = 0; i < 6; i++) after.push(step({ gesture: 'Open_Palm' }));                  // 張開手掌＝提筆
  assert.deepEqual(after, [true, true, true, false, false, false]);
  for (let i = 0; i < 6; i++) step({ gesture: 'Victory', pose: true });                      // ✌ 不算指著
  assert.equal(step({ gesture: 'Victory', pose: true }), false);
});

test('冷卻 800 ms 內不會翻第二頁', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 6, x0: 0.9, x1: 0.6 }), ['next']);
  assert.deepEqual(feed(r, clock, { n: 6, x0: 0.6, x1: 0.2 }), []); // 緊接著再揮（< 800 ms）
});

test('位移不足、太慢、斜向都不算揮手', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.6, x1: 0.45 }), [], '位移只有 15%');
  feed(r, clock, { n: 5, hand: false });
  assert.deepEqual(feed(r, clock, { n: 30, x0: 0.8, x1: 0.4 }), [], '1 秒才移 40%，太慢');
  feed(r, clock, { n: 5, hand: false });
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.7, x1: 0.4, y0: 0.3, y1: 0.8 }), [], '斜向放下手臂');
});

test('解鎖後只看方向：揮動中手掌轉向（None、低信心值）照樣翻頁', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.8, x1: 0.4, gesture: 'None', score: 0.4 }), ['next']);
});

test('swipePalmRatio > 0 時恢復規格書的「手掌張開才判斷」', () => {
  const { r, clock } = unlocked({ ...CFG, swipePalmRatio: 0.6 });
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.8, x1: 0.4, gesture: 'Pointing_Up' }), [], '指著擺手');
  feed(r, clock, { n: 5, hand: false });
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.8, x1: 0.4 }), ['next']);
});

test('10 秒沒動作自動鎖回', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 310, hand: false }), ['autoLock']);
  assert.equal(r.locked, true);
});

test('解鎖狀態下再停留 1 秒會鎖定', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 40 }), ['lock']);
});

// 模式選單：比 ✌ 叫出，傾斜移游標（普通｜批註｜清除），握拳確認
const pass = (clock) => { clock.t += CFG.cooldownMs; };

test('比 ✌ 開選單，游標在中間；握拳確認＝批註模式，不會黑屏', () => {
  const { r, clock } = unlocked();
  assert.deepEqual(feed(r, clock, { n: 10, gesture: 'Victory' }), ['menuOpen']);
  pass(clock);
  const actions = feed(r, clock, { n: 10, gesture: 'Closed_Fist' });
  assert.deepEqual(actions, ['modeAnnotate']);
});

test('選單開著時傾斜只移游標不翻頁，到底停住；確認後選單關閉', () => {
  const { r, clock } = unlocked();
  feed(r, clock, { n: 10, gesture: 'Victory' });
  pass(clock);
  assert.deepEqual(feed(r, clock, { n: 10, tilt: -45 }), ['menuLeft']);  // → 普通
  feed(r, clock, { n: 5, tilt: 0 }); pass(clock);                        // 扶正才能再觸發
  assert.deepEqual(feed(r, clock, { n: 10, tilt: -45 }), ['menuLeft']);  // 已在最左，停在普通
  pass(clock);
  assert.deepEqual(feed(r, clock, { n: 10, gesture: 'Closed_Fist' }), ['modeNormal']);
  feed(r, clock, { n: 5, hand: false }); pass(clock);
  assert.deepEqual(feed(r, clock, { n: 10, tilt: 45 }), ['next'], '選單關了，傾斜恢復翻頁');
});

test('往右一格＝螢光筆、兩格＝清除；選單開著不能揮手翻頁、不切換鎖定', () => {
  const { r, clock } = unlocked();
  feed(r, clock, { n: 10, gesture: 'Victory' });
  pass(clock);
  assert.deepEqual(feed(r, clock, { n: 60 }), [], '舉手掌 2 秒不會鎖定');
  assert.deepEqual(feed(r, clock, { n: 8, x0: 0.8, x1: 0.3 }), [], '揮手不翻頁');
  assert.deepEqual(feed(r, clock, { n: 10, tilt: 45 }), ['menuRight']); // → 螢光筆
  feed(r, clock, { n: 5, tilt: 0 }); pass(clock);
  assert.deepEqual(feed(r, clock, { n: 10, tilt: 45 }), ['menuRight']); // → 清除
  pass(clock);
  assert.deepEqual(feed(r, clock, { n: 10, gesture: 'Closed_Fist' }), ['clearInk']);
});

test('選單：再比 ✌ 關閉；太久沒動作自動關閉；鎖定時比 ✌ 沒反應', () => {
  const { r, clock } = unlocked();
  feed(r, clock, { n: 10, gesture: 'Victory' });
  feed(r, clock, { n: 5, hand: false }); pass(clock);
  assert.deepEqual(feed(r, clock, { n: 10, gesture: 'Victory' }), ['menuClose']);
  feed(r, clock, { n: 5, hand: false }); pass(clock);
  feed(r, clock, { n: 10, gesture: 'Victory' });
  assert.deepEqual(feed(r, clock, { n: 200, hand: false }), ['menuClose']); // 6 秒後
  const locked = createRules(CFG), c = { t: 0 };
  assert.deepEqual(feed(locked, c, { n: 10, gesture: 'Victory' }), []);
});
