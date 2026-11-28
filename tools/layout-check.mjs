/**
 * 布局自检（不渲染，纯几何）：防止「机库伸出岛外 / 灌木压在环道上 / 冲刺道穿过别的格子」
 * 这类只有在画面上才看得出来的问题。
 * 用法：node tools/layout-check.mjs
 */
import { buildBoard } from '../src/core/board.js'
import { GEOM, BOARD } from '../src/config.js'
import { relPos, rotToward } from '../src/core/positions.js'

const board = buildBoard()
let fail = 0
const check = (name, ok, extra = '') => {
  if (!ok) fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? `  (${extra})` : ''}`)
}

const EPS = 0.02
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

/** 点是否在圆角方形内 */
function insideRoundedSquare(x, z, half, r) {
  const qx = Math.abs(x)
  const qz = Math.abs(z)
  if (qx > half || qz > half) return false
  const cx = half - r
  const cz = half - r
  if (qx <= cx || qz <= cz) return true
  return Math.hypot(qx - cx, qz - cz) <= r
}

/** 圆盘整体是否在圆角方形内 */
function discInside(c, radius, half, r) {
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * Math.PI * 2
    if (!insideRoundedSquare(c.x + Math.cos(a) * radius, c.z + Math.sin(a) * radius, half, r)) return false
  }
  return true
}

// ---- 1. 所有实体格子/台子（互不重叠） ----
const solids = []
board.cells.forEach((c) => solids.push({ name: `ring#${c.i}`, x: c.x, z: c.z, r: GEOM.cellRadius }))
board.lanes.forEach((l) =>
  l.cells.forEach((c) => solids.push({ name: `P${l.player} lane rel${c.rel}`, x: c.x, z: c.z, r: GEOM.laneCellRadius })),
)
board.lanes.forEach((l) => solids.push({ name: `P${l.player} goal`, x: l.goal.x, z: l.goal.z, r: GEOM.goalRadius }))
board.pads.forEach((p) => {
  solids.push({ name: `P${p.player} takeoff`, x: p.takeoff.x, z: p.takeoff.z, r: GEOM.cellRadius * 1.15 })
  p.slots.forEach((s, i) => solids.push({ name: `P${p.player} hubslot${i}`, x: s.x, z: s.z, r: 0.42 }))
})

let worst = { gap: Infinity }
for (let i = 0; i < solids.length; i++) {
  for (let j = i + 1; j < solids.length; j++) {
    const a = solids[i]
    const b = solids[j]
    const gap = dist(a, b) - (a.r + b.r)
    if (gap < worst.gap) worst = { gap, a: a.name, b: b.name }
  }
}
check('所有格子/台子互不重叠', worst.gap >= EPS, `最小间隙 ${worst.gap.toFixed(3)} @ ${worst.a} ↔ ${worst.b}`)

// ---- 2. 机库底板不压到别的格子（只允许压自己的停机位） ----
let hubWorst = { gap: Infinity }
board.pads.forEach((p) => {
  solids.forEach((s) => {
    if (s.name.startsWith(`P${p.player} hubslot`)) return
    const gap = dist(p.hub, s) - (GEOM.hubRadius + s.r)
    if (gap < hubWorst.gap) hubWorst = { gap, hub: `P${p.player}`, other: s.name }
  })
})
check('机库底板不压别的格子', hubWorst.gap >= EPS, `最小间隙 ${hubWorst.gap.toFixed(3)} @ ${hubWorst.hub} ↔ ${hubWorst.other}`)

// ---- 3. 所有东西都在草地岛内 ----
const outside = []
board.lanes.forEach((l) => l.cells.forEach((c) => {
  if (!discInside(c, GEOM.cellRadius, GEOM.grassHalf, GEOM.grassCorner)) outside.push(`P${l.player} lane${c.rel}`)
}))
board.cells.forEach((c) => {
  if (!discInside(c, GEOM.cellRadius, GEOM.grassHalf, GEOM.grassCorner)) outside.push(`ring#${c.i}`)
})
board.pads.forEach((p) => {
  if (!discInside(p.takeoff, GEOM.cellRadius * 1.15, GEOM.grassHalf, GEOM.grassCorner)) outside.push(`P${p.player} takeoff`)
  if (!discInside(p.hub, GEOM.hubRadius, GEOM.grassHalf, GEOM.grassCorner)) outside.push(`P${p.player} hub`)
})
board.lanes.forEach((l) => {
  if (!discInside(l.goal, GEOM.goalRadius, GEOM.grassHalf, GEOM.grassCorner)) outside.push(`P${l.player} goal`)
})
for (const deg of GEOM.decoAngles) {
  const a = (deg * Math.PI) / 180
  if (!discInside({ x: Math.cos(a) * GEOM.treeRadius, z: Math.sin(a) * GEOM.treeRadius }, 0.85, GEOM.grassHalf, GEOM.grassCorner)) outside.push(`tree${deg}`)
  for (const k of [-1, 1]) {
    const aa = a + k * 0.24
    if (!discInside({ x: Math.cos(aa) * GEOM.bushRadius, z: Math.sin(aa) * GEOM.bushRadius }, 0.5, GEOM.grassHalf, GEOM.grassCorner)) outside.push(`bush${deg}${k}`)
  }
}
check('所有物件都在草地岛内', outside.length === 0, outside.join(','))

// ---- 4. 中央池塘不与终点台/冲刺道打架 ----
const POND_R = GEOM.pondRadius + 0.1
let pondGap = { gap: Infinity }
const pondItems = [
  ...board.lanes.map((l) => ({ name: `P${l.player} goal`, x: l.goal.x, z: l.goal.z, r: GEOM.goalRadius })),
  ...board.lanes.flatMap((l) => l.cells.map((c) => ({ name: `P${l.player} lane${c.rel}`, x: c.x, z: c.z, r: GEOM.laneCellRadius }))),
]
pondItems.forEach((s) => {
  const gap = Math.hypot(s.x, s.z) - (POND_R + s.r)
  if (gap < pondGap.gap) pondGap = { gap, name: s.name }
})
check('中央池塘不压终点台/冲刺道', pondGap.gap >= EPS, `最小间隙 ${pondGap.gap.toFixed(3)} @ ${pondGap.name}`)

// ---- 5. 冲刺道方向指向棋盘中心（不会横穿相邻色区） ----
const laneOk = board.lanes.every((l) => {
  const a = dist(l.fork, l.goal)
  const b = Math.hypot(l.goal.x, l.goal.z)
  return a > 3 && b < Math.hypot(l.fork.x, l.fork.z) - 3
})
check('冲刺道确实朝棋盘中心延伸', laneOk)

// ---- 6. 飞越弧线：起点/落点都是自己颜色，穿越点在对手冲刺道 rel 53 附近 ----
const flyOk = board.flyovers.every((f) => {
  const fromCell = board.cells.find((c) => c.x === f.from.x && c.z === f.from.z)
  const toCell = board.cells.find((c) => c.x === f.to.x && c.z === f.to.z)
  return fromCell?.colorIndex === f.colorIndex && toCell?.colorIndex === f.colorIndex
})
check('飞越弧线端点在自己颜色格上', flyOk)

// ---- 7. 树 / 灌木不压到棋格、起飞台、机库 ----
const deco = []
for (const deg of GEOM.decoAngles) {
  const a = (deg * Math.PI) / 180
  deco.push({ name: `tree${deg}`, x: Math.cos(a) * GEOM.treeRadius, z: Math.sin(a) * GEOM.treeRadius, r: 0.85 })
  for (const k of [-1, 1]) {
    const aa = a + k * 0.24
    deco.push({ name: `bush${deg}${k}`, x: Math.cos(aa) * GEOM.bushRadius, z: Math.sin(aa) * GEOM.bushRadius, r: 0.5 })
  }
}
const hubSolids = board.pads.flatMap((p) => [
  { name: `P${p.player} hub`, x: p.hub.x, z: p.hub.z, r: GEOM.hubRadius },
  { name: `P${p.player} takeoff`, x: p.takeoff.x, z: p.takeoff.z, r: GEOM.cellRadius * 1.15 },
])
let decoWorst = { gap: Infinity }
deco.forEach((d) => {
  solids.forEach((s) => {
    const gap = dist(d, s) - (d.r + s.r)
    if (gap < decoWorst.gap) decoWorst = { gap, a: d.name, b: s.name }
  })
  hubSolids.forEach((s) => {
    const gap = dist(d, s) - (d.r + s.r)
    if (gap < decoWorst.gap) decoWorst = { gap, a: d.name, b: s.name }
  })
})
check('树/灌木不压棋格与机库', decoWorst.gap >= EPS, `最小间隙 ${decoWorst.gap.toFixed(3)} @ ${decoWorst.a} ↔ ${decoWorst.b}`)

// ---- 8. 外环外侧的走向箭头不压任何格子/台子/树 ----
const CHEV_R = 0.42
let flowWorst = { gap: Infinity }
const flowItems = [...solids, ...hubSolids, ...deco]
board.flowArrows.forEach((a, i) => {
  flowItems.forEach((s) => {
    const gap = dist(a, s) - (CHEV_R + s.r)
    if (gap < flowWorst.gap) flowWorst = { gap, a: `走向箭头#${i}(边${a.side})`, b: s.name }
  })
})
check('走向箭头不压棋格/机库/树', flowWorst.gap >= EPS, `最小间隙 ${flowWorst.gap.toFixed(3)} @ ${flowWorst.a} ↔ ${flowWorst.b}`)

// ---- 9. 机库↔起飞台 的「跑道」不压环道格/冲刺道格 ----
function segDist(p, a, b) {
  const vx = b.x - a.x
  const vz = b.z - a.z
  const wx = p.x - a.x
  const wz = p.z - a.z
  const l2 = vx * vx + vz * vz || 1
  const t = Math.max(0, Math.min(1, (wx * vx + wz * vz) / l2))
  return Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t))
}
let taxiWorst = { gap: Infinity }
board.pads.forEach((p) => {
  const seg = p.taxi
  const items = [
    ...board.cells.map((c) => ({ name: `ring#${c.i}`, x: c.x, z: c.z, r: GEOM.cellRadius })),
    ...board.lanes.flatMap((l) => l.cells.map((c) => ({ name: `P${l.player} lane${c.rel}`, x: c.x, z: c.z, r: GEOM.laneCellRadius }))),
  ]
  items.forEach((s) => {
    const gap = segDist(s, seg.from, seg.to) - (GEOM.taxiWidth / 2 + s.r)
    if (gap < taxiWorst.gap) taxiWorst = { gap, a: `P${p.player} 跑道`, b: s.name }
  })
})
check('机库↔起飞台跑道不压棋格', taxiWorst.gap >= EPS, `最小间隙 ${taxiWorst.gap.toFixed(3)} @ ${taxiWorst.a} ↔ ${taxiWorst.b}`)

// ---------- 朝向：rel50（进冲刺道前最后一格）眼睛就该朝终点 ----------
const facing = [2, 0].map((pi) => {
  const p50 = relPos(board, pi, BOARD.maxRingTargetRel)
  const p51 = relPos(board, pi, BOARD.homeFirstRel)
  const p49 = relPos(board, pi, BOARD.maxRingTargetRel - 1)
  const goal = board.lanes[pi].goal
  const toGoal = rotToward({ x: goal.x - p50.x, z: goal.z - p50.z })
  const angDiff = (a, b) => {
    let d = Math.abs(a - b) % (Math.PI * 2)
    return d > Math.PI ? Math.PI * 2 - d : d
  }
  return {
    pi,
    sameAsLane: angDiff(rotToward(p50.dir), rotToward(p51.dir)) < 0.02,
    towardGoal: angDiff(rotToward(p50.dir), toGoal) < 0.08,
    differsFrom49: angDiff(rotToward(p50.dir), rotToward(p49.dir)) > 0.02,
    deg: +((angDiff(rotToward(p50.dir), toGoal) * 180) / Math.PI).toFixed(1),
  }
})
check(
  'rel50 的棋子眼睛朝终点（与 rel51 同向，而不是继续朝环上的切线）',
  facing.every((f) => f.sameAsLane && f.towardGoal && f.differsFrom49),
  facing.map((f) => `P${f.pi} 偏 ${f.deg}°`).join(' / '),
)

console.log(fail ? `\n❌ ${fail} 项布局有问题` : '\n✅ 布局自检全部通过')
process.exit(fail ? 1 : 0)
