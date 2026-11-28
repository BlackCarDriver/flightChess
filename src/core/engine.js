/**
 * 规则内核（纯 JS，无 DOM / 无 three.js）
 *
 * 设计原则：
 *  1) 只认「相对刻度 rel」，不懂任何 3D 坐标 —— 表现层自己拿 rel 去换算位置
 *  2) 状态是一个普通对象（可 JSON 序列化），M4 联机时直接丢给服务端 / 客户端同步
 *  3) 掷骰由外部注入（`applyRoll(game, dice)`），本文件里的 `rollDie` 只是本地/热座用的便利函数
 *     → 联机时由服务端生成点数，客户端只负责 apply
 *  4) 每个动作都把「发生了什么」push 进 `game.events`，表现层照着播动画；`game.log` 是给人看的文字
 *
 * rel 刻度（详见 docs / 需求文档 §1.1）：
 *   null  = 在机库（还没起飞）
 *   0     = 起飞格（环道外侧，别人走不到 → 不会被踩）
 *   1~50  = 外环跑道
 *   51~55 = 自己的冲刺道（安全；53 会被对角玩家的飞越踩到）
 *   56    = 终点（到家）
 */
import { BOARD, ringIndexFor, diagonalOpponent, playerColorIndex, COLORS, canTakeoffWith } from '../config.js'

export const PHASE = {
  ROLL: 'ROLL', // 等掷骰
  CHOOSE: 'CHOOSE', // 等选棋子
  OVER: 'OVER', // 结束
}

/** 可复现随机数（mulberry32）：同 seed 必然同一局，方便回放 / 联机对账 */
export function makeRng(seed = 20240101) {
  let a = seed >>> 0
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 1~6 */
export function rollDie(rng) {
  return 1 + Math.floor(rng() * 6)
}

/** 这个玩家是不是「所有棋子都还在机库」（一枚都没起飞） */
export function allPiecesInHub(player) {
  return player.pieces.every((pc) => pc.rel === null)
}

/**
 * R13 起飞保底：**当前**所有棋子都还在机库 + 已经连续 `BOARD.takeoffPityTurns` 个自己的回合
 * 没掷到起飞点数 → 这一次必须给一个能起飞的点数。
 *
 * 注意「当前」：只要有棋子在外环（或已到家），计数一直是 0；等这些棋子全被踩回机库，
 * 就重新从 0 开始攒 3 个回合 —— 不是「整局只享受一次」。
 */
export function shouldForceTakeoffDice(game) {
  const player = currentPlayer(game)
  if (!allPiecesInHub(player)) return false
  return (player.takeoffMissStreak ?? 0) >= BOARD.takeoffPityTurns
}

/**
 * ⭐ 掷骰的唯一入口（本地对局 / 自动化 / 以后联机服务端都用它）：
 * 平时按 1~6 随机；满足 R13 保底条件时，从 `BOARD.takeoffDice` 里随机挑一个。
 */
export function rollFor(game, rng) {
  if (shouldForceTakeoffDice(game)) {
    const opts = BOARD.takeoffDice
    const k = Math.min(opts.length - 1, Math.max(0, Math.floor(rng() * opts.length)))
    return opts[k]
  }
  return rollDie(rng)
}

/** 该 rel 是不是自己的颜色格（可跳格） */
export function isOwnColorRel(rel) {
  if (rel < 1 || rel > BOARD.maxRingTargetRel) return false
  return ((rel % BOARD.ownColorMod) + BOARD.ownColorMod) % BOARD.ownColorMod === BOARD.ownColorOffset
}

/**
 * 从 rel 出发走 dice 步，算出完整路径。
 * 返回 { path, finalRel, arrived, bounced }
 *   path     —— 逐格 rel 数组（表现层拿它播「一格一格跳」的动画）
 *   arrived  —— 是否真的到家（超点折返到家 = false）
 *   bounced  —— 是否触发超点折返（R4）
 */
export function movePath(fromRel, dice) {
  const goal = BOARD.goalRel
  const raw = fromRel + dice
  if (raw <= goal) {
    const path = []
    for (let r = fromRel + 1; r <= raw; r++) path.push(r)
    return { path, finalRel: raw, arrived: raw === goal, bounced: false }
  }
  // 超点折返（R4-a/b）：先走到终点，再把多出来的步数退回来
  const path = []
  for (let r = fromRel + 1; r <= goal; r++) path.push(r)
  let back = raw - goal // 多走了几步
  let rel = goal
  while (back > 0) {
    rel -= 1
    // R4-b：最多退到冲刺道第 1 格，绝不退回外环
    if (rel < BOARD.homeFirstRel) rel = BOARD.homeFirstRel
    path.push(rel)
    back -= 1
  }
  return { path, finalRel: rel, arrived: false, bounced: true }
}

/** 某玩家的棋子是否在「安全格」上（不会被落子踩到） */
export function isSafeFromStep(player, piece) {
  if (piece.rel === null) return true // 机库
  if (piece.rel === 0) return true // 起飞格（R5）
  if (piece.rel === BOARD.goalRel) return true // 终点
  if (piece.rel >= BOARD.homeFirstRel) return true // 冲刺道 51~55（R5/R12，53 只被飞越踩）
  return false
}

/** 环上同一格判定（不同玩家的 rel 属于不同格子，必须换成环上绝对格号） */
export function ringIndexOf(playerIndex, rel) {
  return ringIndexFor(playerIndex, rel)
}

/**
 * R14「终极之战」：**还没完赛的每一队**都只剩 1 枚棋子，且这枚都停在自己的冲刺道（rel ≥ 51）。
 *
 * 这时大家一起「差一点点」—— 谁都可能掷出刚好差 1 的点数、又折返回来，一拖就是十几回合。
 * 所以进入终极之战：**任意一队掷出 6，那枚棋子直接一步到终点**（不用管还差几步）。
 *
 * 判定只看「当前」：只要有一队还有 2 枚没到家（或那枚还在外环），就不是终极之战。
 */
export function isSuddenDeath(game) {
  if (!game || game.over) return false
  const active = game.players.filter((p) => p.rank === null)
  if (!active.length) return false
  return active.every((p) => {
    const left = p.pieces.filter((pc) => pc.rel !== BOARD.goalRel)
    return left.length === 1 && left[0].rel >= BOARD.homeFirstRel && left[0].rel <= BOARD.homeLastRel
  })
}

/** 新开一局 */
export function createGame(opts = {}) {
  // 座位（联机 M4）：seats = 参与的颜色索引，按座位号升序，例如 [0, 2] = 红队 + 蓝队 2 人局。
  // 缺省时退化成「连续前 N 个颜色」，跟单机完全一样（向后兼容）。
  const seats = opts.seats ?? Array.from({ length: opts.playerCount ?? 4 }, (_, i) => playerColorIndex(i))
  const playerCount = seats.length
  const piecesPerPlayer = opts.piecesPerPlayer ?? 4
  const names = opts.names ?? ['红队', '黄队', '蓝队', '绿队']
  const players = []
  for (let p = 0; p < playerCount; p++) {
    const colorIndex = seats[p]
    players.push({
      index: p,
      colorIndex,
      name: names[p] ?? COLORS[colorIndex].name,
      rank: null,
      // 每队自己的战绩（结算页按队显示，不是全场总计）：踩掉别人几枚 / 飞越几次
      counters: { captures: 0, flyovers: 0 },
      // R13 起飞保底：连续多少个「自己的回合」没掷到能起飞的点数（有棋子起飞后清零并不再计数）
      takeoffMissStreak: 0,
      pieces: Array.from({ length: piecesPerPlayer }, (_, k) => ({
        id: `${p}-${k}`,
        owner: p,
        index: k,
        rel: null, // null = 机库
        homeSlot: null, // 到家后在终点台的位置（排队用）
        takeoffSeq: null, // 第几个起飞的（起飞台只站 1 枚，其余在跑道上按这个顺序排队）
      })),
    })
  }
  return {
    ruleVersion: BOARD.ruleVersion ?? '0.1.0',
    playerCount,
    seats: [...seats], // 参与的颜色索引（座位号升序）：UI / 服务端都用它认队伍
    piecesPerPlayer,
    players,
    turn: 0,
    phase: PHASE.ROLL,
    dice: null,
    sixStreak: 0, // 本回合连续掷出 6 的次数（R2）
    takeoffSeq: 0, // 起飞计数器（表现层用它排「跑道队列」）
    pending: [], // 当前点数下可动的棋子
    ranking: [], // 到家顺序（玩家 index）
    over: false,
    events: [], // 表现层要播的东西
    log: [], // 给人看的文字
    stats: { rolls: 0, sixes: 0, captures: 0, flyovers: 0, jumps: 0, bounces: 0, homes: 0, turns: 0 },
  }
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function emit(game, ev) {
  game.events.push(ev)
  return ev
}

function pushLog(game, text) {
  game.log.push(text)
}

export function currentPlayer(game) {
  return game.players[game.turn]
}

function activePlayers(game) {
  return game.players.filter((p) => p.rank === null)
}

/** 该玩家所有已起飞的棋子 */
function onBoardPieces(player) {
  return player.pieces.filter((p) => p.rel !== null && p.rel !== BOARD.goalRel)
}

/**
 * 判定「落子后踩人」（R5 / R12）。
 * 返回被踩的棋子列表（并已把它们送回机库）。
 */
function captureAt(game, mover, moverPiece, rel) {
  if (rel === null || rel < 1 || rel > BOARD.maxRingTargetRel) return []
  // 几何一律用 colorIndex（座位可以跳着坐：红+蓝 2 人局时 player.index 0/1 但颜色 0/2）
  const cell = ringIndexOf(mover.colorIndex, rel)
  const victims = []
  for (const other of game.players) {
    if (other.index === mover.index) continue
    for (const piece of other.pieces) {
      if (piece.rel === null || piece.rel === 0 || piece.rel > BOARD.maxRingTargetRel) continue
      if (ringIndexOf(other.colorIndex, piece.rel) !== cell) continue
      victims.push({ player: other, piece })
    }
  }
  for (const v of victims) {
    v.piece.rel = null
    v.piece.homeSlot = null
    game.stats.captures++
    mover.counters.captures++ // 按队记：结算页看的是「这一队踩了几个」
    emit(game, { type: 'capture', byPlayer: mover.index, byPieceId: moverPiece.id, victimPlayer: v.player.index, pieceId: v.piece.id })
    pushLog(game, `${mover.name} 踩掉 ${v.player.name} 的 1 枚棋子（送回机库）`)
  }
  return victims
}

/** 飞越时踩掉「对角玩家冲刺道 rel 53」上的棋子（R12） */
function flyoverCrossCapture(game, mover, moverPiece) {
  const victimIndex = diagonalOpponent(mover.colorIndex)
  const victim = game.players.find((p) => p.index === victimIndex)
  if (!victim) return []
  const victims = []
  for (const piece of victim.pieces) {
    if (piece.rel !== BOARD.flyoverCrossRel) continue
    piece.rel = null
    piece.homeSlot = null
    game.stats.captures++
    mover.counters.captures++ // 飞越时压到人也算这一队的踩人
    victims.push(piece.id)
    emit(game, { type: 'capture', byPlayer: mover.index, byPieceId: moverPiece.id, victimPlayer: victim.index, pieceId: piece.id, reason: 'flyover' })
    pushLog(game, `${mover.name} 飞越时压到 ${victim.name} 冲刺道第 ${BOARD.flyoverCrossRel} 格（送回机库）`)
  }
  return victims
}

/**
 * 落地结算：踩人 / 飞越 / 跳格（可以连锁，但「跳格」整次行动只用一次）
 * 返回 hops 数组，供表现层播多段动画。
 */
function resolveLanding(game, mover, piece, rel, arrived, hops = []) {
  let cur = rel
  let jumped = false

  // 到家：只记一次
  if (arrived && cur === BOARD.goalRel) {
    hops.push({ to: cur, kind: 'goal' })
    return hops
  }
  if (cur >= BOARD.homeFirstRel && cur <= BOARD.homeLastRel) {
    hops.push({ to: cur, kind: 'lane' })
    return hops // 冲刺道：不踩子、不跳格、不飞越
  }
  if (cur === 0) {
    hops.push({ to: cur, kind: 'takeoff' })
    return hops
  }

  hops.push({ to: cur, kind: 'land' })
  // 落地先踩人
  captureAt(game, mover, piece, cur)

  // 连锁：飞越 → 跳格
  for (let guard = 0; guard < 6; guard++) {
    if (cur === BOARD.flyoverRel) {
      const from = cur
      cur = BOARD.flyoverLandRel
      game.stats.flyovers++
      mover.counters.flyovers++ // 按队记：这一队飞越了几次
      emit(game, { type: 'flyover', player: mover.index, pieceId: piece.id, from, to: cur })
      pushLog(game, `${mover.name} 飞越 ${from} → ${cur}`)
      flyoverCrossCapture(game, mover, piece)
      hops.push({ to: cur, kind: 'flyover', from })
      captureAt(game, mover, piece, cur)
      continue
    }
    if (!jumped && isOwnColorRel(cur) && cur + BOARD.jumpStep <= BOARD.maxRingTargetRel) {
      const from = cur
      jumped = true
      cur = cur + BOARD.jumpStep
      game.stats.jumps++
      emit(game, { type: 'jump', player: mover.index, pieceId: piece.id, from, to: cur })
      pushLog(game, `${mover.name} 落到自己颜色格，跳格 ${from} → ${cur}`)
      hops.push({ to: cur, kind: 'jump', from })
      captureAt(game, mover, piece, cur)
      continue
    }
    break
  }
  return hops
}

/** 到家后排队占位（R8） */
function assignHomeSlot(player, piece) {
  const used = new Set(player.pieces.filter((p) => p.rel === BOARD.goalRel).map((p) => p.homeSlot))
  for (let i = 0; i < player.pieces.length; i++) {
    if (!used.has(i)) {
      piece.homeSlot = i
      return i
    }
  }
  piece.homeSlot = 0
  return 0
}

// ---------------------------------------------------------------------------
// 回合流程
// ---------------------------------------------------------------------------

/** 掷骰后可选的棋子（不动状态，只算预览） */
export function previewMoves(game, dice) {
  const player = currentPlayer(game)
  const out = []
  // R14 终极之战：每人只剩最后一枚冲刺道棋子时，掷出 6 可以直接走到终点
  const sudden = dice === 6 && isSuddenDeath(game)
  for (const piece of player.pieces) {
    if (piece.rel === BOARD.goalRel) continue // 已到家
    if (piece.rel === null) {
      // R1：掷出 BOARD.takeoffDice（6 或 1）才能起飞；R3：能起飞就必须起飞
      if (canTakeoffWith(dice)) {
        out.push({ pieceId: piece.id, pieceIndex: piece.index, from: null, to: 0, kind: 'takeoff' })
      }
      continue
    }
    if (sudden) {
      // 不许折返：从当前位置逐格走到终点（视觉上还是「一格一格跳过去」）
      const path = []
      for (let r = piece.rel + 1; r <= BOARD.goalRel; r++) path.push(r)
      out.push({
        kind: 'move',
        pieceId: piece.id,
        pieceIndex: piece.index,
        from: piece.rel,
        to: BOARD.goalRel,
        arrived: true,
        bounced: false,
        path,
        sudden: true,
      })
      continue
    }
    const mp = movePath(piece.rel, dice)
    out.push({
      kind: 'move',
      pieceId: piece.id,
      pieceIndex: piece.index,
      from: piece.rel,
      to: mp.finalRel,
      arrived: mp.arrived,
      bounced: mp.bounced,
      path: mp.path,
    })
  }
  return out
}

/**
 * 应用一次掷骰（联机时 dice 由服务端给）。
 * 会处理：连掷 6、三连 6 作废（R2）、无子可动直接结束回合（R3）
 */
export function applyRoll(game, dice) {
  if (game.over) return game
  if (game.phase !== PHASE.ROLL) throw new Error(`applyRoll: 状态不对（${game.phase}）`)
  const player = currentPlayer(game)
  game.dice = dice
  game.stats.rolls++

  // R13 起飞保底计数：只看「这一回合能不能起飞」。
  //   全在机库 + 没掷到起飞点数 → 连败 +1
  //   全在机库 + 掷到起飞点数     → 清零
  //   有棋子在外环 / 已到家        → 清零（等这些棋子全被踩回机库后，重新开始攒 3 回合）
  if (allPiecesInHub(player)) {
    player.takeoffMissStreak = canTakeoffWith(dice) ? 0 : (player.takeoffMissStreak ?? 0) + 1
  } else {
    // 清成 0：因为此刻已经不满足「全在机库」，等棋子被踩回机库后重新从 0 开始攒
    player.takeoffMissStreak = 0
  }
  emit(game, { type: 'roll', player: player.index, dice })

  if (dice === 6) {
    game.sixStreak++
    game.stats.sixes++
    if (game.sixStreak >= 3) {
      // R2：连续第 3 个 6 → 本次行动作废，回合立即结束
      pushLog(game, `${player.name} 连续 3 个 6，本次行动作废`)
      emit(game, { type: 'sixVoid', player: player.index })
      endTurn(game)
      return game
    }
  } else {
    game.sixStreak = 0
  }

  // R3：能起飞的点数（6 / 1）必须起飞；其他点数且没有棋子能动 → 回合直接结束
  const moves = previewMoves(game, dice)
  if (moves.length === 0) {
    pushLog(game, `${player.name} 掷出 ${dice}，没有可动的棋子`)
    emit(game, { type: 'noMove', player: player.index, dice })
    endTurn(game)
    return game
  }
  game.pending = moves
  game.phase = PHASE.CHOOSE
  return game
}

/** 便利函数：本地/热座用，掷骰 + 应用 */
export function rollAndApply(game, rng) {
  // 走 rollFor：这样 R13 起飞保底在托管 / 整局模拟里也生效（不只是手动点按钮）
  return applyRoll(game, rollFor(game, rng))
}

/**
 * 选棋子并执行移动。
 * 返回 { hops } —— 表现层按 hops 播多段动画（落 → 踩 → 飞越 → 跳格）
 */
export function applyMove(game, pieceId) {
  if (game.over) return { hops: [] }
  if (game.phase !== PHASE.CHOOSE) throw new Error(`applyMove: 状态不对（${game.phase}）`)
  const player = currentPlayer(game)
  const piece = player.pieces.find((p) => p.id === pieceId)
  if (!piece) throw new Error(`applyMove: 没有这枚棋子 ${pieceId}`)
  const move = game.pending.find((m) => m.pieceId === pieceId)
  if (!move) throw new Error(`applyMove: ${pieceId} 这次不能动`)

  const dice = game.dice
  game.pending = []

  // 起飞
  if (move.kind === 'takeoff') {
    piece.rel = 0
    piece.homeSlot = null
    piece.takeoffSeq = ++game.takeoffSeq
    emit(game, { type: 'takeoff', player: player.index, pieceId: piece.id })
    pushLog(game, `${player.name} 掷出 ${dice}，一枚棋子起飞到起飞格`)
  } else {
    if (move.bounced) game.stats.bounces++
    // 先发 move 事件（表现层据此播「一格一格走」），落地连锁再把 hops 补进去
    const hops = []
    emit(game, {
      type: 'move',
      player: player.index,
      pieceId: piece.id,
      from: move.from,
      to: move.to,
      path: move.path,
      bounced: !!move.bounced,
      sudden: !!move.sudden,
      hops,
    })
    if (move.sudden) pushLog(game, `${player.name} 终极之战：掷出 6 直达终点`)
    resolveLanding(game, player, piece, move.to, move.arrived, hops)
    piece.rel = hops[hops.length - 1].to
  }

  // 到家结算（R8 / R9）
  if (piece.rel === BOARD.goalRel) {
    assignHomeSlot(player, piece)
    game.stats.homes++
    emit(game, { type: 'home', player: player.index, pieceId: piece.id, slot: piece.homeSlot })
    pushLog(game, `${player.name} 1 枚棋子到家（${player.pieces.filter((p) => p.rel === BOARD.goalRel).length}/${player.pieces.length}）`)
    if (player.pieces.every((p) => p.rel === BOARD.goalRel)) {
      player.rank = game.ranking.length + 1
      game.ranking.push(player.index)
      emit(game, { type: 'finish', player: player.index, rank: player.rank })
      pushLog(game, `${player.name} 全部到家，第 ${player.rank} 名！`)
      checkGameOver(game)
      if (!game.over) endTurn(game)
      return { hops: [] }
    }
  }

  // R2：掷出 6 可以再掷一次（本回合内，前提是本回合还没掷满 3 个 6）
  if (dice === 6 && !game.over && game.sixStreak < 3) {
    game.phase = PHASE.ROLL
    game.dice = null
    return { hops: [] }
  }
  endTurn(game)
  return { hops: [] }
}

/** 超时 / 托管自动选子（规则见需求文档 §3） */
export function autoPick(game) {
  const player = currentPlayer(game)
  const moves = game.pending
  if (!moves.length) return null
  // 1) 有棋子能起飞且掷出可起飞点数 → 起飞
  const takeoffs = moves.filter((m) => m.kind === 'takeoff')
  if (takeoffs.length) {
    const noPieceOnBoard = onBoardPieces(player).length === 0
    if (noPieceOnBoard) return takeoffs[0].pieceId
  }
  // 2) 选「离终点剩余步数最少」的那一枚；并列 → 环上最靠前 → 棋子编号最小
  const others = moves.filter((m) => m.kind !== 'takeoff')
  if (!others.length) return takeoffs[0]?.pieceId ?? null
  others.sort(
    (a, b) => BOARD.goalRel - a.to - (BOARD.goalRel - b.to) || (b.from ?? -1) - (a.from ?? -1) || a.pieceIndex - b.pieceIndex,
  )
  return others[0].pieceId
}

/** 回合结束 → 下一位（跳过已完赛的玩家） */
export function endTurn(game) {
  if (game.over) return game
  game.dice = null
  game.sixStreak = 0
  game.pending = []
  game.stats.turns++
  const start = game.turn
  for (let k = 1; k <= game.players.length; k++) {
    const idx = (start + k) % game.players.length
    const p = game.players[idx]
    if (p.rank !== null) continue
    if (p.pieces.every((pc) => pc.rel === BOARD.goalRel)) continue
    game.turn = idx
    game.phase = PHASE.ROLL
    emit(game, { type: 'turn', player: idx })
    return game
  }
  // 没人能动了
  checkGameOver(game)
  return game
}

function checkGameOver(game) {
  const active = activePlayers(game)
  if (active.length <= 1) {
    // 最后一位自动拿最后一名
    for (const p of active) {
      if (p.rank === null) {
        p.rank = game.ranking.length + 1
        game.ranking.push(p.index)
        emit(game, { type: 'finish', player: p.index, rank: p.rank, byDefault: true })
      }
    }
    game.over = true
    game.phase = PHASE.OVER
    emit(game, { type: 'over', ranking: [...game.ranking] })
    pushLog(game, `本局结束：${game.ranking.map((i, k) => `${k + 1}. ${game.players[i].name}`).join(' ')}`)
  }
}

// ---------------------------------------------------------------------------
// 只读查询（给 UI 用）
// ---------------------------------------------------------------------------

/**
 * 某个颜色索引在 rel 上的绝对环上格号（1..50 才有意义）。
 * 注意：参数是 **colorIndex**（0 红 / 1 黄 / 2 蓝 / 3 绿），不是 players 数组下标。
 * 座位可以不连续（红+蓝 2 人局），所以两者不再恒等。
 */
export function cellIndexFor(colorIndex, rel) {
  return ringIndexFor(colorIndex, rel)
}

/** 所有棋子的「可点击」位置信息（给 UI 渲染 / 高亮） */
export function piecesSnapshot(game) {
  return game.players.map((p) => ({
    player: p.index,
    colorIndex: p.colorIndex,
    name: p.name,
    rank: p.rank,
    pieces: p.pieces.map((pc) => ({
      id: pc.id,
      rel: pc.rel,
      homeSlot: pc.homeSlot,
      movable: game.phase === PHASE.CHOOSE && p.index === game.turn && game.pending.some((m) => m.pieceId === pc.id),
    })),
  }))
}

/** 结算用：名次表（未完赛的按「已到家数 → 冲刺道最远 → 环上最远」排） */
export function standings(game) {
  const rows = game.players.map((p) => ({
    player: p.index,
    name: p.name,
    rank: p.rank,
    home: p.pieces.filter((pc) => pc.rel === BOARD.goalRel).length,
    progress: Math.max(...p.pieces.map((pc) => (pc.rel === null ? -1 : pc.rel))),
  }))
  rows.sort((a, b) => {
    if (a.rank !== null || b.rank !== null) return (a.rank ?? 99) - (b.rank ?? 99)
    return b.home - a.home || b.progress - a.progress
  })
  return rows
}
