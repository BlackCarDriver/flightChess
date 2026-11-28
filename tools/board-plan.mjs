/**
 * 棋盘平面图（俯视）+ 自检，输出 docs/board-plan.svg
 * 用法：node tools/board-plan.mjs
 *
 * 用途：
 *  1) 不依赖浏览器就能核对几何与 rel 刻度（M0 的验收物之一）
 *  2) 浏览器里 D 键的 3D 格号层如果看不方便，可以看这张静态图
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildBoard, assertBoard } from '../src/core/board.js'
import { BOARD, COLORS, GEOM, ringIndexFor, playerColorIndex, cornerOfPlayer } from '../src/config.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

const board = buildBoard()
const checks = assertBoard(board)

let failed = 0
for (const c of checks) {
  if (!c.ok) failed++
  console.log(`${c.ok ? '✅' : '❌'} ${c.name}${c.extra ? `  (${c.extra})` : ''}`)
}
console.log(`\n自检：${checks.length - failed}/${checks.length} 通过`)

// ---- 画 SVG（俯视，x→右，z→下） ----
const S = 46 // 世界单位 → px
const PAD = 120
const minX = Math.min(...board.cells.map((c) => c.x), ...board.pads.map((p) => p.hub.x)) - 2
const maxX = Math.max(...board.cells.map((c) => c.x), ...board.pads.map((p) => p.hub.x)) + 2
const minZ = Math.min(...board.cells.map((c) => c.z), ...board.pads.map((p) => p.hub.z)) - 2
const maxZ = Math.max(...board.cells.map((c) => c.z), ...board.pads.map((p) => p.hub.z)) + 2
const W = (maxX - minX) * S + PAD * 2
const H = (maxZ - minZ) * S + PAD * 2
const X = (x) => (x - minX) * S + PAD
const Z = (z) => (z - minZ) * S + PAD
const hex = (n) => '#' + n.toString(16).padStart(6, '0')
const R = 0.46 * S

const out = []
out.push(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system,Helvetica,sans-serif">`,
)
out.push(`<rect width="${W}" height="${H}" fill="#eef7ff"/>`)
out.push(`<text x="${PAD}" y="44" font-size="26" font-weight="700" fill="#33475b">3D 飞行棋 · 棋盘平面图（M0）</text>`)
out.push(
  `<text x="${PAD}" y="76" font-size="15" fill="#5b7083">rel = 相对自己起飞格；圈内数字 = 环上第几格（1~52）；虚线 = 飞越弧线（rel 18 → 30，穿过对角对手冲刺道 rel 53）</text>`,
)

// 中央池塘
out.push(`<circle cx="${X(0).toFixed(1)}" cy="${Z(0).toFixed(1)}" r="${(GEOM.pondRadius * S).toFixed(1)}" fill="#8ed4f2" stroke="#f3efdf" stroke-width="${(0.1 * S).toFixed(1)}"/>`)

// 外环
for (const c of board.cells) {
  const col = COLORS[c.colorIndex]
  out.push(
    `<circle cx="${X(c.x).toFixed(1)}" cy="${Z(c.z).toFixed(1)}" r="${R.toFixed(1)}" fill="${hex(col.hex)}" stroke="#ffffff" stroke-width="2"/>`,
  )
  out.push(
    `<text x="${X(c.x).toFixed(1)}" y="${(Z(c.z) + 4).toFixed(1)}" font-size="11" text-anchor="middle" fill="#2c3e50" opacity="0.85">${c.i + 1}</text>`,
  )
}

// 冲刺道 + 终点
for (const lane of board.lanes) {
  const col = COLORS[lane.colorIndex]
  for (const c of lane.cells) {
    out.push(
      `<circle cx="${X(c.x).toFixed(1)}" cy="${Z(c.z).toFixed(1)}" r="${(GEOM.laneCellRadius * S).toFixed(1)}" fill="${hex(col.hex)}" stroke="#ffffff" stroke-width="3"/>`,
    )
    out.push(
      `<text x="${X(c.x).toFixed(1)}" y="${(Z(c.z) + 4).toFixed(1)}" font-size="10" text-anchor="middle" fill="#2c3e50">${c.rel}</text>`,
    )
    // 白色小箭头：指向终点
    {
      const px = -lane.dir.z
      const pz = lane.dir.x
      const tip = [c.x + lane.dir.x * 0.26, c.z + lane.dir.z * 0.26]
      const b1 = [c.x - lane.dir.x * 0.1 + px * 0.2, c.z - lane.dir.z * 0.1 + pz * 0.2]
      const b2 = [c.x - lane.dir.x * 0.1 - px * 0.2, c.z - lane.dir.z * 0.1 - pz * 0.2]
      out.push(
        `<polyline points="${[b1, tip, b2].map(([x, z]) => `${X(x).toFixed(1)},${Z(z).toFixed(1)}`).join(' ')}" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>`,
      )
    }
  }
  const g = lane.goal
  out.push(
    `<circle cx="${X(g.x).toFixed(1)}" cy="${Z(g.z).toFixed(1)}" r="${(GEOM.goalRadius * S).toFixed(1)}" fill="${hex(col.hex)}" opacity="0.9"/>`,
  )
  out.push(
    `<text x="${X(g.x).toFixed(1)}" y="${(Z(g.z) + 5).toFixed(1)}" font-size="13" text-anchor="middle" fill="#ffffff" font-weight="700">${col.symbol}56</text>`,
  )
  // 三角旗（朝棋盘外侧飘）——和 3D 里一致
  {
    const gl = Math.hypot(g.x, g.z) || 1
    const ox = g.x / gl
    const oz = g.z / gl
    const px = g.x + ox * 0.15
    const pz = g.z + oz * 0.15
    const tx = -oz
    const tz = ox
    out.push(
      `<polygon points="${[
        [px, pz],
        [px + ox * 1.0 + tx * 0.28, pz + oz * 1.0 + tz * 0.28],
        [px + ox * 1.0 - tx * 0.28, pz + oz * 1.0 - tz * 0.28],
      ]
        .map(([x, z]) => `${X(x).toFixed(1)},${Z(z).toFixed(1)}`)
        .join(' ')}" fill="${hex(col.hex)}" stroke="#ffffff" stroke-width="2"/>`,
    )
  }
}

// 飞越弧线（虚线）+ 穿越点
for (const f of board.flyovers) {
  const col = COLORS[f.colorIndex]
  const x0 = X(f.from.x)
  const z0 = Z(f.from.z)
  const cx = X(f.control.x)
  const cz = Z(f.control.z)
  const x1 = X(f.to.x)
  const z1 = Z(f.to.z)
  out.push(
    `<path d="M${x0.toFixed(1)},${z0.toFixed(1)} Q${cx.toFixed(1)},${cz.toFixed(1)} ${x1.toFixed(1)},${z1.toFixed(1)}" fill="none" stroke="${hex(col.hex)}" stroke-width="3" stroke-dasharray="9 7" opacity="0.75"/>`,
  )
  out.push(
    `<circle cx="${X(f.via.x).toFixed(1)}" cy="${Z(f.via.z).toFixed(1)}" r="13" fill="none" stroke="${hex(col.hex)}" stroke-width="3" stroke-dasharray="4 4"/>`,
  )
  out.push(
    `<text x="${(X(f.from.x)).toFixed(1)}" y="${(Z(f.from.z) - R - 6).toFixed(1)}" font-size="12" font-weight="700" text-anchor="middle" fill="${hex(col.hex)}">飞越点18</text>`,
  )
  // 起飞 / 降落 图案（和 3D 里的飞机图标对应）
  out.push(
    `<text x="${X(f.from.x).toFixed(1)}" y="${(Z(f.from.z) + 4).toFixed(1)}" font-size="15" text-anchor="middle" fill="#ffffff" font-weight="700">✈↑</text>`,
  )
  out.push(
    `<text x="${X(f.to.x).toFixed(1)}" y="${(Z(f.to.z) + 4).toFixed(1)}" font-size="15" text-anchor="middle" fill="#ffffff" font-weight="700">✈↓</text>`,
  )
}

// 起飞台 + 机库
for (const pad of board.pads) {
  const col = COLORS[pad.colorIndex]
  // 起飞台旗子（M1.3 取代原来的三角箭头）：旗杆立在起飞台背后，旗面朝自己的 rel 1 伸出，
  // 旗面上画一个指向 rel 1 的箭头 —— 和图里 3D 场景的样子对得上
  {
    const rel1 = board.cells[pad.afterCell]
    const dx = rel1.x - pad.takeoff.x
    const dz = rel1.z - pad.takeoff.z
    const l = Math.hypot(dx, dz) || 1
    const ux = dx / l
    const uz = dz / l
    // 旗杆（背后 0.62）
    const pole = [pad.takeoff.x - ux * 0.62, pad.takeoff.z - uz * 0.62]
    const flagLen = 0.66
    const flagWid = 0.46
    const flagC = [pole[0] + ux * (flagLen / 2), pole[1] + uz * (flagLen / 2)]
    const px = -uz
    const pz = ux
    const corner = (t, s) => [flagC[0] + ux * (flagLen / 2) * t + px * (flagWid / 2) * s, flagC[1] + uz * (flagLen / 2) * t + pz * (flagWid / 2) * s]
    out.push(
      `<polygon points="${[corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
        .map(([x, z]) => `${X(x).toFixed(1)},${Z(z).toFixed(1)}`)
        .join(' ')}" fill="${hex(col.hex)}" stroke="#fff" stroke-width="2.5" opacity="0.95"/>`,
    )
    // 旗面上的白箭头（指向 rel 1）
    const tip = [flagC[0] + ux * 0.26, flagC[1] + uz * 0.26]
    const tail = [flagC[0] - ux * 0.2, flagC[1] - uz * 0.2]
    out.push(
      `<line x1="${X(tail[0]).toFixed(1)}" y1="${Z(tail[1]).toFixed(1)}" x2="${X(tip[0]).toFixed(1)}" y2="${Z(tip[1]).toFixed(1)}" stroke="#fff" stroke-width="4" stroke-linecap="round"/>`,
    )
    out.push(
      `<polygon points="${[tip, [tip[0] - ux * 0.16 + px * 0.12, tip[1] - uz * 0.16 + pz * 0.12], [tip[0] - ux * 0.16 - px * 0.12, tip[1] - uz * 0.16 - pz * 0.12]]
        .map(([x, z]) => `${X(x).toFixed(1)},${Z(z).toFixed(1)}`)
        .join(' ')}" fill="#fff"/>`,
    )
    // 旗杆本身
    out.push(
      `<circle cx="${X(pole[0]).toFixed(1)}" cy="${Z(pole[1]).toFixed(1)}" r="${(0.055 * S).toFixed(1)}" fill="#fff" stroke="${hex(col.hex)}" stroke-width="2"/>`,
    )
  }
  out.push(
    `<circle cx="${X(pad.takeoff.x).toFixed(1)}" cy="${Z(pad.takeoff.z).toFixed(1)}" r="${(GEOM.cellRadius * 1.15 * S).toFixed(1)}" fill="#fff" stroke="${hex(col.hex)}" stroke-width="3.5"/>`,
  )
  out.push(
    `<text x="${X(pad.takeoff.x).toFixed(1)}" y="${(Z(pad.takeoff.z) + 5).toFixed(1)}" font-size="12" text-anchor="middle" font-weight="700" fill="${hex(col.hex)}">0</text>`,
  )
  out.push(
    `<circle cx="${X(pad.hub.x).toFixed(1)}" cy="${Z(pad.hub.z).toFixed(1)}" r="${(board.geom.hubRadius * S).toFixed(1)}" fill="${hex(col.light)}" stroke="${hex(col.hex)}" stroke-width="3"/>`,
  )
  // 机库 ↔ 起飞台 的「跑道」（后续给已起飞棋子停放）
  out.push(
    `<line x1="${X(pad.taxi.from.x).toFixed(1)}" y1="${Z(pad.taxi.from.z).toFixed(1)}" x2="${X(pad.taxi.to.x).toFixed(1)}" y2="${Z(pad.taxi.to.z).toFixed(1)}" stroke="${hex(col.light)}" stroke-width="${(GEOM.taxiWidth * S).toFixed(1)}" stroke-linecap="butt" opacity="0.95"/>`,
  )
  out.push(
    `<line x1="${X(pad.taxi.from.x).toFixed(1)}" y1="${Z(pad.taxi.from.z).toFixed(1)}" x2="${X(pad.taxi.to.x).toFixed(1)}" y2="${Z(pad.taxi.to.z).toFixed(1)}" stroke="#ffffff" stroke-width="${(0.1 * S).toFixed(1)}" stroke-dasharray="${(0.34 * S).toFixed(0)} ${(0.5 * S).toFixed(0)}" opacity="0.9"/>`,
  )
  for (const s of pad.slots) {
    out.push(
      `<circle cx="${X(s.x).toFixed(1)}" cy="${Z(s.z).toFixed(1)}" r="${(R * 0.8).toFixed(1)}" fill="${hex(col.light)}" stroke="${hex(col.hex)}" stroke-width="2" opacity="0.9"/>`,
    )
  }
  out.push(
    `<text x="${X(pad.hub.x).toFixed(1)}" y="${(Z(pad.hub.z) - 46).toFixed(1)}" font-size="14" text-anchor="middle" font-weight="700" fill="${hex(col.hex)}">${col.symbol} ${col.name} 机库</text>`,
  )
}

// 外环外侧的白色走向箭头（顺时针）
for (const a of board.flowArrows) {
  const px = -a.dir.z
  const pz = a.dir.x
  const tip = [a.x + a.dir.x * 0.05, a.z + a.dir.z * 0.05]
  const b1 = [a.x - a.dir.x * 0.4 + px * 0.3, a.z - a.dir.z * 0.4 + pz * 0.3]
  const b2 = [a.x - a.dir.x * 0.4 - px * 0.3, a.z - a.dir.z * 0.4 - pz * 0.3]
  out.push(
    `<polyline points="${[b1, tip, b2].map(([x, z]) => `${X(x).toFixed(1)},${Z(z).toFixed(1)}`).join(' ')}" fill="none" stroke="#7f9bb3" stroke-width="${(0.13 * S).toFixed(1)}" stroke-linejoin="miter" stroke-linecap="round" paint-order="stroke" style="paint-order:stroke" />`,
  )
}

// 每个玩家 rel 标注（只标关键刻度，避免糊成一片）
const legend = []
for (let p = 0; p < 4; p++) {
  const col = COLORS[playerColorIndex(p)]
  const marks = [1, 18, 30, 34, 50]
  for (const rel of marks) {
    const cell = board.cells[ringIndexFor(p, rel)]
    legend.push(
      `<text x="${X(cell.x).toFixed(1)}" y="${(Z(cell.z) - R - 5).toFixed(1)}" font-size="10" text-anchor="middle" fill="${hex(col.hex)}" font-weight="700">P${p}:${rel}</text>`,
    )
  }
}
out.push(legend.join('\n'))
out.push('</svg>')

mkdirSync(resolve(root, 'docs'), { recursive: true })
writeFileSync(resolve(root, 'docs/board-plan.svg'), out.join('\n'))

// 关键坐标打印，便于人工核对
console.log('\n--- 玩家 0 的关键 rel 坐标 ---')
for (const rel of [0, 1, 2, 4, 5, 18, 30, 34, 50]) {
  if (rel === 0) {
    const pad = board.pads[0]
    console.log(`rel 0（起飞台）      → (${pad.takeoff.x}, ${pad.takeoff.z})  在 rel 1 正外侧`)
  } else {
    const cell = board.cells[ringIndexFor(0, rel)]
    console.log(`rel ${String(rel).padEnd(2)}（环上第 ${String(cell.i + 1).padEnd(2)} 格） → (${cell.x}, ${cell.z})  色=${COLORS[cell.colorIndex].name}`)
  }
}
// P0 永不踏足的 2 格（自家折角上、起飞台前面那两格）
for (const k of [50, 51]) {
  const i = (13 * cornerOfPlayer(0) + k) % 52
  const c = board.cells[i]
  console.log(`（P0 不走的格）    → 环上第 ${i + 1} 格 (${c.x}, ${c.z}) 色=${COLORS[c.colorIndex].name}`)
}
const p0 = board.pads[0]
console.log(`机库 P0（${board.geom.hubDiagOffset} 外扩对角）→ (${p0.hub.x}, ${p0.hub.z})，折角中点 (${p0.corner.x}, ${p0.corner.z})`)
console.log(`起飞台到机库距离 = ${Math.hypot(p0.takeoff.x - p0.hub.x, p0.takeoff.z - p0.hub.z).toFixed(2)}；起飞台到 rel1 = ${Math.hypot(p0.takeoff.x - board.cells[ringIndexFor(0,1)].x, p0.takeoff.z - board.cells[ringIndexFor(0,1)].z).toFixed(2)}；到 rel52 = ${Math.hypot(p0.takeoff.x - board.cells[ringIndexFor(0,52)].x, p0.takeoff.z - board.cells[ringIndexFor(0,52)].z).toFixed(2)}`)
const lane0 = board.lanes[0]
console.log(`冲刺道相邻格间距 = ${board.geom.laneStep}，格半径 = ${board.geom.laneCellRadius}（外环 ${board.geom.cellRadius}）`)
console.log(`rel55 → rel56 = ${Math.hypot(lane0.cells[4].x - lane0.goal.x, lane0.cells[4].z - lane0.goal.z).toFixed(2)}；终点台半径 = ${board.geom.goalRadius}；池塘半径 = ${board.geom.pondRadius}`)
for (const c of lane0.cells) console.log(`rel ${c.rel}（冲刺道）      → (${c.x}, ${c.z})`)
console.log(`rel ${lane0.goal.rel}（终点）        → (${lane0.goal.x}, ${lane0.goal.z})`)
console.log(`\n飞越弧线 P0：(${board.flyovers[0].from.x},${board.flyovers[0].from.z}) → 控制点 (${board.flyovers[0].control.x},${board.flyovers[0].control.z}) → (${board.flyovers[0].to.x},${board.flyovers[0].to.z})`)
console.log(`穿越点（P2 的 rel 53）：(${board.flyovers[0].via.x}, ${board.flyovers[0].via.z})`)
console.log(`\n✅ docs/board-plan.svg 已生成`)

process.exit(failed ? 1 : 0)
