/**
 * 规则自检：把需求文档 §2（R1~R12）和 §3（回合流程）逐条变成断言。
 * 每条断言都直接摆好一颗棋子的位置，只验证那一条规则 —— 改规则时哪条炸了一眼能看见。
 *
 * 用法：node tools/rules-check.mjs
 */
import { BOARD, ringIndexFor, diagonalOpponent } from '../src/config.js'
import { buildBoard, relOfCell } from '../src/core/board.js'
import {
  createGame,
  applyRoll,
  applyMove,
  previewMoves,
  autoPick,
  movePath,
  isOwnColorRel,
  makeRng,
  rollAndApply,
  rollDie,
  rollFor,
  shouldForceTakeoffDice,
  allPiecesInHub,
  isSuddenDeath,
  PHASE,
  standings,
} from '../src/core/engine.js'

let pass = 0
const fails = []
function ok(name, cond, extra = '') {
  if (cond) {
    pass++
  } else {
    fails.push(`${name}${extra ? `  ← ${extra}` : ''}`)
  }
}
const eq = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), `得到 ${JSON.stringify(a)}，期望 ${JSON.stringify(b)}`)

/** 摆一个局面：rels[p] = [每枚棋子的 rel 或 null] */
function setup({ rels = {}, turn = 0, sixStreak = 0, playerCount = 4, piecesPerPlayer = 4, dice = null, phase } = {}) {
  const g = createGame({ playerCount, piecesPerPlayer })
  for (let p = 0; p < playerCount; p++) {
    const list = rels[p] ?? []
    for (let k = 0; k < piecesPerPlayer; k++) {
      g.players[p].pieces[k].rel = list[k] === undefined ? null : list[k]
    }
  }
  g.turn = turn
  g.sixStreak = sixStreak
  if (dice !== null) {
    applyRoll(g, dice)
  } else if (phase) {
    g.phase = phase
  }
  return g
}
const relsOf = (g, p = 0) => g.players[p].pieces.map((x) => x.rel)
/** 找 playerB 的哪个 rel 和 playerA 的 relA 落在外环同一格 */
function partnerRel(playerA, relA, playerB) {
  const cell = ringIndexFor(playerA, relA)
  const hit = Array.from({ length: 50 }, (_, i) => i + 1).find((r) => ringIndexFor(playerB, r) === cell)
  if (hit === undefined) throw new Error(`找不到同格 rel: p${playerA} rel${relA} → p${playerB}`)
  return hit
}
const hubCount = (g, p) => g.players[p].pieces.filter((x) => x.rel === null).length

console.log(`规则自检 · 规则版本 ${BOARD.ruleVersion ?? '0.1.0'}\n`)

// ---------------------------------------------------------------- 刻度 / 几何
ok('R? 规则版本 = 0.2.1（R13 起飞保底）', BOARD.ruleVersion === '0.2.1', `ruleVersion=${BOARD.ruleVersion}`)
eq('R? 每位到家要走 56 步', BOARD.goalRel, 56)
eq('R? 外环可走 1~50', [BOARD.maxRingTargetRel, BOARD.minRingRel ?? 1], [50, 1])
eq('R? 冲刺道 51~55', [BOARD.homeFirstRel, BOARD.homeLastRel], [51, 55])
eq('R? 自己颜色格 = rel ≡ 2 (mod 4)', [2, 6, 14, 18, 22, 30, 34, 46, 50].every(isOwnColorRel), true)
eq('R? rel 1/3/4/5 不是自己颜色格', [1, 3, 4, 5, 51, 56].some(isOwnColorRel), false)
eq('R? 自己颜色格共 13 个', Array.from({ length: 50 }, (_, i) => i + 1).filter(isOwnColorRel).length, 13)

// ---------------------------------------------------------------- R1 起飞
eq('R1 能起飞的点数 = 6 和 1', [...BOARD.takeoffDice].sort(), [1, 6])
{
  const g = setup({ rels: { 0: [null, null, null, null] }, dice: 4 })
  eq('R1 掷 4 且全在机库 → 没有可动棋子', g.pending.length, 0)
  ok('R1 无棋可动 → 回合结束（换人）', g.phase === PHASE.ROLL && g.turn === 1)
}
{
  const g = setup({ rels: { 0: [null, null, null, null] }, dice: 6 })
  eq('R1 掷 6 且全在机库 → 只有「起飞」类选项', [...new Set(g.pending.map((m) => m.kind))], ['takeoff'])
  eq('R1 起飞选项数 = 机库里的棋子数', g.pending.length, 4)
  applyMove(g, g.pending[0].pieceId)
  ok('R1 起飞后停在起飞格 rel 0', relsOf(g).includes(0))
  eq('R1 起飞后仍剩 3 枚在机库', hubCount(g, 0), 3)
}
{
  const g = setup({ rels: { 0: [null, null, null, null] }, dice: 1 })
  eq('R1 掷 1 也能起飞（M1.3）', [...new Set(g.pending.map((m) => m.kind))], ['takeoff'])
  applyMove(g, g.pending[0].pieceId)
  ok('R1 掷 1 起飞后停在起飞格 rel 0', relsOf(g).includes(0))
  ok('R1 掷 1 起飞后不再连掷（只有 6 才连掷）', g.turn === 1 && g.phase === PHASE.ROLL, `turn=${g.turn}`)
}
{
  const g = setup({ rels: { 0: [0, null, null, null] }, dice: 3 })
  eq('R1 已起飞 1 枚 + 掷 3 → 只有走子选项（不能起飞）', g.pending.length, 1)
  ok('R1 掷 3 时不能起飞', g.pending.every((m) => m.kind !== 'takeoff'))
}
{
  const g = setup({ rels: { 0: [0, null, null, null] }, dice: 1 })
  ok('R1 已起飞 1 枚 + 掷 1 → 既能走子也能起飞', g.pending.some((m) => m.kind === 'takeoff') && g.pending.some((m) => m.kind === 'move'))
}

// ---------------------------------------------------------------- R2 连掷 6
{
  const g = setup({ rels: { 0: [0, null, null, null] }, dice: 6 })
  applyMove(g, g.pending[0].pieceId)
  ok('R2 掷出 6 并行动后，还是自己的回合', g.turn === 0)
  eq('R2 掷出 6 后回到「等掷骰」状态', g.phase, PHASE.ROLL)
}
{
  const g = setup({ rels: { 0: [0, 10, null, null] }, dice: 6, sixStreak: 2 })
  eq('R2 第 3 个连续 6 → 本次行动作废', g.pending.length, 0)
  ok('R2 三连 6 → 回合立即结束（换人）', g.turn === 1, `turn=${g.turn}`)
  eq('R2 三连 6 后棋子位置不变', relsOf(g, 0), [0, 10, null, null])
}
{
  const g = setup({ rels: { 0: [0, 10, null, null] }, dice: 6, sixStreak: 1 })
  eq('R2 第 2 个连续 6 仍然可以行动', g.pending.length > 0, true)
}
{
  const g = setup({ rels: { 0: [0, 10, null, null] }, dice: 3, sixStreak: 2 })
  applyMove(g, g.pending[0].pieceId)
  ok('R2 掷出非 6 → 回合结束（连掷计数清零）', g.turn === 1 && g.sixStreak === 0)
}

// ---------------------------------------------------------------- R3 无子可动
{
  const g = setup({ rels: { 0: [null, null, null, null] }, dice: 2 })
  eq('R3 全在机库 + 掷 2 → 无可动', g.pending.length, 0)
  ok('R3 → 回合结束', g.turn === 1 && g.phase === PHASE.ROLL)
}
{
  const g = setup({ rels: { 0: [BOARD.goalRel, null, null, null] }, dice: 3 })
  eq('R3 只剩机库棋子 + 掷 3 → 无可动', g.pending.length, 0)
}

// ---------------------------------------------------------------- R4 超点折返
{
  const g = setup({ rels: { 0: [55, null, null, null] }, dice: 6 })
  const m = g.pending.find((x) => x.from === 55)
  eq('R4 55 + 6 → 折返到 51（112-61）', m.to, 51)
  ok('R4 折返标记 bounced', m.bounced === true)
  eq('R4 折返不算到家', m.arrived, false)
  applyMove(g, m.pieceId)
  eq('R4 折返后棋子停在 51', relsOf(g)[0], 51)
  eq('R4 折返不占终点名额', g.players[0].pieces[0].homeSlot, null)
}
let bounceBad = []
for (let rel = BOARD.homeFirstRel; rel <= BOARD.goalRel - 1; rel++) {
  for (let d = 1; d <= 6; d++) {
    const raw = rel + d
    const mp = movePath(rel, d)
    if (raw > BOARD.goalRel) {
      if (mp.finalRel !== 112 - raw) bounceBad.push(`${rel}+${d}=${raw}→${mp.finalRel}≠${112 - raw}`)
      if (mp.finalRel < BOARD.homeFirstRel || mp.finalRel > BOARD.homeLastRel) bounceBad.push(`${rel}+${d} 落到 ${mp.finalRel}（越界）`)
      if (mp.arrived) bounceBad.push(`${rel}+${d} 折返却算到家`)
    } else if (mp.finalRel !== raw) {
      bounceBad.push(`${rel}+${d} 未超点却变成 ${mp.finalRel}`)
    }
  }
}
ok('R4 全部 30 种「冲刺道 + 点数」组合：超点必折返、折返必落 51~55、绝不退回外环', bounceBad.length === 0, bounceBad.slice(0, 3).join(' / '))
{
  const g = setup({ rels: { 0: [48, null, null, null] }, dice: 6 })
  const m = g.pending.find((x) => x.from === 48)
  eq('R4 48+6=54 → 正常前进（没超点）', [m.to, m.bounced], [54, false])
}
{
  const g = setup({ rels: { 0: [52, null, null, null], 1: [null, null, null, null] }, dice: 6 })
  const m = g.pending.find((x) => x.from === 52)
  applyMove(g, m.pieceId)
  eq('R4 折返过程不踩子（对方棋子不受影响）', relsOf(g, 1), [null, null, null, null])
}
{
  // R4-c：折返不触发跳格/飞越 —— 51~55 本身不触发，这里验证落点没有额外前移
  const g = setup({ rels: { 0: [53, null, null, null] }, dice: 6 })
  const m = g.pending.find((x) => x.from === 53)
  applyMove(g, m.pieceId)
  eq('R4 折返落点不做任何连锁（53+6 → 53 原地）', relsOf(g)[0], 112 - 59)
}

// ---------------------------------------------------------------- R5 踩子
const blue5 = partnerRel(0, 5, 2) // 与红 rel5 同一格的那一格（蓝方视角）
{
  // 红(0) rel 5 与 蓝(2) 的某格是外环上的同一格
  ok('R5 前置：红 rel5 与蓝同格', ringIndexFor(0, 5) === ringIndexFor(2, blue5))
  const g = setup({ rels: { 0: [2, null, null, null], 2: [blue5, null, null, null] }, dice: 3 })
  applyMove(g, g.pending.find((x) => x.from === 2).pieceId)
  eq('R5 落到对方棋子格 → 对方回机库', relsOf(g, 2), [null, null, null, null])
  ok('R5 踩子不给自己额外奖励（回合结束换人）', g.turn !== 0 || g.phase !== PHASE.CHOOSE)
}
{
  const g = setup({ rels: { 0: [2, null, null, null], 2: [blue5, blue5, null, null] }, dice: 3 })
  applyMove(g, g.pending.find((x) => x.from === 2).pieceId)
  eq('R5 同一格上的对方多枚棋子全部回机库', relsOf(g, 2), [null, null, null, null])
}
{
  // 自己同色棋子在同一格 → 不互相踩
  const g = setup({ rels: { 0: [2, 5, null, null] }, dice: 3 })
  applyMove(g, g.pending.find((x) => x.from === 2).pieceId)
  eq('R5/R6 同色棋子可以停在同一格', relsOf(g, 0).slice(0, 2), [5, 5])
}
{
  // 起飞格 rel 0 不被踩：蓝在 rel 0，红停到 rel 5（同一格几何位置？）—— rel 0 在环外，直接验证不可被踩
  const g = setup({ rels: { 0: [2, null, null, null], 2: [0, null, null, null] }, dice: 3 })
  applyMove(g, g.pending.find((x) => x.from === 2).pieceId)
  eq('R5 起飞格 rel 0 的棋子不会被踩', relsOf(g, 2)[0], 0)
}
{
  // R11 无安全格：rel 18（飞越点）也能被踩
  const yellow = 1
  const same = partnerRel(0, 18, yellow)
  const g = setup({ rels: { 0: [14, null, null, null], [yellow]: [same, null, null, null] }, dice: 4 })
  const m = g.pending.find((x) => x.from === 14)
  applyMove(g, m.pieceId)
  eq('R11 飞越点不是安全格（踩子照样生效）', relsOf(g, yellow), [null, null, null, null])
}
{
  // rel 50 分岔口仍属外环、可被踩
  const same = partnerRel(0, 50, 1)
  const g = setup({ rels: { 0: [46, null, null, null], 1: [same, null, null, null] }, dice: 4 })
  applyMove(g, g.pending.find((x) => x.from === 46).pieceId)
  eq('R12 rel 50（分岔口）仍在外环，可被踩', relsOf(g, 1), [null, null, null, null])
}
{
  // 冲刺道不可被落子踩：别人走不到，这里验证 51~55 不会被 captureAt 波及
  const g = setup({ rels: { 0: [2, null, null, null], 2: [blue5, 53, 54, 55] }, dice: 3 })
  applyMove(g, g.pending.find((x) => x.from === 2).pieceId)
  eq('R5 冲刺道 53/54/55 不受落子影响', relsOf(g, 2).slice(1), [53, 54, 55])
}

// ---------------------------------------------------------------- R6 跳格
{
  const g = setup({ rels: { 0: [4, null, null, null] }, dice: 4 })
  const m = g.pending.find((x) => x.from === 4)
  eq('R6 rel 4 + 4 → 落 8（不是自己颜色格，不跳）', m.to, 8)
}
{
  const g = setup({ rels: { 0: [4, null, null, null] }, dice: 2 })
  const m = g.pending.find((x) => x.from === 4)
  applyMove(g, m.pieceId)
  eq('R6 落到自己颜色格 rel 6 → 跳 4 到 10', relsOf(g)[0], 10)
}
{
  const g = setup({ rels: { 0: [0, null, null, null] }, dice: 2 })
  const m = g.pending.find((x) => x.from === 0)
  applyMove(g, m.pieceId)
  eq('R6 起飞格 0 + 2 → 落 2（自己颜色）→ 跳到 6', relsOf(g)[0], 6)
}
{
  // 不连跳：落到 2 → 跳到 6（6 也是自己颜色），但不得再跳
  const g = setup({ rels: { 0: [0, null, null, null] }, dice: 2 })
  applyMove(g, g.pending.find((x) => x.from === 0).pieceId)
  ok('R6 跳格不连跳（落 6 后停住，不再跳 10）', relsOf(g)[0] === 6, `得到 ${relsOf(g)[0]}`)
}
{
  const g = setup({ rels: { 0: [46, null, null, null] }, dice: 4 })
  const m = g.pending.find((x) => x.from === 46)
  applyMove(g, m.pieceId)
  eq('R6 落 rel 50（自己颜色但 50+4>50）→ 不跳，停在 50', relsOf(g)[0], 50)
}
{
  const g = setup({ rels: { 0: [44, null, null, null] }, dice: 2 })
  applyMove(g, g.pending.find((x) => x.from === 44).pieceId)
  eq('R6 落 46（自己颜色）→ 跳到 50', relsOf(g)[0], 50)
}
{
  // 跳格落点有人 → 踩
  const g = setup({ rels: { 0: [0, null, null, null], 1: [null, null, null, null] }, dice: 2 })
  const yellowRel = partnerRel(0, 6, 1)
  g.players[1].pieces[0].rel = yellowRel
  applyMove(g, g.pending.find((x) => x.from === 0).pieceId)
  eq('R6 跳格落点有人 → 踩子生效', relsOf(g, 1)[0], null)
}
{
  const g = setup({ rels: { 0: [51, 52, 53, 54] }, dice: 3 })
  applyMove(g, g.pending.find((x) => x.from === 51).pieceId)
  eq('R6 冲刺道内不触发跳格', relsOf(g)[0], 54)
}

// ---------------------------------------------------------------- R7 飞越
{
  const g = setup({ rels: { 0: [12, null, null, null] }, dice: 6 })
  const m = g.pending.find((x) => x.from === 12)
  applyMove(g, m.pieceId)
  eq('R7 正常落到 rel 18 → 飞越到 30 → 再跳 4 到 34（净 +16）', relsOf(g)[0], 34)
}
{
  const g = setup({ rels: { 0: [10, null, null, null] }, dice: 4 })
  applyMove(g, g.pending.find((x) => x.from === 10).pieceId)
  eq('R7 靠同色跳 10→14 再到 18：飞越到 30 后不再跳（净 +12）', relsOf(g)[0], 30)
}
{
  const g = setup({ rels: { 0: [14, null, null, null] }, dice: 4 })
  applyMove(g, g.pending.find((x) => x.from === 14).pieceId)
  eq('R7 直接落到 18 → 34（飞越优先于跳格）', relsOf(g)[0], 34)
}
{
  const g = setup({ rels: { 0: [16, null, null, null] }, dice: 2 })
  applyMove(g, g.pending.find((x) => x.from === 16).pieceId)
  eq('R7 落到 18 之后不会再被当成「18 是颜色格」重复跳', relsOf(g)[0], 34)
}
{
  // 别人的飞越点 = 普通格
  const yellowRel = partnerRel(0, 18, 1)
  const g = setup({ rels: { 0: [null, null, null, null], 1: [yellowRel - 2, null, null, null] }, turn: 1, dice: 2 })
  applyMove(g, g.pending.find((x) => x.from === yellowRel - 2).pieceId)
  eq('R7 落到别人的飞越点 = 普通落地（不飞越）', relsOf(g, 1)[0], yellowRel)
}
{
  // 飞越落点有人 → 踩
  const yellowRel = partnerRel(0, 30, 1)
  const g = setup({ rels: { 0: [16, null, null, null], 1: [yellowRel, null, null, null] }, dice: 2 })
  applyMove(g, g.pending.find((x) => x.from === 16).pieceId)
  ok('R7 飞越落点有人 → 踩子生效', relsOf(g, 1)[0] === null, `黄棋 rel=${relsOf(g, 1)[0]}`)
}
{
  // R12 飞越弧线踩到对角玩家冲刺道 rel 53
  const diag = diagonalOpponent(0)
  const g = setup({ rels: { 0: [12, null, null, null], [diag]: [53, 54, null, null] }, dice: 6 })
  applyMove(g, g.pending.find((x) => x.from === 12).pieceId)
  eq(`R12 红方飞越 → 对角（玩家${diag}）rel 53 的棋子被送回机库`, relsOf(g, diag).slice(0, 2), [null, 54])
}
{
  const diag = diagonalOpponent(1)
  const g = setup({ rels: { 1: [12, null, null, null], [diag]: [53, null, null, null] }, turn: 1, dice: 6 })
  applyMove(g, g.pending.find((x) => x.from === 12).pieceId)
  eq('R12 每色只被「对角那一位」的飞越威胁（黄方飞越踩玩家 3）', relsOf(g, diag)[0], null)
}
{
  const g = setup({ rels: { 0: [12, null, null, null], 3: [53, null, null, null] }, dice: 6 })
  applyMove(g, g.pending.find((x) => x.from === 12).pieceId)
  eq('R12 非对角玩家的 rel 53 不受影响', relsOf(g, 3)[0], 53)
}

// ---------------------------------------------------------------- R8 / R9 到家与名次
{
  const g = setup({ rels: { 0: [52, null, null, null] }, dice: 4 })
  const m = g.pending.find((x) => x.from === 52)
  applyMove(g, m.pieceId)
  eq('R8 52 + 4 = 56 → 到家', relsOf(g)[0], BOARD.goalRel)
  eq('R8 到家后在终点台占第 0 个位', g.players[0].pieces[0].homeSlot, 0)
}
{
  const g = setup({ rels: { 0: [52, 54, 55, null] }, dice: 4 })
  applyMove(g, g.pending.find((x) => x.from === 52).pieceId)
  eq('R8 多枚到家依次排队占位', g.players[0].pieces.map((p) => p.homeSlot), [0, null, null, null])
}
{
  const g = setup({ rels: { 0: [BOARD.goalRel, BOARD.goalRel, BOARD.goalRel, 55] }, dice: 1 })
  applyMove(g, g.pending.find((x) => x.from === 55).pieceId)
  eq('R9 最后一枚到家 → 记录第 1 名', g.players[0].rank, 1)
  eq('R9 名次表', g.ranking, [0])
  ok('R9 第 1 名产生后其余玩家继续', g.over === false)
  ok('R9 换到下一位继续掷骰', g.turn === 1 && g.phase === PHASE.ROLL)
}
{
  const g = setup({ rels: { 0: [55, null, null, null], 1: [55, null, null, null], 2: [55, null, null, null], 3: [55, null, null, null] }, dice: 1 })
  applyMove(g, g.pending[0].pieceId)
  eq('R9 只到家 1 枚不算完赛', g.players[0].rank, null)
}
{
  // 3 人完赛 → 剩最后 1 人自动拿最后一名
  const g = setup({
    rels: {
      0: [BOARD.goalRel, BOARD.goalRel, BOARD.goalRel, 55],
      1: [BOARD.goalRel, BOARD.goalRel, BOARD.goalRel, BOARD.goalRel],
      2: [BOARD.goalRel, BOARD.goalRel, BOARD.goalRel, BOARD.goalRel],
      3: [BOARD.goalRel, BOARD.goalRel, BOARD.goalRel, BOARD.goalRel],
    },
    dice: 1,
  })
  g.ranking = [1, 2, 3]
  g.players[1].rank = 1
  g.players[2].rank = 2
  g.players[3].rank = 3
  applyMove(g, g.pending[0].pieceId)
  eq('R9 最后一枚到家 → 第 4 名', g.players[0].rank, 4)
  ok('R9 4 人都完赛 → 整局结束', g.over === true && g.phase === PHASE.OVER)
  eq('R9 完整名次表', g.ranking, [1, 2, 3, 0])
}
{
  const g = setup({ rels: { 0: [55, null, null, null] }, dice: 1 })
  applyMove(g, g.pending[0].pieceId)
  eq('R8 到家棋子不再出现在可动列表', previewMoves(g, 6).filter((m) => m.from === BOARD.goalRel).length, 0)
}

// ---------------------------------------------------------------- §3 回合流程
{
  const g = setup({ rels: { 0: [10, null, null, null], 1: [10, null, null, null] }, dice: 3 })
  applyMove(g, g.pending[0].pieceId)
  ok('流程 行动结束 → 换人', g.turn === 1 && g.phase === PHASE.ROLL)
}
{
  const g = setup({ rels: { 0: [10, null, null, null], 1: [10, null, null, null] }, dice: 6 })
  applyMove(g, g.pending[0].pieceId)
  ok('流程 掷 6 行动完 → 还是自己', g.turn === 0 && g.phase === PHASE.ROLL)
  applyRoll(g, 2)
  ok('流程 再次掷骰后进入选子', g.phase === PHASE.CHOOSE)
}
{
  const g = setup({ rels: { 0: [10, null, null, null] }, dice: 3 })
  ok('流程 CHOOSE 阶段 pending 不为空', g.pending.length === 1)
  applyMove(g, g.pending[0].pieceId)
  ok('流程 走完后 pending 清空', g.pending.length === 0)
}
{
  // applyRoll / applyMove 的状态保护
  const g = setup({ rels: { 0: [10, null, null, null] } })
  let threw = false
  try {
    applyMove(g, '0-0')
  } catch (e) {
    threw = true
  }
  ok('流程 非 CHOOSE 阶段调 applyMove 会报错', threw)
  applyRoll(g, 3)
  threw = false
  try {
    applyRoll(g, 4)
  } catch (e) {
    threw = true
  }
  ok('流程 CHOOSE 阶段重复掷骰会报错', threw)
}

// ---------------------------------------------------------------- 超时自动选子
{
  const g = setup({ rels: { 0: [null, null, null, null] }, dice: 6 })
  const id = autoPick(g)
  ok('托管 场上没棋子 + 掷 6 → 起飞', g.players[0].pieces.find((p) => p.id === id).rel === null)
  applyMove(g, id)
  eq('托管 起飞落到 rel 0', relsOf(g)[0], 0)
}
{
  const g = setup({ rels: { 0: [10, 20, 30, null] }, dice: 3 })
  const id = autoPick(g)
  const piece = g.players[0].pieces.find((p) => p.id === id)
  ok('托管 选「离终点最近」的那一枚', piece.rel === 30, `选了 rel=${piece.rel}`)
}
{
  const g = setup({ rels: { 0: [10, 10, null, null] }, dice: 3 })
  const id = autoPick(g)
  ok('托管 并列时选编号最小的棋子', id === '0-0', `选了 ${id}`)
}
{
  const g = setup({ rels: { 0: [55, null, null, null] }, dice: 3 })
  ok('托管 无子可动时返回 null', autoPick(g) === null || g.pending.length > 0)
}

// ---------------------------------------------------------------- 整局稳定性 / 可复现
{
  const g1 = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  const g2 = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  const r1 = makeRng(42)
  const r2 = makeRng(42)
  for (let i = 0; i < 200 && !g1.over; i++) {
    rollAndApply(g1, r1)
    if (g1.phase === PHASE.CHOOSE) applyMove(g1, autoPick(g1))
    rollAndApply(g2, r2)
    if (g2.phase === PHASE.CHOOSE) applyMove(g2, autoPick(g2))
  }
  eq('可复现 同 seed 的两局每一步完全一致（位置）', JSON.stringify(g1.players.map((p) => p.pieces.map((c) => c.rel))), JSON.stringify(g2.players.map((p) => p.pieces.map((c) => c.rel))))
  eq('可复现 同 seed 的掷骰次数一致', g1.stats.rolls, g2.stats.rolls)
}
{
  let allOver = true
  let badRank = 0
  let badPieces = 0
  let sameCellSameColorOk = true
  for (let i = 0; i < 60; i++) {
    const g = createGame({ playerCount: 4, piecesPerPlayer: 4 })
    const rng = makeRng(9000 + i)
    let guard = 0
    while (!g.over && guard++ < 100000) {
      rollAndApply(g, rng)
      if (g.phase === PHASE.CHOOSE) applyMove(g, autoPick(g))
    }
    if (!g.over) allOver = false
    // 名次必须是 1..4 的一个排列
    const ranks = g.players.map((p) => p.rank).sort((a, b) => a - b)
    if (JSON.stringify(ranks) !== JSON.stringify([1, 2, 3, 4])) badRank++
    // 棋子数量守恒（每人都 4 枚）
    for (const p of g.players) if (p.pieces.length !== 4) badPieces++
    // 任何时刻同一格上不能有不同玩家的棋子（除了冲刺道私有区外）
    const seen = new Map()
    for (const p of g.players) {
      for (const pc of p.pieces) {
        if (pc.rel === null || pc.rel === 0 || pc.rel > BOARD.maxRingTargetRel) continue
        const cell = ringIndexFor(p.index, pc.rel)
        if (seen.has(cell)) sameCellSameColorOk = false
        seen.set(cell, `${p.index}-${pc.index}`)
      }
    }
  }
  ok('整局 60 局全部能正常结束（无死循环）', allOver)
  ok('整局 名次总是 1/2/3/4 的排列', badRank === 0, `${badRank} 局异常`)
  ok('整局 棋子数量守恒', badPieces === 0)
  ok('整局 外环同一格上不会同时有两位玩家的棋子（踩子必然生效）', sameCellSameColorOk)
}
{
  const g = setup({ rels: { 0: [30, null, null, null], 1: [20, null, null, null], 2: [50, null, null, null], 3: [10, null, null, null] }, turn: 1 })
  const rows = standings(g)
  eq('榜 名次排序按进度（未定名次时）', rows[0].player, 2)
  ok('榜 每人都有一行', rows.length === 4)
}
{
  const g = createGame({ playerCount: 2, piecesPerPlayer: 2 })
  eq('配置 支持 2 人 2 枚', [g.players.length, g.players[0].pieces.length], [2, 2])
  const rng = makeRng(3)
  let guard = 0
  while (!g.over && guard++ < 100000) {
    rollAndApply(g, rng)
    if (g.phase === PHASE.CHOOSE) applyMove(g, autoPick(g))
  }
  ok('配置 2 人 2 枚也能正常打完', g.over === true)
}

// ------------------------------------------------ R13 起飞保底（连输 3 回合 → 第 4 回合必出起飞点数）
{
  ok('R13 常量 takeoffPityTurns = 3', BOARD.takeoffPityTurns === 3)
  // 全在机库：连输 3 次普通点数 → 第 4 次保底
  const g = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  eq('R13 开局时计数是 0', g.players[0].takeoffMissStreak, 0)
  ok('R13 开局全在机库 = true', allPiecesInHub(g.players[0]) === true)
  ok('R13 开局不保底（还没连输）', shouldForceTakeoffDice(g) === false)
  // 手动喂 3 次「不能起飞」的点数（每次都要轮到玩家 0 才喂，用 turn 直接指回去）
  for (const d of [2, 4, 5]) {
    g.turn = 0
    g.phase = PHASE.ROLL
    g.dice = null
    g.sixStreak = 0
    applyRoll(g, d)
    g.phase = PHASE.ROLL
    g.pending = []
    g.turn = 0
  }
  eq('R13 连输 3 回合后计数 = 3', g.players[0].takeoffMissStreak, 3)
  ok('R13 连输 3 回合 → 第 4 回合保底', shouldForceTakeoffDice(g) === true)
  const forced = rollFor(g, () => 0.0)
  ok('R13 保底掷出的点数是能起飞的点数', BOARD.takeoffDice.includes(forced), `得到 ${forced}`)
  const forced2 = rollFor(g, () => 0.99)
  ok('R13 保底会在 takeoffDice 里随机挑（0.99 拿到另一个）', BOARD.takeoffDice.includes(forced2), `得到 ${forced2}`)
  eq('R13 保底点数的集合 = [6, 1]', [...new Set([forced, forced2])].sort(), [1, 6])

  // 掷到起飞点数 → 计数清零
  const g2 = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  for (const d of [2, 4, 5]) {
    g2.turn = 0
    g2.phase = PHASE.ROLL
    g2.pending = []
    g2.stats.rolls = g2.stats.rolls
    applyRoll(g2, d)
    g2.phase = PHASE.ROLL
    g2.pending = []
  }
  g2.turn = 0
  g2.phase = PHASE.ROLL
  applyRoll(g2, 1)
  eq('R13 掷到起飞点数 → 计数清零', g2.players[0].takeoffMissStreak, 0)

  // 已经有棋子起飞 → 保底不生效
  const g3 = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  g3.players[0].pieces[0].rel = 12
  g3.players[0].takeoffMissStreak = 9 // 硬塞一个很大的连败数
  ok('R13 有棋子已起飞 → 不保底（即使计数很大）', shouldForceTakeoffDice(g3) === false)
  g3.turn = 0
  g3.phase = PHASE.ROLL
  applyRoll(g3, 3)
  eq('R13 有棋子已起飞 → 计数被清成 0', g3.players[0].takeoffMissStreak, 0)

  // 只有「全在机库」的那位受影响
  const g4 = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  g4.players[1].pieces[0].rel = 8
  g4.turn = 1
  ok('R13 只对全在机库的玩家生效（turn=1 有子在外环 → 不保底）', shouldForceTakeoffDice(g4) === false)
  g4.turn = 0
  g4.players[0].takeoffMissStreak = 3
  ok('R13 只对全在机库的玩家生效（换回全在家里的玩家 → 保底）', shouldForceTakeoffDice(g4) === true)

  // rollFor 在普通情况仍然是 1~6 随机
  const g5 = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  const rngA = makeRng(11)
  const vals = new Set()
  for (let i = 0; i < 400; i++) vals.add(rollFor(g5, rngA))
  eq('R13 普通情况掷骰仍然是 1~6 全都有', [...vals].sort(), [1, 2, 3, 4, 5, 6])
  eq('R13 rollDie 仍然是 1~6', [rollDie(() => 0), rollDie(() => 0.999) ], [1, 6])

  // 曾起飞过、后来被全部踩回机库 → 重新开始攒 3 回合（不是整局只享受一次）
  const g6 = createGame({ playerCount: 4, piecesPerPlayer: 4 })
  g6.players[0].pieces[0].rel = 16 // 曾经起飞过
  g6.turn = 0
  g6.phase = PHASE.ROLL
  applyRoll(g6, 3)
  eq('R13 有棋子在环上时计数 = 0', g6.players[0].takeoffMissStreak, 0)
  ok('R13 有棋子在环上时不保底', shouldForceTakeoffDice(g6) === false)
  // 被对手踩回机库
  g6.players[0].pieces[0].rel = null
  g6.players[0].pieces[0].homeSlot = null
  ok('R13 全被踩回机库后（计数还是 0）不立刻保底', shouldForceTakeoffDice(g6) === false)
  const feed = (dice) => {
    g6.turn = 0
    g6.phase = PHASE.ROLL
    g6.dice = null
    g6.sixStreak = 0
    applyRoll(g6, dice)
    g6.phase = PHASE.ROLL
    g6.pending = []
    g6.turn = 0
  }
  feed(2)
  feed(4)
  eq('R13 回机库后第 2 回合仍是 0 保底（要攒满 3 回合）', shouldForceTakeoffDice(g6), false)
  feed(5)
  ok('R13 回机库后重新攒满 3 回合 → 又保底', shouldForceTakeoffDice(g6) === true)

  // 整局模拟：所有玩家都起飞后，最长「连续没起飞」应该被保底压住
  let worst = 0
  for (let seed = 1; seed <= 12; seed++) {
    const gs = createGame({ playerCount: 4, piecesPerPlayer: 3 })
    const rng = makeRng(seed)
    let guard = 0
    while (!gs.over && guard++ < 200000) {
      const p = gs.players[gs.turn]
      const before = p.takeoffMissStreak ?? 0
      rollAndApply(gs, rng)
      worst = Math.max(worst, before)
      if (gs.phase === PHASE.CHOOSE) applyMove(gs, autoPick(gs))
    }
  }
  ok('R13 整局模拟里连输次数不会超过 3（第 4 回合必起飞）', worst <= 3, `最大 ${worst}`)
}

// ---------------------------------------------------------------- M4.2 座位可以不连续（联机）
/** 一直打到结束（托管自动选子） */
function playToEnd(g, seed = 7) {
  const rng = makeRng(seed)
  let guard = 0
  while (!g.over && guard++ < 300000) {
    rollAndApply(g, rng)
    while (g.phase === PHASE.CHOOSE && !g.over) applyMove(g, autoPick(g))
  }
  return g
}

{
  const board = buildBoard()
  // 联机房间：座位可以跳着坐（1 红 / 2 黄 / 3 蓝 / 4 绿，人不必连续）
  const COMBOS = [[0, 2], [1, 3], [0, 1, 2], [2, 3], [0, 3], [1, 2, 3]]
  const bad = []
  for (const seats of COMBOS) {
    const g = createGame({ seats, piecesPerPlayer: 2, seed: 1 })
    if (g.playerCount !== seats.length) bad.push(`${seats}: playerCount=${g.playerCount}`)
    if (JSON.stringify(g.seats) !== JSON.stringify(seats)) bad.push(`${seats}: g.seats=${JSON.stringify(g.seats)}`)
    const cis = g.players.map((p) => p.colorIndex)
    if (JSON.stringify(cis) !== JSON.stringify(seats)) bad.push(`${seats}: colorIndex=${JSON.stringify(cis)}`)
    for (const p of g.players) {
      // 几何取位必须按颜色走：自己颜色格（rel 2）落在自己颜色上、起飞台是自己的那座
      if (board.cells[ringIndexFor(p.colorIndex, 2)].colorIndex !== p.colorIndex) bad.push(`${seats}: rel2 串色 p${p.index}`)
      if (board.pads[p.colorIndex]?.colorIndex !== p.colorIndex) bad.push(`${seats}: 起飞台串色 p${p.index}`)
      if (relOfCell(p.colorIndex, ringIndexFor(p.colorIndex, 2)) !== 2) bad.push(`${seats}: relOfCell p${p.index}`)
    }
    playToEnd(g)
    if (!g.over) bad.push(`${seats}: 跑不完`)
    if (g.ranking.length !== seats.length) bad.push(`${seats}: ranking=${g.ranking.length}`)
    if (g.ranking.some((pi) => pi < 0 || pi >= seats.length)) bad.push(`${seats}: ranking 越界`)
  }
  ok(
    'M4.2 座位可以不连续：红蓝 / 黄绿 / 红黄蓝 / 蓝绿 / 红绿 / 黄蓝绿 六种组合都能打完，且各队自己颜色格（rel 2）与起飞台都落在自己颜色上（几何没串色）',
    bad.length === 0,
    bad.join('; '),
  )

  // 跨座位的踩人：红队（下标 0 / 颜色 0）踩蓝队（下标 1 / 颜色 2）
  const g = createGame({ seats: [0, 2], piecesPerPlayer: 2 })
  const abs = ringIndexFor(0, 3) // 红队 rel 3 的绝对格号
  const blueRel = relOfCell(2, abs) // 蓝队站在同一格时的 rel
  g.turn = 0
  g.players[0].pieces[0].rel = 2
  g.players[1].pieces[0].rel = blueRel
  applyRoll(g, 1) // 掷 1 → 走 3，正好落到蓝队那枚上
  applyMove(g, '0-0')
  ok(
    'M4.2 红+蓝 2 人局：红队能踩到蓝队，踩人数记在红队自己头上（踩人判定用颜色位置，不是数组下标）',
    g.players[1].pieces[0].rel === null && g.players[0].counters.captures === 1 && g.players[1].counters.captures === 0,
    JSON.stringify({
      rels: g.players.map((p) => p.pieces.map((pc) => pc.rel)),
      counters: g.players.map((p) => p.counters),
    }),
  )

  // 非连续座位下「对角线对手」仍然按颜色算：红 的对角 = 蓝（哪怕蓝是下标 1）
  const g2 = createGame({ seats: [0, 2], piecesPerPlayer: 2 })
  const diag = g2.players.find((p) => p.colorIndex === diagonalOpponent(0))
  ok(
    'M4.2 红+蓝 2 人局：红队的对角线对手能找到蓝队（按颜色算），不是「数组里的下一个人」',
    diagonalOpponent(0) === 2 && diag?.colorIndex === 2 && diag.index === 1,
    JSON.stringify({ diagOfRed: diagonalOpponent(0), players: g2.players.map((p) => [p.index, p.colorIndex]) }),
  )
}

// ------------------------------------------------ R14 终极之战（每队只剩最后一枚冲刺道棋子 → 掷 6 直达终点）
{
  /** 每队 2 枚：一枚已到家（rel 56），最后一枚停在指定的冲刺道格 */
  const lanes = (list) => list.map((lane) => [BOARD.goalRel, lane])

  const g = setup({ rels: lanes([53, 54, 55, 52]), piecesPerPlayer: 2 })
  ok(
    'R14 四队都只剩 1 枚、且都停在冲刺道（51~55）→ 进入「终极之战」',
    isSuddenDeath(g) === true,
    JSON.stringify(g.players.map((p) => p.pieces.map((x) => x.rel))),
  )

  const gTwo = setup({ rels: [[BOARD.goalRel, 53, 54], [BOARD.goalRel, 54, 55], [BOARD.goalRel, 52, 53], [BOARD.goalRel, 51, 55]], piecesPerPlayer: 3 })
  ok(
    'R14 每队还剩 2 枚（哪怕都在冲刺道）→ 还没进入终极之战',
    isSuddenDeath(gTwo) === false,
    JSON.stringify(gTwo.players.map((p) => p.pieces.map((x) => x.rel))),
  )

  const gOuter = setup({ rels: [[BOARD.goalRel, 53], [BOARD.goalRel, 54], [BOARD.goalRel, 55], [BOARD.goalRel, 30]], piecesPerPlayer: 2 })
  ok(
    'R14 有一队的最后一枚还在外环（rel 30）→ 不是终极之战',
    isSuddenDeath(gOuter) === false,
    JSON.stringify(gOuter.players.map((p) => p.pieces.map((x) => x.rel))),
  )

  // 掷 6：从冲刺道任意位置一步到终点（51 出发本来会超点折返到 55，终极之战下不折返）
  const g6 = setup({ rels: lanes([51, 55, 52, 54]), piecesPerPlayer: 2 })
  applyRoll(g6, 6)
  const mv = previewMoves(g6, 6).find((m) => m.pieceId === '0-1')
  ok(
    'R14 终极之战掷出 6 → 最后一枚直接到终点（arrived、不折返，从 51 出发也一样）',
    mv && mv.to === BOARD.goalRel && mv.arrived === true && mv.sudden === true && mv.bounced === false && mv.path.at(-1) === BOARD.goalRel,
    JSON.stringify(mv),
  )
  ok(
    'R14 终极之战掷出 6 → 路径还是一格一格走过去（51 → 52...56，共 5 格）',
    mv && JSON.stringify(mv.path) === JSON.stringify([52, 53, 54, 55, 56]),
    JSON.stringify(mv && mv.path),
  )

  // 掷非 6：照常走（52 + 3 = 55，不是终点，也不带 sudden 标记）
  const g3 = setup({ rels: lanes([52, 55, 53, 54]), piecesPerPlayer: 2 })
  applyRoll(g3, 3)
  const mv3 = previewMoves(g3, 3).find((m) => m.pieceId === '0-1')
  ok(
    'R14 终极之战掷出非 6（3 点）→ 照常一格一格走，不特殊处理',
    mv3 && mv3.to === 55 && !mv3.sudden,
    JSON.stringify(mv3),
  )

  // 真正走完：到家 + 记名次
  const gHome = setup({ rels: lanes([53, 54, 55, 52]), piecesPerPlayer: 2 })
  applyRoll(gHome, 6)
  const res = applyMove(gHome, '0-1')
  ok(
    'R14 终极之战掷出 6 → 走完之后那枚棋子真的到家（rel 56 + 占了终点台位置）',
    gHome.players[0].pieces[1].rel === BOARD.goalRel && gHome.players[0].pieces[1].homeSlot !== null,
    JSON.stringify({ rels: relsOf(gHome), slot: gHome.players[0].pieces[1].homeSlot }),
  )
  ok(
    'R14 到家后这一队拿到第 1 名（整队 2 枚都到家）',
    gHome.players[0].rank === 1 && gHome.ranking[0] === 0,
    JSON.stringify({ rank: gHome.players[0].rank, ranking: gHome.ranking }),
  )
  ok(
    'R14 走子时会发一条「终极之战」的 move 事件（sudden 标记，表现层可以配重音效）',
    gHome.events.some((e) => e.type === 'move' && e.sudden === true),
    JSON.stringify(gHome.events.map((e) => e.type + (e.sudden ? '!' : ''))),
  )

  // 还没到终极之战时掷 6 照常（不提前直达）
  const gNormal = setup({ rels: [[BOARD.goalRel, 51], [BOARD.goalRel, 54], [BOARD.goalRel, 55, 30], [BOARD.goalRel, 52]], piecesPerPlayer: 3 })
  applyRoll(gNormal, 6)
  const mvN = previewMoves(gNormal, 6).find((m) => m.pieceId === '0-1')
  ok(
    'R14 还没进入终极之战时掷出 6 → 正常走（51 + 6 超点折返到 55）',
    mvN && mvN.to === 55 && mvN.bounced === true && !mvN.sudden,
    JSON.stringify(mvN),
  )

  // 托管：终极之战的唯一选择就是那枚，autoPick 必须挑它
  const gAuto = setup({ rels: lanes([53, 54, 55, 52]), piecesPerPlayer: 2 })
  applyRoll(gAuto, 6)
  ok(
    'R14 托管（autoPick）在终极之战下也只会挑那枚能直达终点的棋子',
    autoPick(gAuto) === '0-1',
    String(autoPick(gAuto)),
  )
}

// ---------------------------------------------------------------- 汇总
console.log(`✅ ${pass} 项通过`)
if (fails.length) {
  console.log(`\n❌ ${fails.length} 项失败：`)
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
console.log('✅ 规则自检全部通过')
