import { legalMoves, isCamp, isHQ, isRail, allEdges, validateSetup, applyMove, RED } from './engine.mjs';

const $ = (s) => document.querySelector(s);
const boardEl = $('#board');
const logEl = $('#log');
const statusEl = $('#status');
const aiBox = $('#aiBox');
const aiReason = $('#aiReason');
const aiTitle = $('#aiTitle');
const spinner = $('#spinner');
const aiBadge = $('#aiBadge');

// ---------- 棋盘几何（贴真棋盘：方块棋子 + 连线 + 圆形行营） ----------
const PITCH_X = 86, PITCH_Y = 52, CELL_W = 60, CELL_H = 34, PAD = 26;
const MID_GAP = 46;   // 中线额外留白，让两军之间松开一点
const BOARD_W = PAD * 2 + PITCH_X * 4 + CELL_W;
const BOARD_H = PAD * 2 + PITCH_Y * 11 + CELL_H + MID_GAP;
const cxOf = (x) => PAD + x * PITCH_X + CELL_W / 2;
const cyOf = (y) => PAD + y * PITCH_Y + CELL_H / 2 + (y >= 6 ? MID_GAP : 0);

const RANK_NUM = { 司令: 9, 军长: 8, 师长: 7, 旅长: 6, 团长: 5, 营长: 4, 连长: 3, 排长: 2, 工兵: 1 };

let view = null;
let phase = 'setup';
let setup = new Map();   // "x,y" -> type
let selected = null;
let targets = [];
let lastCells = new Set();
let lastMove = null;      // { from: {x,y}, to: {x,y} }
let busy = false;
let currentAi = null;
let aiRunning = false;

const KEY = (x, y) => `${x},${y}`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------- 浏览器本地持久化（零服务端写盘、多人绝不串档） ----------
const LS_FORMS = 'junqi_cloud_formations_v1';
const LS_GAMES = 'junqi_cloud_games_v1';
const LS_SKINS = 'junqi_cloud_skins_v1';
const LS_ACTIVE_SKIN = 'junqi_cloud_active_skin_v1';
const LS_VIP_CODE = 'junqi_cloud_vip_code_v1';
const LS_DIFF = 'junqi_cloud_diff_v1';

function lsRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
function lsWrite(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

function getFormsStore() {
  const s = lsRead(LS_FORMS, { last: null, items: {} });
  if (!s.items || typeof s.items !== 'object') s.items = {};
  return s;
}
function getGamesStore() {
  const arr = lsRead(LS_GAMES, []);
  return Array.isArray(arr) ? arr : [];
}
function saveFinishedGameLocal(game) {
  if (!game || !game.id) return;
  const list = getGamesStore().filter(g => g.id !== game.id);
  list.unshift(game);
  lsWrite(LS_GAMES, list.slice(0, 25));
}

// ---------- Web Worker 通信（256n V4 Rust WASM 在玩家本地线程运行） ----------
const worker = new Worker(new URL('./ai-worker.js', import.meta.url), { type: 'module' });
let workerReqId = 0;
const workerPending = new Map();
worker.onmessage = (e) => {
  const { id, ok, data, error } = e.data || {};
  const entry = workerPending.get(id);
  if (!entry) return;
  workerPending.delete(id);
  if (ok) entry.resolve(data);
  else entry.reject(new Error(error || '引擎执行失败'));
};
worker.onerror = (err) => {
  console.error('[junqi-worker error]', err);
};
function callWorker(type, payload = {}) {
  return new Promise((resolve, reject) => {
    const id = ++workerReqId;
    workerPending.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload });
  });
}

let vipCode = localStorage.getItem(LS_VIP_CODE) || '';
let vipUnlocked = false;
let vipRemaining = { review: 0, skin: 0 };

async function serverApi(path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (vipCode) headers['x-vip-code'] = vipCode;
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let workerReadyPromise = null;
function ensureWorkerInit() {
  if (!workerReadyPromise) {
    const savedDiff = localStorage.getItem(LS_DIFF) || 'master';
    const sel = $('#diffSel');
    if (sel) sel.value = savedDiff;
    workerReadyPromise = callWorker('init', {
      difficulty: savedDiff,
      pastGames: getGamesStore().slice(0, 15),
    });
  }
  return workerReadyPromise;
}

// 统一调度：游戏核心全部走浏览器 Worker + localStorage，仅 VIP 复盘走口令保护的 Cloud Run 服务端
async function api(path, body) {
  await ensureWorkerInit();
  if (path === '/api/state') {
    const r = await callWorker('state');
    return { ...r, aiReady: r.wasm };
  }
  if (path === '/api/new') {
    const r = await callWorker('new');
    return { ...r, aiReady: r.wasm };
  }
  if (path === '/api/random-setup') return callWorker('randomSetup');
  if (path === '/api/start') {
    const r = await callWorker('start', body);
    return { ...r, aiReady: r.wasm };
  }
  if (path === '/api/move') {
    const r = await callWorker('move', body);
    if (r.finishedGame) saveFinishedGameLocal(r.finishedGame);
    return r;
  }
  if (path === '/api/ai') {
    const r = await callWorker('ai', body);
    if (r.finishedGame) saveFinishedGameLocal(r.finishedGame);
    return r;
  }
  if (path === '/api/undo') return callWorker('undo');
  if (path === '/api/resign') {
    const r = await callWorker('resign');
    if (r.finishedGame) saveFinishedGameLocal(r.finishedGame);
    return r;
  }
  if (path === '/api/prompt') return callWorker('prompt');

  // 阵型存档（localStorage）
  if (path === '/api/formations' && body === undefined) {
    const store = getFormsStore();
    const list = Object.entries(store.items).map(([name, placements]) => ({ name, placements }));
    return { list, last: store.last };
  }
  if (path === '/api/formations' && body) {
    const store = getFormsStore();
    store.items[body.name] = body.placements;
    store.last = body.name;
    lsWrite(LS_FORMS, store);
    return { ok: true };
  }
  if (path === '/api/formations/default') {
    const store = getFormsStore();
    store.last = body?.name || null;
    lsWrite(LS_FORMS, store);
    return { ok: true };
  }
  if (path === '/api/formations/delete') {
    const store = getFormsStore();
    delete store.items[body?.name];
    if (store.last === body?.name) store.last = Object.keys(store.items)[0] || null;
    lsWrite(LS_FORMS, store);
    return { ok: true };
  }

  // 本地棋谱复盘（localStorage）
  if (path === '/api/replay/list') {
    const games = getGamesStore();
    return {
      items: games.map(g => ({
        file: g.id,
        finishedAt: g.finishedAt,
        winner: g.winner,
        moves: g.moves || (g.moveList || []).length,
        hasMoves: Array.isArray(g.moveList) && g.moveList.length > 0,
      })),
    };
  }
  if (path.startsWith('/api/replay/load')) {
    const id = new URL(path, location.origin).searchParams.get('file');
    const game = getGamesStore().find(g => g.id === id);
    if (!game) throw new Error('本地棋谱不存在');
    return { game, thoughts: game.thoughts || [] };
  }
  if (path === '/api/replay/analyze') {
    const game = getGamesStore().find(g => g.id === body?.file);
    if (!game) throw new Error('本地棋谱不存在');
    return buildLocalJunqiReview(game);
  }

  throw new Error(`纯静态模式不支持接口：${path}`);
}

function buildLocalJunqiReview(game) {
  const events = Array.isArray(game.log) ? game.log : [];
  const fights = events.filter(e => e && (e.kind === 'fight' || e.kind === 'flag' || /炸弹|司令|军长|军旗|同归于尽|夺/.test(e.text || '')));
  const turningPoints = [];
  const flagEv = events.find(e => e && (e.kind === 'flag' || /夺.*军旗/.test(e.text || '')));
  const cmdEv = events.find(e => e && /司令/.test(e.text || '') && /阵亡|同归|吃|炸/.test(e.text || ''));
  const bombEv = events.find(e => e && /炸弹/.test(e.text || ''));
  const firstFight = fights[0];
  if (firstFight) turningPoints.push({ no: Number(firstFight.no) || 1, title: '开局首战试探', analysis: `第 ${firstFight.no || 1} 手率先交锋（${firstFight.text}），双方正式进入暗棋信息博弈阶段。` });
  if (bombEv && bombEv !== firstFight) turningPoints.push({ no: Number(bombEv.no) || 1, title: '炸弹关键兑子', analysis: `第 ${bombEv.no} 手触发炸弹交锋（${bombEv.text}），直接改写了中盘子力天平。` });
  if (cmdEv && cmdEv !== bombEv) turningPoints.push({ no: Number(cmdEv.no) || 1, title: '司令阵亡亮旗', analysis: `第 ${cmdEv.no} 手司令阵亡（${cmdEv.text}），军旗暴露后攻守节奏陡然加速。` });
  if (flagEv && !turningPoints.some(t => t.no === Number(flagEv.no))) turningPoints.push({ no: Number(flagEv.no) || game.moves || 1, title: '终局夺旗定音', analysis: `第 ${flagEv.no || game.moves} 手一锤定音（${flagEv.text}），结束整场战役。` });
  const winTxt = game.winner === 'red' ? '红方（你）成功击败 256n V4 暗棋引擎' : (game.winner === 'black' ? '蓝方（256n V4 引擎）拿下本局胜利' : '双方势均力敌');
  return {
    ok: true,
    summary: `本局共鏖战 ${game.moves || events.length} 手，发生 ${fights.length} 次关键交锋，最终${winTxt}。点击下方关键转折手可直接跳转复盘当时局势。`,
    turningPoints: turningPoints.slice(0, 3),
    tip: game.winner === 'red'
      ? '本局节奏把控出色！下局可尝试切换「🔴 绝境 · 深度」档位挑战更深层的多世界搜索。'
      : '面对 256n V4 引擎建议前 15 手先用中小子稳探后两排，保住司令不亮旗，再伺机用炸弹锁杀对方露面大子。',
  };
}

// ---------- 音效 ----------
let actx = null;
let muted = localStorage.getItem('junqi.muted') === '1';

function ac() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();
  return actx;
}

function tone(freq, { at = 0, dur = 0.18, type = 'sine', gain = 0.12, slide = 0 } = {}) {
  if (muted) return;
  const ctx = ac(), t0 = ctx.currentTime + at;
  const osc = ctx.createOscillator(), g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t0 + dur);
  osc.connect(g); g.connect(ctx.destination);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.start(t0); osc.stop(t0 + dur + 0.05);
}

function noise({ at = 0, dur = 0.2, gain = 0.12, hp = 800 } = {}) {
  if (muted) return;
  const ctx = ac(), t0 = ctx.currentTime + at;
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp;
  const g = ctx.createGain(); g.gain.value = gain;
  src.connect(f); f.connect(g); g.connect(ctx.destination);
  src.start(t0);
}

const SFX = {
  move: () => { noise({ dur: 0.08, gain: 0.06, hp: 1800 }); tone(520, { dur: 0.07, gain: 0.04, type: 'triangle' }); },
  clash: () => { noise({ dur: 0.3, gain: 0.17, hp: 260 }); tone(110, { dur: 0.32, gain: 0.15, type: 'sawtooth', slide: -50 }); },
  win: () => { tone(523, { dur: 0.13, gain: 0.11, type: 'triangle' }); tone(784, { at: 0.11, dur: 0.22, gain: 0.11, type: 'triangle' }); },
  lose: () => { tone(392, { dur: 0.15, gain: 0.11, type: 'sawtooth' }); tone(247, { at: 0.13, dur: 0.26, gain: 0.11, type: 'sawtooth' }); },
  draw: () => { noise({ dur: 0.45, gain: 0.18, hp: 180 }); tone(85, { dur: 0.45, gain: 0.1, type: 'square', slide: -35 }); },
  flag: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, { at: i * 0.13, dur: i === 3 ? 0.4 : 0.13, gain: 0.12, type: 'triangle' })); },
  put: () => { tone(660, { dur: 0.06, gain: 0.05, type: 'triangle' }); },
};

// ---------- 标记系统 ----------
const MARKS = ['?', '!', '大', '小', '雷'];
const pieceMarks = new Map(); // key "x,y" -> mark string

function markClass(m) {
  if (m === '?') return 'q';
  if (m === '!') return 'warn';
  if (m === '大') return 'big';
  if (m === '小') return 'small';
  if (m === '雷') return 'mine';
  return 'custom';
}

function cleanDeadMarks() {
  if (!view) return;
  for (const [k] of pieceMarks) {
    const [x, y] = k.split(',').map(Number);
    const cell = view.board[y]?.[x];
    if (!cell?.piece || cell.piece.owner === 'red') {
      pieceMarks.delete(k);
    }
  }
}

// ---------- 渲染 ----------
function pieceHtml(piece, x = null, y = null) {
  if (!piece) return '';
  let mark = null;
  if (x !== null && y !== null && piece.owner !== 'red') {
    mark = pieceMarks.get(KEY(x, y));
  }
  if (piece.owner === 'red') {
    const num = RANK_NUM[piece.type];
    return `<div class="piece red">${num ? `<i class="rn">${num}</i>` : ''}<span>${piece.type}</span></div>`;
  }
  if (piece.type) {
    const num = RANK_NUM[piece.type];
    const markHtml = mark ? `<span class="piece-mark mark-${markClass(mark)}">${mark}</span>` : '';
    return `<div class="piece blue enemy-revealed">${markHtml}${num ? `<i class="rn">${num}</i>` : ''}<span>${piece.type}</span></div>`;
  }
  // 敌方暗棋：直接把中间原本的问号替换成用户选的标记（不堆叠左上角标）
  if (mark) {
    return `<div class="piece enemy-hidden marked mark-${markClass(mark)}"><span>${mark}</span></div>`;
  }
  return `<div class="piece enemy-hidden">?</div>`;
}

function renderBoard() {
  const edges = allEdges();
  const roads = edges.filter(e => !e.rail).map(({ a, b }) =>
    `<line class="road-line" x1="${cxOf(a.x)}" y1="${cyOf(a.y)}" x2="${cxOf(b.x)}" y2="${cyOf(b.y)}" />`
  ).join('');
  // 铁路画成两条线：深红轨道 + 浅色枕木
  const rails = edges.filter(e => e.rail).map(({ a, b }) => {
    const x1 = cxOf(a.x), y1 = cyOf(a.y), x2 = cxOf(b.x), y2 = cyOf(b.y);
    return `<line class="rail-base" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`
      + `<line class="rail-tie" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
  }).join('');

  const cells = [];
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) cells.push(cellHtml(x, y));
  }

  boardEl.style.width = BOARD_W + 'px';
  boardEl.style.height = BOARD_H + 'px';
  // 让左侧栏宽度锁定在棋盘宽度，否则托盘会把右侧面板挤扁
  const area = boardEl.closest('.board-area');
  if (area) area.style.width = BOARD_W + 'px';

  let trailSvg = '';
  if (lastMove && lastMove.from && lastMove.to) {
    const x1 = cxOf(lastMove.from.x), y1 = cyOf(lastMove.from.y);
    const x2 = cxOf(lastMove.to.x), y2 = cyOf(lastMove.to.y);
    trailSvg = `
      <g class="move-trail-group">
        <circle cx="${x1}" cy="${y1}" r="6" class="trail-dot-from" />
        <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="trail-line-glow" />
        <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="trail-line" />
        <circle cx="${x2}" cy="${y2}" r="5" class="trail-dot-to" />
      </g>`;
  }

  boardEl.innerHTML = `
    <svg class="grid" width="${BOARD_W}" height="${BOARD_H}">
      ${roads}${rails}${trailSvg}
    </svg>
    ${cells.join('')}`;
}

function cellHtml(x, y) {
  const camp = isCamp(x, y);
  const hq = isHQ(x, y);
  const rail = isRail(x, y);
  const cls = ['cell'];
  if (camp) cls.push('camp');
  if (hq) cls.push('hq');
  if (rail) cls.push('rail');

  let piece = null;
  if (phase === 'setup') {
    const type = setup.get(KEY(x, y));
    if (type) piece = { owner: 'red', type };
  } else if (view) {
    piece = view.board[y][x].piece;
  }

  let w = CELL_W, h = CELL_H;
  if (camp) { w = 46; h = 46; }

  const left = cxOf(x) - w / 2;
  const top = cyOf(y) - h / 2;

  if (selected && selected.kind === 'board' && selected.x === x && selected.y === y) cls.push('selected');
  if (targets.some(([tx, ty]) => tx === x && ty === y)) {
    cls.push('target');
    if (piece && piece.owner !== 'red') cls.push('enemy-occupied');
  }
  // 动向高亮：起点深蓝虚框，终点亮蓝实框
  if (lastMove && lastMove.from && lastMove.from.x === x && lastMove.from.y === y) {
    cls.push('last-from');
  } else if (lastMove && lastMove.to && lastMove.to.x === x && lastMove.to.y === y) {
    cls.push('last-to');
  } else if (lastCells.has(KEY(x, y))) {
    cls.push('last-to');
  }

  // 对方军旗亮出时给个显眼标记
  if (piece && piece.owner !== 'red' && piece.type === '军旗') cls.push('enemy-flag');
  if (phase === 'play' && view && view.turn === 'red' && piece && piece.owner === 'red' && !busy) cls.push('movable');

  return `<div class="${cls.join(' ')}" data-x="${x}" data-y="${y}"
    style="left:${left}px;top:${top}px;width:${w}px;height:${h}px">${pieceHtml(piece, x, y)}</div>`;
}

function setupErrors() {
  const placements = [...setup.entries()].map(([k, type]) => {
    const [x, y] = k.split(',').map(Number);
    return { x, y, type };
  });
  return validateSetup(placements, RED).errors;
}

const PRETTY_TYPES = ['司令', '军长', '师长', '旅长', '团长', '营长', '连长', '排长', '工兵', '炸弹', '地雷', '军旗'];
const PIECE_TOTAL = { 司令: 1, 军长: 1, 师长: 2, 旅长: 2, 团长: 2, 营长: 2, 连长: 3, 排长: 3, 工兵: 3, 炸弹: 2, 地雷: 3, 军旗: 1 };

function countMine() {
  if (!view) return 0;
  let n = 0;
  for (const row of view.board) for (const c of row) if (c.piece && c.piece.owner === 'red') n++;
  return n;
}

function countMyPieces() {
  if (!view) return {};
  const counts = {};
  for (const t of PRETTY_TYPES) counts[t] = 0;
  for (const row of view.board) {
    for (const c of row) {
      if (c.piece && c.piece.owner === 'red' && c.piece.type) {
        counts[c.piece.type] = (counts[c.piece.type] || 0) + 1;
      }
    }
  }
  return counts;
}

// 状态卡、子力统计、对手风格、敌方余量
function renderSidebar() {
  const statusCard = $('#statusCard');
  const turnDot = $('#turnDot');
  const meta = $('#statusMeta');
  const inPlay = phase === 'play' && view;
  statusCard.classList.remove('turn-red', 'turn-black', 'over-win', 'over-lose');
  if (inPlay) {
    if (view.winner === 'red') statusCard.classList.add('over-win');
    else if (view.winner === 'black') statusCard.classList.add('over-lose');
    else statusCard.classList.add(view.turn === 'red' ? 'turn-red' : 'turn-black');
    const mine = countMine();
    const enemy = view.enemyOnBoard ?? 0;
    meta.textContent = `第 ${view.moveNo} 手 · 我方 ${mine} 子 · 敌方 ${enemy} 子`;
    $('#myCount').textContent = `${mine} 子`;
    $('#enemyCount').textContent = `${enemy} 子`;
  } else {
    meta.textContent = phase === 'setup' ? `已摆 ${setup.size} / 25` : '';
    $('#myCount').textContent = '';
    $('#enemyCount').textContent = '';
  }
  turnDot.title = inPlay ? (view.turn === 'red' ? '轮到你' : '电脑回合') : '';

  // 对手风格卡
  const campCard = $('#campCard');
  if (aiCampaign?.name) {
    campCard.hidden = false;
    campCard.dataset.camp = aiCampaign.id || '';
    $('#campName').textContent = aiCampaign.name;
    $('#campDesc').textContent = aiCampaign.desc || '';
  } else {
    campCard.hidden = true;
  }

  // 敌方未亮明子力
  const rosterCard = $('#rosterCard');
  rosterCard.hidden = !inPlay;
  if (inPlay && view.enemyUnknown) {
    $('#roster').innerHTML = PRETTY_TYPES.map(t => {
      const left = view.enemyUnknown[t] ?? 0;
      const total = PIECE_TOTAL[t] ?? left;
      const cls = left === 0 ? 'gone' : (RANK_NUM[t] >= 7 || t === '炸弹') ? 'hot' : '';
      return `<div class="r-item ${cls}"><span class="r-name">${t}</span><span class="r-num">${left}<i>/${total}</i></span></div>`;
    }).join('');
  }

  // 我方战损记牌器（带开关控制，默认关闭不显）
  const myRosterCard = $('#myRosterCard');
  const chkMyRoster = $('#chkMyRoster');
  const myRoster = $('#myRoster');
  if (myRosterCard && chkMyRoster && myRoster) {
    myRosterCard.hidden = !inPlay;
    const isShown = chkMyRoster.checked;
    myRoster.hidden = !isShown;
    if (inPlay && isShown) {
      const myCounts = countMyPieces();
      myRoster.innerHTML = PRETTY_TYPES.map(t => {
        const left = myCounts[t] ?? 0;
        const total = PIECE_TOTAL[t] ?? left;
        const cls = left === 0 ? 'gone' : (RANK_NUM[t] >= 7 || t === '炸弹') ? 'hot' : '';
        return `<div class="r-item ${cls}"><span class="r-name">${t}</span><span class="r-num">${left}<i>/${total}</i></span></div>`;
      }).join('');
    }
  }
}

function renderStatus() {
  statusEl.className = 'status';
  if (phase === 'setup') {
    const errs = setupErrors();
    if (setup.size !== 25) {
      statusEl.textContent = `布阵：还有 ${25 - setup.size} 枚没放`;
      statusEl.classList.add('lose');
      return;
    }
    if (errs.length) {
      statusEl.classList.add('lose');
      statusEl.textContent = '布阵还不合法：' + errs.slice(0, 2).join('；');
    } else {
      statusEl.textContent = '布阵完成 · 点「开始对局」（想换位置就点一枚再点另一枚）';
    }
    return;
  }
  if (!view) return;
  if (view.winner === 'red') { statusEl.classList.add('win'); statusEl.textContent = '🎉 你赢了！'; return; }
  if (view.winner === 'black') { statusEl.classList.add('lose'); statusEl.textContent = '你输了 · 底牌已全部亮出'; return; }
  statusEl.textContent = view.turn === 'red' ? '轮到你走' : '电脑思考中…';
}

function render() {
  renderBoard();
  renderLog();
  renderStatus();
  renderSidebar();
  $('#setupBar').style.display = phase === 'setup' ? '' : 'none';
  const startBtn = $('#btnStart');
  if (startBtn) startBtn.disabled = phase === 'setup' && (setup.size !== 25 || setupErrors().length > 0);
}

function renderLog() {
  const items = (view?.log ?? []).slice(-40).map(e =>
    `<li class="${e.kind ?? ''}">${escapeHtml(e.text)}</li>`
  );
  logEl.innerHTML = items.join('');
  logEl.scrollTop = logEl.scrollHeight;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  el.classList.remove('show');
  void el.offsetWidth;          // 重新触发动画
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); el.hidden = true; }, 2400);
}

// ---------- 思考指示 ----------
let thinkTimer = null, thinkStart = 0;

function setThinking(on, text = '电脑思考中') {
  clearInterval(thinkTimer);
  aiBox.hidden = false;
  spinner.classList.toggle('on', on);
  if (!on) return;
  thinkStart = Date.now();
  aiTitle.textContent = `${text}…`;
  thinkTimer = setInterval(() => {
    aiTitle.textContent = `${text}… ${((Date.now() - thinkStart) / 1000).toFixed(0)}s`;
  }, 200);
}

function aiLine(ai, withReason) {
  const route = ai.from && ai.to ? `${ai.piece || '一子'} (${ai.from.x},${ai.from.y})→(${ai.to.x},${ai.to.y})` : '';
  const why = withReason && ai.reason ? `「${ai.reason}」` : '';
  return [route, why].filter(Boolean).join('　') || '（已走子）';
}

let aiModel = '模型';
let aiCampaign = null;

// "agy-gemini-3.8-flash-medium" → "Gemini 3.8 Flash"
function prettyModel(m) {
  const s = String(m || '').replace(/^agy-/, '').replace(/-(low|medium|high)$/i, '');
  return s.split('-').map(w => /^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || '模型';
}

function showAiBadge(s) {
  aiModel = s?.model || aiModel;
  if (s?.campaign) aiCampaign = s.campaign;
  const ready = Boolean(s?.aiReady ?? s?.wasm ?? true);
  aiBadge.innerHTML = ready
    ? `<span class="live"></span>${escapeHtml(aiModel)}`
    : 'AI：JS Alpha-Beta 兜底';
  aiBadge.title = `本地 Web Worker 引擎：${aiModel}（零服务端算力）`;
  aiBadge.classList.toggle('ready', ready);
  const chip = $('#campChip');
  if (chip) {
    chip.hidden = !aiCampaign?.name;
    chip.textContent = aiCampaign?.name || '';
    chip.dataset.camp = aiCampaign?.id || '';
    chip.title = aiCampaign?.desc ? `本局对手风格：${aiCampaign.desc}` : '';
  }
  if (typeof renderSidebar === 'function' && document.readyState !== 'loading') renderSidebar();
}

function renderAiBox() {
  if (!currentAi) { aiBox.hidden = true; return; }
  const withReason = $('#chkReason')?.checked;
  const score = currentAi.score !== undefined ? `　评分 ${currentAi.score}` : '';
  aiReason.textContent = aiLine(currentAi, withReason) + score + (currentAi.note ? '　⚠️ ' + currentAi.note : '');
  aiTitle.textContent = `电脑的上一步 · ${aiModel}`;
  aiBox.hidden = false;
}

// ---------- 动画 ----------
const cellAt = (x, y) => boardEl.querySelector(`.cell[data-x="${x}"][data-y="${y}"]`);

// 调试日志（排查动画卡住）
const dbg = [];
function dlog(m) { dbg.push(`${String(Date.now() % 100000).padStart(5, '0')} ${m}`); if (dbg.length > 300) dbg.shift(); }

function slide(from, to, actor, { sound = true } = {}) {
  return new Promise((resolve) => {
    const a = cellAt(from.x, from.y);
    const b = cellAt(to.x, to.y);
    if (!a || !b) return resolve();
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const flyer = document.createElement('div');
    flyer.className = 'flyer';
    flyer.innerHTML = pieceHtml(actor);
    Object.assign(flyer.style, {
      left: ra.left + 'px', top: ra.top + 'px',
      width: ra.width + 'px', height: ra.height + 'px',
    });
    document.body.appendChild(flyer);
    a.classList.add('vacated');
    dlog(`slide ${from.x},${from.y}->${to.x},${to.y}`);
    if (sound) SFX.move();

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      flyer.remove();
      a.classList.remove('vacated');
      dlog(`done ${from.x},${from.y}->${to.x},${to.y}`);
      resolve();
    };
    try {
      const anim = flyer.animate(
        [{ transform: 'translate(0px, 0px)' },
         { transform: `translate(${rb.left - ra.left}px, ${rb.top - ra.top}px)` }],
        { duration: 240, easing: 'cubic-bezier(.25,.8,.3,1)', fill: 'forwards' }
      );
      if (anim && anim.finished && anim.finished.then) anim.finished.then(finish).catch(finish);
    } catch (e) {
      dlog('animate 异常: ' + e.message);
    }
    setTimeout(() => { dlog('timeout ' + from.x + ',' + from.y); finish(); }, 700);
  });
}

function pieceName(p) {
  const side = p.owner === 'red' ? '红' : '蓝';
  return side + (p.type ?? '方一子');
}

function showDuel(ev) {
  const cell = cellAt(ev.to.x, ev.to.y);
  const r = cell.getBoundingClientRect();
  const mine = {
    attackerWins: ev.actor.owner === 'red',
    defenderWins: ev.target.owner === 'red',
    bothDie: null,
  }[ev.verdict];

  const label = { attackerWins: '进攻方胜', defenderWins: '防守方胜', bothDie: '同归于尽' }[ev.verdict];
  const cls = mine === true ? 'win' : mine === false ? 'lose' : 'draw';
  const mineText = mine === true ? '你吃掉了它' : mine === false ? '你被吃掉了' : '两败俱伤';

  const card = document.createElement('div');
  card.className = 'duel-card';
  card.innerHTML = `
    <div class="duel-names">${pieceName(ev.actor)} <b>⚔</b> ${pieceName(ev.target)}</div>
    <div class="duel-verdict ${cls}">${label} · ${mineText}</div>`;
  const left = Math.min(Math.max(6, r.left + r.width / 2 - 100), window.innerWidth - 210);
  const above = r.top - 82;
  const top = above > 8 ? above : r.bottom + 10;
  card.style.left = left + 'px';
  card.style.top = top + 'px';
  document.body.appendChild(card);
  cell.classList.add('shake');
  setTimeout(() => cell.classList.remove('shake'), 420);
  return card;
}

async function playEvents(events, onLanded) {
  for (const ev of events || []) {
    if (ev.kind === 'move') {
      await slide(ev.from, ev.to, ev.actor);
      if (onLanded) onLanded();
      await sleep(60);
    } else if (ev.kind === 'fight') {
      await slide(ev.from, ev.to, ev.actor, { sound: false });
      if (onLanded) onLanded();        // 落地即结算棋盘，避免棋子"弹回原地"
      SFX.clash();
      const card = showDuel(ev);
      await sleep(150);
      const mine = { attackerWins: ev.actor.owner === 'red', defenderWins: ev.target.owner === 'red', bothDie: null }[ev.verdict];
      if (mine === true) SFX.win(); else if (mine === false) SFX.lose(); else SFX.draw();
      await sleep(1350);
      card.remove();
    } else if (ev.kind === 'flag') {
      await slide(ev.from, ev.to, ev.actor, { sound: false });
      if (onLanded) onLanded();
      SFX.flag();
      const cell = cellAt(ev.to.x, ev.to.y);
      const r = cell.getBoundingClientRect();
      const card = document.createElement('div');
      card.className = 'duel-card';
      card.innerHTML = `<div class="duel-names">${pieceName(ev.actor)} 夺得军旗</div>
        <div class="duel-verdict ${ev.winner === 'red' ? 'win' : 'lose'}">${ev.winner === 'red' ? '你赢了' : '你输了'}</div>`;
      card.style.left = Math.min(Math.max(6, r.left + r.width / 2 - 100), window.innerWidth - 210) + 'px';
      card.style.top = Math.max(6, r.top - 74) + 'px';
      document.body.appendChild(card);
      await sleep(1700);
      card.remove();
    }
  }
}

// ---------- 布阵（全部摆好后自由调换） ----------
const MY_SIDE_START = 6;   // y>=6 是己方半场

function inMyHalf(x, y) { return y >= MY_SIDE_START; }

function setupClick(x, y) {
  const k = KEY(x, y);
  const occupied = setup.has(k);

  // 选中一枚 → 点另一枚：交换；点空格：移动；点对面：拒绝
  if (selected?.kind === 'board') {
    if (selected.x === x && selected.y === y) { selected = null; return render(); }
    if (!inMyHalf(x, y)) return toast('那是对方半场，摆不了的');
    if (isCamp(x, y)) return toast('行营里不能放棋子');

    const fromK = KEY(selected.x, selected.y);
    const moving = setup.get(fromK);
    if (occupied) {
      const other = setup.get(k);
      setup.set(k, moving);
      setup.set(fromK, other);        // 交换
      SFX.put();
    } else {
      setup.set(k, moving);
      setup.delete(fromK);            // 移动
    }
    selected = null;
    return render();
  }

  if (!inMyHalf(x, y)) return toast('那是对方半场，摆不了的');
  if (occupied) { selected = { kind: 'board', x, y }; SFX.put(); }
  render();
}

function randomFill() {
  return api('/api/random-setup').then(({ placements }) => {
    setup = new Map(placements.map(p => [KEY(p.x, p.y), p.type]));
    selected = null;
    render();
  });
}

boardEl.addEventListener('click', (e) => {
  const cell = e.target.closest('.cell');
  if (!cell) return;
  const x = +cell.dataset.x, y = +cell.dataset.y;
  if (busy) return;
  if (phase === 'setup') return setupClick(x, y);
  playClick(x, y);
});

let activeMarkCoord = null;
const markMenu = $('#markMenu');

function showMarkMenu(x, y, clientX, clientY) {
  if (!markMenu) return;
  activeMarkCoord = { x, y };
  markMenu.hidden = false;
  const menuW = 196, menuH = 88;
  let left = clientX + 10;
  let top = clientY + 10;
  if (left + menuW > window.innerWidth) left = clientX - menuW - 10;
  if (top + menuH > window.innerHeight) top = clientY - menuH - 10;
  markMenu.style.left = `${Math.max(10, left)}px`;
  markMenu.style.top = `${Math.max(10, top)}px`;
}

function hideMarkMenu() {
  if (markMenu && !markMenu.hidden) {
    markMenu.hidden = true;
    activeMarkCoord = null;
  }
}

if (markMenu) {
  markMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('.mark-btn');
    if (!btn || !activeMarkCoord) return;
    const m = btn.dataset.mark;
    const k = KEY(activeMarkCoord.x, activeMarkCoord.y);
    if (m) {
      pieceMarks.set(k, m);
    } else {
      pieceMarks.delete(k); // ✕ 清除标记变空白
    }
    SFX.put();
    hideMarkMenu();
    renderBoard();
  });
}

document.addEventListener('pointerdown', (e) => {
  if (markMenu && !markMenu.hidden && !e.target.closest('#markMenu')) {
    hideMarkMenu();
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideMarkMenu();
});

boardEl.addEventListener('contextmenu', (e) => {
  const cell = e.target.closest('.cell');
  if (!cell) return;
  e.preventDefault();
  if (phase === 'setup') {
    selected = null;
    render();
    return;
  }
  if (phase === 'play' && view && !busy) {
    const x = +cell.dataset.x, y = +cell.dataset.y;
    const p = view.board[y]?.[x]?.piece;
    if (p && p.owner !== 'red') {
      showMarkMenu(x, y, e.clientX, e.clientY);
    }
  }
});

boardEl.addEventListener('dragstart', (e) => {
  if (phase !== 'setup') return;
  const piece = e.target.closest('.piece');
  if (!piece) return;
  const cell = piece.closest('.cell');
  if (cell) selected = { kind: 'board', x: +cell.dataset.x, y: +cell.dataset.y };
});

boardEl.addEventListener('dragover', (e) => { if (phase === 'setup') e.preventDefault(); });

boardEl.addEventListener('drop', (e) => {
  if (phase !== 'setup') return;
  e.preventDefault();
  const cell = e.target.closest('.cell');
  if (!cell) return;
  const x = +cell.dataset.x, y = +cell.dataset.y;
  if (!selected || selected.kind !== 'board') return;
  if (!inMyHalf(x, y)) return toast('那是对方半场，摆不了的');
  if (isCamp(x, y)) return toast('行营里不能放棋子');
  const k = KEY(x, y), fromK = KEY(selected.x, selected.y);
  if (k === fromK) { selected = null; return render(); }
  const moving = setup.get(fromK);
  if (setup.has(k)) {
    const other = setup.get(k);
    setup.set(k, moving);
    setup.set(fromK, other);
  } else {
    setup.set(k, moving);
    setup.delete(fromK);
  }
  selected = null;
  SFX.put();
  render();
});

// ---------- 对局 ----------
function pseudoState() {
  const board = view.board.map(row => row.map(c =>
    c.piece ? { owner: c.piece.owner, type: c.piece.type } : null
  ));
  return { board };
}

function playClick(x, y) {
  if (!view || view.winner || view.turn !== 'red' || busy) return;
  const cell = view.board[y][x];

  if (targets.some(([tx, ty]) => tx === x && ty === y)) {
    return doMove(selected.x, selected.y, x, y);
  }
  if (cell.piece && cell.piece.owner === 'red') {
    selected = { kind: 'board', x, y };
    targets = legalMoves(pseudoState(), x, y);
  } else {
    selected = null;
    targets = [];
  }
  render();
}

async function aiStep() {
  if (aiRunning || !view || view.turn !== 'black' || view.winner || view.phase !== 'play') return;
  aiRunning = true;
  busy = true;
  setThinking(true);
  const t0 = performance.now();
  try {
    const r2 = await api('/api/ai', {});
    const elapsed = performance.now() - t0;
    if (elapsed < 550) await sleep(550 - elapsed);
    setThinking(false);
    const apply = () => {
      view = r2.view;
      currentAi = r2.ai;
      if (r2.ai?.from && r2.ai?.to) {
        const fromK = KEY(r2.ai.from.x, r2.ai.from.y);
        const toK = KEY(r2.ai.to.x, r2.ai.to.y);
        if (pieceMarks.has(fromK)) {
          pieceMarks.set(toK, pieceMarks.get(fromK));
          pieceMarks.delete(fromK);
        }
        lastCells = new Set([fromK, toK]);
        lastMove = { from: { ...r2.ai.from }, to: { ...r2.ai.to } };
      }
      cleanDeadMarks();
      render();
    };
    await playEvents(r2.events, apply);
    apply();
    renderAiBox();
  } catch (e) {
    statusEl.className = 'status lose';
    statusEl.textContent = '电脑走子失败：' + e.message;
  } finally {
    aiRunning = false;
    busy = false;
    setThinking(false);
    render();
  }
}

async function doMove(fx, fy, tx, ty) {
  busy = true;
  selected = null;
  targets = [];
  render();

  try {
    const r = await api('/api/move', { from: { x: fx, y: fy }, to: { x: tx, y: ty } });
    const apply = () => {
      view = r.view;
      phase = 'play';
      lastCells = new Set([KEY(fx, fy), KEY(tx, ty)]);
      lastMove = { from: { x: fx, y: fy }, to: { x: tx, y: ty } };
      if (r.ai) currentAi = r.ai;
      cleanDeadMarks();
      render();
    };
    await playEvents(r.events, apply);
    apply();
    renderAiBox();
    if (view.winner) return;
    if (view.turn === 'black') await aiStep();
  } catch (e) {
    statusEl.className = 'status lose';
    statusEl.textContent = '出错：' + e.message;
  } finally {
    busy = false;
    setThinking(false);
    render();
  }
}

function currentPlacements() {
  return [...setup.entries()].map(([k, type]) => {
    const [x, y] = k.split(',').map(Number);
    return { x, y, type };
  });
}

async function loadFormationList() {
  const r = await api('/api/formations');
  const sel = $('#formSel');
  sel.innerHTML = r.list.length
    ? r.list.map(f => `<option value="${f.name}"${f.name === r.last ? ' selected' : ''}>${f.name}</option>`).join('')
    : '<option value="">（还没有存档）</option>';
  return r;
}

async function applyFormation(name) {
  if (!name) return toast('先选一个阵型');
  const r = await api('/api/formations');
  const f = r.list.find(x => x.name === name);
  if (!f) return toast('没有这个阵型');
  setup = new Map(f.placements.map(p => [KEY(p.x, p.y), p.type]));
  selected = null;
  await api('/api/formations/default', { name }).catch(() => {});
  render();
  toast(`已载入阵型「${name}」`);
}

// ---------- 生命周期 ----------
async function newGame() {
  const r = await api('/api/new', {});
  const forms = await loadFormationList();
  const def = forms.list.find(f => f.name === forms.last);
  // 有存档就用你的阵型，没有才摇一套随机的
  const placements = def ? def.placements : (await api('/api/random-setup')).placements;
  view = r.view;
  phase = 'setup';
  setup = new Map(placements.map(p => [KEY(p.x, p.y), p.type]));
  selected = null;
  targets = [];
  lastCells = new Set();
  lastMove = null;
  pieceMarks.clear();
  currentAi = null;
  aiReason.textContent = '';
  aiBox.hidden = true;
  showAiBadge(r);
  render();
  if (def) toast(`已载入你的阵型「${def.name}」，直接点开始对局即可`);
}

async function startGame() {
  if (setup.size !== 25) return toast(`还有 ${25 - setup.size} 枚棋子没放好`);
  const errs = setupErrors();
  if (errs.length) return toast('布阵不合法：' + errs[0]);
  const placements = currentPlacements();
  try {
    const r = await api('/api/start', { placements });
    view = r.view;
    phase = 'play';
    selected = null;
    targets = [];
    pieceMarks.clear();
    render();
  } catch (e) {
    statusEl.className = 'status lose';
    statusEl.textContent = '布阵不合法：' + e.message;
  }
}

function syncMuteBtn() {
  $('#btnMute').textContent = muted ? '🔇 静音' : '🔊 音效';
}

$('#btnNew').addEventListener('click', () => { if (!busy) newGame(); });
$('#btnReroll').addEventListener('click', () => { if (!busy) randomFill(); });
$('#btnStart').addEventListener('click', () => { if (!busy) startGame(); });

// ---------- 悔棋 ----------
async function undoMove() {
  if (busy) return;
  try {
    const r = await api('/api/undo', {});
    view = r.view;
    phase = 'play';
    selected = null;
    targets = [];
    lastCells = new Set();
    lastMove = null;
    currentAi = null;
    cleanDeadMarks();
    render();
    renderAiBox();
    toast('已悔棋：退回你动子之前');
  } catch (e) {
    toast('没法悔棋：' + e.message);
  }
}
$('#btnUndo').addEventListener('click', undoMove);

// ---------- 认输 ----------
$('#btnResign')?.addEventListener('click', async () => {
  if (phase !== 'play') return toast('当前不在对局中');
  if (view?.winner) return toast('对局已经结束');
  if (!confirm('确定要认输吗？认输后本局将判定电脑获胜，并亮出双方全部底牌。')) return;
  busy = true;
  try {
    const r = await api('/api/resign', {});
    view = r.view;
    render();
    SFX.lose();
    toast('你已认输，蓝方（电脑）获胜！');
  } catch (e) {
    toast('认输失败：' + e.message);
  } finally {
    busy = false;
  }
});

// ---------- 阵型存档 ----------
$('#btnFormLoad').addEventListener('click', () => { if (!busy) applyFormation($('#formSel').value); });

$('#btnFormSave').addEventListener('click', async () => {
  if (busy) return;
  const name = ($('#formName').value || '').trim();
  if (!name) return toast('先给阵型起个名字');
  if (setup.size !== 25) return toast('要摆满 25 枚才能存');
  const errs = setupErrors();
  if (errs.length) return toast('阵型不合法：' + errs[0]);
  try {
    await api('/api/formations', { name, placements: currentPlacements() });
    await loadFormationList();
    $('#formSel').value = name;
    $('#formName').value = '';
    toast(`已保存阵型「${name}」，下次开新局自动载入`);
  } catch (e) {
    toast('保存失败：' + e.message);
  }
});

$('#btnFormDel').addEventListener('click', async () => {
  if (busy) return;
  const name = $('#formSel').value;
  if (!name) return toast('没有可删的阵型');
  await api('/api/formations/delete', { name }).catch(() => {});
  await loadFormationList();
  toast(`已删除「${name}」`);
});
$('#btnClose').addEventListener('click', () => { $('#modal').hidden = true; });
$('#chkReason').addEventListener('change', renderAiBox);
const chkMyRoster = $('#chkMyRoster');
if (chkMyRoster) {
  try {
    chkMyRoster.checked = localStorage.getItem('junqi_show_my_roster') === 'true';
  } catch {}
  chkMyRoster.addEventListener('change', () => {
    try {
      localStorage.setItem('junqi_show_my_roster', chkMyRoster.checked ? 'true' : 'false');
    } catch {}
    renderSidebar();
  });
}
$('#btnMute').addEventListener('click', () => {
  muted = !muted;
  localStorage.setItem('junqi.muted', muted ? '1' : '0');
  syncMuteBtn();
});
$('#btnPeek').addEventListener('click', async () => {
  const r = await api('/api/prompt');
  $('#promptText').textContent = r.prompt || '（还没有 AI 的决策记录）';
  $('#modal').hidden = false;
});

document.addEventListener('pointerdown', () => { try { ac(); } catch {} }, { once: true });
syncMuteBtn();

// 调试钩子（自动化检查动画用）
window.junqi = {
  demoFight(from = { x: 2, y: 8 }, to = { x: 2, y: 7 }) {
    return playEvents([{
      kind: 'fight', from, to,
      actor: { owner: 'red', type: '旅长' },
      target: { owner: 'black', type: null },
      verdict: 'defenderWins',
    }]);
  },
  state: () => ({ phase, turn: view?.turn, moveNo: view?.moveNo, setupCount: setup.size }),
  setupSnapshot: () => Object.fromEntries(setup),
  log: () => dbg.slice(-40),
};

(async function boot() {
  if (location.search.includes('replay')) setTimeout(() => openReplay(), 600);
  try {
    const s = await api('/api/state');
    showAiBadge(s);
    if (s.view.phase !== 'setup') {
      view = s.view;
      phase = 'play';
      if (s.ai) {
        currentAi = s.ai;
        renderAiBox();
        if (s.ai.from) lastCells.add(KEY(s.ai.from.x, s.ai.from.y));
        if (s.ai.to) lastCells.add(KEY(s.ai.to.x, s.ai.to.y));
        if (s.ai.from && s.ai.to) lastMove = { from: { ...s.ai.from }, to: { ...s.ai.to } };
      }
      render();
      if (view.turn === 'black' && !view.winner) aiStep();
      return;
    }
    await newGame();
  } catch (e) {
    statusEl.textContent = '启动失败：' + e.message;
  }
})();

// ---------- 复盘 ----------
let replay = null;        // { game, thoughts, step, state }
let replaySavedView = null;
let replaySavedPhase = null;

async function openReplay() {
  if (replay) { closeReplay(); return; }
  if (busy) { toast('等电脑走完再复盘'); return; }
  try {
    const { items } = await api('/api/replay/list');
    if (!items.length) { toast('还没有棋谱'); return; }
    const sel = $('#rpSel');
    sel.innerHTML = items.map(i => {
      const t = String(i.finishedAt || '').slice(0, 16).replace('T', ' ');
      const w = i.winner === 'red' ? '你赢' : (i.winner === 'black' ? 'AI赢' : '未完');
      return `<option value="${i.file}">${t} · ${w} · ${i.moves}手${i.hasMoves ? '' : '（旧谱无落子）'}</option>`;
    }).join('');
    replaySavedView = view;
    replaySavedPhase = phase;
    phase = 'replay';   // 让渲染器走"不是 setup"那条分支，否则棋盘画的是布阵
    $('#replayPanel').hidden = false;
    await loadReplay(items[0].file);
  } catch (e) {
    toast('复盘打不开：' + e.message);
  }
}

async function loadReplay(file) {
  const rev = $('#rpReview');
  if (rev) { rev.hidden = true; rev.innerHTML = ''; }
  const { game, thoughts } = await api('/api/replay/load?file=' + encodeURIComponent(file));
  replay = { game, thoughts: thoughts || [], step: 0, file };
  const total = (game.moveList || []).length;
  const range = $('#rpRange');
  range.max = String(total);
  jumpTo(total);
}

async function analyzeReplay() {
  const sel = $('#rpSel');
  const rev = $('#rpReview');
  const btn = $('#rpAnalyze');
  const file = replay?.file || sel?.value;
  if (!file || !rev) return;
  rev.hidden = false;
  rev.innerHTML = '<div class="rp-review-loading">🧠 AI 正在回看本局心理博弈与三大转折手…</div>';
  if (btn) btn.disabled = true;
  try {
    const data = await api('/api/replay/analyze', { file });
    const tpsHtml = (data.turningPoints || []).map(tp => `
      <div class="rp-tp-item" data-step="${Number(tp.no) || 0}" title="点击跳转至第 ${Number(tp.no) || 0} 手">
        <div class="rp-tp-title"><span>第 ${Number(tp.no) || 0} 手 · ${escapeHtml(tp.title || '')}</span><span class="rp-tp-jump">跳转 →</span></div>
        <div class="rp-tp-desc">${escapeHtml(tp.analysis || '')}</div>
      </div>
    `).join('');
    rev.innerHTML = `
      <h4>🧠 AI 战局读心点评</h4>
      <div class="rp-review-summary">${escapeHtml(data.summary || '')}</div>
      ${tpsHtml ? `<div class="rp-tp-list">${tpsHtml}</div>` : ''}
      ${data.tip ? `<div class="rp-review-tip">💡 <b>下局建议：</b>${escapeHtml(data.tip)}</div>` : ''}
    `;
  } catch (e) {
    rev.innerHTML = `<div class="warn2">点评失败：${escapeHtml(e.message)}</div>`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function jumpTo(n) {
  if (!replay) return;
  const list = replay.game.moveList || [];
  const step = Math.max(0, Math.min(n, list.length));
  replay.step = step;

  // 从开局快照重放
  const board = (replay.game.initialBoard || []).map(row => row.map(p => (p ? { ...p } : null)));
  const st = { board, turn: 'red', phase: 'play', moveNo: 0, log: [], lastEvents: [], flagRevealed: { red: false, black: false }, sawCommander: { red: false, black: false } };
  for (let i = 0; i < step; i++) {
    try { applyMove(st, list[i].from, list[i].to); } catch (e) { /* 旧谱可能对不上 */ }
  }
  replay.state = st;

  // 上帝视角：两边全亮
  view = {
    side: 'replay', turn: st.turn, phase: 'play', moveNo: step, winner: st.winner || null,
    flagRevealed: { red: true, black: true },
    board: st.board.map((row, y) => row.map((p, x) => ({
      x, y, piece: p ? { owner: p.owner, type: p.type, revealed: true } : null,
    }))),
    log: (replay.game.log || []).filter(e => e.no <= step),
  };
  render();
  highlightReplayCells(list[step - 1]);
  renderReplayPanel(step);
}

function highlightReplayCells(mv) {
  if (!mv) return;
  const mark = (x, y, cls) => {
    const el = boardEl.querySelector(`[data-x="${x}"][data-y="${y}"]`);
    if (el) el.classList.add(cls);
  };
  mark(mv.from.x, mv.from.y, 'last-to');
  mark(mv.to.x, mv.to.y, 'last-to');
  const t = boardEl.querySelector(`[data-x="${mv.to.x}"][data-y="${mv.to.y}"]`);
  if (t) t.style.outline = '2px solid #ffd479';
}

function renderReplayPanel(step) {
  const list = replay.game.moveList || [];
  const total = list.length;
  $('#rpRange').value = String(step);
  $('#rpStep').textContent = `第 ${step} / ${total} 手`;

  const texts = (replay.game.log || []).filter(e => e.no === step && e.kind !== 'reveal').map(e => escapeHtml(e.text));
  $('#rpMove').innerHTML = texts.length ? texts.join('<br>') : (step === 0 ? '开局' : '（这一手没有记录）');

  const th = replay.thoughts.find(t => t.moveNo === step);
  if (!th) {
    $('#rpThought').innerHTML = '<h4>它这一步的想法</h4><div class="kv">（这一步不是它走的，或者没有记录）</div>';
    return;
  }
  const cands = (th.candidates || []).map(c =>
    `${escapeHtml(c.piece)}→(${c.to.x},${c.to.y}) <b>${c.ev}</b>`
  ).join('　');
  $('#rpThought').innerHTML = `
    <h4>它这一步的想法（第 ${step} 手）</h4>
    <div class="kv">落子：${escapeHtml(th.piece)} (${th.from.x},${th.from.y}) → (${th.to.x},${th.to.y})
      　来源：${escapeHtml(th.source || '')}</div>
    <div>理由：${escapeHtml(th.reason || '（空）')}</div>
    <div>计划：${escapeHtml(th.plan || '（空）')}</div>
    <div>战略：${escapeHtml((th.strategy || []).join(' / ') || '（空）')}</div>
    <h4>它当时排的候选</h4>
    <div class="cand">${cands || '（没记录）'}</div>
    <h4>它当时的猜测</h4>
    <div class="guess">${escapeHtml(th.guess || '（没记录）')}</div>
  `;
}

function closeReplay() {
  replay = null;
  $('#replayPanel').hidden = true;
  const rev = $('#rpReview');
  if (rev) { rev.hidden = true; rev.innerHTML = ''; }
  if (replaySavedView) { view = replaySavedView; replaySavedView = null; }
  if (replaySavedPhase) { phase = replaySavedPhase; replaySavedPhase = null; }
  render();
}

$('#btnReplay').addEventListener('click', openReplay);
$('#rpAnalyze')?.addEventListener('click', analyzeReplay);
$('#rpReview')?.addEventListener('click', (e) => {
  const item = e.target.closest('.rp-tp-item');
  if (item) jumpTo(Number(item.dataset.step));
});
$('#rpClose').addEventListener('click', closeReplay);
$('#rpFirst').addEventListener('click', () => jumpTo(0));
$('#rpPrev').addEventListener('click', () => jumpTo(replay ? replay.step - 1 : 0));
$('#rpNext').addEventListener('click', () => jumpTo(replay ? replay.step + 1 : 0));
$('#rpLast').addEventListener('click', () => jumpTo((replay?.game.moveList || []).length));
$('#rpRange').addEventListener('input', (e) => jumpTo(Number(e.target.value)));
$('#rpSel').addEventListener('change', (e) => loadReplay(e.target.value));

// ---------- 难度档位切换（本地 256n V4 Web Worker 即时生效） ----------
const diffSel = $('#diffSel');
if (diffSel) {
  diffSel.addEventListener('change', async () => {
    const d = diffSel.value || 'master';
    localStorage.setItem(LS_DIFF, d);
    try {
      await ensureWorkerInit();
      const r = await callWorker('setDifficulty', { difficulty: d });
      showAiBadge({ ...r, aiReady: r.wasm });
      toast(`已切换引擎难度：${diffSel.options[diffSel.selectedIndex].textContent}`);
    } catch (e) {
      toast('切换难度失败：' + e.message);
    }
  });
}

// ---------- 纯前端 4 套战术棋盘皮肤（零后端、即时切换、自动持久化） ----------
const STATIC_SKINS = {
  '': { name: '默认棋盘', url: '' },
  tactical: { name: '现代战术沙盘', bg1: '#0c1824', bg2: '#132638', line: '#38bdf8', accent: '#f59e0b' },
  parchment: { name: '古风兵法羊皮卷', bg1: '#231910', bg2: '#332417', line: '#d4a373', accent: '#f0b95e' },
  cyber: { name: '赛博指挥台', bg1: '#0a0d16', bg2: '#131a2e', line: '#818cf8', accent: '#22d3ee' },
  ink: { name: '水墨夜山河', bg1: '#0e161d', bg2: '#1a2733', line: '#94a3b8', accent: '#cbd5e1' },
};

function makeSkinSvgUrl(presetId) {
  const p = STATIC_SKINS[presetId];
  if (!p || !p.bg1) return '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="768" viewBox="0 0 512 768"><defs><radialGradient id="g" cx="50%" cy="50%" r="70%"><stop offset="0%" stop-color="${p.bg2}"/><stop offset="100%" stop-color="${p.bg1}"/></radialGradient><pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M 32 0 L 0 0 0 32" fill="none" stroke="${p.line}" stroke-opacity="0.14" stroke-width="1"/></pattern></defs><rect width="512" height="768" fill="url(#g)"/><rect width="512" height="768" fill="url(#grid)"/><path d="M0 384 Q128 360 256 384 T512 384" fill="none" stroke="${p.accent}" stroke-opacity="0.32" stroke-width="3"/><circle cx="256" cy="384" r="140" fill="none" stroke="${p.line}" stroke-opacity="0.16" stroke-width="1.5" stroke-dasharray="6 6"/><circle cx="256" cy="384" r="240" fill="none" stroke="${p.line}" stroke-opacity="0.1" stroke-width="1"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function applyStaticSkin(presetId) {
  const id = STATIC_SKINS[presetId] ? presetId : '';
  const url = makeSkinSvgUrl(id);
  if (url) {
    boardEl.style.backgroundImage = `url("${url}")`;
    boardEl.classList.add('has-skin');
    localStorage.setItem(LS_ACTIVE_SKIN, id);
  } else {
    boardEl.style.backgroundImage = '';
    boardEl.classList.remove('has-skin');
    localStorage.removeItem(LS_ACTIVE_SKIN);
  }
  const st = $('#vipStatus');
  if (st) st.textContent = `当前皮肤：${STATIC_SKINS[id].name}`;
  document.querySelectorAll('#skinPresets .skin-gen-btn').forEach(btn => {
    btn.classList.toggle('accent', (btn.dataset.preset || '') === id);
  });
}

$('#btnVip')?.addEventListener('click', () => {
  const m = $('#vipModal');
  if (m) m.hidden = false;
});
$('#btnVipClose')?.addEventListener('click', () => { $('#vipModal').hidden = true; });
$('#skinPresets')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.skin-gen-btn');
  if (!btn) return;
  const id = btn.dataset.preset || '';
  applyStaticSkin(id);
  toast(`🎨 已切换为「${STATIC_SKINS[id]?.name || '默认棋盘'}」`);
});

// 移动端长按敌方棋子弹出标记菜单（适配手机触屏无右键）
let longPressTimer = null;
boardEl.addEventListener('touchstart', (e) => {
  if (phase !== 'play' || !view || busy) return;
  const cell = e.target.closest('.cell');
  if (!cell) return;
  const x = +cell.dataset.x, y = +cell.dataset.y;
  const p = view.board[y]?.[x]?.piece;
  if (!p || p.owner === 'red') return;
  const t = e.touches[0];
  clearTimeout(longPressTimer);
  longPressTimer = setTimeout(() => {
    showMarkMenu(x, y, t.clientX, t.clientY);
  }, 460);
}, { passive: true });
boardEl.addEventListener('touchend', () => clearTimeout(longPressTimer), { passive: true });
boardEl.addEventListener('touchmove', () => clearTimeout(longPressTimer), { passive: true });

// 恢复本地保存皮肤（无任何后端请求）
const savedSkinId = localStorage.getItem(LS_ACTIVE_SKIN) || '';
applyStaticSkin(STATIC_SKINS[savedSkinId] ? savedSkinId : '');
