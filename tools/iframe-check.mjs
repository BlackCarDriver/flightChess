/**
 * 真机路径自检：**聊天室页面里用 iframe 嵌游戏**。
 *
 * 为什么单独一段：用户真实入口是 `https://101.132.143.148/room?id=20000`，
 * 游戏页被嵌成 iframe，地址上**没有任何参数**，身份要先向聊天室外壳要令牌（最多等 3 秒）。
 * 这条路上 `net` 是**晚到的** —— 曾经 `createGameApp({ net })` 在创建时把
 * `isNet` 定死成布尔值，于是前端以为自己在单机：骰子随便点都能动（本地算一局），
 * 回合面板也不显示「轮到你 / 等对方 · N 秒」。
 * 而所有别的自检都走 `?online=1&dev=`（net 同步创建），照不出这个坑。
 *
 * 这里就照真机来：外层页面 + iframe（地址不带参数）→ 等外壳超时 → 后到的 net 必须生效。
 */
import { spawn } from 'node:child_process'
import { writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { withPage, sleep } from './cdp.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const PROBE = ROOT + '_iframe-probe.html'

let pass = 0
let fail = 0
const failures = []
function ok(name, detail) {
  pass++
  console.log(`✅ ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
}
function bad(name, detail) {
  fail++
  failures.push(name)
  console.log(`❌ ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
}

function freePort() {
  return new Promise((res) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => res(p))
    })
  })
}

// 跟聊天室一样的结构：外层页 + iframe，iframe 的地址不带任何参数
const PROBE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>聊天室（模拟）</title>
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style></head>
<body><iframe id="f" src="/"></iframe></body></html>
`

/** 一个最小的 Node 侧对手（跟 net-check 里那个同类） */
class Peer {
  constructor(nick, wsBase) {
    this.nick = nick
    this.wsBase = wsBase
    this.room = null
    this.game = null
    this.q = []
  }
  connect() {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(`${this.wsBase}/ws?dev=${encodeURIComponent(this.nick)}`)
      const t = setTimeout(() => rej(new Error(`${this.nick} 连不上`)), 8000)
      this.ws.addEventListener('open', () => {
        clearTimeout(t)
        res(this)
      })
      this.ws.addEventListener('message', (e) => {
        const m = JSON.parse(e.data)
        if (m.type === 'room') this.room = m.room
        if (m.type === 'game') this.game = m.game
        this.q.push(m)
      })
    })
  }
  send(o) {
    this.ws.send(JSON.stringify(o))
  }
  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

async function main() {
  const port = await freePort()
  const BIN = `/tmp/fc-iframe-check-${process.pid}`
  const dataDir = `/tmp/fc-iframe-data-${process.pid}`

  console.log('=== 真机路径自检（iframe 内嵌 + 晚到的 net）===')
  try {
    const build = spawn('go', ['build', '-o', BIN, '.'], { cwd: ROOT + 'server', stdio: 'inherit' })
    await new Promise((res, rej) => build.on('exit', (c) => (c === 0 ? res() : rej(new Error('go build 失败')))))
    ok('服务端编译通过')

    writeFileSync(PROBE, PROBE_HTML, 'utf-8')
    const server = spawn(BIN, ['-addr', `:${port}`, '-web', '..', '-room-id', '0', '-data-dir', dataDir], {
      cwd: ROOT + 'server',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const serverLog = []
    server.stdout.on('data', (b) => serverLog.push(String(b)))
    server.stderr.on('data', (b) => serverLog.push(String(b)))
    const killServer = () => {
      try {
        server.kill('SIGKILL')
      } catch {}
    }

    // 等端口真的通了
    let up = false
    for (let i = 0; i < 80; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/healthz`)
        if (r.ok) {
          up = true
          break
        }
      } catch {}
      await sleep(120)
    }
    if (!up) throw new Error('服务端没起来')
    ok('服务端起来了（-room-id 0 = 不接聊天室，只跑页面 + WebSocket）')

    const peer = new Peer('阿强', `ws://127.0.0.1:${port}`)
    await peer.connect()

    await withPage(
      async ({ evaluate }) => {
        const inFrame = (body) =>
          evaluate(
            `(() => {
               const w = document.getElementById('f').contentWindow
               return (function () { ${body} })()
             })()`,
            { awaitPromise: true },
          )

        // 等外壳超时（3 秒）+ 建连
        await sleep(7000)

        const env = await inFrame(`
          const f = w.__flight
          return {
            href: w.location.href,
            search: w.location.search,
            mode: f ? f.mode : null,
            net: f ? f.netStatus() : null,
            isNet: f ? f.app.isNet : null,
          }
        `)
        if (env.mode === 'online') ok('iframe 里地址不带任何参数也认作联机模式（不写 ?online=1）', env.href)
        else bad('iframe 里掉进单机模式了', env)
        if (env.net === 'open') ok('net 晚到也能连上服务端', env.net)
        else bad('net 没连上', env)
        if (env.isNet === true) ok('net 晚到之后 app.isNet 变成 true（这次的坑：曾经永久 false）', env.isNet)
        else bad('app.isNet 不是 true —— 前端会以为自己是单机，骰子能乱点', env.isNet)

        // 上座当房主
        await inFrame(`w.__flight.send({ type: 'sit', seat: 0 }); return 'ok'`)
        await sleep(600)
        peer.send({ type: 'sit', seat: 2 })
        await sleep(600)
        await inFrame(`w.__flight.send({ type: 'ready', ready: true }); return 'ok'`)
        peer.send({ type: 'ready', ready: true })
        await sleep(600)
        await inFrame(`w.__flight.send({ type: 'start' }); return 'ok'`)
        await sleep(2500)

        const started = await inFrame(`
          const f = w.__flight
          const g = f.app.game
          const el = (id) => w.document.getElementById(id)
          return {
            myIndex: f.app.myIndex,
            turn: g ? g.turn : null,
            phase: g ? g.phase : null,
            turnNet: el('turn-net').textContent,
            rollBtn: el('btn-roll').textContent,
            rollOff: el('btn-roll').disabled,
          }
        `)
        if (started.myIndex === 0) ok('iframe 里的玩家认得出自己是 0 号（红队）', started.myIndex)
        else bad('myIndex 不对', started)
        if (started.turn === 0 && started.rollOff === false) ok('轮到自己时「掷骰子」可点', { turn: started.turn, off: started.rollOff })
        else bad('轮到自己却点不了', started)
        if (/\d+\s*秒/.test(started.turnNet || '')) ok('回合面板显示托管倒计时（「轮到你 · N 秒」）', started.turnNet)
        else bad('回合面板没有倒计时', started.turnNet)

        // 掷骰 → 轮到对方。注意掷出 6 会「连掷」，所以不能点一次就断言，
        // 要一直推进到我这一回合真的结束（该我动就掷 / 要我选子就点「帮我选」）。
        let opp = null
        for (let i = 0; i < 20; i++) {
          const st = await inFrame(`
            const f = w.__flight
            const g = f.app.game
            const el = (id) => w.document.getElementById(id)
            return {
              turn: g ? g.turn : null,
              mine: f.app.myIndex,
              phase: g ? g.phase : null,
              turnNet: el('turn-net').textContent,
              rollBtn: el('btn-roll').textContent,
              rollOff: el('btn-roll').disabled,
              autoOff: el('btn-auto').disabled,
            }
          `)
          if (st.turn !== st.mine && st.phase) {
            opp = st
            break
          }
          await inFrame(`(() => {
            const r = w.document.getElementById('btn-roll')
            const a = w.document.getElementById('btn-auto')
            if (!a.disabled) a.click()
            else if (!r.disabled) r.click()
            return 'ok'
          })()`)
          await sleep(1100)
        }
        if (!opp) throw new Error('20 次都没轮到他，没法验证「等 X」文案')
        if (opp.rollOff === true) ok('不是自己的回合时「掷骰子」被禁', { turn: opp.turn, off: opp.rollOff })
        else bad('不是自己的回合还能点掷骰', opp)
        if (/^等/.test(opp.rollBtn || '')) ok('按钮上直接写「等 阿强」，不是光秃秃一个灰键', opp.rollBtn)
        else bad('按钮文案没说明在等谁', opp.rollBtn)
        if (/\d+\s*秒/.test(opp.turnNet || '')) ok('等对方时也能看到剩余秒数', opp.turnNet)
        else bad('等对方时没有秒数', opp.turnNet)

        // ---- 房主的「退出房间」：结束这局，全员回房间页 ----
        // 用户诉求：房主判断大家想重开 → 一按就回房间页 → 重新配置再开局。
        // 坑：这个键原来发 stand，而对局中禁下座 → 点了只弹「对局中不能下座」。
        const beforeQuit = await inFrame(`
          const f = w.__flight
          return {
            phase: f.room() ? f.room().phase : null,
            quitShown: !w.document.getElementById('set-quit').classList.contains('hidden'),
            seat0: f.room() ? (f.room().seats[0] || {}).name ?? null : null,
          }
        `)
        if (beforeQuit.quitShown === true) ok('对局中房主看得到「退出房间」', beforeQuit.quitShown)
        else bad('对局中房主看不到「退出房间」', beforeQuit)

        await inFrame(`(() => {
          w.document.getElementById('btn-settings').click()
          w.document.getElementById('set-quit').click()
          return 'ok'
        })()`)
        await sleep(1200)
        const afterQuit = await inFrame(`
          const f = w.__flight
          const r = f.room()
          return {
            phase: r ? r.phase : null,
            roomShown: !w.document.getElementById('room').classList.contains('hidden'),
            turnPanelHidden: w.document.getElementById('turn-panel').classList.contains('hidden'),
            resultHidden: w.document.getElementById('result').classList.contains('hidden'),
            seat0: r ? (r.seats[0] || {}).name ?? null : null,
            readyCount: r ? r.readyCount ?? 0 : null,
            game: f.app.game ? 'still' : null,
          }
        `)
        if (afterQuit.phase === 'IDLE') ok('房主点「退出房间」→ 服务端这局结束（房间回到待开局）', afterQuit.phase)
        else bad('点了「退出房间」房间没回待开局', afterQuit)
        if (afterQuit.roomShown === true && afterQuit.turnPanelHidden === true) {
          ok('房主点「退出房间」→ 页面真的回到房间页（不是只弹个提示）', {
            房间页: afterQuit.roomShown,
            对局面板收起: afterQuit.turnPanelHidden,
          })
        } else bad('点了还停在棋盘上', afterQuit)
        if (afterQuit.seat0 && afterQuit.seat0 === beforeQuit.seat0) ok('结束这局保留座位（重新准备就能再开）', afterQuit.seat0)
        else bad('结束这局把座位清了', afterQuit)
        if (afterQuit.roomShown === true) ok('重新配置 / 再开局的入口都回来了（房间页上有配置区和开始按钮）')
      },
      {
        port: 9436, // CDP 调试端口（固定值，cdp.mjs 靠它找 Chrome）
        width: 900,
        height: 700,
        webgl: true,
        profileDir: '/tmp/fc-iframe-check',
        url: `http://127.0.0.1:${port}/_iframe-probe.html`,
      },
    )

    peer.close()
    killServer()
    await sleep(200)
    if (/panic/i.test(serverLog.join(''))) bad('服务端 panic', serverLog.slice(-3).join(''))
  } finally {
    try {
      rmSync(PROBE)
    } catch {}
    try {
      rmSync(BIN)
    } catch {}
  }

  console.log(`\n=== ${pass} 通过 / ${fail} 失败 ===`)
  if (fail) {
    console.log('失败项：' + failures.join('、'))
    process.exit(1)
  }
  process.exit(0)
}

main().catch((e) => {
  console.error('💥 自检异常：', e)
  process.exit(1)
})
