/**
 * 对局控制器：把「规则内核（engine）」和「3D 表现（pieces）」接起来。
 *
 * 职责边界：
 *   engine  —— 只算规则，产出事件（谁动了、飞越到哪、谁被踩）
 *   pieces  —— 只负责摆位置和播动画
 *   这个文件 —— 决定「什么时候掷骰 / 什么时候能点棋子 / 事件按什么顺序播」
 *
 * 联机时这个文件几乎不用改：把 rollDie(rng) 换成「服务端下发的点数」即可。
 */
import { BOARD, COLORS, DEBUG_FORCED_DICE } from './config.js'
import { createGame, applyRoll, applyMove, autoPick, rollFor, makeRng, isSuddenDeath, PHASE, standings } from './core/engine.js'
import { relPos, hubPos } from './core/positions.js'
import { createPieces, setPawnStyle, currentPawnStyle } from './render/pieces.js'
import { createDice } from './render/dice.js'
import { createDirector } from './render/director.js'

const hex = (n) => '#' + n.toString(16).padStart(6, '0')

export function createGameApp({
  board,
  world,
  panels,
  sfx = null,
  seed = Date.now() % 100000,
  onGameOver = null,
  // 联机：传 net = { send(msg) } 就变成「服务端驱动」。
  // 传 null（默认）就是原来的单机本地算。
  net = null,
  // 真机（聊天室里 iframe 嵌的页面）要先向聊天室要令牌，net 可能**晚几秒才建好**。
  // 所以这里不能把 net 在创建时定死成一个布尔值 —— 传 getNet() 每次现取。
  // （踩过的坑：用 `net: MODE==='online' ? net : null` 传进来，等令牌那条路上
  //   net 还是 null，isNet 永久 false → 前端以为自己是单机，点骰子就本地算一局）
  getNet = null,
  // 每队信息条上的头像：返回一个字符串（emoji 或头像网址）。
  // 单机传「占位小动物」，联机传「座位上那个人的真头像」—— 由 main.js 决定。
  playerAvatar = null,
}) {
  const netOf = () => (getNet ? getNet() : net)
  const isNet = () => !!netOf()
  // 联机时我是哪个 playerIndex（-1 = 观战席）。由 main.js 按房间座位算好后告诉我。
  let myIndex = -1
  // 服务端每局给一个 gameId，变了就是新的一局
  let currentGameId = -1
  // 服务端推送的事件流排队播，避免两次推送的动画叠在一起
  const netQueue = []
  let netPumping = false
  let game = null
  let startedAt = 0 // 本局开始时间（结算页显示用时）
  let overReported = false // 一局只往排行榜记一次
  let suddenAnnounced = false // R14 终极之战：一局只提示一次
  let pieces = null
  let busy = false
  let fast = false // 自动化测试用：跳过动画
  let rng = makeRng(seed)
  const dice3d = createDice({ scene: world.scene }) // 中央池塘里的 3D 骰子
  // 自动镜头（M2.6）：只改相机的目标点/角度/距离，平滑由 orbit 每帧插值
  const director = createDirector({
    orbit: world.orbit,
    board,
    getPos: (id) => pieces?.views.get(id)?.mesh.position ?? null,
  })

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  // ---------------- 开局 / 重开 ----------------
  /** 拆掉场上的棋子（重开 / 回主页都要先清干净） */
  function clearPieces() {
    if (!pieces) return
    world.scene.remove(pieces.group)
    // 就地删除旧的棋子可点对象（不要替换数组，scene.js 内部还持有同一个引用）
    for (let i = world.pickables.length - 1; i >= 0; i--) {
      if (world.pickables[i].userData?.kind === 'piece') world.pickables.splice(i, 1)
    }
    pieces = null
  }

  /** 把一局局面挂到 3D 上。单机「新建」和联机「收到首份快照」都走这里，表现完全一致。 */
  function mountGame(nextGame, opts = {}) {
    clearPieces()
    // 棋子主题由开局面板（房主）选：小动物 / 小人物
    if (opts.pawnStyle) setPawnStyle(opts.pawnStyle)
    game = nextGame
    startedAt = Date.now()
    overReported = false
    suddenAnnounced = false
    panels.hideSuddenTip()
    pieces = createPieces({ board, game, scene: world.scene })
    pieces.build()
    const picks = []
    pieces.group.traverse((o) => {
      if (o.userData?.kind === 'piece') picks.push(o)
    })
    world.pickables.push(...picks)
    panels.hideResult()
    panels.showTurn()
    panels.setDice(null)
    dice3d.hide()
    director.idle() // 开局先给一个全景
    focusTeam(game.turn)
    refresh()
    return game
  }

  function start(opts = {}) {
    // 联机房间：seats = 上座的颜色索引（座位号升序 = 出手顺序），可以不连续（红+蓝）
    const seats = Array.isArray(opts.seats) && opts.seats.length ? opts.seats : null
    const playerCount = seats ? seats.length : (opts.playerCount ?? 4)
    const piecesPerPlayer = opts.piecesPerPlayer ?? 3
    rng = makeRng(opts.seed ?? seed)
    const next = createGame({ seats: seats ?? undefined, names: opts.names, playerCount, piecesPerPlayer })
    return mountGame(next, { pawnStyle: opts.pawnStyle })
  }

  /** 返回主页：拆掉本局棋子，回到开局设置面板（不改动上次选的 2/3/4 人与枚数） */
  function home() {
    busy = false
    netQueue.length = 0
    netPumping = false
    currentGameId = -1
    clearPieces()
    game = null
    panels.hideResult()
    panels.hideToast()
    panels.hideSuddenTip()
    panels.setDice(null)
    panels.setCountdown(0) // 回房间页就别再数秒了
    panels.hideTeams()
    panels.showSetup()
    dice3d.hide()
    director.idle()
    return true
  }

  // ---------------- 自动镜头 ----------------
  /** 轮到某队：镜头看这一队的机库（不管它有没有棋子在环上） */
  function focusTeam(playerIndex) {
    if (!game || playerIndex == null || !game.players[playerIndex]) {
      director.idle()
      return
    }
    // ⚠️ 必须换成 colorIndex：座位可以不连续（红+蓝 2 人局时蓝队是 players[1]、颜色是 2）
    director.zone(ciOf(playerIndex))
  }

  // ---------------- HUD ----------------
  /** 一局结束：弹结算页（带真实用时）+ 往排行榜记一次 */
  function finish() {
    if (!game) return
    panels.hideSuddenTip() // 常驻气泡只挂到「本局结束」
    panels.showResult(game, { ms: Date.now() - startedAt })
    if (!overReported) {
      overReported = true
      // 联机时名次由服务端写进 board.json，前端不要再写一份本地榜
      onGameOver?.(game, { net: isNet() })
    }
  }

  function refresh() {
    if (!game) return
    const player = game.players[game.turn]
    panels.setTurn(player, { mine: isMyTurn(), net: isNet(), spec: isNet() && myIndex < 0 })
    // 每队一条：色条 + 头像 + 用户名 + 进度（到家几枚 / 共几枚）；轮到谁那条就放大亮起
    panels.setTeams(
      game.players.map((p) => ({
        colorIndex: p.colorIndex,
        name: p.name,
        avatar: playerAvatar ? playerAvatar(p) : null,
        done: p.pieces.filter((pc) => pc.rel === BOARD.goalRel).length,
        total: p.pieces.length,
        rank: p.rank ?? null,
      })),
      game.over ? null : game.turn,
    )
    // 联机：不是我的回合（或我在观战）就不让我点，避免「点了没反应」的错觉
    const myTurnNow = !isNet() || isMyTurn()
    const canRoll = !busy && game.phase === PHASE.ROLL && !game.over && myTurnNow
    // 不是我的回合就把按钮写成「等 阿强」：一眼看出这个键现在不是给我的，
    // 免得以为能替别人掷骰子（服务端也拒，但灰按钮不解释原因，用户会以为点坏了）
    const rollLabel = !isNet()
      ? game.dice === 6
        ? '再掷一次'
        : '掷骰子'
      : myIndex < 0
        ? '观战中'
        : myTurnNow
          ? game.dice === 6
            ? '再掷一次'
            : '掷骰子'
          : `等 ${game.players[game.turn]?.name ?? '对方'}`
    panels.setRollEnabled(canRoll, rollLabel)
    panels.setAutoEnabled(!busy && game.phase === PHASE.CHOOSE && !game.over && myTurnNow)
    // 轮到谁，谁的机库就亮一圈，一眼看清该谁动
    pieces.setTurn(game.over ? null : game.turn)
    // R14 终极之战：每队只剩最后一枚、且都在冲刺道 → 提示一次，气泡飞到左上角常驻
    if (!suddenAnnounced && !game.over && isSuddenDeath(game)) {
      suddenAnnounced = true
      panels.hideToast() // 别和「掷出 6，请移动棋子」叠在一起
      panels.showSuddenTip()
    }
  }

  /** 现在是不是轮到我动（单机永远 true；联机看 myIndex） */
  function isMyTurn() {
    if (!isNet()) return true
    return myIndex >= 0 && !!game && game.turn === myIndex
  }

  /** 玩家下标 → colorIndex（座位可以跳着坐，红+蓝 2 人局时下标 0/1 对应颜色 0/2） */
  function ciOf(playerIndex) {
    return game?.players?.[playerIndex]?.colorIndex ?? playerIndex
  }

  function money() {
    return COLORS[game.players[game.turn].colorIndex]
  }

  /** 带颜色符号的队伍名（提示文案里用，一眼分清是谁） */
  function teamLabel(playerIndex) {
    const p = game.players[playerIndex]
    if (!p) return '?'
    const c = COLORS[p.colorIndex]
    // 符号用白色 span：黄队的「★」压在黄底上也一眼看得见
    return `<span class="team-sym">${c.symbol}</span> ${p.name}`
  }

  /** 队伍色背景（toast 用）：保留色相但压暗到 L=30% —— 白字 + 白符号放在任何队色上都清楚 */
  function teamBg(playerIndex) {
    const p = game.players[playerIndex]
    if (!p) return ''
    const n = COLORS[p.colorIndex].hex
    const r = ((n >> 16) & 255) / 255
    const g = ((n >> 8) & 255) / 255
    const b = (n & 255) / 255
    const mx = Math.max(r, g, b)
    const mn = Math.min(r, g, b)
    const l0 = (mx + mn) / 2
    const d = mx - mn
    const s0 = d === 0 ? 0 : d / (1 - Math.abs(2 * l0 - 1))
    let h = 0
    if (d !== 0) {
      if (mx === r) h = ((g - b) / d) % 6
      else if (mx === g) h = (b - r) / d + 2
      else h = (r - g) / d + 4
      h *= 60
      if (h < 0) h += 360
    }
    const S = Math.min(0.82, Math.max(0.5, s0))
    return `hsl(${h.toFixed(0)} ${(S * 100).toFixed(0)}% 30%)`
  }

  // ---------------- 掷骰 ----------------
  async function roll() {
    if (!game || busy || game.over || game.phase !== PHASE.ROLL) return null
    if (isNet()) {
      // 联机：我只负责「请求掷骰」，点数和后续都由服务端推回来（见 applyServerGame）
      if (!isMyTurn()) return null
      panels.setRollEnabled(false)
      panels.setAutoEnabled(false)
      netOf().send({ type: 'roll' })
      return null
    }
    busy = true
    panels.setRollEnabled(false)
    panels.setAutoEnabled(false)
    director.pond() // 镜头先飞到中央池塘（骰子在那儿滚）
    // ← 联机时改成服务端下发的点数。
    // rollFor() 内含 R13 起飞保底：全在机库且连输 3 回合 → 这次必给能起飞的点数。
    // DEBUG_FORCED_DICE 非 null 时：手动玩（非加速）一律掷出这个固定点数，方便反复试同一种情况。
    const value = DEBUG_FORCED_DICE != null && !fast ? DEBUG_FORCED_DICE : rollFor(game, rng)
    if (!fast) {
      sfx?.diceRoll()
      await dice3d.roll(value) // 池塘里翻滚 → 浮出 → 点数朝上
      sfx?.diceLand()
    }
    panels.setDice(value)
    const before = game.events.length
    const prevTurn = game.turn
    applyRoll(game, value)
    const evs = game.events.slice(before)
    busy = false

    if (evs.some((e) => e.type === 'sixVoid')) {
      if (!fast) sfx?.noMove()
      panels.toast(`${teamLabel(prevTurn)} 连续 3 个 6，本次作废！`, 2400, teamBg(prevTurn))
      await sleep(fast ? 0 : 700)
    } else if (evs.some((e) => e.type === 'noMove')) {
      if (!fast) sfx?.noMove()
      // ⚠️ 必须用 prevTurn：applyRoll 之后 game.turn 可能已经换人了
      panels.toast(`${teamLabel(prevTurn)} 掷出 ${value}，没有可动的棋子`, 2400, teamBg(prevTurn))
      await sleep(fast ? 0 : 600)
    } else if (game.phase === PHASE.CHOOSE && game.pending.length) {
      // 有棋子能走：明确喊一句「请移动棋子」，别让人对着棋盘猜
      // R13 保底触发时也走这一条普通文案（不额外说明，玩家自己看点数就行）
      panels.toast(`${teamLabel(prevTurn)} 掷出 ${value}，请移动棋子`, 2600, teamBg(prevTurn))
    }

    afterAction(prevTurn)
    return value
  }

  function afterAction(prevTurn) {
    if (!game) return
    if (game.over) {
      finish()
      director.over() // 结算：镜头慢慢环绕全场
      refresh()
      return
    }
    if (game.phase === PHASE.CHOOSE) {
      // 能走的棋子：本体跳跃 + 光圈 + 光柱 + 头顶箭头，点它（或按空格自动挑）
      pieces.setMovable(game.pending.map((m) => m.pieceId))
      // 掷出点数后：把这一家「所有能走的棋子」框进画面（不是所有棋子，只框能走的）
      director.focus(game.pending.map((m) => m.pieceId))
      refresh()
      return
    }
    dice3d.sink() // 这一轮骰子用完了，沉回池塘
    panels.setDice(null) // 面板上的点数一起收掉：等下一家（或自己再掷）掷出来再显示
    // 又回到掷骰阶段：同一个人（掷出 6）再掷一次，或换到下一家
    if (game.turn === prevTurn) {
      panels.toast(`${teamLabel(game.turn)} 可以再掷一次骰子`, 2400, teamBg(game.turn))
      // 掷出 6：这一家还要接着掷，镜头就停在刚走完的棋子上，不切回机库（切来切去很晃）
      director.hold()
    } else {
      // 换到下一家（含三连 6 作废）：镜头跟到下一家的机库
      focusTeam(game.turn)
    }
    refresh()
  }

  // ---------------- 选子 ----------------
  async function pick(pieceId) {
    if (!game || busy || game.over || game.phase !== PHASE.CHOOSE) return false
    const move = game.pending.find((m) => m.pieceId === pieceId)
    if (!move) return false
    if (isNet()) {
      if (!isMyTurn()) return false
      pieces.setMovable([])
      pieces.setSelected(null)
      panels.setRollEnabled(false)
      panels.setAutoEnabled(false)
      netOf().send({ type: 'move', pieceId })
      return true
    }
    busy = true
    pieces.setMovable([])
    pieces.setSelected(null)
    panels.setRollEnabled(false)
    panels.setAutoEnabled(false)
    director.walk(pieceId) // 跟着这枚棋子走

    const before = game.events.length
    const prevTurn = game.turn
    applyMove(game, pieceId)
    const evs = game.events.slice(before)
    await playEvents(evs)
    pieces.sync({ smooth: true }) // 前车走了，跑道上的后车平滑跟上
    busy = false

    const finished = evs.find((e) => e.type === 'finish')
    if (finished) {
      if (!fast) sfx?.finish()
      panels.toast(`${teamLabel(finished.player)} 全部到家，第 ${finished.rank} 名！`, 2600, teamBg(finished.player))
      await sleep(fast ? 0 : 900)
    }
    if (game.over) {
      finish()
      director.over()
      refresh()
      return true
    }
    afterAction(prevTurn)
    return true
  }

  // ---------------- 事件 → 动画 ----------------
  async function playEvents(evs) {
    if (fast) return
    for (const ev of evs) {
      if (ev.type === 'takeoff') {
        sfx?.takeoff()
        // 起飞台只站 1 枚：排在后面的先去跑道排队
        const to = pieces.spotOf(ev.pieceId) ?? relPos(board, ciOf(ev.player), 0)
        await pieces.hopTo(ev.pieceId, to, 0.55, 0.55)
      } else if (ev.type === 'move') {
        // 只有「刚从起飞台/跑道起步」（from === 0）的棋子才需要先滑到起飞台；
        // 已经在外环上的棋子直接原地起步，绝不能拉回起飞台。
        if (ev.from === 0) {
          const pad = relPos(board, ciOf(ev.player), 0)
          const cur = pieces.views.get(ev.pieceId)
          if (cur && Math.hypot(cur.mesh.position.x - pad.x, cur.mesh.position.z - pad.z) > 0.25) {
            await pieces.hopTo(ev.pieceId, pad, 0.28, 0.12)
          }
        }
        const pts = ev.path.map((rel) => relPos(board, ciOf(ev.player), rel))
        // 每格 0.17 秒：蹦起来 → 落地扬尘 → 再蹦下一格（M2.2）
        // 冲刺道超点折返（R4）也是每格 0.17 秒 —— 后退不能比前进快，否则像被弹回去
        await pieces.walk(ev.pieceId, pts, 0.17, (i) => sfx?.step(i))
        let jumpIdx = 0 // 跳格的落地音按 6 音一轮循环，连着跳不会一直是同一个音
        for (const hop of ev.hops) {
          if (hop.kind === 'flyover') {
            panels.toast('飞越！✈', 1400)
            sfx?.flyover()
            director.fly(ev.pieceId) // 空中跟拍，拉远一点能看到整条弧
            await pieces.flyArc(ev.pieceId, relPos(board, ciOf(ev.player), hop.to), 0.95, 6.2)
            director.walk(ev.pieceId) // 落地回到「贴地跟拍」
            // 飞越落地也要有「着地」的一声（跟跳格落地是同一个音效，按 6 音一轮换音高）
            sfx?.jumpLand(jumpIdx++)
          } else if (hop.kind === 'jump') {
            panels.toast('同色格 +4 跳格', 1400)
            sfx?.jump()
            await pieces.hopTo(ev.pieceId, relPos(board, ciOf(ev.player), hop.to), 0.65, 0.75)
            sfx?.jumpLand(jumpIdx++) // 落地那一下才响
          } else if (hop.kind === 'goal') {
            panels.toast('到家 🎉', 1400)
            sfx?.home()
            await pieces.hopTo(ev.pieceId, relPos(board, ciOf(ev.player), BOARD.goalRel), 0.6, 0.85)
          }
        }
      } else if (ev.type === 'capture') {
        const victim = game.players.find((p) => p.index === ev.victimPlayer).pieces.find((pc) => pc.id === ev.pieceId)
        // capture 事件的发起方字段是 byPlayer（其它事件才是 player）—— 用错了就打出「?」
        const by = ev.byPlayer ?? ev.player
        panels.toast(`${teamLabel(by)} 踩掉了 ${teamLabel(ev.victimPlayer)}，送回机库！`, 2200, teamBg(by))
        // 被踩的那枚先呆住、再弹起转两圈飞回机库（落地大尘土 + 冲击波）
        sfx?.capture()
        director.walk(ev.pieceId) // 镜头先跟被踩的这枚飞回机库
        await pieces.knockHome(ev.pieceId, hubPos(board, ev.victimPlayer, victim.index))
        // 踩人的那头原地庆祝（连跳三下 + 撒星星）
        if (ev.byPieceId) {
          sfx?.victory()
          director.walk(ev.byPieceId) // 再切到踩人方看它庆祝
          await pieces.victory(ev.byPieceId)
        }
      }
    }
  }

  // ---------------- 联机：服务端推局面 ----------------
  /**
   * 收到服务端的一条 game 消息。
   *
   * 消息里的 game 是**完整局面快照**（服务端权威），events 是这次操作产生的事件流。
   * 前端不做任何规则计算：快照直接覆盖本地局面，事件流交给动画队列按顺序播。
   *
   * msg.resume = true 表示「进房 / 断线重连补发的当前局面」→ 直接摆位置，不重播历史动画。
   */
  function applyServerGame(msg, opts = {}) {
    if (!msg?.game) return false
    const gid = msg.gameId ?? 0
    const events = Array.isArray(msg.events) ? msg.events : []

    // 新的一局（或第一次进房）：重建棋子，不播历史动画
    if (!game || gid !== currentGameId || opts.forceMount) {
      currentGameId = gid
      netQueue.length = 0
      mountGame(msg.game, { pawnStyle: opts.pawnStyle })
      if (game.dice != null) panels.setDice(game.dice)
      pieces?.sync()
      if (game.over) {
        finish()
        director.over()
        refresh()
      } else if (game.phase === PHASE.CHOOSE) {
        pieces?.setMovable(isMyTurn() ? game.pending.map((m) => m.pieceId) : [])
      }
      return true
    }

    const prevTurn = game.turn
    // 就地更新：pieces 持有同一个 game 引用，字段一换，下一帧摆位就是对的
    Object.assign(game, msg.game)
    netQueue.push({ events, prevTurn, resume: !!msg.resume, turnLeft: msg.turnLeft })
    if (!netPumping) pumpNetQueue()
    return true
  }

  async function pumpNetQueue() {
    netPumping = true
    while (netQueue.length) {
      const item = netQueue.shift()
      busy = true
      panels.setRollEnabled(false)
      panels.setAutoEnabled(false)
      try {
        await playNetStep(item)
      } catch (e) {
        console.error('[net] 播放服务端事件出错', e)
      }
      busy = false
      afterNetStep(item.prevTurn)
    }
    netPumping = false
  }

  /** 一条服务端消息 = 一次动作（掷骰 或 走子），按事件流播一遍 */
  async function playNetStep({ events, prevTurn, resume }) {
    if (resume) {
      // 重连补发：直接对齐，不播
      pieces.sync()
      if (game.dice != null) panels.setDice(game.dice)
      else {
        panels.setDice(null)
        dice3d.hide()
      }
      return
    }
    const rollEv = events.find((e) => e.type === 'roll')
    if (rollEv) {
      const value = rollEv.dice
      if (!fast) {
        director.pond()
        sfx?.diceRoll()
        await dice3d.roll(value)
        sfx?.diceLand()
      }
      panels.setDice(value)
      if (events.some((e) => e.type === 'sixVoid')) {
        if (!fast) sfx?.noMove()
        panels.toast(`${teamLabel(prevTurn)} 连续 3 个 6，本次作废！`, 2400, teamBg(prevTurn))
        await sleep(fast ? 0 : 700)
      } else if (events.some((e) => e.type === 'noMove')) {
        if (!fast) sfx?.noMove()
        panels.toast(`${teamLabel(prevTurn)} 掷出 ${value}，没有可动的棋子`, 2400, teamBg(prevTurn))
        await sleep(fast ? 0 : 600)
      } else if (game.phase === PHASE.CHOOSE && game.pending.length) {
        panels.toast(`${teamLabel(prevTurn)} 掷出 ${value}，请移动棋子`, 2600, teamBg(prevTurn))
      }
    }
    const moveEv = events.find((e) => e.type === 'move')
    if (moveEv) director.walk(moveEv.pieceId)
    await playEvents(events)
    pieces.sync({ smooth: true }) // 前车走了，跑道上的后车平滑跟上
    const finished = events.find((e) => e.type === 'finish')
    if (finished) {
      if (!fast) sfx?.finish()
      panels.toast(`${teamLabel(finished.player)} 全部到家，第 ${finished.rank} 名！`, 2600, teamBg(finished.player))
      await sleep(fast ? 0 : 900)
    }
  }

  /** 一步播完：更新 HUD / 可走棋子 / 镜头 */
  function afterNetStep(prevTurn) {
    if (!game) return
    if (game.over) {
      finish()
      director.over()
      refresh()
      return
    }
    if (game.phase === PHASE.CHOOSE) {
      pieces.setMovable(isMyTurn() ? game.pending.map((m) => m.pieceId) : [])
      director.focus(game.pending.map((m) => m.pieceId))
      refresh()
      return
    }
    dice3d.sink()
    panels.setDice(null)
    if (game.turn === prevTurn) director.hold()
    else focusTeam(game.turn)
    refresh()
  }

  // ---------------- 托管 ----------------
  async function auto() {
    if (!game || busy || game.phase !== PHASE.CHOOSE) return false
    const id = autoPick(game)
    if (!id) return false
    return pick(id)
  }

  /** 一步一步自动推进整局（供 tools/play-check.mjs 使用） */
  async function autoPlay(limit = 4000) {
    let n = 0
    while (game && !game.over && n++ < limit) {
      if (game.phase === PHASE.ROLL) await roll()
      else if (game.phase === PHASE.CHOOSE) {
        const ok = await auto()
        if (!ok) break
      } else break
    }
    return { over: game?.over ?? false, steps: n, game }
  }

  // ---------------- 给外部（main.js / 测试）用的接口 ----------------
  return {
    start,
    home,
    roll,
    pick,
    auto,
    autoPlay,
    /** 点到一枚「现在不能走」的棋子时，给一句人话提示（返回 null = 不用提示） */
    hintForPiece(userData) {
      if (!game || game.over || !userData) return null
      const p = game.players[userData.player]
      const pc = p.pieces.find((x) => x.id === userData.pieceId)
      if (!pc) return null
      if (userData.player !== game.turn) return `现在轮到 ${teamLabel(game.turn)}，还不是这枚棋子的时候`
      if (pc.rel === null) return `还没有起飞呢 —— 掷出 6 或 1 才能起飞`
      if (game.phase === PHASE.ROLL) return `先掷骰子，掷完才知道这枚走几步`
      return `这枚棋子这步走不了（掷了 ${game.dice} 点）`
    },
    onPieceClick(userData) {
      // 注意：必须同步返回 boolean（pick 是异步的，直接 return 会得到一个 Promise，永远是 truthy）
      if (!userData || userData.kind !== 'piece') return false
      if (!game || busy || game.over || game.phase !== PHASE.CHOOSE) return false
      if (!game.pending.some((m) => m.pieceId === userData.pieceId)) return false
      pick(userData.pieceId)
      return true
    },
    get movableIds() {
      return game && game.phase === PHASE.CHOOSE ? game.pending.map((m) => m.pieceId) : []
    },
    /** 本局用的棋子主题：'animal' 小动物 / 'classic' 小人物 */
    get pawnStyle() {
      return currentPawnStyle()
    },
    setFast(v) {
      fast = !!v
      director.setEnabled(!fast) // 加速模式（自动化自检）里镜头保持不动
      return fast
    },
    director,
    // ---- 联机接口（单机模式下不调用）----
    /** 收到服务端 game 消息：opts.pawnStyle 用于第一次建场，opts.forceMount 强制重建 */
    applyServerGame,
    /** 告诉对局「我是 players 里的第几个」（-1 = 观战） */
    setMyIndex(i) {
      myIndex = typeof i === 'number' ? i : -1
      if (game) refresh()
    },
    get myIndex() {
      return myIndex
    },
    /** 现在是不是「服务端驱动」模式（net 可能晚到，所以每次都现算；自检盯这个） */
    get isNet() {
      return isNet()
    },
    /** 相机（自检核对镜头目标用） */
    orbit: world.orbit,
    /** 重画 HUD（自检 / 调试摆局面后手动触发，正常玩不需要直接调） */
    refresh,
    /** 重新打开「镜头 自动」时，立刻回到「这一刻该看的地方」 */
    refocus() {
      if (!game || busy) {
        if (!game) director.idle()
        return false
      }
      if (game.over) director.over()
      else focusTeam(game.turn)
      return true
    },
    get busy() {
      return busy
    },
    get game() {
      return game
    },
    get pieces() {
      return pieces
    },
    dice: dice3d,
    standings: () => (game ? standings(game) : []),
  }
}
