// 手勢規則（純邏輯，不碰 DOM，可在 Node 測試）：防誤觸、張開手掌鎖定切換、揮手判斷。
// 規格書第 6 節。輸入每幀 { t, gesture, score, wrist }，輸出這一幀觸發的動作。
//
// 座標：wrist.x 是 MediaPipe 原始座標（未鏡像）。講者往「自己的右邊」揮，
// 在原始畫面中手是往左移，x 變小 → next。

/** 模式選單的選項，由左到右（畫面上也照這個順序排） */
export const MENU = ['normal', 'annotate', 'highlight', 'clear'];
const MENU_ACTION = { normal: 'modeNormal', annotate: 'modeAnnotate', highlight: 'modeHighlight', clear: 'clearInk' };

/** cfg 傳 CONFIG 物件本身，每幀現讀，執行中改值立即生效 */
export function createRules(cfg) {
  const s = {
    locked: true,
    lastActivity: 0,   // 解鎖或最後一次動作的時間（自動鎖回用）
    cooldownUntil: 0,
    run: { g: null, n: 0 },  // 目前連續相同結果
    stable: null,            // 連續 stableFrames 幀確認過的手勢，直到另一個手勢被確認
    hold: null,              // 張開手掌停留 { t, x, y, fired }
    trail: [],               // 最近 swipeWindowMs 的手腕 { t, x, palm }
    tiltRun: { dir: 0, n: 0 }, // 連續傾斜同一方向的幀數
    tiltArmed: true,           // 扶正後才能再觸發傾斜翻頁
    menu: null,                // 模式選單（比 ✌ 叫出）{ choice: MENU 其中一個, lastAt }
    pen: { on: false, hit: 0, miss: 0 }, // 雷射筆／畫筆：連續 pointStartFrames 幀指著才出現，連續 pointReleaseFrames 幀沒指著才消失
  };

  /** 這一幀有沒有「指著」：分類器說 Pointing_Up，或骨架是「只有食指伸直」（pose）；沒偵測到手算沒指著 */
  function updatePen(hit) {
    const p = s.pen;
    if (hit) { p.hit++; p.miss = 0; if (p.hit >= cfg.pointStartFrames) p.on = true; }
    else { p.miss++; p.hit = 0; if (p.miss >= cfg.pointReleaseFrames) p.on = false; }
    return !s.locked && p.on;
  }

  function reset() {
    s.run = { g: null, n: 0 };
    s.stable = null;
    s.hold = null;
    s.trail = [];
    s.tiltRun = { dir: 0, n: 0 };
    s.tiltArmed = true;
  }

  function act(action, t) {
    s.lastActivity = t;
    s.cooldownUntil = t + cfg.cooldownMs;
    return action;
  }

  /** 回傳 { action, dx, dy, ms, reason }：時間窗內水平位移最大的候選，以及沒觸發的原因（除錯用） */
  function detectSwipe(t, x, y) {
    const farthest = (pts) => pts.reduce((b, p) => (!b || Math.abs(x - p.x) > Math.abs(x - b.x) ? p : b), null);
    const fast = farthest(s.trail.filter((p) => t - p.t <= cfg.swipeMaxMs)); // 判斷用：swipeMaxMs 內的起點
    const any = farthest(s.trail);                                           // 說明用：整個時間窗
    const best = Math.abs(x - fast.x) >= cfg.swipeMinDistance ? fast : any;
    const dx = x - best.x, dy = y - best.y, ms = t - best.t;
    const r = { action: null, dx, dy, ms, reason: null };
    const palmRatio = s.trail.filter((p) => p.palm).length / s.trail.length;
    if (Math.abs(dx) < cfg.swipeMinDistance) r.reason = '距離不足';
    else if (best !== fast) r.reason = '太慢';
    else if (Math.abs(dx) < cfg.swipeMinHorizontal * Math.abs(dy)) r.reason = '太斜'; // 例如放下手臂
    else if (palmRatio < cfg.swipePalmRatio) r.reason = '手掌沒張開';
    else if (s.locked) r.reason = '鎖定中';
    else if (t < s.cooldownUntil) r.reason = '冷卻中';
    else r.action = dx < 0 ? 'next' : 'prev';
    return r;
  }

  /**
   * @returns {{ action: string|null, locked: boolean, stable: string|null, holdProgress: number }}
   * action：'next' | 'prev' | 'unlock' | 'lock' | 'autoLock' | 'portrait'
   *       | 'menuOpen' | 'menuLeft' | 'menuRight' | 'menuClose' | 'modeNormal' | 'modeAnnotate' | 'modeHighlight' | 'clearInk' | null
   * pointing：是否顯示雷射筆／畫筆（解鎖且確認為 Pointing_Up）
   * menu：模式選單開著時 { choice }，否則 null。選單開著時傾斜＝游標左右移一格、握拳＝確認，不會翻頁或切換人像
   */
  function update({ t, gesture, score, wrist, tilt = 0, pose = false }) {
    let action = null;

    if (!s.locked && t - s.lastActivity > cfg.autoLockMs) {
      s.locked = true;
      s.menu = null;
      action = 'autoLock';
    }
    if (!action && s.menu && t - s.menu.lastAt > cfg.menuTimeoutMs) { // 選單太久沒操作就關掉
      s.menu = null;
      action = 'menuClose';
    }
    const menuOut = () => (s.menu ? { choice: s.menu.choice } : null);

    if (!gesture || !wrist) { // 沒偵測到手：清空狀態（畫筆不立刻提起，偶爾一兩幀沒偵測到不會斷筆）
      reset();
      if (s.peak && s.peak.reason !== '觸發' && !s.peak.lost) s.peak = { ...s.peak, lost: true, reason: `${s.peak.reason}，之後手消失` };
      const pointing = updatePen(false);
      return { action, locked: s.locked, stable: null, holdProgress: 0, swipe: s.peak, pointing, menu: menuOut() };
    }

    // 靜態手勢：信心值門檻 + 連續幀數。Open_Palm 另有較低門檻（停留 1 秒、揮手位移本身已防誤觸）
    const palm = gesture === 'Open_Palm' && score >= cfg.palmMinConfidence;
    const g = palm ? 'Open_Palm' : score >= cfg.minConfidence ? gesture : 'None';
    s.run = s.run.g === g ? { g, n: s.run.n + 1 } : { g, n: 1 };
    const prevStable = s.stable;
    if (s.run.n >= cfg.stableFrames) s.stable = g;

    const became = (name) => s.stable === name && prevStable !== name; // 「變成」這個手勢的那一幀
    const ready = !action && !s.locked && t >= s.cooldownUntil;
    // 比 ✌ → 開啟模式選單；選單開著時再比一次 → 關閉
    if (cfg.menuEnabled && ready && became('Victory')) {
      if (s.menu) { s.menu = null; action = act('menuClose', t); }
      else { s.menu = { choice: MENU[1], lastAt: t }; action = act('menuOpen', t); } // 游標從中間開始
    }
    // 握拳：選單開著 → 確認選擇；否則 → 人像開／關（FR-15）。要先放開才能再觸發
    if (ready && !action && became('Closed_Fist')) {
      if (s.menu) {
        action = act(MENU_ACTION[s.menu.choice], t);
        s.menu = null;
      } else {
        action = act('portrait', t);
      }
    }
    // 食指指向 → 雷射筆、畫筆（FR-12、25）；指著的時候算「有動作」，不會自動鎖回。
    // 不要求分類器信心值連續 stableFrames 幀過門檻：手指往下或往側邊指、移動中信心值會掉，畫到一半就斷
    const pointing = updatePen(gesture === 'Pointing_Up' || (pose && g !== 'Victory' && g !== 'Closed_Fist' && g !== 'Open_Palm'));
    if (pointing) s.lastActivity = t;

    // 揮手軌跡：只看手掌張開的幀佔比
    s.trail.push({ t, x: wrist.x, y: wrist.y, palm: g === 'Open_Palm' });
    while (s.trail.length && t - s.trail[0].t > cfg.swipeWindowMs) s.trail.shift();

    // 傾斜翻頁：張開手掌傾斜超過 tiltAngle 連續 stableFrames 幀；觸發後要扶正才能再觸發
    const tilted = Math.abs(tilt) >= cfg.tiltAngle;
    if (Math.abs(tilt) < cfg.tiltNeutral) s.tiltArmed = true;
    // 傾斜時手掌常轉向側面而被認成 None，所以只排除「明確是其他手勢」（如握拳、食指指向）
    const otherGesture = g !== 'Open_Palm' && g !== 'None';
    const dir = tilted && !otherGesture ? Math.sign(tilt) : 0;
    s.tiltRun = dir && dir === s.tiltRun.dir ? { dir, n: s.tiltRun.n + 1 } : { dir, n: dir ? 1 : 0 };
    if (cfg.tiltEnabled && !action && !s.locked && t >= s.cooldownUntil && s.tiltArmed && s.tiltRun.n >= cfg.stableFrames) {
      if (s.menu) { // 選單：往講者右邊傾斜＝游標右移一格，左邊＝左移（到底就停住）
        const i = Math.min(MENU.length - 1, Math.max(0, MENU.indexOf(s.menu.choice) + dir));
        s.menu.choice = MENU[i];
        s.menu.lastAt = t;
        action = act(dir > 0 ? 'menuRight' : 'menuLeft', t);
      } else {
        action = act(dir > 0 ? 'next' : 'prev', t);
      }
      s.tiltArmed = false;
      s.hold = { t, x: wrist.x, y: wrist.y, fired: true }; // 扶正後停著不會被當成「停留切換鎖定」
    }

    const sw = detectSwipe(t, wrist.x, wrist.y);
    // 保留最近 1.5 秒內最大的一次嘗試，讓人看得到數字
    if (!s.peak || t - s.peak.t > 1500 || Math.abs(sw.dx) >= Math.abs(s.peak.dx)) s.peak = { ...sw, t };
    if (cfg.swipeEnabled && !action && sw.action && !s.menu) {
      action = act(sw.action, t);
      s.peak = { ...sw, t, reason: '觸發' };
      s.trail = [];
      // 揮完手停在半空不應被當成「停留切換鎖定」：要放下手或換手勢後才重新計時
      s.hold = { t, x: wrist.x, y: wrist.y, fired: true };
    }

    // 張開手掌停留 → 切換鎖定。手移動超過範圍就重新計時；觸發一次後要換手勢或放下手才能再觸發
    let holdProgress = 0;
    if (s.stable === 'Open_Palm' && (tilted || s.menu)) { // 選單開著時不切換鎖定
      if (s.hold && !s.hold.fired) s.hold = null; // 手傾斜時不累計停留時間
    } else if (s.stable === 'Open_Palm') {
      const h = s.hold;
      const moved = h && Math.hypot(wrist.x - h.x, wrist.y - h.y) > cfg.palmHoldMaxMove;
      if (!h || (moved && !h.fired)) s.hold = { t, x: wrist.x, y: wrist.y, fired: false };
      else if (!h.fired) {
        holdProgress = Math.min(1, (t - h.t) / cfg.palmHoldMs);
        if (holdProgress >= 1 && !action) {
          h.fired = true;
          s.locked = !s.locked;
          action = act(s.locked ? 'lock' : 'unlock', t);
        }
      }
    } else {
      s.hold = null;
    }

    return { action, locked: s.locked, stable: s.stable, holdProgress, swipe: s.peak, pointing, menu: menuOut() };
  }

  return { update, get locked() { return s.locked; } };
}
