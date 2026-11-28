#!/usr/bin/env node
/**
 * 联机链路自检（M4.3a）：真的起 Go 服务，真的开 WebSocket 客户端，真的打完一局。
 *
 *   node tools/net-check.mjs
 *
 * 覆盖：
 *   · 起服务 + 健康检查
 *   · 两个人上座 / 准备 / 房主开局 / 一路掷骰走子到结算
 *   · 越权全被拒（观战者掷骰、非房主改配置、非当前玩家掷骰、对局中下座、没上座就准备…）
 *   · 座位可以不连续（红 0 + 蓝 2 两人局）
 *   · 掉线托管：轮到你不动，30 秒后服务端替你掷骰（测试时把超时调到 1 秒）
 *   · 结算写进排行榜文件 /api/board
 *
 * 用 Node 自带的 WebSocket（Node >= 22），不额外装依赖。
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_DIR = resolve(ROOT, 'server')
// 每次挑一个空闲端口：上一轮残留的服务如果还占着固定端口，这一轮就会连到
// 「旧房间」上，出现各种灵异结果（重复记分 / 日志对不上）。别钉死端口。
let PORT = 0
let BASE = ''
let WS = ''
const DATA_DIR = resolve(SERVER_DIR, 'data-test')

let pass = 0
let fail = 0
const failures = []

function ok(name, detail) {
  pass++
  console.log(`✅ ${name}${detail ? `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
function bad(name, detail) {
  fail++
  failures.push(name)
  console.log(`❌ ${name}${detail ? `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------------------
// 起服务
// ---------------------------------------------------------------------------

async function waitHealth(ms = 45000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try {
      const res = await fetch(`${BASE}/healthz`)
      if (res.ok) return await res.json()
    } catch {
      /* 还没起来 */
    }
    await sleep(300)
  }
  throw new Error('服务没起来（45 秒超时）')
}

const BIN = resolve(tmpdir(), 'flightchess-net-check-server')

function build() {
  return new Promise((res, rej) => {
    const p = spawn('go', ['build', '-o', BIN, '.'], { cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (out += d))
    p.on('close', (code) => (code === 0 ? res() : rej(new Error(`go build 失败：${out}`))))
  })
}

function freePort() {
  return new Promise((res) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port
      srv.close(() => res(p))
    })
  })
}

let serverProc = null
function killServer() {
  if (serverProc) {
    try {
      serverProc.kill('SIGKILL')
    } catch {
      /* ignore */
    }
    serverProc = null
  }
}
process.on('exit', killServer)
process.on('SIGINT', () => {
  killServer()
  process.exit(130)
})

async function startServer() {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  await build()
  const child = spawn(BIN, ['-addr', `:${PORT}`, '-room-id', '0', '-data-dir', DATA_DIR, '-turn-timeout', '2', '-seat-grace', '2'], {
    cwd: SERVER_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  serverProc = child
  const log = []
  child.stdout.on('data', (d) => log.push(String(d)))
  child.stderr.on('data', (d) => log.push(String(d)))
  const health = await waitHealth()
  return { child, health, log }
}

// ---------------------------------------------------------------------------
// 客户端
// ---------------------------------------------------------------------------

class Client {
  constructor(nick) {
    this.nick = nick
    this.queue = []
    this.pending = []
    this.room = null
    this.game = null
    this.you = null
    this.errors = []
    this.events = []
    this.closed = false
  }

  connect() {
    return new Promise((res, rej) => {
      const url = `${WS}?dev=${encodeURIComponent(this.nick)}`
      this.ws = new WebSocket(url)
      const timer = setTimeout(() => rej(new Error(`${this.nick} 连不上`)), 8000)
      this.ws.addEventListener('open', () => {
        clearTimeout(timer)
        res(this)
      })
      this.ws.addEventListener('error', (e) => {
        clearTimeout(timer)
        rej(new Error(`${this.nick} 连接出错`))
      })
      this.ws.addEventListener('message', (ev) => this.onMessage(JSON.parse(ev.data)))
      this.ws.addEventListener('close', () => {
        this.closed = true
      })
    })
  }

  onMessage(msg) {
    if (msg.type === 'welcome') this.you = msg.you
    if (msg.type === 'room') this.room = msg.room
    if (msg.type === 'game') {
      this.game = msg.game
      this.turnLeft = msg.turnLeft
      this.sudden = msg.sudden
      if (Array.isArray(msg.events) && msg.events.length) this.events.push(...msg.events)
    }
    if (msg.type === 'error') this.errors.push(msg)
    this.queue.push(msg)
    this.pump()
  }

  /** 找出队列里第一条满足条件的消息交给等待者（没有等待者就留在队列里） */
  pump() {
    for (let i = 0; i < this.queue.length; i++) {
      for (let j = 0; j < this.pending.length; j++) {
        const p = this.pending[j]
        if (!p.pred(this.queue[i])) continue
        const msg = this.queue.splice(i, 1)[0]
        this.pending.splice(j, 1)
        clearTimeout(p.timer)
        p.resolve(msg)
        i = -1
        break
      }
    }
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj))
  }

  /** 等一条满足条件的消息（超时返回 null） */
  next(pred, ms = 5000) {
    for (let i = 0; i < this.queue.length; i++) {
      if (pred(this.queue[i])) return Promise.resolve(this.queue.splice(i, 1)[0])
    }
    return new Promise((resolve) => {
      const p = { pred, resolve, timer: null }
      p.timer = setTimeout(() => {
        this.pending = this.pending.filter((x) => x !== p)
        resolve(null)
      }, ms)
      this.pending.push(p)
    })
  }

  wait(type, ms = 5000) {
    return this.next((m) => m.type === type, ms)
  }

  /** 等房间状态满足条件 */
  async waitFor(fn, ms = 6000, label = '条件') {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (fn(this)) return true
      await sleep(60)
    }
    throw new Error(`${this.nick} 等不到：${label}`)
  }

  close() {
    try {
      this.ws.close()
    } catch {
      /* ignore */
    }
  }
}

function seatPlayer(room, nick) {
  return room.seats.find((s) => s.member && s.member.nick === nick)
}

// ---------------------------------------------------------------------------
// 打一局：谁轮到自己就掷骰 / 走子
// ---------------------------------------------------------------------------

/** 自动把当前这局打完。返回 { rolls, moves, over } */
async function autoPlay(clients, { maxSteps = 4000 } = {}) {
  let rolls = 0
  let moves = 0
  for (let i = 0; i < maxSteps; i++) {
    const watcher = clients.find((c) => c.game)
    if (!watcher) {
      await sleep(50)
      continue
    }
    const g = watcher.game
    if (g.over) return { rolls, moves, over: true }
    const turnNick = g.players[g.turn]?.name
    const me = clients.find((c) => c.you && c.you.nick === turnNick)
    if (!me) throw new Error(`找不到当前玩家 ${turnNick}`)
    if (g.phase === 'ROLL') {
      me.send({ type: 'roll' })
      rolls++
    } else if (g.phase === 'CHOOSE') {
      const pending = g.pending ?? []
      if (!pending.length) throw new Error('CHOOSE 状态却没有可动棋子')
      me.send({ type: 'move', pieceId: pending[0].pieceId })
      moves++
    } else {
      await sleep(40)
    }
    await sleep(30)
  }
  throw new Error(`打完 ${maxSteps} 步还没结束（可能死循环）`)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  console.log('=== 联机链路自检（M4.3a）===\n')
  PORT = process.env.NET_CHECK_PORT ? Number(process.env.NET_CHECK_PORT) : await freePort()
  BASE = `http://127.0.0.1:${PORT}`
  WS = `ws://127.0.0.1:${PORT}/ws`
  const server = await startServer()
  const { child } = server

  try {
    ok('Go 服务启动 + /healthz 可达', server.health)

    // 规则 bundle 必须是最新的（服务端跑的就是它）
    const bundle = resolve(SERVER_DIR, 'internal/rules/rules_bundle.js')
    ok('服务端规则 bundle 存在', `${(readFileSync(bundle).length / 1024).toFixed(1)} KB`)

    // ---- 两个客户端 ----
    const a = await new Client('小明').connect()
    const welcomeA = await a.wait('welcome')
    if (welcomeA?.you?.nick === '小明' && welcomeA.devMode === true) {
      ok('1 号客户端连上，拿到 dev 身份', welcomeA.you)
    } else bad('1 号客户端 welcome 不对', welcomeA)

    const b = await new Client('阿强').connect()
    await b.wait('welcome')
    await a.waitFor((c) => c.room && c.room.seats.filter((s) => s.member).length === 0, 4000, '空房间')
    ok('2 号客户端连上，两个人都还没上座', { seated: a.room.seated, spect: a.room.spectators.length })

    // ---- 上座（不连续座位：红 0 + 蓝 2）----
    a.send({ type: 'sit', seat: 0 })
    await a.waitFor((c) => seatPlayer(c.room, '小明'), 4000, '小明坐上红队')
    b.send({ type: 'sit', seat: 2 })
    await a.waitFor((c) => seatPlayer(c.room, '阿强'), 4000, '阿强坐上蓝队')
    const holes = a.room.seats.map((s) => !!s.member)
    if (holes.join() === 'true,false,true,false' && a.room.seated === 2) {
      ok('座位可以不连续（红 0 + 蓝 2，中间空着照样能开局）', { seats: a.room.seats.map((s) => s.member?.nick ?? null) })
    } else bad('非连续座位不生效', holes)

    // ---- 别人上座 / 下座，不该动我已经点好的准备 ----
    // 用户实测：A 上座并准备后，B 一上座，A 的准备被清掉了（sitLocked 里原来清全员准备）
    a.send({ type: 'ready', ready: true })
    await a.waitFor((c) => c.room.seats[0].ready, 3000, '小明准备')
    const spectator = await new Client('路人').connect()
    await spectator.wait('welcome')
    spectator.send({ type: 'sit', seat: 1 })
    await a.waitFor((c) => seatPlayer(c.room, '路人'), 4000, '路人上座')
    if (a.room.seats[0].ready) ok('别人上座不会清掉我已经点好的准备', { 小明ready: a.room.seats[0].ready })
    else bad('别人一上座就把我的准备清了', a.room.seats.map((s) => s.member?.nick + ':' + s.ready))
    spectator.send({ type: 'stand' })
    await a.waitFor((c) => !seatPlayer(c.room, '路人'), 4000, '路人下座')
    if (a.room.seats[0].ready) ok('别人下座也不会清掉我的准备', { 小明ready: a.room.seats[0].ready })
    else bad('别人一下座就把我的准备清了', a.room.seats.map((s) => s.member?.nick + ':' + s.ready))
    spectator.close()
    a.send({ type: 'ready', ready: false })
    await a.waitFor((c) => !c.room.seats[0].ready, 3000, '小明取消准备')

    // ---- 房主推导 ----
    if (a.room.host === 0) ok('房主 = 座位顺序第一个有人的人（红队小明）', { host: a.room.host })
    else bad('房主推导不对', a.room.host)

    // ---- 越权：非房主改配置 ----
    a.errors.length = 0
    b.errors.length = 0
    b.send({ type: 'config', piecesPerPlayer: 3, pawnStyle: 'animal' })
    const cfgErr = await b.wait('error', 2500)
    if (cfgErr?.code === 'not-host') ok('非房主改配置被拒', cfgErr)
    else bad('非房主改配置没被拒', cfgErr)

    // ---- 房主改配置（不清准备）----
    a.send({ type: 'ready', ready: true })
    await a.waitFor((c) => c.room.seats[0].ready, 3000, '小红准备')
    a.send({ type: 'config', piecesPerPlayer: 2 })
    await a.waitFor((c) => c.room.config.piecesPerPlayer === 2, 3000, '配置改成每人 2 枚')
    if (a.room.seats[0].ready) ok('房主改配置不清已准备状态（用户口径）', a.room.config)
    else bad('改配置把准备状态清了', a.room)

    // ---- 越权：没上座就准备 ----
    const looker = await new Client('小美').connect()
    await looker.wait('welcome')
    looker.send({ type: 'ready', ready: true })
    const notSeated = await looker.wait('error', 2500)
    if (notSeated?.code === 'not-seated') ok('没上座就点准备被拒（观战者）', notSeated)
    else bad('观战者准备没被拒', notSeated)

    // ---- 越权：人不够 / 没准备时点开始 ----
    a.send({ type: 'start' })
    const early = await a.wait('error', 2500)
    if (early?.code === 'cannot-start' && early.message.includes('准备')) {
      ok('还有人没准备好 → 开始被拒且说清是谁', early.message)
    } else bad('没准备齐就开始没被拒', early)

    // ---- 越权：观战者掷骰 ----
    b.send({ type: 'ready', ready: true })
    await a.waitFor((c) => c.room.canStart === true, 4000, '两个人都准备好了')
    looker.send({ type: 'roll' })
    const notPlaying = await looker.wait('error', 2500)
    if (notPlaying?.code === 'not-playing') ok('还没开局就掷骰被拒', notPlaying)
    else bad('开局前掷骰没被拒', notPlaying)

    // ---- 开局 ----
    a.send({ type: 'start' })
    const open = await a.waitFor((c) => c.game, 5000, '开局').then(() => a.game)
    if (open && open.playerCount === 2 && open.players[0].colorIndex === 0 && open.players[1].colorIndex === 2) {
      ok('开局成功：2 人局，颜色索引 [0,2]（引擎按 colorIndex 取位）', {
        players: open.players.map((p) => ({ name: p.name, colorIndex: p.colorIndex, pieces: p.pieces.length })),
      })
    } else bad('开局局面不对', open)

    if (open.players.every((p) => p.pieces.length === 2)) ok('每人 2 枚（房主改的配置生效）')
    else bad('每人枚数不对', open.players.map((p) => p.pieces.length))

    if (a.room?.phase === 'PLAYING') {
      const readyCleared = a.room.seats.every((s) => !s.ready)
      if (readyCleared) ok('开局后准备状态清零', { phase: a.room.phase })
      else bad('开局后准备没清', a.room.seats)
    }

    // ---- 越权：对局中下座 ----
    a.send({ type: 'stand' })
    const standErr = await a.wait('error', 2500)
    if (standErr?.code === 'playing') ok('对局中下座被拒（禁止把局弄散）', standErr)
    else bad('对局中下座没被拒', standErr)

    // ---- 越权：不是自己回合掷骰 ----
    const g0 = a.game
    const notTurn = [a, b].find((c) => c.you.nick !== g0.players[g0.turn].name)
    notTurn.errors.length = 0
    notTurn.send({ type: 'roll' })
    const turnErr = await notTurn.wait('error', 2500)
    if (turnErr?.code === 'not-your-turn') ok('不是自己回合掷骰被拒', turnErr)
    else bad('乱掷骰没被拒', turnErr)

    // ---- 观战者：能看到局面，但动不了 ----
    await looker.waitFor((c) => c.game, 4000, '观战者收到局面')
    looker.send({ type: 'move', pieceId: '0-0' })
    const specErr = await looker.wait('error', 2500)
    if (specErr?.code === 'not-player') ok('观战者能看到全部局面，但动不了棋子', specErr)
    else bad('观战者能动手', specErr)

    // ---- 托管：故意不点，等服务端替你掷 ----
    const before = JSON.stringify(a.game)
    await sleep(3000) // turn-timeout 设成 2 秒
    if (JSON.stringify(a.game) !== before) ok('托管生效：轮到的人不动，服务端自动处理（测试里超时设 2 秒）')
    else bad('托管没生效（3 秒后局面没变）')

    // ---- 一路打完 ----
    const started = Date.now()
    const result = await autoPlay([a, b], { maxSteps: 2000 })
    if (!result.over) bad('没能打到结算')
    const over = a.game
    if (over.over && over.ranking.length === 2) {
      ok(`整局打完：${result.rolls} 次掷骰 / ${result.moves} 次走子，名次 ${JSON.stringify(over.ranking)}`, {
        用时: `${((Date.now() - started) / 1000).toFixed(1)}s`,
      })
    } else bad('结算状态不对', over)

    // ---- 结算页：再来一局 / 返回观战席 ----
    await a.waitFor((c) => c.room?.phase === 'OVER', 4000, '房间进入结算态')
    const finishEvents = a.events.filter((e) => e.type === 'finish')
    const overEvents = a.events.filter((e) => e.type === 'over')
    if (finishEvents.length >= 1 && overEvents.length === 1) {
      ok('事件流里有 finish（到家拿名次）和 over（整局结束）', { finish: finishEvents.length, over: overEvents.length })
    } else bad('结算事件不全', { finishEvents, overEvents })

    // ---- 排行榜落盘 ----
    const board = await (await fetch(`${BASE}/api/board`)).json()
    const rows = board.players ?? []
    const hasBoth = ['小明', '阿强'].every((n) => rows.some((r) => r.name === n))
    const dist = rows.find((r) => r.name === '小明')?.by?.['2'] ?? []
    const sum = dist.reduce((x, y) => x + y, 0)
    if (hasBoth && sum === 1) {
      ok('结算写进排行榜文件（/api/board，结构与前端 localStorage 那份一致）', {
        玩家: rows.map((r) => r.name),
        '小明2人局': dist,
      })
    } else bad('排行榜没写对', { rows, sum })

    // ---- 再来一局 ----
    a.send({ type: 'again' })
    b.send({ type: 'again' })
    await a.waitFor((c) => c.room && c.room.readyCount === 2 && c.room.phase === 'IDLE', 4000, '两人回到房间并准备')
    ok('结算页「再来一局」= 回房间 + 原座位 + 自动准备', {
      phase: a.room.phase,
      seats: a.room.seats.map((s) => s.member?.nick ?? null),
      ready: a.room.readyCount,
    })

    // ---- 返回观战席 ----
    a.send({ type: 'spectate' })
    await a.waitFor((c) => c.room && !seatPlayer(c.room, '小明'), 4000, '小明下座')
    if (a.room.host === 2) ok('「返回观战席」= 下座回房间，房主自动交给下一位', { host: a.room.host })
    else bad('下座后房主没交接', a.room.host)

    // ---- 全员掉线：正在进行的那一局必须作废 ----
    // 踩过的坑：人走了 phase 还卡在 PLAYING，托管每 30 秒替「空座位」掷一次骰，
    // 房间从此开不了新局（新来的人上不了座，看到的是上一局的残局在自动播放）。
    a.send({ type: 'sit', seat: -1 })
    b.send({ type: 'sit', seat: -1 })
    await a.waitFor((c) => c.room && seatPlayer(c.room, '小明') && seatPlayer(c.room, '阿强'), 4000, '两人重新上座')
    a.send({ type: 'ready', ready: true })
    b.send({ type: 'ready', ready: true })
    await a.waitFor((c) => c.room && c.room.readyCount === 2, 4000, '两人重新准备')
    const hostNow = a.room.host === seatPlayer(a.room, '小明').index ? a : b
    const guestNow = hostNow === a ? b : a
    hostNow.send({ type: 'start' })
    await a.waitFor((c) => c.game && c.room.phase === 'PLAYING', 4000, '重新开局')

    // ---- 房主的「退出房间」= 结束这局回房间页（不是下座）----
    // 用户诉求：房主判断大家想重开 → 一按就回到房间页 → 重新配置再开局。
    // 踩过的坑：这个按钮原来发的是 stand，而对局中禁下座 → 点了只弹「对局中不能下座」。
    guestNow.send({ type: 'abort' })
    const noHost = await guestNow.wait('error', 3000)
    if (noHost?.code === 'not-host') ok('非房主点「退出房间」被拒（只有房主能结束这局）', noHost.message)
    else bad('非房主也能结束这局', noHost)

    hostNow.send({ type: 'abort' })
    const aborted = await hostNow.wait('error', 5000)
    await a.waitFor((c) => c.room && c.room.phase === 'IDLE', 5000, '房主结束后回待开局')
    if (aborted?.code === 'game-aborted') ok('房主结束这局 → 广播 game-aborted（前端据此回房间页）', aborted.message)
    else bad('房主结束后没广播 game-aborted', aborted)
    if (a.room.phase === 'IDLE') ok('房主结束这局 → 房间回到待开局', a.room.phase)
    else bad('房主结束后房间没回待开局', a.room.phase)
    const keptSeats = a.room.seats.map((x) => x.member?.nick ?? null)
    if (keptSeats.filter(Boolean).length === 2) ok('结束这局保留座位（大家回来重新准备就能再开）', keptSeats)
    else bad('结束这局把座位也清了', keptSeats)
    if (a.room.readyCount === 0) ok('结束这局清掉全员准备（要重新确认）', a.room.readyCount)
    else bad('准备状态没清', a.room.readyCount)
    if (/房主结束了这局/.test(server.log.join(''))) ok('服务端日志写明「房主结束了这局」')
    else bad('服务端日志没有房主结束记录')

    // 结束之后必须还能再开一局（这是这个键存在的意义）
    a.send({ type: 'ready', ready: true })
    b.send({ type: 'ready', ready: true })
    await a.waitFor((c) => c.room && c.room.readyCount === 2, 4000, '结束后两人重新准备')
    hostNow.send({ type: 'start' })
    await a.waitFor((c) => c.game && c.room.phase === 'PLAYING', 5000, '结束后重新开局')
    ok('房主结束这局之后还能立刻重新开局', { phase: a.room.phase })

    a.close()
    b.close()
    await sleep(1600) // Tick 每 500ms 一轮，全员掉线第一轮就判定
    const judge = new Client('裁判')
    await judge.connect()
    await judge.wait('welcome')
    await judge.waitFor((c) => c.room, 4000, '裁判拿到房间')
    if (judge.room.phase === 'IDLE') {
      ok('全员掉线后这局作废、房间回到待开局（不会卡死在 PLAYING）', {
        phase: judge.room.phase,
        seated: judge.room.seated,
      })
    } else bad(`全员掉线后房间还卡在 ${judge.room.phase}`, judge.room)
    if (/作废/.test(server.log.join(''))) ok('服务端日志写明「这局作废」')
    else bad('服务端日志没有作废记录')
    judge.close()

    // ---- 服务端日志：托管 / 掷骰都留了痕 ----
    const serverLog = server.log.join('')
    if (/托管：/.test(serverLog)) ok('服务端日志记录了托管动作（排障用）')
    else bad('服务端日志里没有托管记录')

    looker.close()
    a.close()
    b.close()
  } finally {
    killServer()
    await sleep(200)
  }

  console.log(`\n=== ${pass} 通过 / ${fail} 失败 ===`)
  // 把服务端日志留在文件里，出问题直接翻
  if (fail) {
    writeFileSync('/tmp/flightchess-net-check.log', server.log.join(''))
    console.log('失败项：' + failures.join('、'))
    console.log('服务端日志：/tmp/flightchess-net-check.log')
    process.exit(1)
  }
}

main().catch((e) => {
  console.error('\n💥 自检异常：', e)
  process.exit(1)
})
