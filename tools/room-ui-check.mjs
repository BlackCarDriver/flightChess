/**
 * 房间页 UI 自检（M4.1）：?room=1 打开真实页面，点真实按钮，验证房间流程。
 * 用法：node tools/room-ui-check.mjs
 *
 * 走的是「上座 → 变房主 → 加假人 → 准备 → 改配置 → 开始 → 结算出口」整条链路。
 */
import { withPage, sleep, startStaticServer } from './cdp.mjs'

const PORT = 5645
const server = await startStaticServer(PORT)
await sleep(700)

let fail = 0
let total = 0
const check = (name, ok, extra = '') => {
  total++
  if (!ok) fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? `  (${extra})` : ''}`)
}
const J = (o) => JSON.stringify(o)

try {
  await withPage(
    async ({ evaluate, errors, screenshot, send }) => {
      for (let i = 0; i < 60; i++) {
        if (await evaluate('!!window.__flight?.roomUI').catch(() => false)) break
        await sleep(150)
      }

      // ---------- 1 进房默认观战 ----------
      const init = await evaluate(`(() => {
        const el = document.getElementById('room')
        const seats = [...el.querySelectorAll('.seat')].map((s) => ({
          team: s.querySelector('.seat-team').textContent.trim(),
          empty: s.classList.contains('empty'),
          crown: !!s.querySelector('.seat-crown'),
        }))
        return {
          mode: window.__flight.mode,
          roomVisible: !el.classList.contains('hidden'),
          setupHidden: document.getElementById('setup').classList.contains('hidden'),
          seats,
          foot: el.querySelector('.room-host, .room-guest').className,
          hint: el.querySelector('.room-hint')?.textContent.trim(),
          spect: el.querySelector('.room-spect').textContent.replace(/\\s+/g, ' ').trim(),
          bodyMode: document.body.classList.contains('mode-room'),
          title: document.querySelector('.room-hd b').textContent.replace(/\\s+/g, ' ').trim(),
        }
      })()`)
      check('?room=1 直接把开局设置页换成了房间页（单机模式仍是设置页）', init.mode === 'preview' && init.roomVisible && init.setupHidden && init.bodyMode, J({ mode: init.mode, vis: init.roomVisible, setupHidden: init.setupHidden }))
      check(
        '4 个座位按「红 → 黄 → 蓝 → 绿」排（顺序就是出手顺序），一开始全空、没有房主 👑',
        init.seats.length === 4 && init.seats.every((s) => s.empty && !s.crown) && J(init.seats.map((s) => s.team)) === J(['红队', '黄队', '蓝队', '绿队']),
        J(init.seats),
      )
      check('进房默认在观战席，提示「点一个座位坐下，你就是房主」', /观战席/.test(init.spect) && /你就是房主/.test(init.hint) && init.foot === 'room-guest', J({ spect: init.spect, hint: init.hint }))
      check('房主没上座前没有「开始游戏」按钮（不可能开局）', init.foot === 'room-guest', init.foot)

      // ---------- 2 上座 = 成为房主 ----------
      const taken = await evaluate(`(() => {
        const err = window.__flight.takeSeat(0)
        const el = document.getElementById('room')
        const card = el.querySelector('.seat[data-seat="0"]')
        return {
          err,
          mine: card.classList.contains('mine'),
          crownHere: !!card.querySelector('.seat-crown'),
          name: card.querySelector('.seat-name').textContent.trim(),
          foot: el.querySelector('.room-host, .room-guest').className,
          startDisabled: !!el.querySelector('#room-start')?.disabled,
          readyLabel: el.querySelector('#room-ready')?.textContent.trim(),
          hint: el.querySelector('.room-hint').textContent.trim(),
          eta: (el.querySelector('#room-eta')?.textContent || '').trim(),
          count: el.querySelector('.room-count')?.textContent.trim(),
          spect: el.querySelector('.room-spect').textContent.replace(/\\s+/g, ' ').trim(),
        }
      })()`)
      check(
        '点红队空位上座：座位变成「你」、👑 落在红队（座位顺序第一个有人的座位 = 房主）',
        !taken.err && taken.mine && taken.crownHere && taken.foot === 'room-host',
        J({ err: taken.err, mine: taken.mine, crown: taken.crownHere, foot: taken.foot }),
      )
      check('上座后离开观战席（观战席里不再有「我」）', taken.spect.includes('还没有人观战'), taken.spect)
      check(
        '只有 1 人上座 → 「开始游戏」置灰 + 提示「至少 2 人」（飞行棋 1 人没法玩）',
        taken.startDisabled && /至少 2 人/.test(taken.hint),
        J({ disabled: taken.startDisabled, hint: taken.hint }),
      )
      check('房主自己也要点「准备」（房主不是自动准备好）', taken.readyLabel === '准备', taken.readyLabel)
      check('1 人时不报时长（时长表只有 2/3/4 人的数据）', taken.eta === '', J(taken.eta))

      // ---------- 3 加个假人 → 2 人，房主还在红队 ----------
      const two = await evaluate(`(() => {
        window.__flight.addFake()
        const el = document.getElementById('room')
        const s1 = el.querySelector('.seat[data-seat="1"]')
        return {
          s1Empty: s1.classList.contains('empty'),
          s1Name: s1.querySelector('.seat-name').textContent.trim(),
          s1Ready: s1.querySelector('.seat-state').textContent.includes('已准备'),
          crownSeat: [...el.querySelectorAll('.seat')].findIndex((s) => !!s.querySelector('.seat-crown')),
          startDisabled: !!el.querySelector('#room-start')?.disabled,
          hint: el.querySelector('.room-hint').textContent.trim(),
          eta: (el.querySelector('#room-eta')?.textContent || '').trim(),
          count: el.querySelector('.room-count').textContent.trim(),
        }
      })()`)
      check(
        '「加个假人」把人放进第一个空位（黄队）并自动准备好',
        !two.s1Empty && two.s1Ready && /小明/.test(two.s1Name),
        J({ empty: two.s1Empty, name: two.s1Name, ready: two.s1Ready }),
      )
      check('房主仍是红队（红队排在黄队前面，不会因为后面有人上座就易主）', two.crownSeat === 0, `👑 在座位 ${two.crownSeat}`)
      check('2 人 4 枚的时长提示：⏱ 大约 8 分钟（表里 7.9 分钟）', two.eta === '⏱ 这一局大约 8 分钟', two.eta)
      check('「1 人已准备 · 共 2 人上座」算得对', two.count === '1 人已准备 · 共 2 人上座', two.count)
      check('房主自己没准备时「开始游戏」仍然置灰，提示谁没准备', two.startDisabled && /还没有准备好|没准备|准备/.test(two.hint), J({ disabled: two.startDisabled, hint: two.hint }))

      // ---------- 4 准备 + 改配置不清准备 ----------
      const cfg = await evaluate(`(async () => {
        const el = document.getElementById('room')
        el.querySelector('#room-ready').click()
        await new Promise((r) => setTimeout(r, 60))
        const afterReady = {
          startDisabled: !!el.querySelector('#room-start')?.disabled,
          hint: el.querySelector('.room-hint').textContent.trim(),
          count: el.querySelector('.room-count').textContent.trim(),
          readyLabel: el.querySelector('#room-ready')?.textContent.trim(),
        }
        // 房主改「每人几枚」：按用户口径**不清**别人（和自己）的准备状态
        const cfgBefore = JSON.parse(JSON.stringify(window.__flight.room().config))
        el.querySelector('#room-pieces button[data-v="3"]').click()
        await new Promise((r) => setTimeout(r, 60))
        return {
          afterReady,
          cfgBefore,
          cfgAfter: window.__flight.room().config,
          otherReady: window.__flight.room().seats[1].ready,
          mineReady: window.__flight.room().seats[0].ready,
          eta: (el.querySelector('#room-eta')?.textContent || '').trim(),
          toast: document.getElementById('toast').textContent.trim(),
          toastVisible: !document.getElementById('toast').classList.contains('hidden'),
        }
      })()`, { awaitPromise: true })
      check('两人都准备 → 「开始游戏」可点、提示改成「点上面开始」', !cfg.afterReady.startDisabled && /开始/.test(cfg.afterReady.hint), J(cfg.afterReady))
      check('准备后按钮变成「取消准备」', cfg.afterReady.readyLabel === '取消准备', cfg.afterReady.readyLabel)
      check('房主改「每人 3 枚」立即生效', cfg.cfgBefore.piecesPerPlayer === 4 && cfg.cfgAfter.piecesPerPlayer === 3, J([cfg.cfgBefore, cfg.cfgAfter]))
      check(
        '按用户口径：房主改配置**不清**已准备状态（别人和自己都还准备着）',
        cfg.otherReady === true && cfg.mineReady === true,
        J({ other: cfg.otherReady, mine: cfg.mineReady }),
      )
      check('改配置给一条轻提示（不改准备、只告诉其他座位）', cfg.toastVisible && /已改成每人 3 枚/.test(cfg.toast), cfg.toast)
      check('2 人 3 枚的时长提示：⏱ 大约 6 分钟', cfg.eta === '⏱ 这一局大约 6 分钟', cfg.eta)

      // ---------- 5 点开始 → 真开局（2 人局，红 + 黄） ----------
      const started = await evaluate(`(async () => {
        document.getElementById('room-start').click()
        await new Promise((r) => setTimeout(r, 400))
        const f = window.__flight
        const g = f.app.game
        const toolBtns = [...document.querySelectorAll('#tool-panel button')].map((b) => ({ id: b.id, shown: getComputedStyle(b).display !== 'none' }))
        return {
          roomHidden: document.getElementById('room').classList.contains('hidden'),
          turnShown: !document.getElementById('turn-panel').classList.contains('hidden'),
          phase: f.room().phase,
          players: g ? g.players.length : 0,
          colorIndex: g ? g.players.map((p) => p.colorIndex) : [],
          seats: g ? g.seats : [],
          pieces: g ? g.piecesPerPlayer : 0,
          names: g ? g.players.map((p) => p.name) : [],
          piecesOnBoard: f.app.pieces?.views?.size ?? 0,
          toolBtns,
          quitShown: !document.getElementById('set-quit').classList.contains('hidden'),
          pawnStyle: f.app.pawnStyle,
          bodyMode: document.body.classList.contains('mode-room'),
        }
      })()`, { awaitPromise: true })
      check('点「开始游戏」→ 房间页收起、对局面板出来', started.roomHidden && started.turnShown, J({ roomHidden: started.roomHidden, turn: started.turnShown }))
      check(
        '2 个座位准备就开 2 人局（红 + 蓝等在座颜色，按座位号升序）',
        started.players === 2 && J(started.colorIndex) === J([0, 1]) && started.seats.length === 2,
        J({ players: started.players, colorIndex: started.colorIndex, seats: started.seats }),
      )
      check('房主选的「每人 3 枚」真的带进对局（2 人 × 3 枚 = 6 枚棋子）', started.pieces === 3 && started.piecesOnBoard === 6, J({ per: started.pieces, onBoard: started.piecesOnBoard }))
      check('玩家名取自座位上的昵称（我 / 小明）', J(started.names) === J(['我', '小明']), J(started.names))
      check(
        '局中工具条藏起「重开 / 返回主页」（联机防误触），只剩镜头 / 音效',
        started.toolBtns.filter((b) => b.shown).map((b) => b.id).join(',') === 'btn-cam,btn-sound',
        J(started.toolBtns),
      )
      check('房主在对局中，设置里能看到「退出房间」', started.quitShown)

      // ---------- 6 设置面板：联机房间 5 行 ----------
      const set = await evaluate(`(() => {
        document.getElementById('btn-settings').click()
        const box = document.getElementById('settings')
        const rows = [...box.querySelectorAll('.set-row')].filter((r) => !r.classList.contains('hidden')).map((r) => r.querySelector('span').textContent.replace(/\\s+/g, '').trim())
        const quitCol = getComputedStyle(box.querySelector('#set-quit span')).color
        document.getElementById('set-close').click()
        return { rows, quitCol, closed: box.classList.contains('hidden') }
      })()`)
      check(
        '联机房间的设置面板多出一行「退出房间」（音效 / 低画质 / 自动镜头 / 横屏 / 退出房间 = 5 行）',
        set.rows.length === 5 && set.rows[4].startsWith('退出房间') && set.closed,
        J(set.rows),
      )
      check('「退出房间」是红字（提醒这是结束这一局的动作）', /rgb\(217, 83, 107\)/.test(set.quitCol), set.quitCol)

      // ---------- 7 结算页两个出口 ----------
      const res = await evaluate(`(async () => {
        const f = window.__flight
        f.app.setFast(true)
        // 「再来一局」回房间后 app.game 会被清空，第二次弹结算用个空壳就行
        const fakeGame = () => f.app.game ?? { ranking: [], players: [] }
        f.panels.showResult(fakeGame(), { ms: 60 * 1000 })
        const before = {
          again: document.getElementById('btn-again').textContent.trim(),
          home: document.getElementById('btn-result-home').textContent.trim(),
          open: f.panels.resultOpen(),
        }
        document.getElementById('btn-again').click()
        await new Promise((r) => setTimeout(r, 400))
        const afterAgain = {
          roomVisible: !document.getElementById('room').classList.contains('hidden'),
          seat: window.__flight.room().seats.findIndex((s) => s && s.userId === 'me'),
          ready: window.__flight.room().seats[0]?.ready,
          phase: window.__flight.room().phase,
          resultClosed: !f.panels.resultOpen(),
          startDisabled: !!document.querySelector('#room-start')?.disabled,
        }
        f.panels.showResult(fakeGame(), { ms: 60 * 1000 })
        document.getElementById('btn-result-home').click()
        await new Promise((r) => setTimeout(r, 400))
        const afterHome = {
          roomVisible: !document.getElementById('room').classList.contains('hidden'),
          seat: window.__flight.room().seats.findIndex((s) => s && s.userId === 'me'),
          spect: window.__flight.room().spectators.some((s) => s.userId === 'me'),
          phase: window.__flight.room().phase,
          foot: document.querySelector('#room .room-host, #room .room-guest')?.className,
          hint: document.querySelector('#room .room-hint')?.textContent.trim(),
        }
        return { before, afterAgain, afterHome }
      })()`, { awaitPromise: true })
      check(
        '结算页两个出口改成「再来一局 / 返回观战席」',
        res.before.again === '再来一局' && res.before.home === '返回观战席' && res.before.open,
        J(res.before),
      )
      check(
        '点「再来一局」→ 回房间页、仍在原座位（红队）、自动点上准备、（这时两人都准备好）',
        res.afterAgain.roomVisible && res.afterAgain.seat === 0 && res.afterAgain.ready === true && res.afterAgain.phase === 'IDLE' && res.afterAgain.resultClosed && !res.afterAgain.startDisabled,
        J(res.afterAgain),
      )
      check(
        '点「返回观战席」→ 下座、回房间页、人在观战席',
        res.afterHome.roomVisible && res.afterHome.seat === -1 && res.afterHome.spect && res.afterHome.phase === 'IDLE' && res.afterHome.foot === 'room-guest',
        J(res.afterHome),
      )
      check('回观战席后提示跟着变（点空位就能再上座）', /观战席/.test(res.afterHome.hint || ''), res.afterHome.hint)

      // ---------- 8 尺寸：桌面上 4 座位一行，手机上 2×2，都不溢出 ----------
      await evaluate(`(async () => {
        const f = window.__flight
        f.takeSeat(0)
        await new Promise((r) => setTimeout(r, 80))
      })()`, { awaitPromise: true })
      await sleep(200)
      const desk = await evaluate(`(() => {
        const card = document.querySelector('#room .room-card')
        const seats = document.querySelector('.room-seats')
        const r = card.getBoundingClientRect()
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          vw: innerWidth, vh: innerHeight,
          overflowX: document.documentElement.scrollWidth > innerWidth + 1,
          overflowY: document.documentElement.scrollHeight > innerHeight + 1,
          cols: getComputedStyle(seats).gridTemplateColumns.split(/\\s+/).length,
          seatsVisible: [...document.querySelectorAll('.room-seats .seat')].every((s) => s.getBoundingClientRect().width > 40),
        }
      })()`)
      check(
        '桌面（900×800）：房间卡不超出视口、4 个座位排成一行、没有横向滚动',
        desk.w <= desk.vw && desk.h <= desk.vh - 8 && desk.cols === 4 && desk.seatsVisible && !desk.overflowX && !desk.overflowY,
        J(desk),
      )
      // ---------- 9 房间页里的「设置」弹层要盖在房间页上面 ----------
      const lay = await evaluate(`(() => {
        document.getElementById('room-settings').click()
        const box = document.getElementById('settings')
        const card = box.querySelector('.set-card')
        const r = card.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        const roomZ = +getComputedStyle(document.getElementById('room')).zIndex
        const setZ = +getComputedStyle(box).zIndex
        const out = {
          opened: !box.classList.contains('hidden'),
          roomZ, setZ,
          hitInside: !!hit && box.contains(hit),
          rows: [...box.querySelectorAll('.set-row')].filter((x) => !x.classList.contains('hidden')).length,
        }
        document.getElementById('set-close').click()
        out.closed = box.classList.contains('hidden')
        return out
      })()`)
      check(
        '房间页点「设置」→ 弹层盖在房间页**上面**（层级比房间页高，能看到、点得到）',
        lay.opened && lay.setZ > lay.roomZ && lay.hitInside && lay.closed,
        J({ z: [lay.roomZ, lay.setZ], hitInside: lay.hitInside, opened: lay.opened, closed: lay.closed }),
      )
      check('从房间页打开的设置面板也能看到「退出房间」那一行（房主视角 5 行）', lay.rows === 5, `${lay.rows} 行`)

      // ---------- 10 测试用按钮：切换当前操控的人 ----------
      const act = await evaluate(`(async () => {
        const el = document.getElementById('room')
        const clickAct = (id) => el.querySelector('.room-actas-list button[data-actas="' + id + '"]').click()
        const snap = () => ({
          me: window.__flight.me.userId,
          foot: el.querySelector('.room-host, .room-guest')?.className,
          hasReady: !!el.querySelector('#room-ready'),
          on: [...el.querySelectorAll('.room-actas-list button.on')].map((b) => b.dataset.actas),
          seated: window.__flight.room().seats.map((x) => (x ? x.userId : null)),
          crowns: [...el.querySelectorAll('.seat')].map((x) => !!x.querySelector('.seat-crown')),
          hint: el.querySelector('.room-hint')?.textContent.trim(),
        })
        const before = snap()
        clickAct('fake:1') // 小明已在座 → 直接切视角（这时房主还是座位 0 的「我」）
        await new Promise((r) => setTimeout(r, 80))
        const as1 = snap()
        clickAct('fake:2') // 阿强还没上座 → 自动放进座位 2
        await new Promise((r) => setTimeout(r, 80))
        const as2 = snap()
        clickAct('me') // 切回我自己
        await new Promise((r) => setTimeout(r, 80))
        const back = snap()
        return { before, as1, as2, back }
      })()`, { awaitPromise: true })
      check(
        '测试区默认只选中「我」：一行可在「我 / 小明 / 阿强 / 小美」间切换（↑ 表示还没上座）',
        J(act.before.on) === J(['me']) && act.before.foot === 'room-host',
        J({ on: act.before.on, foot: act.before.foot }),
      )
      check(
        '切到已在座的小明 → 变成客人视角（房主仍是座位 0 的「我」，👑 不动，出现「准备」按钮）',
        act.as1.me === 'fake:1' && act.as1.foot === 'room-guest' && act.as1.hasReady && J(act.as1.crowns) === J([true, false, false, false]),
        J({ me: act.as1.me, foot: act.as1.foot, ready: act.as1.hasReady, crowns: act.as1.crowns }),
      )
      check(
        '切到还没上座的阿强 → 自动放进第一个空位（蓝队，座位 2），视角跟着换',
        act.as2.me === 'fake:2' && act.as2.seated[2] === 'fake:2' && act.as2.foot === 'room-guest',
        J({ me: act.as2.me, seated: act.as2.seated, foot: act.as2.foot }),
      )
      check(
        '点回「我」→ 恢复房主视角（👑 回到红队，出现「开始游戏」）',
        act.back.me === 'me' && act.back.foot === 'room-host' && J(act.back.on) === J(['me']) && J(act.back.crowns) === J([true, false, false, false]),
        J({ me: act.back.me, foot: act.back.foot, crowns: act.back.crowns }),
      )

      await screenshot('docs/screenshot-room.png')

      await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 780, deviceScaleFactor: 2, mobile: true })
      await sleep(300)
      const mob = await evaluate(`(() => {
        const card = document.querySelector('#room .room-card')
        const seats = document.querySelector('.room-seats')
        const r = card.getBoundingClientRect()
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          vw: innerWidth, vh: innerHeight,
          overflowX: document.documentElement.scrollWidth > innerWidth + 1,
          cols: getComputedStyle(seats).gridTemplateColumns.split(/\\s+/).length,
          startBtn: document.querySelector('#room-start')?.getBoundingClientRect().height ?? 0,
          readyBtn: document.querySelector('#room-ready')?.getBoundingClientRect().height ?? 0,
        }
      })()`)
      check(
        '手机（400×780）：座位改成 2×2、卡片不超出视口、按钮高度 ≥ 34（点得到）',
        mob.cols === 2 && mob.w <= mob.vw && mob.h <= mob.vh && !mob.overflowX && mob.startBtn >= 34 && mob.readyBtn >= 34,
        J(mob),
      )
      await screenshot('docs/screenshot-room-mobile.png')

      check('整页没有 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '))
    },
    { port: 9349, width: 900, height: 800, webgl: true, url: `http://127.0.0.1:${PORT}/?room=1`, profileDir: '/tmp/pi-chrome-room' },
  )
} finally {
  server.kill?.()
}

console.log(fail === 0 ? `\n✅ ${total} 项通过` : `\n❌ 失败 ${fail} / ${total} 项`)
process.exit(fail === 0 ? 0 : 1)
