#!/usr/bin/env node
/**
 * 联机界面自检（M4.4）：**两个真浏览器页面** + 一个真 Go 服务端，隔着真 WebSocket 打完一局。
 *
 *   node tools/net-ui-check.mjs
 *
 * 和 net-check 的区别：net-check 用 Node 直接说协议（测服务端对不对），
 * 这个用的是 index.html 真页面（测「前端接没接上」，包括 DOM、按钮状态、断线重连）。
 *
 * 覆盖：
 *   · 两个页面各用 ?dev=昵称 当假身份，各自连上来
 *   · 点座位卡上座（红 0 + 蓝 2，座位可以不连续）、准备、房主改配置（不清别人准备）
 *   · 房主开局 —— 两边都切到同一个棋盘
 *   · 非当前回合的人「掷骰子」是灰的（不会点了没反应）
 *   · 对局中把一个页面的 socket 掐掉 → 自动重连 → 座位和棋盘都还在
 *   · 打到结算 → 服务端 board.json 记了一条
 *   · 「再来一局」/「返回观战席」两条出口
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withPage, sleep } from './cdp.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_DIR = resolve(ROOT, 'server')
const DATA_DIR = resolve(SERVER_DIR, 'data-test-ui')
const BIN = resolve(tmpdir(), 'flightchess-net-ui-server')

let pass = 0
let fail = 0
const failures = []
const logEl = []

function ok(name, detail) {
  pass++
  console.log(`✅ ${name}${detail !== undefined ? `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
function bad(name, detail) {
  fail++
  failures.push(name)
  console.log(`❌ ${name}${detail !== undefined ? `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
function check(name, cond, detail) {
  cond ? ok(name, detail) : bad(name, detail)
}
const J = (v) => JSON.stringify(v)

// ---------------------------------------------------------------------------
// 起服务
// ---------------------------------------------------------------------------

function freePort() {
  return new Promise((res) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port
      srv.close(() => res(p))
    })
  })
}

function build() {
  return new Promise((res, rej) => {
    const p = spawn('go', ['build', '-o', BIN, '.'], { cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (out += d))
    p.on('close', (code) => (code === 0 ? res() : rej(new Error(`go build 失败：${out}`))))
  })
}

let serverProc = null
function killServer() {
  if (serverProc) {
    try {
      serverProc.kill('SIGKILL')
    } catch {}
    serverProc = null
  }
}
process.on('exit', killServer)
process.on('SIGINT', () => {
  killServer()
  process.exit(130)
})

async function waitHealth(base, ms = 40000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try {
      const res = await fetch(`${base}/healthz`)
      if (res.ok) return await res.json()
    } catch {}
    await sleep(300)
  }
  throw new Error('服务没起来')
}

// ---------------------------------------------------------------------------
// 页面小工具
// ---------------------------------------------------------------------------

/** 两个角色共用的「有谁挂了就一起收工」开关 */
const shared = { fail: null }

/** 轮询直到页面里的表达式为真（返回它的值），超时抛错 */
async function waitFor(page, expr, label, ms = 30000) {
  const until = Date.now() + ms
  let last
  while (Date.now() < until) {
    if (shared.fail) throw new Error(`另一个页面先挂了：${shared.fail}`)
    try {
      last = await page.evaluate(expr)
      if (last) return last
    } catch (e) {
      last = `err: ${e.message}`
    }
    await sleep(120)
  }
  const err = new Error(`等「${label}」超时（${Math.round(ms / 1000)} 秒）。最后看到：${J(last)}`)
  shared.fail = shared.fail || err.message
  throw err
}

/** 包一层：角色挂了就登记到 shared.fail，让另一边别傻等 */
function guard(fn) {
  return async (...args) => {
    try {
      await fn(...args)
    } catch (e) {
      shared.fail = shared.fail || e.message
      if (e.message.includes('另一个页面先挂了') || !process.env.NET_UI_QUIET) {
        console.log(`  ⚠ ${e.message}`)
      }
      throw e
    }
  }
}

const bootOf = (page) =>
  page.evaluate(`(() => {
    const f = window.__flight
    if (!f) return null
    return {
      mode: f.mode,
      net: f.netStatus(),
      hasGame: !!f.app.game,
      roomId: f.roomId(),
      me: f.me && f.me.userId,
    }
  })()`)

const roomOf = (page) =>
  page.evaluate(`(() => {
    const r = window.__flight.room()
    return {
      phase: r.phase,
      seats: r.seats.map((s) => (s ? { userId: s.userId, name: s.name, ready: !!s.ready } : null)),
      spect: r.spectators.map((s) => s.userId),
      config: { ...r.config },
    }
  })()`)

/** 页面上看到的座位卡文字（真的从 DOM 读，验证渲染而不是验证内存） */
const seatsDomOf = (page) =>
  page.evaluate(`(() => {
    const root = document.getElementById('room')
    return [...root.querySelectorAll('.seat')].map((el) => ({
      empty: el.classList.contains('empty'),
      mine: el.classList.contains('mine'),
      crown: !!el.querySelector('.seat-crown'),
      name: (el.querySelector('.seat-name')?.textContent || '').trim(),
      state: (el.querySelector('.seat-state')?.textContent || '').trim(),
    }))
  })()`)

const stateOf = (page) => page.evaluate(`window.__flight.state()`)

/** 走一步（联机版）：轮到我就掷骰 / 选子，不是我就干等着 */
const stepOf = (page) =>
  page.evaluate(`(() => {
    const f = window.__flight
    const s = f.state()
    if (!s) return 'no-game'
    if (s.over) return 'over'
    if (s.busy) return 'busy'
    const me = f.app.myIndex
    if (me < 0) return 'spectator'
    if (s.turn !== me) return 'wait'
    if (s.phase === 'ROLL') { f.roll(); return 'roll' }
    if (s.phase === 'CHOOSE') {
      if (!s.pending.length) return 'wait'
      f.pick(s.pending[0])
      return 'move'
    }
    return 'idle'
  })()`)

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  await build()
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(BIN, ['-addr', `:${port}`, '-room-id', '0', '-data-dir', DATA_DIR, '-turn-timeout', '120', '-seat-grace', '30'], {
    cwd: SERVER_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  serverProc = child
  child.stdout.on('data', (d) => logEl.push(String(d)))
  child.stderr.on('data', (d) => logEl.push(String(d)))
  await waitHealth(base)

  const urlA = `${base}/?online=1&dev=${encodeURIComponent('小明')}`
  const urlB = `${base}/?online=1&dev=${encodeURIComponent('阿强')}`
  const portA = await freePort()
  const portB = await freePort()

  // 两个页面并行跑（各自一个无头浏览器 + 各自的 dev 身份）
  await Promise.all([
    withPage(guard((pa) => roleHost(pa, shared)), { port: portA, url: urlA, profileDir: '/tmp/fc-netui-a', webgl: true, width: 900, height: 800 }),
    withPage(guard((pb) => roleGuest(pb, shared)), { port: portB, url: urlB, profileDir: '/tmp/fc-netui-b', webgl: true, width: 900, height: 800 }),
  ])

  // 服务端榜单：整局打完应该正好记一条
  const board = await (await fetch(`${base}/api/board`)).json()
  const rows = board.players || []
  const gamesOf = (r) => Object.values(r.by || {}).reduce((n, arr) => n + (Array.isArray(arr) ? arr.reduce((a, b) => a + (b || 0), 0) : 0), 0)
  check(
    '服务端排行榜记下了这一局（/api/board 里两个人各有记录）',
    rows.length === 2 && rows.every((r) => gamesOf(r) === 1),
    rows.map((r) => `${r.name}/${r.avatar}/${gamesOf(r)}局`),
  )
  check('排行榜里存的是真实昵称和头像（不是前端那套占位假档案）', rows.every((r) => /^(小明|阿强)$/.test(r.name) && r.avatar))

  killServer()
  await sleep(200)

  // 收尾
  console.log('')
  if (fail) {
    console.log(`=== ${pass} 通过 / ${fail} 失败 ===`)
    for (const f of failures) console.log(`  ❌ ${f}`)
    const l = logEl.join('')
    if (l.trim()) {
      console.log('\n--- 服务端日志（末尾 40 行）---')
      console.log(l.split('\n').slice(-40).join('\n'))
    }
    process.exitCode = 1
  } else {
    console.log(`=== ${pass} 通过 / 0 失败 ===`)
  }
}

/** 房主（小明，坐红队 0 号位）：上座 → 等客人 → 准备 → 改配置 → 开局 → 打 */
async function roleHost(pa, shared) {
  // ---------- 1 进房 ----------
  const boot = await waitFor(pa, `(() => { const f = window.__flight; return f && f.netStatus() === 'open' ? f.mode : null })()`, '房主连上服务端')
  check('房主页面进的是联机模式（?online=1），并连上了服务端', boot === 'online', { mode: boot })
  check('连接成功时页面不显示「重连中」徽标', !(await pa.evaluate(`document.getElementById('net-badge').classList.contains('show')`)))

  const room0 = await roomOf(pa)
  check('进房默认在观战席（4 个座位全空，没有房主）', room0.seats.every((s) => !s) && room0.phase === 'IDLE', { phase: room0.phase })

  // ---------- 2 点红队上座 ----------
  await pa.evaluate(`document.querySelector('.seat[data-seat="0"]').click()`)
  const seated = await waitFor(pa, `(() => { const r = window.__flight.room(); return r.seats[0] ? r.seats[0].userId : null })()`, '红队上座')
  check('点红队座位卡 → 真的向服务端发了上座，红队变成自己', /dev:/.test(seated), { userId: seated })

  const dom1 = await seatsDomOf(pa)
  check('座位卡显示「你」+ 红队戴 👑（座位顺序第一个有人的人就是房主）', dom1[0].mine && dom1[0].crown && !dom1[2].crown, { name: dom1[0].name, crown: dom1[0].crown })
  check('上座后从观战席消失', !(await roomOf(pa)).spect.includes(seated))

  // ---------- 3 等客人坐蓝队（座位可以不连续） ----------
  const bSeat = await waitFor(pa, `(() => { const r = window.__flight.room(); return r.seats[2] ? r.seats[2].name : null })()`, '客人坐进蓝队')
  check('另一个人坐在蓝队（2 号座，跳着坐）→ 房主这页立刻看到他的名字（服务端广播回来了）', bSeat === '阿强', { name: bSeat })

  const dom2 = await seatsDomOf(pa)
  check('房主视角：配置区在（每人几枚 / 棋子主题 / 开始游戏），客人座位显示「没准备」', dom2[2].state === '没准备' && (await pa.evaluate(`!!document.getElementById('room-pieces')`)))

  // ---------- 4 准备 ----------
  await pa.evaluate(`document.getElementById('room-ready').click()`)
  await waitFor(pa, `window.__flight.room().seats[0].ready === true`, '房主自己点准备')
  const hint1 = await pa.evaluate(`document.getElementById('room-start').disabled`)
  check('只有房主准备了 → 「开始游戏」还是灰的（1 人不够 + 有人没准备）', hint1 === true)
  check('提示说清楚是谁没准备好', (await pa.evaluate(`document.querySelector('.room-hint').textContent`)).includes('阿强'))

  // 等客人也准备
  await waitFor(pa, `window.__flight.room().seats[2].ready === true`, '客人也准备', 20000)
  const startOn = await pa.evaluate(`!document.getElementById('room-start').disabled`)
  check('两个人都准备好 → 「开始游戏」可点', startOn === true)

  // ---------- 5 房主改配置（不清别人准备） ----------
  await pa.evaluate(`document.querySelector('#room-pieces button[data-v="2"]').click()`)
  const cfg = await waitFor(pa, `(() => { const c = window.__flight.room().config; return c.piecesPerPlayer === 2 ? c : null })()`, '配置改成每人 2 枚')
  check('房主点「2 枚」→ 服务端接受了配置', cfg.piecesPerPlayer === 2, cfg)
  const rReady = await roomOf(pa)
  const rSeated = rReady.seats.filter(Boolean)
  check(
    '按口径：改配置**不清**别人的准备状态（两个在座的人都还准备着）',
    rSeated.length === 2 && rSeated.every((s) => s.ready),
    rSeated.map((s) => `${s.name}:${s.ready}`),
  )
  shared.piecesPerPlayer = 2

  // ---------- 6 开局 ----------
  await pa.evaluate(`document.getElementById('room-start').click()`)
  await waitFor(pa, `(() => { const g = window.__flight.app.game; return g && g.players.length === 2 ? true : null })()`, '房主这边棋盘出来')
  await pa.evaluate(`window.__flight.setFast(true)`)

  const st = await stateOf(pa)
  check('开局：棋盘上 2 个人（红 + 蓝，颜色 0 和 2，不是 0 和 1）', st.players.length === 2, { players: st.players.length })
  const colors = await pa.evaluate(`window.__flight.app.game.players.map((p) => p.colorIndex)`)
  check('颜色索引是 [0, 2]（座位不连续也照常开局）', J(colors) === '[0,2]', colors)
  const onBoard = await pa.evaluate(`window.__flight.app.game.players.reduce((n, p) => n + p.pieces.length, 0)`)
  check('房主选的「每人 2 枚」带进了对局（2 人 × 2 枚 = 4 枚）', onBoard === 4, { pieces: onBoard })
  check('房主开局后房间页收起、对局面板出现', (await pa.evaluate(`document.getElementById('room').classList.contains('hidden') && !document.getElementById('turn-panel').classList.contains('hidden')`)) === true)

  // 房主在对局中打开设置：能看到「退出房间」（之前只在点开始那一瞬间设过一次，对局中重连就没按钮了）
  const quitShown = await pa.evaluate(`(() => {
    document.getElementById('btn-settings').click()
    const el = document.getElementById('set-quit')
    const shown = !!el && !el.classList.contains('hidden')
    document.getElementById('set-close').click()
    return shown
  })()`)
  check('房主在对局中打开设置能看到「退出房间」', quitShown === true)
  shared.hostGameId = await pa.evaluate(`window.__flight.app.game.gameId ?? null`)

  // ---------- 7 打完整局 ----------
  let sawGray = false
  let sawMineOn = false
  let waitLabel = null // 不是我的回合时按钮上写的「等 阿强」
  let countdown = null // 回合面板上的托管倒计时
  let tick = 0
  const t0 = Date.now()
  for (;;) {
    if (shared.fail) throw new Error(shared.fail)
    if (Date.now() - t0 > 120000) throw new Error('房主这边 2 分钟没打完')
    const mine = await pa.evaluate(`(() => { const f = window.__flight; const s = f.state(); if (!s) return null; return { turn: s.turn, my: f.app.myIndex, disabled: document.getElementById('btn-roll').disabled, label: document.getElementById('btn-roll').textContent, cd: document.getElementById('turn-net').textContent } })()`)
    if (!mine) throw new Error('房主这边棋盘没了')
    if (mine.turn === mine.my) {
      if (mine.disabled === false) sawMineOn = true
      if (mine.disabled === true) sawGray = true
    } else if (mine.disabled === true) {
      sawGray = true
      if (!waitLabel && /^等/.test(mine.label || '')) waitLabel = mine.label
    }
    if (!countdown && /\d+\s*秒/.test(mine.cd || '')) countdown = mine.cd
    tick++
    const r = await stepOf(pa)
    if (r === 'over') break
    if (r === 'no-game') throw new Error('房主这边棋盘没了')
    await sleep(80)
  }
  check('轮到我时「掷骰子」可点，不是我的回合时是灰的（不会点了没反应）', sawMineOn && sawGray, { sawMineOn, sawGray })
  check('不是我的回合时按钮上直接写「等 阿强」（用户不会以为能替别人掷骰）', !!waitLabel, { waitLabel })
  check('回合面板显示托管倒计时（「剩 N 秒」，每个玩家的页面都看得到）', !!countdown, { countdown })

  // 每队信息条：联机时是真昵称 + 真头像，进度跟着服务端局面走
  const teams = await pa.evaluate(`(() => {
    const p = document.getElementById('team-panel')
    const rows = [...p.querySelectorAll('.team-row')]
    return {
      hidden: p.classList.contains('hidden'),
      count: rows.length,
      names: rows.map((r) => r.querySelector('.team-name')?.textContent ?? ''),
      progs: rows.map((r) => r.querySelector('.team-prog')?.textContent ?? ''),
      hasImg: rows.map((r) => !!r.querySelector('.team-face img')),
      // 头像必须走 /api/avatar 代理（跨域裸链会污染画布）
      imgSrc: rows.map((r) => r.querySelector('.team-face img')?.getAttribute('src') ?? ''),
      onCount: rows.filter((r) => r.classList.contains('on')).length,
    }
  })()`)
  check('联机：每队信息条显示**真昵称**（不是「红队/黄队」占位名）', JSON.stringify(teams.names) === JSON.stringify(['小明', '阿强']), teams.names)
  check('联机：2 人局只有 2 条，且同一时刻只有一条是高亮', teams.count === 2 && teams.onCount <= 1, { count: teams.count, on: teams.onCount })
  check('联机：进度跟着局面走（打完一局每队都到家 N 枚 / 共 2 枚）', teams.progs.every((x) => /^\d+\/2$/.test(x)) && teams.progs.some((x) => x !== '0/2'), teams.progs)
  // 注意：这段自检用的是 ?dev= 假身份，头像是 emoji，走不到「真头像」分支；
  // 这里只保证「真要显示图片时一定是 /api/avatar 代理」（跨域裸链会污染画布，取色断言全废）
  check(
    '联机：显示图片头像时一定走 /api/avatar 代理（裸链会让画布被污染）',
    teams.imgSrc.every((v) => !v || v.startsWith('/api/avatar?')) &&
      teams.imgSrc.every((v, i) => !!v === teams.hasImg[i]),
    { dev假身份是emoji: teams.hasImg.every((v) => v === false), src: teams.imgSrc },
  )

  const fin = await stateOf(pa)
  check('房主这边打到结束（game.over）', fin.over === true, { over: fin.over, ranking: fin.ranking })
  const resOpen = await waitFor(pa, `document.getElementById('result').classList.contains('hidden') ? null : true`, '房主结算页出现')
  check('结算页自己弹出来（服务端推 over 事件驱动）', resOpen === true)
  check('结算页两个出口还是「再来一局 / 返回观战席」', (await pa.evaluate(`document.getElementById('btn-again').textContent + '/' + document.getElementById('btn-result-home').textContent`)) === '再来一局/返回观战席')

  // 等客人那边也看到结束（它可能比我慢一点点）
  await sleep(1500)
  shared.hostOver = true

  // ---------- 8 再来一局 ----------
  await pa.evaluate(`document.getElementById('btn-again').click()`)
  const back = await waitFor(pa, `(() => { const f = window.__flight; const r = f.room(); return r.phase === 'IDLE' && !document.getElementById('room').classList.contains('hidden') ? true : null })()`, '「再来一局」回房间页')
  check('点「再来一局」→ 回到房间页（同一房间、座位还在）', back === true && (await roomOf(pa)).seats[0]?.userId === seated)
  const r2 = await roomOf(pa)
  check('回来之后：点「再来一局」的人自动准备，另一个人被清空（得重新确认阵容）', r2.seats[0]?.ready === true && r2.seats[2]?.ready === false, r2.seats.map((s) => `${s?.name}:${s?.ready}`))
  shared.againDone = true

  const errs = pa.errors.filter((e) => !/favicon|DevTools/i.test(e))
  check('房主页面整页没有 JS 报错', errs.length === 0, errs.slice(0, 3))
}

/** 客人（阿强，坐蓝队 2 号位）：等房主上座 → 上座 → 准备 → 开局 → 中途掉线重连 → 打完 */
async function roleGuest(pb, shared) {
  const boot = await waitFor(pb, `(() => { const f = window.__flight; return f && f.netStatus() === 'open' ? f.mode : null })()`, '客人连上服务端')
  check('客人页面也进了联机模式并连上服务端', boot === 'online', { mode: boot })

  // 等房主先坐红队（这样 👑 落在红队，客人不会有配置区）
  await waitFor(pb, `(() => window.__flight.room().seats[0] ? true : null)()`, '房主先上座', 20000)
  const domBefore = await seatsDomOf(pb)
  check('客人这页看到红队已经有人、并且 👑 在红队（房主可推导，不靠服务端单独记）', domBefore[0].crown === true && !domBefore[0].mine, { name: domBefore[0].name })

  await pb.evaluate(`document.querySelector('.seat[data-seat="2"]').click()`)
  await waitFor(pb, `(() => window.__flight.room().seats[2] ? true : null)()`, '客人坐进蓝队')
  const domMine = await seatsDomOf(pb)
  check('客人坐蓝队后：蓝队卡显示「你」，👑 仍在红队（不抢房主）', domMine[2].mine && domMine[0].crown && !domMine[2].crown)
  check('客人视角没有房主配置区（开始游戏是房主的事）', (await pb.evaluate(`document.getElementById('room-pieces') === null && document.getElementById('room-start') === null`)) === true)
  check('客人能看到「红队是房主，他点开始游戏后就开局」', (await pb.evaluate(`document.querySelector('.room-hint').textContent`)).includes('房主'))

  // ---------- 断线重连（上座之后、开局之前） ----------
  await pb.evaluate(`window.__flight.net().dropForTest()`)
  await sleep(200)
  const reconnected = await waitFor(pb, `window.__flight.netStatus() === 'open' ? true : null`, '断线后自动重连', 15000)
  check('把 socket 掐掉 → 自动重连成功（不用刷新页面）', reconnected === true)
  const afterDrop = await roomOf(pb)
  check('重连回来后座位还在（服务端按 userId 认出是同一个人，没被踢到观战席）', afterDrop.seats[2]?.name === '阿强', { name: afterDrop.seats[2]?.name })

  // ---------- 准备 ----------
  await waitFor(pb, `!!document.getElementById('room-ready')`, '准备按钮出现')
  await pb.evaluate(`document.getElementById('room-ready').click()`)
  await waitFor(pb, `window.__flight.room().seats[2].ready === true`, '客人点准备')
  const domReady = await seatsDomOf(pb)
  check('准备后客人自己的卡显示「已准备 ✅」，房主那张也跟着变（两边看到的是同一份状态）', domReady[2].state.includes('已准备'), domReady.map((d) => d.state))

  // 房主改了配置，客人这页应该跟着变（同一个房间状态）
  await waitFor(pb, `window.__flight.room().config.piecesPerPlayer === 2 ? true : null`, '看到房主改的配置', 20000)
  check('房主改「每人 2 枚」，客人这页自动跟着变（推送到位）', (await roomOf(pb)).config.piecesPerPlayer === 2)
  const gReady = await roomOf(pb)
  // 房主可能已经点了开始（开局会清准备），所以这里只验证「配置变了、我还在座上」
  check('房主改配置后客人仍坐在自己座位上（没被挤掉）', gReady.seats[2]?.name === '阿强', gReady.seats.filter(Boolean).map((s) => s.name))

  // ---------- 开局 ----------
  await waitFor(pb, `(() => { const g = window.__flight.app.game; return g && g.players.length === 2 ? true : null })()`, '客人这边棋盘出来', 25000)
  await pb.evaluate(`window.__flight.setFast(true)`)
  const g = await pb.evaluate(`window.__flight.app.game.players.map((p) => ({ name: p.name, color: p.colorIndex, pieces: p.pieces.map((pc) => pc.rel) }))`)
  check('客人这边也是同一局：2 个人、颜色 [0, 2]、每人 2 枚', g.length === 2 && J(g.map((p) => p.color)) === '[0,2]' && g.every((p) => p.pieces.length === 2), g.map((p) => `${p.name}/${p.color}/${p.pieces.length}`))
  check('客人认得出自己是对局里的哪一个（myIndex 对得上蓝队）', (await pb.evaluate(`window.__flight.app.myIndex`)) === 1)

  // ---------- 对局中掉线重连 ----------
  await sleep(600)
  const beforeDrop = await stateOf(pb)
  await pb.evaluate(`window.__flight.net().dropForTest()`)
  await sleep(250)
  await waitFor(pb, `window.__flight.netStatus() === 'open' ? true : null`, '对局中掉线后自动重连', 15000)
  await sleep(600)
  const afterRec = await stateOf(pb)
  check('对局中掉线重连：服务端补发了当前局面（棋盘不是空的）', !!afterRec && afterRec.players.length === 2, { turn: afterRec?.turn })
  check('重连后我还在对局里（没变成观战）', (await pb.evaluate(`window.__flight.app.myIndex`)) === 1)
  // rel：null = 还在机库（起点之前），0 = 起飞台，1..55 主环/冲刺道，56 = 终点
  const rels = (s) => s.players.map((p) => p.pieces.map((r) => (r === null || r === undefined ? -1 : r)))
  const before = beforeDrop ? rels(beforeDrop) : []
  const after = afterRec ? rels(afterRec) : []
  // 不倒退 = 没有哪枚棋子的刻度变小（重连不该把棋子退回机库）
  const regressed = before.some((row, i) => row.some((v, j) => (after[i]?.[j] ?? -1) < v))
  check('重连不算「重开」：没有棋子被退回机库（局面只进不退）', !!afterRec && !regressed, { before: JSON.stringify(before), after: JSON.stringify(after) })

  // ---------- 打完 ----------
  const t0 = Date.now()
  for (;;) {
    if (shared.fail) throw new Error(shared.fail)
    if (Date.now() - t0 > 120000) throw new Error('客人这边 2 分钟没打完')
    const r = await stepOf(pb)
    if (r === 'over') break
    if (r === 'no-game') throw new Error('客人这边棋盘没了')
    await sleep(80)
  }
  const fin = await stateOf(pb)
  check('客人这边也打到结束，名次和服务端一致（有 ranking）', fin.over === true && fin.ranking.length === 2, { ranking: fin.ranking })
  await waitFor(pb, `document.getElementById('result').classList.contains('hidden') ? null : true`, '客人结算页出现')
  check('客人这边也自动弹出结算页', true)

  // ---------- 等房主点「再来一局」 ----------
  await waitFor(pb, `(() => window.__flight.room().phase === 'IDLE' && !document.getElementById('room').classList.contains('hidden') ? true : null)()`, '房主点了再来一局 → 客人也回房间页', 25000)
  check('房主点「再来一局」→ 客人这页也自动回到房间页（房间状态广播到所有人）', true)
  check('回到房间后客人仍在蓝队、但准备已清空', (await roomOf(pb)).seats[2]?.ready === false)

  // ---------- 返回观战席 ----------
  await pb.evaluate(`document.querySelector('.seat-btn[data-act="leave"]').click()`)
  await waitFor(pb, `window.__flight.room().seats[2] === null ? true : null`, '客人下座')
  const spect = await roomOf(pb)
  check('客人点「下座」→ 座位空出来、自己回到观战席', spect.seats[2] === null && spect.spect.some((u) => /dev:/.test(u)), { spect: spect.spect })
  const domEnd = await seatsDomOf(pb)
  check('观战席上出现自己、座位卡提示「点一下上座」', domEnd[2].empty === true && (await pb.evaluate(`document.querySelector('.room-spect-me') !== null`)) === true)

  const errs = pb.errors.filter((e) => !/favicon|DevTools/i.test(e))
  check('客人页面整页没有 JS 报错', errs.length === 0, errs.slice(0, 3))
}

main().catch((e) => {
  console.error('❌ 联机界面自检崩了：', e.message)
  const l = logEl.join('')
  if (l.trim()) console.log('\n--- 服务端日志 ---\n' + l.split('\n').slice(-30).join('\n'))
  process.exitCode = 1
})
