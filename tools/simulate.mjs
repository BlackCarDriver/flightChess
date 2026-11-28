/**
 * 整局模拟：用规则内核自己打 N 局，看看一局到底要多久、规则会不会卡死。
 *
 * 用法：
 *   node tools/simulate.mjs            # 默认 1000 局 × 4 人 × 4 枚
 *   node tools/simulate.mjs 300        # 改局数
 *   node tools/simulate.mjs 300 3      # 改局数 + 玩家人数
 *   node tools/simulate.mjs 300 4 --pieces 2,3,4
 *   node tools/simulate.mjs --roll 2.0 --move 1.5   # 改时间模型（秒/动作）
 */
import { BOARD } from '../src/config.js'
import { createGame, makeRng, rollAndApply, applyMove, autoPick, PHASE, standings } from '../src/core/engine.js'

const argv = process.argv.slice(2)
const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined ? Number(v) : d)
const games = num(argv[0] && !argv[0].startsWith('--') ? argv[0] : undefined, 1000)
const playersArg = num(argv[1] && !argv[1].startsWith('--') ? argv[1] : undefined, 4)

function argOf(name, dflt) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : dflt
}
const piecesList = String(argOf('pieces', '4'))
  .split(',')
  .map(Number)
  .filter((n) => n > 0)
const ROLL_SEC = num(argOf('roll'), 1.8) // 掷骰动作（含真人点击的思考时间）
const MOVE_SEC = num(argOf('move'), 1.4) // 走一格到落地结算（动画，可加速）
const TURN_SEC = num(argOf('turns'), 0.3) // 换人提示

const MEDALS = ['🥇', '🥈', '🥉', '4️⃣']

function pct(arr, q) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))]
}
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0)

function playOne(playerCount, piecesPerPlayer, seed) {
  const g = createGame({ playerCount, piecesPerPlayer })
  const rng = makeRng(seed)
  let guard = 0
  let moves = 0
  let sixVoids = 0
  let noMove = 0
  while (!g.over && guard++ < 100000) {
    rollAndApply(g, rng)
    if (g.phase === PHASE.CHOOSE) {
      const id = autoPick(g)
      if (!id) throw new Error('CHOOSE 状态却选不出棋子')
      applyMove(g, id)
      moves++
    }
  }
  if (!g.over) throw new Error('100000 步还没打完，规则可能死循环')
  for (const e of g.events) {
    if (e.type === 'sixVoid') sixVoids++
    if (e.type === 'noMove') noMove++
  }
  const rolls = g.stats.rolls
  const mins = (rolls * ROLL_SEC + moves * MOVE_SEC + g.stats.turns * TURN_SEC) / 60
  return {
    rolls,
    moves,
    turns: g.stats.turns,
    mins,
    ranking: g.ranking,
    stats: g.stats,
    sixVoids,
    noMove,
    standings: standings(g),
  }
}

console.log(`规则版本 ${BOARD.ruleVersion ?? '0.1.0'} ｜ 棋盘 ${BOARD.ringSize} 格 ｜ 每位走 ${BOARD.goalRel} 步到家`)
console.log(
  `时间模型：掷骰 ${ROLL_SEC}s + 走子 ${MOVE_SEC}s + 换人 ${TURN_SEC}s（真人热座的实际操作速度，M2 动画可加速）\n`,
)

const rows = []
for (const pieces of piecesList) {
  const runs = []
  for (let i = 0; i < games; i++) runs.push(playOne(playersArg, pieces, 1000 + i * 7))
  const rolls = runs.map((r) => r.rolls)
  const mins = runs.map((r) => r.mins)
  const sum = (f) => runs.reduce((a, r) => a + f(r), 0)
  rows.push({
    pieces,
    rollsAvg: avg(rolls),
    rollsP10: pct(rolls, 0.1),
    rollsP90: pct(rolls, 0.9),
    minsAvg: avg(mins),
    minsP10: pct(mins, 0.1),
    minsP90: pct(mins, 0.9),
    turnsAvg: avg(runs.map((r) => r.turns)),
    cap: avg(runs.map((r) => r.stats.captures)),
    fly: avg(runs.map((r) => r.stats.flyovers)),
    jump: avg(runs.map((r) => r.stats.jumps)),
    bounce: avg(runs.map((r) => r.stats.bounces)),
    void6: avg(runs.map((r) => r.sixVoids)),
    noMove: avg(runs.map((r) => r.noMove)),
    homes: avg(runs.map((r) => r.stats.homes)),
    firstWin: avg(runs.map((r) => r.rolls)) / playersArg,
  })
}

const pad = (v, n = 8) => String(typeof v === 'number' ? v.toFixed(v < 10 ? 1 : 0) : v).padStart(n)
console.log(
  `${'棋子数'}${pad('平均掷骰')}${pad('掷骰10%~90%')}${pad('平均时长')}${pad('时长10%~90%')}${pad('踩子/局')}${pad('飞越/局')}${pad('跳格/局')}${pad('折返/局')}${pad('三连6/局')}`,
)
console.log('-'.repeat(96))
for (const r of rows) {
  console.log(
    `${`${r.pieces} 枚`}${pad(r.rollsAvg)}${pad(`${r.rollsP10}~${r.rollsP90}`)}${pad(`${r.minsAvg.toFixed(1)}分`)}${pad(
      `${r.minsP10.toFixed(0)}~${r.minsP90.toFixed(0)}分`,
    )}${pad(r.cap)}${pad(r.fly)}${pad(r.jump)}${pad(r.bounce)}${pad(r.void6)}`,
  )
}

console.log('\n目标：单局 10~15 分钟。')
for (const r of rows) {
  const ok = r.minsAvg >= 10 && r.minsAvg <= 15
  console.log(`  ${r.pieces} 枚/人（${playersArg} 人）：平均 ${r.minsAvg.toFixed(1)} 分钟 ${ok ? '✅ 落在目标区间' : '⚠️ 偏离目标'}`)
}

// 一局完整过程（给肉眼检查规则用）
const demo = playOne(playersArg, piecesList[0], 1000)
console.log(`\n示例一局（${playersArg} 人 / ${piecesList[0]} 枚）：${demo.rolls} 次掷骰、${demo.turns} 个回合、${demo.mins.toFixed(1)} 分钟`)
console.log(
  '  名次：' + demo.ranking.map((p, i) => `${MEDALS[i] ?? i + 1} 玩家${p}`).join('  ') ||
    '',
)
console.log(
  `  事件：踩子 ${demo.stats.captures}、飞越 ${demo.stats.flyovers}、跳格 ${demo.stats.jumps}、折返 ${demo.stats.bounces}、三连 6 作废 ${demo.sixVoids}、无子可动 ${demo.noMove}`,
)
