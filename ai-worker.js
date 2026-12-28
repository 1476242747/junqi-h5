// 浏览器 Web Worker：独立运行完整 256n V4 Rust WASM 军棋引擎 + 回溯信念推理 + GA 进化阵型
// 零服务端算力消耗、休眠不丢局、不阻塞主线程 60fps 动画
import {
  RED, BLACK, newState, randomSetup, validateSetup, placeAll,
  applyMove, viewFor, eventText, eventData, revealAll,
} from './engine.mjs';
import { initWasm, isWasmReady } from './search.mjs';
import {
  resetMemory, noteLosses, observe, snapshotMemory, restoreMemory,
  getCampaign, pickRandomCampaign, rankMoves, getCampaignSetup,
  setEvolvedSetups, setSearchDifficulty, getSearchDifficulty,
  updatePlayerProfileFromGames,
} from './bot.mjs';

let state = newState();
let history = [];
let initialBoard = null;
let thoughts = [];
let lastAi = null;
let lastPrompt = '';
let gameId = null;
let wasmOk = false;
let evolvedCount = 0;

function cloneBoard(board) {
  return board.map(row => row.map(p => (p ? { ...p } : null)));
}
function cloneState(s) {
  return {
    board: cloneBoard(s.board),
    turn: s.turn,
    phase: s.phase,
    moveNo: s.moveNo,
    winner: s.winner || null,
    winReason: s.winReason || null,
    log: s.log.map(e => ({ ...e })),
    lastEvents: [],
    flagRevealed: { ...s.flagRevealed },
    sawCommander: { ...s.sawCommander },
    moveList: (s.moveList || []).map(m => ({ from: { ...m.from }, to: { ...m.to }, by: m.by })),
  };
}

function piecesOf(owner) {
  const out = new Map();
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = state.board[y][x];
      if (p && p.owner === owner) out.set(`${x},${y}`, p.type);
    }
  }
  return out;
}

function applyTracked(from, to) {
  const beforeBlue = piecesOf(BLACK);
  const r = applyMove(state, from, to);
  if (!r?.ok) return r || { ok: false, error: '着法不合法' };

  if (!state.flagRevealed) state.flagRevealed = { red: false, black: false };
  for (const side of [RED, BLACK]) {
    if (!state.flagRevealed[side]) {
      const alive = state.board.some(row => row.some(p => p && p.owner === side && p.type === '司令'));
      if (!alive) {
        state.flagRevealed[side] = true;
        for (const row of state.board) {
          for (const p of row) if (p && p.owner === side && p.type === '军旗') p.revealed = true;
        }
        const warn = { kind: 'reveal', side, no: state.moveNo, text: '司令已阵亡，军旗亮出' };
        state.log.push(warn);
        r.events.push(warn);
      }
    } else {
      for (const row of state.board) {
        for (const p of row) if (p && p.owner === side && p.type === '军旗' && !p.revealed) p.revealed = true;
      }
    }
  }

  const afterBlue = piecesOf(BLACK);
  const lostKeys = [];
  for (const [k] of beforeBlue) {
    if (afterBlue.has(k)) continue;
    if (k === `${from.x},${from.y}` && afterBlue.has(`${to.x},${to.y}`)) continue;
    lostKeys.push(k);
  }
  if (lostKeys.length) noteLosses(lostKeys);
  observe(r.events);
  return r;
}

function buildFinishedGame() {
  if (state.phase !== 'over') return null;
  return {
    id: gameId || `g_${Date.now()}`,
    finishedAt: new Date().toISOString(),
    winner: state.winner || null,
    winReason: state.winReason || null,
    moves: state.moveNo,
    difficulty: getSearchDifficulty(),
    campaign: getCampaign()?.tag || '临机应变',
    initialBoard,
    moveList: state.moveList || [],
    log: (state.log || []).map(e => ({ ...e, text: e.text || eventText(e, null) })),
    thoughts: thoughts.slice(-120),
  };
}

function aiMeta() {
  const diffLabel = { normal: '标准', master: '大师', hell: '绝境' }[getSearchDifficulty()] || '大师';
  return {
    wasm: wasmOk || isWasmReady(),
    evolvedCount,
    difficulty: getSearchDifficulty(),
    model: `256n V4 · ${diffLabel}（本地算力）`,
    ready: true,
    campaign: getCampaign(),
  };
}

function buildEngineSummary(ranked, chosen) {
  const top = ranked.slice(0, 6).map((m, i) =>
    `${i + 1}. ${m.piece}(${m.from.x},${m.from.y})→(${m.to.x},${m.to.y})  评分=${Number(m.ev).toFixed(2)}${m.pimcDepth ? `  深度=${m.pimcDepth}层/${m.pimcWorlds}世界` : ''}${m.counterFatal ? ' [防丢旗拦截]' : ''}`
  ).join('\n');
  return [
    `【256n V4 Rust WASM 本地引擎思考快照 · 第 ${state.moveNo} 手】`,
    `难度档位：${getSearchDifficulty()} | 引擎状态：${wasmOk ? 'WASM NNUE V4 已就绪' : 'JS Alpha-Beta 兜底'}`,
    `最终落子：${chosen.piece}(${chosen.from.x},${chosen.from.y}) → (${chosen.to.x},${chosen.to.y})`,
    '',
    '候选着法 Top-6：',
    top,
  ].join('\n');
}

async function handle(msg) {
  const { type, payload = {} } = msg;

  if (type === 'init') {
    wasmOk = await initWasm(new URL('./junqi_engine.wasm', import.meta.url));
    try {
      const r = await fetch(new URL('./evolved-setups.json', import.meta.url));
      if (r.ok) evolvedCount = setEvolvedSetups(await r.json());
    } catch {}
    if (payload.difficulty) setSearchDifficulty(payload.difficulty);
    if (Array.isArray(payload.pastGames)) updatePlayerProfileFromGames(payload.pastGames);
    return { ok: true, ...aiMeta(), view: viewFor(state, RED), ai: lastAi };
  }

  if (type === 'setDifficulty') {
    setSearchDifficulty(payload.difficulty || 'master');
    return { ok: true, ...aiMeta() };
  }

  if (type === 'new') {
    state = newState();
    history = [];
    initialBoard = null;
    thoughts = [];
    lastAi = null;
    lastPrompt = '';
    gameId = null;
    resetMemory();
    pickRandomCampaign();
    return { ok: true, ...aiMeta(), view: viewFor(state, RED) };
  }

  if (type === 'randomSetup') {
    return { ok: true, placements: randomSetup(RED) };
  }

  if (type === 'start') {
    const placements = payload.placements || [];
    const chk = validateSetup(placements, RED);
    if (!chk.ok) throw new Error(chk.errors.join('；'));
    state = newState();
    state.moveList = [];
    resetMemory();
    pickRandomCampaign();
    placeAll(state, RED, placements);
    const blackSetup = getCampaignSetup();
    placeAll(state, BLACK, blackSetup);
    state.phase = 'play';
    state.turn = RED;
    initialBoard = cloneBoard(state.board);
    history = [];
    thoughts = [];
    lastAi = null;
    lastPrompt = '';
    gameId = `junqi_${Date.now()}`;
    return { ok: true, ...aiMeta(), view: viewFor(state, RED) };
  }

  if (type === 'move') {
    if (state.phase !== 'play' || state.turn !== RED) throw new Error('当前不是红方行棋阶段');
    const { from, to } = payload;
    // 保存悔棋快照（退回红方动子前）
    history.push({ state: cloneState(state), mem: snapshotMemory(), thoughtsLen: thoughts.length });
    if (history.length > 30) history.shift();

    const r = applyTracked(from, to);
    if (!r.ok) {
      history.pop();
      throw new Error(r.error || '着法不合法');
    }
    if (!state.moveList) state.moveList = [];
    state.moveList.push({ from: { ...from }, to: { ...to }, by: RED });

    const redEvents = r.events.map(ev => eventData(ev, RED));
    const finishedGame = state.phase === 'over' ? buildFinishedGame() : null;
    return {
      ok: true,
      view: viewFor(state, RED),
      events: redEvents,
      finishedGame,
      ...aiMeta(),
    };
  }

  if (type === 'ai') {
    if (state.phase !== 'play' || state.turn !== BLACK) {
      return { ok: true, view: viewFor(state, RED), events: [], ai: lastAi, ...aiMeta() };
    }
    const t0 = performance.now();
    const ranked = rankMoves(state, BLACK);
    if (!ranked || !ranked.length) {
      state.phase = 'over';
      state.winner = RED;
      state.winReason = '蓝方无子可动';
      revealAll(state);
      return { ok: true, view: viewFor(state, RED), events: [], ai: null, finishedGame: buildFinishedGame(), ...aiMeta() };
    }

    const chosen = ranked[0];
    const thinkMs = Math.round(performance.now() - t0);
    const r = applyTracked(chosen.from, chosen.to);
    if (!r.ok) throw new Error(r.error || 'AI 着法非法');
    if (!state.moveList) state.moveList = [];
    state.moveList.push({ from: { ...chosen.from }, to: { ...chosen.to }, by: BLACK });

    const depthTxt = chosen.pimcDepth ? `${chosen.pimcDepth}层/${chosen.pimcWorlds}世界` : '残局精确搜索';
    const reason = `256n V4 引擎（${depthTxt}，耗时 ${thinkMs}ms），评估分 ${Number(chosen.ev).toFixed(2)}`;
    lastPrompt = buildEngineSummary(ranked, chosen);
    lastAi = {
      from: { ...chosen.from },
      to: { ...chosen.to },
      piece: chosen.piece,
      source: wasmOk ? 'wasm-v4' : 'js-ab',
      reason,
      thinkMs,
      depth: chosen.pimcDepth || null,
      worlds: chosen.pimcWorlds || null,
    };

    thoughts.push({
      moveNo: state.moveNo,
      piece: chosen.piece,
      from: { ...chosen.from },
      to: { ...chosen.to },
      source: lastAi.source,
      reason,
      plan: '',
      strategy: [],
      candidates: ranked.slice(0, 4).map(x => ({
        piece: x.piece, from: x.from, to: x.to, ev: Number(Number(x.ev).toFixed(2)),
      })),
      guess: '',
    });

    const redEvents = r.events.map(ev => eventData(ev, RED));
    const finishedGame = state.phase === 'over' ? buildFinishedGame() : null;
    return {
      ok: true,
      view: viewFor(state, RED),
      events: redEvents,
      ai: lastAi,
      finishedGame,
      ...aiMeta(),
    };
  }

  if (type === 'undo') {
    if (!history.length) throw new Error('还没有可以悔的棋');
    const snap = history.pop();
    state = snap.state;
    restoreMemory(snap.mem);
    thoughts = thoughts.slice(0, snap.thoughtsLen || 0);
    lastAi = null;
    return { ok: true, view: viewFor(state, RED), ...aiMeta() };
  }

  if (type === 'resign') {
    if (state.phase !== 'play') throw new Error('当前不在对局中');
    state.phase = 'over';
    state.winner = BLACK;
    state.winReason = '红方认输';
    state.log.push({ no: state.moveNo, kind: 'resign', by: RED, text: '红方认输，蓝方获胜' });
    revealAll(state);
    return { ok: true, view: viewFor(state, RED), finishedGame: buildFinishedGame(), ...aiMeta() };
  }

  if (type === 'prompt') {
    return { ok: true, prompt: lastPrompt };
  }

  if (type === 'state') {
    return { ok: true, view: viewFor(state, RED), ai: lastAi, ...aiMeta() };
  }

  throw new Error(`未知指令: ${type}`);
}

self.onmessage = async (e) => {
  const { id, type, payload } = e.data || {};
  try {
    const data = await handle({ type, payload });
    self.postMessage({ id, ok: true, data });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
