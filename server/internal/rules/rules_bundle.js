/* 自动生成，请勿手改。源文件：src/config.js + src/core/engine.js
 * 重新生成：node tools/bundle-rules.mjs
 * 用途：Go 服务端（web/server）用 goja 加载这份脚本，跑与浏览器完全相同的规则。 */
(function () {
'use strict'
var CFG = (function () {
/**
 * 全局常量。棋盘的几何尺寸与规则数值全部集中在这里。
 *
 * ⚠️ 规则数值改动会影响回放/排行榜可比性 → 改动时同步 bump RULE_VERSION。
 */

const RULE_VERSION = '0.2.1' // 0.2.1：新增 R13 起飞保底（全在机库且连输 3 回合 → 第 4 回合必出 1/6）

/**
 * 🧪 临时调试开关：把所有掷骰结果钉成一个固定点数。
 *   null = 正常随机（正式玩法）
 *   1~6  = 每次都掷出这个点数（用来反复试某一种情况）
 *
 * 只影响「本地对局层」（src/game.js 的 roll()），不碰规则内核，所以 tools/rules-check.mjs 不受影响；
 * 加速模式（自动化自检用的 setFast(true)）仍然随机 → 临时开这个开关不会让 npm run check 变慢或变红。
 * 改回 null 即恢复正常——记得改回来！
 */
const DEBUG_FORCED_DICE = null

/**
 * 🎨 棋子造型：'animal' = 动森风小动物（红狐狸/黄小鸡/蓝企鹅/绿青蛙）
 *              'classic' = 最初版的小人（白底环 + 锥形身体 + 圆脑袋 + 两只眼睛）
 *
 * 不用改文件也能对比：在网址后面加 ?pawn=classic 或 ?pawn=animal 就能立刻切换，
 * 比如 http://127.0.0.1:5599/?pawn=classic
 * （改这里只影响外观，不动任何几何 / 规则）
 */
const PAWN_STYLE = 'classic' // 默认经典小人物；?pawn=animal 可临时切小动物

/** 棋盘与行进刻度（单位 = rel，相对自己起飞格） */
const BOARD = {
  /** 外环总格数 */
  ringSize: 52,
  /** 4 个起飞格的环上间隔 */
  startSpacing: 13,
  /** 自己的分岔口 / 冲刺道入口（仍属外环，可被踩） */
  forkRel: 50,
  /** 私有冲刺道（安全区），51 ~ 55 */
  homeFirstRel: 51,
  homeLastRel: 55,
  /** 终点 */
  goalRel: 56,
  /** 自己颜色格：rel % 4 === 2（2, 6, 10, ..., 50，共 13 个） */
  ownColorMod: 4,
  ownColorOffset: 2,
  /** 跳格 */
  jumpStep: 4,
  /** 跳格 / 飞越的目标必须仍在外环：目标 rel <= forkRel */
  maxRingTargetRel: 50,
  /** 飞越点与效果 */
  flyoverRel: 18,
  flyoverLandRel: 30,
  flyoverJumpRel: 34,
  /** 飞越弧线在对手冲刺道上的穿越点：该格棋子会被飞越者送回机库 */
  flyoverCrossRel: 53,
  /** 超点折返：final = goalRel * 2 - rel，结果必落 homeFirstRel ~ homeLastRel */
  bounceMaxRel: 62,
  /** 规则版本号（改规则数值时必须一起改 RULE_VERSION） */
  ruleVersion: RULE_VERSION,
  /**
   * R13 起飞保底：某个玩家「当前」所有棋子都还在机库时，如果连续这么多个自己的回合
   * 都没掷到能起飞的点数，下一个回合必定掷出能起飞的点数（从 takeoffDice 里随机挑）。
   * 有棋子在外环时计数归零；等棋子全被踩回机库，就重新开始攒这么多回合。
   */
  takeoffPityTurns: 3,
  /** 能起飞的骰子点数（M1.3：6 太难掷，加 1；连掷仍只认 6） */
  takeoffDice: [6, 1],
}

/** 这个点数能不能起飞（R1） */
const canTakeoffWith = (dice) => BOARD.takeoffDice.includes(dice)

/**
 * 开局时长提示（只能估个大概，真人快慢差别很大）
 * 数据来源：`node tools/simulate.mjs 3000 <人数> --pieces 2,3,4`，每格 3000 局取平均。
 * 时间模型：掷骰 1.8s + 走一格 1.4s + 换人 0.3s（含真人思考和动画）。
 * 表里是「分钟」，key 是人数，二级 key 是每人枚数。
 */
const ETA_MINUTES = {
  2: { 2: 3.7, 3: 5.8, 4: 7.9 },
  3: { 2: 6.3, 3: 9.7, 4: 13.1 },
  4: { 2: 9.1, 3: 13.9, 4: 18.8 },
}

/** 目标区间（分钟）：低于这个「偏短」，高于「偏长」 */
const ETA_GOOD = [10, 15]

/** 查表拿预计分钟；查不到返回 null（正常不会发生） */
const etaFor = (playerCount, piecesPerPlayer) =>
  ETA_MINUTES?.[playerCount]?.[piecesPerPlayer] ?? null

/** 4 个玩家的颜色（索引 0~3），飞行棋的 4 种格色也用它 */
const COLORS = [
  // 符号用「可染色的文本字符」而不是 emoji：emoji 的粗细/颜色由系统字体决定，
  // 月亮这种细月牙压在队伍色底上几乎看不见；换成实心几何字符后，颜色和粗细都可控。
  { key: 'red', name: '红', hex: 0xf2728c, light: 0xffd3dc, symbol: '♥' },
  { key: 'yellow', name: '黄', hex: 0xf7c948, light: 0xfdeeb8, symbol: '★' },
  { key: 'blue', name: '蓝', hex: 0x5aa9e6, light: 0xcfe8fb, symbol: '◆' },
  { key: 'green', name: '绿', hex: 0x69c98a, light: 0xd3f2dd, symbol: '▲' },
]

/**
 * 环上第 i 格的贴色。
 * 相位 +1 的来历：玩家 p 的 rel 1 = 环上格号 13q（q=(p+2)%4），
 * 所以 rel 2,6,…,50（自己颜色格）落在 i ≡ p+3 (mod 4) 上，+1 后正好是 p 的颜色。
 */
const ringCellColorIndex = (i) => ((i + 1) % 4 + 4) % 4

/**
 * 玩家 p 色区所属的第几条「边」= 玩家的「家」：
 * 边 0 = +z 边，1 = -x 边，2 = -z 边，3 = +x 边（按行进方向排列）。
 * 玩家 p 的家 = 边 (p+2)%4，并且：
 *   · 家的折角（边 q 起点那个 45° 斜边）= 机库所在地（4 个对角）
 *   · 折角后第一格 = rel 1，起飞台就贴在它外侧
 *   · 家里走完 50 格后又绕回自家折角 → 冲刺道从折角斜着指向棋盘中心
 */
const cornerOfPlayer = (p) => (p + 2) % 4

/** 玩家 p 的颜色索引（= p 本身） */
const playerColorIndex = (p) => p

/**
 * 玩家 p 走 rel 时对应的环上格号。
 * 相位来历：玩家 p 的 rel 1 = 自己折角之后的**第一格**（环上格号 13q，q = cornerOfPlayer(p)），
 * 于是 rel 52 = 折角前那一格，起飞台正好夹在折角与 rel 1 之间，机库在这只折角的外侧。
 */
const ringIndexFor = (p, rel) =>
  (((BOARD.startSpacing * cornerOfPlayer(p) + rel - 1) % BOARD.ringSize) + BOARD.ringSize) % BOARD.ringSize

/** 玩家 p 的对角对手（飞越弧线穿过其冲刺道的那个） */
const diagonalOpponent = (p) => (p + 2) % 4

/** rel 落在哪些区间 */
const inRing = (rel) => rel >= 1 && rel <= BOARD.forkRel
/** 外环上「玩家永远走不到」的 2 格：角上的 rel 0 / rel 52 */
const inHomeLane = (rel) => rel >= BOARD.homeFirstRel && rel <= BOARD.homeLastRel
const isGoal = (rel) => rel >= BOARD.goalRel
const isSafeFromRing = (rel) => rel > BOARD.forkRel

/** 该 rel 是否是玩家自己的颜色格（可跳格） */
const isOwnColorRel = (rel) =>
  rel >= 1 && rel <= BOARD.forkRel && rel % BOARD.ownColorMod === BOARD.ownColorOffset

/**
 * 棋盘尺寸（3D 世界单位）。
 *
 * 外环形状 = 4 条直边 + 4 个向内切的折角：
 *   · 4 个折角正对棋盘的 4 个对角 = 4 个机库（家）所在地
 *   · 每个折角后面第一格 = 该玩家的 rel 1，起飞台贴在它外侧（夹在折角与 rel 1 之间）
 *   · 冲刺道从自家折角斜着指向棋盘中心（俯视是一个「×」）
 */
const GEOM = {
  half: 10, // 环道方形半边长
  foldCut: 3.0, // 折角：每条边在拐角处向内切的长度
  cellRadius: 0.46, // 格子半径
  cellHeight: 0.22,
  /**
   * 起飞台沿直边从折角往 rel 1 方向挪的格数。
   * 自家折角占 0 ~ 3 格弧长，rel 1 在 0.5 格处；取 0.35 → 起飞台夹在折角与 rel 1 之间、
   * 并且明显更靠近 rel 1（到 rel1 ≈ 1.1、到 rel52 ≈ 1.9）。
   */
  padAdvance: 0.35,
  takeoffOffset: 1.1, // 起飞台距环道外扩（贴得紧一点）
  /**
   * 机库中心：从折角中点沿对角线往外挪多少（= 4 个对角上的「家」）。
   * 往岛屿外角方向推得越远，机库越贴着棋盘四角、机库↔起飞台 的跑道也越长。
   */
  hubDiagOffset: 4.2, // M2.7b：机库往外挪 0.6，跑道跟着变长，第 3 枚排队不再压到机库
  hubRadius: 1.5,
  hubSlotGap: 1.15,
  /** 机库 ↔ 起飞台之间的「跑道」宽度（后续给已起飞棋子停放） */
  taxiWidth: 0.95,
  /**
   * 跑道板的上表面高度（棋子就站这个高度）。
   * 和机库底板做成同一高度 → 两者接缝齐平，棋子在跑道 / 机库上都不会悬空、也不会插进板里。
   */
  taxiTop: 0.16,
  taxiDashCount: 3, // 跑道中间白色虚线几条（只在「机库板外 → 起飞台前」这一段里均匀摆）
  taxiDashInset: 0, // 首尾白线离机库板边缘、离跑道末端额外留的空白（0 = 首尾留白正好等于线间距）
  /** 起飞台白盘的上表面高度 = cellHeight * 1.4（和 scene.js 里 disc 的高度一致），棋子站台面上而不是悬在格面 */
  padTop: 0.22 * 1.4,
  laneStep: 1.62, // 冲刺道格间距（越往里越松）
  /** 冲刺道棋格半径：比外环（cellRadius）稍大一点点 */
  laneCellRadius: 0.5,
  /** rel 55 → 终点 rel 56 的中心距（用户指定 1.5） */
  goalExtra: 1.5,
  goalRadius: 0.74, // 终点台「弯月」的半宽：内缘 = 半径差 − 0.74、外缘 = 半径差 + 0.74
  // ---- M2.3f 终点台改成「围着池塘的弯月」----
  // 一块弯月 = 环形扇段：内缘离池塘 0.41（不变）、外缘离 rel 55 格 0.76（不变），
  // 只把形状从圆盘改成月牙 → 4 枚棋子能沿着弧面排开而不缩小、不叠罗汉
  goalPlateH: 0.34, // 弯月台面厚度（台面顶面的高度）
  goalArcGapDeg: 8, // 相邻两块弯月之间留的缝（视觉分界）
  goalSeatInset: 0.5, // 棋子排队弧半径 = 外缘 − 这个值（紧贴外侧站位，不压旗杆）
  goalSeatGap: 0.92, // 同台 4 枚沿弧的最小间距（棋子宽 0.86）
  goalFlagInset: 0.2, // 旗杆立在内缘再往外的这个距离（靠池塘那侧，避开棋子）
  goalFlagY: 1.95, // 旗面顶边高度（抬到棋子头顶之上，不然旗面会插进棋子脑袋）
  pondRadius: 1.35, // 中央池塘半径（4 条冲刺道之间）
  /** 岛屿底板（圆角方形）：草面在上，沙边在下 */
  grassHalf: 15.5,
  grassCorner: 4.8,
  sandHalf: 16.3,
  sandCorner: 5.0,
  /** 外环 4 条边外侧的白色走向箭头（提示顺时针行进方向） */
  // 飞越点光圈（比格子略小一圈：太大会糊住相邻格，看起来像整片在发光）
  pulseR0: 0.22, // 起始半径 = cellRadius × 这个
  pulseR1: 0.82, // 最大半径 = cellRadius × 这个
  flowArrowOffset: 1.75, // 距环道中心线外扩
  flowArrowAt: [0.25, 0.5, 0.75], // 每条边上放 3 个（按边长比例）
  /** 装饰放在 4 条边的中点外侧（机库已挪到 4 个对角，边中空出来放树） */
  decoAngles: [0, 90, 180, 270],
  treeRadius: 14.4,
  bushRadius: 14.1,
}

/** 相机初始姿态 */
/**
 * M2.6 自动镜头（导演）参数。单位：
 *  - radius 是「fitRadius 的倍数」（fitRadius = 刚好装下整个岛的距离，随窗口变化）
 *  - phi / theta 是弧度（phi = 从正上方看下来的俯仰，越小越俯视）
 *  - lift 是目标点相对棋子脚下的抬升（让棋子落在画面中间偏上）
 * 全部是表现层参数，随时可调，不影响规则和几何。
 */
const CAMERA_FOLLOW = {
  pondPhi: 0.62, // 掷骰时俯视中央池塘
  pondRadius: 0.4,
  pondY: 0.5,
  zonePhi: 0.88, // 轮到某队：看这一队的机库
  zoneRadius: 0.56, // 拉近一点，机库占画面更大
  zonePull: 1, // 靶心 = 机库位置（1 = 正好对准机库，0 = 棋盘中心）
  zoneY: 0.5,
  focusPhi: 0.9, // 掷骰后：把「这家所有能走的棋子」框进画面
  focusRadiusMin: 0.52,
  focusSpanScale: 1.15, // 需要的距离 = 棋子铺开的半径 / 岛半径 × 这个倍数（× fitRadius）
  focusPad: 1.05,
  focusY: 0.5,
  walkPhi: 0.95,
  walkRadius: 0.52,
  walkY: 0.5, // 跟拍时相机目标点固定在这个高度 —— 不跟着棋子上下跳，避免晃动
  walkLead: 0.25, // 跟拍「前视」秒数：把目标点放到棋子前方一点，抵消相机平滑带来的滞后
  flyLead: 0.3,
  leadMax: 2.2, // 前视偏移的封顶距离（防止飞越速度快时甩太远）
  flyPhi: 0.8, // 飞越：稍微拉远、压低，能看到整条弧
  flyRadius: 0.82,
  flyLift: 0.9, // 飞越时唯一允许上下跟的镜头（跟着空中的弧线走）
  overPhi: 0.86, // 结算：慢慢环绕全场
  overRadius: 1.04,
  overSpin: 0.09,
  idlePhi: 0.9,
  idleRadius: 1,
}

const CAMERA = {
  fov: 45,
  minRadius: 9,
  maxRadius: 62,
  startRadius: 34,
  minPolarDeg: 12,
  maxPolarDeg: 78,
  startThetaDeg: 0,
  startPolarDeg: 50,
  viewShiftLandscape: 0.07, // 画面整体下移（占高度比例）：上面是面板、下面是工具条，加上透视，棋盘原本偏上
  viewShiftPortrait: 0.105, // 竖屏（手机）再多下移一点
  smoothTau: 0.35, // 自动镜头移动（转场 / 跟拍 / 缩放）的平滑时间常数（秒），越大越柔
  dragTau: 0.1, // 用户自己拖画面 / 滚轮时的跟手速度（要快，不能拖泥带水）
}

return { RULE_VERSION, DEBUG_FORCED_DICE, PAWN_STYLE, BOARD, canTakeoffWith, ETA_MINUTES, ETA_GOOD, etaFor, COLORS, ringCellColorIndex, cornerOfPlayer, playerColorIndex, ringIndexFor, diagonalOpponent, inRing, inHomeLane, isGoal, isSafeFromRing, isOwnColorRel, GEOM, CAMERA_FOLLOW, CAMERA }
})()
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
const { BOARD, ringIndexFor, diagonalOpponent, playerColorIndex, COLORS, canTakeoffWith } = CFG

const PHASE = {
  ROLL: 'ROLL', // 等掷骰
  CHOOSE: 'CHOOSE', // 等选棋子
  OVER: 'OVER', // 结束
}

/** 可复现随机数（mulberry32）：同 seed 必然同一局，方便回放 / 联机对账 */
function makeRng(seed = 20240101) {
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
function rollDie(rng) {
  return 1 + Math.floor(rng() * 6)
}

/** 这个玩家是不是「所有棋子都还在机库」（一枚都没起飞） */
function allPiecesInHub(player) {
  return player.pieces.every((pc) => pc.rel === null)
}

/**
 * R13 起飞保底：**当前**所有棋子都还在机库 + 已经连续 `BOARD.takeoffPityTurns` 个自己的回合
 * 没掷到起飞点数 → 这一次必须给一个能起飞的点数。
 *
 * 注意「当前」：只要有棋子在外环（或已到家），计数一直是 0；等这些棋子全被踩回机库，
 * 就重新从 0 开始攒 3 个回合 —— 不是「整局只享受一次」。
 */
function shouldForceTakeoffDice(game) {
  const player = currentPlayer(game)
  if (!allPiecesInHub(player)) return false
  return (player.takeoffMissStreak ?? 0) >= BOARD.takeoffPityTurns
}

/**
 * ⭐ 掷骰的唯一入口（本地对局 / 自动化 / 以后联机服务端都用它）：
 * 平时按 1~6 随机；满足 R13 保底条件时，从 `BOARD.takeoffDice` 里随机挑一个。
 */
function rollFor(game, rng) {
  if (shouldForceTakeoffDice(game)) {
    const opts = BOARD.takeoffDice
    const k = Math.min(opts.length - 1, Math.max(0, Math.floor(rng() * opts.length)))
    return opts[k]
  }
  return rollDie(rng)
}

/** 该 rel 是不是自己的颜色格（可跳格） */
function isOwnColorRel(rel) {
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
function movePath(fromRel, dice) {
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
function isSafeFromStep(player, piece) {
  if (piece.rel === null) return true // 机库
  if (piece.rel === 0) return true // 起飞格（R5）
  if (piece.rel === BOARD.goalRel) return true // 终点
  if (piece.rel >= BOARD.homeFirstRel) return true // 冲刺道 51~55（R5/R12，53 只被飞越踩）
  return false
}

/** 环上同一格判定（不同玩家的 rel 属于不同格子，必须换成环上绝对格号） */
function ringIndexOf(playerIndex, rel) {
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
function isSuddenDeath(game) {
  if (!game || game.over) return false
  const active = game.players.filter((p) => p.rank === null)
  if (!active.length) return false
  return active.every((p) => {
    const left = p.pieces.filter((pc) => pc.rel !== BOARD.goalRel)
    return left.length === 1 && left[0].rel >= BOARD.homeFirstRel && left[0].rel <= BOARD.homeLastRel
  })
}

/** 新开一局 */
function createGame(opts = {}) {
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

function currentPlayer(game) {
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
function previewMoves(game, dice) {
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
function applyRoll(game, dice) {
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
function rollAndApply(game, rng) {
  // 走 rollFor：这样 R13 起飞保底在托管 / 整局模拟里也生效（不只是手动点按钮）
  return applyRoll(game, rollFor(game, rng))
}

/**
 * 选棋子并执行移动。
 * 返回 { hops } —— 表现层按 hops 播多段动画（落 → 踩 → 飞越 → 跳格）
 */
function applyMove(game, pieceId) {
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
function autoPick(game) {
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
function endTurn(game) {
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
function cellIndexFor(colorIndex, rel) {
  return ringIndexFor(colorIndex, rel)
}

/** 所有棋子的「可点击」位置信息（给 UI 渲染 / 高亮） */
function piecesSnapshot(game) {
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
function standings(game) {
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

globalThis.RULES = { PHASE, makeRng, rollDie, allPiecesInHub, shouldForceTakeoffDice, rollFor, isOwnColorRel, movePath, isSafeFromStep, ringIndexOf, isSuddenDeath, createGame, currentPlayer, previewMoves, applyRoll, rollAndApply, applyMove, autoPick, endTurn, cellIndexFor, piecesSnapshot, standings }
})()
