// AI 棋手（浏览器 Web Worker 纯 WASM 满血版）：零 Node 依赖，完整保留回溯信念推理 + 256n V4 NNUE 搜索
import { viewFor, allLegalMoves, applyMove, RED, BLACK, TYPES, judge, isRail, isRailEdge, isCamp, isHQ, neighbors, validateSetup } from './engine.mjs';
import { searchExact, searchPIMC } from './search.mjs';

let searchDifficulty = 'master';
export function setSearchDifficulty(level = 'master') {
  if (level === 'normal' || level === 'master' || level === 'hell') searchDifficulty = level;
  return searchDifficulty;
}
export function getSearchDifficulty() { return searchDifficulty; }

const SHORT = {
  司令: '司', 军长: '军', 师长: '师', 旅长: '旅', 团长: '团',
  营长: '营', 连长: '连', 排长: '排', 工兵: '工', 地雷: '雷',
  炸弹: '弹', 军旗: '旗',
};

const NAME = { [RED]: '红方（下方）', [BLACK]: '蓝方（上方）' };

// ---------- 记忆（DeepSeek 是无状态的，这些得我们替它记） ----------
// danger: 它在这附近掉过子的格子 -> 次数
// plan:   它上一步自己写下的意图，下一手回灌给它
// belief: 敌方每个暗子的强弱区间（从交战结果反推），key = "x,y"
// ---------- 可调权重（tune.mjs 用自对弈去调这几项） ----------
export const P = {
  window: 1.0,        // 进攻窗口整体缩放
  starCap: 0.1,       // 连吃 2 枚后继续啃暗子的分数上限
  campEnemy: 0.9,     // 进敌方半场行营（大子）
  campOwn: 0.3,       // 进自家行营（大子）
  goalPull: 1.25,     // 目标牵引（常规，提升大模型战略指令话语权）
  goalPullLate: 1.80, // 目标牵引（残局）
};
export function setParams(o) { Object.assign(P, o); }
let DARK_WASM_PRIMARY = true;
export function setDarkWasmPrimary(on) {
  DARK_WASM_PRIMARY = Boolean(on);
  return DARK_WASM_PRIMARY;
}

export function getParams() { return { ...P }; }

// 战略指令：外部（大模型）指定目标格，覆盖引擎自己算的 goal
export let forcedGoal = null;
export function setForcedGoal(g) { forcedGoal = g || null; }

// ---------- 战役方针（统一改为审时度势·临机应变，不再用空壳剧本绑死大模型） ----------
export const CAMPAIGNS = {
  adaptive: {
    id: 'adaptive',
    name: '临机应变',
    tag: '临机应变',
    desc: '审时度势、见招拆招：顺风果断压制兑子，逆风稳守反击，结合盘面真实态势灵活攻防',
    aggression: 1.0,
    focus: 'balanced',
  },
  blitz: {
    id: 'blitz',
    name: '临机应变',
    tag: '临机应变',
    desc: '审时度势、见招拆招：顺风果断压制兑子，逆风稳守反击，结合盘面真实态势灵活攻防',
    aggression: 1.0,
    focus: 'balanced',
  },
  ambush: {
    id: 'ambush',
    name: '临机应变',
    tag: '临机应变',
    desc: '审时度势、见招拆招：顺风果断压制兑子，逆风稳守反击，结合盘面真实态势灵活攻防',
    aggression: 1.0,
    focus: 'balanced',
  },
  bluff: {
    id: 'bluff',
    name: '临机应变',
    tag: '临机应变',
    desc: '审时度势、见招拆招：顺风果断压制兑子，逆风稳守反击，结合盘面真实态势灵活攻防',
    aggression: 1.0,
    focus: 'balanced',
  },
  control: {
    id: 'control',
    name: '临机应变',
    tag: '临机应变',
    desc: '审时度势、见招拆招：顺风果断压制兑子，逆风稳守反击，结合盘面真实态势灵活攻防',
    aggression: 1.0,
    focus: 'balanced',
  },
  decapitate: {
    id: 'decapitate',
    name: '临机应变',
    tag: '临机应变',
    desc: '审时度势、见招拆招：顺风果断压制兑子，逆风稳守反击，结合盘面真实态势灵活攻防',
    aggression: 1.0,
    focus: 'balanced',
  },
};

// 四大风格专属实战布阵库（100% 规则合法）
export const CAMPAIGN_FORMATIONS = {
  ambush: [
    {x:1,y:0,type:'军旗'},{x:0,y:0,type:'地雷'},{x:2,y:0,type:'地雷'},{x:4,y:0,type:'地雷'},{x:3,y:0,type:'排长'},
    {x:0,y:1,type:'工兵'},{x:1,y:1,type:'工兵'},{x:2,y:1,type:'工兵'},{x:3,y:1,type:'团长'},{x:4,y:1,type:'团长'},
    {x:0,y:2,type:'师长'},{x:2,y:2,type:'司令'},{x:4,y:2,type:'军长'},
    {x:0,y:3,type:'炸弹'},{x:1,y:3,type:'连长'},{x:3,y:3,type:'连长'},{x:4,y:3,type:'炸弹'},
    {x:0,y:4,type:'旅长'},{x:2,y:4,type:'师长'},{x:4,y:4,type:'旅长'},
    {x:0,y:5,type:'营长'},{x:1,y:5,type:'连长'},{x:2,y:5,type:'排长'},{x:3,y:5,type:'排长'},{x:4,y:5,type:'营长'}
  ],
  blitz: [
    {x:1,y:0,type:'军旗'},{x:0,y:0,type:'地雷'},{x:2,y:0,type:'地雷'},{x:4,y:0,type:'地雷'},{x:3,y:0,type:'排长'},
    {x:0,y:1,type:'团长'},{x:1,y:1,type:'工兵'},{x:2,y:1,type:'团长'},{x:3,y:1,type:'旅长'},{x:4,y:1,type:'营长'},
    {x:0,y:2,type:'炸弹'},{x:2,y:2,type:'炸弹'},{x:4,y:2,type:'师长'},
    {x:0,y:3,type:'师长'},{x:1,y:3,type:'连长'},{x:3,y:3,type:'连长'},{x:4,y:3,type:'旅长'},
    {x:0,y:4,type:'连长'},{x:2,y:4,type:'军长'},{x:4,y:4,type:'司令'},
    {x:0,y:5,type:'排长'},{x:1,y:5,type:'营长'},{x:2,y:5,type:'排长'},{x:3,y:5,type:'工兵'},{x:4,y:5,type:'工兵'}
  ],
  control: [
    {x:3,y:0,type:'军旗'},{x:2,y:0,type:'地雷'},{x:4,y:0,type:'地雷'},{x:3,y:1,type:'地雷'},{x:1,y:0,type:'排长'},
    {x:0,y:0,type:'工兵'},{x:0,y:1,type:'工兵'},{x:1,y:1,type:'工兵'},{x:2,y:1,type:'团长'},{x:4,y:1,type:'团长'},
    {x:0,y:2,type:'炸弹'},{x:2,y:2,type:'师长'},{x:4,y:2,type:'炸弹'},
    {x:0,y:3,type:'旅长'},{x:1,y:3,type:'连长'},{x:3,y:3,type:'连长'},{x:4,y:3,type:'旅长'},
    {x:0,y:4,type:'军长'},{x:2,y:4,type:'司令'},{x:4,y:4,type:'师长'},
    {x:0,y:5,type:'营长'},{x:1,y:5,type:'连长'},{x:2,y:5,type:'排长'},{x:3,y:5,type:'排长'},{x:4,y:5,type:'营长'}
  ],
  bluff: [
    {x:1,y:0,type:'军旗'},{x:0,y:0,type:'地雷'},{x:2,y:0,type:'地雷'},{x:4,y:0,type:'地雷'},{x:3,y:0,type:'营长'},
    {x:0,y:1,type:'团长'},{x:1,y:1,type:'师长'},{x:2,y:1,type:'炸弹'},{x:3,y:1,type:'工兵'},{x:4,y:1,type:'工兵'},
    {x:0,y:2,type:'旅长'},{x:2,y:2,type:'炸弹'},{x:4,y:2,type:'旅长'},
    {x:0,y:3,type:'团长'},{x:1,y:3,type:'连长'},{x:3,y:3,type:'连长'},{x:4,y:3,type:'师长'},
    {x:0,y:4,type:'司令'},{x:2,y:4,type:'工兵'},{x:4,y:4,type:'军长'},
    {x:0,y:5,type:'排长'},{x:1,y:5,type:'连长'},{x:2,y:5,type:'营长'},{x:3,y:5,type:'排长'},{x:4,y:5,type:'排长'}
  ]
};

let currentCampaign = CAMPAIGNS.adaptive;

export function pickRandomCampaign() {
  currentCampaign = CAMPAIGNS.adaptive;
  return currentCampaign;
}

// 加载 16 核遗传算法进化出的 Top 10 高胜率变阵库（由浏览器 Worker 异步注入）
let evolvedSetups = [];
export function setEvolvedSetups(raw) {
  try {
    if (Array.isArray(raw?.setups)) {
      evolvedSetups = raw.setups.filter(s => Array.isArray(s?.pieces) && validateSetup(s.pieces, BLACK).ok);
    }
  } catch { evolvedSetups = []; }
  return evolvedSetups.length;
}

export function getEvolvedSetups() {
  return evolvedSetups;
}

export function getCampaignSetup(campId = null) {
  let base;
  if (evolvedSetups.length > 0 && Math.random() < 0.85) {
    const pick = evolvedSetups[Math.floor(Math.random() * evolvedSetups.length)];
    base = pick.pieces.map(p => ({ ...p }));
    if (Math.random() < 0.5) {
      const mir = base.map(p => ({ ...p, x: 4 - p.x }));
      if (validateSetup(mir, BLACK).ok) base = mir;
    }
  } else {
    const cid = campId || currentCampaign?.id || 'blitz';
    base = (CAMPAIGN_FORMATIONS[cid] || CAMPAIGN_FORMATIONS.blitz).map(p => ({ ...p }));
  }
  // 基于对手画像的反制布阵镜像：玩家开局明显偏爱左翼/右翼突击时，自动将真旗镜像藏到另一翼
  if (playerProfile && (playerProfile.games || 0) >= 3 && playerProfile.openerLanes) {
    const { left = 0, right = 0 } = playerProfile.openerLanes;
    const preferLeft = left > right + 1;
    const preferRight = right > left + 1;
    const flag = base.find(p => p.type === '军旗');
    if (flag && ((preferLeft && flag.x === 1) || (preferRight && flag.x === 3))) {
      const mirrored = base.map(p => ({ ...p, x: 4 - p.x }));
      if (validateSetup(mirrored, BLACK).ok) return mirrored;
    }
  }
  return base;
}

export function getCampaign() {
  return currentCampaign;
}

export function setCampaign(c) {
  if (typeof c === 'string' && CAMPAIGNS[c]) currentCampaign = CAMPAIGNS[c];
  else if (c && c.tag) currentCampaign = c;
}

const memory = { danger: new Map(), plan: '', strategy: [] };
const belief = new Map();   // key -> { min, max, kills }

// ---------- 对手画像（浏览器端由本地历史棋谱动态计算） ----------
let playerProfile = null;

// 对手的进攻强度（每局主动进攻次数）。10 次/局算基准 1.0，
// 他打得凶，我方也跟着提高出手欲望——学的是强度，不是他的具体套路。
let opponentAggression = 1;
function refreshOpponentAggression() {
  opponentAggression = playerProfile && playerProfile.avgAttacksPerGame
    ? Math.min(2, Math.max(0.5, playerProfile.avgAttacksPerGame / 10))
    : 1;
}
refreshOpponentAggression();

export function setPlayerProfile(profile) {
  playerProfile = profile || null;
  refreshOpponentAggression();
  return playerProfile;
}

let evolvedPlaybook = [];
export function setPlaybook(rules) {
  evolvedPlaybook = Array.isArray(rules)
    ? rules.map((r) => String(r || '').trim()).filter(Boolean).slice(0, 10)
    : [];
}

export function getPlaybook() {
  return evolvedPlaybook.slice();
}

export function computePlayerProfileFromGames(games) {
  const validGames = (games || []).filter(g => g && Array.isArray(g.moveList) && g.moveList.length > 10 && Array.isArray(g.initialBoard));
  if (!validGames.length) return null;

  const opener = [];
  const attackBy = {};
  const firstAttackPly = [];
  const attacksPerGame = [];
  const openerLanes = { left: 0, mid: 0, right: 0 };
  const flagSide = { left: 0, right: 0 };
  const recentFlagSide = { left: 0, right: 0 };
  const recentGames = validGames.slice(-16);
  const cellCounts = {}; // "x,y" -> { type -> count }
  let firstRight = 0, firstTotal = 0;
  let bigEarly = 0, engineerProbe = 0, backRowProbe = 0, deepRush = 0, retreat = 0;

  for (const g of recentGames) {
    if (g.initialBoard[11]?.[1]?.type === '军旗') recentFlagSide.left++;
    else if (g.initialBoard[11]?.[3]?.type === '军旗') recentFlagSide.right++;
    for (let y = 6; y < 12; y++) {
      for (let x = 0; x < 5; x++) {
        const p = g.initialBoard[y]?.[x];
        if (!p || p.owner !== RED) continue;
        if (!['司令', '军长', '师长', '旅长', '炸弹', '工兵'].includes(p.type)) continue;
        const k = `${x},${y}`;
        if (!cellCounts[k]) cellCounts[k] = {};
        cellCounts[k][p.type] = (cellCounts[k][p.type] || 0) + 1;
      }
    }
    const mv1 = g.moveList?.[0];
    if (mv1?.to) {
      firstTotal++;
      if (mv1.to.x >= 3) firstRight++;
    }
  }
  const hotCells = {};
  const denom = Math.max(1, recentGames.length);
  for (const [k, cmap] of Object.entries(cellCounts)) {
    for (const [t, cnt] of Object.entries(cmap)) {
      const rate = cnt / denom;
      if (rate >= 0.45 && cnt >= 3) {
        if (!hotCells[k]) hotCells[k] = {};
        hotCells[k][t] = Number(rate.toFixed(2));
      }
    }
  }

  for (const g of validGames) {
    if (g.initialBoard[11]?.[1]?.type === '军旗') flagSide.left++;
    else if (g.initialBoard[11]?.[3]?.type === '军旗') flagSide.right++;

    const board = g.initialBoard.map(row => row.map(q => (q ? { ...q } : null)));
    const s = {
      board, turn: RED, phase: 'play', moveNo: 0, log: [], lastEvents: [],
      flagRevealed: { red: false, black: false }, sawCommander: { red: false, black: false },
    };
    let redMoves = 0, firstAtk = null, atkCount = 0;
    for (const mv of g.moveList) {
      if (!mv?.from || !mv?.to) continue;
      const mover = s.board[mv.from.y]?.[mv.from.x];
      const tgt = s.board[mv.to.y]?.[mv.to.x];
      if (mover && mover.owner === RED) {
        redMoves++;
        if (redMoves <= 3) opener.push(mover.type);
        if (redMoves <= 4) {
          if (mv.to.x <= 1) openerLanes.left++;
          else if (mv.to.x === 2) openerLanes.mid++;
          else openerLanes.right++;
        }
        const dist = Math.max(Math.abs(mv.to.x - mv.from.x), Math.abs(mv.to.y - mv.from.y));
        if (tgt && tgt.owner !== RED) {
          atkCount++;
          if (firstAtk === null) firstAtk = mv.no ?? (s.moveNo + 1);
          attackBy[mover.type] = (attackBy[mover.type] || 0) + 1;
          if ((mv.no ?? s.moveNo + 1) <= 20 && ['司令', '军长'].includes(mover.type)) bigEarly++;
          if (mover.type === '工兵') engineerProbe++;
          if (mv.to.y >= 10 || mv.to.y <= 1) backRowProbe++;
        } else if (!tgt) {
          if (dist >= 3) deepRush++;
          if (mv.to.y > mv.from.y) retreat++;
        }
      }
      const r = applyMove(s, mv.from, mv.to);
      if (!r.ok) break;
    }
    firstAttackPly.push(firstAtk === null ? 99 : firstAtk);
    attacksPerGame.push(atkCount);
  }

  const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  return {
    games: validGames.length,
    opener: opener.slice(-30),
    attackBy,
    avgFirstAttackPly: Math.round(avg(firstAttackPly)),
    avgAttacksPerGame: Number(avg(attacksPerGame).toFixed(1)),
    bigEarly,
    engineerProbe,
    backRowProbe,
    deepRush,
    retreat,
    openerLanes,
    flagSide,
    recentFlagSide,
    hotCells,
    firstMoveRightRate: firstTotal ? Number((firstRight / firstTotal).toFixed(2)) : 0,
  };
}

export function updatePlayerProfileFromGames(gamesList = []) {
  const valid = (gamesList || []).filter(g => Array.isArray(g?.moveList) && g.moveList.length > 10 && Array.isArray(g?.initialBoard));
  if (!valid.length) return playerProfile;
  const profile = computePlayerProfileFromGames(valid);
  return profile ? setPlayerProfile(profile) : playerProfile;
}

export function updatePlayerProfile() {
  return playerProfile;
}

// 概率信念：每个暗子一个 12 种棋子的概率分布（和为 1），交战结果做贝叶斯更新
const beliefP = new Map();      // key -> { 司令: 0.04, ... }
const enemyOriginRow = new Map(); // 全程追踪每枚敌子的初始出身排（y=6 前排5子终身 0% 炸弹/地雷/军旗）
const campExitedHunters = new Set(); // 全程追踪从行营调出的非前排敌子（多手调动抓暴露大子时高度疑似炸弹/顶级大子）
let lastBlueKillCell = null;      // 我方刚吃子的落点（用于观察对手下一手是否出营反应）
let lastRedKillCell = null;       // 红方刚吃子的落点（用于我方营内中大子出营反威慑）
const enemyDeadP = {};          // 对方"已阵亡但没亮身份"的期望枚数（按类型，由 deadEvents 事后倒推实时汇总）
const deadEvents = [];          // 历史阵亡暗子事件档案：用于“事后倒推翻旧账”（例：两弹确认用光后，把早期模糊同归于尽翻案为 100% 同级大子）
// 最近一次算好的"按库存加权"的先验。新格子用它兜底，
// 而不是用平均分布——否则"司令1枚 vs 师长2枚"这种库存信息就丢了，
// 会出现"司令 25% / 军长 25% / 师长 25%"那种假均匀。
let lastRosterPrior = null;

function uniformDist() {
  if (lastRosterPrior) return { ...lastRosterPrior };
  const d = {};
  for (const t of Object.keys(TYPES)) d[t] = 1 / Object.keys(TYPES).length;
  return d;
}

function normalizeDist(d) {
  let s = 0;
  for (const k in d) s += d[k];
  if (s <= 0) return d;
  for (const k in d) d[k] /= s;
  return d;
}

// 本局内的"对手风格"读数：新开一局清零，不会带到下一个对手身上
const style = { redActions: 0, redAttacks: 0, myAttacks: 0, myWins: 0, myLosses: 0 };
// 连续多少手没打起来——用来给"该动手了"加压，防止整局磨洋工
let quietStreak = 0;
// 对手最近几步的移动：用来判断"是不是有子朝我的大子贴过来"（多半是炸弹或大子）
const enemyMoves = [];
// 本回合算出来的目标格（给提示词用）
let lastGoal = null;

export function resetMemory(rerollCampaign = true) {
  if (rerollCampaign) pickRandomCampaign();
  memory.danger.clear();
  memory.plan = '';
  memory.strategy = [];
  belief.clear();
  beliefP.clear();
  enemyOriginRow.clear();
  campExitedHunters.clear();
  lastBlueKillCell = null;
  lastRedKillCell = null;
  for (const k of Object.keys(enemyDeadP)) delete enemyDeadP[k];
  deadEvents.length = 0;
  movedCells.clear();
  myMovedCells.clear();
  myKills.clear();
  myLastAct.clear();
  myMoveCount = 0;
  quietStreak = 0;
  enemyMoves.length = 0;
  lastGoal = null;
  enemyBombEst = 2;
  bombNote = '';
  lastMoves.length = 0;
  style.redActions = style.redAttacks = style.myAttacks = style.myWins = style.myLosses = 0;
}

// 根据本局观察到的风格，调自己的风险偏好
function styleFactors() {
  const aggro = style.redAttacks / Math.max(1, style.redActions);      // 对手有多爱进攻
  const myRate = style.myAttacks ? style.myWins / style.myAttacks : 0.5;
  const cautious = (style.myAttacks >= 3 && myRate < 0.34) ? 1.6 : 1;  // 自己老打输就收敛
  return {
    aggro,
    // 对手越凶 → 高危区扣分放大；对手越怂 → 推进奖励放大
    riskScale: (1 + aggro * 1.5) * cautious,
    push: 1 + (1 - aggro) * 1.2,
  };
}

export function noteLosses(cells) {
  for (const k of cells) memory.danger.set(k, (memory.danger.get(k) || 0) + 1);
}

// ---------- 记忆快照（悔棋用：记忆也要跟着回滚） ----------
export function snapshotMemory() {
  return {
    danger: [...memory.danger.entries()],
    plan: memory.plan,
    strategy: [...memory.strategy],
    belief: [...belief.entries()].map(([k, v]) => [k, { ...v }]),
    beliefP: [...beliefP.entries()].map(([k, v]) => [k, { ...v }]),
    enemyOriginRow: [...enemyOriginRow.entries()],
    campExitedHunters: [...campExitedHunters],
    lastBlueKillCell,
    lastRedKillCell,
    deadP: { ...enemyDeadP },
    deadEvents: deadEvents.map(ev => ({ ...ev, priorDist: { ...ev.priorDist }, dist: { ...ev.dist } })),
    myLastAct: [...myLastAct.entries()],
    myMoveCount,
    moved: [...movedCells],
    myMoved: [...myMovedCells],
    myKills: [...myKills.entries()],
    bomb: enemyBombEst,
    bombNote,
    lastMoves: lastMoves.map(m => ({ piece: m.piece, from: { ...m.from }, to: { ...m.to } })),
    style: { ...style },
    campaign: currentCampaign?.id || 'blitz',
    enemyOnBoard: lastEnemyOnBoard,
    quietStreak,
    lastGoal: lastGoal ? { ...lastGoal } : null,
    enemyMoves: enemyMoves.map(m => ({ from: { ...m.from }, to: { ...m.to } })),
  };
}

export function restoreMemory(s) {
  memory.danger = new Map(s.danger || []);
  memory.plan = s.plan || '';
  memory.strategy = [...(s.strategy || [])];
  belief.clear();
  for (const [k, v] of (s.belief || [])) belief.set(k, { ...v });
  beliefP.clear();
  for (const [k, v] of (s.beliefP || [])) beliefP.set(k, { ...v });
  enemyOriginRow.clear();
  for (const [k, v] of (s.enemyOriginRow || [])) enemyOriginRow.set(k, v);
  campExitedHunters.clear();
  for (const k of (s.campExitedHunters || [])) campExitedHunters.add(k);
  lastBlueKillCell = s.lastBlueKillCell || null;
  lastRedKillCell = s.lastRedKillCell || null;
  for (const k of Object.keys(enemyDeadP)) delete enemyDeadP[k];
  Object.assign(enemyDeadP, s.deadP || {});
  deadEvents.length = 0;
  for (const ev of (s.deadEvents || [])) {
    deadEvents.push({ ...ev, priorDist: { ...(ev.priorDist || {}) }, dist: { ...(ev.dist || {}) } });
  }
  myLastAct.clear();
  for (const [k, v] of (s.myLastAct || [])) myLastAct.set(k, v);
  myMoveCount = s.myMoveCount || 0;
  movedCells.clear();
  for (const k of (s.moved || [])) movedCells.add(k);
  myMovedCells.clear();
  for (const k of (s.myMoved || [])) myMovedCells.add(k);
  myKills.clear();
  for (const [k, v] of (s.myKills || [])) myKills.set(k, v);
  enemyBombEst = s.bomb ?? 2;
  if (s.campaign) setCampaign(s.campaign);
  bombNote = s.bombNote || '';
  lastMoves.length = 0;
  for (const m of (s.lastMoves || [])) lastMoves.push(m);
  Object.assign(style, s.style || { redActions: 0, redAttacks: 0, myAttacks: 0, myWins: 0, myLosses: 0 });
  lastEnemyOnBoard = s.enemyOnBoard ?? 25;
  quietStreak = s.quietStreak || 0;
  lastGoal = s.lastGoal ? { ...s.lastGoal } : null;
  enemyMoves.length = 0;
  for (const m of (s.enemyMoves || [])) enemyMoves.push({ from: { ...m.from }, to: { ...m.to } });
}

// 已经动过的格子 -> 那里的子不可能是地雷/军旗
const movedCells = new Set();
// 自己动过的格子 -> "动过"这个信息已经泄露出去了，再走不该再扣分
const myMovedCells = new Set();
// 最近几步（用来惩罚"原路折返"）
const lastMoves = [];
// 我方每枚子的战功（吃掉几枚）——连吃多子的就是"红人"，最容易招炸弹
const myKills = new Map();
// 对方还剩几枚炸弹的估计（同归于尽可能是对子、也可能是炸弹，只能按概率扣）
let enemyBombEst = 2;
let bombNote = '';
let lastEnemyOnBoard = 25;   // 最近一次看到的敌方存活数，用来估炸弹占比
// 大子闲置检测：我方每个格子的子最近一次行动是第几手（按我方走子次数计）
const myLastAct = new Map();
let myMoveCount = 0;

// 交战结果 -> 敌方那一子的强弱约束
export function observe(events) {
  for (const ev of events || []) {
    if (ev.kind === 'move') {
      if (ev.actor.owner === RED) {          // 对手的暗子移动了，信念跟着搬
        style.redActions++;
        const f = `${ev.from.x},${ev.from.y}`;
        const t = `${ev.to.x},${ev.to.y}`;
        // 记录对手的移动路径：之后用来判断"这枚子是不是朝我的大子贴过来的"
        enemyMoves.push({ from: { ...ev.from }, to: { ...ev.to } });
        if (enemyMoves.length > 8) enemyMoves.shift();
        movedCells.delete(f);
        movedCells.add(t);
        // 全程追踪红方棋子的初始出身排（不因移动而丢失"前排5子不可能是炸弹"的铁律记忆）
        const origY = enemyOriginRow.has(f) ? enemyOriginRow.get(f) : ev.from.y;
        enemyOriginRow.delete(f);
        enemyOriginRow.set(t, origY);
        const exitedCampNow = isCamp(ev.from.x, ev.from.y) && !isCamp(ev.to.x, ev.to.y);
        const wasHunter = campExitedHunters.has(f);
        campExitedHunters.delete(f);
        campExitedHunters.delete(t);
        if (!ev.actor.revealed && origY !== 6 && (exitedCampNow || wasHunter)) {
          campExitedHunters.add(t);
        }
        if (ev.actor.revealed) { belief.delete(f); beliefP.delete(f); }
        else {
          const b = belief.get(f);
          belief.delete(f);
          belief.delete(t);
          if (b) belief.set(t, b);
          // 概率分布也要跟着这枚子搬走（否则分布会留在原地，位置全错）
          const d = beliefP.get(f);
          beliefP.delete(f);
          beliefP.delete(t);
          if (d) beliefP.set(t, d);
          // 反应推演 1：我方刚吃红子后，红方立刻从行营拉子出动 → 正常人优先用司令/军长反吃，其次才是炸弹
          if (lastBlueKillCell && exitedCampNow) {
            const rd = beliefP.get(t) || uniformDist();
            if (rd['司令'] > 0) rd['司令'] *= 2.2;
            if (rd['军长'] > 0) rd['军长'] *= 2.0;
            if (rd['炸弹'] > 0 && origY !== 6) rd['炸弹'] *= 1.8;
            if (rd['师长'] > 0) rd['师长'] *= 1.4;
            normalizeDist(rd);
            beliefP.set(t, rd);
          } else if (style.redActions <= 6 && isCamp(ev.to.x, ev.to.y) && !isCamp(ev.from.x, ev.from.y)) {
            // 反应推演 2：开局前 6 手红方主动挪子进自家行营，大概率是大子或炸弹
            const rd = beliefP.get(t) || uniformDist();
            if (rd['司令'] > 0) rd['司令'] *= 1.35;
            if (rd['军长'] > 0) rd['军长'] *= 1.35;
            if (rd['师长'] > 0) rd['师长'] *= 1.25;
            if (rd['炸弹'] > 0 && origY !== 6) rd['炸弹'] *= 1.35;
            normalizeDist(rd);
            beliefP.set(t, rd);
          }
          // 反应推演 3（人类顶级炸弹直觉）：从行营调出来的非前排暗子，若多手调动逼近/铁路瞄准我方已吃子暴露的大子，
          // 极大概率是专门来抓暴露大子的炸弹或更大主力！
          if (campExitedHunters.has(t) && myKills.size > 0) {
            let huntingNear = false;
            let huntingDirect = false;
            for (const [bk, kills] of myKills) {
              if (kills < 1) continue;
              const [bx, by] = bk.split(',').map(Number);
              const dist = Math.abs(ev.to.x - bx) + Math.abs(ev.to.y - by);
              const sameRailLine = isRail(ev.to.x, ev.to.y) && isRail(bx, by)
                && ((ev.to.x === bx && (bx === 0 || bx === 4)) || (ev.to.y === by && (by === 1 || by === 5 || by === 6 || by === 10)));
              if (dist <= 1 || sameRailLine) { huntingDirect = true; huntingNear = true; break; }
              if (dist <= 2) huntingNear = true;
            }
            if (huntingNear) {
              const rd = beliefP.get(t) || uniformDist();
              if (rd['炸弹'] > 0 && origY !== 6) rd['炸弹'] *= (huntingDirect ? 8.5 : 3.5);
              if (rd['司令'] > 0) rd['司令'] *= 2.2;
              if (rd['军长'] > 0) rd['军长'] *= 1.8;
              if (rd['师长'] > 0) rd['师长'] *= 1.3;
              for (const small of ['排长', '连长', '营长']) {
                if (rd[small] > 0) rd[small] *= 0.2;
              }
              normalizeDist(rd);
              beliefP.set(t, rd);
            }
          }
          // 军棋铁律：沿铁路拐弯（非同行同列且非一步相邻）的棋子 100% 是工兵
          const isAdj = neighbors(ev.from.x, ev.from.y).some(([nx, ny]) => nx === ev.to.x && ny === ev.to.y);
          if (!isAdj && isRail(ev.from.x, ev.from.y) && isRail(ev.to.x, ev.to.y) && ev.from.x !== ev.to.x && ev.from.y !== ev.to.y) {
            const engDist = uniformDist();
            for (const k of Object.keys(engDist)) engDist[k] = k === '工兵' ? 1 : 0;
            beliefP.set(t, engDist);
            belief.set(t, { min: 1, max: 1, kills: b?.kills || 0 });
          }
        }
        lastBlueKillCell = null;
      } else {
        // 自己动了：记下来，之后这枚子再动就没有"信息代价"了
        const f = `${ev.from.x},${ev.from.y}`;
        const t = `${ev.to.x},${ev.to.y}`;
        myMovedCells.delete(f);
        myMovedCells.add(t);
        const n = myKills.get(f);
        myKills.delete(f);
        if (n) myKills.set(t, n);            // 战功跟着子走
        quietStreak++;                       // 又一手没打起来
        lastMoves.push({ from: ev.from, to: ev.to, piece: ev.actor.type });
        if (lastMoves.length > 6) lastMoves.shift();
        // 大子闲置检测：记下这枚子最近一次行动
        myMoveCount++;
        myLastAct.set(t, myMoveCount);
        myLastAct.delete(f);
      }
      continue;
    }
    if (ev.kind !== 'fight') continue;

    // 自己主动进攻也相当于"动过"
    if (ev.actor.owner === BLACK) {
      myMovedCells.delete(`${ev.from.x},${ev.from.y}`);
      myMovedCells.add(`${ev.to.x},${ev.to.y}`);
      // 大子闲置检测：这枚子参加战斗 = 这一手活了
      myMoveCount++;
      myLastAct.set(`${ev.to.x},${ev.to.y}`, myMoveCount);
      myLastAct.delete(`${ev.from.x},${ev.from.y}`);
    }

    const mineIsActor = ev.actor.owner === BLACK;
    const myType = mineIsActor ? ev.actor.type : ev.target.type;
    const myPower = TYPES[myType]?.power ?? 0;
    const fromCell = `${ev.from.x},${ev.from.y}`;
    const cell = `${ev.to.x},${ev.to.y}`;    // 敌方那一子必在落点

    // 敌方主动进攻吃子时，先把起点积累的信念与移动历史搬运到落点（修复"吃子换格就失忆"）
    if (!mineIsActor) {
      enemyMoves.push({ from: { ...ev.from }, to: { ...ev.to } });
      if (enemyMoves.length > 8) enemyMoves.shift();
      movedCells.delete(fromCell);
      if (ev.verdict === 'attackerWins') movedCells.add(cell);

      const origY = enemyOriginRow.has(fromCell) ? enemyOriginRow.get(fromCell) : ev.from.y;
      enemyOriginRow.delete(fromCell);
      if (ev.verdict === 'attackerWins') enemyOriginRow.set(cell, origY);
      else enemyOriginRow.delete(cell);

      const prevB = belief.get(fromCell);
      belief.delete(fromCell);
      if (prevB) belief.set(cell, prevB);
      else belief.delete(cell);

      const prevD = beliefP.get(fromCell);
      beliefP.delete(fromCell);
      if (prevD) beliefP.set(cell, prevD);
      else beliefP.delete(cell);
    }

    // ---------- 概率信念：用交战结果做贝叶斯更新 ----------
    // 必须严格按真实攻守方向调用 judge（地雷攻守不对称：只有工兵攻地雷才会 attackerWins！）
    const dist = beliefP.get(cell) || uniformDist();
    beliefP.set(cell, dist);
    {
      let anyLeft = false;
      for (const t of Object.keys(dist)) {
        if (dist[t] <= 0) continue;
        const ok = mineIsActor
          ? (judge({ type: myType }, { type: t }) === ev.verdict)
          : (judge({ type: t }, { type: myType }) === ev.verdict);
        if (!ok) dist[t] = 0;
        else anyLeft = true;
      }
      if (anyLeft) {
        normalizeDist(dist);
        // 结合对手开局习惯先验：前几手就主动强攻吃子，适当抬高司令/军长先验权重
        if (!mineIsActor && ev.verdict === 'attackerWins' && style.redActions <= 4 && playerProfile && (playerProfile.bigEarly || 0) >= 6) {
          if (dist['司令'] > 0) dist['司令'] *= 2.0;
          if (dist['军长'] > 0) dist['军长'] *= 2.0;
          normalizeDist(dist);
        }
      }
      else for (const t of Object.keys(dist)) dist[t] = 1 / Object.keys(dist).length;
    }

    // 风格计数：谁主动进攻、胜率如何
    if (mineIsActor) {
      quietStreak = 0;               // 打起来了，重新计时
      style.myAttacks++;
      if (ev.verdict === 'attackerWins') style.myWins++;
      else if (ev.verdict === 'defenderWins') style.myLosses++;
    } else {
      style.redActions++;
      style.redAttacks++;
    }

    // 敌子是否活下来了
    const enemySurvived =
      (ev.verdict === 'attackerWins' && !mineIsActor) ||
      (ev.verdict === 'defenderWins' && mineIsActor);

    // 我方战功：谁吃掉了谁
    if (mineIsActor) {
      lastRedKillCell = null;
      if (ev.verdict === 'attackerWins') {
        // 我攻我胜：子停在落点，战功 +1；记下吃子点，观察红方下一手反应
        const f = `${ev.from.x},${ev.from.y}`;
        const n = myKills.get(f) || 0;
        myKills.delete(f);
        myKills.set(cell, n + 1);
        lastBlueKillCell = cell;
      } else {
        // 我阵亡 / 同归于尽：战功清零
        myKills.delete(`${ev.from.x},${ev.from.y}`);
        lastBlueKillCell = null;
      }
    } else {
      lastBlueKillCell = null;
      if (ev.verdict === 'defenderWins') {
        // 我守住了：这枚子又吃一枚
        myKills.set(cell, (myKills.get(cell) || 0) + 1);
        lastRedKillCell = null;
      } else {
        myKills.delete(cell);
        if (ev.verdict === 'attackerWins') lastRedKillCell = cell;
        else lastRedKillCell = null;
      }
    }

    // 同归于尽：对方那枚要么是**同级**，要么是**炸弹**——这两者必居其一。
    // 这里不能拍脑袋估，直接读刚才那一步贝叶斯更新出来的后验：
    // 过滤条件就是"双方同归"，所以分布里剩下的只有 {同级, 炸弹}，
    // 炸弹那一项的概率就是"这一手它用炸弹兑我"的真实概率。
    if (ev.verdict === 'bothDie' && myType !== '炸弹') {
      const d = beliefP.get(cell);
      const pBomb = d ? (d['炸弹'] || 0) : 0;
      let sameRank = 0;
      if (d) for (const t of Object.keys(d)) if (t !== '炸弹') sameRank += d[t];
      enemyBombEst = Math.max(0, enemyBombEst - Math.min(1, pBomb));
      if (pBomb > 0.02) {
        bombNote = `刚才那次同归于尽：对方那枚有 ${Math.round(pBomb * 100)}% 是炸弹、`
          + `${Math.round(sameRank * 100)}% 是和你的${myType}同级（估计还剩 ${enemyBombEst.toFixed(1)} 枚炸弹）`;
      }
    }

    if (!enemySurvived) {
      // 对方那枚死了：结合出身排铁律（前排 y=6 终身 0% 炸弹/地雷/军旗）精修阵亡后验，并记入 deadEvents 档案供事后倒推翻旧账
      const deadDist = beliefP.get(cell);
      const enemyPiece = mineIsActor ? ev.target : ev.actor;
      if (deadDist && !enemyPiece?.revealed) {
        const cleanDist = { ...deadDist };
        const deadOrigY = enemyOriginRow.has(cell) ? enemyOriginRow.get(cell) : ev.to.y;
        const deadMoved = movedCells.has(cell);
        if (deadOrigY === 6) {
          cleanDist['炸弹'] = 0;
          cleanDist['地雷'] = 0;
          cleanDist['军旗'] = 0;
        }
        if (deadMoved) {
          cleanDist['地雷'] = 0;
          cleanDist['军旗'] = 0;
        }
        const remSum = Object.values(cleanDist).reduce((a, b) => a + b, 0);
        const finalDist = remSum > 1e-6 ? normalizeDist(cleanDist) : { ...deadDist };
        deadEvents.push({
          verdict: ev.verdict,
          myType,
          origY: deadOrigY,
          moved: deadMoved,
          priorDist: { ...finalDist },
          dist: { ...finalDist },
        });
        for (const t of Object.keys(finalDist)) enemyDeadP[t] = (enemyDeadP[t] || 0) + finalDist[t];
      }
      belief.delete(cell);
      beliefP.delete(cell);
      enemyOriginRow.delete(cell);
      campExitedHunters.delete(cell);
      continue;
    }

    const b = belief.get(cell) || { min: 1, max: 9, kills: 0 };
    if (!mineIsActor && myType === '地雷' && ev.verdict === 'attackerWins') {
      // 挖掉我方地雷并存活的 100% 是工兵
      belief.set(cell, { min: 1, max: 1, kills: (b.kills || 0) + 1 });
    } else {
      const min = Math.max(b.min, Math.min(9, myPower + 1));
      // 这枚子吃掉了我的子 -> 记一笔"战绩"，它是真凶
      belief.set(cell, { min, max: Math.max(b.max, min), kills: (b.kills || 0) + 1 });
    }
  }
}

// 对手打法画像（只描述"怎么下"，不描述"摆在哪"）
// 位置会随布阵变，拿旧位置当先验会把人带沟里；但"开局就司令冲""每局出手十几次"这种不会变。
function profileLine() {
  if (!playerProfile || (playerProfile.games || 0) < 3) return '';
  const opener = playerProfile.opener || [];
  const firstPieces = opener.filter((_, i) => i % 3 === 0);
  const rushFirst = firstPieces.filter(x => x === '司令' || x === '军长').length;
  const atk = playerProfile.attackBy || {};
  const top2 = Object.entries(atk).sort((a, b) => b[1] - a[1]).slice(0, 2);
  const parts = [];
  parts.push(`开局第一手 ${rushFirst}/${firstPieces.length} 次直接上大子`);
  parts.push(`第一次进攻平均在第 ${playerProfile.avgFirstAttackPly ?? '?'} 手`);
  parts.push(`每局约 ${playerProfile.avgAttacksPerGame ?? '?'} 次主动进攻`);
  if (top2.length) parts.push(`最常用 ${top2.map(([t, n]) => `${t}(${n})`).join('、')} 硬碰`);
  if (playerProfile.engineerProbe >= 3) parts.push(`工兵主动进攻 ${playerProfile.engineerProbe} 次（挖雷/探底）`);
  if (playerProfile.backRowProbe >= 3) parts.push(`打进后两排 ${playerProfile.backRowProbe} 次`);
  return '\n对手打法（' + playerProfile.games + ' 局统计）：' + parts.join('；')
    + '。\n→ 对策：他出手早、密度高，别把大子摆在前线白送；炸弹要留在他大子的必经路上；自己少做无谓的对子。';
}

function beliefText() {
  const rows = [...belief.entries()]
    .filter(([, b]) => b.min > 1 || b.max < 9)
    .slice(0, 8)
    .map(([k, b]) => {
      if (b.min > 1) return `(${k}) 至少比你的${rankName(b.min - 1)}强`;
      return `(${k}) 比你的${rankName(b.max + 1)}弱`;
    });
  return rows.length ? rows.join('；') : '（还没有交战线索）';
}

// 把概率分布直接摊给模型看：它到底是几分"猜"出来的
function beliefProbText() {
  if (!beliefP.size) return '（还没有把握，都是平均分布）';
  const rows = [];
  for (const [k, d] of beliefP) {
    const entries = Object.entries(d).filter(([, p]) => p > 0.04).sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (!entries.length) continue;
    const conf = entries[0][1];
    const variety = Object.values(d).filter(p => p > 0.05).length;   // 还剩几种可能
    // 要么"已经很确定"（头名 ≥30%），要么"候选已经收窄"（≤5 种）
    if (conf < 0.3 && variety > 5) continue;
    rows.push({ k, score: conf + (8 - Math.min(variety, 8)) * 0.05, text: entries.map(([t, p]) => `${t}${Math.round(p * 100)}%`).join(' / ') });
  }
  rows.sort((a, b) => b.score - a.score);
  const show = rows.slice(0, 6).map(r => `(${r.k}) ${r.text}`);
  return show.length ? show.join('；') : '（还没有把握，都是平均分布）';
}

const POWER_NAME = { 9: '司令', 8: '军长', 7: '师长', 6: '旅长', 5: '团长', 4: '营长', 3: '连长', 2: '排长', 1: '工兵' };
const rankName = (p) => POWER_NAME[p] || '？';

function styleText() {
  const f = styleFactors();
  const label = f.aggro > 0.35 ? '进攻型' : f.aggro > 0.15 ? '均衡' : '保守型（很少主动碰子）';
  const rate = style.myAttacks ? Math.round((style.myWins / style.myAttacks) * 100) : null;
  return `${label}——对手 ${style.redActions} 步里有 ${style.redAttacks} 次主动进攻；`
    + `你主动进攻 ${style.myAttacks} 次${rate === null ? '' : `、成功率 ${rate}%`}`
    + `（读到这里你就该调整：对手凶就收紧，对手怂就压上去）`;
}

// 某个敌方暗子的强度下界（算期望盈亏时用）
function beliefMin(cellKey) {
  return (belief.get(cellKey) || { min: 1 }).min;
}
// 给服务端算分用：这枚被吃掉的子"在它看来"值多少（用它自己的推断，不泄露真实身份）
export function beliefValueAt(cellKey) {
  return Math.max(2, beliefMin(cellKey));
}

// 威胁清单：它吃过我的子、或者已经被推断为强子的位置
function threatText() {
  const rows = [...belief.entries()]
    .filter(([, b]) => b.min > 1 || (b.kills || 0) > 0)
    .sort((a, b) => (b[1].min * 2 + (b[1].kills || 0) * 3) - (a[1].min * 2 + (a[1].kills || 0) * 3))
    .slice(0, 5)
    .map(([k, b]) => `(${k}) 估计 ≥${rankName(b.min)}${b.kills ? `，已吃掉你 ${b.kills} 枚` : ''}`);
  return rows.length ? rows.join('；') : '（还没有线索）';
}

function dangerText() {
  const top = [...memory.danger.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (!top.length) return '（还没有，开局）';
  return top.map(([k, n]) => `(${k}) 附近掉了 ${n} 枚`).join('；');
}

export function getChatIntelSummary() {
  return {
    beliefText: beliefText(),
    beliefProbText: beliefProbText(),
    threatText: threatText(),
    enemyBombEst: Number(enemyBombEst.toFixed(1)),
    plan: memory.plan || '',
    strategy: [...(memory.strategy || [])],
  };
}

// ---------- 文本棋盘渲染 ----------
function renderBoard(view) {
  const lines = [];
  lines.push('坐标：x = 0..4（左→右），y = 0..11（上→下）。蓝方在上(y0-5)，红方在下(y6-11)。');
  lines.push('');
  const width = (s) => [...s].reduce((n, ch) => n + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0);
  const pad = (s, w = 4) => s + ' '.repeat(Math.max(0, w - width(s)));
  lines.push('      x0    x1    x2    x3    x4');
  for (let y = 11; y >= 0; y--) {           // 从红方底线往上排，和真实棋盘一致
    const row = view.board[y];
    const cells = row.map(c => {
      const base = c.hq ? '◎' : c.camp ? '◇' : '·';
      if (!c.piece) return pad(` ${base} `);
      if (!c.piece.type) return pad(` ?${base}`);
      const sym = SHORT[c.piece.type];
      if (c.piece.owner === view.side) return pad(` ${sym} `);
      return pad(`*${sym} `);
    }).join('|');
    lines.push(`y${String(y).padStart(2, '0')}  ${cells}`);
  }
  lines.push('');
  lines.push('图例：· 空地  ◇ 行营(营内棋子不可被攻击)  ◎ 大本营(进入后不可再动)');
  lines.push('      单字符 = 我方棋子；? = 对手暗子(身份未知)；*X = 对手已暴露的棋子');
  return lines.join('\n');
}

function describeUnknown(view) {
  const un = view.enemyUnknown;
  const alive = Object.entries(un).filter(([, n]) => n > 0)
    .map(([t, n]) => `${t}×${n}`).join('、');
  return alive || '（对手棋子已全部暴露）';
}

function describeLog(view) {
  if (!view.log.length) return '（开局，尚无交战记录）';
  return view.log.slice(-12).map(e => `· ${e.text}`).join('\n');
}

function myRecent(view) {
  const tag = view.side === BLACK ? '蓝' : '红';
  const mine = view.log.filter(e => e.kind === 'move' && e.text.startsWith(tag)).slice(-3);
  return mine.length ? mine.map(e => `· ${e.text}`).join('\n') : '（还没有走过）';
}

// 我方"红人"：连吃多子 / 大子，最容易招来对方炸弹
function starLine(view, side) {
  const stars = [...myKills.entries()].filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1]).slice(0, 3);
  const bombsLeft = enemyBombEst;
  const bombWord = bombsLeft >= 0.5 ? `约 ${bombsLeft.toFixed(1)} 枚炸弹` : '基本没有炸弹了';
  if (!stars.length) {
    return bombsLeft >= 0.5
      ? `（还没有连吃多子的子）对方估计还有${bombWord}，注意别把大子贴着暗子放`
      : '（还没有连吃多子的子；对方炸弹估计已用完，可以放开打）';
  }
  const list = stars.map(([k, n]) => `(${k}) 已吃 ${n} 枚`).join('；');
  return `${list}——这些子已经是明牌靶子，对方**一定会调炸弹来换**（哪怕它不知道具体等级）。`
    + (bombsLeft >= 0.5 ? `对方估计还有${bombWord}：别让它们贴着暗子站，也别让它们主动去撞未知格。` : '对方炸弹估计已用完，可以放心。');
}

// 对方炸弹存量（同归于尽不一定是同级）
function bombEstLine() {
  const base = `对方估计还剩约 ${enemyBombEst.toFixed(1)} 枚炸弹。`
    + '注意：**同归于尽有两种可能**——同级对子，或者对方用炸弹兑你；你分辨不出来，只能按概率估。';
  return bombNote ? `${base}\n最近一次同归于尽：${bombNote}。` : base;
}

// 炸弹怎么用：只有换到大子才划算
function bombHint(view, side) {
  const bombs = [];
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (p && p.owner === side && p.type === '炸弹') bombs.push(`(${x},${y})`);
    }
  }
  if (!bombs.length) return '你已经没有炸弹了';
  const big = [...belief.entries()].filter(([, b]) => b.min >= 6)
    .sort((a, b) => b[1].min - a[1].min)[0];
  if (!big) return `你还有炸弹 ${bombs.join('')}——别拿去碰暗子（换小子亏 3 分），留着等对方大子露面`;
  return `你还有炸弹 ${bombs.join('')}；(${big[0]}) 那枚估计 ≥${rankName(big[1].min)}，`
    + `用炸弹去换是赚的（估 +${Math.max(1, big[1].min - 4)} 分），比拿它去碰暗子划算得多`;
}

// 双方司令的存活状态（军旗一亮就等于司令没了）
// 局面形势 + 当前该干什么（模型读得懂"你多 2 个子"，比让它数格子靠谱）
function situationLine(view, side) {
  const opp = side === BLACK ? RED : BLACK;
  const enemyBackRows = side === BLACK ? [10, 11] : [0, 1];
  let myCount = 0, enemyCount = 0, enemyBack = 0, myBig = 0, enemyRailInTheirHalf = 0;
  let myFlag = null, enemyFlag = null;
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (!p) continue;
      if (p.owner === side) {
        myCount++;
        if (['司令', '军长', '师长', '旅长'].includes(p.type)) myBig++;
        if (p.type === '军旗') myFlag = { x, y };
      } else {
        enemyCount++;
        if (enemyBackRows.includes(y)) enemyBack++;
        if (p.type === '军旗') enemyFlag = { x, y };
      }
    }
  }
  const diff = myCount - enemyCount;
  const myFlagRevealed = Boolean(view.flagRevealed?.[side]);
  const enemyFlagRevealed = Boolean(view.flagRevealed?.[opp]);

  const facts = [`你 ${myCount} 子（其中大子 ${myBig}）vs 对方 ${enemyCount} 子`];
  if (diff >= 2) facts.push(`你多 ${diff} 个 → **换子对你有利**，可以主动找对子`);
  else if (diff <= -2) facts.push(`你少 ${-diff} 个 → **别主动换子**，先把大子保住`);
  else facts.push('子力相当 → 换子要看价值，别拿大子换小子');

  facts.push(enemyFlag ? `对方军旗在 (${enemyFlag.x},${enemyFlag.y})，位置已暴露` : '对方军旗位置还未知');
  if (myFlagRevealed) facts.push('你的军旗也亮了，对方能直接找你');
  facts.push(enemyBack <= 2
    ? `对方后场只剩 ${enemyBack} 枚子，**铁路一旦通了就能偷袭**`
    : `对方后场还有 ${enemyBack} 枚子守着`);

  // 哪几条纵线已经被对方打通（我方半场防守薄、对方压得近）
  const myBackRow = side === BLACK ? 0 : 11;
  const gaps = [];
  for (let x = 0; x < 5; x++) {
    let def = 0, near = 99;
    for (let y = 0; y < 12; y++) {
      const p = view.board[y][x].piece;
      if (!p) continue;
      const inMyHalf = side === BLACK ? y <= 5 : y >= 6;
      if (p.owner === side) { if (inMyHalf) def += 1; }
      else near = Math.min(near, Math.abs(y - myBackRow));
    }
    if (near <= 6 && def <= 1) gaps.push(x);
  }
  if (gaps.length) {
    facts.push(`**对方已经打通第 ${gaps.join('、')} 条线（x=${gaps.join('/')}），你那条线上几乎没有防守子**`);
  }

  // 该干什么
  const goals = [];
  if (enemyFlag) goals.push('对方军旗位置已知 → 调子直取（先清掉挡路的），别在中场磨');
  else if (myFlag && myFlagRevealed && diff <= -2) goals.push('旗已亮且子力落后 → 优先守旗，别乱冲');
  else if (enemyBack <= 2 && diff >= 0) goals.push('对方老家空虚 → 派子沿铁路/斜线摸过去偷旗');
  else if (diff >= 3) goals.push('子力领先 → 稳步压上，逼对方换子');
  else goals.push('没有明显优势 → 先吃小子、控通道，别硬碰大子');

  return `${facts.join('；')}\n当前应该：${goals[0]}`
    + (lastGoal ? `\n本阶段目标格：${lastGoal.kind} → (${lastGoal.x},${lastGoal.y})（朝它推进会被加分，背离会被扣分）` : '');
}

function commanderLine(view) {
  const out = [];
  if (view.enemyCommanderDead) {
    out.push('**对方司令已阵亡**（军旗已亮出）→ 你的司令现在是全场最大的子，只有炸弹和地雷能威胁它，可以放心压上去');
  }
  if (view.myCommanderDead) {
    out.push('**你的司令已阵亡**，你的军旗也亮了 → 对方还有司令，你最大的子已经压不住它了，打法要更谨慎');
  }
  return out.length ? out.join('\n') : '双方司令都还在（对面仍有一个比你司令只弱半档的威胁）';
}

// 自己军旗周围的"盾"
function guardLine(view, side) {
  let flag = null;
  for (let y = 0; y < 12 && !flag; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (p && p.owner === side && p.type === '军旗') { flag = { x, y }; break; }
    }
  }
  if (!flag) return '（没有军旗？）';
  let guards = 0;
  let mobile = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const x = flag.x + dx, y = flag.y + dy;
      if (x < 0 || x > 4 || y < 0 || y > 11) continue;
      const p = view.board[y][x].piece;
      if (p && p.owner === side) { guards++; if (p.type !== '地雷') mobile++; }
    }
  }
  // 对面的铁路子能不能一步摸到旗门口（这是"看起来远、其实一步到"的情况）
  const near = [];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const x = flag.x + dx, y = flag.y + dy;
    if (x >= 0 && x < 5 && y >= 0 && y < 12) near.push(`${x},${y}`);
  }
  let railThreats = 0;
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (!p || p.owner === side || !isRail(x, y)) continue;
      const reach = railReachFrom(x, y);
      if (near.some(k => reach.has(k))) railThreats++;
    }
  }
  const warn = railThreats
    ? (railThreats > 4
        ? '**对面有多枚棋子沿铁路能一步杀到你旗门口**（其中可能有工兵），此时别把最后一枚能动的守卫调走（哪怕进攻更划算）'
        : `**对面有 ${railThreats} 枚子沿铁路能一步杀到你旗门口**（其中可能有工兵），此时别把最后一枚能动的守卫调走（哪怕进攻更划算）`)
    : '目前没有能沿铁路一步摸到旗边的敌子';
  return `你的军旗在 (${flag.x},${flag.y})，周围 ${guards} 枚己方子（其中 ${mobile} 枚能动）；${warn}`;
}

// ---------- 确定性采样：生成"符合已知情报"的整套敌方布阵 ----------
const VALUE_BOT = { 司令: 9, 军长: 8, 师长: 7, 旅长: 6, 团长: 5, 营长: 4, 连长: 3, 排长: 2, 工兵: 1, 炸弹: 4, 地雷: 3, 军旗: 10 };

function unknownEnemyCells(view) {
  const out = [];
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (p && p.owner === RED && !p.type) out.push({ x, y });
    }
  }
  return out;
}

// 把概率信念同步到所有暗子格上：新出现的格子给先验，已知的归一化，消失的清掉
function ensureBelief(view) {
  const cells = unknownEnemyCells(view);
  const keep = new Set(cells.map(c => `${c.x},${c.y}`));
  for (const k of [...beliefP.keys()]) if (!keep.has(k)) beliefP.delete(k);
  if (!cells.length) return;

  // 先验 = 剩余配额（扣掉"阵亡但没亮身份"的期望）按比例摊到暗子格
  const counts = {};
  let total = 0;
  for (const [t, c] of Object.entries(view.enemyUnknown || {})) {
    const left = Math.max(0, c - (enemyDeadP[t] || 0));
    if (left > 0) { counts[t] = left; total += left; }
  }
  if (total <= 0) return;

  const prior = {};
  const scale = cells.length / total;   // 配额虚高（阵亡未亮）时按比例摊薄
  let ps = 0;
  for (const [t, c] of Object.entries(counts)) { prior[t] = c * scale; ps += prior[t]; }
  for (const t in prior) prior[t] /= ps;
  lastRosterPrior = { ...prior };        // 供"新格子"兜底用（保留库存权重）

  // 地雷真实库存守恒校准：地雷只能位于敌方后两排未动过的非大本营暗子中（约 7~8 格），
  // 若按全盘 25 格均摊会导致单格踩雷概率被严重低估（12% vs 真实 40%~50%），导致大子盲撞底线雷。
  const minesLeft = counts['地雷'] || 0;
  let backUnmovedWeight = 0;
  for (const { x, y } of cells) {
    const k = `${x},${y}`;
    const moved = movedCells.has(k);
    const origY = enemyOriginRow.has(k) ? enemyOriginRow.get(k) : y;
    if (!moved && origY >= 10 && y >= 10 && !isHQ(x, y)) {
      backUnmovedWeight += (y === 10 ? 1.35 : 0.75);
    }
  }

  for (const { x, y } of cells) {
    const k = `${x},${y}`;
    const isFresh = !beliefP.has(k);
    if (isFresh) beliefP.set(k, { ...prior });
    const d = beliefP.get(k);
    // 死规则（升级为按初始出身排全程追踪，而非移动后就忘记）：
    //  · 军旗只能在大本营且从未移动
    //  · 地雷只能在敌方后两排且从未移动
    //  · **开局前排 5 子（origY === 6）终身不可能是炸弹/地雷/军旗**，即使后面打乱了位置也牢记！
    const moved = movedCells.has(k);
    const origY = enemyOriginRow.has(k) ? enemyOriginRow.get(k) : y;
    const hq = isHQ(x, y);
    const back2 = origY >= 10 && y >= 10;
    const enemyFrontRow = 6;        // 敌方（红方）最前线
    for (const t of Object.keys(d)) {
      if (t === '军旗' && (!hq || moved || origY < 11)) d[t] = 0;
      if (t === '地雷' && (!back2 || moved)) d[t] = 0;
      if (t === '炸弹' && (origY === enemyFrontRow || (!moved && (y === enemyFrontRow || y === 5)))) d[t] = 0;
    }
    const hasCombatEvidence = Boolean(belief.get(k) && (belief.get(k).min > 1 || belief.get(k).max < 9));
    if ((isFresh || !hasCombatEvidence) && back2 && !moved && !hq && minesLeft > 0 && backUnmovedWeight > 0 && d['地雷'] > 0) {
      const w = y === 10 ? 1.35 : 0.75;
      const targetMineP = Math.min(0.68, (minesLeft * w) / backUnmovedWeight);
      if (targetMineP > d['地雷']) {
        const restSum = Object.entries(d).reduce((s, [t, v]) => s + (t === '地雷' ? 0 : v), 0);
        if (restSum > 0) {
          const scaleRest = (1 - targetMineP) / restSum;
          for (const t of Object.keys(d)) d[t] = (t === '地雷') ? targetMineP : (d[t] * scaleRest);
        }
      }
    }
    // 二排边路未动炮口 (0,7)/(4,7) 与中路二排 (2,7) 是人类最经典炸弹埋伏位，初次建格时给予温和自然先验
    if (isFresh && !moved && y === 7 && (x === 0 || x === 4 || x === 2) && d['炸弹'] > 0) {
      d['炸弹'] *= (x === 2 ? 1.5 : 2.1);
      normalizeDist(d);
    }
    // 带防变阵上限的个人历史软先验：仅在初次建格且该格未移动时温和注入（绝不封死其他可能，单类上限 <= 0.55），
    // 一旦对手变阵或交战，局内贝叶斯证据会立刻覆盖修正。
    if (isFresh && !moved && playerProfile?.hotCells?.[k]) {
      const bombCaution = Math.max(0.8, Math.min(1.25, Number(playerProfile?.aiStyleTune?.bombCaution) || 1));
      for (const [ht, rate] of Object.entries(playerProfile.hotCells[k])) {
        if (d[ht] > 0 && rate >= 0.45) {
          const boost = ht === '炸弹' ? (1 + 1.35 * rate * bombCaution) : (1 + 1.1 * rate);
          d[ht] *= boost;
        }
      }
      normalizeDist(d);
      for (const ht of Object.keys(playerProfile.hotCells[k])) {
        if (d[ht] > 0.55) {
          const excess = d[ht] - 0.55;
          d[ht] = 0.55;
          const others = Object.keys(d).filter((ot) => ot !== ht && d[ot] > 0);
          const sumO = others.reduce((s, ot) => s + d[ot], 0);
          if (sumO > 0) for (const ot of others) d[ot] += excess * (d[ot] / sumO);
        }
      }
    }
    normalizeDist(d);
  }

  // 事后倒推翻旧账 + 全局鸽巢排除（最多 3 轮不动点收敛，微秒级）
  recomputeRetroactiveBelief(view);
}

// 联合约束推理引擎：
// 1. 鸽巢排除：某兵种（如 3 工兵 / 2 炸弹 / 2 师长 / 1 军长）的“已确定阵亡 + 已锁定存活”达到总配额时，
//    立刻把其他未确定存活暗子和历史模糊阵亡事件里的该兵种概率归零；
// 2. 事后翻旧账：历史同归于尽（如 {师长50%, 炸弹50%}）在后续两弹用光后自动翻案为 100% 师长，并实时重算 enemyDeadP 与 enemyBombEst。
function recomputeRetroactiveBelief(view) {
  const unknownCaps = view.enemyUnknown || {};
  // 先从原始档案重置每个历史阵亡事件的当前分布，避免错误累加不可逆
  for (const ev of deadEvents) {
    ev.dist = { ...ev.priorDist };
  }

  for (let iter = 0; iter < 3; iter++) {
    let changed = false;
    const certainDead = {};
    const certainAlive = {};

    // 1. 统计已经 100% 确定身份的阵亡事件
    for (const ev of deadEvents) {
      let topT = null, topP = 0;
      for (const [t, p] of Object.entries(ev.dist)) {
        if (p > topP) { topP = p; topT = t; }
      }
      if (topT && topP >= 0.98) {
        certainDead[topT] = (certainDead[topT] || 0) + 1;
      }
    }

    // 2. 统计盘面上已经高度锁定身份的存活暗子（如铁路拐弯工兵 100% 或排除至单候选）
    for (const [, d] of beliefP) {
      let topT = null, topP = 0;
      for (const [t, p] of Object.entries(d)) {
        if (p > topP) { topP = p; topT = t; }
      }
      if (topT && topP >= 0.95) {
        certainAlive[topT] = (certainAlive[topT] || 0) + 1;
      }
    }

    // 3. 找出已达硬配额上限的兵种，执行全局排除与翻旧账
    for (const [t, rawCap] of Object.entries(unknownCaps)) {
      if (t === '军旗') continue;
      const cap = Math.max(0, rawCap | 0);
      const accounted = (certainDead[t] || 0) + (certainAlive[t] || 0);
      if (accounted < cap) continue;

      // 3a. 翻旧账：清除所有未确定阵亡事件中的 t
      for (const ev of deadEvents) {
        if ((ev.dist[t] || 0) > 0 && (ev.dist[t] || 0) < 0.98) {
          const othersSum = Object.entries(ev.dist).reduce((s, [k, v]) => s + (k === t ? 0 : v), 0);
          if (othersSum > 1e-6) {
            ev.dist[t] = 0;
            normalizeDist(ev.dist);
            changed = true;
          }
        }
      }

      // 3b. 鸽巢排除：清除盘面上所有未锁定为 t 的存活暗子中的 t
      for (const [, d] of beliefP) {
        if ((d[t] || 0) > 0 && (d[t] || 0) < 0.95) {
          const othersSum = Object.entries(d).reduce((s, [k, v]) => s + (k === t ? 0 : v), 0);
          if (othersSum > 1e-6) {
            d[t] = 0;
            normalizeDist(d);
            changed = true;
          }
        }
      }
    }

    if (!changed) break;
  }

  // 4. 由翻案后的最新 deadEvents 重新精确汇总全局 enemyDeadP，并同步修正剩余炸弹估算
  if (deadEvents.length > 0) {
    for (const k of Object.keys(enemyDeadP)) delete enemyDeadP[k];
    for (const ev of deadEvents) {
      for (const [t, p] of Object.entries(ev.dist)) {
        if (p > 0) enemyDeadP[t] = (enemyDeadP[t] || 0) + p;
      }
    }
    const bombCap = unknownCaps['炸弹'] ?? 2;
    enemyBombEst = Math.max(0, Math.min(bombCap, bombCap - (enemyDeadP['炸弹'] || 0)));
  }
}

// 用概率分布精确算"打这一格"的期望与胜率（比采样平均准，也不会随机抖动）
// bombBoost：我是一枚"连吃过的红人"时，旁边暗子是专门来抓我的炸弹的概率要抬高
// desperate：残局模式——不再算炸弹的"资产溢价"，换谁都算赚
function attackEV(piece, key, bombBoost = 1, desperate = false) {
  const d0 = beliefP.get(key);
  if (!d0) return null;
  let sum = 0;
  const d = {};
  for (const t of Object.keys(d0)) {
    d[t] = d0[t] * (t === '炸弹' ? bombBoost : 1);
    sum += d[t];
  }
  if (sum > 0) for (const t of Object.keys(d)) d[t] /= sum;

  const v = VALUE_BOT[piece] ?? 2;
  let ev = 0, winP = 0, tieP = 0, targetValue = 0;
  for (const t of Object.keys(d)) {
    const p = d[t];
    if (p <= 0) continue;
    targetValue += p * (VALUE_BOT[t] ?? 2);
    const res = judge({ type: piece }, { type: t });
    const tv = VALUE_BOT[t] ?? 2;
    if (res === 'attackerWins') { ev += p * tv; winP += p; }
    else if (res === 'defenderWins') { ev -= p * v; }
    else if (res === 'bothDie') { ev += p * (tv - v); if (tv >= v) winP += p; else tieP += p; }
    else if (res === 'flagCaptured') { ev += p * 30; winP += p; }   // 旗概率已经很小，别让 100 分炸掉估值
  }
  // 炸弹是战略资产（唯一能换对方司令的东西），不能按面值 4 分算。
  // 目标期望不到 旅长(6) 级别就不该换——换团长只赚 1 分，却赔上整个炸弹的威慑。
  // 残局例外：手里的牌都快打光了，再端着就是等死。
  if (piece === '炸弹' && !desperate) {
    ev -= 2.0;                    // 资产溢价
    if (targetValue < 7.0) ev -= 2.0;
  }
  return { ev, winP, tieP, targetValue };
}

// 随机生成一套满足"剩余棋子配额 + 交战推理 + 走位常识"的布阵
// side 是"我"方；敌方是另一方，后两排的位置要按敌方视角算
function sampleWorld(cells, roster, side) {
  const pool = { ...roster };
  const total = Object.values(pool).reduce((a, b) => a + b, 0);
  // 配额可能"多"（阵亡未暴露的子还占着名额），也可能"少"（推理偏差/局外测试）
  // 少的时候也照采：能填几个填几个，没填到的格子由 evInWorld 判为"这个世界无效"
  if (total === 0) return null;

  // 敌方（红）的后两排是 y>=10；如果我是红方，敌方（蓝）的后两排是 y<=1
  const enemyBackRow = side === BLACK ? (y) => y >= 10 : (y) => y <= 1;

  // 1. 优先确保敌方军旗必落入未动过的敌方大本营（杜绝采样世界丢失军旗导致 Alpha-Beta 误判 +MATE）
  const world = new Map();
  const placedKeys = new Set();
  if ((pool['军旗'] || 0) > 0) {
    const hqCands = cells.filter(c => isHQ(c.x, c.y) && !movedCells.has(`${c.x},${c.y}`));
    if (hqCands.length) {
      let hwSum = 0;
      const hOpts = hqCands.map(c => {
        const k = `${c.x},${c.y}`;
        const w = Math.max(0.05, (beliefP.get(k)?.['军旗'] || 0.5));
        hwSum += w;
        return { k, w };
      });
      let r = Math.random() * hwSum;
      let chosenHq = hOpts[hOpts.length - 1].k;
      for (const o of hOpts) { r -= o.w; if (r <= 0) { chosenHq = o.k; break; } }
      pool['军旗']--;
      world.set(chosenHq, '军旗');
      placedKeys.add(chosenHq);
    }
  }

  // 2. 其余格子按贝叶斯确定度降序分配（如已知工兵、高概率司令先锁定配额）
  const maxProbOf = (c) => {
    const d = beliefP.get(`${c.x},${c.y}`);
    if (!d) return 0;
    let mp = 0;
    for (const v of Object.values(d)) if (v > mp) mp = v;
    return mp;
  };
  const order = cells.filter(c => !placedKeys.has(`${c.x},${c.y}`)).sort((a, b) => {
    const pa = maxProbOf(a), pb = maxProbOf(b);
    if (Math.abs(pa - pb) > 0.15) return pb - pa;
    const ba = (belief.get(`${a.x},${a.y}`) || {}).min ?? 1;
    const bb = (belief.get(`${b.x},${b.y}`) || {}).min ?? 1;
    if (ba !== bb) return bb - ba;
    return Math.random() - 0.5;
  });

  for (const cell of order) {
    const k = `${cell.x},${cell.y}`;
    const b = belief.get(k) || { min: 1, max: 9 };
    const dist = beliefP.get(k) || null;
    const moved = movedCells.has(k);
    const options = [];
    let wSum = 0;
    for (const [type, n] of Object.entries(pool)) {
      if (n <= 0) continue;
      if (type === '地雷' && (moved || !enemyBackRow(cell.y))) continue; // 地雷只在敌方的后两排
      if (type === '军旗' && (moved || !isHQ(cell.x, cell.y))) continue; // 军旗只在大本营
      // 炸弹布阵时不能放最前线：出身前排 5 子的棋子终身不可能是炸弹
      const origY = enemyOriginRow.has(k) ? enemyOriginRow.get(k) : cell.y;
      if (type === '炸弹' && (origY === (side === BLACK ? 6 : 5) || (!moved && cell.y === (side === BLACK ? 6 : 5)))) continue;
      const pw = TYPES[type] ? TYPES[type].power : 0;
      if (pw > 0 && (pw < b.min || pw > b.max)) continue;              // 交战后已知的强弱
      // 按贝叶斯概率 × 剩余配额加权抽取（替代原均匀随机），让采样世界紧贴真实战场情报
      const prob = dist ? (dist[type] || 0) : 0;
      const weight = prob > 0 ? (prob * n) : (0.04 * n);
      options.push({ type, weight });
      wSum += weight;
    }
    // 配额用完（或某格约束无法满足）：剩下的格子留空
    // evInWorld 遇到"棋盘有子、但世界里没分配"会判这个世界对这一手无效，不会算错
    if (!options.length) break;
    let pick = options[options.length - 1].type;
    let r = Math.random() * wSum;
    for (const o of options) {
      r -= o.weight;
      if (r <= 0) { pick = o.type; break; }
    }
    pool[pick]--;
    world.set(k, pick);
  }
  return world;
}

// 按阵亡记牌器 enemyDeadP 动态收窄剩余敌子配额池（随机取整 + 严格守恒到场上存活暗子数）
function sampleEffectiveRoster(baseRoster, cellCount) {
  const pool = {};
  const caps = {};
  const expectedMap = {};
  let sum = 0;
  for (const [t, rawCap] of Object.entries(baseRoster || {})) {
    const cap = Math.max(0, rawCap | 0);
    caps[t] = cap;
    if (cap <= 0) { pool[t] = 0; expectedMap[t] = 0; continue; }
    if (t === '军旗') {
      pool[t] = cap;
      expectedMap[t] = cap;
      sum += cap;
      continue;
    }
    const dead = enemyDeadP[t] || 0;
    const exp = Math.max(0, Math.min(cap, cap - dead));
    expectedMap[t] = exp;
    const fl = Math.floor(exp);
    const frac = exp - fl;
    const draw = fl + (Math.random() < frac ? 1 : 0);
    pool[t] = Math.min(cap, draw);
    sum += pool[t];
  }
  // 守恒校准：确保池子总子数贴合场上真实存活暗子数 cellCount，避免多出已阵亡大子或配额不足
  let guard = 0;
  while (sum < cellCount && guard++ < 60) {
    let wSum = 0;
    const cands = [];
    for (const [t, cap] of Object.entries(caps)) {
      if (t === '军旗' || pool[t] >= cap) continue;
      const w = Math.max(0.05, (expectedMap[t] - pool[t]) + 0.15 * (cap - pool[t]));
      cands.push({ t, w });
      wSum += w;
    }
    if (!cands.length) break;
    let r = Math.random() * wSum;
    let pick = cands[cands.length - 1].t;
    for (const c of cands) { r -= c.w; if (r <= 0) { pick = c.t; break; } }
    pool[pick]++;
    sum++;
  }
  guard = 0;
  while (sum > cellCount && guard++ < 60) {
    let wSum = 0;
    const cands = [];
    for (const [t, n] of Object.entries(pool)) {
      if (t === '军旗' || n <= 0) continue;
      // 优先削减“超出期望”或“阵亡概率较高”的兵种，保全满库存未动地雷等
      const excess = Math.max(0, n - expectedMap[t]);
      const deadBias = (enemyDeadP[t] || 0) / Math.max(1, caps[t]);
      const w = Math.max(0.02, excess * 3.0 + deadBias + 0.05);
      cands.push({ t, w });
      wSum += w;
    }
    if (!cands.length) break;
    let r = Math.random() * wSum;
    let pick = cands[cands.length - 1].t;
    for (const c of cands) { r -= c.w; if (r <= 0) { pick = c.t; break; } }
    pool[pick]--;
    sum--;
  }
  return pool;
}

function sampleWorlds(view, k, side) {
  const cells = unknownEnemyCells(view);
  const baseRoster = view.enemyUnknown;
  const worlds = [];
  for (let i = 0; i < Math.max(60, k * 2) && worlds.length < k; i++) {
    const effRoster = sampleEffectiveRoster(baseRoster, cells.length);
    const w = sampleWorld(cells, effRoster, side);
    if (w) worlds.push(w);
  }
  return worlds;
}

// 提取与 RTX 4080 Belief ResNet 100% 同构的 32×12×5 合法蓝方暗棋特征图
export function extractDarkBeliefFeatures(state, side = BLACK) {
  const TYPE_TO_IDX = {
    工兵: 0, 排长: 1, 连长: 2, 营长: 3, 团长: 4, 旅长: 5,
    师长: 6, 军长: 7, 司令: 8, 炸弹: 9, 地雷: 10, 军旗: 11,
  };
  const view = viewFor(state, side);
  ensureBelief(view);
  const feat = new Array(32 * 60).fill(0);
  const cells = [];
  let redAlive = 0;

  // 统计最近 4 手红方移动过的终点
  const recentRed = new Set(enemyMoves.slice(-4).map(m => `${m.to.x},${m.to.y}`));

  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const sq = y * 5 + x;
      if (isCamp(x, y)) feat[14 * 60 + sq] = 255;
      if (isHQ(x, y)) feat[15 * 60 + sq] = 255;
      if (isRail(x, y)) feat[16 * 60 + sq] = 255;
      const p = view.board[y][x].piece;
      if (!p) continue;
      if (p.owner === side) {
        const idx = TYPE_TO_IDX[p.type];
        if (idx !== undefined) feat[idx * 60 + sq] = 255;
      } else {
        redAlive++;
        if (p.type === '军旗') {
          feat[13 * 60 + sq] = 255;
        } else if (!p.type) {
          const k = `${x},${y}`;
          cells.push(k);
          feat[12 * 60 + sq] = 255;
          const moved = movedCells.has(k);
          const origY = enemyOriginRow.has(k) ? enemyOriginRow.get(k) : y;
          const b = belief.get(k) || { min: 1, max: 9, kills: 0 };
          feat[17 * 60 + sq] = moved ? 255 : 0;
          feat[18 * 60 + sq] = moved ? 76 : 0;
          feat[19 * 60 + sq] = Math.round((origY / 11) * 255);
          feat[20 * 60 + sq] = Math.min(255, Math.round(((b.kills || 0) / 5) * 255));
          feat[21 * 60 + sq] = Math.round(((b.min || 1) / 9) * 255);
          feat[22 * 60 + sq] = Math.round(((b.max || 9) / 9) * 255);
          feat[23 * 60 + sq] = campExitedHunters.has(k) ? 255 : (isCamp(x, y) ? 128 : 0);
          feat[24 * 60 + sq] = recentRed.has(k) ? 255 : 0;
          feat[25 * 60 + sq] = (moved && origY !== y && Math.abs(origY - y) >= 2) ? 255 : 0;
        }
      }
    }
  }

  const vPly = Math.min(255, Math.round(((state.moveNo || 0) / 100) * 255));
  const vRFlag = view.flagRevealed?.red ? 255 : 0;
  const vBFlag = view.flagRevealed?.black ? 255 : 0;
  const vAlive = Math.round((redAlive / 25) * 255);
  const mineLeft = Math.max(0, (view.enemyUnknown?.['地雷'] || 0) - (enemyDeadP['地雷'] || 0));
  const bombLeft = Math.max(0, (view.enemyUnknown?.['炸弹'] || 0) - (enemyDeadP['炸弹'] || 0));
  const vMine = Math.round((Math.min(3, mineLeft) / 3) * 255);
  const vBomb = Math.round((Math.min(2, bombLeft) / 2) * 255);
  for (let sq = 0; sq < 60; sq++) {
    feat[26 * 60 + sq] = vPly;
    feat[27 * 60 + sq] = vRFlag;
    feat[28 * 60 + sq] = vBFlag;
    feat[29 * 60 + sq] = vAlive;
    feat[30 * 60 + sq] = vMine;
    feat[31 * 60 + sq] = vBomb;
  }
  return { feat, cells };
}

// 供本地 16 核满血 Boss 并行引擎直接复用完整贝叶斯信念与动态记牌器采样（支持可选 RTX 4080 神经网络读心融合）
export function sampleBossWorlds(state, side = BLACK, count = 32, neuralProbs = null) {
  const view = viewFor(state, side);
  ensureBelief(view);

  // 若接入 RTX 4080 读心概率：在严格服从贝叶斯硬规则零值的前提下做对数池融合（不破坏原始 beliefP）
  let savedBelief = null;
  if (neuralProbs && typeof neuralProbs === 'object') {
    savedBelief = new Map();
    for (const [k, d] of beliefP.entries()) {
      const nd = neuralProbs[k];
      if (!nd) continue;
      savedBelief.set(k, { ...d });
      let sum = 0;
      for (const t of Object.keys(d)) {
        if (d[t] <= 0) continue; // 硬规则归零的兵种绝不允许神经网络复活！
        const np = Math.max(1e-4, Number(nd[t]) || 1e-4);
        // 若该格已被标记为高危出营猎杀者，保持更高贝叶斯权重防止稀释炸弹警报
        const alpha = campExitedHunters.has(k) ? 0.15 : 0.28;
        d[t] = Math.pow(d[t], 1 - alpha) * Math.pow(np, alpha);
        sum += d[t];
      }
      if (sum > 0) normalizeDist(d);
    }
  }

  const worlds = sampleWorlds(view, count, side);

  if (savedBelief) {
    for (const [k, orig] of savedBelief.entries()) beliefP.set(k, orig);
  }

  return {
    view,
    worlds,
    unknownCount: unknownEnemyCells(view).length,
  };
}

// 单个着法在"某个具体世界"里的盈亏
// 关键：收益按"吃掉的那枚值多少"算，不是固定 +2
// —— 否则炸弹同归于尽永远是 +2-4=-2，它当然一辈子不用炸弹
function evInWorld(world, m, piece, v, side, targetExists = false) {
  const target = world.get(`${m.to.x},${m.to.y}`);
  if (!target) {
    // 棋盘上这格真的有子、但这个世界没分配到身份 → 这个世界对这一手无效
    if (targetExists) return null;
    const forward = side === BLACK ? m.to.y - m.from.y : m.from.y - m.to.y;
    return forward * 0.15;
  }
  const tv = VALUE_BOT[target] ?? 2;      // 这个世界里那枚子的价值
  const res = judge({ type: piece }, { type: target });
  if (res === 'attackerWins') return tv;
  if (res === 'defenderWins') return -v;
  if (res === 'bothDie') return tv - v;   // 炸弹换司令：+9-4=+5；换小子：+1-4=-3
  return 100;
}

// 沿铁路能到达的格子（不看阻挡，保守估计威胁）
function railReachFrom(sx, sy) {
  const seen = new Set([`${sx},${sy}`]);
  const q = [[sx, sy]];
  while (q.length) {
    const [cx, cy] = q.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || nx > 4 || ny < 0 || ny > 11) continue;
      if (!isRailEdge({ x: cx, y: cy }, { x: nx, y: ny })) continue;
      const k = `${nx},${ny}`;
      if (seen.has(k)) continue;
      seen.add(k);
      q.push([nx, ny]);
    }
  }
  return seen;
}

// ---------- 战术诱饵/孤军突入暗子识别 ----------
// 人类玩家打电脑最常用的套路：拿排长/连长或自杀式炸弹孤身突入我方腹地骗大子。
export function findInfiltrators(view, side) {
  const infiltrators = new Set();
  const isHome = (y) => (side === BLACK ? y <= 5 : y >= 6);
  for (let y = 0; y < 12; y++) {
    if (!isHome(y)) continue;
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (!p || p.owner === side || p.type) continue; // 必须是敌方未暴露的暗子
      // 检查其周围 2 格内是否有其他敌方棋子掩护
      let allies = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || nx > 4 || ny < 0 || ny > 11) continue;
          const q = view.board[ny][nx].piece;
          if (q && q.owner !== side) allies++;
        }
      }
      if (allies === 0) infiltrators.add(`${x},${y}`);
    }
  }
  return infiltrators;
}

export function baitAlertText(view, side) {
  const inf = [...findInfiltrators(view, side)];
  if (!inf.length) return '';
  // 仅在敌方孤军暗子非前排原籍、且高概率疑似炸弹时给出中性提醒，严禁恐吓大子缩营避战
  const oppFrontY = side === BLACK ? 6 : 5;
  const highBomb = inf.filter((k) => {
    if (enemyOriginRow.get(k) === oppFrontY) return false;
    const d = beliefP.get(k);
    return (d?.['炸弹'] || 0) >= 0.40;
  });
  if (!highBomb.length) return '';
  return `注意：敌方在 ${highBomb.join('、')} 的暗子疑似炸弹概率较高，交锋前请权衡兑换价值（无需盲目缩营，必要时果断拦截或以中子换炸）。`;
}

// ---------- 实时真假军旗 + 雷阵拓扑推理 ----------
export function estimateEnemyFlagProb(view, side) {
  const leftHQ = side === BLACK ? { x: 1, y: 11 } : { x: 1, y: 0 };
  const rightHQ = side === BLACK ? { x: 3, y: 11 } : { x: 3, y: 0 };
  const enemyBackYs = side === BLACK ? [10, 11] : [0, 1];
  const opp = side === BLACK ? RED : BLACK;

  const pL = view.board[leftHQ.y]?.[leftHQ.x]?.piece;
  const pR = view.board[rightHQ.y]?.[rightHQ.x]?.piece;
  if (pL && pL.owner === opp && pL.type === '军旗') {
    return { left: 1, right: 0, target: leftHQ, confidence: 1, summary: `对方军旗已亮于左大本营(${leftHQ.x},${leftHQ.y})，直接强攻夺旗！` };
  }
  if (pR && pR.owner === opp && pR.type === '军旗') {
    return { left: 0, right: 1, target: rightHQ, confidence: 1, summary: `对方军旗已亮于右大本营(${rightHQ.x},${rightHQ.y})，直接强攻夺旗！` };
  }

  const hqPossible = (hq, p) => {
    if (!p || p.owner === side) return false;
    if (p.type && p.type !== '军旗') return false;
    if (movedCells.has(`${hq.x},${hq.y}`)) return false; // 动过的子不可能是军旗
    return true;
  };

  const canL = hqPossible(leftHQ, pL);
  const canR = hqPossible(rightHQ, pR);
  if (!canL && !canR) {
    return { left: 0.5, right: 0.5, target: leftHQ, confidence: 0, summary: '两翼大本营均已排空/移位' };
  }
  if (canL && !canR) {
    return { left: 1, right: 0, target: leftHQ, confidence: 1, summary: `右大本营(${rightHQ.x},${rightHQ.y})已排雷或移出，真旗必在左大本营(${leftHQ.x},${leftHQ.y})！` };
  }
  if (!canL && canR) {
    return { left: 0, right: 1, target: rightHQ, confidence: 1, summary: `左大本营(${leftHQ.x},${leftHQ.y})已排雷或移出，真旗必在右大本营(${rightHQ.x},${rightHQ.y})！` };
  }

  const scoreSide = (hq) => {
    let sc = 1.0;
    // 1) 后两排邻接格的未动暗子（"雷壳"信号）+ 地雷先验概率
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = hq.x + dx, ny = hq.y + dy;
        if (nx < 0 || nx > 4 || !enemyBackYs.includes(ny)) continue;
        const np = view.board[ny]?.[nx]?.piece;
        if (!np || np.owner !== opp || np.type) continue;
        const k = `${nx},${ny}`;
        if (!movedCells.has(k)) sc += 0.8;
        const mineP = beliefP.get(k)?.['地雷'] || 0;
        sc += 1.5 * mineP;
      }
    }
    // 2) 大本营 2 步内护卫密度与高价值强子护门权重
    for (let yy = 0; yy < 12; yy++) {
      for (let xx = 0; xx < 5; xx++) {
        const ep = view.board[yy]?.[xx]?.piece;
        if (!ep || ep.owner !== opp) continue;
        const d = Math.max(Math.abs(xx - hq.x), Math.abs(yy - hq.y));
        if (d > 0 && d <= 2) {
          sc += 0.35;
          const vEst = ep.type ? (VALUE_BOT[ep.type] ?? 2) : beliefValueAt(`${xx},${yy}`);
          if (vEst >= 5) sc += 0.5;
        }
      }
    }
    return sc;
  };

  let scoreL = scoreSide(leftHQ);
  let scoreR = scoreSide(rightHQ);
  // 3) 历史旗位习惯温和先验
  if (side === BLACK && playerProfile?.flagSide) {
    const fl = playerProfile.flagSide.left || 0;
    const fr = playerProfile.flagSide.right || 0;
    if (fl + fr >= 3) {
      scoreL += 0.35 * (fl / (fl + fr));
      scoreR += 0.35 * (fr / (fl + fr));
    }
  }

  const total = scoreL + scoreR;
  const left = total > 0 ? scoreL / total : 0.5;
  const right = 1 - left;
  const target = left >= right ? leftHQ : rightHQ;
  const confidence = Math.abs(left - right);
  const pctL = Math.round(left * 100);
  const pctR = 100 - pctL;
  const sideHint = confidence >= 0.16 ? `，优先施压${left >= right ? '左' : '右'}翼` : '，两侧旗概率相近';
  return {
    left,
    right,
    target,
    confidence,
    summary: `左大本营(${leftHQ.x},${leftHQ.y}) ${pctL}% / 右大本营(${rightHQ.x},${rightHQ.y}) ${pctR}%${sideHint}`,
  };
}

export const MAX_NO_COMBAT_PLIES = 15;

export function countNoCombatPlies(state) {
  const logs = state?.log || [];
  let n = 0;
  for (let i = logs.length - 1; i >= 0; i--) {
    const k = logs[i]?.kind;
    if (k === 'fight' || k === 'flag') break;
    if (k === 'move') n++;
  }
  return n;
}

export function rankMoves(state, side) {
  const view = viewFor(state, side);
  lastEnemyOnBoard = view.enemyOnBoard || 25;
  const moves = allLegalMoves(state, side);
  const f = styleFactors();
  ensureBelief(view);                        // 概率信念先同步好
  const infiltrators = findInfiltrators(view, side);
  const flagEst = estimateEnemyFlagProb(view, side);
  const noCombatPlies = countNoCombatPlies(state);
  const combatPressure = noCombatPlies >= 8;
  const forceCombatNow = noCombatPlies >= MAX_NO_COMBAT_PLIES - 1;
  const enemyCells = [];
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = state.board[y]?.[x];
      if (p && p.owner !== side) enemyCells.push({ x, y });
    }
  }
  const nearestEnemyDist = (x, y) => {
    let best = 99;
    for (const ec of enemyCells) {
      const d = Math.max(Math.abs(x - ec.x), Math.abs(y - ec.y));
      if (d < best) best = d;
    }
    return best;
  };

  // ---------- 逼近推断：对手有子朝我的大子贴过来 ----------
  // 人类一眼就知道"敢往司令旁边凑的，不是炸弹就是更大的子"。
  // 这里把这种"动向"直接写进那枚子的概率分布：炸弹概率抬高三倍。
  {
    const myBig = [];
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 5; x++) {
        const p = view.board[y][x].piece;
        if (p && p.owner === side && ['司令', '军长', '师长'].includes(p.type)) myBig.push({ x, y });
      }
    }
    if (myBig.length) {
      // 只看最近两步的移动：否则一枚子贴着我的大子待五回合，会被连乘五次 3 倍，
      // 最后"炸弹概率"高到荒谬（上一局把一枚排长认成 42% 是炸弹，就是这么来的）。
      for (const mv of enemyMoves.slice(-2)) {
        const d = Math.min(...myBig.map(b => Math.max(Math.abs(b.x - mv.to.x), Math.abs(b.y - mv.to.y))));
        if (d > 2) continue;
        const k = `${mv.to.x},${mv.to.y}`;
        const dist = beliefP.get(k);
        if (!dist || !(dist['炸弹'] > 0)) continue;
        // 用"取较大值"而不是乘法：不累积，封顶 30%
        dist['炸弹'] = Math.max(dist['炸弹'], 0.3);
        normalizeDist(dist);
      }
    }
  }

  const worlds = sampleWorlds(view, 48, side);

  // ---------- 纯暗棋新主脑：贝叶斯采样 + 全着法 Rust WASM NNUE V2 动态深度多世界搜索 ----------
  // 开局重广度（10世界×4层防误猜），中残局重深度（8世界×最高6层算杀旗与防偷家），彻底告别手工补丁。
  if (DARK_WASM_PRIMARY && unknownEnemyCells(view).length > 0 && worlds.length > 0) {
    let totalPiecesOnBoard = 0;
    for (let y = 0; y < 12; y++) for (let x = 0; x < 5; x++) if (view.board[y][x].piece) totalPiecesOnBoard++;
    const isEndOrRevealed = totalPiecesOnBoard <= 24 || Boolean(view.flagRevealed?.red || view.flagRevealed?.black);
    const diffCfg = {
      normal: { wOpen: 6,  wEnd: 5,  tOpen: 220, tEnd: 260, dOpen: 3, dEnd: 4 },
      master: { wOpen: 10, wEnd: 8,  tOpen: 420, tEnd: 520, dOpen: 4, dEnd: 6 },
      hell:   { wOpen: 16, wEnd: 12, tOpen: 820, tEnd: 980, dOpen: 5, dEnd: 7 },
    }[searchDifficulty] || { wOpen: 10, wEnd: 8, tOpen: 420, tEnd: 520, dOpen: 4, dEnd: 6 };
    const worldCount = isEndOrRevealed ? diffCfg.wEnd : diffCfg.wOpen;
    const searchTimeMs = isEndOrRevealed ? diffCfg.tEnd : diffCfg.tOpen;
    const searchMaxDepth = isEndOrRevealed ? diffCfg.dEnd : diffCfg.dOpen;
    const pimcWorlds = worlds.slice(0, worldCount);
    const pimc = searchPIMC(state, side, pimcWorlds, { timeMs: searchTimeMs, maxDepth: searchMaxDepth });
    if (pimc && pimc.scores && pimc.scores.size > 0) {
      const noCombatPlies = countNoCombatPlies(state);
      const forceCombatNow = noCombatPlies >= 14;
      const lastLog = state.log && state.log.length ? state.log : [];
      let reverseKey = null;
      const recentOwnOrigins = new Map();
      let ownMoveSeen = 0;
      for (let i = lastLog.length - 1; i >= 0 && ownMoveSeen < 4; i--) {
        const e = lastLog[i];
        if (!e || e.by !== side) continue;
        if (e.kind === 'fight' || e.kind === 'flag') break;
        if (e.from && e.to && e.kind === 'move') {
          if (ownMoveSeen === 0) reverseKey = `${e.to.x},${e.to.y}->${e.from.x},${e.from.y}`;
          const backKey = `${e.to.x},${e.to.y}->${e.from.x},${e.from.y}`;
          recentOwnOrigins.set(backKey, (recentOwnOrigins.get(backKey) || 0) + 1);
          const origSq = `${e.from.x},${e.from.y}`;
          recentOwnOrigins.set(`to:${origSq}`, (recentOwnOrigins.get(`to:${origSq}`) || 0) + 1);
          ownMoveSeen++;
        }
      }

      const scored = moves.map((m) => {
        const piece = view.board[m.from.y][m.from.x].piece.type;
        const v = VALUE_BOT[piece] ?? 2;
        const target = view.board[m.to.y][m.to.x].piece;
        const seenType = target?.type || null;
        const mk = `${m.from.x},${m.from.y}->${m.to.x},${m.to.y}`;
        let ev = pimc.scores.get(mk) ?? -5;
        let isKnownSuicide = false;

        if (seenType) {
          if (seenType === '军旗') ev = 1000;
          else if (judge({ type: piece }, { type: seenType }) === 'defenderWins') {
            isKnownSuicide = true;
            ev = -999 - v;
          }
        }

        const wr = pimc.mateWinRate?.get(mk) || 0;
        const lr = pimc.mateLossRate?.get(mk) || 0;
        if (!isKnownSuicide && seenType !== '军旗') {
          if (ev < 2.0 && !target) {
            if (reverseKey && mk === reverseKey) ev -= 0.55;
            else {
              const revCnt = recentOwnOrigins.get(mk) || 0;
              const toCnt = recentOwnOrigins.get(`to:${m.to.x},${m.to.y}`) || 0;
              if (revCnt > 0) ev -= 0.35 * revCnt;
              else if (toCnt >= 2) ev -= 0.25 * toCnt;
            }
          }
        }

        return {
          ...m,
          piece,
          ev,
          info: 0,
          isKnownSuicide,
          pimcScore: pimc.scores.get(mk),
          pimcDepth: pimc.depth,
          pimcWorlds: pimc.worldsUsed,
          pimcMateWin: wr >= 0.5,
          pimcMateLoss: lr >= 0.5,
          darkWasmPrimary: true,
        };
      });

      scored.sort((a, b) => b.ev - a.ev);

      // 仅对 Top-16 做暗棋公平一步防丢旗硬检查（若触发一步丢旗则全量检查）
      let anyFatal = false;
      const checkOne = (m) => {
        const counter = adversarialCounterCheck(state, m, side, view);
        m.counterSummary = counter.summary || null;
        m.counterFatal = Boolean(counter.fatal);
        if (counter.fatal && counter.penalty >= 500) {
          m.ev -= counter.penalty;
          m.counterReason = counter.reason;
          return true;
        }
        return false;
      };
      for (const m of scored.slice(0, 16)) {
        if (checkOne(m)) anyFatal = true;
      }
      if (anyFatal) {
        for (const m of scored.slice(16)) checkOne(m);
      }
      scored.sort((a, b) => b.ev - a.ev);

      // 15 步强制交战红线
      if (forceCombatNow) {
        const isAtk = (m) => Boolean(state.board[m.to.y]?.[m.to.x]);
        const safeAtks = scored.filter((m) => isAtk(m) && !m.isKnownSuicide && !(m.counterFatal && m.ev <= -400));
        if (safeAtks.length) {
          const bestAtk = safeAtks[0];
          const topNonAtk = scored[0]?.ev ?? 0;
          if (bestAtk.ev <= topNonAtk) bestAtk.ev = topNonAtk + 2.0;
          scored.sort((a, b) => b.ev - a.ev);
        }
      }
      return scored;
    }
  }

  // 自己的军旗 + 它前面的"盾"
  let flagCell = null;
  for (let y = 0; y < 12 && !flagCell; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (p && p.owner === side && p.type === '军旗') { flagCell = { x, y }; break; }
    }
  }
  const isGuard = (x, y) => flagCell
    && Math.abs(x - flagCell.x) <= 1 && Math.abs(y - flagCell.y) <= 1
    && !(x === flagCell.x && y === flagCell.y);

  // 敌军对军旗的压力：不只看距离，还要看"铁路能不能一步摸到旗门口"
  // （工兵/铁路子可以从 5 行之外一步杀到旗边上，用切比雪夫距离会完全漏掉）
  const flagNeighbors = [];
  if (flagCell) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = flagCell.x + dx, y = flagCell.y + dy;
      if (x >= 0 && x < 5 && y >= 0 && y < 12) flagNeighbors.push(`${x},${y}`);
    }
  }
  // 从某格出发，沿铁路（不看阻挡，保守估计）能到达的格子
  const railReach = railReachFrom;

  let pressure = 0;
  let railThreat = 0;
  const raiders = new Set();   // 已经逼近旗区的敌子所在格
  let nearestToFlag = 99;      // 最近敌子到旗的切比雪夫距离
  if (flagCell) {
    for (let yy = 0; yy < 12; yy++) {
      for (let xx = 0; xx < 5; xx++) {
        const p = view.board[yy][xx].piece;
        if (!p || p.owner === side) continue;
        const d = Math.max(Math.abs(xx - flagCell.x), Math.abs(yy - flagCell.y));
        nearestToFlag = Math.min(nearestToFlag, d);
        if (d <= 3) pressure++;
        let oneStepToFlag = false;
        // 铁路威胁：一步就能站到旗边上
        if (isRail(xx, yy)) {
          const reach = railReach(xx, yy);
          oneStepToFlag = flagNeighbors.some(k => reach.has(k));
          if (oneStepToFlag) { pressure += 2; railThreat++; }
        }
        // 兵临城下：只有真的靠近（3 格内）才算"来袭者"，启动防守模式。
        // 铁路可达只用来加"压力"（逼它留守卫），不能算作"已经杀到家门口"——
        // 否则开局所有铁路上的敌子都会被当成威胁，防守模式从第一手就开着。
        if (d <= 3) raiders.add(`${xx},${yy}`);
      }
    }
  }
  const gateInvaders = new Set();
  if (flagCell) {
    for (const rk of raiders) {
      const [rx, ry] = rk.split(',').map(Number);
      if (Math.abs(rx - flagCell.x) + Math.abs(ry - flagCell.y) === 1) gateInvaders.add(rk);
    }
  }

  let guardCount = 0;      // 旗区周围的己方子（含地雷，地雷算阻挡）
  let mobileGuardCount = 0; // 其中真正能动、能回防的

  // 对方军旗位置（只有亮出来才知道）
  let enemyFlagCell = null;
  for (let y = 0; y < 12 && !enemyFlagCell; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (p && p.owner !== side && p.type === '军旗') { enemyFlagCell = { x, y }; break; }
    }
  }

  // 家门被闯：对方子进到我方后两排了没有
  const intruders = new Set();
  {
    const backRows = side === BLACK ? [0, 1] : [10, 11];
    for (const yy of backRows) {
      for (let xx = 0; xx < 5; xx++) {
        const p = view.board[yy][xx].piece;
        if (p && p.owner !== side) intruders.add(`${xx},${yy}`);
      }
    }
  }

  // ---------- 纵线缺口：哪一条路已经被对方打通了 ----------
  // 按"这条线我方还有多少防守子 + 对方在这条线压到多近"判断，而不是只看到旗距离。
  const myBackRow = side === BLACK ? 0 : 11;
  const lanes = [];
  for (let x = 0; x < 5; x++) {
    let myDef = 0;
    let enemyClose = 0;
    let nearestEnemy = 99;
    for (let y = 0; y < 12; y++) {
      const p = view.board[y][x].piece;
      if (!p) continue;
      const inMyHalf = side === BLACK ? y <= 5 : y >= 6;
      if (p.owner === side) {
        if (inMyHalf) myDef += VALUE_BOT[p.type] ?? 2;
      } else {
        const d = Math.abs(y - myBackRow);
        nearestEnemy = Math.min(nearestEnemy, d);
      }
    }
    // 对方这条线上有子、且压到 6 格以内、我方这条线防守很薄 → 缺口
    if (nearestEnemy <= 6 && myDef <= 3) {
      lanes.push({ x, myDef, nearestEnemy, severity: (7 - nearestEnemy) + (4 - Math.min(myDef, 4)) });
    }
  }
  lanes.sort((a, b) => b.severity - a.severity);

  // ---------- 本阶段目标：给"往哪走"一个理由 ----------
  // 没有这层的时候，很多时候所有着法都在 0 附近，它只能"填空"（上一局就是这样）。
  // 目标优先级：抢旗 > 守旗（告急）> 偷袭空虚后场 > 沿自己大子那一路推进。
  let goal = null;
  let goalKind = '';
  let enemyBackCount = 0;
  {
    const enemyBackRows = side === BLACK ? [10, 11] : [0, 1];
    for (const yy of enemyBackRows) {
      for (let xx = 0; xx < 5; xx++) if (view.board[yy][xx].piece) enemyBackCount++;
    }
  }
  if (enemyFlagCell) { goal = enemyFlagCell; goalKind = '抢旗'; }
  else if (flagCell && (raiders.size > 0 || lanes.length > 0)) { goal = flagCell; goalKind = '守旗'; }
  else if (enemyBackCount <= 3) {
    goal = { x: 2, y: side === BLACK ? 10 : 1 };
    goalKind = '偷袭后场';
  } else {
    // 没有明确目标时：挑"离我最近的一枚敌子"当猎物。
    // 以前这里设的是"沿主力推进到 (x,7)"——所有子走到中线就没拉力了，
    // 两个 AI 对着在中线附近晃，60 手都分不出胜负（自对弈 4 局全部打不完）。
    let prey = null;
    let bestD = 99;
    let center = null;
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 5; x++) {
        const p = view.board[y][x].piece;
        if (!p || p.owner === side) continue;
        // 用"离我方最近"来算，避免全盘乱跑
        let near = 99;
        for (let yy = 0; yy < 12; yy++) {
          for (let xx = 0; xx < 5; xx++) {
            const q = view.board[yy][xx].piece;
            if (q && q.owner === side) near = Math.min(near, Math.max(Math.abs(xx - x), Math.abs(yy - y)));
          }
        }
        if (near < bestD) { bestD = near; prey = { x, y }; center = { x, y }; }
      }
    }
    if (prey) { goal = prey; goalKind = '猎杀最近的敌子'; }
  }
  const dist2 = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

  // ---------- 残局/劣势：别再端着 ----------
  // 前期保守没问题，但被打到只剩几个子时还"保存炸弹"，等于等着被吃光。
  // 这时候炸弹必须拿出来用：换掉任何一枚都比攥在手里等死强。
  let myPieces = 0, myTotal = 0, myMobile = 0;
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (!p || p.owner !== side || p.type === '军旗') continue;
      myPieces++;
      myTotal += VALUE_BOT[p.type] ?? 0;
      // 能动 = 不是地雷、也不在大本营里（大本营进得去出不来）
      if (p.type !== '地雷' && !isHQ(x, y)) myMobile++;
    }
  }
  // 对方还剩多少子（已知的 + 未知的格子）
  let enemyPieces = 0;
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) if (view.board[y][x].piece && view.board[y][x].piece.owner !== side) enemyPieces++;
  }
  const desperate = myPieces <= 8 || myTotal <= 20;
  // 只剩最后一两个能动的子时，任何一次阵亡都可能直接变成"无子可动"判负
  const lastLegs = myMobile <= 2;

  // 残局不再"守"：把最值钱的敌子当目标，全子力朝它压过去拼命。
  // 手里没剩几个子的时候，缩在旗边只是等着被一个个吃掉。
  if (desperate) {
    let bestEnemy = null;
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 5; x++) {
        const p = view.board[y][x].piece;
        if (!p || p.owner === side) continue;
        const v = p.type ? (VALUE_BOT[p.type] ?? 0) : 5;   // 暗子按"中等威胁"折算
        if (!bestEnemy || v > bestEnemy.v) bestEnemy = { x, y, v };
      }
    }
    if (bestEnemy) { goal = { x: bestEnemy.x, y: bestEnemy.y }; goalKind = '拼命'; }
  }
  // 外部战略指令：优先级最高（大模型说往哪打就往哪打）
  if (forcedGoal) { goal = { x: forcedGoal.x, y: forcedGoal.y }; goalKind = '战略指令'; }
  lastGoal = goal ? { ...goal, kind: goalKind } : null;

  // ---------- 阶段剧本：找旗 → 清障 → 夺旗 ----------
  // 敌方军旗只在大本营，而大本营前面有雷。工兵的活就是挖开后两排，
  // 把旗的位置逼出来。以前没有这一步，所以"知道要去抢旗"却不知道先干什么。
  // 注意：这条不能只在"没见到敌旗"时生效——敌旗亮了之后工兵照样得挖雷开路，
  // 否则自对弈里两边都留着工兵在家待着，谁也无法破开对方的雷区（实测卡到 160 手）。
  let engineerGoal = null;
  {
    const backRowYs = side === BLACK ? [10, 11] : [0, 1];
    // 敌方后两排里的暗子（最可能是雷的位置）；未见真旗时结合真旗拓扑概率偏压高概率一翼
    let bestScore = 999;
    for (const yy of backRowYs) {
      for (let xx = 0; xx < 5; xx++) {
        const p = view.board[yy][xx].piece;
        if (!p || p.owner === side) continue;
        if (p.type) continue;                       // 已亮的子不用探（不是雷）
        let near = 99;
        for (let y = 0; y < 12; y++) {
          for (let x = 0; x < 5; x++) {
            const q = view.board[y][x].piece;
            if (q && q.owner === side) near = Math.min(near, Math.max(Math.abs(x - xx), Math.abs(y - yy)));
          }
        }
        const bias = (!enemyFlagCell && flagEst.confidence >= 0.2)
          ? 0.6 * dist2({ x: xx, y: yy }, flagEst.target)
          : 0;
        const score = near + bias;
        if (score < bestScore) { bestScore = score; engineerGoal = { x: xx, y: yy }; }
      }
    }
    // 后场还没有暗子探（都亮完了）→ 工兵就去敌方大本营附近待命
    if (!engineerGoal) {
      const hqs = side === BLACK ? [{ x: 1, y: 11 }, { x: 3, y: 11 }] : [{ x: 1, y: 0 }, { x: 3, y: 0 }];
      let bestHqD = 999;
      for (const hq of hqs) {
        let near = 99;
        for (let y = 0; y < 12; y++) {
          for (let x = 0; x < 5; x++) {
            const p = view.board[y][x].piece;
            if (p && p.owner === side) near = Math.min(near, Math.max(Math.abs(x - hq.x), Math.abs(y - hq.y)));
          }
        }
        const bias = (!enemyFlagCell && flagEst.confidence >= 0.2)
          ? 0.6 * dist2(hq, flagEst.target)
          : 0;
        if (near + bias < bestHqD) { bestHqD = near + bias; engineerGoal = hq; }
      }
    }
  }
  // 强攻节奏：连续太久没交战就必须动手（否则自对弈会一直磨到天荒地老）
  const mustAct = quietStreak >= 6 || combatPressure;

  if (flagCell) {
    for (let yy = flagCell.y - 1; yy <= flagCell.y + 1; yy++) {
      for (let xx = flagCell.x - 1; xx <= flagCell.x + 1; xx++) {
        if (xx < 0 || xx > 4 || yy < 0 || yy > 11) continue;
        if (xx === flagCell.x && yy === flagCell.y) continue;
        const p = view.board[yy][xx].piece;
        if (!p || p.owner !== side) continue;
        guardCount++;
        if (p.type !== '地雷') mobileGuardCount++;
      }
    }
  }

  // 残局少子时，别让"信息代价"把它冻在原地：子越少扣得越轻；顺便统计己方炸弹、工兵与军长是否健在
  let ownCount = 0;
  let myBombs = 0;
  let myEngineers = 0;
  let myCorpsAlive = false;
  let myMaxRank = 0; // 动态最高军衔：大子兑完后，存活最大活子自动升格为“现任总司令”
  for (let y = 0; y < 12; y++) for (let x = 0; x < 5; x++) {
    const p = view.board[y][x].piece;
    if (p && p.owner === side) {
      ownCount++;
      if (p.type === '炸弹') myBombs++;
      else if (p.type === '工兵') myEngineers++;
      else if (p.type !== '地雷' && p.type !== '军旗') {
        const rv = VALUE_BOT[p.type] ?? 0;
        if (rv > myMaxRank) myMaxRank = rv;
        if (p.type === '军长') myCorpsAlive = true;
      }
    }
  }
  const infoScale = Math.min(1, Math.max(0.4, ownCount / 16));
  const allOutEndgame = state.moveNo >= 55 || quietStreak >= 5 || enemyPieces <= 9 || myPieces <= 9;
  const enemyHqs = side === BLACK ? [{ x: 1, y: 11 }, { x: 3, y: 11 }] : [{ x: 1, y: 0 }, { x: 3, y: 0 }];

  // 无工兵无炸弹残局：若已无法破雷夺旗，自动把战略目标切换为“围猎敌方最近可动活子”逼其无子可动，不再绕着雷阵空转
  if (!forcedGoal && myEngineers === 0 && myBombs === 0 && allOutEndgame) {
    let bestHunt = null;
    let bestHuntD = 999;
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 5; x++) {
        const ep = view.board[y][x].piece;
        if (!ep || ep.owner === side) continue;
        if (ep.type === '地雷' || ep.type === '军旗' || isHQ(x, y)) continue;
        if (!ep.type && (side === BLACK ? y >= 10 : y <= 1) && !movedCells.has(`${x},${y}`)) continue;
        let near = 99;
        for (let my = 0; my < 12; my++) {
          for (let mx = 0; mx < 5; mx++) {
            const mp = view.board[my][mx].piece;
            if (mp && mp.owner === side && mp.type !== '地雷' && mp.type !== '军旗' && !isHQ(mx, my)) {
              near = Math.min(near, Math.max(Math.abs(mx - x), Math.abs(my - y)));
            }
          }
        }
        if (near < bestHuntD) { bestHuntD = near; bestHunt = { x, y }; }
      }
    }
    if (bestHunt) goal = bestHunt;
  }

  const scored = moves.map(m => {
    const piece = state.board[m.from.y][m.from.x].type;
    const v = VALUE_BOT[piece] ?? 2;
    const target = state.board[m.to.y][m.to.x];
    // 注意：判断"这枚子我认不认识"必须看**视角**，不能看真棋盘，
    // 否则等于偷看身份（之前的 bug：target.type 永远为真，采样分支从没跑过）
    const seenType = view.board[m.to.y][m.to.x].piece?.type ?? null;
    const key = `${m.to.x},${m.to.y}`;
    const fromKey = `${m.from.x},${m.from.y}`;
    let ev = 0;
    let danger = false;
    let info = 0;
    let attackWinP = null;      // 这一手若是进攻，记下胜率（残局判断要用）
    let attackBase = null;      // 进攻的"原始期望"（不含各种加成），末尾用来封顶加成
    let isKnownSuicide = false; // 面对已亮明敌子且 100% 必输的自杀步（如旅长/工兵/军长撞明司令、非工兵撞明地雷）
    const attacksCloseThreat = Boolean(target && flagCell && Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y)) <= 2 && raiders.has(key));
    const isGateDefenseAttack = Boolean(target && gateInvaders.has(key));
    const targetNearEnemyHq = Boolean(target && (enemyFlagCell ? dist2(m.to, enemyFlagCell) <= 1 : enemyHqs.some(hq => dist2(m.to, hq) <= 1)));
    // 只有从未移动过的底线暗子（或明地雷）才可能是雷阵！严禁把已动过的可动棋子（如团长）误当成地雷拿炸弹强拆！
    const targetCanBeMine = Boolean(target && !movedCells.has(key) && (!seenType || seenType === '地雷'));
    const isBombMineBreach = Boolean(target && piece === '炸弹' && targetNearEnemyHq && targetCanBeMine && (myEngineers === 0 || (allOutEndgame && quietStreak >= 4)));
    const isEndgameBreach = Boolean(isBombMineBreach || (allOutEndgame && targetNearEnemyHq && (piece === '工兵' || v >= 4)));
    let isSmallBombIntercept = false;
    const isForcedCombatAttack = Boolean(target && (forceCombatNow || noCombatPlies >= 10));

    if (target) {
      if (seenType) {
        // 已暴露的棋子：按**真实价值**结算（这里以前用的是固定 +2 的老表，
        // 导致"炸弹换军长"算成 -2、"工兵挖雷"算成 +2，全错）
        const res = judge({ type: piece }, { type: seenType });
        const tv = VALUE_BOT[seenType] ?? 2;
        if (res === 'attackerWins') ev = tv;
        else if (res === 'defenderWins') {
          ev = -25 - v;
          isKnownSuicide = true;
        }
        else if (res === 'bothDie') {
          ev = tv - v;
          if (piece === '司令' && seenType === '司令') {
            // 有炸弹且明知是对方司令：绝不能拿司令去硬换，留司令给炸弹抓对方；无炸弹时换司令不亏
            if (myBombs > 0) {
              ev -= 5.5;
              if (!myCorpsAlive) ev -= 2.0;
            } else {
              ev += myCorpsAlive ? 1.8 : 1.5;
            }
          } else if (seenType === '司令' || (seenType === '军长' && piece !== '司令')) {
            ev += seenType === '司令' ? 3.5 : 1.0;
          }
        }
        else if (res === 'flagCaptured') ev = 60;
        attackBase = ev;
        // 炸弹仍然要算资产溢价：换师长以下不划算
        // 但换掉敌方司令、军长、师长是头等大功；工兵死光或残局拼到底时允许炸弹强炸旗门雷阵开路
        if (piece === '炸弹' && res === 'bothDie' && !isBombMineBreach) {
          if (seenType === '司令' || seenType === '军长') {
            ev += 4.5; // 炸死敌方最高核武器，绝对战略胜利！
          } else if (seenType === '师长') {
            ev += 2.0;
          } else if (desperate) {
            ev += 0.8;
          } else {
            ev -= 2.0;
            if (tv < 7) ev -= 2.0;
          }
        }
      } else if (beliefP.has(key)) {
        // 暗子：用概率分布精确算（贝叶斯更新过，比采样平均准，也不会随机抖动）
        const starNow = (myKills.get(fromKey) || 0) >= 2 || v >= 8;
        const a = attackEV(piece, key, starNow ? 3 : 1, desperate);
        attackWinP = a.winP;
        ev = a.ev * f.riskScale;
        const dHere = beliefP.get(key) || {};
        const pEnemyCmd = dHere['司令'] || 0;
        const pEnemyMajor = pEnemyCmd + (dHere['军长'] || 0);
        if (piece === '司令') {
          if (myBombs > 0 && pEnemyCmd >= 0.2) {
            // 手里仍有炸弹时，按司令概率平滑扣除强撞互换亮旗风险，避免赌命送旗舰
            ev -= 8.0 * pEnemyCmd;
            if (!myCorpsAlive) ev -= 2.0 * pEnemyCmd;
          } else if (myBombs === 0 && pEnemyCmd >= 0.7) {
            // 无炸弹可炸对方司令：拿司令兑司令至少是不亏的选择
            ev += (myCorpsAlive ? 1.8 : 1.5) * pEnemyCmd;
          }
        } else if (piece === '炸弹') {
          if (pEnemyMajor >= 0.55) {
            // 高概率是敌方司令或军长：免除资产溢价扣分并给予猎杀奖励
            if (!desperate) ev += 2.0;
            ev += 2.5 * pEnemyMajor;
            if (pEnemyCmd >= 0.7) ev += 1.5 * pEnemyCmd;
          } else if (pEnemyCmd >= 0.7) {
            ev += 4.0 * pEnemyCmd;
          }
        }
        attackBase = ev;                  // 原始期望，末尾会用它封顶加成
        // 工兵双模式决策（求和排弹 vs 求胜挖雷）：
        // 1. 局势不占优/没把握赢 + 己方司令健在 + 仍有 >=2 枚工兵时，飞掉高度疑似炸弹（pBomb>=0.35）极值钱；
        // 2. 仅剩最后 1 枚工兵且敌方有雷时，坚决不拿去碰炸弹，死保到残局挖雷。
        const pBombHere = (beliefP.get(key) || {})['炸弹'] || 0;
        const myCmdAlive = !view.flagRevealed?.[side];
        const enemyHasMines = (view.enemyUnknown?.['地雷'] || 0) > 0;
        const engBombTrade = piece === '工兵' && pBombHere >= 0.35 && myEngineers >= 2 && myCmdAlive;
        if (engBombTrade && myPieces <= enemyPieces + 1) {
          ev += 2.2; // 均势/劣势果断派工兵排疑似炸弹，让己方司令无敌或稳住局势
        } else if (piece === '工兵' && pBombHere >= 0.3 && myEngineers <= 1 && enemyHasMines) {
          ev -= 3.2; // 最后一枚工兵严禁碰疑似炸弹，死保残局挖雷
        }
        // 没把握就别打：胜率低于 65% 直接压下去
        if (a.winP < 0.65 && !engBombTrade) ev -= (0.65 - a.winP) * 6;
        // 开局大子开路：前 12 手军长/师长撞击出身前排 5 子（0% 炸弹！）的暗子，给开路试探奖励
        const targetOrigY = enemyOriginRow.has(key) ? enemyOriginRow.get(key) : m.to.y;
        const isFrontOrigin = targetOrigY === (side === BLACK ? 6 : 5);
        if ((state.moveNo || 0) <= 12 && (piece === '军长' || piece === '师长') && isFrontOrigin) {
          ev += 0.85;
        }
        // 该动手了：连续几手没交战，进攻的分往上抬（否则整局都在磨）
        // 但只能抬"有把握的进攻"——否则连 50% 胜率的工兵乱撞都会被抬到第一名
        if (quietStreak >= 3 && a.winP >= 0.6) ev += 0.5 * Math.min(quietStreak - 2, 3);
        // 情报收益：用消耗品探未知格是有价值的（工兵除外）
        // 学对手的凶：他每局出手 14 次，我就不能一直等
        const aggrBoost = Math.max(0, opponentAggression - 1) * 0.9;
        if (a.winP >= 0.5 && aggrBoost > 0) ev += aggrBoost;
        if (v <= 3 && piece !== '工兵' && a.winP >= 0.5) info = 0.4;

        // ---------- 孤军深入暗子适度谨慎（不再盲目相信"小兵骗大子"而吓死军长/师长） ----------
        if (infiltrators.has(key) && !isFrontOrigin) {
          if (v >= 8) {
            ev -= 0.85; // 仅对可能带炸弹的非前排孤子保持适度警惕，不阻碍军长/师长开路
          }
        }

        // ---------- 进攻窗口：什么情况下"该打" ----------
        // 目标层解决"往哪走"之后它变得太保守（自对弈进攻占比只有 11%，
        // 而人下的时候是 22%）。这里把"该出手"的条件显式加起来：
        //   ① 子力不落后   ② 打的方向和目标一致   ③ 自己身边有后援
        if (a.winP >= 0.5) {
          let window = 0;
          if ((style.myAttacks - style.myLosses) >= -1) window += 0.25;      // 没吃亏就可以主动
          if (goal && dist2(m.to, goal) <= 2) window += 0.3;                 // 打在目标附近
          let support = 0;
          for (const [nx, ny] of neighbors(m.from.x, m.from.y)) {
            const nb = view.board[ny][nx].piece;
            if (nb && nb.owner === side && (VALUE_BOT[nb.type] ?? 0) >= 4) support++;
          }
          if (support > 0) window += 0.2;                                    // 有后援
          if (quietStreak >= 4) window += 0.2;                               // 拖太久也该动了
          if (desperate) window += 0.5;                                      // 残局：再不拼就没了
          ev += window * P.window;
        }

        // 靶子规则：连吃两子以上的子，对面一定会拿炸弹来抓它。
        // 纯算期望"继续吃"永远是正的（吃小子赚、被炸才亏），所以这里不能靠加分，
        // 直接把它继续硬啃暗子的期望压到 0 以下——该收手了。
        const myKillCount = myKills.get(fromKey) || 0;
        const intentionalCmdTrade = piece === '司令' && pEnemyCmd >= 0.7 && myBombs === 0;
        // 人类高级攻防：以小兑炸（小子主动撞出营疑似炸弹，拆弹护大子同时探测顶级大子）
        if (campExitedHunters.has(key) && enemyBombEst >= 0.4 && piece !== '工兵' && piece !== '炸弹' && v >= 2 && v <= 5) {
          const pBombTgt = beliefP.get(key)?.['炸弹'] || 0;
          let threateningMyExposed = false;
          for (const [bk, kills] of myKills) {
            if (kills < 1) continue;
            const [bx, by] = bk.split(',').map(Number);
            const dist = Math.abs(m.to.x - bx) + Math.abs(m.to.y - by);
            const sameRail = isRail(m.to.x, m.to.y) && isRail(bx, by)
              && ((m.to.x === bx && (bx === 0 || bx === 4)) || (m.to.y === by && (by === 1 || by === 5 || by === 6 || by === 10)));
            if (dist <= 2 || sameRail) { threateningMyExposed = true; break; }
          }
          if (threateningMyExposed) {
            // 敌方出营暗子正贴脸/铁路直瞄我方暴露大子：排长/连长果断扑上去拆弹（优先级高于大子单纯躲营，一石二鸟！）
            const bonus = v <= 3 ? 10.5 : (v === 4 ? 7.5 : 3.5);
            ev += bonus;
            isSmallBombIntercept = true;
          } else if (pBombTgt >= 0.25 && v <= 4) {
            // 虽未贴脸大子但高度疑似出营炸弹：排长/连长/营长主动换炸摸底
            ev += (v <= 3 ? 3.2 : 1.8);
            isSmallBombIntercept = true;
          }
        }
        if (!intentionalCmdTrade && !forceCombatNow) {
          // 防御核心：我方已吃子暴露的大子（师长/军长/司令）严禁主动反撞刚从营里调出来抓它的疑似炸弹！
          if (myKillCount >= 1 && v >= 6 && enemyBombEst >= 0.4 && campExitedHunters.has(key) && !isGateDefenseAttack) {
            ev -= 3.8;
          }
          if (myKillCount >= 2 && enemyBombEst >= 0.8 && !piece.match(/^炸弹$/)) {
            ev = Math.min(ev, combatPressure ? Math.max(P.starCap, 0.8) : P.starCap);
          } else if ((myKillCount >= 2 || v >= 8) && enemyBombEst >= 0.5) {
            ev -= myKillCount >= 2 ? 2.5 : 1.2;
          }
        }
      } else if (worlds.length) {
        // 暗子：按采样世界的平均盈亏（这是确定性采样的核心）
        let sum = 0;
        let valid = 0;
        let loses = 0;
        for (const w of worlds) {
          const e = evInWorld(w, m, piece, v, side, true);
          if (e === null) continue;        // 这个世界没给这格分配身份，跳过
          sum += e;
          valid++;
          if (e < 0) loses++;
        }
        ev = valid ? sum / valid : -0.5;
        ev *= f.riskScale;
        // 情报收益：用消耗品探未知格是有价值的
        // 但工兵不在此列——它是挖雷和抄铁路吃旗的关键子，最不该拿去赌
        const cheap = v <= 3 && piece !== '工兵';
        if (cheap && valid > 0 && loses < valid) info = 0.5;
      } else {
        ev = -0.5;   // 采样失败时保守处理
      }
    } else {
      const forward = side === BLACK ? m.to.y - m.from.y : m.from.y - m.to.y;
      // 前进奖励要封顶：铁路一步能走 5 格，不封顶的话"飞子"永远排第一，
      // 反而把真正有用的着法挤下去
      ev = Math.min(Math.max(forward, 0), 2) * 0.2 * f.push;

      // "无效走位"要扣分：往自家半场挪、又不进营、也不卡通道，
      // 等于白送一手（上一局第 12 手军长后退一格就是这么来的）。
      // 但这不能一刀切——**吃过子的子必须允许撤**：连吃几枚之后，
      // 对面一定会调大子或炸弹来抓它，这时候后撤是正确判断，不是浪费。
      const intoCamp = isCamp(m.to.x, m.to.y);
      const towardFlag = flagCell
        && Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y))
         < Math.max(Math.abs(m.from.x - flagCell.x), Math.abs(m.from.y - flagCell.y));
      // 只有家里真的告急时，后退护旗才算有目的；否则后退就是浪费一手
      const reallyThreatened = raiders.size > 0 || lanes.length > 0;
      const myKillsHere = myKills.get(fromKey) || 0;
      // 有"该跑"的理由：自己吃过子（成了靶子）、或附近有已知的大子/炸弹
      let mustWithdraw = myKillsHere >= 1;
      if (!mustWithdraw) {
        for (let ny = Math.max(0, m.from.y - 2); ny <= Math.min(11, m.from.y + 2); ny++) {
          for (let nx = Math.max(0, m.from.x - 2); nx <= Math.min(4, m.from.x + 2); nx++) {
            const nb = view.board[ny][nx].piece;
            if (!nb || nb.owner === side || !nb.type) continue;
            if ((VALUE_BOT[nb.type] ?? 0) >= 7 || nb.type === '炸弹') { mustWithdraw = true; break; }
          }
          if (mustWithdraw) break;
        }
      }
      if (forward < 0 && !intoCamp && !mustWithdraw && !(towardFlag && reallyThreatened)) ev -= 0.25;

      // 行营是**堡垒**：营内的子不能被攻击，还能卡住通道。
      // 大子进营 = 一颗拔不掉的钉子（对手只能用炸弹换），但严禁在己方多个行营间反复倒腾！
      if (intoCamp) {
        const enemyCamp = side === BLACK ? m.to.y >= 6 : m.to.y <= 5;
        if (v >= 6) ev += enemyCamp ? P.campEnemy : P.campOwn;
        else if (v >= 4) ev += enemyCamp ? 0.6 : ((state.moveNo || 0) <= 10 ? 0.25 : 0.05);
        else ev += enemyCamp ? 0.1 : -0.45;

        // 从自家营挪到另一个自家营 = 原地躲猫猫，重罚杜绝绕圈
        if (isCamp(m.from.x, m.from.y) && !enemyCamp) ev -= 1.85;

        // 长时间没有交锋时，"再进自家营"要重扣
        if (quietStreak >= 4 && !enemyCamp) ev -= 0.75;
      }
      // 原来这里有"工兵在铁路上 +0.2"，结果工兵成了全盘最常走子的兵种，满场跑。
      // 取消：工兵的价值在挖雷和残局夺旗，不在跑动本身。

      // 去匠气·营口反威慑：红方刚吃掉我方一子后，我方营内中大子（师/旅/团）主动出营贴近逼迫，
      // 让对手不敢赌是不是炸弹而被迫后撤或交子试探，真炸弹可藏在后手伺机反杀
      if (!intoCamp && isCamp(m.from.x, m.from.y) && lastRedKillCell && v >= 5 && v <= 7) {
        const [rx, ry] = lastRedKillCell.split(',').map(Number);
        const dFrom = Math.abs(m.from.x - rx) + Math.abs(m.from.y - ry);
        const dTo = Math.abs(m.to.x - rx) + Math.abs(m.to.y - ry);
        if (dTo < dFrom) ev += 0.55;
      }

      // ---------- 工兵别乱飞、别落地白送 ----------
      // 非必要绝不乱动工兵（路线太好认），长距离铁路飞行等于举牌告诉对手"我是工兵"。
      if (piece === '工兵') {
        const jump = Math.abs(m.to.x - m.from.x) + Math.abs(m.to.y - m.from.y);
        const enemyHalf = side === BLACK ? m.to.y >= 6 : m.to.y <= 5;
        const knownMineNear = (() => {
          for (let y = 0; y < 12; y++) for (let x = 0; x < 5; x++) {
            const p = view.board[y][x].piece;
            if (p && p.owner !== side && p.type === '地雷' && Math.abs(x - m.to.x) + Math.abs(y - m.to.y) <= 2) return true;
          }
          return false;
        })();
        const enemyFlagKnown = Boolean(enemyFlagCell);
        const readyToTapFlag = Boolean(enemyFlagCell && dist2(m.to, enemyFlagCell) <= 1);
        if ((state.moveNo || 0) <= 20 && !intoCamp && !knownMineNear && !enemyFlagKnown) ev -= 0.85; // 前中盘非必要绝不乱动工兵
        if (jump >= 3 && !knownMineNear && !enemyFlagKnown) ev -= 2.8;
        else if (enemyHalf && !knownMineNear && !enemyFlagKnown) ev -= 1.6;
        if (!intoCamp && !readyToTapFlag) {
          let adjEnemy = 0;
          for (const [nx, ny] of neighbors(m.to.x, m.to.y)) {
            const nb = view.board[ny][nx].piece;
            if (nb && nb.owner !== side) adjEnemy++;
          }
          if (adjEnemy > 0) ev -= 3.2; // 严禁工兵空走停在非行营敌子嘴边白送
        }
      }

      // ---------- 炸弹：没事守家，有事补洞 ----------
      // 注意"有事"包括"某条纵线已经被打通"——那种时候炸弹恰恰该过去的，
      // 不能被"守家"这条无条件扣死（之前就是这么把它焊在家里的）。
      if (piece === '炸弹' && flagCell) {
        const dTo = Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y));
        const dFrom = Math.max(Math.abs(m.from.x - flagCell.x), Math.abs(m.from.y - flagCell.y));
        const holeOpen = lanes.length > 0;
        if (dTo > dFrom && !raiders.size && !holeOpen) ev -= 1.2;
        else if (holeOpen && dTo < dFrom) ev += 0.3;   // 有缺口时反而鼓励往外顶
        // 炸弹不主动走到空地贴脸给敌方中小子（排/连/营/团）白兑
        if (!intoCamp) {
          let adjMidMinor = false;
          for (const [nx, ny] of neighbors(m.to.x, m.to.y)) {
            const ep = view.board[ny]?.[nx]?.piece;
            if (!ep || ep.owner === side) continue;
            const ek = `${nx},${ny}`;
            const bk = belief.get(ek);
            const estV = ep.type ? (VALUE_BOT[ep.type] ?? 2) : Math.max(bk?.min || 0, beliefValueAt(ek));
            if (estV > 0 && estV <= 5.5) { adjMidMinor = true; break; }
          }
          if (adjMidMinor && dTo > 1) ev -= 1.9;
        }
      }

      // 辅助：检查两格是否在畅通的直线铁路上（中间无任何棋子阻挡，且可忽略起点自身）
      const railLineClear = (x1, y1, x2, y2, ignoreFrom = true) => {
        if (!isRail(x1, y1) || !isRail(x2, y2)) return false;
        if (x1 !== x2 && y1 !== y2) return false;
        if (x1 === x2 && y1 === y2) return false;
        if (x1 === x2) {
          // 只有 x=0 和 x=4 有纵贯铁路；中路 x=2 仅在 y=5..6 连通
          if (x1 !== 0 && x1 !== 4 && !(x1 === 2 && Math.min(y1, y2) === 5 && Math.max(y1, y2) === 6)) return false;
          const step = y2 > y1 ? 1 : -1;
          for (let y = y1 + step; y !== y2; y += step) {
            if (!isRail(x1, y)) return false;
            if (ignoreFrom && x1 === m.from.x && y === m.from.y) continue;
            if (view.board[y][x1].piece) return false;
          }
          return true;
        } else {
          // 横向铁路仅存在于 y=1, 5, 6, 10
          if (y1 !== 1 && y1 !== 5 && y1 !== 6 && y1 !== 10) return false;
          const step = x2 > x1 ? 1 : -1;
          for (let x = x1 + step; x !== x2; x += step) {
            if (!isRail(x, y1)) return false;
            if (ignoreFrom && x === m.from.x && y1 === m.from.y) continue;
            if (view.board[y1][x].piece) return false;
          }
          return true;
        }
      };

      // ---------- 大子（司令/军长 及 所有已吃子暴露的师长/旅长）防铁路被炸 + 暴露大子守营防炸 ----------
      // 仅在“铁路真实畅通无阻挡”且“敌方是明炸/出营猎杀者/高概率炸弹”时才触发避炮！
      const isProtectedMajor = piece === '司令' || piece === '军长' || (myKillsHere >= 1 && v >= 6);
      if (isProtectedMajor && enemyBombEst >= 0.4) {
        const oppFrontY = side === BLACK ? 6 : 5;
        const exposedMajor = myKillsHere >= 1;
        const hasRailThreatAt = (tx, ty) => {
          if (!isRail(tx, ty) || isCamp(tx, ty)) return false;
          for (let y = 0; y < 12; y++) {
            for (let x = 0; x < 5; x++) {
              const ep = view.board[y][x].piece;
              if (!ep || ep.owner === side || !isRail(x, y)) continue;
              const ek = `${x},${y}`;
              if (ep.type && ep.type !== '炸弹') continue;
              if (!ep.type && enemyOriginRow.get(ek) === oppFrontY) continue;
              const isHunter = campExitedHunters.has(ek);
              const pBomb = ep.type === '炸弹' ? 1 : (beliefP.get(ek)?.['炸弹'] || 0);
              if (!isHunter && pBomb < (exposedMajor ? 0.18 : 0.32)) continue;
              if (railLineClear(x, y, tx, ty, true)) return isHunter ? 2 : 1;
            }
          }
          return 0;
        };
        const toExposed = !intoCamp ? hasRailThreatAt(m.to.x, m.to.y) : 0;
        const fromExposed = hasRailThreatAt(m.from.x, m.from.y);
        if (toExposed) ev -= exposedMajor ? (toExposed >= 2 ? 4.2 : 3.2) : 1.8;
        else if (fromExposed) ev += intoCamp ? (fromExposed >= 2 ? 8.6 : 2.2) : (fromExposed >= 2 ? 3.8 : 1.2);

        // 已吃子暴露的司令/军长正待在安全行营里时，若周围 1~2 格有敌方非前排暗子/疑似炸弹盯梢，严禁主动走出营外空地送炸
        if (exposedMajor && isCamp(m.from.x, m.from.y) && !intoCamp && !target) {
          let bombStalker = false;
          for (let y = Math.max(0, m.to.y - 2); y <= Math.min(11, m.to.y + 2) && !bombStalker; y++) {
            for (let x = Math.max(0, m.to.x - 2); x <= Math.min(4, m.to.x + 2); x++) {
              const ep = view.board[y][x].piece;
              if (!ep || ep.owner === side) continue;
              const ek = `${x},${y}`;
              if (ep.type === '炸弹') { bombStalker = true; break; }
              if (!ep.type && enemyOriginRow.get(ek) !== oppFrontY && (beliefP.get(ek)?.['炸弹'] || 0) >= 0.16) {
                bombStalker = true; break;
              }
            }
          }
          if (bombStalker) ev -= 2.4;
        }
      }

      // ---------- 敌方连吃大子铁路射程避险（防排队送工兵/旅长白吃） ----------
      if (!target && !intoCamp && piece !== '炸弹' && (piece === '工兵' || v <= 7)) {
        let railKillerThreat = 0;
        for (let y = 0; y < 12; y++) {
          for (let x = 0; x < 5; x++) {
            const ep = view.board[y][x].piece;
            if (!ep || ep.owner === side || !isRail(x, y)) continue;
            const ek = `${x},${y}`;
            const bk = belief.get(ek);
            const estEnemyRank = ep.type ? (VALUE_BOT[ep.type] ?? 0) : Math.max(bk?.min || 0, (bk?.kills || 0) >= 2 ? 7 : ((bk?.kills || 0) >= 1 ? 6 : 0));
            if (estEnemyRank < 6) continue;
            if (piece !== '工兵' && v > estEnemyRank) continue;
            if (railLineClear(x, y, m.to.x, m.to.y, true)) {
              railKillerThreat = Math.max(railKillerThreat, piece === '工兵' ? 4.2 : (v >= 5 ? 3.2 : 2.2));
            }
          }
        }
        if (railKillerThreat > 0) ev -= railKillerThreat;
      }

      // ---------- 炸弹拦截歼灭突入的敌大子 ----------
      if (piece === '炸弹') {
        let invadingMajor = null;
        for (let y = 0; y < 12; y++) {
          for (let x = 0; x < 5; x++) {
            const ep = view.board[y][x].piece;
            if (ep && ep.owner !== side && (ep.type === '司令' || ep.type === '军长' || ep.type === '师长')) {
              const inMyHalf = side === BLACK ? y <= 6 : y >= 5;
              if (inMyHalf) { invadingMajor = { x, y, type: ep.type }; break; }
            }
          }
          if (invadingMajor) break;
        }
        if (invadingMajor) {
          if (m.to.x === invadingMajor.x && m.to.y === invadingMajor.y) {
            ev += 12.0; // 炸弹炸死敌核心大子，最高优先度！
          } else {
            const dTo = Math.max(Math.abs(m.to.x - invadingMajor.x), Math.abs(m.to.y - invadingMajor.y));
            const dFrom = Math.max(Math.abs(m.from.x - invadingMajor.x), Math.abs(m.from.y - invadingMajor.y));
            if (dTo < dFrom) ev += 4.5;
            else if (dTo > dFrom && !target) ev -= 6.0; // 严禁在敌后闲逛！
          }
        }
      }

      // ---------- 炸弹不能停在敌人嘴边 ----------
      // 炸弹贴着敌子，对方会立刻用最便宜的子来换它（上一局第 24 手就是这么死的：
      // 炸弹挪到排长旁边，对方一排长换掉一个炸弹）。
      // 只有当旁边那枚"可能很大"（值得换）时才允许贴身。
      if (piece === '炸弹' && !target) {
        let exposure = 0;
        for (const [nx, ny] of neighbors(m.to.x, m.to.y)) {
          const nb = view.board[ny][nx].piece;
          if (!nb || nb.owner === side) continue;
          const d = beliefP.get(`${nx},${ny}`);
          const bigP = d ? ((d['司令'] || 0) + (d['军长'] || 0) + (d['师长'] || 0)) : 0;
          const bk = belief.get(`${nx},${ny}`);
          // 依据有两种：概率够高，或者它吃过我的子（吃过东西的一定不小）
          const justified = bigP >= 0.3 || (bk && bk.kills >= 1) || (bk && bk.min >= 6);
          if (justified) continue;        // 有依据 → 贴着才有意义
          exposure++;
        }
        if (exposure && !desperate) ev -= 1.1 * Math.min(exposure, 2);
      }
    }

    // ---------- 大本营坐牢惩罚（进得去出不来） ----------
    // 除非目标明确是敌方军旗，否则把活子开进大本营（尤其是已知是假大本营或空大本营）等价于永久失去这枚棋子！
    if (isHQ(m.to.x, m.to.y) && seenType !== '军旗') {
      const isOwnHq = side === BLACK ? m.to.y === 0 : m.to.y === 11;
      const isKnownFakeEnemyHq = Boolean(
        !isOwnHq && enemyFlagCell && (enemyFlagCell.x !== m.to.x || enemyFlagCell.y !== m.to.y)
      );
      if (isOwnHq) {
        ev -= v + 4.0;
      } else if (isKnownFakeEnemyHq) {
        ev -= v + 3.0; // 明知真旗在另一座大本营，绝不派大子进假大本营坐牢换小兵
      } else if (!target) {
        ev -= v + 5.0; // 严禁主动走入空大本营把自己锁死
      }
    }

    // ---------- 禁钻敌方底线死角 (0,11)/(4,11) 或 (0,0)/(4,0) ----------
    // 底线两角不在铁路上且唯一出口通回铁路，大子空走进角落会被铁路避炮焊死蹲几十手！
    {
      const enemyCornerY = side === BLACK ? 11 : 0;
      const toEnemyCorner = m.to.y === enemyCornerY && (m.to.x === 0 || m.to.x === 4);
      const fromEnemyCorner = m.from.y === enemyCornerY && (m.from.x === 0 || m.from.x === 4);
      if (toEnemyCorner && !target) {
        ev -= 4.5;
      } else if (fromEnemyCorner && !isHQ(m.to.x, m.to.y)) {
        ev += 1.2; // 鼓励从死角撤回铁路主战场
      }
    }

    // ---------- 旗门守卫禁主动离岗让空门 ----------
    // 当敌方有子逼近我方旗区（距离旗 <= 2）时，站在正旗门 (flagX, 1/10) 的守卫严禁空走离开或低胜率盲撞把旗门腾成空门！
    if (flagCell) {
      const gateY = side === BLACK ? 1 : 10;
      if (m.from.x === flagCell.x && m.from.y === gateY) {
        let enemyNearFlag = false;
        for (let y = 0; y < 12 && !enemyNearFlag; y++) {
          for (let x = 0; x < 5; x++) {
            const ep = view.board[y][x].piece;
            if (ep && ep.owner !== side && dist2({ x, y }, flagCell) <= 2) {
              enemyNearFlag = true;
              break;
            }
          }
        }
        if (enemyNearFlag) {
          const safeKill = Boolean(target && (piece === '炸弹' || (attackWinP !== null && attackWinP >= 0.72)));
          if (!safeKill) ev -= 5.5;
        }
      }
    }

    // ---------- 心理战：藏龙术（大子装小子，隐忍伏击） ----------
    if ((piece === '司令' || piece === '军长') && state.moveNo <= 16) {
      if (!isRail(m.from.x, m.from.y) && !isRail(m.to.x, m.to.y) && isCamp(m.to.x, m.to.y)) {
        ev += 1.2; // 藏龙伏虎，避免开局走铁路被玩家识破大子行踪！
      }
    }

    // ---------- 兵种协同：工兵 + 大子拆雷突击小队 ----------
    // 1. 工兵排雷时，后方有己方大子提供火力护卫
    if (piece === '工兵' && target) {
      const isNearEnemyBase = side === BLACK ? m.to.y >= 8 : m.to.y <= 3;
      if (isNearEnemyBase) {
        let heavyNear = false;
        for (let y = 0; y < 12; y++) {
          for (let x = 0; x < 5; x++) {
            const p = view.board[y][x].piece;
            if (p && p.owner === side && (p.type === '司令' || p.type === '军长' || p.type === '师长')) {
              if (Math.max(Math.abs(x - m.to.x), Math.abs(y - m.to.y)) <= 2) {
                heavyNear = true;
                break;
              }
            }
          }
          if (heavyNear) break;
        }
        if (heavyNear) ev += 2.0; // 大子在侧掩护，工兵放心破雷！
      }
    }
    // 2. 大子跟进掩护工兵
    if ((piece === '司令' || piece === '军长' || piece === '师长') && !target) {
      let engineerInFront = null;
      for (let y = 0; y < 12; y++) {
        for (let x = 0; x < 5; x++) {
          const p = view.board[y][x].piece;
          if (p && p.owner === side && p.type === '工兵') {
            const forward = side === BLACK ? p.y >= 7 : p.y <= 4;
            if (forward) { engineerInFront = { x, y }; break; }
          }
        }
        if (engineerInFront) break;
      }
      if (engineerInFront) {
        const dToEng = Math.max(Math.abs(m.to.x - engineerInFront.x), Math.abs(m.to.y - engineerInFront.y));
        const dFromEng = Math.max(Math.abs(m.from.x - engineerInFront.x), Math.abs(m.from.y - engineerInFront.y));
        if (dToEng < dFromEng && dToEng >= 1 && dToEng <= 2) {
          ev += 1.8; // 大子火速跟进，形成拆雷突击梯队！
        }
      }
    }

    // ---------- 兵种协同：炸弹 + 护卫挡拆掩护 ----------
    if (piece === '炸弹' && !target) {
      let friendlyEscort = false;
      for (const [nx, ny] of neighbors(m.to.x, m.to.y)) {
        const nb = view.board[ny][nx].piece;
        if (nb && nb.owner === side && (nb.type === '连长' || nb.type === '排长' || nb.type === '工兵')) {
          friendlyEscort = true;
          break;
        }
      }
      if (friendlyEscort) ev += 1.2; // 旁边有友军连排挡拆，炸弹受保护！
    }

    // 高危格
    const heat = memory.danger.get(key) || 0;
    if (heat) { ev -= 1.2 * Math.min(heat, 3) * f.riskScale; danger = true; }

    // ---------- 工兵的三个用途：挖雷 / 夺旗 / 换炸弹。其他情况尽量别送 ----------
    // 注意：**不要在这里重复加分**。attackEV 已经按"同归于尽换到那枚值多少"
    // 算过账了（换炸弹 = +4-1，挖雷 = +3），这里再补一笔就会把 24% 的炸弹
    // 认成"稳赚"，于是拿工兵去撞一个排长（上一局第 22 手就是这么发生的）。
    if (piece === '工兵' && target) {
      const d = beliefP.get(key);
      const pMine = d ? (d['地雷'] || 0) : 0;
      const pBomb = d ? (d['炸弹'] || 0) : 0;
      const enemyBack = side === BLACK ? m.to.y >= 10 : m.to.y <= 1;
      const jump = Math.abs(m.to.x - m.from.x) + Math.abs(m.to.y - m.from.y);
      if (seenType === '地雷' || pMine >= 0.35) {
        ev += 0.4;                                    // ① 挖雷：identity 明确，稍微加点
      } else if (pBomb >= 0.3) {
        ev += 0.3;                                    // ② 换炸弹：概率够高才去，且别重复计价值
      } else if (enemyBack) {
        ev += 0.4;                                    // 后场试探：大概率是雷
      } else {
        ev -= 1.0;                                    // 其他地方别拿工兵赌
        if (!seenType) {
          const b = belief.get(key);
          if (b && b.kills >= 1) ev -= 1.2;
        }
      }
      // 孤军长飞挖雷防白送：非残局且敌旗未亮时，若目标格旁有敌子守卫且周围无己方中大子接应，别孤身长飞送掉宝贵工兵
      if (enemyBack && !enemyFlagCell && !allOutEndgame && jump >= 4 && seenType !== '军旗') {
        let enemyGuard = false;
        for (const [nx, ny] of neighbors(m.to.x, m.to.y)) {
          const nb = view.board[ny][nx].piece;
          if (nb && nb.owner !== side) { enemyGuard = true; break; }
        }
        let hasFollowup = false;
        for (let y = 0; y < 12 && !hasFollowup; y++) {
          for (let x = 0; x < 5; x++) {
            const fp = view.board[y][x].piece;
            if (fp && fp.owner === side && (VALUE_BOT[fp.type] ?? 0) >= 4 && dist2({ x, y }, m.to) <= 4) {
              hasFollowup = true;
              break;
            }
          }
        }
        if (enemyGuard && !hasFollowup) ev -= 2.2;
      }
    }

    // 已经被证明是"猎手"的格子（吃过我 2 枚以上）——普通子主动撞它要重罚
    // 但**炸弹例外**：吃过东西的格子恰恰是炸弹最该换的目标，
    // 这条以前不分兵种一律扣 2.2，结果炸弹也在躲猎手，两个炸弹整局没事干。
    if (target && !seenType) {
      const b = belief.get(key);
      if (b && b.kills >= 2 && b.min >= v) {
        if (piece === '炸弹') ev += 1.2;     // 换掉一个吃过 2 枚的大子，正是它的活
        else ev -= 2.2;
      } else if (b && b.kills >= 1 && piece === '炸弹') {
        ev += 0.6;                            // 吃过 1 枚的也值得炸
      }
    }

    // 探雷：非工兵别去撞对方后两排的暗子（那里大概率是地雷）
    // 这里不是"扣几分"的问题——司令吃雷是整盘最亏的一手，必须做成硬上限，
    // 否则只要别的着法都平，它就会算成"期望为正"然后送掉司令。
    if (piece !== '工兵' && target && !seenType) {
      const enemyBack = side === BLACK ? m.to.y >= 10 : m.to.y <= 1;
      if (enemyBack) {
        if (forceCombatNow) {
          ev -= v >= 8 ? 2.5 : (v >= 6 ? 1.5 : 0.4);
        } else {
          if (v >= 8) ev = Math.min(ev, -8);        // 司令/军长：绝对不许盲撞后两排
          else if (v >= 6) ev = Math.min(ev, -3);   // 师长/旅长：也不许
          else ev -= 0.8;
        }
      } else if (!forceCombatNow && !enemyFlagCell && state.moveNo <= 10 && enemyBombEst >= 0.8 && !movedCells.has(key)) {
        // 开局防二排暗弹（全员通用军棋铁律）：炸弹不能放第一排，二排未动暗子是全盘炸弹密度最高区
        const enemySecondRow = side === BLACK ? m.to.y === 7 : m.to.y === 4;
        if (enemySecondRow) {
          if (piece === '司令') ev = Math.min(ev, -6.5);
          else if (piece === '军长') ev -= 4.0;
        }
      }
    }

    // 一层威胁检查：把贵重子送到"已知强敌"的可达范围里
    if (v >= 6 && !danger) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = m.to.x + dx, ny = m.to.y + dy;
        if (nx < 0 || nx > 4 || ny < 0 || ny > 11) continue;
        const nb = view.board[ny][nx].piece;
        if (!nb || nb.owner === side) continue;
        const b = belief.get(`${nx},${ny}`);
        if (b && b.min > v) { ev -= 0.9; break; }
      }
    }

    // 收窄版暴露检查：别把子停在"吃过我的猎手"嘴边上
    // 吃过 1 枚：轻扣（提醒）；吃过 2 枚以上：重扣（这已经是明确威胁，不能再往旁边站）
    if (piece !== '炸弹') {
      let killers = 0;
      let maxKills = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const x = m.to.x + dx, y = m.to.y + dy;
        if (x < 0 || x > 4 || y < 0 || y > 11) continue;
        const nb = view.board[y][x].piece;
        if (!nb || nb.owner === side) continue;
        const b = belief.get(`${x},${y}`);
        if (b && b.kills >= 1) { killers++; maxKills = Math.max(maxKills, b.kills); }
      }
      if (killers) {
        const base = (v >= 6 ? 1.0 : 0.6) * (maxKills >= 2 ? 1.6 : 1);
        ev -= base * Math.min(killers, 2);
      }
    }

    // 补位：旗前空了、而且对面已经压过来，就鼓励有子回去站
    if (flagCell && !target && pressure > 0) {
      const frontY = flagCell.y + (side === BLACK ? 1 : -1);
      const front = view.board[frontY]?.[flagCell.x]?.piece;
      if (!front && m.to.x === flagCell.x && m.to.y === frontY) ev += 1.0;
    }

    // ---------- 家门被闯：对方子已经站到我方后两排 ----------
    if (intruders.size) {
      if (target && intruders.has(key)) ev += 3.0;          // 直接吃掉入侵者
      if (flagCell) {
        const dFl = Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y));
        if (dFl <= 1) ev += 2.5;                            // 堵到旗门口
        else if (!target && dFl >= 4) ev -= 1.5;            // 家里进人了还跑远处
      }
    }
 
    // ---------- 任务制：司令/军长 「主攻 → 保存」 ----------
    // 一个子要有"干完没有"的概念：吃过 2 枚就算任务完成，之后转"保存"——
    // 不再主动啃暗子，而且允许撤退。以前只有"连吃 2 枚扣进攻分"，
    // 没有"完成任务"这个状态，所以它永远在同一个循环里（吃完还被炸弹换掉）。
    if (v >= 8) {
      const myKillsHere = myKills.get(fromKey) || 0;
      const mission = myKillsHere >= 1 ? 'save' : 'attack';
      const fwd = side === BLACK ? (m.to.y - m.from.y) : (m.from.y - m.to.y);
      if (mission === 'save' && !allOutEndgame && !combatPressure && !forceCombatNow) {
        if (target) ev = Math.min(ev, 0);      // 任务完成，不再主动啃子
        if (fwd < 0) ev += 0.45;               // 往后撤是正事
        else if (fwd > 0) ev -= 0.25;          // 还往前冲就是送
      } else {
        if (target) ev += 0.25;                // 主攻期 / 残局 / 催战期：该出手
        else if (fwd > 0) ev += 0.15;
      }
    }

    // ---------- 大子闲置：司令/军长太久没动，就推它一把 ----------
    // 以前是"闲置 ≥6 手给 +1.6"一次性奖励，结果被别的着法（师长吃子 +4）轻松盖过，
    // 它就一直闲着。改成**随闲置时间递增**，越久越该动。
    // 但只奖励"有目的"的移动：进攻、进营、或朝目标靠近；
    // 单纯往前挪一格不算——那会变成"为了动而动"，来回空走（之前就是这么空走司令的）。
    if (v >= 8 && !danger && !intruders.size) {
      const idle = myMoveCount - (myLastAct.get(fromKey) || 0);
      const purposeful = target
        || isCamp(m.to.x, m.to.y)
        || (goal && dist2(m.to, goal) < dist2(m.from, goal));
      if (idle >= 4 && purposeful) ev += (v >= 8 ? 0.45 : 0.3) * Math.min(idle - 3, 8);
    }

    // ---------- 大子前压：开局阶段把司令/军长送到能试探的位置 ----------
    // （人类打暗棋就是这么打的：大子早压上去，试探命中率高，只有炸弹能换掉它）
    if (v >= 7 && state.moveNo <= 16 && !target) {
      const step = side === BLACK ? (m.to.y - m.from.y) : (m.from.y - m.to.y);
      if (step > 0) ev += 0.45 * Math.min(step, 2);
    }

    // ---------- 纵线缺口：对方已经打通的那条路，得有人过去补 ----------
    if (lanes.length) {
      const laneX = lanes[0].x;
      const toLane = Math.abs(m.to.x - laneX);
      const fromLane = Math.abs(m.from.x - laneX);
      const valuable = v >= 4 || piece === '炸弹';         // 中坚以上才值得调过去
      if (!target && valuable && toLane < fromLane) {
        ev += (piece === '炸弹' ? 1.8 : 0.9) * (fromLane - toLane) * (1 + Math.min(lanes[0].severity, 4) * 0.15);
      }
      // 大子明明能补缺口，却在另一侧晃 → 扣分
      if (!target && valuable && toLane >= 3 && nearestToFlag >= 4 && lanes[0].severity >= 6) ev -= 0.6;
    }

    // ---------- 防守模式：有人已经杀到旗门口，先保命再进攻 ----------
    if (flagCell && raiders.size) {
      const dToFlag = Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y));
      // ① 回防到旗边（八邻）——但只有"真挡在来袭者和旗之间"才算挡
      //    （以前只要贴着旗就加分，结果它在旗边两格之间来回晃）
      if (dToFlag <= 1) {
        let blocks = false;
        for (const rk of raiders) {
          const [rx, ry] = rk.split(',').map(Number);
          const dRaidToFlag = Math.max(Math.abs(rx - flagCell.x), Math.abs(ry - flagCell.y));
          const dRaidToCell = Math.max(Math.abs(rx - m.to.x), Math.abs(ry - m.to.y));
          if (dRaidToCell < dRaidToFlag) { blocks = true; break; }
        }
        ev += blocks ? 1.6 : 0.3;
      }
      // ② 直接吃掉来袭者：最优先；用炸弹是"确定换掉"，再加一点
      if (target && raiders.has(key)) {
        ev += 2.0;
        if (piece === '炸弹') ev += 1.0;
      }
      // ③ 兵临城下还跑远处晃：扣分
      if (nearestToFlag <= 2 && dToFlag >= 5 && !target) ev -= 0.8;
      // ④ 我方的旗要是已经被亮出来，对方找旗更准，防守再加重
      if (view.flagRevealed?.[side] && dToFlag <= 1) ev += 0.6;
      // ⑤ 关键：既然一次走不到旗边，那就"靠近旗"本身有价值——否则它永远赶不回来
      // 但这条对炸弹要让位：如果某条纵线已经被打通，炸弹该去堵那条线，
      // 而不是缩回旗边（之前两条规则打架，结果炸弹一直待在家）。
      if (!target) {
        const gapOpen = lanes.length > 0;
        const dFromFlag = Math.max(Math.abs(m.from.x - flagCell.x), Math.abs(m.from.y - flagCell.y));
        if (dFromFlag <= 6 && dToFlag < dFromFlag) {
          if (piece === '炸弹' && gapOpen) ev += 0.15;      // 缺口开着时，别把炸弹往回拉
          else ev += 0.7 * (dFromFlag - dToFlag);
        }
        // ⑥ 真实护门几何：直接抢占门前空位阻拦、或占领能一步拦截来袭者与护卫门洞的强点（尤其是行营）
        if (flagNeighbors.includes(key)) {
          ev += 3.2;
        }
        if (v >= 6 || piece === '炸弹') {
          const adjTo = neighbors(m.to.x, m.to.y);
          const canHitRaiderNext = adjTo.some(([nx, ny]) => raiders.has(`${nx},${ny}`));
          const guardsGateNext = adjTo.some(([nx, ny]) => flagNeighbors.includes(`${nx},${ny}`));
          const inCamp = isCamp(m.to.x, m.to.y);
          if (canHitRaiderNext) ev += inCamp ? 3.5 : 2.2;
          if (guardsGateNext) ev += inCamp ? 2.5 : 1.5;
        }
      }
    }
    // "红人"风险：连吃多子 / 大子，对方一定会调炸弹或大子来换它
    // （这不需要它知道对手用什么撞的——只要它连吃，就一定会被针对）
    const kills = myKills.get(fromKey) || 0;
    const isStar = kills >= 2 || v >= 8;
    if (isStar && enemyBombEst >= 0.5) {
      const countAdjUnknown = (cx, cy) => {
        let n = 0;
        for (const [nx, ny] of neighbors(cx, cy)) {
          const nb = view.board[ny][nx].piece;
          if (nb && nb.owner !== side && !nb.type) n++;
        }
        return n;
      };
      const adjTo = countAdjUnknown(m.to.x, m.to.y);
      if (adjTo) ev -= 0.7 * Math.min(adjTo, 2);   // 贴着暗子站 = 招炸弹

      // 关键补丁：**跑**也要有奖励。
      // 以前只惩罚"移到危险格"，不惩罚"待在危险格"，于是它连吃了子还不撤，
      // 反而去挪一个排长——对手下一步一定会拿炸弹/大子来换它。
      const adjFrom = countAdjUnknown(m.from.x, m.from.y);
      if (adjFrom > 0 && adjTo < adjFrom) ev += 0.9 * (adjFrom - adjTo);
      // 边撤边往自己半场退一点，更安全
      const backStep = side === BLACK ? (m.to.y - m.from.y) : (m.from.y - m.to.y);
      if (adjFrom > 0 && backStep < 0 && !target) ev += 0.35;
    }

    // 守旗：军旗边上的子有"挡住对方"的价值。
    // 只有敌方真正杀入旗区周边 2 格以内（严重威胁）时，守卫私自逃跑才给 -18 分重罚；
    // 绝不因为敌方仅在 y=4~5 前线就把被炸弹架在铁路炮口上的大子按死在原地等炸！
    if (isGuard(m.from.x, m.from.y) && !isGuard(m.to.x, m.to.y) && !attacksCloseThreat) {
      const evadeIntoNearFlagCamp = Boolean(flagCell && isCamp(m.to.x, m.to.y) && Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y)) <= 2);
      const hasCloseThreat = Boolean(flagCell && Array.from(raiders).some(k => {
        const [rx, ry] = k.split(',').map(Number);
        return Math.max(Math.abs(rx - flagCell.x), Math.abs(ry - flagCell.y)) <= 2;
      }));
      if (hasCloseThreat) {
        ev -= 18.0; // 绝对禁止在大营受贴脸威胁时开门逃跑！
      } else if (!evadeIntoNearFlagCamp) {
        const lastMobileGuard = mobileGuardCount <= 1;
        const base = pressure > 0 ? 1.2 + Math.min(2, pressure * 0.4) : 0.5;
        ev -= base * (lastMobileGuard ? 2.2 : 1);
      }
    }

    // ---------- 基地生死存亡防守：敌军逼近大本营 2 步以内 ----------
    if (flagCell) {
      if (isGateDefenseAttack) {
        ev += 24.0; // 敌人已贴住旗门一步夺旗，压过一切防诱饵与保子限制强制清门！
      }
      let closeThreat = null;
      let minThreatDist = 99;
      for (const k of raiders) {
        const [rx, ry] = k.split(',').map(Number);
        const d = Math.max(Math.abs(rx - flagCell.x), Math.abs(ry - flagCell.y));
        if (d <= 2 && d < minThreatDist) {
          minThreatDist = d;
          closeThreat = { x: rx, y: ry };
        }
      }
      if (closeThreat) {
        // 1. 如果该动作直接攻击这个威胁大本营的入侵者！
        if (m.to.x === closeThreat.x && m.to.y === closeThreat.y) {
          ev += 8.0; // 歼灭入侵者，拯救大本营！
        }
        // 2. 如果自身是大子（军长、司令、炸弹、师长），向大本营方向回防增援
        const dToFlag = Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y));
        const dFromFlag = Math.max(Math.abs(m.from.x - flagCell.x), Math.abs(m.from.y - flagCell.y));
        if ((v >= 6 || piece === '炸弹') && dToFlag < dFromFlag) {
          ev += 5.0; // 主力军长/炸弹火速回防救大本营！
        }
        // 3. 此时若还跑向敌方半场（dToFlag > dFromFlag），扣 6 分！
        if (dToFlag > dFromFlag && !attacksCloseThreat) {
          ev -= 6.0; // 家都要被偷了，禁止去敌阵闲逛！
        }
      }
    }

    // ---------- 主动堵路：旗区告急时，走过去站在旗边上 ----------
    // 以前只有"别把守卫调走"这条处罚，没有"主动补位"的奖励，
    // 于是旗被威胁时它宁可让师长在右边闲着，也不过去把路堵上。
    if (flagCell && !target && isGuard(m.to.x, m.to.y)) {
      const threat = raiders.size > 0 || lanes.length > 0 || view.flagRevealed?.[side];
      if (threat && !isGuard(m.from.x, m.from.y)) {
        // 堵路的紧迫度是动态的：
        //   · 纵线缺口越大（对方压得越近、我方越空）越急
        //   · 自己子越少越急（残局里一个子就是一条命）
        //   · 我方旗已经被亮出来（对方直奔旗）最急
        let urge = 1;
        if (lanes.length) urge += Math.min(1.2, lanes[0].severity * 0.15);
        if (myPieces <= 6) urge += 0.9;
        else if (myPieces <= 10) urge += 0.5;
        if (view.flagRevealed?.[side]) urge += 0.5;
        if (raiders.size) urge += 0.3;
        // 越大的子堵得越死；小子堵上去等于白送
        const base = v >= 6 ? 1.0 : (v >= 4 ? 0.7 : 0.3);
        ev += base * urge;
        // 堵在"来袭方向"那一侧额外加分
        if (raiders.size) {
          let nearestRaider = null;
          for (const k of raiders) {
            const [rx, ry] = k.split(',').map(Number);
            if (!nearestRaider || Math.abs(rx - flagCell.x) + Math.abs(ry - flagCell.y)
                < Math.abs(nearestRaider.x - flagCell.x) + Math.abs(nearestRaider.y - flagCell.y)) nearestRaider = { x: rx, y: ry };
          }
          if (nearestRaider) {
            const dToRaider = Math.max(Math.abs(m.to.x - nearestRaider.x), Math.abs(m.to.y - nearestRaider.y));
            const dFromRaider = Math.max(Math.abs(m.from.x - nearestRaider.x), Math.abs(m.from.y - nearestRaider.y));
            if (dToRaider < dFromRaider) ev += 0.3;
          }
        }
      } else if (threat && !target) {
        // 还差两三步才能到旗边的子：朝旗方向靠近的过程也要给分，
        // 否则它永远只会在"最后一步"才想起来补位（等着等着旗就没了）。
        let urge = 1;
        if (lanes.length) urge += Math.min(1.2, lanes[0].severity * 0.15);
        if (myPieces <= 6) urge += 0.9;
        else if (myPieces <= 10) urge += 0.5;
        if (view.flagRevealed?.[side]) urge += 0.5;
        const dTo = Math.max(Math.abs(m.to.x - flagCell.x), Math.abs(m.to.y - flagCell.y));
        const dFrom = Math.max(Math.abs(m.from.x - flagCell.x), Math.abs(m.from.y - flagCell.y));
        if (dTo < dFrom && dTo <= 3) ev += 0.35 * urge * (v >= 6 ? 1 : 0.6);
      }
    }

    // 残局防敌方工兵沿铁路飞插己方空门（修复71手局第70手连长跑敌后撞雷放空门被红工兵夺旗的盲区）
    if (flagCell && myPieces <= 7) {
      const gateY = side === BLACK ? 1 : 10;
      const gatePiece = view.board[gateY]?.[flagCell.x]?.piece;
      const gateEmpty = !gatePiece;
      const enemyEngLeft = Math.max(0, (view.enemyUnknown?.['工兵'] || 0) - (enemyDeadP['工兵'] || 0))
        + (state.board ? state.board.flat().filter((p) => p && p.owner !== side && p.revealed && p.type === '工兵').length : 0);
      if ((gateEmpty || view.flagRevealed?.[side]) && enemyEngLeft > 0.35) {
        const flagUrgency = Math.max(0.8, Math.min(1.25, Number(playerProfile?.aiStyleTune?.flagUrgency) || 1));
        if (m.to.x === flagCell.x && m.to.y === gateY && !target) {
          ev += 4.6 * flagUrgency; // 火速封死旗门，不给敌方工兵铁路飞插机会
        } else if (myPieces <= 4 && !target && !isGuard(m.to.x, m.to.y)) {
          const inEnemyBack = side === BLACK ? m.to.y >= 9 : m.to.y <= 2;
          if (inEnemyBack) ev -= 4.5 * flagUrgency; // 家门洞开且只剩最后几子时，禁止孤军跑去敌后撞雷
        } else if (myPieces <= 4 && target && (side === BLACK ? m.to.y >= 10 : m.to.y <= 1) && piece !== '工兵' && !enemyFlagCell) {
          ev -= 5.2 * flagUrgency; // 家门洞开且对面有工兵时，残局非工兵禁止盲撞敌方底线雷阵
        }
      }
    }

    // 信息代价：只有"这枚子从没动过、又待在后两排"时，动它才等于告诉对手"这不是雷"
    // 动过一次之后信息已经泄露，再走不重复扣分
    if (m.from.y <= 1 && !myMovedCells.has(fromKey)) ev -= 0.3 * infoScale;

    // 折返惩罚：这一手正好是上一手的反向（同一枚子走回去），基本等于空过一回合
    const prev = lastMoves[lastMoves.length - 1];
    if (prev && prev.piece === piece
        && prev.from.x === m.to.x && prev.from.y === m.to.y
        && prev.to.x === m.from.x && prev.to.y === m.from.y) {
      ev -= allOutEndgame ? 3.5 : 1.2;
    }
    // 来回磨蹭：结合 lastMoves 与 state.log 最近 6 手己方空走，彻底封杀同一棋子在己方行营间绕圈
    if (lastMoves.length >= 2) {
      const recent = new Set();
      for (const x of lastMoves.slice(-5)) {
        recent.add(`${x.to.x},${x.to.y}`);
        recent.add(`${x.from.x},${x.from.y}`);
      }
      if (recent.has(key)) {
        ev -= allOutEndgame ? 3.5 : 1.8;
        if (allOutEndgame && !target && piece === '炸弹') ev -= 2.5;
      }
    }
    if (!target && state.log && state.log.length) {
      const inOwnHalf = side === BLACK ? m.to.y <= 5 : m.to.y >= 6;
      if (inOwnHalf) {
        let samePieceEmptyWalks = 0;
        let trackX = m.from.x, trackY = m.from.y;
        let visitedTargetBefore = false;
        let ownSeen = 0;
        for (let li = state.log.length - 1; li >= 0 && ownSeen < 12; li--) {
          const e = state.log[li];
          if (!e || e.by !== side) continue;
          if (e.kind === 'move' && e.from && e.to) {
            ownSeen++;
            if (e.to.x === trackX && e.to.y === trackY) {
              samePieceEmptyWalks++;
              if (e.from.x === m.to.x && e.from.y === m.to.y) visitedTargetBefore = true;
              trackX = e.from.x;
              trackY = e.from.y;
            }
          }
        }
        if (visitedTargetBefore) ev -= (piece === '炸弹' ? 3.0 : 2.4);
        if (samePieceEmptyWalks >= 2) ev -= 1.6 * (samePieceEmptyWalks - 1);
      }
    }

    if (info) ev += info;

    // ---------- 目标牵引：朝目标走加分，背离目标扣分 ----------
    // 这是"往哪走"的唯一依据：没有它，僵持期所有着法都在 0 附近，只能乱挪。
    if (goal) {
      const dFrom = dist2(m.from, goal);
      const dTo = dist2(m.to, goal);
      // 残局里目标就是唯一方向（要么抢旗、要么拼命），牵引力加倍；cap 随 pull 联动避免基因被常数截断
      const pull = desperate ? P.goalPullLate : P.goalPull;
      const perStep = (desperate ? 0.34 : 0.24) * pull;
      const cap = perStep * 2;
      if (dTo < dFrom) ev += Math.min(cap, perStep * (dFrom - dTo));
      else if (dTo > dFrom && !target) ev -= Math.min(0.25, 0.1 * (dTo - dFrom));   // 进攻自带理由，不因背离目标再罚
    }

    // ---------- 开局大子前压：前 10 手司令/军长要主动往前走 ----------
    if (state.moveNo <= 10 && v >= 8) {
      const step = side === BLACK ? (m.to.y - m.from.y) : (m.from.y - m.to.y);
      if (step > 0) ev += 0.35 * Math.min(step, 2);
    }

    // ---------- 阶段剧本 ----------
    // ① 找旗：还没看到敌方军旗时，工兵在中残局或敌旗已亮后再主动向后场靠拢，开局中盘别无脑前冲送死
    if (piece === '工兵' && engineerGoal && (allOutEndgame || enemyFlagCell || state.moveNo >= 38)) {
      const dF = dist2(m.from, engineerGoal);
      const dT = dist2(m.to, engineerGoal);
      const stayOwnHalf = side === BLACK ? m.to.y <= 5 : m.to.y >= 6;
      if (dT < dF && (target || isCamp(m.to.x, m.to.y) || stayOwnHalf)) {
        ev += Math.min(0.5, 0.2 * (dF - dT));
      }
    }
    // ①b 动态最高军衔（现任总司令）守家回防 + 反挂机：
    // 大子兑光后，存活的最大活子（哪怕是旅长/团长）自动升格为“现任总司令”！
    // - 当我方军旗已亮或旗区有缺口/威胁，且现任总司令远离旗区时，必须火速出营回防守家；
    // - 当家里安全且中残局仍 0 战果窝营时，必须出营接管前线，绝不坐冷板凳看小子乱跑。
    const isCurrentKing = piece !== '炸弹' && piece !== '工兵' && myMaxRank >= 4 && v >= myMaxRank;
    if (flagCell && isCurrentKing && (state.moveNo >= 18 || view.flagRevealed?.[side])) {
      const homeNeedsKing = Boolean(view.flagRevealed?.[side] || lanes.length > 0 || raiders.size > 0);
      const dFromF = dist2(m.from, flagCell);
      const dToF = dist2(m.to, flagCell);
      if (homeNeedsKing && dFromF >= 3) {
        if (dToF < dFromF && !danger) {
          ev += isCamp(m.from.x, m.from.y) ? 3.8 : 2.6; // 现任总司令火速出营回防守家！
        } else if (!target && dToF > dFromF && !attacksCloseThreat) {
          ev -= 1.5;
        }
      }
    }
    // 家里军旗已亮且需要现任总司令回防时，远在敌后的小兵（排/连）空挪不要抢先手
    if (flagCell && view.flagRevealed?.[side] && !target && v <= 3 && piece !== '工兵' && myMaxRank >= 5) {
      const inEnemyHalf = side === BLACK ? m.from.y >= 6 : m.from.y <= 5;
      if (inEnemyHalf) ev -= 1.4;
    }
    if (piece === '司令' || piece === '军长' || (isCurrentKing && state.moveNo >= 24)) {
      const topKills = myKills.get(fromKey) || 0;
      const behind = myPieces <= enemyPieces - 3;
      if (topKills === 0 && (state.moveNo >= 22 || behind)) {
        const inOwnHalf = side === BLACK ? m.to.y <= 4 : m.to.y >= 7;
        const fromOwnHalf = side === BLACK ? m.from.y <= 4 : m.from.y >= 7;
        if (!target && isCamp(m.from.x, m.from.y) && inOwnHalf && !(flagCell && dist2(m.to, flagCell) < dist2(m.from, flagCell))) {
          ev -= behind ? 2.2 : 1.6;
        } else if (target && !danger && !(side === BLACK ? m.to.y >= 10 : m.to.y <= 1)) {
          ev += behind ? 1.2 : 0.8;
        } else if (!target && fromOwnHalf && !inOwnHalf) {
          ev += behind ? 1.0 : 0.6;
        }
      }
    }
    // ①c 底线铁路盯防：敌方已知大子/连吃子一旦踏入我方底线铁路（y=1 或 y=10），主力优先截杀或贴门堵旗
    {
      const myBackRailY = side === BLACK ? 1 : 10;
      let backRailRaider = null;
      for (let rx = 0; rx < 5; rx++) {
        const ep = view.board[myBackRailY][rx].piece;
        if (!ep || ep.owner === side) continue;
        const bk = belief.get(`${rx},${myBackRailY}`);
        const isHeavyRaider = (ep.type && (VALUE_BOT[ep.type] ?? 0) >= 6)
          || (bk && (bk.kills >= 1 || bk.min >= 6));
        if (isHeavyRaider) {
          backRailRaider = { x: rx, y: myBackRailY };
          break;
        }
      }
      if (backRailRaider) {
        if (m.to.x === backRailRaider.x && m.to.y === backRailRaider.y) {
          ev += (piece === '炸弹' || v >= 7) ? 3.5 : 1.8;
        } else if (flagCell && dist2(m.to, flagCell) <= 1 && (v >= 6 || piece === '炸弹')) {
          ev += 2.4;
        } else if ((piece === '司令' || piece === '军长') && !target && flagCell && dist2(m.to, flagCell) < dist2(m.from, flagCell)) {
          ev += 1.6;
        }
      }
    }
    // ② 清障：军旗已亮，先吃掉旗边上那几枚守卫，别急着撞旗
    if (enemyFlagCell && target && dist2(m.to, enemyFlagCell) <= 1) ev += 0.8;
    // ③ 未见真旗但左右拓扑置信度较高时，进入敌方半场的兵力优先向疑似真旗一翼施压
    if (!enemyFlagCell && flagEst.confidence >= 0.25) {
      const inOrEnteringEnemy = side === BLACK ? m.to.y >= 6 : m.to.y <= 5;
      if (inOrEnteringEnemy && dist2(m.to, flagEst.target) < dist2(m.from, flagEst.target)) {
        ev += 0.45 * flagEst.confidence;
      }
    }

    // ---------- 残局拼到底夺旗强破（工兵/炸弹/主力攻坚） ----------
    if (isBombMineBreach) {
      ev += 6.5; // 无工兵或长期僵持时，炸弹直接炸开敌方旗门雷阵强行开路！
    }
    if (piece === '炸弹' && !target && myEngineers === 0 && allOutEndgame) {
      const breachTarget = enemyFlagCell || engineerGoal || flagEst.target;
      if (breachTarget && dist2(m.to, breachTarget) < dist2(m.from, breachTarget)) {
        ev += 1.6;
      }
    }
    if (piece === '工兵' && target && !enemyFlagCell && (state.moveNo || 0) <= 35 && myEngineers <= 1 && (side === BLACK ? m.to.y >= 10 : m.to.y <= 1) && !isGateDefenseAttack) {
      ev -= 3.6; // 敌旗未亮的前中盘，仅剩最后1枚工兵时严禁孤身飞敌方底线白给
    }
    if (allOutEndgame && piece === '工兵' && targetNearEnemyHq) {
      ev += 5.5;
    }
    if (allOutEndgame && piece === '工兵' && !target && engineerGoal && dist2(m.to, engineerGoal) < dist2(m.from, engineerGoal)) {
      ev += 1.0;
    }
    if (allOutEndgame && target && targetNearEnemyHq && !isBombMineBreach && piece !== '工兵') {
      ev += 3.2;
    }

    // ---------- 强攻节奏：太久没交战就必须动手 ----------
    // 不加这条，两个 AI 会互相等着对方犯错，一直磨到步数上限（自对弈实测 4 局全打不完）。
    if (mustAct) {
      if (target) {
        if (quietStreak >= 6) ev += 2.2 + 0.4 * Math.min(Math.max(0, quietStreak - 5), 5);
        if (combatPressure) ev += 1.5 + 0.8 * Math.min(Math.max(0, noCombatPlies - 7), 8);
      } else {
        const breachTarget = enemyFlagCell || engineerGoal || flagEst.target;
        const dF = breachTarget ? dist2(m.from, breachTarget) : 0;
        const dT = breachTarget ? dist2(m.to, breachTarget) : 0;
        const fwd = side === BLACK ? (m.to.y - m.from.y) : (m.from.y - m.to.y);
        if (combatPressure) {
          const ndFrom = nearestEnemyDist(m.from.x, m.from.y);
          const ndTo = nearestEnemyDist(m.to.x, m.to.y);
          if (ndTo < ndFrom) ev += 1.2;
          else ev -= 2.5 + 0.5 * Math.min(Math.max(0, noCombatPlies - 7), 8);
        } else {
          if ((breachTarget && dT < dF) || fwd > 0) ev += 1.2;
          else ev -= 1.8;
        }
      }
    }

    // ---------- 烂局逃生：所有着法都是负分时，宁可打一仗也别空挪 ----------
    // 上一局第 54 手就是这样：全部 −1 左右，它挑了个第 4 名挪了一格。
    // 局面已经烂了，换子至少改变结构，空挪只会越来越烂。
    if (target && ev < 0) ev += 0.5;

    // ---------- 只剩最后一两个能动的子：不能再拿去换了 ----------
    // 上一局 75 手就是这么输的：最后只剩雷和旗，判"无子可动"。
    // 但这种保守只在自己还有对手多的时候成立——两边都快空了的时候，
    // 谁缩谁先被判"无子可动"，必须打。
    if (!forceCombatNow && lastLegs && !isEndgameBreach && !isSmallBombIntercept && target && enemyPieces > 3 && (attackWinP === null || attackWinP < 0.85)) {
      ev = Math.min(ev, -2);      // 只剩最后一两个能动的子：没把握的进攻一律禁掉
    }

    // ---------- 进攻加成封顶 ----------
    // 这几天陆续加了 8 条"进攻加分"（该动手了 +1.5、进攻窗口 +0.95、强制节奏 +1.5、
    // 烂局逃生 +0.5、任务制 +0.25、目标牵引、清障、学习来的进攻欲…）。
    // 它们会同时成立，把"打一个完全不知道是什么的子"从 1 分堆到 6~10 分。
    // 上一局"变成莽夫"就是这么来的：引擎自己把 司令/军长 往暗子上送。
    // 现在统一封顶：加成最多 +1.5，剩下的只看原始期望。
    if (target && attackBase !== null && !attacksCloseThreat && !isGateDefenseAttack && !isEndgameBreach && !isForcedCombatAttack && !isSmallBombIntercept && !mustAct) {
      const bonus = ev - attackBase;
      if (bonus > 1.5) ev = attackBase + 1.5;
    }

    // 铁律：面对已亮明敌子且 100% 必输的自杀步，无视任何护旗/强攻/残局/强制交战加分，永远锁死极低负分
    if (isKnownSuicide) {
      ev = -25 - v;
    }

    return { ...m, ev, info, isKnownSuicide };
  });

  scored.sort((a, b) => b.ev - a.ev);

  // ---------- 核心博弈搜索：全明/全亮用 4~5 层精确 Alpha-Beta；暗棋/半明用 3 层 PIMC Alpha-Beta 融合 ----------
  const allEnemyKnown = unknownEnemyCells(view).length === 0;
  const K = allEnemyKnown ? 24 : 12;
  const searchWorlds = worlds.length ? worlds.slice(0, 6) : (allEnemyKnown ? [new Map()] : []);
  if (scored.length) {
    const applyCounter = (m) => {
      const counter = adversarialCounterCheck(state, m, side, view);
      m.counterSummary = counter.summary || null;
      m.counterFatal = Boolean(counter.fatal);
      if (counter.penalty > 0) {
        m.ev -= counter.penalty;
        m.counterReason = counter.reason;
      }
      return m.counterFatal;
    };

    if (allEnemyKnown) {
      // 全明模式 / 残局敌方全亮：直接由 Rust WASM 迭代加深 Alpha-Beta + PVS + LMR（6~8 层）主导评分
      const ab = searchExact(state, side, { timeMs: 400, maxDepth: 8 });
      const lastLog = state.log && state.log.length ? state.log : [];
      // 多步反往复摇摆：统计己方最近 4 手空走，防止在行营/边格之间隔手来回晃
      let reverseKey = null;
      const recentOwnOrigins = new Map();
      let ownMoveSeen = 0;
      for (let i = lastLog.length - 1; i >= 0 && ownMoveSeen < 4; i--) {
        const e = lastLog[i];
        if (!e || e.by !== side) continue;
        if (e.kind === 'fight' || e.kind === 'flag') break; // 交火后棋盘结构改变，不再算往复
        if (e.from && e.to && e.kind === 'move') {
          if (ownMoveSeen === 0) reverseKey = `${e.to.x},${e.to.y}->${e.from.x},${e.from.y}`;
          const backKey = `${e.to.x},${e.to.y}->${e.from.x},${e.from.y}`;
          recentOwnOrigins.set(backKey, (recentOwnOrigins.get(backKey) || 0) + 1);
          const origSq = `${e.from.x},${e.from.y}`;
          recentOwnOrigins.set(`to:${origSq}`, (recentOwnOrigins.get(`to:${origSq}`) || 0) + 1);
          ownMoveSeen++;
        }
      }
      for (const m of scored) {
        const mk = `${m.from.x},${m.from.y}->${m.to.x},${m.to.y}`;
        const abScore = ab.scores.get(mk);
        if (abScore !== undefined) {
          m.abScore = abScore;
          m.abDepth = ab.depth;
          m.abExact = true;
          // 保留极小 4% 启发式作为均势平局破冰，绝不扭曲 Alpha-Beta 战术算路
          const tieBreak = Math.max(-0.25, Math.min(0.25, m.ev * 0.04));
          m.ev = abScore + tieBreak;
          if (abScore < 2.0) {
            if (reverseKey && mk === reverseKey) {
              m.ev -= 0.65;
            } else {
              const revCnt = recentOwnOrigins.get(mk) || 0;
              const toCnt = recentOwnOrigins.get(`to:${m.to.x},${m.to.y}`) || 0;
              if (revCnt > 0) m.ev -= 0.45 * revCnt;
              else if (toCnt >= 2 && !state.board[m.to.y]?.[m.to.x]) m.ev -= 0.3 * toCnt;
            }
          }
        }
        if (m.isKnownSuicide) m.ev = Math.min(m.ev, -25);
      }
      scored.sort((a, b) => b.ev - a.ev);
      // 为前 K 步补充反手摘要供展示/聊棋参考（不重复扣 Alpha-Beta 已算过的分，仅拦一步丢旗极端漏网）
      for (const m of scored.slice(0, K)) {
        const counter = adversarialCounterCheck(state, m, side, view);
        m.counterSummary = counter.summary || null;
        m.counterFatal = Boolean(counter.fatal);
        if (counter.fatal && counter.penalty >= 500) {
          m.ev -= counter.penalty;
          m.counterReason = counter.reason;
        }
      }
      scored.sort((a, b) => b.ev - a.ev);
    } else {
      // 暗棋 / 半明牌：保留贝叶斯启发式 + 3 层 PIMC Alpha-Beta 融合 + 假想敌反手校验
      let anyFatal = false;
      for (const m of scored.slice(0, K)) {
        if (applyCounter(m)) anyFatal = true;
        if (searchWorlds.length) {
          const rt = replyThreat(state, m, searchWorlds, side, view);
          const threat = rt.threat;
          if (threat > 0) {
            let penalty;
            if (threat >= 100) penalty = 80;
            else if (threat >= 10) penalty = 12;
            else if (threat >= 6) penalty = 0.85 * threat;
            else if (rt.knownRatio >= 0.5) penalty = 0.85 * threat;
            else penalty = 0.28 * threat;
            m.ev -= penalty;
            m.threat = threat;
          } else if (threat < 0) {
            m.ev += Math.min(1.4, -threat);
            m.threat = threat;
          }
        }
      }
      if (anyFatal) {
        for (const m of scored.slice(K)) applyCounter(m);
      }
      // 暗棋 / 半明牌：零倒挂 WASM V2 多世界期望搜索（Zero-Inversion PIMC Rerank）
      // 仅对当前 Top-K 候选步内部做 4 层 Rust WASM V2 多世界推演（零均值相对微调 + 强杀/被杀旗硬信号），
      // 绝不拉低 Top-K 整体分位，彻底杜绝垃圾步倒挂，同时让纯暗棋真正吃上 141KB WASM V2 算力！
      if (searchWorlds.length && scored.length > 1) {
        const topK = scored.slice(0, Math.min(10, scored.length)).filter((m) => !m.isKnownSuicide);
        if (topK.length >= 2) {
          try {
            const pimc = searchPIMC(state, side, searchWorlds, { timeMs: 210, maxDepth: 4 });
            if (pimc && pimc.depth >= 2 && pimc.scores && pimc.scores.size > 0) {
              const normalVals = [];
              for (const m of topK) {
                const mk = `${m.from.x},${m.from.y}->${m.to.x},${m.to.y}`;
                const ps = pimc.scores.get(mk);
                if (ps !== undefined && Math.abs(ps) < 50) normalVals.push(ps);
              }
              const meanPimc = normalVals.length
                ? normalVals.reduce((a, b) => a + b, 0) / normalVals.length
                : 0;
              for (const m of topK) {
                const mk = `${m.from.x},${m.from.y}->${m.to.x},${m.to.y}`;
                const ps = pimc.scores.get(mk);
                if (ps === undefined) continue;
                const wr = pimc.mateWinRate?.get(mk) || 0;
                const lr = pimc.mateLossRate?.get(mk) || 0;
                m.pimcScore = ps;
                m.pimcDepth = pimc.depth;
                m.pimcMateWin = wr >= 0.5;
                m.pimcMateLoss = lr >= 0.5;
                if (lr >= 0.5) {
                  // 超过半数采样世界被对手 2~4 步强杀军旗：直接踢出候选前列
                  m.ev -= 28;
                } else if (wr >= 0.5) {
                  // 超过半数采样世界我方 2~4 步强杀敌旗：强力顶到最前
                  m.ev += 18;
                } else {
                  // 零均值相对偏差（截断 [-2.4, +2.4]），只在 Top-K 内部重排，绝不触发分数倒挂
                  const rel = Math.max(-2.4, Math.min(2.4, ps - meanPimc));
                  m.ev += 0.42 * rel;
                }
              }
            }
          } catch { /* ignore pimc fallback */ }
        }
      }
      scored.sort((a, b) => b.ev - a.ev);
    }

    // ---------- 15步强制交战红线（硬约束） ----------
    // 连续 14 步（敌我合计）未发生任何战斗时，第 15 步必须选择交战吃子（严禁选明牌必输自杀步）。
    if (forceCombatNow) {
      const isAtk = (m) => Boolean(state.board[m.to.y]?.[m.to.x]);
      const isFlagSuicide = (m) => Boolean(m.counterFatal && m.ev <= -400);
      const isKnownBadSuicide = (m) => {
        if (m.isKnownSuicide) return true;
        const tp = view.board[m.to.y]?.[m.to.x]?.piece;
        if (!tp || !tp.type) return false;
        return judge({ type: m.piece }, { type: tp.type }) === 'defenderWins';
      };
      const safeAttacks = scored.filter(m => isAtk(m) && !isFlagSuicide(m) && !isKnownBadSuicide(m));
      const safeApproaches = scored.filter(
        m => !isAtk(m) && !m.counterFatal && nearestEnemyDist(m.to.x, m.to.y) < nearestEnemyDist(m.from.x, m.from.y)
      );
      if (safeAttacks.length > 0) {
        const okSet = new Set(safeAttacks);
        for (const m of scored) {
          if (!okSet.has(m)) { m.ev -= 300; m.forcedCombatPenalized = true; }
        }
      } else if (safeApproaches.length > 0) {
        const okSet = new Set(safeApproaches);
        for (const m of scored) {
          if (!okSet.has(m)) { m.ev -= 300; m.forcedCombatPenalized = true; }
        }
      } else {
        const anyAttacks = scored.filter(m => isAtk(m) && !isKnownBadSuicide(m));
        if (anyAttacks.length > 0) {
          const okSet = new Set(anyAttacks);
          for (const m of scored) {
            if (!okSet.has(m)) { m.ev -= 300; m.forcedCombatPenalized = true; }
          }
        }
      }
      scored.sort((a, b) => b.ev - a.ev);
    }
  }
  return scored;
}

// 我方能立刻吃回来的最大收益（三层搜索的第三层，只算吃子不吃子）
function bestImmediateGain(proj, side) {
  let best = 0;
  for (const mv of allLegalMoves(proj, side)) {
    const t = proj.board[mv.to.y][mv.to.x];
    if (!t || t.owner === side) continue;
    const a = proj.board[mv.from.y][mv.from.x];
    if (!a) continue;
    const res = judge(a, t);
    let g = 0;
    if (res === 'attackerWins') g = VALUE_BOT[t.type] ?? 2;
    else if (res === 'bothDie') g = (VALUE_BOT[t.type] ?? 2) - (VALUE_BOT[a.type] ?? 2);
    else if (res === 'flagCaptured') g = 100;
    if (g > best) best = g;
  }
  return best;
}

// 走完这一步之后，对手最强回应能拿到多少
// 关键：取**按概率的期望**，不是"最坏世界的最大值"。
// 否则对方只要有一枚炸弹可能在旁边，就会被当成"那里一定有炸弹"，大子永远不敢上。
function replyThreat(state, move, worlds, side, view) {
  const opp = side === BLACK ? RED : BLACK;
  let sum = 0;
  let counted = 0;
  let knownThreatCount = 0;
  for (const world of worlds) {
    const board = state.board.map(row => row.map(p => (p ? { ...p } : null)));
    for (const [k, type] of world) {
      const [x, y] = k.split(',').map(Number);
      const p = board[y][x];
      if (p && p.owner !== side) p.type = type;     // 按假设世界填上敌方身份
    }
    // 注意：flagRevealed / sawCommander 必须深拷贝！
    // 否则推演里"我方司令被打死"会把真实对局的亮旗状态改掉（军旗棋子却没亮）
    const proj = {
      ...state,
      board,
      turn: side,
      log: [],
      lastEvents: [],
      flagRevealed: { ...(state.flagRevealed || {}) },
      sawCommander: { ...(state.sawCommander || {}) },
    };
    const r = applyMove(proj, move.from, move.to);
    if (!r.ok) continue;
    if (proj.winner === side) return { threat: 0, knownRatio: 0 };             // 这步直接赢了
    if (proj.phase === 'over') continue;

    const flagRevealed = Boolean(view.flagRevealed?.[side]);
    let myFlag = null;
    for (let y = 0; y < 12 && !myFlag; y++) {
      for (let x = 0; x < 5; x++) {
        const fp = proj.board[y][x];
        if (fp && fp.owner === side && fp.type === '军旗') { myFlag = { x, y }; break; }
      }
    }
    const myBackRailY = side === BLACK ? 1 : 10;

    let best = 0;
    let bestReply = null;
    let bestKnownAttacker = false;
    for (const reply of allLegalMoves(proj, opp)) {
      const target = proj.board[reply.to.y][reply.to.x];
      const attacker = proj.board[reply.from.y][reply.from.x];
      if (!attacker) continue;
      // 区分对手这枚反手子在我方合法视野里是否已亮明身份（明子确凿威胁 vs 暗子猜测威胁）
      const knownAttacker = Boolean(view.board[reply.from.y]?.[reply.from.x]?.piece?.type);
      let gain = 0;

      if (target && target.owner === side) {
        if (target.type === '军旗') {
          // 旗还没亮时，对手并不知道那是旗，按"误撞"轻算
          if (flagRevealed) return { threat: 100, knownRatio: 1 };
          gain = 6;
        } else {
          const res = judge(attacker, target);
          if (res === 'attackerWins') gain = VALUE_BOT[target.type] ?? 2;
          else if (res === 'bothDie') gain = (VALUE_BOT[target.type] ?? 2) - (VALUE_BOT[attacker.type] ?? 2);
          if (gain > 0 && !target.revealed) {
            // 明牌大子（师长及以上）敢直接拍暗子，按 0.85 计；暗棋猜测暗子保持 0.6
            gain *= (knownAttacker && (VALUE_BOT[attacker.type] ?? 0) >= 7) ? 0.85 : 0.6;
          }
        }
      } else if (!target && myFlag) {
        // 非吃子致命抢位推演：对手进占紧邻我方军旗的空门、或大子抢占我方底线铁路、或进占旗侧行营
        const av = VALUE_BOT[attacker.type] ?? 2;
        const dFlag = Math.max(Math.abs(reply.to.x - myFlag.x), Math.abs(reply.to.y - myFlag.y));
        if (dFlag === 1 && (av >= 5 || attacker.type === '工兵' || attacker.type === '炸弹')) {
          gain = Math.max(gain, flagRevealed ? 9.0 : 4.2);
        } else if (reply.to.y === myBackRailY && av >= 7) {
          gain = Math.max(gain, 3.8);
        } else if (isCamp(reply.to.x, reply.to.y) && dFlag <= 2 && av >= 6) {
          gain = Math.max(gain, 2.0);
        }
      }

      if (gain > best) { best = gain; bestReply = reply; bestKnownAttacker = knownAttacker; }
    }

    // 第三层：对手落子之后，我能不能立刻吃回来；若对手无强反手，评估我方这一步带来的后续压迫收益
    if (best > 0 && bestReply) {
      const next = {
        ...proj,
        board: proj.board.map(row => row.map(p => (p ? { ...p } : null))),
        turn: opp,
        log: [], lastEvents: [],
        flagRevealed: { ...(proj.flagRevealed || {}) },
        sawCommander: { ...(proj.sawCommander || {}) },
      };
      const stepped = applyMove(next, bestReply.from, bestReply.to);
      if (stepped.ok && next.winner !== opp && next.phase === 'play') {
        const recapture = bestImmediateGain(next, side);
        if (recapture > 0) best = Math.max(0, best - recapture * 0.7);
      }
    } else if (best === 0) {
      const followup = bestImmediateGain(proj, side);
      if (followup > 0) best = -Math.min(1.4, followup * 0.16);
    }

    sum += best;
    counted++;
    if (best > 0 && bestKnownAttacker) knownThreatCount++;
  }
  return {
    threat: counted ? sum / counted : 0,
    knownRatio: counted ? knownThreatCount / counted : 0,
  };
}

// ---------- 真·假想敌反手推演（Adversarial Counter-Strike Lookahead） ----------
// 模拟执行 move 之后，站在对手视角计算其所有合法反手：
// 1. 对手能否一步夺旗绝杀？（必杀：扣除 999 分，彻底否决自杀开门）
// 2. 对手能否用已知炸弹或铁路突袭一步轰杀刚移动的司令/军长/核心大子？（扣除 16~25 分）
// 3. 对手能否直接攻击大本营门洞？
export function adversarialCounterCheck(state, move, side, view = null) {
  const opp = side === BLACK ? RED : BLACK;
  const mover = state.board[move.from.y]?.[move.from.x];
  if (!mover) return { fatal: false, penalty: 0, reason: null, summary: '' };

  const proj = {
    ...state,
    board: state.board.map(row => row.map(p => (p ? { ...p } : null))),
    turn: side,
    log: [],
    lastEvents: [],
    flagRevealed: { ...(state.flagRevealed || {}) },
    sawCommander: { ...(state.sawCommander || {}) },
  };
  const tgtBefore = proj.board[move.to.y]?.[move.to.x];
  const tgtHiddenEnemy = Boolean(tgtBefore && tgtBefore.owner === opp && !tgtBefore.revealed);
  const r = applyMove(proj, move.from, move.to);
  if (!r.ok) return { fatal: false, penalty: 0, reason: null, summary: '' };
  if (proj.winner === side) return { fatal: false, penalty: 0, reason: '直接绝杀', summary: '直接绝杀获胜' };
  // 暗棋公平性原则：不得偷看暗子真实身份来否决“拼死清门/反击”！
  // 若我方主动攻击一枚未亮明敌子，检查反制时按暗棋未知视角假设该敌子已被清除（同归于尽），
  // 从而避免 AI 因为“偷看到对方更大”而在贴脸叫杀时放弃抵抗、逃跑送旗。
  if (tgtHiddenEnemy && proj.board[move.to.y]?.[move.to.x]?.owner === opp) {
    proj.board[move.to.y][move.to.x] = null;
  }

  let myFlag = null;
  for (let y = 0; y < 12 && !myFlag; y++) {
    for (let x = 0; x < 5; x++) {
      const p = proj.board[y][x];
      if (p && p.owner === side && p.type === '军旗') { myFlag = { x, y }; break; }
    }
  }

  const replies = allLegalMoves(proj, opp);
  let worstPenalty = 0;
  let worstReason = null;
  let directAttackers = 0;
  let firstDirect = null;
  let knownKiller = null;

  for (const rep of replies) {
    const repTarget = proj.board[rep.to.y]?.[rep.to.x];
    const repAttacker = proj.board[rep.from.y]?.[rep.from.x];
    if (!repAttacker) continue;

    // ① 对手能否直接一步夺取我方军旗？（无论红旗是否亮，只要能进大本营吃旗，就是直接输掉！）
    if (repTarget && repTarget.owner === side && repTarget.type === '军旗') {
      const reason = `致命破绽：走完此步对手可在 (${rep.to.x},${rep.to.y}) 直接夺旗绝杀！`;
      return { fatal: true, penalty: 999, reason, summary: `⚠️致命反制：${reason}` };
    }

    // ①-b 暗棋公平两步丢旗门否决：对手能否进占紧邻军旗的空门（或已知身份强占）且我方无任何后续解围步？
    if (myFlag && Math.abs(rep.to.x - myFlag.x) + Math.abs(rep.to.y - myFlag.y) === 1 && (!repTarget || repAttacker.revealed)) {
      const proj2 = {
        ...proj,
        board: proj.board.map(row => row.map(p => (p ? { ...p } : null))),
        turn: opp,
        log: [],
        lastEvents: [],
        flagRevealed: { ...(proj.flagRevealed || {}) },
        sawCommander: { ...(proj.sawCommander || {}) },
      };
      const r2 = applyMove(proj2, rep.from, rep.to);
      if (r2.ok && proj2.winner !== side && proj2.phase === 'play' && proj2.board[rep.to.y]?.[rep.to.x]?.owner === opp) {
        const clearMoves = allLegalMoves(proj2, side).filter(sr => sr.to.x === rep.to.x && sr.to.y === rep.to.y);
        if (clearMoves.length === 0) {
          const reason = `致命破绽：放空旗门，对手下一步占领 (${rep.to.x},${rep.to.y}) 后我方无子可清，两步必失军旗！`;
          return { fatal: true, penalty: 500, reason, summary: `⚠️致命反制：放空旗门，对手占领(${rep.to.x},${rep.to.y})后两步必失军旗！` };
        } else if (!repTarget && worstPenalty < 20) {
          worstPenalty = 20;
          worstReason = `旗门空虚：对手下一步可直接进占 (${rep.to.x},${rep.to.y}) 贴脸叫杀！`;
        }
      }
    }

    // ② 对手能否一步直接消灭我方刚移动的大子？（比如刚落地的司令/军长/师长）
    if (rep.to.x === move.to.x && rep.to.y === move.to.y && repTarget) {
      directAttackers++;
      if (!firstDirect) firstDirect = rep;
      const seenAttacker = view?.board[rep.from.y]?.[rep.from.x]?.piece?.type;
      const isRailStrike = isRail(rep.from.x, rep.from.y) && isRail(rep.to.x, rep.to.y);
      const moverVal = VALUE_BOT[mover.type] ?? 0;

      if (seenAttacker && !knownKiller) {
        const kr = judge({ type: seenAttacker }, mover);
        if (kr === 'attackerWins' || (kr === 'bothDie' && seenAttacker === '炸弹')) {
          knownKiller = `${seenAttacker}(${rep.from.x},${rep.from.y})`;
        }
      }

      if (moverVal >= 7) { // 司令、军长、师长
        if (seenAttacker === '炸弹') {
          const reason = `致命破绽：${mover.type}暴露在对手已知炸弹 (${rep.from.x},${rep.from.y}) 的必杀线上！`;
          return { fatal: true, penalty: 25, reason, summary: `⚠️致命反制：${reason}` };
        }
        if (isRailStrike && (!seenAttacker || seenAttacker === '炸弹')) {
          if (worstPenalty < 16) {
            worstPenalty = 16;
            worstReason = `${mover.type}在开阔铁路上暴露给对手从 (${rep.from.x},${rep.from.y}) 发动的铁路突袭！`;
          }
        }
      }
    }
  }

  if (worstPenalty > 0) {
    return { fatal: false, penalty: worstPenalty, reason: worstReason, summary: `⚠️高危反手(-${worstPenalty})：${worstReason}` };
  }
  const destSurvived = proj.board[move.to.y]?.[move.to.x];
  let summary = '安全(无一步直击)';
  if (!destSurvived) summary = '兑子换位(不留孤子)';
  else if (isCamp(move.to.x, move.to.y)) summary = '安全(进营不可攻)';
  else if (knownKiller) summary = `⚠️将被明牌${knownKiller}一步反吃(已由3层搜索计损)`;
  else if (directAttackers > 0) summary = `可被(${firstDirect.from.x},${firstDirect.from.y})等${directAttackers}子反击`;
  return { fatal: false, penalty: 0, reason: null, summary };
}

// ---------- 提示词 ----------
export function buildPrompt(state, side, game = {}) {
  const view = viewFor(state, side);
  const ranked = rankMoves(state, side);
  const noCombatPlies = countNoCombatPlies(state);
  const forceCombatNow = noCombatPlies >= MAX_NO_COMBAT_PLIES - 1;
  const forcedPool = forceCombatNow ? ranked.filter(m => !m.forcedCombatPenalized) : [];
  const safe = ranked.filter(m => m.ev > -1.2);
  const pool = forcedPool.length ? forcedPool : (safe.length >= 6 ? safe : ranked);
  let blindOrder = Boolean(game?.blindOrder);
  let moves;
  if (blindOrder && pool.length > 1) {
    const topEv = pool[0].ev;
    // 只在真正势均力敌的前 2~4 个着法（分差 <= 0.55）里盲序洗牌，避免把差 1.5 分的送子步混进盲选池误导大模型
    const close = pool.filter((m) => topEv - m.ev <= 0.55).slice(0, 4);
    if (close.length >= 2) {
      moves = close.slice();
      let s = (Number(game?.seed) || ((view.moveNo || 1) * 2654435761)) >>> 0;
      for (let i = moves.length - 1; i > 0; i--) {
        s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6D2B79F5) >>> 0;
        const j = s % (i + 1);
        [moves[i], moves[j]] = [moves[j], moves[i]];
      }
    } else {
      blindOrder = false;
      moves = pool.slice(0, 6);
    }
  } else {
    moves = pool.slice(0, 8);
  }
  // 每步都标明"这一步到底是什么"，面对已亮敌子直接标出精确裁决，杜绝大模型大小关系幻觉
  const describe = (m) => {
    const dest = view.board[m.to.y][m.to.x].piece;
    if (dest && dest.owner !== side) {
      if (!dest.type) return '打暗子';
      const r = judge({ type: m.piece }, { type: dest.type });
      if (r === 'flagCaptured') return '攻已亮的军旗（🏆直接夺旗获胜）';
      if (r === 'attackerWins') return `攻已亮的${dest.type}（✅必胜吃子）`;
      if (r === 'bothDie') return `攻已亮的${dest.type}（💥同归于尽）`;
      return `攻已亮的${dest.type}（❌必输送死）`;
    }
    if (dest && dest.owner === side) return '让位';
    if (isCamp(m.to.x, m.to.y)) return '进营（营内不可被攻击）';
    if (isHQ(m.to.x, m.to.y)) return '进大本营（进去就出不来）';
    const d = Math.abs(m.to.x - m.from.x) + Math.abs(m.to.y - m.from.y);
    return d >= 3 ? `铁路长距离调动 ${d} 格` : '走位';
  };
  const list = moves.map((m, i) => (
    blindOrder
      ? `${i + 1}. ${m.piece} (${m.from.x},${m.from.y}) → (${m.to.x},${m.to.y})　【${describe(m)}】${m.counterSummary ? `  [推演:${m.counterSummary}]` : ''}`
      : `${i + 1}. ${m.piece} (${m.from.x},${m.from.y}) → (${m.to.x},${m.to.y})  期望${m.ev >= 0 ? '+' : ''}${m.ev.toFixed(2)}　【${describe(m)}】${m.counterSummary ? `  [推演:${m.counterSummary}]` : ''}${m.ev >= 1 ? '  ★' : ''}`
  )).join('\n');

  const system = `你是执${NAME[side]}的军棋暗棋棋手。严格遵守：司令>军长>师长>旅长>团长>营长>连长>排长>工兵；同级和炸弹相遇均同归于尽；地雷不能移动，只有工兵能安全挖雷。军旗被吃即负，司令阵亡会亮旗；行营不可攻，大本营不能离开。铁路规则已由裁判处理。

只按当前视角判断：对手未亮身份的棋子一律未知，不得猜成确定身份；战报只提供胜负。结合剩余棋子、交战结果和位置估计风险。

【每种子的实战职责——先想"这枚子该干什么"，再挑着法】
- 司令/军长：必须有一枚主动开路试探（尤其优先打出身前排 5 子、0% 炸弹的格子）；军长吃掉敌师长就血赚，即便撞上敌司令也能立刻锁死敌司令位置。对方司令阵亡后要结合炸弹消耗评估风险。
- 师长：开局最适合主动前压开路、一路吃子逼对撞，通过对手下一手是否从营里拉子反击来判断刚吃的是小子还是大子。
- 旅长/团长/营长：中坚力量，用来卡位、补刀，也可在开局进营或丢子后主动出营反威慑，消耗对手猜测精力。
- 连长/排长：前线消耗与清障，不要指望“拿小兵骗对方大子”。
- 工兵：极其珍贵的战略资源，**非必要绝不乱动（路线太好认）**。核心两用：① 均势/没把握赢且司令健在、工兵 ≥ 2 时，飞掉高度疑似炸弹让己方司令无敌；② 占优求胜或只剩最后 1 枚工兵时死保至残局挖雷夺旗。
- 炸弹：去匠气、别死蹲原地等司令露头才动（一眼被看穿）。最有效的是让对手误以为你不是炸弹，或贴身大子护航反杀；非三雷无工兵绝不轻易拿炸弹炸雷。
- 地雷：不能动，守底线和旗前通道。
- 军旗：唯一的输法。旗前有子挡路，两侧有雷。

【暗棋读心与信息铁律】
- 出身记忆：对手开局前排 5 子无论走到哪里都 **100% 不是炸弹**，与它们同归于尽必是同级大子而非炸弹。
- 反应读心：我方吃子后对手若立刻从营里拉子出来，正常人优先是调司令/军长来反吃，其次才是炸弹；对手毫无反应则多半只吃了个小子。
- 去匠气反威慑：我方丢子后也可用营内中大子主动出营逼迫，让对手猜不透真假炸弹。
- ⚠️ 旗门死守铁律（最高优先级）：一旦敌子踏入我方大本营紧邻格（一步即可夺旗），必须优先强清门前之敌或贴门死堵！${evolvedPlaybook.length ? `\n\n【云端自博弈进化兵法（实战蒸馏经验，优先参考）】\n${evolvedPlaybook.map((r, i) => `${i + 1}. ${r}`).join('\n')}` : ''}

以上都是默认原则，不是死规矩——局面不同可以违背，但要在 reason 里说清为什么。\n\n下棋原则：优先避免明显亏本交换和送掉大子；控制铁路和通道，推进要有目标；避免重复走子和原路折返；局面变化时可以放弃旧计划。

评分规则：吃子 +2；损失按自身价值扣（司令9、军长8、师长7、旅长6、团长5、营长4、连长3、排长2、工兵1、炸弹4、地雷3）；丢司令额外 -5，丢旗 -100。${blindOrder ? '以下候选均已通过基础安全校验，且**已随机打乱顺序并隐藏程序打分**——编号 1 不代表最优，请你作为最高统帅结合局势、战役方针、对手习惯与心理博弈自主拍板！' : '候选着法已由程序按"吃子收益、被吃风险、高危区、旗区安全、炸弹价值"综合打过分并排序，**优先选期望高的**；只有在有明确战术理由时才选低分项，并在 reason 里写明理由。'}只输出简短 JSON。`;

  const camp = getCampaign();
  const campLine = `本局战役方针：【${camp.tag}】（${camp.desc}）`;
  const baitAlert = baitAlertText(view, side);
  const flagLine = estimateEnemyFlagProb(view, side).summary;
  let myCount = 0;
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = view.board[y][x].piece;
      if (p && p.owner === side) myCount++;
    }
  }
  const enemyCount = view.enemyOnBoard ?? 25;
  const allOutDirective = (view.moveNo >= 50 || quietStreak >= 5 || myCount <= 9 || enemyCount <= 9)
    ? '\n【残局拼到底模式（不惜一切代价夺旗）】当前已进入残局决战！严禁炸弹、司令在原地来回空走拖步数！有工兵就立刻挖开敌方大本营门前地雷；若己方工兵已全灭，必须果断调炸弹去炸开敌方旗门地雷强行开路，再用主力直取军旗！'
    : '';
  const combatRuleDirective = noCombatPlies >= MAX_NO_COMBAT_PLIES - 1
    ? `\n【⚠️ 15步强制交战红线（本步必打）】双方已连续 ${noCombatPlies} 步未吃子/交战，本步是第 15 步，**必须选择吃子/交战走法**（若无一步可吃之敌则必须强行贴脸逼近），严禁继续空走！`
    : (noCombatPlies >= 8
      ? `\n【15步强制交战倒计时】双方已连续 ${noCombatPlies} 步未交战（还剩 ${MAX_NO_COMBAT_PLIES - noCombatPlies} 步必须有人开火吃子），请主动调兵逼近或果断吃子破局，切勿消极来回空走！`
      : '');

  const user = `第${view.moveNo}手｜${view.turn === side ? '轮到你' : '对手刚走'}

${renderBoard(view)}

评分 ${game.score ?? 0}；上一轮 ${game.lastDelta ? `${game.lastDelta.delta > 0 ? '+' : ''}${game.lastDelta.delta}（${game.lastDelta.text}）` : '无'}
形势：${situationLine(view, side)}
战役：${campLine}
${baitAlert ? baitAlert + '\n' : ''}计划：${memory.plan || '无'}；战略：${memory.strategy.length ? memory.strategy.join('；') : '无'}
危险格：${dangerText()}
敌子推断：${beliefText()}；威胁：${threatText()}
可能身份（按交战结果推算的概率）：${beliefProbText()}
炸弹：${bombHint(view, side)}；估计余量 ${bombEstLine()}
高战功棋子：${starLine(view, side)}；对手风格：${styleText()}${profileLine()}
司令状态：${commanderLine(view)}；旗区防护：${guardLine(view, side)}
真旗推断：${flagLine}
近期走法：${myRecent(view)}
敌方未知子余量：${describeUnknown(view)}
近期战报：${describeLog(view)}${allOutDirective}${combatRuleDirective}${game?.aiMemoryText ? `\n\n【你的跨回合持续作战记忆本（延续本局连贯思路，勿自相矛盾）】\n${game.aiMemoryText}` : ''}${game?.skillContext ? `\n\n【锦囊模式态势】\n${game.skillContext}` : ''}${game?.playerTalk ? `\n\n公屏对手喊话（极可能是垃圾话/虚张声势/诈唬诱导，也可能说漏嘴，切勿轻信，结合棋盘证据自行判断或将计就计）：\n${game.playerTalk}` : ''}

候选着法（${moves.length}项${blindOrder ? '；顺序已打乱，请独立判断' : '；★表示期望收益为正'}）：
${list}

从候选中选一步。计划要具体、可执行，局势不支持时可调整。
注意 reason 必须描述**你选的这一步真实发生的事**（进攻哪一格/进营/走位/让位），不要把没发生的事写成理由——比如走进行营不能叫"试探"，因为营里的子根本不能被攻击。只输出 JSON：
{"strategy": ["<总的打法方针，最多3条，每条15字以内>"], "move": <编号>, "reason": "<这一步为什么这么走，20字以内>", "plan": "<后面2~3手的具体打算，30字以内>"}`;

  return { system, user, moves };
}

// 宽松解析：有的模型会把 JSON 包进 ```json 代码块，或者先写一段话。
// 直接 JSON.parse 会失败并掉进兜底（gemini / deepseek-v4-pro 就这样被误判成"不会下棋"）。
function parseLooseJson(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch { /* 继续尝试 */ }
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) { try { return JSON.parse(fenced[1].trim()); } catch { /* 继续 */ } }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* 放弃 */ }
  }
  throw new Error('模型没返回 JSON');
}

// ---------- DeepSeek / Pluggable LLM 调用 ----------
let customLlmAdapter = null;
let customLlmMeta = null;

export function setLlmAdapter(fn, meta = {}) {
  customLlmAdapter = typeof fn === 'function' ? fn : null;
  customLlmMeta = customLlmAdapter ? { ...meta } : null;
}

export function getApiKey() { return null; }

export function llmStatus() {
  return { model: '256n-V4-WASM', relay: false, ready: false, browserWorker: true };
}

// 模型可以用环境变量 JUNQI_MODEL 覆盖（例如 deepseek-reasoner），方便 A/B 对比
// 也可以用 JUNQI_BASE_URL + JUNQI_API_KEY 走中转站
export async function askDeepSeek() {
  throw new Error('浏览器纯引擎模式不直接调用外部 LLM');
}

function _unusedAskDeepSeekStub() { return null; /*
  const {
    model = process.env.JUNQI_MODEL || 'deepseek-chat',
    timeoutMs = 120000,
    baseUrl = process.env.JUNQI_BASE_URL || null,
    apiKey: keyOverride = null,
    maxTokens = null,          // 提方案/长输出时放宽；不传则沿用旧值 300
  } = opts;
  if (customLlmAdapter && !keyOverride && !baseUrl) {
    return await customLlmAdapter({ system, user }, opts);
  }
  const apiKey = keyOverride || (baseUrl ? (process.env.JUNQI_API_KEY || getApiKey()) : getApiKey());
  if (!apiKey) throw new Error('没有 API key');
  const base = (baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const isRelay = Boolean(baseUrl);
  const isReasoner = /reasoner|thinking/i.test(model);
  const thinkingType = (process.env.JUNQI_THINKING || 'enabled').trim().toLowerCase();
  const reasoningEffort = (process.env.JUNQI_REASONING_EFFORT || 'low').trim().toLowerCase();

  let extraParams;
  if (isRelay) {
    extraParams = { max_tokens: maxTokens ?? 2000 };
  } else if (isReasoner || thinkingType !== 'disabled') {
    const minThinkingTokens = reasoningEffort === 'low' ? 4096 : 8192;
    extraParams = {
      ...(isReasoner ? {} : { thinking: { type: 'enabled' }, reasoning_effort: reasoningEffort }),
      response_format: { type: 'json_object' },
      max_tokens: Math.max(maxTokens ?? 0, minThinkingTokens),
    };
  } else {
    extraParams = {
      thinking: { type: 'disabled' },
      temperature: 0.3,
      response_format: { type: 'json_object' },
      max_tokens: maxTokens ?? 800,
    };
  }

  // 中转站/官方都以 /v1/chat/completions 为准；base 里已经带 /v1 就不要重复加
  const endpoint = /\/v1$/.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      ...extraParams,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`DeepSeek ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  if (data.choices?.[0]?.finish_reason === 'length') {
    console.warn(`[DeepSeek] 输出因 max_tokens=${extraParams.max_tokens} 被截断 (model=${model}, reasoning=${data.usage?.completion_tokens_details?.reasoning_tokens ?? '?'})`);
  }
  const choice = data.choices?.[0]?.message ?? {};
  // thinking/reasoner 的正文在 content，思考过程在 reasoning_content
  return choice.content || choice.reasoning_content || '';
} */ }

// ---------- 启发式兜底（没 key 或模型翻车时用） ----------
// 注意：先用"仅己方视角"遮住对手棋子，否则这个机器人等于开挂
function maskedState(state, side) {
  const board = state.board.map(row => row.map(p => {
    if (!p) return null;
    const known = p.owner === side || p.revealed;
    return { owner: p.owner, type: known ? p.type : null, revealed: p.revealed };
  }));
  return { board };
}

export function heuristicMove(state, side) {
  const honest = maskedState(state, side);
  const moves = allLegalMoves(honest, side);
  if (!moves.length) return null;
  const scored = moves.map(m => {
    let score = Math.random() * 0.5;
    const target = honest.board[m.to.y][m.to.x];
    const piece = honest.board[m.from.y][m.from.x];
    const forward = side === BLACK ? m.to.y - m.from.y : m.from.y - m.to.y;

    if (target) {
      if (target.type) {
        const v = judge(piece, target);
        // 已知结果：赢就吃，输就别送
        score += { attackerWins: 7, bothDie: piece.type === '工兵' ? 4 : -2, defenderWins: -9, flagCaptured: 20 }[v] ?? 0;
      } else {
        // 打暗子：用小子试探，大将不轻易冒险
        score += 1.5;
        if (piece.type === '司令') score -= 4;
        if (piece.type === '军长') score -= 2.5;
        if (piece.type === '工兵' || piece.type === '排长') score += 1.5;
      }
    }

    score += forward * 0.25;
    if (piece.type === '工兵') score += 0.8;
    return { ...m, score };
  }).sort((a, b) => b.score - a.score);
  return scored[0];
}

// ---------- 统一入口 ----------
export async function chooseMove(state, side, opts = {}) {
  const { system, user, moves } = buildPrompt(state, side, opts.game ?? {});
  const fullPrompt = `${system}\n\n────────\n\n${user}`;
  const fallback = () => {
    const m = heuristicMove(state, side);
    return m ? { from: m.from, to: m.to, reason: '', source: 'heuristic', prompt: fullPrompt } : null;
  };

  if (!llmStatus().ready) return { ...fallback(), note: '未配置模型密钥，使用启发式棋手' };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await askDeepSeek({ system, user }, opts);
      // 有的模型会把 JSON 包在 ```json 代码块里，或者前面先写一段话——
      // 直接 JSON.parse 会失败，于是掉进兜底。这里先把第一个 {...} 抠出来。
      const json = parseLooseJson(raw);
      const idx = Number(json.move);
      if (!Number.isInteger(idx) || idx < 1 || idx > moves.length) throw new Error(`编号越界: ${json.move}`);
      const m = moves[idx - 1];
      memory.plan = String(json.plan ?? '').slice(0, 60);   // 记住它自己的打算，下一手回灌
      memory.strategy = Array.isArray(json.strategy)
        ? json.strategy.slice(0, 3).map(s => String(s).slice(0, 24))
        : [];
      return {
        from: m.from, to: m.to,
        reason: String(json.reason ?? '').slice(0, 80),
        plan: memory.plan,
        strategy: memory.strategy,
        source: 'llm', prompt: fullPrompt, raw,
        // 决策快照（供落盘复盘）：它当时排在前面的候选 + 它自己的猜测
        candidates: moves.slice(0, 4).map(x => ({
          piece: x.piece, from: x.from, to: x.to, ev: Number(x.ev.toFixed(2)),
        })),
        guess: beliefProbText(),
      };
    } catch (e) {
      if (attempt === 1) {
        const fb = fallback();
        return { ...fb, note: `模型失败：${e.message}` };
      }
    }
  }
  return fallback();
}

