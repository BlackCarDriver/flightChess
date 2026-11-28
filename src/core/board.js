/**
 * 棋盘几何（纯数据，不依赖 three.js —— 可以被 node 直接跑，用来生成平面图与自检）。
 *
 * 坐标：x/z 为水平面，原点在棋盘中心。
 *
 * 外环形状：4 条直边 + 4 个向内切的折角（每段折角 3 格、每条直边 10 格，共 52 格）。
 *   · 4 个折角正对棋盘 4 个对角 = 4 个机库（家）
 *   · 折角之后第一格 = 该玩家的 rel 1，起飞台夹在折角与 rel 1 之间
 *   · 冲刺道从自家折角斜着指向棋盘中心（俯视是个「×」）
 *   · 格色按 i % 4 循环，玩家 p 的家 = 边 (p+2)%4
 *
 * 刻度（rel = 相对自己起飞格）：
 *   0            起飞台（自家折角旁、夹在 rel 52 与 rel 1 之间，**在环道外侧** → 不会被踩）
 *   1 ~ 50       外环跑道（50 格）
 *   51, 52       外环上自己永不踏足的 2 格（自家折角上、贴着起飞台）
 *   2,6,…,46,50  自己颜色格（13 个，可跳格）
 *   18           飞越点 → 飞越到 30 → 若未在跳跃链中则再跳 4 到 34
 *   50           分岔口（自家折角上，自己颜色格，**仍在外环，可被踩**）
 *   51 ~ 55      私有冲刺道（安全区，从折角斜着朝棋盘中心铺）
 *   53           飞越弧线穿越点：对角对手飞越时，此格棋子被送回机库
 *   56           终点
 *
 * 环道 52 格 = 自己走的 50 格 + 永不踏足的 2 格（rel 51、rel 52）。
 */

import {
  BOARD,
  GEOM,
  ringCellColorIndex,
  ringIndexFor,
  playerColorIndex,
  cornerOfPlayer,
  diagonalOpponent,
} from '../config.js'

const round = (v) => Math.round(v * 1e4) / 1e4
const norm = (x, z) => {
  const l = Math.hypot(x, z) || 1
  return { x: x / l, z: z / l }
}

/** 4 条边的外法线，索引 = 边号（0=+z、1=-x、2=-z、3=+x，按行进方向） */
export const SIDE_NORMAL = [
  { x: 0, z: 1 },
  { x: -1, z: 0 },
  { x: 0, z: -1 },
  { x: 1, z: 0 },
]

/**
 * 外环折线顶点（按行进顺序）。
 * 相邻两个顶点之间交替是「折角斜边」和「直边」：
 *   v0→v1 折角(边3↔边0) v1→v2 直边+z  v2→v3 折角  v3→v4 直边-x
 *   v4→v5 折角          v5→v6 直边-z  v6→v7 折角  v7→v0 直边+x
 * 折角 k（segs[2k]）= 边 k 起点前的那段斜边 = 玩家 p（cornerOfPlayer==k）的「家」。
 */
function ringVertices(g = GEOM) {
  const { half, foldCut: f } = g
  return [
    { x: half, z: half - f },
    { x: half - f, z: half },
    { x: -half + f, z: half },
    { x: -half, z: half - f },
    { x: -half, z: -half + f },
    { x: -half + f, z: -half },
    { x: half - f, z: -half },
    { x: half, z: -half + f },
  ]
}

/** 折线 → 带累计弧长的线段表 */
function loopMetrics(verts) {
  const segs = []
  let acc = 0
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i]
    const b = verts[(i + 1) % verts.length]
    const len = Math.hypot(b.x - a.x, b.z - a.z)
    segs.push({ a, b, len, s0: acc })
    acc += len
  }
  return { segs, total: acc }
}

/** 按弧长取折线上的点（自动绕圈） */
function pointAtS(loop, s) {
  const total = loop.total
  const t = ((s % total) + total) % total
  let last = loop.segs[loop.segs.length - 1]
  for (const seg of loop.segs) {
    if (t < seg.s0 + seg.len || seg === last) {
      const k = seg.len > 0 ? Math.min(1, Math.max(0, (t - seg.s0) / seg.len)) : 0
      return { x: seg.a.x + (seg.b.x - seg.a.x) * k, z: seg.a.z + (seg.b.z - seg.a.z) * k }
    }
  }
  return { x: last.b.x, z: last.b.z }
}

export function buildBoard(g = GEOM) {
  const verts = ringVertices(g)
  const loop = loopMetrics(verts)
  /** 一格占的弧长 */
  const cs = loop.total / BOARD.ringSize

  /** 边 side 的线段（直边 = 顶点 2*side+1 → 2*side+2） */
  const sideSeg = (side) => loop.segs[(2 * side + 1) % loop.segs.length]
  /** 折角 side（边 side 起点前那段斜边 = 顶点 2*side → 2*side+1） */
  const foldSeg = (side) => loop.segs[(2 * side) % loop.segs.length]
  /** 边 side 起点的弧长 = 折角终点 */
  const sideStartS = (side) => sideSeg(side).s0

  // 相位：玩家 0 的 rel 1 正好落在它自家折角之后的第一格（其余玩家自动对齐）
  const sRef = sideStartS(0) + 0.5 * cs
  const cells = Array.from({ length: BOARD.ringSize }, (_, i) => {
    const p = pointAtS(loop, sRef + i * cs)
    return {
      i,
      x: round(p.x),
      z: round(p.z),
      colorIndex: ringCellColorIndex(i),
    }
  })

  // ---- 机库（4 个对角）/ 起飞台（贴在自家 rel 1 外侧）----
  const pads = []
  for (let p = 0; p < 4; p++) {
    const side = cornerOfPlayer(p)
    const outward = SIDE_NORMAL[side]
    // 起飞台：从自家折角沿直边往 rel 1 方向挪 padAdvance 格，再往外扩
    const base = pointAtS(loop, sideStartS(side) + g.padAdvance * cs)
    const takeoff = {
      x: round(base.x + outward.x * g.takeoffOffset),
      z: round(base.z + outward.z * g.takeoffOffset),
    }
    // 机库：自家折角的中点，沿对角线往外挪 → 正好在棋盘 4 个对角上
    const fold = foldSeg(side)
    const corner = { x: (fold.a.x + fold.b.x) / 2, z: (fold.a.z + fold.b.z) / 2 }
    const diag = norm(corner.x, corner.z)
    const hub = {
      x: round(corner.x + diag.x * g.hubDiagOffset),
      z: round(corner.z + diag.z * g.hubDiagOffset),
    }
    // 4 个停机位：贴着岛屿坐标轴摆成正方形（角上看起来最整齐）
    const slots = []
    for (const a of [-0.5, 0.5]) {
      for (const b of [-0.5, 0.5]) {
        slots.push({
          x: round(hub.x + a * g.hubSlotGap),
          z: round(hub.z + b * g.hubSlotGap),
        })
      }
    }
    // 机库 → 起飞台 的「跑道」（后续作为已起飞棋子的停放处）
    const toPad = norm(takeoff.x - hub.x, takeoff.z - hub.z)
    const taxi = {
      from: hub,
      to: {
        x: round(takeoff.x - toPad.x * (g.cellRadius * 1.15 + 0.06)),
        z: round(takeoff.z - toPad.z * (g.cellRadius * 1.15 + 0.06)),
      },
      dir: { x: round(toPad.x), z: round(toPad.z) },
      width: g.taxiWidth,
    }
    pads.push({
      player: p,
      colorIndex: playerColorIndex(p),
      side,
      /** 起飞台在环上的最近点（rel 52 与 rel 1 之间） */
      mid: { x: round(base.x), z: round(base.z) },
      outward,
      diag,
      corner: { x: round(corner.x), z: round(corner.z) },
      takeoff,
      hub,
      slots,
      taxi,
      /** 起飞台紧邻的两格：rel 52 在前、rel 1 在后 */
      beforeCell: ringIndexFor(p, BOARD.ringSize),
      afterCell: ringIndexFor(p, 1),
    })
  }

  // ---- 外环 4 条边外侧的白色走向箭头（顺时针提示）----
  const flowArrows = []
  for (let side = 0; side < 4; side++) {
    const seg = sideSeg(side)
    const d = norm(seg.b.x - seg.a.x, seg.b.z - seg.a.z)
    for (const frac of g.flowArrowAt) {
      const pt = pointAtS(loop, seg.s0 + frac * seg.len)
      flowArrows.push({
        side,
        x: round(pt.x + SIDE_NORMAL[side].x * g.flowArrowOffset),
        z: round(pt.z + SIDE_NORMAL[side].z * g.flowArrowOffset),
        dir: { x: round(d.x), z: round(d.z) },
      })
    }
  }

  // ---- 冲刺道：从分岔口（自家折角，rel 50）斜着朝棋盘中心铺 5 格 + 终点 ----
  const lanes = []
  for (let p = 0; p < 4; p++) {
    const forkCell = cells[ringIndexFor(p, BOARD.forkRel)]
    const dir = norm(-forkCell.x, -forkCell.z)
    const laneCells = []
    for (let rel = BOARD.homeFirstRel; rel <= BOARD.homeLastRel; rel++) {
      const d = (rel - BOARD.forkRel) * g.laneStep
      laneCells.push({
        rel,
        x: round(forkCell.x + dir.x * d),
        z: round(forkCell.z + dir.z * d),
      })
    }
    const gd = (BOARD.homeLastRel - BOARD.forkRel) * g.laneStep + g.goalExtra
    lanes.push({
      player: p,
      colorIndex: playerColorIndex(p),
      fork: { rel: BOARD.forkRel, x: forkCell.x, z: forkCell.z },
      dir,
      cells: laneCells,
      goal: { rel: BOARD.goalRel, x: round(forkCell.x + dir.x * gd), z: round(forkCell.z + dir.z * gd) },
    })
  }

  // ---- 飞越弧线：自己的 rel 18 → 对角对手冲刺道 rel 53（穿越点）→ 自己的 rel 30 ----
  const flyovers = []
  for (let p = 0; p < 4; p++) {
    const fromCell = cells[ringIndexFor(p, BOARD.flyoverRel)]
    const toCell = cells[ringIndexFor(p, BOARD.flyoverLandRel)]
    const opp = lanes[diagonalOpponent(p)]
    const viaCell = opp.cells.find((c) => c.rel === BOARD.flyoverCrossRel)
    const from = { rel: BOARD.flyoverRel, x: fromCell.x, z: fromCell.z }
    const to = { rel: BOARD.flyoverLandRel, x: toCell.x, z: toCell.z }
    const via = { rel: BOARD.flyoverCrossRel, x: viaCell.x, z: viaCell.z, victimPlayer: opp.player }
    // 二次贝塞尔控制点：让曲线在 t=0.5 恰好穿过穿越点
    const cx = 2 * via.x - (from.x + to.x) / 2
    const cz = 2 * via.z - (from.z + to.z) / 2
    flyovers.push({ player: p, colorIndex: playerColorIndex(p), from, to, via, control: { x: round(cx), z: round(cz) } })
  }

  return { geom: g, cells, pads, lanes, flyovers, flowArrows, cellStep: round(cs) }
}

/**
 * 环上格号 → 玩家 p 的 rel（1 ~ 50）。
 * 返回 null = 该玩家永不踏足这一格（自家折角上、起飞台前面那 2 格）。
 * 注意：rel 0 是起飞台，不在环上；冲刺道的 rel 51~55 也不在环上。
 */
export function relOfCell(p, i) {
  const raw = (((i - BOARD.startSpacing * cornerOfPlayer(p)) % BOARD.ringSize) + BOARD.ringSize) % BOARD.ringSize
  const rel = raw + 1
  return rel >= 1 && rel <= BOARD.forkRel ? rel : null
}

/** 该 rel 玩家能不能踩到（环上只有 1~50） */
export const isWalkableRel = (rel) => rel >= 1 && rel <= BOARD.forkRel

/** 自检：不依赖渲染，node 里可跑 */
export function assertBoard(board = buildBoard()) {
  const checks = []
  const ok = (name, cond, extra = '') => checks.push({ name, ok: !!cond, extra })
  const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps

  ok('环道 52 格', board.cells.length === BOARD.ringSize)

  for (let p = 0; p < 4; p++) {
    const walkable = []
    for (let i = 0; i < BOARD.ringSize; i++) if (relOfCell(p, i) !== null) walkable.push(i)
    ok(`P${p} 可走格数 = 50`, walkable.length === 50, `实际 ${walkable.length}`)
    const own = []
    for (let i = 0; i < BOARD.ringSize; i++) {
      const rel = relOfCell(p, i)
      if (rel !== null && rel % BOARD.ownColorMod === BOARD.ownColorOffset) own.push(rel)
    }
    ok(`P${p} 自己颜色格 = 13 个`, own.length === 13, `rel=${own.join(',')}`)
    ok(
      `P${p} 自己颜色格都贴自己色`,
      own.every((rel) => board.cells[ringIndexFor(p, rel)].colorIndex === playerColorIndex(p)),
      `colorIndex=${playerColorIndex(p)}`,
    )
    ok(`P${p} rel 18 是自己颜色`, 18 % BOARD.ownColorMod === BOARD.ownColorOffset)
    ok(`P${p} rel 30 是自己颜色`, 30 % BOARD.ownColorMod === BOARD.ownColorOffset)
    ok(`P${p} rel 50 是自己颜色`, 50 % BOARD.ownColorMod === BOARD.ownColorOffset)
    // 分岔口必须正好落在自家折角斜边上，冲刺道指向棋盘中心
    const fork = board.cells[ringIndexFor(p, BOARD.forkRel)]
    const side = cornerOfPlayer(p)
    const n = SIDE_NORMAL[side]
    const foldLine = 2 * board.geom.half - board.geom.foldCut
    ok(
      `P${p} 分岔口在自家折角上`,
      near(Math.abs(fork.x) + Math.abs(fork.z), foldLine, 0.02),
      `(${fork.x}, ${fork.z}) |x|+|z|=${(Math.abs(fork.x) + Math.abs(fork.z)).toFixed(2)} 应为 ${foldLine}`,
    )
    const lane = board.lanes[p]
    const radial = Math.hypot(fork.x, fork.z)
    ok(
      `P${p} 冲刺道指向棋盘中心`,
      near(lane.dir.x, -fork.x / radial, 1e-3) && near(lane.dir.z, -fork.z / radial, 1e-3),
      `${lane.dir.x},${lane.dir.z}`,
    )
    // 起飞台就压在 rel 1 那一格的外侧，而不是 rel 52 那一格
    const pad = board.pads[p]
    const d1 = Math.hypot(pad.takeoff.x - board.cells[pad.afterCell].x, pad.takeoff.z - board.cells[pad.afterCell].z)
    const d52 = Math.hypot(pad.takeoff.x - board.cells[pad.beforeCell].x, pad.takeoff.z - board.cells[pad.beforeCell].z)
    ok(`P${p} 起飞台在 rel 1 外侧`, d1 < d52 - 0.5, `到 rel1 ${d1.toFixed(2)} vs 到 rel52 ${d52.toFixed(2)}`)
    ok(`P${p} 起飞台在环道外侧`, Math.hypot(pad.takeoff.x, pad.takeoff.z) > Math.hypot(pad.mid.x, pad.mid.z))
    // rel 52 必须在自家折角上、rel 1 必须在直边上（起飞台正好夹在中间）
    const c52 = board.cells[ringIndexFor(p, BOARD.ringSize)]
    const c1 = board.cells[ringIndexFor(p, 1)]
    const onFold = (c) => near(Math.abs(c.x) + Math.abs(c.z), foldLine, 0.02)
    const onSide = (c) => near(Math.max(Math.abs(c.x), Math.abs(c.z)), board.geom.half, 0.02)
    ok(`P${p} rel 52 在折角上、rel 1 在直边上`, onFold(c52) && onSide(c1), `rel52 (${c52.x}, ${c52.z}) rel1 (${c1.x}, ${c1.z})`)
    // 机库必须在 4 个对角上（|x| ≈ |z| 且在外侧）
    const padH = board.pads[p]
    ok(
      `P${p} 机库在 ${p} 号对角上`,
      near(Math.abs(padH.hub.x), Math.abs(padH.hub.z), 0.02) &&
        Math.hypot(padH.hub.x, padH.hub.z) > Math.hypot(padH.corner.x, padH.corner.z),
      `hub (${padH.hub.x}, ${padH.hub.z}) corner (${padH.corner.x}, ${padH.corner.z})`,
    )
  }

  // 4 个分岔口 / 起飞台错开 13 格
  const forkIdx = board.pads.map((p) => ringIndexFor(p.player, BOARD.forkRel)).sort((a, b) => a - b)
  ok('4 个分岔口间隔 13 格', forkIdx.join(',') === '10,23,36,49', forkIdx.join(','))
  ok('4 个机库分布在对角（互不相同且两两成对角）', new Set(board.pads.map((p) => `${Math.sign(p.hub.x)},${Math.sign(p.hub.z)}`)).size === 4)

  // 冲刺道
  ok('冲刺道 51~55 共 5 格 + 终点 56', board.lanes.every((l) => l.cells.length === 5 && l.goal.rel === 56))
  // 飞越弧线的穿越点在对手冲刺道 rel 53
  ok(
    '飞越穿越点 = 对角对手 rel 53',
    board.flyovers.every((f) => f.via.victimPlayer === diagonalOpponent(f.player) && f.via.rel === BOARD.flyoverCrossRel),
  )
  // 飞越弧线的起终点必须是自己的颜色格
  ok(
    '飞越弧线端点是自己的颜色格',
    board.flyovers.every((f) => {
      const from = board.cells[ringIndexFor(f.player, BOARD.flyoverRel)]
      const to = board.cells[ringIndexFor(f.player, BOARD.flyoverLandRel)]
      return from.colorIndex === f.colorIndex && to.colorIndex === f.colorIndex
    }),
  )
  // 冲刺道刻度：rel 55 → 终点 56 的中心距必须 = goalExtra（用户指定 1.3）
  ok(
    'rel 55 → rel 56 中心距 = goalExtra',
    board.lanes.every((l) => {
      const last = l.cells.find((c) => c.rel === BOARD.homeLastRel)
      return near(Math.hypot(last.x - l.goal.x, last.z - l.goal.z), board.geom.goalExtra, 0.01)
    }),
    `实际 ${Math.hypot(
      board.lanes[0].cells[4].x - board.lanes[0].goal.x,
      board.lanes[0].cells[4].z - board.lanes[0].goal.z,
    ).toFixed(2)}`,
  )
  // 终点台要紧贴池塘外圈，且不能压到池塘
  const goalR = Math.hypot(board.lanes[0].goal.x, board.lanes[0].goal.z)
  ok(
    '终点台贴着池塘外圈（间隙 0.1~0.8）',
    board.lanes.every((l) => {
      const gap = Math.hypot(l.goal.x, l.goal.z) - board.geom.goalRadius - board.geom.pondRadius
      return gap >= 0.1 && gap <= 0.8
    }),
    `P0 终点半径 ${goalR.toFixed(2)}，池塘 ${board.geom.pondRadius}，间隙 ${(goalR - board.geom.goalRadius - board.geom.pondRadius).toFixed(2)}`,
  )
  // 4 条边外侧各 3 个走向箭头，方向必须和格子行进方向一致（顺时针）
  ok('走向箭头 12 个', board.flowArrows.length === 12, `实际 ${board.flowArrows.length}`)
  ok(
    '走向箭头方向 = 棋子行进方向',
    board.flowArrows.every((a) => {
      // 找离它最近的环上格，比较「该格 → 下一格」的单位方向
      let best = null
      for (const c of board.cells) {
        const d = Math.hypot(c.x - a.x, c.z - a.z)
        if (!best || d < best.d) best = { d, c }
      }
      const nxt = board.cells[(best.c.i + 1) % board.cells.length]
      const dx = nxt.x - best.c.x
      const dz = nxt.z - best.c.z
      const l = Math.hypot(dx, dz) || 1
      return near(a.dir.x, dx / l, 0.02) && near(a.dir.z, dz / l, 0.02)
    }),
  )
  // 机库离对角更近、跑道更长
  ok(
    '机库贴在对角外侧 + 机库↔起飞台 跑道 ≥ 3.5',
    board.pads.every(
      (p) =>
        Math.hypot(p.hub.x, p.hub.z) > Math.hypot(p.corner.x, p.corner.z) &&
        Math.hypot(p.takeoff.x - p.hub.x, p.takeoff.z - p.hub.z) >= 3.5,
    ),
    `P0 机库到起飞台 ${Math.hypot(
      board.pads[0].takeoff.x - board.pads[0].hub.x,
      board.pads[0].takeoff.z - board.pads[0].hub.z,
    ).toFixed(2)}`,
  )

  // 折返结果落在 51~55
  const bounce = []
  for (let rel = 51; rel <= BOARD.homeLastRel; rel++) {
    for (let roll = 1; roll <= 6; roll++) {
      const t = rel + roll
      if (t > BOARD.goalRel) bounce.push(BOARD.goalRel * 2 - t)
    }
  }
  ok(
    `折返结果都在 51~55（${bounce.length} 组）`,
    bounce.every((v) => v >= BOARD.homeFirstRel && v <= BOARD.homeLastRel),
    `范围 ${Math.min(...bounce)}~${Math.max(...bounce)}`,
  )
  return checks
}
