/**
 * 全局常量。棋盘的几何尺寸与规则数值全部集中在这里。
 *
 * ⚠️ 规则数值改动会影响回放/排行榜可比性 → 改动时同步 bump RULE_VERSION。
 */

export const RULE_VERSION = '0.2.1' // 0.2.1：新增 R13 起飞保底（全在机库且连输 3 回合 → 第 4 回合必出 1/6）

/**
 * 🧪 临时调试开关：把所有掷骰结果钉成一个固定点数。
 *   null = 正常随机（正式玩法）
 *   1~6  = 每次都掷出这个点数（用来反复试某一种情况）
 *
 * 只影响「本地对局层」（src/game.js 的 roll()），不碰规则内核，所以 tools/rules-check.mjs 不受影响；
 * 加速模式（自动化自检用的 setFast(true)）仍然随机 → 临时开这个开关不会让 npm run check 变慢或变红。
 * 改回 null 即恢复正常——记得改回来！
 */
export const DEBUG_FORCED_DICE = null

/**
 * 🎨 棋子造型：'animal' = 动森风小动物（红狐狸/黄小鸡/蓝企鹅/绿青蛙）
 *              'classic' = 最初版的小人（白底环 + 锥形身体 + 圆脑袋 + 两只眼睛）
 *
 * 不用改文件也能对比：在网址后面加 ?pawn=classic 或 ?pawn=animal 就能立刻切换，
 * 比如 http://127.0.0.1:5599/?pawn=classic
 * （改这里只影响外观，不动任何几何 / 规则）
 */
export const PAWN_STYLE = 'classic' // 默认经典小人物；?pawn=animal 可临时切小动物

/** 棋盘与行进刻度（单位 = rel，相对自己起飞格） */
export const BOARD = {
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
export const canTakeoffWith = (dice) => BOARD.takeoffDice.includes(dice)

/**
 * 开局时长提示（只能估个大概，真人快慢差别很大）
 * 数据来源：`node tools/simulate.mjs 3000 <人数> --pieces 2,3,4`，每格 3000 局取平均。
 * 时间模型：掷骰 1.8s + 走一格 1.4s + 换人 0.3s（含真人思考和动画）。
 * 表里是「分钟」，key 是人数，二级 key 是每人枚数。
 */
export const ETA_MINUTES = {
  2: { 2: 3.7, 3: 5.8, 4: 7.9 },
  3: { 2: 6.3, 3: 9.7, 4: 13.1 },
  4: { 2: 9.1, 3: 13.9, 4: 18.8 },
}

/** 目标区间（分钟）：低于这个「偏短」，高于「偏长」 */
export const ETA_GOOD = [10, 15]

/** 查表拿预计分钟；查不到返回 null（正常不会发生） */
export const etaFor = (playerCount, piecesPerPlayer) =>
  ETA_MINUTES?.[playerCount]?.[piecesPerPlayer] ?? null

/** 4 个玩家的颜色（索引 0~3），飞行棋的 4 种格色也用它 */
export const COLORS = [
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
export const ringCellColorIndex = (i) => ((i + 1) % 4 + 4) % 4

/**
 * 玩家 p 色区所属的第几条「边」= 玩家的「家」：
 * 边 0 = +z 边，1 = -x 边，2 = -z 边，3 = +x 边（按行进方向排列）。
 * 玩家 p 的家 = 边 (p+2)%4，并且：
 *   · 家的折角（边 q 起点那个 45° 斜边）= 机库所在地（4 个对角）
 *   · 折角后第一格 = rel 1，起飞台就贴在它外侧
 *   · 家里走完 50 格后又绕回自家折角 → 冲刺道从折角斜着指向棋盘中心
 */
export const cornerOfPlayer = (p) => (p + 2) % 4

/** 玩家 p 的颜色索引（= p 本身） */
export const playerColorIndex = (p) => p

/**
 * 玩家 p 走 rel 时对应的环上格号。
 * 相位来历：玩家 p 的 rel 1 = 自己折角之后的**第一格**（环上格号 13q，q = cornerOfPlayer(p)），
 * 于是 rel 52 = 折角前那一格，起飞台正好夹在折角与 rel 1 之间，机库在这只折角的外侧。
 */
export const ringIndexFor = (p, rel) =>
  (((BOARD.startSpacing * cornerOfPlayer(p) + rel - 1) % BOARD.ringSize) + BOARD.ringSize) % BOARD.ringSize

/** 玩家 p 的对角对手（飞越弧线穿过其冲刺道的那个） */
export const diagonalOpponent = (p) => (p + 2) % 4

/** rel 落在哪些区间 */
export const inRing = (rel) => rel >= 1 && rel <= BOARD.forkRel
/** 外环上「玩家永远走不到」的 2 格：角上的 rel 0 / rel 52 */
export const inHomeLane = (rel) => rel >= BOARD.homeFirstRel && rel <= BOARD.homeLastRel
export const isGoal = (rel) => rel >= BOARD.goalRel
export const isSafeFromRing = (rel) => rel > BOARD.forkRel

/** 该 rel 是否是玩家自己的颜色格（可跳格） */
export const isOwnColorRel = (rel) =>
  rel >= 1 && rel <= BOARD.forkRel && rel % BOARD.ownColorMod === BOARD.ownColorOffset

/**
 * 棋盘尺寸（3D 世界单位）。
 *
 * 外环形状 = 4 条直边 + 4 个向内切的折角：
 *   · 4 个折角正对棋盘的 4 个对角 = 4 个机库（家）所在地
 *   · 每个折角后面第一格 = 该玩家的 rel 1，起飞台贴在它外侧（夹在折角与 rel 1 之间）
 *   · 冲刺道从自家折角斜着指向棋盘中心（俯视是一个「×」）
 */
export const GEOM = {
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
export const CAMERA_FOLLOW = {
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

export const CAMERA = {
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
