// 军棋迭代加深 Alpha-Beta + 静态吃子延伸（Quiescence）博弈搜索引擎
// 支持：
//   1. 全明 / 全亮残局（Exact）：单确定棋盘 4~6 层迭代加深搜索（< 180ms）
//   2. 暗棋 / 半明牌（PIMC）：多采样世界并行 2~3 层 Alpha-Beta 期望搜索
// 内部使用 60 格 Int8Array + 原地 Make/Unmake + 置换表（Zobrist）+ 杀手启发，零热路径对象分配。

import { BLACK, RED, isCamp, isHQ, isRail, isRailEdge, areAdjacent } from './engine.mjs';

// 浏览器 Web Worker 版高性能 Rust WASM 搜索引擎（256n V4 NNUE + PVS + LMR + History）
let wasmEx = null;
let wasmInitPromise = null;

export async function initWasm(wasmUrl = new URL('./junqi_engine.wasm', import.meta.url)) {
  if (wasmEx) return true;
  if (wasmInitPromise) return wasmInitPromise;
  wasmInitPromise = (async () => {
    try {
      const resp = await fetch(wasmUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(buf, {
        env: { host_now_ms: () => performance.now() },
      });
      wasmEx = instance.exports;
      return true;
    } catch (e) {
      console.warn('[junqi-wasm] 加载失败，退回 JS Alpha-Beta：', e);
      wasmEx = null;
      return false;
    }
  })();
  return wasmInitPromise;
}

export function isWasmReady() { return Boolean(wasmEx); }

const TYPE_TO_CODE = {
  工兵: 1, 排长: 2, 连长: 3, 营长: 4, 团长: 5,
  旅长: 6, 师长: 7, 军长: 8, 司令: 9, 炸弹: 10, 地雷: 11, 军旗: 12,
};
export const CODE_TO_TYPE = [
  null, '工兵', '排长', '连长', '营长', '团长',
  '旅长', '师长', '军长', '司令', '炸弹', '地雷', '军旗',
];

// 静态评估子力分（100 = 1.0 分，与 bot.mjs 分制对齐）
const MAT = new Int32Array([
  0,    // 0: empty
  320,  // 1: 工兵（珍贵：能挖雷能铁路拐弯）
  180,  // 2: 排长
  260,  // 3: 连长
  350,  // 4: 营长
  450,  // 5: 团长
  570,  // 6: 旅长
  710,  // 7: 师长
  880,  // 8: 军长
  1120, // 9: 司令（阵亡亮旗，战略溢价高）
  520,  // 10: 炸弹
  240,  // 11: 地雷
  0,    // 12: 军旗（被夺直接判胜负 ±100000）
]);

const MATE = 100000;
const INF = 1000000;

// 可进化的静态局面估值权重（经 128 局本机 0-Token 对称自对弈筛选：Commander-Safe 40 局 19-16 胜出）
export const DEFAULT_EVAL_WEIGHTS = {
  flagRevPenalty: 260,  // 司令阵亡亮旗惩罚（强化护司令）
  lastEngBonus: 160,    // 敌有雷时最后一枚工兵的战略溢价
  bombCmdBonus: 190,    // 敌司令健在时炸弹的战略溢价
  campEnemy: 55,        // 大子/炸弹占领敌方半场行营
  campOwn: 32,          // 大子/炸弹占领己方半场行营
  flagGateRev: 380,     // 敌旗已亮时贴脸敌旗门加分
  flagGateHidden: 210,  // 敌旗未亮时贴脸敌旗门加分
  advScale: 5,          // 中大子前压推进系数（稳健不盲冲）
};
let EW = { ...DEFAULT_EVAL_WEIGHTS };
export function getEvalWeights() { return { ...EW }; }
export function setEvalWeights(next = {}) {
  EW = { ...EW, ...next };
}

// ---------- 预计算棋盘几何表（60 格） ----------
const IS_CAMP = new Uint8Array(60);
const IS_HQ = new Uint8Array(60);
const IS_RAIL = new Uint8Array(60);
const ADJ = Array.from({ length: 60 }, () => []);
const RAIL_ADJ = Array.from({ length: 60 }, () => []);
// 非工兵的 4 个直线铁路方向射线：RAIL_RAYS[sq] = [ [sq1, sq2, ...], ... ]
const RAIL_RAYS = Array.from({ length: 60 }, () => []);

for (let y = 0; y < 12; y++) {
  for (let x = 0; x < 5; x++) {
    const sq = y * 5 + x;
    IS_CAMP[sq] = isCamp(x, y) ? 1 : 0;
    IS_HQ[sq] = isHQ(x, y) ? 1 : 0;
    IS_RAIL[sq] = isRail(x, y) ? 1 : 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx > 4 || ny < 0 || ny > 11) continue;
        if (areAdjacent({ x, y }, { x: nx, y: ny })) {
          ADJ[sq].push(ny * 5 + nx);
        }
      }
    }
    if (IS_RAIL[sq]) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx > 4 || ny < 0 || ny > 11) continue;
        if (isRailEdge({ x, y }, { x: nx, y: ny })) {
          RAIL_ADJ[sq].push(ny * 5 + nx);
          // 构造该方向直线射线
          const ray = [];
          let cx = x, cy = y;
          while (true) {
            const tx = cx + dx, ty = cy + dy;
            if (tx < 0 || tx > 4 || ty < 0 || ty > 11) break;
            if (!isRailEdge({ x: cx, y: cy }, { x: tx, y: ty })) break;
            ray.push(ty * 5 + tx);
            cx = tx; cy = ty;
          }
          if (ray.length) RAIL_RAYS[sq].push(ray);
        }
      }
    }
  }
}

// ---------- Zobrist 哈希表（双 32 位，零 BigInt 分配） ----------
let rngState = 0x9e3779b9;
function nextRand32() {
  let x = rngState | 0;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  rngState = x;
  return x >>> 0;
}
// 60 格 × 25 种状态（-12..+12 映射为 0..24）
const Z_HI = new Uint32Array(60 * 25);
const Z_LO = new Uint32Array(60 * 25);
for (let i = 0; i < 60 * 25; i++) {
  Z_HI[i] = nextRand32();
  Z_LO[i] = nextRand32();
}
const Z_TURN_HI = nextRand32();
const Z_TURN_LO = nextRand32();
const Z_FLAG_HI = [nextRand32(), nextRand32()];
const Z_FLAG_LO = [nextRand32(), nextRand32()];

// 置换表（65536 槽，扁平数组零对象分配）
const TT_SIZE = 1 << 16;
const TT_MASK = TT_SIZE - 1;
const TT_HI = new Uint32Array(TT_SIZE);
const TT_LO = new Uint32Array(TT_SIZE);
const TT_DEPTH = new Int8Array(TT_SIZE);
const TT_FLAG = new Uint8Array(TT_SIZE); // 0=empty, 1=exact, 2=lower, 3=upper
const TT_SCORE = new Int32Array(TT_SIZE);
const TT_MOVE = new Uint16Array(TT_SIZE); // (from << 6) | to

function clearTT() {
  TT_FLAG.fill(0);
}

// ---------- 裁决函数（纯整数） ----------
// 返回：1=攻胜, -1=守胜, 0=同归于尽, 2=夺旗
function judgeCode(att, def) {
  if (def === 12) return 2;
  if (att === 10 || def === 10) return 0;
  if (def === 11) return att === 1 ? 1 : -1;
  if (att > def) return 1;
  if (att < def) return -1;
  return 0;
}

// ---------- 状态编码 ----------
function encodeBoard(state, world = null, perspectiveSide = BLACK) {
  const board = new Int8Array(60);
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = state.board[y][x];
      if (!p) continue;
      let type = p.type;
      if (world && p.owner !== perspectiveSide) {
        const wt = world.get(`${x},${y}`);
        if (wt) type = wt;
      }
      const code = TYPE_TO_CODE[type] || 0;
      board[y * 5 + x] = p.owner === BLACK ? code : -code;
    }
  }
  return board;
}

function computeHash(board, sideSign, bFlagRev, rFlagRev) {
  let hi = 0, lo = 0;
  for (let sq = 0; sq < 60; sq++) {
    const v = board[sq];
    if (v !== 0) {
      const idx = sq * 25 + (v + 12);
      hi = (hi ^ Z_HI[idx]) >>> 0;
      lo = (lo ^ Z_LO[idx]) >>> 0;
    }
  }
  if (sideSign < 0) { hi = (hi ^ Z_TURN_HI) >>> 0; lo = (lo ^ Z_TURN_LO) >>> 0; }
  if (bFlagRev) { hi = (hi ^ Z_FLAG_HI[0]) >>> 0; lo = (lo ^ Z_FLAG_LO[0]) >>> 0; }
  if (rFlagRev) { hi = (hi ^ Z_FLAG_HI[1]) >>> 0; lo = (lo ^ Z_FLAG_LO[1]) >>> 0; }
  return [hi, lo];
}

// ---------- 高速走法生成 ----------
// 走法编码为 16-bit 整数：(from << 6) | to
const BFS_VIS = new Uint16Array(60);
const BFS_Q = new Uint8Array(60);
let bfsToken = 1;

function genMoves(board, sideSign, outMoves, capturesOnly = false) {
  let count = 0;
  for (let sq = 0; sq < 60; sq++) {
    const p = board[sq];
    if (p === 0 || (sideSign > 0 ? p < 0 : p > 0)) continue;
    const type = p > 0 ? p : -p;
    if (type === 11 || type === 12 || IS_HQ[sq]) continue;

    // 1. 普通相邻格
    const adj = ADJ[sq];
    for (let i = 0; i < adj.length; i++) {
      const nsq = adj[i];
      const t = board[nsq];
      if (t === 0) {
        if (!capturesOnly) outMoves[count++] = (sq << 6) | nsq;
      } else if ((sideSign > 0 ? t < 0 : t > 0) && !IS_CAMP[nsq]) {
        outMoves[count++] = (sq << 6) | nsq;
      }
    }

    // 2. 铁路走法
    if (!IS_RAIL[sq]) continue;
    if (type === 1) {
      // 工兵 BFS 铁路拐弯（去掉已由相邻格生成的 1 步，用 bfsToken 去重）
      bfsToken = (bfsToken + 1) & 0xffff;
      if (bfsToken === 0) { BFS_VIS.fill(0); bfsToken = 1; }
      const tok = bfsToken;
      BFS_VIS[sq] = tok;
      let head = 0, tail = 0;
      // 标记直接相邻的已加入避免重复
      const directAdj = ADJ[sq];
      BFS_Q[tail++] = sq;
      while (head < tail) {
        const cur = BFS_Q[head++];
        const radj = RAIL_ADJ[cur];
        for (let i = 0; i < radj.length; i++) {
          const nsq = radj[i];
          if (BFS_VIS[nsq] === tok) continue;
          BFS_VIS[nsq] = tok;
          const t = board[nsq];
          const isDirect = cur === sq && directAdj.includes(nsq);
          if (t === 0) {
            BFS_Q[tail++] = nsq;
            if (!capturesOnly && !isDirect) outMoves[count++] = (sq << 6) | nsq;
          } else if ((sideSign > 0 ? t < 0 : t > 0) && !IS_CAMP[nsq]) {
            if (!isDirect) outMoves[count++] = (sq << 6) | nsq;
          }
        }
      }
    } else {
      // 非工兵直线铁路（跳过第 1 步，已在 ADJ 中生成）
      const rays = RAIL_RAYS[sq];
      for (let r = 0; r < rays.length; r++) {
        const ray = rays[r];
        for (let i = 0; i < ray.length; i++) {
          const nsq = ray[i];
          const t = board[nsq];
          if (t === 0) {
            if (i > 0 && !capturesOnly) outMoves[count++] = (sq << 6) | nsq;
          } else {
            if (i > 0 && (sideSign > 0 ? t < 0 : t > 0) && !IS_CAMP[nsq]) {
              outMoves[count++] = (sq << 6) | nsq;
            }
            break;
          }
        }
      }
    }
  }
  return count;
}

// ---------- 静态局面评估（从 BLACK 视角，正=黑优，负=红优） ----------
function evaluate(board, bFlagRev, rFlagRev) {
  let score = 0;
  let bFlagSq = -1, rFlagSq = -1;
  let bCmd = 0, rCmd = 0, bCorps = 0, rCorps = 0;
  let bEng = 0, rEng = 0, bMine = 0, rMine = 0;
  let bMobile = 0, rMobile = 0;

  // 第一遍：统计双方关键子力与军旗位置
  for (let sq = 0; sq < 60; sq++) {
    const p = board[sq];
    if (p === 0) continue;
    if (p > 0) {
      if (p === 12) bFlagSq = sq;
      else if (p === 11) bMine++;
      else {
        if (!IS_HQ[sq]) bMobile++;
        if (p === 9) bCmd = 1;
        else if (p === 8) bCorps = 1;
        else if (p === 1) bEng++;
      }
    } else {
      const t = -p;
      if (t === 12) rFlagSq = sq;
      else if (t === 11) rMine++;
      else {
        if (!IS_HQ[sq]) rMobile++;
        if (t === 9) rCmd = 1;
        else if (t === 8) rCorps = 1;
        else if (t === 1) rEng++;
      }
    }
  }

  if (bFlagSq < 0) return -MATE;
  if (rFlagSq < 0) return MATE;
  if (bMobile === 0 && rMobile > 0) return -MATE + 500;
  if (rMobile === 0 && bMobile > 0) return MATE - 500;

  const bFx = bFlagSq % 5, bFy = (bFlagSq / 5) | 0;
  const rFx = rFlagSq % 5, rFy = (rFlagSq / 5) | 0;

  // 亮旗惩罚
  if (bFlagRev) score -= EW.flagRevPenalty;
  if (rFlagRev) score += EW.flagRevPenalty;

  // 稀缺工兵奖励（敌有雷时最后一个工兵价值翻倍）
  if (bEng === 1 && rMine > 0) score += EW.lastEngBonus;
  if (rEng === 1 && bMine > 0) score -= EW.lastEngBonus;

  const bombCorps = (EW.bombCmdBonus >> 1);
  const campEnemyMid = (EW.campEnemy >> 1);
  const campOwnMid = (EW.campOwn * 3) >> 3;

  // 第二遍：子力 + 位置 + 控营 + 旗门攻防 + 大本营坐牢惩罚
  for (let sq = 0; sq < 60; sq++) {
    const p = board[sq];
    if (p === 0) continue;
    const x = sq % 5;
    const y = (sq / 5) | 0;

    if (p > 0) {
      let val = MAT[p];
      if (p === 10) val += (rCmd ? EW.bombCmdBonus : 0) + (rCorps ? bombCorps : 0); // 炸弹随敌大子增值
      if (p === 11) {
        const dOwn = Math.abs(x - bFx) + Math.abs(y - bFy);
        if (dOwn === 1) val += 85; // 护旗贴身雷
      } else if (p !== 12) {
        if (IS_HQ[sq]) {
          val -= ((val * 3) >> 2) + 220; // 非旗/非雷进大本营永久坐牢
        } else {
          // 控营加分
          if (IS_CAMP[sq]) {
            const inEnemyHalf = y >= 6;
            if (p >= 6 || p === 10) val += inEnemyHalf ? EW.campEnemy : EW.campOwn;
            else if (p >= 4) val += inEnemyHalf ? campEnemyMid : campOwnMid;
          }
          // 敌底角死胡同惩罚（不紧贴敌旗时）
          const dEnemyFlag = Math.abs(x - rFx) + Math.abs(y - rFy);
          if (y === 11 && (x === 0 || x === 4) && dEnemyFlag > 1) val -= 90;
          // 推进/压迫敌旗
          if (dEnemyFlag === 1) {
            val += rFlagRev ? EW.flagGateRev : EW.flagGateHidden; // 贴脸敌旗门！
          } else if (dEnemyFlag === 2 && (p >= 5 || p === 1)) {
            val += 55;
          } else {
            // 温和推进分（避免中盘原地挂机）
            const adv = y > 5 ? 5 + (y - 5) * 0.6 : y * 0.8;
            if (p >= 5 && p <= 9) val += (adv * EW.advScale) | 0;
            else if (p === 1 && rMine > 0) val += (y >= 8 ? 35 : (y * 3));
          }
          // 防守己方旗门（紧贴己旗的守卫）
          const dOwnFlag = Math.abs(x - bFx) + Math.abs(y - bFy);
          if (dOwnFlag === 1 && bFlagRev) val += 45;
        }
      }
      score += val;
    } else {
      const t = -p;
      let val = MAT[t];
      if (t === 10) val += (bCmd ? EW.bombCmdBonus : 0) + (bCorps ? bombCorps : 0);
      if (t === 11) {
        const dOwn = Math.abs(x - rFx) + Math.abs(y - rFy);
        if (dOwn === 1) val += 85;
      } else if (t !== 12) {
        if (IS_HQ[sq]) {
          val -= ((val * 3) >> 2) + 220;
        } else {
          if (IS_CAMP[sq]) {
            const inEnemyHalf = y <= 5;
            if (t >= 6 || t === 10) val += inEnemyHalf ? EW.campEnemy : EW.campOwn;
            else if (t >= 4) val += inEnemyHalf ? campEnemyMid : campOwnMid;
          }
          const dEnemyFlag = Math.abs(x - bFx) + Math.abs(y - bFy);
          if (y === 0 && (x === 0 || x === 4) && dEnemyFlag > 1) val -= 90;
          if (dEnemyFlag === 1) {
            val += bFlagRev ? EW.flagGateRev : EW.flagGateHidden;
          } else if (dEnemyFlag === 2 && (t >= 5 || t === 1)) {
            val += 55;
          } else {
            const revY = 11 - y;
            const adv = revY > 5 ? 5 + (revY - 5) * 0.6 : revY * 0.8;
            if (t >= 5 && t <= 9) val += (adv * EW.advScale) | 0;
            else if (t === 1 && bMine > 0) val += (y <= 3 ? 35 : (revY * 3));
          }
          const dOwnFlag = Math.abs(x - rFx) + Math.abs(y - rFy);
          if (dOwnFlag === 1 && rFlagRev) val += 45;
        }
      }
      score -= val;
    }
  }
  return score;
}

// ---------- 走法排序打分（大幅提升 Alpha-Beta 剪枝效率） ----------
function scoreMove(board, mv, ttMove, killer1, killer2) {
  if (mv === ttMove) return 2000000;
  const from = mv >> 6;
  const to = mv & 63;
  const att = board[from];
  const def = board[to];
  if (def !== 0) {
    const ac = att > 0 ? att : -att;
    const dc = def > 0 ? def : -def;
    const res = judgeCode(ac, dc);
    if (res === 2) return 1900000;                         // 夺旗绝杀
    if (res === 1) return 1000000 + MAT[dc] * 10 - MAT[ac]; // 必胜白吃（MVV-LVA）
    if (res === 0) return 500000 + (MAT[dc] - MAT[ac]) * 5; // 同归于尽（炸司令排最前）
    return -500000 - MAT[ac];                              // 必输自杀排最后！
  }
  if (mv === killer1) return 300000;
  if (mv === killer2) return 290000;
  let s = 0;
  if (IS_CAMP[to]) s += 120;
  if (IS_HQ[to]) s -= 10000;
  return s;
}

function pickBestMove(moves, scores, start, count) {
  let bestIdx = start;
  let bestSc = scores[start];
  for (let i = start + 1; i < count; i++) {
    if (scores[i] > bestSc) {
      bestSc = scores[i];
      bestIdx = i;
    }
  }
  if (bestIdx !== start) {
    const tm = moves[start]; moves[start] = moves[bestIdx]; moves[bestIdx] = tm;
    const ts = scores[start]; scores[start] = scores[bestIdx]; scores[bestIdx] = ts;
  }
  return moves[start];
}

// ---------- Alpha-Beta + Quiescence 搜索器 ----------
const MAX_PLY = 24;
const MOVE_BUFS = Array.from({ length: MAX_PLY }, () => new Uint16Array(256));
const SCORE_BUFS = Array.from({ length: MAX_PLY }, () => new Int32Array(256));
const KILLER1 = new Uint16Array(MAX_PLY);
const KILLER2 = new Uint16Array(MAX_PLY);

function createSearcher(deadline) {
  let nodes = 0;
  let aborted = false;

  function qsearch(board, alpha, beta, sideSign, ply, bFlagRev, rFlagRev, qDepth) {
    nodes++;
    if ((nodes & 2047) === 0 && Date.now() >= deadline) { aborted = true; return 0; }

    const standPat = evaluate(board, bFlagRev, rFlagRev) * sideSign;
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;
    if (qDepth <= 0 || ply >= MAX_PLY - 1) return alpha;

    const moves = MOVE_BUFS[ply];
    const scores = SCORE_BUFS[ply];
    const count = genMoves(board, sideSign, moves, true);
    if (count === 0) return alpha;

    for (let i = 0; i < count; i++) {
      scores[i] = scoreMove(board, moves[i], 0, 0, 0);
    }

    for (let i = 0; i < count; i++) {
      const mv = pickBestMove(moves, scores, i, count);
      // 静态延伸里跳过必输自杀步
      if (scores[i] < -100000) break;

      const from = mv >> 6;
      const to = mv & 63;
      const att = board[from];
      const def = board[to];
      const ac = att > 0 ? att : -att;
      const dc = def > 0 ? def : -def;
      const res = judgeCode(ac, dc);

      if (res === 2) return MATE - ply; // 直接夺旗

      // Make
      board[from] = 0;
      let nbFlag = bFlagRev, nrFlag = rFlagRev;
      if (res === 1) {
        board[to] = att;
        if (dc === 9) { if (def > 0) nbFlag = 1; else nrFlag = 1; }
      } else if (res === 0) {
        board[to] = 0;
        if (ac === 9) { if (att > 0) nbFlag = 1; else nrFlag = 1; }
        if (dc === 9) { if (def > 0) nbFlag = 1; else nrFlag = 1; }
      } else {
        // res === -1: att dies, def stays
        if (ac === 9) { if (att > 0) nbFlag = 1; else nrFlag = 1; }
      }

      const val = -qsearch(board, -beta, -alpha, -sideSign, ply + 1, nbFlag, nrFlag, qDepth - 1);

      // Unmake
      board[from] = att;
      board[to] = def;

      if (aborted) return 0;
      if (val >= beta) return beta;
      if (val > alpha) alpha = val;
    }
    return alpha;
  }

  function negamax(board, depth, alpha, beta, sideSign, ply, bFlagRev, rFlagRev, hi, lo) {
    nodes++;
    if ((nodes & 2047) === 0 && Date.now() >= deadline) { aborted = true; return 0; }

    if (depth <= 0 || ply >= MAX_PLY - 1) {
      return qsearch(board, alpha, beta, sideSign, ply, bFlagRev, rFlagRev, 4);
    }

    const origAlpha = alpha;
    const ttIdx = lo & TT_MASK;
    let ttMove = 0;
    if (TT_FLAG[ttIdx] !== 0 && TT_HI[ttIdx] === hi && TT_LO[ttIdx] === lo) {
      ttMove = TT_MOVE[ttIdx];
      if (TT_DEPTH[ttIdx] >= depth) {
        const sc = TT_SCORE[ttIdx];
        const fl = TT_FLAG[ttIdx];
        if (fl === 1) return sc;
        if (fl === 2 && sc > alpha) alpha = sc;
        else if (fl === 3 && sc < beta) beta = sc;
        if (alpha >= beta) return sc;
      }
    }

    const moves = MOVE_BUFS[ply];
    const scores = SCORE_BUFS[ply];
    const count = genMoves(board, sideSign, moves, false);
    if (count === 0) return -(MATE - 500 - ply); // 无子可动判负

    const k1 = KILLER1[ply], k2 = KILLER2[ply];
    for (let i = 0; i < count; i++) {
      scores[i] = scoreMove(board, moves[i], ttMove, k1, k2);
    }

    let bestScore = -INF;
    let bestMove = moves[0];

    for (let i = 0; i < count; i++) {
      const mv = pickBestMove(moves, scores, i, count);
      const from = mv >> 6;
      const to = mv & 63;
      const att = board[from];
      const def = board[to];

      let val;
      if (def !== 0) {
        const ac = att > 0 ? att : -att;
        const dc = def > 0 ? def : -def;
        const res = judgeCode(ac, dc);
        if (res === 2) {
          // 一步夺旗绝杀
          val = MATE - ply;
        } else {
          // 更新 Zobrist
          let nhi = (hi ^ Z_HI[from * 25 + (att + 12)] ^ Z_HI[to * 25 + (def + 12)] ^ Z_TURN_HI) >>> 0;
          let nlo = (lo ^ Z_LO[from * 25 + (att + 12)] ^ Z_LO[to * 25 + (def + 12)] ^ Z_TURN_LO) >>> 0;
          board[from] = 0;
          let nbFlag = bFlagRev, nrFlag = rFlagRev;
          if (res === 1) {
            board[to] = att;
            nhi = (nhi ^ Z_HI[to * 25 + (att + 12)]) >>> 0;
            nlo = (nlo ^ Z_LO[to * 25 + (att + 12)]) >>> 0;
            if (dc === 9) { if (def > 0) nbFlag = 1; else nrFlag = 1; }
          } else if (res === 0) {
            board[to] = 0;
            if (ac === 9) { if (att > 0) nbFlag = 1; else nrFlag = 1; }
            if (dc === 9) { if (def > 0) nbFlag = 1; else nrFlag = 1; }
          } else {
            board[to] = def;
            nhi = (nhi ^ Z_HI[to * 25 + (def + 12)]) >>> 0;
            nlo = (nlo ^ Z_LO[to * 25 + (def + 12)]) >>> 0;
            if (ac === 9) { if (att > 0) nbFlag = 1; else nrFlag = 1; }
          }
          if (nbFlag !== bFlagRev) { nhi = (nhi ^ Z_FLAG_HI[0]) >>> 0; nlo = (nlo ^ Z_FLAG_LO[0]) >>> 0; }
          if (nrFlag !== rFlagRev) { nhi = (nhi ^ Z_FLAG_HI[1]) >>> 0; nlo = (nlo ^ Z_FLAG_LO[1]) >>> 0; }

          val = -negamax(board, depth - 1, -beta, -alpha, -sideSign, ply + 1, nbFlag, nrFlag, nhi, nlo);
          board[from] = att;
          board[to] = def;
        }
      } else {
        // 空格移动
        const nhi = (hi ^ Z_HI[from * 25 + (att + 12)] ^ Z_HI[to * 25 + (att + 12)] ^ Z_TURN_HI) >>> 0;
        const nlo = (lo ^ Z_LO[from * 25 + (att + 12)] ^ Z_LO[to * 25 + (att + 12)] ^ Z_TURN_LO) >>> 0;
        board[from] = 0;
        board[to] = att;

        val = -negamax(board, depth - 1, -beta, -alpha, -sideSign, ply + 1, bFlagRev, rFlagRev, nhi, nlo);

        board[from] = att;
        board[to] = 0;
      }

      if (aborted) return 0;

      if (val > bestScore) {
        bestScore = val;
        bestMove = mv;
      }
      if (val > alpha) {
        alpha = val;
        if (alpha >= beta) {
          if (def === 0 && mv !== KILLER1[ply]) {
            KILLER2[ply] = KILLER1[ply];
            KILLER1[ply] = mv;
          }
          break;
        }
      }
    }

    // 写入置换表
    TT_HI[ttIdx] = hi;
    TT_LO[ttIdx] = lo;
    TT_DEPTH[ttIdx] = depth;
    TT_SCORE[ttIdx] = bestScore;
    TT_MOVE[ttIdx] = bestMove;
    TT_FLAG[ttIdx] = bestScore <= origAlpha ? 3 : (bestScore >= beta ? 2 : 1);

    return bestScore;
  }

  return {
    negamax,
    getNodes: () => nodes,
    isAborted: () => aborted,
  };
}

// ---------- 对外入口 1：全明 / 单确定世界迭代加深搜索 ----------
// 返回 { depth, nodes, elapsedMs, scores: Map<"fx,fy->tx,ty", number(分)>, bestKey }
export function searchExact(state, side, { timeMs = 180, maxDepth = 8, world = null, weights = null, forceJs = false } = {}) {
  if (wasmEx && !forceJs) {
    return _searchExactWasm(state, side, { timeMs, maxDepth, world, weights });
  }
  const prevEW = weights ? EW : null;
  if (weights) EW = { ...EW, ...weights };
  try {
    return _searchExactInner(state, side, { timeMs, maxDepth, world });
  } finally {
    if (prevEW) EW = prevEW;
  }
}

function _searchExactWasm(state, side, { timeMs = 180, maxDepth = 8, world = null, weights = null } = {}) {
  const t0 = performance.now();
  const mem = wasmEx.memory;
  const sideSign = side === BLACK ? 1 : -1;
  const bView = new Int8Array(mem.buffer, wasmEx.get_board_ptr(), 60);
  bView.fill(0);
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 5; x++) {
      const p = state.board[y][x];
      if (!p) continue;
      let type = p.type;
      if (world && p.owner !== side) {
        const wt = world.get(`${x},${y}`);
        if (wt) type = wt;
      }
      const code = TYPE_TO_CODE[type] || 0;
      bView[y * 5 + x] = p.owner === BLACK ? code : -code;
    }
  }
  const w = weights ? { ...EW, ...weights } : EW;
  const wView = new Int32Array(mem.buffer, wasmEx.get_weights_ptr(), 8);
  wView[0] = w.flagRevPenalty;
  wView[1] = w.lastEngBonus;
  wView[2] = w.bombCmdBonus;
  wView[3] = w.campEnemy;
  wView[4] = w.campOwn;
  wView[5] = w.flagGateRev;
  wView[6] = w.flagGateHidden;
  wView[7] = w.advScale;

  const bFlagRev = state.flagRevealed?.[BLACK] ? 1 : 0;
  const rFlagRev = state.flagRevealed?.[RED] ? 1 : 0;
  const count = wasmEx.search_exact_wasm(sideSign, bFlagRev, rFlagRev, Math.max(5, Math.floor(timeMs)), Math.min(12, maxDepth));
  const resView = new Int32Array(mem.buffer, wasmEx.get_results_ptr(), count * 2);
  const stats = new Int32Array(mem.buffer, wasmEx.get_stats_ptr(), 4);
  const completedDepth = stats[0];
  const totalNodes = stats[1];
  const baseEval = stats[3];

  const scores = new Map();
  let bestKey = null;
  let bestVal = -INF;
  for (let i = 0; i < count; i++) {
    const mv = resView[i * 2];
    const raw = resView[i * 2 + 1];
    const from = mv >> 6;
    const to = mv & 63;
    const key = `${from % 5},${(from / 5) | 0}->${to % 5},${(to / 5) | 0}`;
    const norm = Math.abs(raw) >= MATE - 1000
      ? (raw > 0 ? 100 + (raw - (MATE - 1000)) * 0.01 : -100 - ((MATE - 1000) - Math.abs(raw)) * 0.01)
      : (raw - baseEval) / 100;
    scores.set(key, norm);
    if (raw > bestVal) { bestVal = raw; bestKey = key; }
  }
  return {
    depth: completedDepth,
    nodes: totalNodes,
    elapsedMs: Math.round(performance.now() - t0),
    scores,
    bestKey,
    engine: 'wasm',
  };
}

function _searchExactInner(state, side, { timeMs = 180, maxDepth = 5, world = null } = {}) {
  const t0 = Date.now();
  const deadline = t0 + timeMs;
  const sideSign = side === BLACK ? 1 : -1;
  const board = encodeBoard(state, world, side);
  const bFlagRev = state.flagRevealed?.[BLACK] ? 1 : 0;
  const rFlagRev = state.flagRevealed?.[RED] ? 1 : 0;
  const [hi, lo] = computeHash(board, sideSign, bFlagRev, rFlagRev);

  clearTT();
  KILLER1.fill(0);
  KILLER2.fill(0);

  const rootMoves = new Uint16Array(256);
  const rootCount = genMoves(board, sideSign, rootMoves, false);
  if (rootCount === 0) {
    return { depth: 0, nodes: 0, elapsedMs: 0, scores: new Map(), bestKey: null };
  }

  // 初始根排序
  const rootOrder = Array.from({ length: rootCount }, (_, i) => rootMoves[i]);
  const rootScoreMap = new Map();
  let completedDepth = 0;
  let totalNodes = 0;

  for (let depth = 1; depth <= maxDepth; depth++) {
    const searcher = createSearcher(deadline);
    const iterScores = new Map();
    let alpha = -INF;
    const beta = INF;
    let abortedThisDepth = false;

    for (let i = 0; i < rootOrder.length; i++) {
      const mv = rootOrder[i];
      const from = mv >> 6;
      const to = mv & 63;
      const att = board[from];
      const def = board[to];

      let val;
      if (def !== 0) {
        const ac = att > 0 ? att : -att;
        const dc = def > 0 ? def : -def;
        const res = judgeCode(ac, dc);
        if (res === 2) {
          val = MATE;
        } else {
          let nhi = (hi ^ Z_HI[from * 25 + (att + 12)] ^ Z_HI[to * 25 + (def + 12)] ^ Z_TURN_HI) >>> 0;
          let nlo = (lo ^ Z_LO[from * 25 + (att + 12)] ^ Z_LO[to * 25 + (def + 12)] ^ Z_TURN_LO) >>> 0;
          board[from] = 0;
          let nbFlag = bFlagRev, nrFlag = rFlagRev;
          if (res === 1) {
            board[to] = att;
            nhi = (nhi ^ Z_HI[to * 25 + (att + 12)]) >>> 0;
            nlo = (nlo ^ Z_LO[to * 25 + (att + 12)]) >>> 0;
            if (dc === 9) { if (def > 0) nbFlag = 1; else nrFlag = 1; }
          } else if (res === 0) {
            board[to] = 0;
            if (ac === 9) { if (att > 0) nbFlag = 1; else nrFlag = 1; }
            if (dc === 9) { if (def > 0) nbFlag = 1; else nrFlag = 1; }
          } else {
            board[to] = def;
            nhi = (nhi ^ Z_HI[to * 25 + (def + 12)]) >>> 0;
            nlo = (nlo ^ Z_LO[to * 25 + (def + 12)]) >>> 0;
            if (ac === 9) { if (att > 0) nbFlag = 1; else nrFlag = 1; }
          }
          if (nbFlag !== bFlagRev) { nhi = (nhi ^ Z_FLAG_HI[0]) >>> 0; nlo = (nlo ^ Z_FLAG_LO[0]) >>> 0; }
          if (nrFlag !== rFlagRev) { nhi = (nhi ^ Z_FLAG_HI[1]) >>> 0; nlo = (nlo ^ Z_FLAG_LO[1]) >>> 0; }

          // 根节点对所有着法保留精确分（使用宽窗口或微弱下界，确保候选排序准确）
          val = -searcher.negamax(board, depth - 1, -INF, INF, -sideSign, 1, nbFlag, nrFlag, nhi, nlo);
          board[from] = att;
          board[to] = def;
        }
      } else {
        const nhi = (hi ^ Z_HI[from * 25 + (att + 12)] ^ Z_HI[to * 25 + (att + 12)] ^ Z_TURN_HI) >>> 0;
        const nlo = (lo ^ Z_LO[from * 25 + (att + 12)] ^ Z_LO[to * 25 + (att + 12)] ^ Z_TURN_LO) >>> 0;
        board[from] = 0;
        board[to] = att;

        val = -searcher.negamax(board, depth - 1, -INF, INF, -sideSign, 1, bFlagRev, rFlagRev, nhi, nlo);

        board[from] = att;
        board[to] = 0;
      }

      if (searcher.isAborted()) { abortedThisDepth = true; break; }
      iterScores.set(mv, val);
      if (val > alpha) alpha = val;
    }

    totalNodes += searcher.getNodes();
    if (!abortedThisDepth) {
      completedDepth = depth;
      for (const [mv, sc] of iterScores) rootScoreMap.set(mv, sc);
      // 下一轮迭代加深按本轮分数降序排根着法
      rootOrder.sort((a, b) => (rootScoreMap.get(b) ?? -INF) - (rootScoreMap.get(a) ?? -INF));
      // 已经算出必胜夺旗路线则提前结束
      const topSc = rootScoreMap.get(rootOrder[0]) ?? 0;
      if (topSc >= MATE - 20) break;
    } else {
      break;
    }
    if (Date.now() >= deadline) break;
  }

  // 转成 "fx,fy->tx,ty" -> 分数（相对当前局面基准，除以 100 便于阅读与融合）
  const baseEval = evaluate(board, bFlagRev, rFlagRev) * sideSign;
  const scores = new Map();
  let bestKey = null;
  let bestVal = -INF;
  for (const mv of rootOrder) {
    const raw = rootScoreMap.get(mv);
    if (raw === undefined) continue;
    const from = mv >> 6;
    const to = mv & 63;
    const key = `${from % 5},${(from / 5) | 0}->${to % 5},${(to / 5) | 0}`;
    // 若触发绝杀/必败，保留大跨度分值；普通局面按相对净收益归一化
    const norm = Math.abs(raw) >= MATE - 1000
      ? (raw > 0 ? 100 + (raw - (MATE - 1000)) * 0.01 : -100 - ((MATE - 1000) - Math.abs(raw)) * 0.01)
      : (raw - baseEval) / 100;
    scores.set(key, norm);
    if (raw > bestVal) { bestVal = raw; bestKey = key; }
  }

  return {
    depth: completedDepth,
    nodes: totalNodes,
    elapsedMs: Date.now() - t0,
    scores,
    bestKey,
  };
}

// ---------- 对外入口 2：暗棋 / 半明牌 PIMC 多世界 Alpha-Beta 期望搜索 ----------
export function searchPIMC(state, side, worlds, { timeMs = 360, maxDepth = 4 } = {}) {
  if (!worlds || !worlds.length) {
    return searchExact(state, side, { timeMs, maxDepth: Math.max(maxDepth, 4) });
  }
  const perWorldMs = Math.max(30, Math.floor(timeMs / worlds.length));
  const valsMap = new Map();
  const winMateMap = new Map();
  const lossMateMap = new Map();
  let totalNodes = 0;
  let maxDepthDone = 0;
  let depthSum = 0;
  let worldsUsed = 0;
  const t0 = Date.now();

  for (const w of worlds) {
    const res = searchExact(state, side, { timeMs: perWorldMs, maxDepth, world: w });
    worldsUsed++;
    totalNodes += res.nodes;
    if (res.depth > maxDepthDone) maxDepthDone = res.depth;
    depthSum += res.depth;
    for (const [k, v] of res.scores) {
      let arr = valsMap.get(k);
      if (!arr) { arr = []; valsMap.set(k, arr); }
      arr.push(v);
      if (v >= 50) winMateMap.set(k, (winMateMap.get(k) || 0) + 1);
      else if (v <= -50) lossMateMap.set(k, (lossMateMap.get(k) || 0) + 1);
    }
    if (Date.now() - t0 >= timeMs + 40) break;
  }

  // CVaR 风险厌恶汇总 + 非确定绝杀封顶：
  // 1. 只有当所有采样世界都一致必胜（wr === 1，例如敌旗已亮或另一侧大本营已排除）时，才保留 +110 绝杀分；
  //    若只是部分世界猜中真旗（wr < 1），把单世界 +110 压缩为有界摸奖收益（+10），彻底杜绝“司令/军长盲冲未确定大本营坐牢”的彩票效应，
  //    同时自然涌现“大子控路、排长/连长/工兵摸旗”以及“残局绝境才拿大子赌命”的人类直觉。
  // 2. 0.62 * 全部世界均分 + 0.38 * 最差 30% 世界均分（零硬编码负分，自动规避未探明底线雷与炸弹炮口）。
  const scores = new Map();
  const mateWinRate = new Map();
  const mateLossRate = new Map();
  let bestKey = null;
  let bestVal = -INF;
  for (const [k, rawArr] of valsMap) {
    const cnt = rawArr.length || 1;
    const wr = (winMateMap.get(k) || 0) / cnt;
    const lr = (lossMateMap.get(k) || 0) / cnt;
    const uncertainMateWin = wr > 0 && wr < 1;
    const arr = uncertainMateWin
      ? rawArr.map((v) => (v >= 50 ? 10 : v))
      : rawArr.slice();
    let sum = 0;
    for (let i = 0; i < cnt; i++) sum += arr[i];
    const mean = sum / cnt;
    arr.sort((a, b) => a - b);
    const tailCnt = Math.max(1, Math.ceil(cnt * 0.3));
    let tailSum = 0;
    for (let i = 0; i < tailCnt; i++) tailSum += arr[i];
    const tailMean = tailSum / tailCnt;
    const score = cnt >= 3 ? (0.62 * mean + 0.38 * tailMean) : mean;
    scores.set(k, score);
    if (wr > 0) mateWinRate.set(k, wr);
    if (lr > 0) mateLossRate.set(k, lr);
    if (score > bestVal) { bestVal = score; bestKey = k; }
  }
  return {
    depth: worldsUsed ? Math.max(1, Math.round(depthSum / worldsUsed)) : 0,
    maxDepthDone,
    nodes: totalNodes,
    worldsUsed,
    elapsedMs: Date.now() - t0,
    scores,
    mateWinRate,
    mateLossRate,
    bestKey,
  };
}
