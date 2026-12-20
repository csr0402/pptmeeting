// 會議側欄與溝通（第 4 段）：參與者清單（主持人可靜音、移出、指定主講者）、聊天、舉手、表情反應。
// socket 由 meeting.js 建立後交給 attachPanel；人員資料跟 meeting.js、rtc.js 共用同一批物件。
import { setMic, refreshTile } from './rtc.js';

const REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉']; // 跟伺服器 lib/rooms.js 一致
const $ = (id) => document.getElementById(id);
const panel = $('panel'), title = panel.querySelector('h2'), people = $('people'), log = $('chat-log');
const chatInput = $('chat-input'), handBtn = $('hand-toggle'), peopleBtn = $('people-toggle'), chatBtn = $('chat-toggle');
const reactMenu = $('react-menu'), stage = $('stage');

let socket = null, ctx = null, unread = 0;

/** ctx: { peers: Map, isHost(), presenter(), notify(text) } */
export function attachPanel(s, c) {
  socket = s; ctx = c;
  socket.on('waiting', renderLobby);
  socket.on('room-state', ({ chat, waiting }) => {
    renderLobby(waiting ?? []);
    log.replaceChildren();
    for (const m of chat) addChat(m, false);
    handBtn.setAttribute('aria-pressed', 'false'); // 重新連線＝新的人，手是放下的
    renderPeople();
  });
  socket.on('chat', (m) => addChat(m, m.peerId !== socket.id));
  socket.on('hand', ({ peerId, up }) => {
    const p = ctx.peers.get(peerId);
    if (!p) return;
    p.hand = up;
    refreshTile(peerId);
    if (peerId === socket.id) {
      handBtn.setAttribute('aria-pressed', String(up));
      if (!up && !ctx.isHost() && handBtn.dataset.lowering !== '1') ctx.notify('主持人幫你放下了手');
      delete handBtn.dataset.lowering;
    } else if (up) ctx.notify(`✋ ${p.name} 舉手了`);
  });
  socket.on('reaction', ({ peerId, emoji }) => float(emoji, ctx.peers.get(peerId)?.name ?? ''));
  socket.on('force-mute', () => { setMic(false); ctx.notify('主持人把你靜音了'); });
}

// --- 等候室（第 6 段）：主持人看到誰在等，按允許或拒絕 ---
const lobby = $('lobby');
function renderLobby(list) {
  lobby.hidden = !list.length;
  lobby.replaceChildren(...list.map(({ id, name }) => {
    const row = document.createElement('div'), text = document.createElement('span');
    text.textContent = `${name} 想加入會議`;
    const btn = (allow, label) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = allow ? 'allow' : 'deny';
      b.addEventListener('click', () => socket.emit('admit', { id, allow }, (res) => res?.error && ctx.notify(res.error)));
      return b;
    };
    row.append(text, btn(true, '允許'), btn(false, '拒絕'));
    return row;
  }));
}

// --- 參與者清單 ---
function renderPeople() {
  if (!ctx) return;
  const list = [...ctx.peers.values()].sort((a, b) => b.host - a.host || b.hand - a.hand);
  peopleBtn.textContent = `👥 ${list.length}`;
  if (panel.dataset.tab === 'people') title.textContent = `參與者（${list.length}）`;
  people.replaceChildren(...list.map((p) => {
    const li = document.createElement('li'), presenting = p.peerId === ctx.presenter();
    const name = document.createElement('span');
    name.textContent = `${p.host ? '⭐ ' : ''}${presenting ? '🎤 ' : ''}${p.name}${p.peerId === socket.id ? '（我）' : ''}`;
    const icons = document.createElement('span');
    icons.className = 'icons';
    icons.textContent = `${p.hand ? '✋' : ''}${p.mic ? '🎙' : '🔇'}${p.cam ? '📷' : ''}`;
    li.append(name, icons);
    if (ctx.isHost() && !p.host) {
      const acts = document.createElement('div');
      acts.className = 'acts';
      const btn = (act, text) => {
        const b = document.createElement('button');
        Object.assign(b.dataset, { act, id: p.peerId });
        b.textContent = text;
        return b;
      };
      if (p.hand) acts.append(btn('lower', '放下手'));
      if (p.mic) acts.append(btn('mute', '靜音'));
      acts.append(btn('presenter', presenting ? '收回主講' : '設為主講者'), btn('kick', '移出'));
      li.append(acts);
    }
    return li;
  }));
}
document.addEventListener('peers-changed', renderPeople);

people.addEventListener('click', (e) => {
  const { act, id } = e.target.dataset ?? {};
  const p = ctx?.peers.get(id);
  if (!p) return;
  const ack = (res) => res?.error && ctx.notify(res.error);
  if (act === 'lower') socket.emit('hand', { peerId: id, up: false });
  if (act === 'mute') socket.emit('mute-peer', { peerId: id }, ack);
  if (act === 'presenter') document.dispatchEvent(new CustomEvent('presenter-pick', { detail: id === ctx.presenter() ? null : id }));
  if (act === 'kick' && confirm(`把 ${p.name} 移出會議？`)) socket.emit('kick-peer', { peerId: id }, ack);
});

// --- 聊天 ---
function addChat({ peerId, name, text, at }, alert) {
  const li = document.createElement('li');
  li.classList.toggle('me', peerId === socket.id);
  const head = document.createElement('div'), body = document.createElement('p');
  head.append(Object.assign(document.createElement('b'), { textContent: name }),
    Object.assign(document.createElement('time'), { textContent: new Date(at).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) }));
  body.textContent = text;
  li.append(head, body);
  log.append(li);
  log.scrollTop = log.scrollHeight;
  if (!alert || (!panel.hidden && panel.dataset.tab === 'chat')) return;
  unread++;
  chatBtn.dataset.unread = unread;
  ctx.notify(`💬 ${name}：${text.slice(0, 40)}`);
}

$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text || !socket?.connected) return;
  socket.emit('chat', { text });
  chatInput.value = '';
});

// --- 側欄開關 ---
function openPanel(tab) {
  const close = !panel.hidden && panel.dataset.tab === tab;
  panel.hidden = close;
  panel.dataset.tab = tab;
  peopleBtn.setAttribute('aria-pressed', String(!close && tab === 'people'));
  chatBtn.setAttribute('aria-pressed', String(!close && tab === 'chat'));
  if (close) return;
  if (tab === 'chat') {
    title.textContent = '聊天';
    unread = 0;
    delete chatBtn.dataset.unread;
    log.scrollTop = log.scrollHeight;
    chatInput.focus();
  } else renderPeople();
}
peopleBtn.addEventListener('click', () => openPanel('people'));
chatBtn.addEventListener('click', () => openPanel('chat'));
$('panel-close').addEventListener('click', () => openPanel(panel.dataset.tab));

// --- 舉手、表情 ---
handBtn.addEventListener('click', () => {
  const up = handBtn.getAttribute('aria-pressed') !== 'true';
  if (!up) handBtn.dataset.lowering = '1';
  socket?.emit('hand', { up });
  handBtn.blur();
});

for (const emoji of REACTIONS) {
  const b = document.createElement('button');
  b.textContent = emoji;
  b.addEventListener('click', () => socket?.emit('reaction', { emoji }));
  reactMenu.append(b);
}

/** 表情從投影片左下方往上飄，3 秒後消失 */
function float(emoji, name) {
  const el = document.createElement('div');
  el.className = 'reaction';
  el.style.left = `${4 + Math.random() * 16}%`;
  el.append(emoji, Object.assign(document.createElement('small'), { textContent: name }));
  stage.append(el);
  setTimeout(() => el.remove(), 3000);
}
