/**
 * 棋子位置换算（纯函数，不碰 three.js）
 *
 * 把「玩家 + rel」翻译成棋盘上的 3D 坐标。所有表现层都只调这里，避免坐标算法散落在各处。
 * - 同一格上有多枚棋子（自己同色不限数量）→ 沿垂直于行进方向并排站开，不叠罗汉
 * - 机库 → 用 pads[player].slots 里的 4 个停机位
 * - 终点 → 沿自己那块「弯月台面」的弧面外侧排成一排（大小不变、不叠罗汉）
 *
 * 每个落点都自带 `y`（脚下的地面高度），表现层直接用，不再统一假设「都在格面」：
 *   机库 = 停机位圆片顶面（≈ 格面）· 起飞台 = 白盘顶面（更高）· 跑道 = 跑道板顶面（低一点）
 *   终点 = 弯月台面顶面（GEOM.goalPlateH，比棋盘格高一截）
 */
import { BOARD, ringIndexFor, GEOM } from '../config.js'

/**
 * 同格多枚的站位（M2.7b：不再把 4 枚缩小 0.86 硬塞成一排，改成换队形，全部保持原大小）
 *
 * 每个点 = [横向, 纵向]：横向沿行进方向的垂线（左负右正），纵向沿行进方向（正 = 往前走）。
 * 棋子身宽约 0.5，所以任意两点的距离都要 > 0.5 才不叠：
 *   1 枚 → 站中间
 *   2 枚 → 左右并排（间距 0.56）
 *   3 枚 → 雁阵：前排 2 枚 + 后排中间 1 枚（斜距 0.57）
 *   4 枚 → 2×2 方阵（横纵都 0.52，斜距 0.74）
 * 最宽只有 0.56×2 = 1.12（约两个身位），比原来「4 枚缩 0.86 挤成一排」的 2.06 窄一半。
 */
const FORMATION = {
  1: [[0, 0]],
  2: [
    [-0.28, 0],
    [0.28, 0],
  ],
  3: [
    [-0.28, 0],
    [0.28, 0],
    [0, -0.5],
  ],
  4: [
    [-0.28, -0.26],
    [0.28, -0.26],
    [-0.28, 0.26],
    [0.28, 0.26],
  ],
}
/** 跑道排队：第 1 枚离起飞台多远（避开台面 + 棋子底盘，不再和起飞台穿模） */
const QUEUE_START = 1.2
/** 跑道排队间距（≥ 棋子直径 1.04，相邻两枚不重叠） */
const QUEUE_GAP = 1.05

const norm = (x, z) => {
  const l = Math.hypot(x, z) || 1
  return { x: x / l, z: z / l }
}

/** 「起飞台 → 自己的 rel 1」的方向（棋子站在起飞台上时朝这个方向） */
export function padForward(board, player) {
  const pad = board.pads[player]
  const c = board.cells[pad.afterCell]
  const dx = c.x - pad.takeoff.x
  const dz = c.z - pad.takeoff.z
  const l = Math.hypot(dx, dz) || 1
  return { x: dx / l, z: dz / l }
}

/** 「当前位置 → 起飞台」的方向（棋子停在机库 / 跑道上时朝这个方向，就等着上起飞台） */
export function toTakeoffDir(board, player, from) {
  const pad = board.pads[player]
  return norm(pad.takeoff.x - from.x, pad.takeoff.z - from.z)
}

/** 让棋子的 +z（也就是脸/眼睛）指向某个方向的旋转角 */
export const rotToward = (dir) => Math.atan2(dir.x, dir.z)

/** 只站在起飞台上时的朝向（朝 rel 1，也就是马上要飞出去的方向） */
export function padFacing(board, player) {
  return rotToward(padForward(board, player))
}

/** 环上第 i 格的行进方向（切线，单位向量） */
function ringTangent(board, i) {
  const a = board.cells[i]
  const b = board.cells[(i + 1) % board.cells.length]
  const dx = b.x - a.x
  const dz = b.z - a.z
  const l = Math.hypot(dx, dz) || 1
  return { x: dx / l, z: dz / l }
}

/** 单个 rel 的落点（不含并排偏移）：返回 { x, z, y, dir } */
export function relPos(board, player, rel) {
  if (rel === null || rel === undefined) return null
  if (rel === 0) {
    // 起飞台：站在台面上，脸朝自己的 rel 1
    const t = board.pads[player].takeoff
    return { x: t.x, z: t.z, y: GEOM.padTop, dir: padForward(board, player), kind: 'pad' }
  }
  if (rel >= 1 && rel <= BOARD.maxRingTargetRel) {
    const i = ringIndexFor(player, rel)
    const c = board.cells[i]
    // rel 50 = 进冲刺道前的最后一格：这一步开始就该朝终点看了（跟 rel 51 同向，转身不突兀）
    const dir = rel === BOARD.maxRingTargetRel ? board.lanes[player].dir : ringTangent(board, i)
    return { x: c.x, z: c.z, y: GEOM.cellHeight, dir, kind: 'ring', cellIndex: i }
  }
  if (rel >= BOARD.homeFirstRel && rel <= BOARD.homeLastRel) {
    const lane = board.lanes[player]
    const c = lane.cells.find((x) => x.rel === rel)
    return { x: c.x, z: c.z, y: GEOM.cellHeight, dir: lane.dir, kind: 'lane' }
  }
  const g = board.lanes[player].goal
  return { x: g.x, z: g.z, y: GEOM.goalPlateH, dir: board.lanes[player].dir, kind: 'goal' }
}

/** 机库停机位（slot = 0..3）：站在停机位圆片上，脸朝起飞台 */
export function hubPos(board, player, slot) {
  const slots = board.pads[player].slots
  const s = slots[slot % slots.length]
  return { x: s.x, z: s.z, y: GEOM.cellHeight, dir: toTakeoffDir(board, player, s), kind: 'hub' }
}

/**
 * 起飞队列：起飞台（rel 0）只站 1 枚，其余按起飞顺序沿「跑道」往机库方向排队。
 * 第 1 枚离起飞台 QUEUE_START（不撞台面），之后每枚间隔 QUEUE_GAP。
 * @returns {{pad: {x:number,z:number,y:number}, queue: {x:number,z:number,y:number}[]}}
 */
export function takeoffQueue(board, player, count = 3) {
  const pad = board.pads[player]
  const u = norm(pad.hub.x - pad.takeoff.x, pad.hub.z - pad.takeoff.z)
  const queue = []
  for (let k = 1; k <= count; k++) {
    const d = QUEUE_START + QUEUE_GAP * (k - 1)
    queue.push({ x: pad.takeoff.x + u.x * d, z: pad.takeoff.z + u.z * d, y: GEOM.taxiTop })
  }
  return { pad: { x: pad.takeoff.x, z: pad.takeoff.z, y: GEOM.padTop }, queue }
}

/**
 * 算出所有棋子的目标位置。
 * @returns {Map<string, {x:number,z:number,y:number,rot:number,scale:number,spot:string}>}
 */
export function layoutPieces(board, game) {
  const out = new Map()
  // 1) 先按「同一个视觉落点」分组
  const groups = new Map()
  const push = (key, item) => {
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  for (const p of game.players) {
    // 座位可以跳着坐（红+蓝），所以几何一律用 colorIndex，不用 players 下标
    const ci = p.colorIndex ?? p.index
    for (const pc of p.pieces) {
      if (pc.rel === null) {
        const hub = hubPos(board, ci, pc.index)
        out.set(pc.id, {
          ...hub,
          rot: rotToward(hub.dir), // 机库里眼睛看着起飞台（等着起飞）
          scale: 1,
          spot: `hub-${p.index}`,
        })
        continue
      }
      if (pc.rel === 0) continue // 起飞台/跑道队列已在下面对齐
      const key = pc.rel === BOARD.goalRel ? `goal-${p.index}` : `cell-${p.index}-${pc.rel}`
      push(key, { pc, player: p.index, colorIndex: ci, key })
    }
  }
  // 1.5) 起飞台（站台面、脸朝 rel 1）+ 跑道队列（站跑道、脸朝起飞台）
  for (const p of game.players) {
    const ci = p.colorIndex ?? p.index
    const waiting = p.pieces
      .filter((pc) => pc.rel === 0)
      .sort((a, b) => (a.takeoffSeq ?? 0) - (b.takeoffSeq ?? 0))
    if (!waiting.length) continue
    const spots = takeoffQueue(board, ci, Math.max(1, waiting.length - 1))
    waiting.forEach((pc, k) => {
      const onPad = k === 0
      const base = onPad ? spots.pad : spots.queue[k - 1] ?? spots.queue[spots.queue.length - 1]
      out.set(pc.id, {
        x: base.x,
        z: base.z,
        y: base.y ?? (onPad ? GEOM.padTop : GEOM.taxiTop),
        rot: onPad ? padFacing(board, ci) : rotToward(toTakeoffDir(board, ci, base)),
        scale: 1,
        spot: `pad-${p.index}-${k}`,
      })
    })
  }

  // 2) 同格 → 并排
  for (const [key, list] of groups) {
    const first = list[0]
    const base = relPos(board, first.colorIndex, first.pc.rel)
    if (base.kind === 'goal') {
      // 终点台是一段「围着池塘的弯月」（环形扇段）：棋子沿弧面外侧排开，
      // 大小与在棋盘上完全一样（不缩小），彼此间距 ≥ GEOM.goalSeatGap，谁也不叠谁。
      const gr = Math.hypot(base.x, base.z) // 这一队终点台的圆心半径
      const ang = Math.atan2(base.z, base.x) // 这块弯月的中角
      const halfW = Math.PI / 4 - (GEOM.goalArcGapDeg * Math.PI) / 180
      const seatR = gr + GEOM.goalRadius - GEOM.goalSeatInset // 站位的弧半径
      const n = list.length
      // 需要的总跨度；弯月本身不够宽就贴着 8° 缝的两端站
      const span = n > 1 ? Math.min(halfW * 2, (GEOM.goalSeatGap * (n - 1)) / seatR) : 0
      const step = n > 1 ? span / (n - 1) : 0
      list
        .sort((a, b) => (a.pc.homeSlot ?? 0) - (b.pc.homeSlot ?? 0))
        .forEach((item, k) => {
          // 多枚时在弯月中角两侧均匀铺开，单枚就站在正中
          const a = ang + (k - (n - 1) / 2) * step
          out.set(item.pc.id, {
            x: Math.cos(a) * seatR,
            z: Math.sin(a) * seatR,
            y: GEOM.goalPlateH, // 站在弯月台面上（不是棋盘格面）
            rot: rotToward({ x: -Math.cos(a), z: -Math.sin(a) }), // 扭头朝池塘中心，像在「望回赛场」
            scale: 1, // 到家不缩小：台面已经够大
            spot: key,
          })
        })
      continue
    }
    // 横向 = 行进方向的垂线，纵向 = 行进方向本身
    const px = -base.dir.z
    const pz = base.dir.x
    const layout = FORMATION[Math.min(list.length, 4)]
    list.forEach((item, k) => {
      const [side, ahead] = layout[Math.min(k, layout.length - 1)]
      out.set(item.pc.id, {
        x: base.x + px * side + base.dir.x * ahead,
        z: base.z + pz * side + base.dir.z * ahead,
        y: base.y,
        rot: rotToward(base.dir),
        scale: 1, // 换队形了，不用再缩小
        spot: key,
      })
    })
  }
  return out
}

/** 给「飞越弧线」用的中间点（表现层播飞越动画时贴着棋盘上方的弧线走） */
export function flyoverArc(start, end, lift = 2.2) {
  return {
    a: start,
    b: end,
    control: { x: (start.x + end.x) / 2, z: (start.z + end.z) / 2, y: Math.max(start.y, end.y) + lift },
  }
}
