import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { io as connect } from 'socket.io-client';
import { attachRooms, createRoom, getRoom, MAX_PEERS } from './rooms.js';

const DECK = { deckId: '0123456789abcdef', pageCount: 5 };

async function setup(t) {
  const server = http.createServer();
  const meetings = attachRooms(server);
  await new Promise((r) => server.listen(0, r));
  const sockets = [];
  t.after(() => { sockets.forEach((s) => s.disconnect()); meetings.io.close(); });
  const room = createRoom(DECK);
  /** 加入並等到 room-state；失敗回傳 { error } */
  // 與會者預設帶一張已允許的通行碼（略過等候室）；wait: true 時進等候室
  const join = async (name, hostToken, roomId = room.id, { wait = false, guestToken } = {}) => {
    if (hostToken == null && !wait && !guestToken) { guestToken = crypto.randomUUID(); getRoom(roomId)?.admitted.add(guestToken); }
    const s = connect(`http://127.0.0.1:${server.address().port}`, { forceNew: true, reconnection: false });
    sockets.push(s);
    s.on('room-state', (st) => { s.state = st; });
    const res = await s.emitWithAck('join', { roomId, name, hostToken, guestToken });
    s.res = res;
    return res.error ? res : s;
  };
  return { room, meetings, join };
}
const once = (s, ev) => new Promise((r) => s.once(ev, r));

test('翻頁送到其他人，後加入的人直接拿到目前狀態（FR-07、FR-09）', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  assert.deepEqual(a.state.peers.map((p) => [p.name, p.host]), [['講者', true]]);

  const got = once(a, 'slide-change');
  host.emit('slide-change', { page: 3, source: 'gesture' });
  assert.deepEqual(await got, { page: 3, source: 'gesture' });
  await host.emitWithAck('black', { on: true });
  await host.emitWithAck('ink', { page: 3, start: true, pts: [[0.1, 0.1]] });
  await host.emitWithAck('ink', { page: 3, start: false, pts: [[0.2, 0.2]] });
  await host.emitWithAck('ink', { page: 3, start: true, pts: [[0.5, 0.5]], tool: 'hl' }); // 螢光筆
  await host.emitWithAck('ink', { page: 3, start: true, pts: [[0.6, 0.6]], tool: 'xx' }); // 不認得的工具當一般筆
  await host.emitWithAck('video-state', { page: 3, videoIndex: 0, playing: true, time: 10 });
  await new Promise((r) => setTimeout(r, 100));

  const { state } = await join('B');
  assert.equal(state.deckId, DECK.deckId);
  assert.equal(state.page, 3);
  assert.equal(state.black, true);
  assert.deepEqual(state.ink, { 3: [{ pts: [[0.1, 0.1], [0.2, 0.2]] }, { pts: [[0.5, 0.5]], tool: 'hl' }, { pts: [[0.6, 0.6]] }] });
  assert.ok(state.video.playing && state.video.time >= 10.09 && state.video.time < 12, `time ${state.video.time}`);
});

test('非講者與假講者不能控制簡報（T-08）', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  let leaked = false;
  host.onAny(() => { leaked = true; });
  for (const [ev, msg] of [['slide-change', { page: 2 }], ['pointer', { x: 0, y: 0 }], ['black', { on: true }], ['ink-clear', null],
    ['ink', { page: 1, start: true, pts: [[0, 0]] }], ['video-state', { page: 1, videoIndex: 0, playing: true, time: 0 }]]) {
    assert.ok((await a.emitWithAck(ev, msg)).error, ev);
  }
  a.emit('end-room');
  assert.ok((await join('駭客', 'f'.repeat(32))).error);
  assert.equal(room.page, 1);
  assert.equal(leaked, false);
  assert.equal(getRoom(room.id), room);
});

test('不合法的內容被拒絕', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  for (const [ev, msg] of [['slide-change', { page: 6 }], ['slide-change', null], ['pointer', { x: 2, y: 0 }], ['pointer', 'x'],
    ['ink', { page: 1, pts: [['a', 0]] }], ['video-state', { page: 2, videoIndex: 0, time: 0 }]]) {
    assert.ok((await host.emitWithAck(ev, msg)).error, ev);
  }
});

test('人數上限保留講者的位子；離開會通知', async (t) => {
  const { room, join } = await setup(t);
  const guests = [];
  for (let i = 1; i < MAX_PEERS; i++) guests.push(await join(`G${i}`));
  assert.match((await join('多的')).error, /已滿/);
  const host = await join('講者', room.hostToken);
  assert.equal(host.state.peers.length, MAX_PEERS - 1);
  const left = once(host, 'peer-left');
  guests[0].disconnect();
  assert.equal((await left).name, 'G1');
});

test('講者離線時影片暫停；重新加入取代舊連線；結束會議', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  await host.emitWithAck('video-state', { page: 1, videoIndex: 0, playing: true, time: 5 });
  const replaced = once(host, 'replaced'), paused = new Promise((r) => a.on('video-state', (v) => !v.playing && r(v)));
  const host2 = await join('講者', room.hostToken);
  await Promise.all([replaced, paused]);
  assert.equal([...room.peers.values()].filter((p) => p.host).length, 1);
  const ended = once(a, 'room-ended');
  host2.emit('end-room');
  await ended;
  assert.equal(getRoom(room.id), undefined);
});

test('換簡報會重設頁碼與筆跡並通知所有人', async (t) => {
  const { room, meetings, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  await host.emitWithAck('slide-change', { page: 4, source: 'key' });
  await host.emitWithAck('ink', { page: 4, start: true, pts: [[0, 0]] });
  const loaded = once(host, 'deck-loaded');
  meetings.setDeck(room, { deckId: 'fedcba9876543210', pageCount: 2 });
  assert.deepEqual(await loaded, { deckId: 'fedcba9876543210', pageCount: 2 });
  assert.equal(room.page, 1);
  assert.deepEqual(room.ink, {});
});

test('連線資訊只轉給同會議的人；鏡頭、麥克風狀態會同步', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  const got = once(host, 'signal');
  a.emit('signal', { to: host.id, sdp: { type: 'offer', sdp: 'x' } });
  assert.deepEqual(await got, { from: a.id, sdp: { type: 'offer', sdp: 'x' } });

  const other = createRoom(DECK);
  const outsider = await join('B', undefined, other.id);
  let leaked = false;
  host.on('signal', () => { leaked = true; });
  outsider.emit('signal', { to: host.id, sdp: { type: 'offer', sdp: 'x' } });
  await outsider.emitWithAck('slide-change', {}); // 等伺服器處理完上一則
  a.emit('signal', { to: 'nobody', candidate: {} });
  a.emit('signal', null);

  const state = once(host, 'media-state');
  a.emit('media-state', { cam: true, mic: 'yes' });
  assert.deepEqual(await state, { peerId: a.id, cam: true, mic: false, portrait: null });
  assert.equal(leaked, false);
  const pstate = once(host, 'media-state');
  a.emit('media-state', { cam: true, mic: false, portrait: { layout: 'corner', opacity: 0.5, x: 1 } });
  assert.deepEqual((await pstate).portrait, { layout: 'corner', opacity: 0.5 });
  const bad = once(host, 'media-state');
  a.emit('media-state', { cam: true, mic: false, portrait: { layout: 'off', opacity: 2 } });
  assert.equal((await bad).portrait, null);
  a.emit('media-state', { cam: true, mic: false, portrait: { layout: 'full', opacity: 1 } });
  await a.emitWithAck('slide-change', {});
  const b = await join('C');
  const seen = b.state.peers.find((p) => p.name === 'A');
  assert.equal(seen.cam, true);
  assert.deepEqual(seen.portrait, { layout: 'full', opacity: 1 });
});

test('主持人指定主講者：操控權移交、收回、主講者離線自動收回', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  const b = await join('B');
  assert.ok((await a.emitWithAck('set-presenter', { peerId: a.id })).error, '與會者不能自己當主講者');
  assert.ok((await host.emitWithAck('set-presenter', { peerId: 'nobody' })).error);
  assert.ok((await host.emitWithAck('set-presenter', { peerId: host.id })).error, '主持人本來就能操控');

  const told = once(b, 'presenter');
  assert.ok((await host.emitWithAck('set-presenter', { peerId: a.id })).ok);
  assert.deepEqual(await told, { peerId: a.id });
  assert.ok((await host.emitWithAck('slide-change', { page: 2 })).error, '主講者在時主持人不能翻頁');
  assert.ok((await b.emitWithAck('slide-change', { page: 2 })).error);
  const got = once(host, 'slide-change');
  assert.ok((await a.emitWithAck('slide-change', { page: 4 })).ok);
  assert.equal((await got).page, 4);
  assert.equal((await join('C')).state.presenter, a.id, '後加入的人知道主講者是誰');

  await host.emitWithAck('set-presenter', { peerId: null });
  assert.ok((await a.emitWithAck('slide-change', { page: 1 })).error, '收回後主講者不能再翻頁');
  assert.ok((await host.emitWithAck('slide-change', { page: 1 })).ok);

  await host.emitWithAck('set-presenter', { peerId: b.id });
  const back = once(host, 'presenter');
  b.disconnect();
  assert.deepEqual(await back, { peerId: null });
  assert.equal(getRoom(room.id).presenter, null);
});

test('聊天、舉手、表情：所有人都收到，後加入的人看得到聊天記錄與舉手', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  const got = once(host, 'chat');
  a.emit('chat', { text: '  哈囉  ' });
  assert.deepEqual((({ peerId, name, text }) => ({ peerId, name, text }))(await got), { peerId: a.id, name: 'A', text: '哈囉' });
  a.emit('chat', { text: '   ' });
  a.emit('chat', { text: 'x'.repeat(600) });

  const up = once(host, 'hand');
  a.emit('hand', { up: true });
  assert.deepEqual(await up, { peerId: a.id, up: true });
  const r = once(host, 'reaction');
  a.emit('reaction', { emoji: '🎉' });
  assert.deepEqual(await r, { peerId: a.id, emoji: '🎉' });
  let extra = 0;
  host.on('reaction', () => { extra++; });
  a.emit('reaction', { emoji: '👍' }); // 太快，被限速
  a.emit('reaction', { emoji: '💩' }); // 不在清單

  const b = await join('B');
  assert.deepEqual(b.state.chat.map((m) => m.text.length), [2, 500]);
  assert.equal(b.state.peers.find((p) => p.name === 'A').hand, true);
  assert.equal(extra, 0);

  let wrong = false;
  host.on('hand', (m) => { if (m.up) wrong = true; });
  b.emit('hand', { peerId: a.id, up: false }); // 與會者不能幫別人放下
  b.emit('hand', { peerId: a.id, up: true });
  const down = once(a, 'hand');
  host.emit('hand', { peerId: a.id, up: false });
  assert.deepEqual(await down, { peerId: a.id, up: false });
  assert.equal(wrong, false);
});

test('主持人可以把與會者靜音、移出；與會者不行', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  const b = await join('B');
  assert.ok((await b.emitWithAck('mute-peer', { peerId: a.id })).error);
  assert.ok((await b.emitWithAck('kick-peer', { peerId: a.id })).error);
  assert.ok((await host.emitWithAck('kick-peer', { peerId: host.id })).error, '不能移出主持人');
  const muted = once(a, 'force-mute');
  assert.ok((await host.emitWithAck('mute-peer', { peerId: a.id })).ok);
  await muted;
  const kicked = once(a, 'kicked'), left = once(b, 'peer-left');
  assert.ok((await host.emitWithAck('kick-peer', { peerId: a.id })).ok);
  await kicked;
  assert.equal((await left).name, 'A');
  assert.equal(room.peers.size, 2);
});

test('分享螢幕：同時一個人，後來的人接手；分享的人離線就停止', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  const a = await join('A');
  let got = once(host, 'screen');
  a.emit('screen', { on: true });
  assert.deepEqual(await got, { peerId: a.id });
  assert.equal((await join('B')).state.screen, a.id);
  got = once(a, 'screen');
  host.emit('screen', { on: true });
  assert.deepEqual(await got, { peerId: host.id });
  a.emit('screen', { on: false }); // 已經被接手，不影響
  got = once(host, 'screen');
  a.emit('screen', { on: true });
  assert.deepEqual(await got, { peerId: a.id });
  got = once(host, 'screen');
  a.disconnect();
  assert.deepEqual(await got, { peerId: null });
});

test('等候室：主持人允許才進得來、拒絕就斷線；允許過的人重連不必再等，被移出要重新等', async (t) => {
  const { room, join } = await setup(t);
  const host = await join('講者', room.hostToken);
  let list = once(host, 'waiting');
  const a = await join('A', undefined, room.id, { wait: true });
  assert.deepEqual(a.res, { waiting: true });
  assert.deepEqual((await list).map((w) => w.name), ['A']);
  assert.equal(room.peers.size, 1);
  let leaked = false;
  a.on('chat', () => { leaked = true; });
  host.emit('chat', { text: '等候中的人看不到' });
  assert.ok((await a.emitWithAck('slide-change', { page: 2 })).error, '等候中不能操作');

  list = once(host, 'waiting');
  const b = await join('B', undefined, room.id, { wait: true });
  await list;
  assert.ok((await b.emitWithAck('admit', { id: a.id, allow: true })).error, '與會者不能允許別人');

  const admitted = once(a, 'admitted'), state = once(a, 'room-state');
  assert.ok((await host.emitWithAck('admit', { id: a.id, allow: true })).ok);
  const { guestToken } = await admitted;
  assert.equal((await state).peers[0].name, '講者');
  assert.equal(room.peers.size, 2);
  assert.equal(leaked, false);

  const denied = once(b, 'join-denied');
  assert.ok((await host.emitWithAck('admit', { id: b.id, allow: false })).ok);
  await denied;
  assert.equal(room.waiting.size, 0);
  assert.ok((await host.emitWithAck('admit', { id: b.id, allow: true })).error, '已經不在等候室');

  // 重新連線：帶通行碼直接進
  a.disconnect();
  assert.ok((await join('A', undefined, room.id, { guestToken })).res.ok, '帶通行碼直接進');
  const a2 = await join('A2', undefined, room.id, { wait: true });
  assert.ok(a2.res.waiting);
  a2.disconnect();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(room.waiting.size, 0, '等候中離開就從名單移除');
  assert.ok(room.admitted.has(guestToken));

  // 被移出：通行碼作廢
  const c = await join('C');
  const cToken = [...room.admitted].at(-1);
  await host.emitWithAck('kick-peer', { peerId: c.id });
  assert.equal(room.admitted.has(cToken), false);

  // 結束會議時，等候中的人也會收到
  const d = await join('D', undefined, room.id, { wait: true });
  const ended = once(d, 'room-ended');
  host.emit('end-room');
  await ended;
});
