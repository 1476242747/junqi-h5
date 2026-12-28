// 军棋（陆战棋）规则引擎 —— 双人暗棋 + 自动裁判
// 设计要点：
//   1. 引擎只认"真实棋盘"，裁判逻辑（谁看见什么）在 viewFor() 里投影出来
//   2. 所有走法/判定都是确定性函数，可单独测试
//   3. 棋盘几何集中在 geometry 段，铁路网在 RAIL 常量里，改这里就能换版本

export const BLACK = 'black'; // 上方（电脑）
export const RED = 'red';     // 下方（你）
export const COLS = 5;
export const ROWS = 12;

// 交战是否亮明双方棋子。false = 标准暗棋（只报胜负，靠推断）
export const REVEAL_ON_COMBAT = false;

// ---------- 棋子定义 ----------
export const TYPES = {
  司令: { power: 9, count: 1 },
  军长: { power: 8, count: 1 },
  师长: { power: 7, count: 2 },
  旅长: { power: 6, count: 2 },
  团长: { power: 5, count: 2 },
  营长: { power: 4, count: 2 },
  连长: { power: 3, count: 3 },
  排长: { power: 2, count: 3 },
  工兵: { power: 1, count: 3 },
  地雷: { power: 0, count: 3 },   // 不可移动，只有工兵能挖
  炸弹: { power: 0, count: 2 },   // 同归于尽
  军旗: { power: 0, count: 1 },   // 不可移动，被夺即负
};

export const PIECE_COUNTS = Object.fromEntries(
  Object.entries(TYPES).map(([k, v]) => [k, v.count])
);

// ---------- 棋盘几何 ----------
// 全局坐标：x 0..4，y 0..11。y<=5 为上方(black)，y>=6 为下方(red)。
// 每个半场 6 行 × 5 列 = 30 个格，25 枚棋子，空 5 格。

export function sideOf(y) {
  return y <= 5 ? BLACK : RED;
}

// 距离自己底线的行号：0 = 最后一行（大本营所在），5 = 最前线
export function localRow(y) {
  return sideOf(y) === BLACK ? y : ROWS - 1 - y;
}

// 行营：菱形分布（上左、上右、正中、下左、下右）
const CAMPS = new Set([
  // black（上方）
  '1,2', '3,2', '2,3', '1,4', '3,4',
  // red（下方，镜像）
  '1,9', '3,9', '2,8', '1,7', '3,7',
]);

const HQS = new Set(['1,0', '3,0', '1,11', '3,11']);

// 铁路：四条横线（每方第二排 + 前线）+ 左右两条竖线；中线只在 x=0,2,4 通
const RAIL_ROWS = new Set([1, 5, 6, 10]);
const RAIL_COLS = new Set([0, 4]);
const MIDDLE_GAP_X = new Set([0, 2, 4]);   // 能跨过中线的三个通道

export const key = (x, y) => `${x},${y}`;
export const inBoard = (x, y) => x >= 0 && x < COLS && y >= 0 && y < ROWS;
export const isCamp = (x, y) => CAMPS.has(key(x, y));
export const isHQ = (x, y) => HQS.has(key(x, y));
export const isRail = (x, y) => RAIL_ROWS.has(y) || (RAIL_COLS.has(x) && y >= 1 && y <= 10);

// 两个相邻点之间是不是铁路连线
export function isRailEdge(a, b) {
  if (a.x === b.x) {
    if (RAIL_COLS.has(a.x)) {
      // 竖轨只铺到倒数第二排：最后一排（底线）没有铁路，必须停一拍再走一步
      const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
      return lo >= 1 && hi <= 10;
    }
    // 中线缺口处，只有 x=0/2/4 有铁轨跨过
    const ys = new Set([a.y, b.y]);
    if (a.x === 2 && ys.has(5) && ys.has(6) && ys.size === 2) return true;
    return false;
  }
  if (a.y === b.y) return RAIL_ROWS.has(a.y);
  return false;
}

// 中线不能通过的位置（x=1,3 的两侧前线之间没有连线）
export function blockedAcrossMiddle(a, b) {
  if (a.x !== b.x) return false;
  const ys = new Set([a.y, b.y]);
  if (!(ys.has(5) && ys.has(6))) return false;
  return !MIDDLE_GAP_X.has(a.x);
}

// 相邻关系：正交相邻（中线只在三个通道通）；斜线只存在于"行营与相邻兵站/行营之间"
export function areAdjacent(a, b) {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  if (dx === 0 && dy === 1) return !blockedAcrossMiddle(a, b);
  if (dx === 1 && dy === 0) return true;
  if (dx === 1 && dy === 1) return isCamp(a.x, a.y) || isCamp(b.x, b.y);
  return false;
}

export function neighbors(x, y) {
  const out = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (!inBoard(nx, ny)) continue;
      if (areAdjacent({ x, y }, { x: nx, y: ny })) out.push([nx, ny]);
    }
  }
  return out;
}

// 给前端画线用：所有连线（含是否铁路）
export function allEdges() {
  const edges = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      for (const [nx, ny] of neighbors(x, y)) {
        if (nx < x || (nx === x && ny < y)) continue; // 去重
        const a = { x, y }, b = { x: nx, y: ny };
        edges.push({ a, b, rail: isRailEdge(a, b) });
      }
    }
  }
  return edges;
}

// ---------- 状态 ----------
export function emptyBoard() {
  const b = [];
  for (let y = 0; y < ROWS; y++) {
    const row = [];
    for (let x = 0; x < COLS; x++) row.push(null);
    b.push(row);
  }
  return b;
}

let pieceSeq = 0;

export function makePiece(owner, type) {
  return { id: `${owner}-${type}-${++pieceSeq}`, owner, type, revealed: false };
}

export function newState() {
  return {
    board: emptyBoard(),
    turn: RED,
    winner: null,
    phase: 'setup', // setup | play | over
    log: [],
    lastEvents: [],
    moveNo: 0,
    flagRevealed: { [RED]: false, [BLACK]: false },
  };
}

// ---------- 布阵校验 ----------
export function validateSetup(placements, owner) {
  const errors = [];
  const cells = new Set();
  const counts = {};

  for (const p of placements) {
    const { x, y, type } = p;
    if (!TYPES[type]) { errors.push(`未知棋子类型：${type}`); continue; }
    if (!inBoard(x, y)) { errors.push(`坐标越界：${x},${y}`); continue; }
    if (sideOf(y) !== owner) { errors.push(`${type} 放在了对手半场 (${x},${y})`); continue; }
    const k = key(x, y);
    if (cells.has(k)) { errors.push(`格子重复：${x},${y}`); continue; }
    cells.add(k);
    counts[type] = (counts[type] || 0) + 1;

    if (isCamp(x, y)) errors.push(`行营里不能放棋子：${type} (${x},${y})`);
    if (type === '军旗' && !isHQ(x, y)) errors.push('军旗必须放在大本营');
    if (type === '地雷' && localRow(y) > 1) errors.push('地雷只能放在后两排');
    if (type === '炸弹' && localRow(y) === 5) errors.push('炸弹不能放在最前线');
  }

  for (const [type, def] of Object.entries(TYPES)) {
    const got = counts[type] || 0;
    if (got !== def.count) errors.push(`${type} 数量不对：${got}/${def.count}`);
  }
  const flags = placements.filter(p => p.type === '军旗').length;
  if (flags !== 1) errors.push(`军旗数量不对：${flags}/1`);

  return { ok: errors.length === 0, errors };
}

export function placeAll(state, owner, placements) {
  for (const p of placements) {
    state.board[p.y][p.x] = makePiece(owner, p.type);
  }
}

// 随机布阵：合法 + 有章法（大子在前中段、地雷守底线、尽量不留死角）
// 生成多套，挑"卡死子最少"的那套
export function randomSetup(owner) {
  // 生成若干候选，但**不取"罚分最低的唯一那一个"**。
  // 以前取唯一最优，结果 24 个候选里只要混进一个"零罚分"的固定形状，
  // 就永远选它——雷型、旗位全都固化了（实测 300 局里 294 局雷全在最后一排）。
  // 改成：把罚分接近最优的候选都留着，随机挑一个。
  const cands = [];
  let bestPenalty = Infinity;
  for (let attempt = 0; attempt < 24; attempt++) {
    const cand = buildFormation(owner);
    const p = formationPenalty(cand, owner);
    cands.push({ cand, p });
    if (p < bestPenalty) bestPenalty = p;
    if (bestPenalty === 0 && cands.length >= 8) break;   // 已经够多好候选就不用再算了
  }
  const good = cands.filter(c => c.p <= bestPenalty + 1.5);
  const pick = good[Math.floor(Math.random() * good.length)] || cands[0];
  return pick.cand;
}

function ownCells(owner) {
  const out = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (sideOf(y) !== owner || isCamp(x, y)) continue;
      out.push([x, y]);
    }
  }
  return out;
}

function buildFormation(owner) {
  const frontRow = owner === BLACK ? 0 : ROWS - 1;
  const hqCells = [[1, frontRow], [3, frontRow]];
  const flagCell = hqCells[Math.random() < 0.5 ? 0 : 1];

  const used = new Set([key(flagCell[0], flagCell[1])]);
  const out = [{ x: flagCell[0], y: flagCell[1], type: '军旗' }];
  const all = ownCells(owner);
  const free = () => all.filter(([x, y]) => !used.has(key(x, y)));
  const place = (cell, type) => {
    used.add(key(cell[0], cell[1]));
    out.push({ x: cell[0], y: cell[1], type });
  };
  const pick = (filter) => {
    const pool = free().filter(([x, y]) => filter(x, y));
    if (!pool.length) return null;
    return pool[Math.floor(Math.random() * pool.length)];
  };

  // ① 地雷：按"阵型"随机布，不要永远三雷贴底线
  // 以前固定是"2 枚贴旗 + 1 枚底线"，三颗雷全在后两排的同一行——
  // 对手挖开一行就能反推旗位。现在有四种雷型随机出：
  //   classic  三雷夹旗      （2 枚贴旗 + 1 枚底线远处）
  //   second   前压雷        （1 枚贴旗 + 2 枚倒数第二排）
  //   spread   散雷          （1 枚贴旗 + 1 枚第二排 + 1 枚底线远处）
  //   openGate 空门雷        （0 枚贴旗 + 2 枚第二排 + 1 枚底线远处 —— 靠"旗前有守卫"骗人）
  const backRowAll = all.filter(([x, y]) => localRow(y) === 0 && !used.has(key(x, y)));
  const secondRowAll = all.filter(([x, y]) => localRow(y) === 1 && !used.has(key(x, y)));
  const adjacentBack = backRowAll.filter(([x]) => Math.abs(x - flagCell[0]) === 1);
  const farBack = backRowAll.filter(([x]) => Math.abs(x - flagCell[0]) !== 1);
  const takeRandom = (arr) => (arr.length ? arr.splice(Math.floor(Math.random() * arr.length), 1)[0] : null);
  const archetypes = [
    { name: 'classic', adj: 2, second: 0, far: 1 },
    { name: 'second', adj: 1, second: 2, far: 0 },
    { name: 'spread', adj: 1, second: 1, far: 1 },
    { name: 'openGate', adj: 0, second: 2, far: 1 },
  ];
  const arch = archetypes[Math.floor(Math.random() * archetypes.length)];
  const mineCells = [];
  for (let i = 0; i < arch.adj; i++) { const c = takeRandom(adjacentBack); if (c) mineCells.push(c); }
  for (let i = 0; i < arch.second; i++) { const c = takeRandom(secondRowAll); if (c) mineCells.push(c); }
  for (let i = 0; i < arch.far; i++) { const c = takeRandom(farBack); if (c) mineCells.push(c); }
  // 兜底：无论阵型怎么选，雷必须凑够 3 颗
  while (mineCells.length < 3) {
    const c = takeRandom(backRowAll) || takeRandom(secondRowAll);
    if (!c) break;
    mineCells.push(c);
  }
  for (const c of mineCells) place(c, '地雷');

  // ①.5 旗区必须有一枚"能动的盾"，但**不固定在旗正前方**
  // （固定站位等于告诉对手"这格后面是旗"）
  let guardType = null;
  let decoyType = null;
  const guardCandidates = [
    [flagCell[0], flagCell[1] + (owner === BLACK ? 1 : -1)],   // 正前方
    [flagCell[0] + 1, flagCell[1]],                             // 侧翼
    [flagCell[0] - 1, flagCell[1]],
  ].filter(([x, y]) => x >= 0 && x < COLS && y >= 0 && y < ROWS && !used.has(key(x, y)));
  if (guardCandidates.length) {
    const [gx, gy] = guardCandidates[Math.floor(Math.random() * guardCandidates.length)];
    guardType = ['团长', '营长', '连长'][Math.floor(Math.random() * 3)];
    place([gx, gy], guardType);
  }

  // ①.6 假旗：另一个大本营前也放一枚子（60% 概率）
  // 两个大本营看起来都有人守，对手就不能靠"哪边有盾"反推旗位
  if (Math.random() < 0.6) {
    const otherX = flagCell[0] === 1 ? 3 : 1;
    const decoyY = flagCell[1] + (owner === BLACK ? 1 : -1);
    if (decoyY >= 0 && decoyY < ROWS && !used.has(key(otherX, decoyY))) {
      decoyType = ['连长', '排长', '营长'][Math.floor(Math.random() * 3)];
      place([otherX, decoyY], decoyType);
    }
  }

  // ② 司令：除最后两排外（local 2~5）全格等概率随机安置
  {
    const cmdCell = pick((x, y) => [2, 3, 4, 5].includes(localRow(y)));
    if (cmdCell) place(cmdCell, '司令');
  }

  // ③ 炸弹：中段（local 2~3），别贴底线
  for (let i = 0; i < 2; i++) {
    const c = pick((x, y) => [2, 3].includes(localRow(y)));
    if (c) place(c, '炸弹');
  }

  // ④ 其余大子：中前段（local 2~4），保证能出去
  for (const type of ['军长', '师长', '师长', '旅长', '旅长']) {
    const c = pick((x, y) => [2, 3, 4].includes(localRow(y)))
      || pick((x, y) => [1, 2, 3, 4, 5].includes(localRow(y)));
    if (c) place(c, type);
  }

  // ④ 其余：优先中前段，再填剩下的（旗前盾/假旗已经从这堆里挪走，保持总数 25）
  let rest = ['团长', '团长', '营长', '营长', '连长', '连长', '连长',
    '排长', '排长', '排长', '工兵', '工兵', '工兵'];
  for (const usedType of [guardType, decoyType]) {
    if (!usedType) continue;
    const i = rest.indexOf(usedType);
    if (i >= 0) rest = rest.filter((_, k) => k !== i);
  }
  for (const type of rest) {
    let c = pick((x, y) => [2, 3, 4, 5].includes(localRow(y)))
      || pick(() => true);
    if (c) place(c, type);
  }
  return out;
}

// 判断某个己方非雷非旗棋子是否被己方地雷/军旗/大本营结构性死锁在后两排（无法离开后两排到达前线）
function isStructurallyTrapped(board, owner, sx, sy) {
  if (isHQ(sx, sy)) return true;
  if (localRow(sy) >= 2) return false;
  const seen = new Set([key(sx, sy)]);
  const q = [[sx, sy]];
  while (q.length) {
    const [cx, cy] = q.shift();
    if (localRow(cy) >= 2) return false;
    for (const [nx, ny] of neighbors(cx, cy)) {
      if (!inBoard(nx, ny) || sideOf(ny) !== owner || isHQ(nx, ny)) continue;
      const k = key(nx, ny);
      if (seen.has(k)) continue;
      const np = board[ny][nx];
      if (np && np.owner === owner && (np.type === '地雷' || np.type === '军旗')) continue;
      seen.add(k);
      q.push([nx, ny]);
    }
  }
  return true;
}

// 阵型评分：有多少枚能动不了的子（越小越好），大子被困重罚
function formationPenalty(placements, owner) {
  const board = emptyBoard();
  for (const p of placements) board[p.y][p.x] = { owner, type: p.type, revealed: false };
  const temp = { board };
  const KEY_TYPES = new Set(['司令', '军长', '师长', '旅长', '炸弹', '工兵']);
  let penalty = 0;
  for (const p of placements) {
    if (p.type === '地雷' || p.type === '军旗') continue;
    if (KEY_TYPES.has(p.type) && isStructurallyTrapped(board, owner, p.x, p.y)) {
      penalty += 10;
      continue;
    }
    if (isHQ(p.x, p.y)) continue;                       // 大本营本来就动不了
    if (legalMoves(temp, p.x, p.y).length === 0) {
      penalty += KEY_TYPES.has(p.type) ? 1.5 : 0.5;
    }
  }
  // 工兵不该塞进大本营：大本营进得去出不来，而工兵是最需要跑（挖雷/夺旗）的兵种
  for (const p of placements) {
    if (p.type === '工兵' && isHQ(p.x, p.y)) penalty += 3;
  }
  // 军旗四面（正交）必须有至少一枚能动子护着，否则就是"裸旗"，对方一步就到
  const flag = placements.find(p => p.type === '军旗');
  if (flag) {
    let mobileGuards = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = flag.x + dx, y = flag.y + dy;
      if (!inBoard(x, y)) continue;
      const q = board[y][x];
      if (q && q.owner === owner && q.type !== '地雷') mobileGuards++;
    }
    if (mobileGuards === 0) penalty += 8;
  }
  return penalty;
}

// ---------- 走法生成 ----------
function pieceAt(state, x, y) {
  return inBoard(x, y) ? state.board[y][x] : null;
}

function canLand(state, owner, x, y) {
  const p = pieceAt(state, x, y);
  if (!p) return true;
  if (p.owner === owner) return false;
  if (isCamp(x, y)) return false; // 行营内的棋子不可被攻击
  return true;
}

function canPass(state, x, y) {
  return inBoard(x, y) && !pieceAt(state, x, y);
}

// 返回该格上棋子的所有合法落点
export function legalMoves(state, x, y) {
  const piece = pieceAt(state, x, y);
  if (!piece) return [];
  if (piece.type === '地雷' || piece.type === '军旗') return [];
  if (isHQ(x, y)) return []; // 进了大本营就不能再动
  const owner = piece.owner;
  const dests = new Map();

  // 1) 普通一步（含行营相关的斜线）
  for (const [nx, ny] of neighbors(x, y)) {
    if (canLand(state, owner, nx, ny)) dests.set(key(nx, ny), [nx, ny]);
  }

  // 2) 铁路（只沿真实画出来的铁轨走）
  const here = { x, y };
  if (piece.type === '工兵') {
    // 工兵：沿铁路网任意行走，可拐弯；遇到敌子可以吃掉，但不能穿过
    const seen = new Set([key(x, y)]);
    const queue = [[x, y]];
    while (queue.length) {
      const [cx, cy] = queue.shift();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (!inBoard(nx, ny)) continue;
        if (!isRailEdge({ x: cx, y: cy }, { x: nx, y: ny })) continue;
        const k = key(nx, ny);
        if (seen.has(k)) continue;
        seen.add(k);
        if (!canPass(state, nx, ny)) {
          // 被挡住：能吃掉就记为落点，但不再往前延伸
          if (canLand(state, owner, nx, ny)) dests.set(k, [nx, ny]);
          continue;
        }
        queue.push([nx, ny]);
        if (canLand(state, owner, nx, ny)) dests.set(k, [nx, ny]);
      }
    }
  } else {
    // 其它棋子：沿铁路直线走，不能拐弯，不能跨越
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let cx = x + dx, cy = y + dy;
      if (!inBoard(cx, cy) || !isRailEdge(here, { x: cx, y: cy })) continue;
      while (true) {
        if (!canPass(state, cx, cy)) {
          if (canLand(state, owner, cx, cy)) dests.set(key(cx, cy), [cx, cy]);
          break;
        }
        dests.set(key(cx, cy), [cx, cy]);
        const nx = cx + dx, ny = cy + dy;
        if (!inBoard(nx, ny) || !isRailEdge({ x: cx, y: cy }, { x: nx, y: ny })) break;
        cx = nx; cy = ny;
      }
    }
  }

  // 终点不能是自己脚下
  dests.delete(key(x, y));
  return [...dests.values()];
}

export function allLegalMoves(state, owner) {
  const out = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = state.board[y][x];
      if (!p || p.owner !== owner) continue;
      for (const [tx, ty] of legalMoves(state, x, y)) {
        out.push({ from: { x, y }, to: { x: tx, y: ty }, piece: p.type });
      }
    }
  }
  return out;
}

// ---------- 裁决 ----------
// 返回 'attackerWins' | 'defenderWins' | 'bothDie' | 'flagCaptured'
export function judge(attacker, defender) {
  if (defender.type === '军旗') return 'flagCaptured';
  if (defender.type === '地雷') {
    if (attacker.type === '工兵') return 'attackerWins'; // 挖雷，工兵存活
    if (attacker.type === '炸弹') return 'bothDie';
    return 'defenderWins'; // 撞雷者亡，雷还在
  }
  if (attacker.type === '炸弹' || defender.type === '炸弹') return 'bothDie';
  const a = TYPES[attacker.type].power;
  const d = TYPES[defender.type].power;
  if (a > d) return 'attackerWins';
  if (a < d) return 'defenderWins';
  return 'bothDie';
}

// ---------- 执行走子 ----------
export function applyMove(state, from, to) {
  const { x, y } = from;
  const piece = pieceAt(state, x, y);
  if (!piece) return { ok: false, error: '起点没有棋子' };
  if (piece.owner !== state.turn) return { ok: false, error: '没轮到你走' };
  const legal = legalMoves(state, x, y).some(([mx, my]) => mx === to.x && my === to.y);
  if (!legal) return { ok: false, error: '这一步不合法' };

  const events = [];
  const target = pieceAt(state, to.x, to.y);
  // 走子之前先记下"谁还有司令"——之后才能判断这一手有没有把它弄没
  if (!state.sawCommander) state.sawCommander = { red: false, black: false };
  for (const side of [RED, BLACK]) {
    if (state.sawCommander[side]) continue;
    if (state.board.some(row => row.some(p => p && p.owner === side && p.type === '司令'))) {
      state.sawCommander[side] = true;
    }
  }
  // 事件只存结构化信息，文字在 viewFor 里按视角生成（否则会泄露暗子身份）
  const actorBefore = { owner: piece.owner, type: piece.type, revealed: piece.revealed };

  if (!target) {
    state.board[to.y][to.x] = piece;
    state.board[y][x] = null;
    events.push({ kind: 'move', actor: actorBefore, from: { x, y }, to: { x: to.x, y: to.y } });
  } else {
    const verdict = judge(piece, target);
    // 暗棋规矩：交战只报胜负，不亮身份。想玩"亮子"版本把这里改成 true
    if (REVEAL_ON_COMBAT) {
      target.revealed = true;
      piece.revealed = true;
    }
    const act = { owner: piece.owner, type: piece.type, revealed: piece.revealed };
    const tgt = { owner: target.owner, type: target.type, revealed: target.revealed };

    if (verdict === 'flagCaptured') {
      state.board[to.y][to.x] = piece;
      state.board[y][x] = null;
      state.winner = piece.owner;
      state.phase = 'over';
      revealAll(state);   // 终局亮底
      events.push({ kind: 'flag', actor: act, target: tgt, winner: piece.owner, from: { x, y }, to: { x: to.x, y: to.y } });
      // 夺旗也要进战报、也要计数（之前这里直接 return，导致这一手凭空消失）
      state.moveNo++;
      state.lastEvents = events;
      state.log.push(...events.map(e => ({ ...e, no: state.moveNo })));
      return { ok: true, events };
    }

    if (verdict === 'attackerWins') {
      state.board[to.y][to.x] = piece;
      state.board[y][x] = null;
    } else if (verdict === 'defenderWins') {
      state.board[y][x] = null; // 进攻方阵亡，原地空出
    } else {
      state.board[to.y][to.x] = null;
      state.board[y][x] = null;
    }

    events.push({ kind: 'fight', actor: act, target: tgt, verdict, from: { x, y }, to: { x: to.x, y: to.y } });
  }

  // 司令阵亡 → 军旗亮出。
  // 不按"这一手是谁死了"判断，而是**直接看棋盘上还剩不剩司令**——
  // 这样任何路径（对子、被炸弹换、被吃掉）都不会漏亮旗。
  // 用 sawCommander 记录"曾经在场"，避免测试用的残缺棋盘一开局就被判阵亡。
  if (!state.sawCommander) state.sawCommander = { red: false, black: false };
  for (const side of [RED, BLACK]) {
    const commanderAlive = state.board.some(row => row.some(p => p && p.owner === side && p.type === '司令'));
    if (commanderAlive) { state.sawCommander[side] = true; continue; }
    if (!state.sawCommander[side]) continue;      // 棋盘上从来没有司令 → 不算阵亡
    if (state.flagRevealed[side]) continue;
    state.flagRevealed[side] = true;
    for (let yy = 0; yy < ROWS; yy++) {
      for (let xx = 0; xx < COLS; xx++) {
        const p = state.board[yy][xx];
        if (p && p.owner === side && p.type === '军旗') p.revealed = true;
      }
    }
    events.push({ kind: 'reveal', side });
  }

  state.moveNo++;
  state.turn = state.turn === RED ? BLACK : RED;
  state.lastEvents = events;
  state.log.push(...events.map(e => ({ ...e, no: state.moveNo })));

  finish(state, events);
  return { ok: true, events };
}

// 把一条事件渲染成"某个视角能看"的中文
export function eventText(e, side) {
  const who = (p) => {
    if (!p) return '?';
    const visible = p.owner === side || p.revealed;
    if (!visible) return p.owner === RED ? '红方一子' : '蓝方一子';
    return (p.owner === RED ? '红' : '蓝') + p.type;
  };
  const sideName = (s) => (s === RED ? '红方' : '蓝方');

  switch (e.kind) {
    case 'move':
      return `${who(e.actor)} 从 (${e.from.x},${e.from.y}) 走到 (${e.to.x},${e.to.y})`;
    case 'fight': {
      const detail = { attackerWins: '进攻方胜', defenderWins: '防守方胜', bothDie: '同归于尽' }[e.verdict];
      return `${who(e.actor)} 攻 ${who(e.target)} → ${detail}`;
    }
    case 'flag':
      return `${who(e.actor)} 夺得军旗！${sideName(e.winner)}获胜`;
    case 'reveal':
      return `${sideName(e.side)}司令阵亡，军旗亮出`;
    case 'stuck':
      return `${sideName(e.side)}无子可动，${sideName(e.winner)}获胜`;
    default:
      return e.text ?? '';
  }
}

// 给前端做动画用的结构化事件（同样按视角屏蔽暗子身份）
export function eventData(e, side) {
  const vis = (p) => {
    if (!p) return null;
    const visible = p.owner === side || p.revealed;
    return { owner: p.owner, type: visible ? p.type : null };
  };
  switch (e.kind) {
    case 'move':
      return { kind: 'move', from: e.from, to: e.to, actor: vis(e.actor) };
    case 'fight':
      return {
        kind: 'fight', from: e.from, to: e.to,
        actor: vis(e.actor), target: vis(e.target), verdict: e.verdict,
      };
    case 'flag':
      return { kind: 'flag', from: e.from, to: e.to, actor: vis(e.actor), winner: e.winner };
    default:
      return { kind: e.kind, side: e.side, winner: e.winner };
  }
}

// 终局亮底：把双方所有棋子翻明，方便复盘
export function revealAll(state) {
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = state.board[y][x];
      if (p) p.revealed = true;
    }
  }
}

function finish(state, events) {
  if (state.winner) return;
  const moves = allLegalMoves(state, state.turn);
  if (moves.length === 0) {
    state.winner = state.turn === RED ? BLACK : RED;
    state.phase = 'over';
    revealAll(state);   // 终局亮底
    events.push({ kind: 'stuck', side: state.turn, winner: state.winner });
    state.log.push(...events.map(e => ({ ...e, no: state.moveNo })));
  }
}

// ---------- 视角投影（裁判） ----------
// 只给该方"他能合法知道"的信息：自家棋子全亮，对手未暴露的棋子是 null
export function viewFor(state, side) {
  const board = [];
  for (let y = 0; y < ROWS; y++) {
    const row = [];
    for (let x = 0; x < COLS; x++) {
      const p = state.board[y][x];
      row.push({
        x, y,
        camp: isCamp(x, y),
        hq: isHQ(x, y),
        rail: isRail(x, y),
        piece: p
          ? (p.owner === side || p.revealed
            ? { owner: p.owner, type: p.type, revealed: true }
            : { owner: p.owner, type: null, revealed: false })
          : null,
      });
    }
    board.push(row);
  }

  // 对手还剩哪些未知子：总数减去已暴露的（这是可以合法推算的）
  const unknown = {};
  for (const [type, count] of Object.entries(PIECE_COUNTS)) unknown[type] = count;
  const seen = {};
  let enemyOnBoard = 0;
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = state.board[y][x];
      if (!p || p.owner === side) continue;
      enemyOnBoard++;
      if (p.revealed) seen[p.type] = (seen[p.type] || 0) + 1;
    }
  }
  for (const [type, n] of Object.entries(seen)) {
    unknown[type] = Math.max(0, (unknown[type] || 0) - n);
  }

  // 关键：对方军旗亮了 = 对方司令已经阵亡，这一枚必须从"还剩的棋子"里划掉
  const other = side === RED ? BLACK : RED;
  if (state.flagRevealed[other] && (seen['司令'] || 0) < 1) {
    unknown['司令'] = Math.max(0, unknown['司令'] - 1);
  }

  return {
    side,
    turn: state.turn,
    phase: state.phase,
    winner: state.winner,
    moveNo: state.moveNo,
    board,
    enemyUnknown: unknown,
    enemyOnBoard,
    enemyCommanderDead: Boolean(state.flagRevealed[other]),
    myCommanderDead: Boolean(state.flagRevealed[side]),
    flagRevealed: state.flagRevealed,
    log: state.log.slice(-30).map(e => ({ kind: e.kind, no: e.no, text: eventText(e, side) })),
    lastEvents: state.lastEvents.map(e => ({ kind: e.kind, text: eventText(e, side) })),
  };
}

// ---------- 数学级破雷夺旗可达性 & 死和判定 ----------
export function canBreakToFlag(state, attackerSide) {
  const defenderSide = attackerSide === RED ? BLACK : RED;
  let fx = -1;
  let fy = -1;
  for (let y = 0; y < ROWS && fx < 0; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = state.board[y][x];
      if (p && p.owner === defenderSide && p.type === '军旗') {
        fx = x;
        fy = y;
        break;
      }
    }
  }
  if (fx < 0) {
    return { canBreak: true, minMines: 0, engCount: 0, bombCount: 0, mobileCount: 0 };
  }

  let mobileCount = 0;
  let engCount = 0;
  let bombCount = 0;
  const dist = Array.from({ length: ROWS }, () => Array(COLS).fill(Infinity));
  const deque = [];

  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = state.board[y][x];
      if (!p || p.owner !== attackerSide) continue;
      if (isHQ(x, y) || p.type === '地雷' || p.type === '军旗') continue;
      mobileCount++;
      if (p.type === '工兵') engCount++;
      else if (p.type === '炸弹') bombCount++;
      dist[y][x] = 0;
      deque.push([x, y]);
    }
  }

  if (mobileCount === 0) {
    return { canBreak: false, reason: '无子可动', minMines: Infinity, engCount: 0, bombCount: 0, mobileCount: 0 };
  }

  while (deque.length > 0) {
    const [cx, cy] = deque.shift();
    if (isHQ(cx, cy)) continue;
    const curD = dist[cy][cx];
    for (const [nx, ny] of neighbors(cx, cy)) {
      if (isHQ(nx, ny) && !(nx === fx && ny === fy)) continue;
      const np = state.board[ny][nx];
      if (np && np.owner === attackerSide && (np.type === '地雷' || np.type === '军旗' || isHQ(nx, ny))) continue;
      const w = (np && np.owner === defenderSide && np.type === '地雷') ? 1 : 0;
      const nd = curD + w;
      if (nd < dist[ny][nx]) {
        dist[ny][nx] = nd;
        if (w === 0) deque.unshift([nx, ny]);
        else deque.push([nx, ny]);
      }
    }
  }

  const minMines = dist[fy][fx];
  const canBreak = (minMines === 0 && mobileCount >= 1)
    || (minMines < Infinity && (engCount >= 1 || (bombCount >= minMines && mobileCount >= minMines + 1)));
  return { canBreak, minMines, engCount, bombCount, mobileCount };
}

export function checkDeadDraw(state) {
  const redInfo = canBreakToFlag(state, RED);
  const blackInfo = canBreakToFlag(state, BLACK);
  return {
    isDeadDraw: !redInfo.canBreak && !blackInfo.canBreak,
    redCanBreak: redInfo.canBreak,
    blackCanBreak: blackInfo.canBreak,
    redInfo,
    blackInfo,
  };
}
