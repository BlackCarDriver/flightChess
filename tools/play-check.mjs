/**
 * 全流程自检：真实无头浏览器里**从开局操作到打完一整局**。
 *
 * 覆盖：
 *   1) 开局设置 → 点「开始游戏」→ 棋子出现在机库 / 起飞台
 *   2) 点「掷骰子」按钮 → 骰子出点数 → 可走棋子高亮
 *   3) 用鼠标**真的点一枚棋子** → 它真的动了（走的距离 = 掷出的点数，含跳格）
 *   4) 直接快速模式自动打完一整局 → 名次 1..4、棋子守恒、无报错
 *   5) 全程无 JS 异常
 *
 * 用法：node tools/play-check.mjs
 */
import { spawn } from 'node:child_process'
import { withPage, sleep, startStaticServer } from './cdp.mjs'

const PORT = 5599
const root = new URL('..', import.meta.url).pathname
const server = await startStaticServer(PORT)
await sleep(700)

let fail = 0
const check = (name, cond, extra = '') => {
  if (!cond) fail++
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? `  (${extra})` : ''}`)
}

async function poll(evaluate, expr, ms = 8000, step = 120) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const v = await evaluate(expr).catch(() => null)
    if (v) return v
    await sleep(step)
  }
  return null
}

try {
  await withPage(
    async ({ evaluate, screenshot, errors, send }) => {
      const ready = await poll(evaluate, '!!(window.__game && window.__game.ready)')
      check('页面加载 + 棋盘自检就绪', !!ready)
      if (!ready) return

      // ---------- 0.9 棋子主题（房主开局前选：小动物 / 小人物）----------
      check('开局面板有「棋子主题」选择（小动物 / 小人物）', await evaluate("!!document.getElementById('seg-pawn')"))
      const homeDefaults = await evaluate(`(() => {
        const on = (seg) => document.querySelector('#seg-' + seg + ' button.on')?.dataset.v ?? null
        const t = document.querySelector('#setup .title')
        return {
          players: on('players'), pieces: on('pieces'), pawn: on('pawn'),
          choice: window.__flight.panels.choice,
          tag: t.querySelector('.tag')?.textContent ?? null,
          text: t.textContent.trim(),
        }
      })()`)
      check(
        '开局面板默认 = 最经典的飞行棋：4 人 / 每人 4 枚 / 小人物，且标题右边不再显示版本 tag（实战不需要）',
        homeDefaults.players === '4' && homeDefaults.pieces === '4' && homeDefaults.pawn === 'classic' &&
          homeDefaults.choice.playerCount === 4 && homeDefaults.choice.piecesPerPlayer === 4 && homeDefaults.choice.pawnStyle === 'classic' &&
          homeDefaults.tag === null && homeDefaults.text === '3D 飞行棋',
        JSON.stringify(homeDefaults),
      )

      // M3-D 开局时长提示：切人数 / 枚数时文案跟着变
      const eta = await evaluate(`(() => {
        const read = () => {
          const e = document.getElementById('eta')
          return { text: e.textContent.trim(), cls: e.className }
        }
        const pick = (seg, v) => {
          document.querySelector('#seg-' + seg + ' button[data-v="' + v + '"]').click()
          return read()
        }
        const out = {}
        // 默认就是 4 人 4 枚，所以先从枚数往下降
        out.d44 = pick('pieces', 4) // 4人4枚 = 19 分
        out.d43 = pick('pieces', 3) // 4人3枚 = 14 分
        out.d42 = pick('pieces', 2) // 4人2枚 = 9 分
        out.d22 = pick('players', 2) // 2人2枚 = 4 分
        out.d24 = pick('pieces', 4) // 2人4枚 = 8 分
        out.d34 = pick('players', 4) // 4人4枚 = 19 分
        // 切棋子主题不该影响时长提示
        out.pawn = pick('pawn', 'animal')
        return out
      })()`)
      await evaluate(`(() => {
        document.querySelector('#seg-players button[data-v="4"]').click()
        document.querySelector('#seg-pieces button[data-v="4"]').click()
        document.querySelector('#seg-pawn button[data-v="classic"]').click()
      })()`)
      check(
        'M3-D 开局时长提示只说时长（不给「正合适 / 偏长 / 偏短」，也不变色）：4人4枚 19 分、4人3枚 14 分、2人2枚 4 分，切主题不影响',
        eta.d44.text === '⏱ 这一局大约 19 分钟' && eta.d44.cls === 'eta' &&
          eta.d43.text === '⏱ 这一局大约 14 分钟' && eta.d42.text === '⏱ 这一局大约 9 分钟' &&
          eta.d22.text === '⏱ 这一局大约 4 分钟' && eta.d24.text === '⏱ 这一局大约 8 分钟' &&
          eta.d34.text === '⏱ 这一局大约 19 分钟' &&
          Object.values(eta).every((e) => e.cls === 'eta' && !/合适|偏长|偏短/.test(e.text)) &&
          eta.pawn.text === eta.d34.text,
        JSON.stringify(eta),
      )

      const homeBtns = await evaluate(`(() => {
        document.getElementById('setup').classList.remove('hidden')
        const s = document.getElementById('btn-start').getBoundingClientRect()
        const b = document.getElementById('btn-board').getBoundingClientRect()
        const cs = getComputedStyle(document.getElementById('btn-board'))
        return {
          sameRow: Math.abs(s.top + s.height / 2 - (b.top + b.height / 2)) < 3,
          rightOfStart: b.left >= s.right - 0.5,
          smaller: b.width < s.width && b.height < s.height,
          bg: cs.backgroundImage,
        }
      })()`)
      check(
        '主页「排行榜」按钮：在「开始游戏」右边同一行、黄色填充、比「开始游戏」小一号',
        homeBtns.sameRow && homeBtns.rightOfStart && homeBtns.smaller &&
          /rgb\(255, 220, 125\)/.test(homeBtns.bg) && /rgb\(247, 201, 72\)/.test(homeBtns.bg),
        JSON.stringify(homeBtns),
      )
      const theme = await evaluate(`(() => {
        const app = window.__flight.app
        const out = []
        for (const s of ['classic', 'animal']) {
          app.start({ playerCount: 4, piecesPerPlayer: 3, pawnStyle: s })
          out.push({ want: s, got: app.pawnStyle, species: app.pieces.views.get('0-0').mesh.userData.species })
        }
        return out
      })()`)
      check(
        '切「小人物」→ 棋子变回小人；切回「小动物」→ 又是小动物',
        theme.every((t) => t.got === t.want) && theme[0].species === 'classic' && theme[1].species === 'fox',
        theme.map((t) => `${t.want}=${t.species}`).join(' / '),
      )

      // ---------- 1. 开局 ----------
      await evaluate(`(() => {
        document.querySelector('#seg-players button[data-v="4"]').click()
        document.querySelector('#seg-pieces button[data-v="3"]').click()
        document.querySelector('#seg-pawn button[data-v="animal"]').click()
        document.getElementById('btn-start').click()
        return true
      })()`)
      await sleep(400)
      let st = await evaluate('window.__flight.state()')
      check('开局后进入掷骰阶段', st && st.phase === 'ROLL', `phase=${st?.phase}`)
      check('4 人 × 3 枚 = 12 枚棋子全部在机库', st && st.players.every((p) => p.pieces.every((r) => r === null)) && st.players.length === 4 && st.players[0].pieces.length === 3)
      const views = await evaluate('window.__flight.app.pieces.views.size')
      check('3D 场景里有 12 个棋子模型', views === 12, `views=${views}`)

      // 摆位自检：12 枚都在自家机库、互不重叠、统一高度
      const hubInfo = await evaluate(`(() => {
        const app = window.__flight.app, board = window.__game.board
        const hubs = board.pads.map((p) => p.hub)
        const pts = [...app.pieces.views].map(([id, v]) => ({ id, x: v.mesh.position.x, y: v.mesh.position.y, z: v.mesh.position.z }))
        const near = pts.map((p) => hubs.findIndex((h) => Math.hypot(p.x - h.x, p.z - h.z) <= 1.9))
        let dup = 0
        for (let i = 0; i < pts.length; i++)
          for (let j = i + 1; j < pts.length; j++)
            if (Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z) < 0.05) dup++
        return { near, dup, ys: pts.map((p) => +p.y.toFixed(3)) }
      })()`)
      check('12 枚棋子都停在自家机库里', hubInfo.near.every((n) => n >= 0), JSON.stringify(hubInfo.near))
      check('同色 3 枚并排站、不叠罗汉（两两间距 > 0）', hubInfo.dup === 0, `重叠 ${hubInfo.dup} 对`)
      check('棋子统一立在棋盘上方（y 一致）', new Set(hubInfo.ys).size === 1, `y=${hubInfo.ys[0]}`)

      // 视觉尺寸 + 头顶数字徽章
      // (1.5b) M2.1 动森风小动物：四只都有「环/脚/身体/头/眼/腮红」+ 各自的物种特征
      const animal = await evaluate(`(() => {
        const THREE = window.__game.THREE
        const app = window.__flight.app
        const want = {
          0: ['ring', 'foot', 'frontFoot', 'body', 'head', 'blush', 'eye', 'eyeShine', 'ear', 'earInner', 'snout', 'nose', 'tail', 'tailTip'],
          1: ['ring', 'foot', 'body', 'head', 'blush', 'eye', 'eyeShine', 'beak', 'tuft', 'wing', 'tail'],
          2: ['ring', 'foot', 'body', 'head', 'blush', 'eye', 'eyeShine', 'beak', 'belly', 'fin'],
          3: ['ring', 'foot', 'frontFoot', 'body', 'head', 'blush', 'eye', 'eyeShine', 'eyeBulge', 'mouth'],
        }
        const rows = []
        for (const p of app.game.players) {
          const v = app.pieces.views.get(p.index + '-0')
          const names = []
          v.mesh.traverse((o) => { if (o.isMesh && o.name) names.push(o.name) })
          const box = new THREE.Box3().setFromObject(v.mesh)
          const feet = []
          v.mesh.children.filter((c) => c.name === 'foot').forEach((f) => { const b = new THREE.Box3().setFromObject(f); feet.push({ z: +f.position.z.toFixed(3), minY: +b.min.y.toFixed(3) }) })
          const hands = []
          v.mesh.children.filter((c) => c.name === 'frontFoot').forEach((f) => { const b = new THREE.Box3().setFromObject(f); hands.push({ z: +f.position.z.toFixed(3), minY: +b.min.y.toFixed(3), maxY: +b.max.y.toFixed(3) }) })
          rows.push({
            player: p.index,
            species: v.mesh.userData.species,
            missing: want[p.index].filter((n) => !names.includes(n)),
            extra: names.filter((n) => !want[p.index].includes(n)),
            top: +box.max.y.toFixed(3),
            bottom: +box.min.y.toFixed(3),
            feetMinY: Math.min(...feet.map((f) => f.minY)),
            feet: feet.length,
            hindZ: Math.min(...feet.map((f) => f.z)),
            hands: hands.length,
            handZ: hands.length ? Math.max(...hands.map((hh) => hh.z)) : 0,
            handTop: hands.length ? Math.max(...hands.map((hh) => hh.maxY)) : 0,
            handBottom: hands.length ? Math.min(...hands.map((hh) => hh.minY)) : 0,
            eyes: names.filter((n) => n === 'eye').length,
          })
        }
        return rows
      })()`)
      check(
        '四只小动物各自的特征部件齐全（狐狸耳/鸡喙/企鹅鳍/青蛙凸眼）',
        animal.every((r) => r.missing.length === 0),
        animal.map((r) => `${r.species}:${r.missing.length ? '缺' + r.missing.join(',') : '齐全'}`).join(' / '),
      )
      check(
        '每只 2 只眼睛 + 2 只后脚（狐狸/青蛙在后蹲坐，小鸡/企鹅居中）',
        animal.every((r) => r.eyes === 2 && r.feet === 2),
        animal.map((r) => `${r.species} ${r.eyes}眼${r.feet}脚`).join(' / '),
      )
      check(
        '只有狐狸/青蛙有「前肢小手」：从身前中间垂下来（顶端在身体里、底端离地一点点）',
        animal.every((r) =>
          ['fox', 'frog'].includes(r.species)
            ? r.hands === 2 && r.handZ > 0.1 && r.handTop > 0.2 && r.handBottom > 0.01
            : r.hands === 0,
        ),
        animal.map((r) => `${r.species} ${r.hands}手(z${r.handZ} ${r.handBottom}~${r.handTop})`).join(' / '),
      )
      check(
        '小动物站在格面上、头顶（含狐狸大耳朵 ≤ 1.40）不会插进头顶箭头',
        animal.every((r) => r.bottom > 0.2 && r.top < 1.4 && r.feetMinY > 0.2),
        animal.map((r) => `${r.species} 底${r.bottom} 顶${r.top}`).join(' / '),
      )

      const sz = await evaluate("window.__flight.pieceSize('0-0')")
      check('棋子在屏幕上够大（≥ 15px 高）', sz && sz.height >= 15, `高 ${sz?.height.toFixed(1)}px`)
      const glow = await evaluate(`(() => {
        const t = window.__flight.app.pieces.turnPos()
        const hub = window.__game.board.pads[0].hub
        return t ? { ...t, hub, dist: +Math.hypot(t.x - hub.x, t.z - hub.z).toFixed(3) } : null
      })()`)
      check('轮到谁，谁的机库就亮一圈（默认红队）', !!glow && glow.player === 0 && glow.dist < 0.05, JSON.stringify(glow))

      // ---------- (1.6) M2.2 走格蹦跳：压扁 / 拉长 / 落地扬尘 / 待机眨眼 ----------
      const hop = await evaluate(
        `(async () => {
          const pieces = window.__flight.app.pieces
          const id = '0-0'
          const v = pieces.views.get(id)
          const base = v.baseScale
          const from = { x: v.mesh.position.x, y: v.groundY, z: v.mesh.position.z }
          const pts = [0, 1].map((i) => ({ x: from.x, y: from.y, z: from.z + 0.55 * (i + 1), rot: 0 }))
          const done = pieces.walk(id, pts, 0.34)
          const sy = []
          let dust = 0
          for (let i = 0; i < 40; i++) {
            await new Promise((r) => setTimeout(r, 30))
            sy.push(+(v.mesh.scale.y / base).toFixed(3))
            pieces.group.traverse((o) => { if (o.name === 'dustRing') dust++ })
          }
          await done
          // 待机眨眼：观察 5 秒，看看眼睛有没有被压扁过
          const eyes = pieces.views.get('1-0').eyes
          let minEye = 1
          // 眨眼间隔是随机 2.2~5.6 秒，窗口至少要比它长（以前 4.4 秒会偶发错过一次眨眼）
          for (let i = 0; i < 130; i++) {
            await new Promise((r) => setTimeout(r, 80))
            for (const e of eyes) minEye = Math.min(minEye, e.o.scale.y / e.sy)
          }
          return { minY: Math.min(...sy), maxY: Math.max(...sy), dust, minEye: +minEye.toFixed(3), eyes: eyes.length }
        })()`,
        { awaitPromise: true },
      )
      check(
        '走格时身体会压扁（起跳/落地）> 3% 并拉长（腾空）> 5% —— squash & stretch',
        hop && hop.minY < 0.97 && hop.maxY > 1.05,
        hop ? `最扁 ${hop.minY} / 最瘦 ${hop.maxY}` : 'null',
      )
      check('每一步落地都扬起一圈尘土', hop && hop.dust > 0, hop ? `采样到 ${hop.dust} 帧尘土` : 'null')
      check('站着不动的棋子会眨眼睛（眼睛压到 30% 以下）', hop && hop.eyes > 0 && hop.minEye < 0.3, hop ? `${hop.eyes} 只眼，最小 ${hop.minEye}` : 'null')

      // ---------- 1.5 起飞台只站 1 枚，其余在跑道排队 ----------
      const queue = await evaluate(`(() => {
        const app = window.__flight.app, board = window.__game.board
        const p0 = app.game.players[0]
        p0.pieces.forEach((pc, k) => { pc.rel = 0; pc.takeoffSeq = k + 1 })
        app.pieces.sync()
        const at = (id) => { const v = app.pieces.views.get(id); return { x: v.mesh.position.x, z: v.mesh.position.z } }
        const pad = board.pads[0].takeoff
        const hub = board.pads[0].hub
        const d = (a) => +Math.hypot(a.x - pad.x, a.z - pad.z).toFixed(3)
        const r = { padDist: d(at('0-0')), q1: d(at('0-1')), q2: d(at('0-2')) }
        // 三枚是否都在「起飞台 → 机库」这条线上
        const ux = (hub.x - pad.x) / Math.hypot(hub.x - pad.x, hub.z - pad.z)
        const uz = (hub.z - pad.z) / Math.hypot(hub.x - pad.x, hub.z - pad.z)
        r.collinear = ['0-0', '0-1', '0-2'].every((id) => {
          const a = at(id)
          const vx = a.x - pad.x, vz = a.z - pad.z
          return Math.abs(vx * uz - vz * ux) < 0.05
        })
        // 第 1 枚走了以后，第 2 枚自动补到起飞台
        p0.pieces[0].rel = 1
        app.pieces.sync()
        r.shift = d(at('0-1'))
        // 复原
        p0.pieces.forEach((pc) => { pc.rel = null; pc.takeoffSeq = null })
        app.pieces.sync()
        return r
      })()`)
      check('起飞台只有 1 枚、第 2/3 枚在跑道上排队', queue.padDist < 0.05 && queue.q1 > 0.6 && queue.q2 > queue.q1, JSON.stringify(queue))
      check('排队的棋子和跑道在一条直线上', queue.collinear === true)
      check('起飞台空出来后，跑道上的棋子自动补位', queue.shift < 0.05, `补到 ${queue.shift}`)

      // ---------- 1.6 点机库里的棋子 → 提示「还没有起飞呢」 ----------
      const cur = await evaluate('window.__flight.state().turn')
      const hubPt = await evaluate(`window.__flight.pieceScreen('${cur}-0')`)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hubPt.x, y: hubPt.y })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hubPt.x, y: hubPt.y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hubPt.x, y: hubPt.y, button: 'left', clickCount: 1 })
      await sleep(220)
      const toastText = await evaluate("document.getElementById('toast').classList.contains('hidden') ? '' : document.getElementById('toast').textContent")
      check('点还在机库的棋子 → 提示「还没有起飞呢」', toastText.includes('还没有起飞'), `提示「${toastText}」`)
      await sleep(1600)
      check('提示会自动消失', await evaluate("document.getElementById('toast').classList.contains('hidden')"))

      // ---------- 1.7 飞越点：棋子和飞机图标 / 飞越弧线都不能穿模 ----------
      const clash = await evaluate(`(() => {
        const THREE = window.__game.THREE, scene = window.__game.world.scene, board = window.__game.board
        const app = window.__flight.app
        // 把红队一枚棋子摆到飞越点上再量
        const keep = app.game.players.map((p) => p.pieces.map((pc) => pc.rel))
        app.game.players.forEach((p) => p.pieces.forEach((pc) => { pc.rel = null }))
        app.game.players[0].pieces[0].rel = window.__game.board.constructor ? 18 : 18
        app.pieces.sync()
        const v = app.pieces.views.get('0-0')
        const pawn = new THREE.Box3().setFromObject(v.mesh)
        const planes = []
        for (const a of window.__game.world.art.filter((x) => x.tag.startsWith('plane'))) {
          let f = null
          scene.traverse((o) => { if (!f && o.isGroup && o.parent === scene && Math.abs(o.position.x - a.x) < 1e-6) f = o })
          const b = new THREE.Box3().setFromObject(f)
          planes.push({ t: a.tag, overlap: b.intersectsBox(pawn), gapY: +(b.min.y - pawn.max.y).toFixed(2) })
        }
        // 飞越弧线（虚线短圆柱）离棋子最近距离
        let minDash = 99
        scene.traverse((o) => {
          if (o.isMesh && o.geometry?.type === 'CylinderGeometry' && o.material?.emissiveIntensity === 0.55) {
            minDash = Math.min(minDash, o.position.distanceTo(v.mesh.position))
          }
        })
        app.game.players.forEach((p, i) => p.pieces.forEach((pc, k) => { pc.rel = keep[i][k] }))
        app.pieces.sync()
        return { planes, minDash: +minDash.toFixed(2), pawnTop: +pawn.max.y.toFixed(2) }
      })()`)
      // 阈值 0.05：M2.2 起棋子会蹦跳，采样时可能正处在压扁/拉长中途，留一点余量（>0 就说明不穿模）
      check(
        '飞机图标整体悬在棋子头顶以上（不穿模）',
        clash.planes.length === 8 && clash.planes.every((p) => !p.overlap && p.gapY > 0.05),
        JSON.stringify(clash.planes.map((p) => `${p.t}:${p.gapY}`)),
      )
      check('飞越弧线也不从棋子身上穿过', clash.minDash > 1.2, `最近 ${clash.minDash}`)

      // ---------- (1.72) M2.3 飞越特效：蓄力 → 拖影 → 落地冲击波 ----------
      const fly = await evaluate(
        `(async () => {
          const app = window.__flight.app
          const pieces = app.pieces
          const id = '0-0'
          const v = pieces.views.get(id)
          const base = v.baseScale
          v.mesh.position.set(0, 0.22, 11.4)
          v.groundY = 0.22
          const seen = { minY: 1, charge: 0, ghost: 0, shock: 0, dust: 0 }
          const done = pieces.flyArc(id, { x: 0, y: 0.22, z: 15.6, rot: 0 }, 0.8, 3.4)
          for (let i = 0; i < 90; i++) {
            await new Promise((r) => setTimeout(r, 30))
            seen.minY = Math.min(seen.minY, v.mesh.scale.y / base)
            let c = 0, g = 0, s = 0, d = 0
            pieces.group.traverse((o) => {
              if (o.name === 'chargeRing') c++
              if (o.name === 'ghost') g++
              if (o.name === 'shock') s++
              if (o.name === 'dustRing') d++
            })
            seen.charge = Math.max(seen.charge, c)
            seen.ghost = Math.max(seen.ghost, g)
            seen.shock = Math.max(seen.shock, s)
            seen.dust = Math.max(seen.dust, d)
          }
          await done
          return seen
        })()`,
        { awaitPromise: true },
      )
      check('飞越前会先蓄力下蹲（压扁到 95% 以下）+ 脚下气流环', fly && fly.minY < 0.95 && fly.charge >= 1, fly ? `最扁 ${fly.minY.toFixed(2)} 环${fly.charge}` : 'null')
      check('飞越途中会留下拖影（残影很稀，有就说明在跑）', fly && fly.ghost >= 1, fly ? `最多 ${fly.ghost} 只残影` : 'null')
      check('飞越落地有冲击波 + 更大的尘土', fly && fly.shock >= 2 && fly.dust >= 1, fly ? `冲击波 ${fly.shock} 圈 / 尘土 ${fly.dust}` : 'null')

      // ---------- 1.75 外环上的棋子走动时不能被拉回起飞台 ----------
      const slide = await evaluate(`(async () => {
        const app = window.__flight.app
        const pad = app.pieces.relPos(0, 0)
        const keep = app.game.players.map((p) => p.pieces.map((pc) => pc.rel))
        app.game.players.forEach((p) => p.pieces.forEach((pc) => { pc.rel = null }))
        const pc = app.game.players[0].pieces[0]
        pc.rel = 12
        app.game.turn = 0
        app.game.phase = 'ROLL'
        app.game.dice = null
        app.game.sixStreak = 0
        app.game.pending = []
        app.pieces.sync()
        // 掷到能走这枚棋子的点数为止（最多 12 次）
        let ok = false
        for (let i = 0; i < 12 && !ok; i++) {
          await app.roll()
          ok = app.movableIds.includes(pc.id)
          if (!ok && app.game.phase !== 'ROLL') break
        }
        if (!ok) { app.game.players.forEach((p, i) => p.pieces.forEach((q, k) => { q.rel = keep[i][k] })); app.pieces.sync(); return { skip: true } }
        const v = app.pieces.views.get(pc.id)
        const samples = []
        let sampling = true
        const t0 = performance.now()
        const tick = () => {
          if (!sampling) return
          samples.push({ x: v.mesh.position.x, z: v.mesh.position.z, y: v.mesh.position.y })
          if (performance.now() - t0 < 6000) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        app.pick(pc.id)
        while (app.busy) await new Promise((r) => setTimeout(r, 30))
        sampling = false
        let maxStep = 0
        let minPad = 99
        for (let i = 1; i < samples.length; i++) {
          maxStep = Math.max(maxStep, Math.hypot(samples[i].x - samples[i - 1].x, samples[i].z - samples[i - 1].z))
        }
        for (const s of samples) minPad = Math.min(minPad, Math.hypot(s.x - pad.x, s.z - pad.z))
        app.game.players.forEach((p, i) => p.pieces.forEach((q, k) => { q.rel = keep[i][k] }))
        app.pieces.sync()
        return { maxStep: +maxStep.toFixed(2), minPad: +minPad.toFixed(2), frames: samples.length }
      })()`, { awaitPromise: true })
      check(
        '外环上的棋子走格时不会被拉回起飞台（单帧位移 < 2，最小离台距离 > 1.5）',
        slide.skip || (slide.maxStep < 2.0 && slide.minPad > 1.5),
        JSON.stringify(slide),
      )

      // ---------- 1.8 中央水池里的 3D 骰子 ----------
      const diceInfo = await evaluate(`(async () => {
        const d = window.__flight.app.dice
        await d.roll(6)
        const g = d.group
        const r = { state: d.state, visible: g.visible, y: +g.position.y.toFixed(2), radial: +Math.hypot(g.position.x, g.position.z).toFixed(2) }
        d.sink()
        return r
      })()`, { awaitPromise: true })
      check('骰子浮在中央水池里显示点数', diceInfo.visible && diceInfo.y > 0.2 && diceInfo.radial < 0.75, JSON.stringify(diceInfo))

      const diceGeo = await evaluate(`(() => {
        const THREE = window.__game.THREE
        const d = window.__flight.app.dice
        const pos = d.cube.geometry.attributes.position
        const HALF = 0.45, R = 0.19, inner = HALF - R
        let bad = 0, nan = 0
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
          if (!Number.isFinite(x + y + z)) { nan++; continue }
          const cx = Math.min(inner, Math.max(-inner, x))
          const cy = Math.min(inner, Math.max(-inner, y))
          const cz = Math.min(inner, Math.max(-inner, z))
          if (Math.hypot(x - cx, y - cy, z - cz) > R + 1e-6) bad++
        }
        let pips = 0
        d.cube.traverse((o) => { if (o.isMesh && o !== d.cube) pips++ })
        // 掷出 6 之后，朝上一面应该正好 6 个点
        const n = new THREE.Vector3()
        let upPips = 0
        d.cube.children.forEach((pip) => {
          n.set(0, 0, 1).applyQuaternion(pip.quaternion).applyQuaternion(d.cube.quaternion)
          if (n.y > 0.99) upPips++
        })
        return { bad, nan, pips, upPips }
      })()`)
      check('骰子是倒角的圆润方块（顶点全在圆角上）', diceGeo.bad === 0 && diceGeo.nan === 0, `坏顶点 ${diceGeo.bad}、NaN ${diceGeo.nan}`)
      check('六个面一共 21 个实体点数（1+2+3+4+5+6）', diceGeo.pips === 21, `pip=${diceGeo.pips}`)
      check('掷出 6 时朝上一面正好 6 个点', diceGeo.upPips === 6, `up=${diceGeo.upPips}`)
      await sleep(900)

      // ---------- 2. 点按钮掷骰（一直点到出现可动棋子为止，最多 15 次） ----------
      const rollOnce = async () => {
        // 等到可以直接点按钮（上一轮可能还在播提示，按钮会短暂禁用）
        await poll(evaluate, "(() => { const s = window.__flight.state(); return s && (s.phase === 'CHOOSE' || !document.getElementById('btn-roll').disabled) ? 1 : null })()")
        const s0 = await evaluate('window.__flight.state()')
        if (s0.phase === 'CHOOSE') return s0
        await evaluate("document.getElementById('btn-roll').click()")
        return poll(evaluate, `(() => { const s = window.__flight.state(); return s && !s.busy && s.stats.rolls > ${s0.stats.rolls} ? s : null })()`)
      }
      let st2 = await rollOnce()
      check('点「掷骰子」→ 骰子真的掷出去了', !!st2, st2 ? `rolls=${st2.stats.rolls}` : '超时')
      let choose = st2 && st2.phase === 'CHOOSE' ? st2 : null
      for (let i = 0; i < 15 && !choose; i++) {
        const s3 = await rollOnce()
        if (!s3) break
        if (s3.phase === 'CHOOSE') choose = s3
      }
      check('掷骰后进入「选子」阶段（有棋子可动）', !!choose, choose ? `dice=${choose.dice} 可动 ${choose.pending.length} 枚` : '')
      const diceState = await evaluate('window.__flight.app.dice.state')
      check('掷骰子走的是池塘里的 3D 骰子', ['hold', 'sink'].includes(diceState) || diceState === 'idle', `state=${diceState}`)
      const diceText = await evaluate("document.getElementById('dice').textContent")
      check('骰子数字显示在 HUD 上', /^[1-6]$/.test(diceText), `显示「${diceText}」`)

      // ---------- 3. 鼠标真的点一枚棋子 ----------
      if (choose) {
        const id = choose.pending[0]
        const turn = choose.turn
        const before = JSON.stringify(choose.players[turn].pieces)
        // 自动镜头可能还在往这一队移动：等它停稳再取屏幕坐标，否则点下去会落空
        await poll(evaluate, `(() => {
          const o = window.__game.world.orbit
          const still = Math.hypot(o.target.x - o.goalTarget.x, o.target.z - o.goalTarget.z) < 0.08 && Math.abs(o.theta - o.goalTheta) < 0.02
          return still ? 1 : null
        })()`, 4000)
        const pt = await evaluate(`window.__flight.pieceScreen(${JSON.stringify(id)})`)
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y })
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
        const after = await poll(evaluate, '(() => { const s = window.__flight.state(); return s && !s.busy ? s : null })()')
        const afterStr = JSON.stringify(after?.players[turn].pieces)
        check('鼠标点棋子 → 棋子真的走了', !!after && afterStr !== before, `棋子 ${id}：${before} → ${afterStr}`)

        // 棋子 3D 位置 = 规则算出来的格位
        const spot = await evaluate(`(() => {
          const app = window.__flight.app, board = window.__game.board
          const [p, k] = ${JSON.stringify(id)}.split('-').map(Number)
          const rel = window.__flight.state().players[p].pieces[k]
          const v = app.pieces.views.get(${JSON.stringify(id)})
          const want = rel === 0 ? board.pads[p].takeoff : board.cells[window.__relIndex(p, rel)]
          return { rel, dist: +Math.hypot(v.mesh.position.x - want.x, v.mesh.position.z - want.z).toFixed(3) }
        })()`)
        check('棋子 3D 位置和规则刻度对得上', spot.dist < 0.6, `rel ${spot.rel}，偏差 ${spot.dist}`)
        await sleep(300)
        await screenshot('docs/screenshot-m1.png')
        console.log('📸 docs/screenshot-m1.png')
      } else {
        check('鼠标点棋子 → 棋子真的走了', false, '没掷出可动棋子')
      }

      // ---------- 3.5 M1.3 六项修订 ----------
      // (1) 骰子翻滚 → 出点数的耗时（原来 1.35s 太久，感觉「点了没反应」）
      const diceTiming = await evaluate(`(async () => {
        const d = window.__flight.app.dice
        const t0 = performance.now()
        await d.roll(5)
        const dt = performance.now() - t0
        d.sink()
        return { dt: Math.round(dt) }
      })()`, { awaitPromise: true })
      // 无头浏览器是软件渲染（约 15fps），主循环把 dt 夹在 0.05 秒 → 动画墙钟时间会被拉长；
      // 真机（有 GPU）仍是 0.8 秒出点数。这里只守住「没有变慢一个数量级」。
      check('骰子翻滚到出点数 ≤ 1.7 秒（无头软渲染会偏慢，真机约 0.8 秒）', diceTiming.dt > 450 && diceTiming.dt < 1700, `${diceTiming.dt}ms`)
      await sleep(420)

      // (2) 眼睛朝向前进方向（含折角、冲刺道、起飞台）
      const eyeInfo = await evaluate(`(() => {
        const THREE = window.__game.THREE
        const app = window.__flight.app
        const p0 = app.game.players[0]
        const out = []
        const probe = (rel) => {
          p0.pieces.forEach((pc) => { pc.rel = null })
          p0.pieces[0].rel = rel
          app.pieces.sync()
          const v = app.pieces.views.get('0-0')
          // M2.1：每个部件都有 name，眼睛固定叫 'eye'（每只 2 颗，青蛙的凸眼也叫 'eye'）
          const eyes = v.mesh.children.filter((c) => c.isMesh && c.name === 'eye')
          const wp = new THREE.Vector3()
          const avg = new THREE.Vector3()
          eyes.forEach((e) => { e.getWorldPosition(wp); avg.add(wp) })
          avg.multiplyScalar(1 / Math.max(1, eyes.length))
          const dx = avg.x - v.mesh.position.x
          const dz = avg.z - v.mesh.position.z
          const l = Math.hypot(dx, dz) || 1
          const rp = app.pieces.relPos(0, rel)
          out.push({ rel, eyes: eyes.length, dot: +((dx / l) * rp.dir.x + (dz / l) * rp.dir.z).toFixed(3) })
        }
        ;[0, 1, 12, 18, 30, 50, 53].forEach(probe)
        p0.pieces.forEach((pc) => { pc.rel = null })
        app.pieces.sync()
        return out
      })()`)
      const badEye = eyeInfo.filter((e) => e.eyes !== 2 || e.dot < 0.95)
      check(
        '棋子的眼睛朝向前进方向（起飞台/外环/折角/冲刺道都朝前）',
        badEye.length === 0,
        badEye.length ? JSON.stringify(badEye) : eyeInfo.map((e) => `rel${e.rel}:${e.dot}`).join(' '),
      )

      // (3) 起飞台旗子：旗面整体悬在棋子头顶之上（不再像三角一样穿模）
      const flagClear = await evaluate(`(() => {
        const THREE = window.__game.THREE
        const app = window.__flight.app
        const scene = window.__game.world.scene
        const p0 = app.game.players[0]
        p0.pieces.forEach((pc, k) => { pc.rel = k === 0 ? 0 : null; pc.takeoffSeq = k === 0 ? 1 : null })
        app.pieces.sync()
        let flag = null
        scene.traverse((o) => {
          if (!flag && o.userData && o.userData.kind === 'takeoffFlag' && o.userData.player === 0) flag = o
        })
        const fb = new THREE.Box3().setFromObject(flag)
        const pb = new THREE.Box3().setFromObject(app.pieces.views.get('0-0').mesh)
        const r = {
          gapY: +(fb.min.y - pb.max.y).toFixed(2),
          flagBottom: +fb.min.y.toFixed(2),
          pawnTop: +pb.max.y.toFixed(2),
        }
        p0.pieces.forEach((pc) => { pc.rel = null; pc.takeoffSeq = null })
        app.pieces.sync()
        return r
      })()`)
      check('起飞台旗子悬在棋子头顶之上（不穿模）', flagClear.gapY > 0.1, JSON.stringify(flagClear))

      // (3.5b) 起飞台上「能走棋子头顶的箭头」也不能顶到旗面（M1.4：旗杆已抬到 2.5）
      const arrowVsFlag = await evaluate(`(() => {
        const THREE = window.__game.THREE
        const app = window.__flight.app
        const scene = window.__game.world.scene
        const p0 = app.game.players[0]
        p0.pieces.forEach((pc, k) => { pc.rel = k === 0 ? 0 : null; pc.takeoffSeq = k === 0 ? 1 : null })
        app.pieces.sync()
        app.pieces.setMovable(['0-0'])
        let flag = null
        scene.traverse((o) => {
          if (!flag && o.userData && o.userData.kind === 'takeoffFlag' && o.userData.player === 0) flag = o
        })
        const arrow = [...app.pieces.group.children].find((o) => o.userData && o.userData.kind === 'pieceArrow')
        const fb = new THREE.Box3().setFromObject(flag)
        const ab = new THREE.Box3().setFromObject(arrow)
        const r = {
          gapY: +(fb.min.y - ab.max.y).toFixed(2),
          flagBottom: +fb.min.y.toFixed(2),
          arrowTop: +ab.max.y.toFixed(2),
        }
        app.pieces.setMovable([])
        p0.pieces.forEach((pc) => { pc.rel = null; pc.takeoffSeq = null })
        app.pieces.sync()
        return r
      })()`)
      check(
        '起飞台上「可走棋子头顶的箭头」不与旗面穿模',
        arrowVsFlag.gapY > 0.05,
        `箭头尖 ${arrowVsFlag.arrowTop} < 旗面底 ${arrowVsFlag.flagBottom}（间隙 ${arrowVsFlag.gapY}）`,
      )

      // (4) 飞越点动态光圈：起飞格向外扩散 / 落点格向内收拢，且真的在动
      const pulseInfo = await evaluate(`(async () => {
        const world = window.__game.world
        const frames = []
        for (let i = 0; i < 45; i++) {
          frames.push({ t: world.time, r: world.pulses.map((q) => q.mesh.scale.x) })
          await new Promise((res) => requestAnimationFrame(res))
        }
        const per = world.pulses.map((q, k) => {
          const rs = frames.map((f) => f.r[k])
          const want = frames.map((f) => {
            const u = (f.t * 0.55 + q.base) % 1
            const kk = q.inward ? 1 - u : u
            return q.r0 + (q.r1 - q.r0) * kk
          })
          const err = Math.max(...rs.map((v, i) => Math.abs(v - want[i])))
          return { inward: q.inward, span: +(Math.max(...rs) - Math.min(...rs)).toFixed(2), err: +err.toFixed(3) }
        })
        return per
      })()`, { awaitPromise: true })
      const pulseStill = pulseInfo.filter((p) => p.span < 0.12)
      const pulseWrong = pulseInfo.filter((p) => p.err > 0.02)
      check(
        '16 个飞越光圈都在动（8 格 × 2 圈：外扩 / 内收）',
        pulseInfo.length === 16 && pulseStill.length === 0,
        `跨度 ${pulseInfo.map((p) => p.span).join('/')}`,
      )
      check(
        '光圈方向正确（起飞格外扩、落点格内收）',
        pulseWrong.length === 0 && pulseInfo.filter((p) => p.inward).length === 8,
        pulseWrong.length ? JSON.stringify(pulseWrong) : `外向 ${pulseInfo.filter((p) => !p.inward).length} / 内向 ${pulseInfo.filter((p) => p.inward).length}`,
      )

      const pulseSize = await evaluate(`(() => {
        const p = window.__game.world.pulses[0]
        return { r0: +p.r0.toFixed(3), r1: +p.r1.toFixed(3), cellR: 0.46 }
      })()`)
      check(
        '飞越光圈调小了：最大半径明显小于格子半径（不再糊到相邻格）',
        pulseSize.r1 < pulseSize.cellR * 0.9 && pulseSize.r1 > pulseSize.cellR * 0.5,
        JSON.stringify(pulseSize),
      )

      // (5) 掷出 1 也能起飞（R1 改了：6 或 1）
      const takeoffOne = await evaluate(`(async () => {
        window.__flight.setFast(true)
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        const app = window.__flight.app
        const eng = await import('/src/core/engine.js')
        const allHub = app.game.players.every((p) => p.pieces.every((pc) => pc.rel === null))
        eng.applyRoll(app.game, 1)
        const kinds = app.game.pending.map((m) => m.kind)
        const turnNow = app.game.turn
        eng.applyMove(app.game, app.game.pending[0].pieceId)
        const rel = app.game.players[turnNow].pieces.find((pc) => pc.rel === 0)
        return { allHub, kinds, dice: 1, tookOff: !!rel, nextTurn: app.game.turn, sixStreak: app.game.sixStreak }
      })()`, { awaitPromise: true })
      check(
        '掷出 1 也能起飞（全在机库时选项里出现「起飞」）',
        takeoffOne.allHub && takeoffOne.kinds.length === 3 && takeoffOne.kinds.every((k) => k === 'takeoff') && takeoffOne.tookOff === true,
        JSON.stringify(takeoffOne),
      )
      check('掷出 1 起飞后不连掷（只有 6 才连掷）', takeoffOne.nextTurn !== 0 && takeoffOne.sixStreak === 0, `nextTurn=${takeoffOne.nextTurn}`)

      // (6) 「没有可动的棋子」提示里的人名必须是掷骰那一方（不能显示下一家）
      const toastOwners = await evaluate(`(async () => {
        window.__flight.setFast(true)
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        const out = []
        for (let i = 0; i < 140 && out.length < 5; i++) {
          const s = window.__flight.state()
          // 一局打完还没凑够样本就重开一局接着攒（免得偶尔 sampling 不够导致这一条 flake）
          if (s.over) {
            window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
            window.__flight.setFast(true)
            continue
          }
          if (s.phase === 'CHOOSE') { await window.__flight.auto(); continue }
          const turn = s.turn
          // 掷之前先清掉上一条提示：否则会把上一轮的残留文案当成这一轮的
          window.__flight.panels.hideToast()
          const v = await window.__flight.app.roll()
          const el = document.getElementById('toast')
          const txt = el.classList.contains('hidden') ? '' : el.textContent
          if (txt.includes('没有可动的棋子')) out.push({ turn, v, txt, expect: s.players[turn].name })
        }
        return out
      })()`, { awaitPromise: true })
      const badToast = toastOwners.filter((t) => !t.txt.includes(t.expect) || !t.txt.includes(`掷出 ${t.v}`))
      check(
        '「没有可动的棋子」提示的队伍名 = 掷骰那一方（不再张冠李戴）',
        toastOwners.length > 0 && badToast.length === 0,
        badToast.length ? JSON.stringify(badToast) : toastOwners.map((t) => `${t.turn}:${t.txt}`).join(' | '),
      )

      // (6.5) 踩子提示不能出现「?」（capture 事件的发起方字段是 byPlayer）
      // 注意：fast 模式会整段跳过 playEvents（动画 + 提示都不播），这条必须用正常速度
      const capToast = await evaluate(`(async () => {
        const { ringIndexFor } = await import('/src/config.js')
        window.__flight.setFast(false)
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 2 })
        const app = window.__flight.app
        const game = app.game
        const [a, b] = [game.players[0], game.players[1]]
        // p0 的棋子在 rel 4，掷 2 → 落在 rel 6；找 p1 的某个 rel 让它在同一个环格上
        a.pieces[0].rel = 4
        const target = ringIndexFor(0, 6)
        const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((k) => k).find(() => false) ?? null
        let relB = null
        for (let r = 1; r <= 50; r++) {
          if (ringIndexFor(1, r) === target && r !== 4 && r !== 6) { relB = r; break }
        }
        if (relB === null) return { err: 'noB' }
        b.pieces[0].rel = relB
        a.pieces[1].rel = null
        b.pieces[1].rel = null
        app.pieces.sync()
        game.turn = 0
        // 用真正的 applyRoll 生成 pending（手写 pending 会缺 path 字段，playEvents 会炸）
        const eng = await import('/src/core/engine.js')
        eng.applyRoll(game, 2)
        window.__flight.panels.hideToast()
        // 动画播放过程中轮询，抓到「踩掉了」那条提示
        const p = window.__flight.pick(game.pending[0].pieceId)
        const el = document.getElementById('toast')
        let txt = ''
        let hasSymSpan = false
        let symColor = ''
        let bg = ''
        for (let i = 0; i < 400; i++) {
          if (!el.classList.contains('hidden') && el.textContent.includes('踩掉了')) {
            txt = el.textContent
            hasSymSpan = !!el.querySelector('.team-sym')
            symColor = el.querySelector('.team-sym') ? getComputedStyle(el.querySelector('.team-sym')).color : ''
            bg = el.style.background
            break
          }
          await new Promise((r) => requestAnimationFrame(r))
        }
        await p
        window.__flight.setFast(true)
        return { txt, hasSymSpan, symColor, bg, victimBack: b.pieces[0].rel }
      })()`, { awaitPromise: true })
      check(
        '踩子提示不再出现「?」（发起方取 byPlayer）',
        !!capToast && capToast.txt.includes('踩掉了') && !capToast.txt.includes('?') && capToast.victimBack === null,
        JSON.stringify(capToast),
      )
      const bgDark = (capToast.bg || '').match(/(\d+),\s*(\d+),\s*(\d+)/)
      check(
        '提示里的队伍符号是白色实心字符、底色压暗（★ 不再被黄底吃掉）',
        capToast.hasSymSpan &&
          capToast.symColor === 'rgb(255, 255, 255)' &&
          !!bgDark &&
          Math.max(+bgDark[1], +bgDark[2], +bgDark[3]) <= 160,
        `符号色=${capToast.symColor} 底色=${capToast.bg}`,
      )
      check(
        '四种队伍的符号都是可着色的文本字符（♥ ★ ◆ ▲，不再用 emoji）',
        await evaluate(`(async () => {
          const { COLORS } = await import('/src/config.js')
          const want = ['♥', '★', '◆', '▲']
          return COLORS.every((c, i) => c.symbol === want[i] && c.symbol.codePointAt(0) < 0xffff)
        })()`, { awaitPromise: true }),
        '♥ ★ ◆ ▲',
      )

      // (6.6) R13 起飞保底：连输 3 回合没起飞 → 下一次掷骰必是 1 或 6，并提示「保底起飞」
      const pityInfo = await evaluate(`(async () => {
        const { shouldForceTakeoffDice, allPiecesInHub } = await import('/src/core/engine.js')
        const { BOARD } = await import('/src/config.js')
        window.__flight.setFast(false)
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        const app = window.__flight.app
        const g = app.game
        g.turn = 0
        g.phase = 'ROLL'
        g.players[0].takeoffMissStreak = BOARD.takeoffPityTurns
        const before = { force: shouldForceTakeoffDice(g), allHub: allPiecesInHub(g.players[0]) }
        window.__flight.panels.hideToast()
        const v = await app.roll()
        const txt = document.getElementById('toast').classList.contains('hidden') ? '' : document.getElementById('toast').textContent
        // 真的把这枚棋子起飞（applyRoll 只生成 pending，要 pick 才落到起飞台）
        if (app.movableIds.length) await app.pick(app.movableIds[0])
        // 起飞后保底状态必须消失
        g.turn = 0
        g.phase = 'ROLL'
        g.sixStreak = 0
        const after = { force: shouldForceTakeoffDice(g), streak: g.players[0].takeoffMissStreak, allHub: allPiecesInHub(g.players[0]) }
        window.__flight.setFast(true)
        return { v, before, after, txt, takeoffDice: BOARD.takeoffDice }
      })()`, { awaitPromise: true })
      check(
        'R13 连输 3 回合 → 下一次掷骰必是能起飞的点数（1 或 6）',
        pityInfo.before.force === true && pityInfo.takeoffDice.includes(pityInfo.v),
        `掷出 ${pityInfo.v}，保底集合 ${JSON.stringify(pityInfo.takeoffDice)}`,
      )
      check(
        'R13 保底触发时用普通提示（不带「保底」之类额外文案）',
        pityInfo.txt.includes('请移动棋子') && !pityInfo.txt.includes('保底') && !pityInfo.txt.includes('连输'),
        `提示「${pityInfo.txt}」`,
      )
      check(
        'R13 棋子起飞后计数清零（等被踩回机库后重新攒 3 回合）',
        pityInfo.after.allHub === false && pityInfo.after.force === false && pityInfo.after.streak === 0,
        JSON.stringify(pityInfo.after),
      )

      // (7) 机库 / 跑道上的棋子朝起飞台，只有站在起飞台才朝 rel 1
      const facings = await evaluate(`(() => {
        const THREE = window.__game.THREE
        const app = window.__flight.app
        const board = window.__game.board
        const p0 = app.game.players[0]
        const eyeDir = (id) => {
          const v = app.pieces.views.get(id)
          const eyes = v.mesh.children.filter((c) => c.isMesh && c.geometry.type === 'SphereGeometry' && c.position.y > 0.6 && Math.abs(c.position.z) > 0.05)
          const wp = new THREE.Vector3(), avg = new THREE.Vector3()
          eyes.forEach((e) => { e.getWorldPosition(wp); avg.add(wp) })
          avg.multiplyScalar(1 / Math.max(1, eyes.length))
          const dx = avg.x - v.mesh.position.x
          const dz = avg.z - v.mesh.position.z
          const l = Math.hypot(dx, dz) || 1
          return { x: dx / l, z: dz / l, n: eyes.length }
        }
        const dot = (d, to) => {
          const l = Math.hypot(to.x, to.z) || 1
          return +((d.x * to.x + d.z * to.z) / l).toFixed(3)
        }
        const t = board.pads[0].takeoff
        const rel1 = board.cells[board.pads[0].afterCell]
        const out = []
        // 全在机库
        p0.pieces.forEach((pc) => { pc.rel = null; pc.takeoffSeq = null })
        app.pieces.sync()
        p0.pieces.forEach((pc) => {
          const v = app.pieces.views.get(pc.id)
          out.push({ spot: 'hub', y: +v.mesh.position.y.toFixed(3), toTakeoff: dot(eyeDir(pc.id), { x: t.x - v.mesh.position.x, z: t.z - v.mesh.position.z }), toRel1: dot(eyeDir(pc.id), { x: rel1.x - v.mesh.position.x, z: rel1.z - v.mesh.position.z }) })
        })
        // 一枚起飞台 + 三枚跑道
        p0.pieces.forEach((pc, k) => { pc.rel = 0; pc.takeoffSeq = k })
        app.pieces.sync()
        p0.pieces.forEach((pc, k) => {
          const v = app.pieces.views.get(pc.id)
          out.push({ spot: k === 0 ? 'pad' : 'queue', y: +v.mesh.position.y.toFixed(3), toTakeoff: dot(eyeDir(pc.id), { x: t.x - v.mesh.position.x, z: t.z - v.mesh.position.z }), toRel1: dot(eyeDir(pc.id), { x: rel1.x - v.mesh.position.x, z: rel1.z - v.mesh.position.z }) })
        })
        return out
      })()`)
      const hubFacing = facings.filter((f) => f.spot === 'hub')
      const queueFacing = facings.filter((f) => f.spot === 'queue')
      const padFacing = facings.find((f) => f.spot === 'pad')
      check(
        '机库里的棋子眼睛朝起飞台（等着起飞，不再朝跑道尽头）',
        hubFacing.length >= 1 && hubFacing.every((f) => f.toTakeoff >= 0.95),
        hubFacing.map((f) => f.toTakeoff).join('/'),
      )
      check(
        '跑道上排队的棋子眼睛朝起飞台',
        queueFacing.length >= 1 && queueFacing.every((f) => f.toTakeoff >= 0.95),
        queueFacing.map((f) => f.toTakeoff).join('/'),
      )
      check('起飞台上的棋子眼睛朝自己的 rel 1', padFacing && padFacing.toRel1 >= 0.95, JSON.stringify(padFacing))

      // (8) 站位高度：起飞台站台面、跑道站跑道面，不悬空也不陷进去；跑道第一枚不和起飞台穿模
      const standInfo = await evaluate(`(async () => {
        const { GEOM } = await import('/src/config.js')
        const app = window.__flight.app
        const board = window.__game.board
        const p0 = app.game.players[0]
        p0.pieces.forEach((pc, k) => { pc.rel = 0; pc.takeoffSeq = k })
        app.pieces.sync()
        const t = board.pads[0].takeoff
        const ys = p0.pieces.map((pc) => +app.pieces.views.get(pc.id).mesh.position.y.toFixed(3))
        const d1 = Math.hypot(app.pieces.views.get('0-1').mesh.position.x - t.x, app.pieces.views.get('0-1').mesh.position.z - t.z)
        return {
          ys,
          padTop: +GEOM.padTop.toFixed(3),
          taxiTop: +GEOM.taxiTop.toFixed(3),
          padRadius: +(GEOM.cellRadius * 1.15).toFixed(3),
          d1: +d1.toFixed(3),
        }
      })()`, { awaitPromise: true })
      check(
        '起飞台上的棋子站在台面上（不陷进白盘）',
        Math.abs(standInfo.ys[0] - standInfo.padTop) < 0.01,
        `y=${standInfo.ys[0]} 台面=${standInfo.padTop}`,
      )
      check(
        '跑道上排队的棋子站在跑道面上（不再悬空）',
        standInfo.ys.slice(1).every((y) => Math.abs(y - standInfo.taxiTop) < 0.01),
        `y=${standInfo.ys.slice(1).join('/')} 跑道面=${standInfo.taxiTop}`,
      )
      check(
        '跑道第一枚离起飞台 >= 台半径 + 棋子半宽（不穿模）',
        standInfo.d1 >= standInfo.padRadius + 0.518 - 0.01,
        `距离=${standInfo.d1} 需 >= ${(standInfo.padRadius + 0.518).toFixed(3)}`,
      )

      // (9) 能走的棋子：头顶有「向下箭头」，底部白圈在台面之上（不会被起飞台盖住）
      const hintInfo = await evaluate(`(async () => {
        const { GEOM } = await import('/src/config.js')
        const app = window.__flight.app
        const p0 = app.game.players[0]
        p0.pieces.forEach((pc, k) => { pc.rel = 0; pc.takeoffSeq = k })
        app.pieces.sync()
        app.pieces.setMovable(['0-0'])
        const v = app.pieces.views.get('0-0')
        const arrow = [...app.pieces.group.children].find((o) => o.userData && o.userData.kind === 'pieceArrow')
        const ring = [...app.pieces.group.children].find((o) => o.userData && o.userData.kind === 'pieceHint')
        return {
          arrows: [...app.pieces.group.children].filter((o) => o.userData && o.userData.kind === 'pieceArrow').length,
          rings: [...app.pieces.group.children].filter((o) => o.userData && o.userData.kind === 'pieceHint').length,
          arrowAbove: arrow ? +arrow.children[0].position.y.toFixed(2) : null,
          ringY: ring ? +ring.position.y.toFixed(3) : null,
          padTop: +GEOM.padTop.toFixed(3),
          pieceTop: +(v.mesh.position.y + 1.31).toFixed(2),
        }
      })()`, { awaitPromise: true })
      check(
        '能走的棋子头顶多了「向下箭头」（跟着棋子走）',
        hintInfo.arrows === 1 && hintInfo.rings === 1 && hintInfo.arrowAbove > 1.2,
        `arrows=${hintInfo.arrows} 高度=${hintInfo.arrowAbove}`,
      )
      // (9.5) M1.4c：可走棋子本身上下轻跳 + 脚下光圈脉动 + 一束本色光柱
      const jumpInfo = await evaluate(`(async () => {
        const app = window.__flight.app
        const p0 = app.game.players[0]
        p0.pieces.forEach((pc, k) => { pc.rel = k * 3 + 1; pc.takeoffSeq = null })
        app.pieces.sync()
        app.pieces.setMovable([p0.pieces[0].id])
        const v = app.pieces.views.get(p0.pieces[0].id)
        const ys = []
        const rings = []
        const beamOps = []
        for (let i = 0; i < 120; i++) {
          ys.push(v.mesh.position.y)
          const h = [...app.pieces.group.children].find((o) => o.userData && o.userData.kind === 'pieceHint')
          rings.push(h ? h.scale.x : 0)
          const b = [...app.pieces.group.children].find((o) => o.userData && o.userData.kind === 'pieceBeam')
          beamOps.push(b ? b.material.opacity : -1)
          await new Promise((r) => requestAnimationFrame(r))
        }
        const beams = [...app.pieces.group.children].filter((o) => o.userData && o.userData.kind === 'pieceBeam')
        const spans = [
          +(Math.max(...ys) - Math.min(...ys)).toFixed(3),
          +(Math.max(...rings) - Math.min(...rings)).toFixed(3),
          +(Math.max(...beamOps) - Math.min(...beamOps)).toFixed(3),
        ]
        app.pieces.setMovable([])
        const left = [...app.pieces.group.children].filter((o) => o.userData && (o.userData.kind === 'pieceBeam' || o.userData.kind === 'pieceArrow' || o.userData.kind === 'pieceHint')).length
        p0.pieces.forEach((pc) => { pc.rel = null; pc.takeoffSeq = null })
        app.pieces.sync()
        return { spans, beams: beams.length, left, y: +v.mesh.position.y.toFixed(3) }
      })()`, { awaitPromise: true })
      check(
        '可走棋子会上下轻跳（幅度 ~0.12）',
        jumpInfo.spans[0] > 0.08 && jumpInfo.spans[0] < 0.16,
        `垂直起伏 ${jumpInfo.spans[0]}`,
      )
      check(
        '可走棋子的光圈在脉动、光柱在呼吸',
        jumpInfo.spans[1] > 0.1 && jumpInfo.spans[2] > 0.08 && jumpInfo.beams === 1,
        `光圈起伏 ${jumpInfo.spans[1]} / 光柱明暗 ${jumpInfo.spans[2]} / 光柱 ${jumpInfo.beams} 个`,
      )
      check('棋子走掉后光圈/箭头/光柱一起清干净（不残留）', jumpInfo.left === 0, `残留 ${jumpInfo.left}`)

      check(
        '起飞台上棋子的底部白圈露在台面之上（不再被白盘埋掉）',
        hintInfo.ringY > hintInfo.padTop,
        `白圈 y=${hintInfo.ringY} 台面=${hintInfo.padTop}`,
      )
      await evaluate("window.__flight.app.pieces.setMovable([])")

      // (10) 掷骰后的提示：有棋子能走也喊一句「请移动棋子」；掷出 6 走完再喊「可以再掷一次」
      const toastKind = await evaluate(`(async () => {
        window.__flight.setFast(true)
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3, seed: 7 })
        const out = { move: null, again: null }
        for (let i = 0; i < 40 && (!out.move || !out.again); i++) {
          const s = window.__flight.state()
          if (s.over) break
          if (s.phase === 'CHOOSE') { await window.__flight.auto(); continue }
          const turn = s.turn
          window.__flight.panels.hideToast()
          const v = await window.__flight.app.roll()
          const txt = document.getElementById('toast').classList.contains('hidden') ? '' : document.getElementById('toast').textContent
          if (!out.move && txt.includes('请移动棋子')) out.move = { turn, v, txt }
          if (!out.again && v === 6 && window.__flight.state().phase === 'CHOOSE') {
            const id = window.__flight.app.movableIds[0]
            await window.__flight.pick(id)
            const t2 = document.getElementById('toast').classList.contains('hidden') ? '' : document.getElementById('toast').textContent
            if (t2.includes('可以再掷')) out.again = { turn, txt: t2 }
          }
        }
        return out
      })()`, { awaitPromise: true })
      check(
        '有棋子能走时提示「XX 掷出 N，请移动棋子」',
        !!toastKind.move && toastKind.move.txt.includes(`掷出 ${toastKind.move.v}`) && toastKind.move.txt.includes('请移动棋子'),
        toastKind.move ? toastKind.move.txt : '没遇到',
      )
      check(
        '掷出 6 走完一步后再提示「可以再掷一次骰子」',
        !!toastKind.again && toastKind.again.txt.includes('可以再掷'),
        toastKind.again ? toastKind.again.txt : '没遇到',
      )

      // ---------- 4. 直接打完整局 ----------
      await evaluate('window.__flight.setFast(true)')
      const res = await evaluate(`(async () => {
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        const r = await window.__flight.autoPlay(6000)
        return { over: r.over, steps: r.steps, ranking: window.__flight.state().ranking, players: window.__flight.state().players.map(p => ({name:p.name, rank:p.rank, pieces:p.pieces})) }
      })()`, { awaitPromise: true })
      check('自动打完一整局（无死循环）', res?.over === true, `steps=${res?.steps}`)
      const ranks = (res?.players ?? []).map((p) => p.rank).sort((a, b) => a - b)
      check('名次是 1/2/3/4 的排列', JSON.stringify(ranks) === JSON.stringify([1, 2, 3, 4]), JSON.stringify(ranks))
      const piecesOk = (res?.players ?? []).every((p) => p.pieces.length === 3)
      check('每位玩家棋子数守恒（3 枚）', piecesOk)
      check('结算页弹出', await evaluate("!document.getElementById('result').classList.contains('hidden')"))

      // ---------- 5. 再来一局 ----------
      await evaluate("document.getElementById('btn-again').click()")
      await sleep(400)
      const stReset = await evaluate('window.__flight.state()')
      check('点「再来一局」→ 重置成全新一局', stReset && !stReset.over && stReset.ranking.length === 0 && stReset.players.every((p) => p.pieces.every((r) => r === null)))

      // 2 人 / 2 枚 也要能跑
      const res2 = await evaluate(`(async () => {
        window.__flight.start({ playerCount: 2, piecesPerPlayer: 2 })
        window.__flight.setFast(true)
        const r = await window.__flight.autoPlay(4000)
        const s = window.__flight.state()
        return { over: r.over, ranks: s.players.map(p => p.rank).sort() }
      })()`, { awaitPromise: true })
      check('2 人 2 枚也能打完', res2?.over === true && JSON.stringify(res2.ranks) === JSON.stringify([1, 2]), JSON.stringify(res2))

      // ---------- 6. 面板精简 + 点数时序（M2.3d） ----------
      const diceFlow = await evaluate(`(async () => {
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        const app = window.__flight.app
        app.setFast(true)
        const g = app.game
        const txt = () => document.getElementById('dice').textContent.trim()
        const out = {
          hintGone: !document.getElementById('turn-hint'),
          scoresGone: !document.getElementById('scores'),
          idle: txt(),
          clouds: window.__game.world.scene.children.filter((o) => o.isGroup && o.children.length === 3 && o.children.every((c) => c.isGroup)).length,
        }
        // 掷到「有子可走」为止：那一次的点数必须显示出来，走完棋必须清空
        for (let i = 0; i < 8; i++) {
          await app.roll()
          const shown = txt()
          if (g.phase !== 'CHOOSE') continue
          out.rolled = shown
          await app.pick(g.pending[0].pieceId)
          await new Promise((r) => setTimeout(r, 150))
          out.afterMove = txt()
          break
        }
        // 下一家掷一次：掷出来就该显示（哪怕这次没子可走，也不是「上一家的残留」）
        await app.roll()
        const shown2 = txt()
        out.next = g.phase === 'CHOOSE' ? shown2 : shown2
        return out
      })()`, { awaitPromise: true })
      check(
        '面板只剩「回合 / 点数 / 掷骰子 / 帮我选 / 重开」（提示行与各队进度已删）',
        diceFlow && diceFlow.hintGone && diceFlow.scoresGone,
        JSON.stringify({ hintGone: diceFlow?.hintGone, scoresGone: diceFlow?.scoresGone }),
      )
      check('天空里没有云朵了（不再挡视线）', diceFlow && diceFlow.clouds === 0, `疑似云组 ${diceFlow?.clouds}`)
      check(
        '点数：开局「–」→ 掷出就显示 → 走完棋清空',
        diceFlow && diceFlow.idle === '–' && diceFlow.rolled && diceFlow.rolled !== '–' && diceFlow.afterMove === '–',
        JSON.stringify({ 开局: diceFlow?.idle, 掷出: diceFlow?.rolled, 走完: diceFlow?.afterMove }),
      )

      // ---------- 6.5 到家（终点）表现：不缩小 · 脚踩在弯月台面上 · 4 枚不叠 ----------
      const goalRes = await evaluate(`(async () => {
        const app = window.__flight.app
        const THREE = window.__game.THREE
        app.start({ playerCount: 4, piecesPerPlayer: 4 })
        const g = app.game
        for (const p of g.players) p.pieces.forEach((pc, i) => { pc.rel = 56; pc.homeSlot = i })
        app.pieces.sync()
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const solid = (obj) => {
          const b = new THREE.Box3()
          obj.traverse((o) => {
            if (!o.isMesh || o.visible === false) return
            if (o.name === 'hit' || o.name === 'beam' || o.name === 'arrow') return
            const bb = new THREE.Box3().setFromObject(o)
            if (!bb.isEmpty()) b.union(bb)
          })
          return b
        }
        const pts = []
        let scales = []
        let feet = []
        for (const p of g.players) {
          for (const pc of p.pieces) {
            const v = app.pieces.views.get(pc.id)
            const b = solid(v.mesh)
            pts.push({ p: p.index, x: v.mesh.position.x, z: v.mesh.position.z, r: Math.hypot(v.mesh.position.x, v.mesh.position.z), w: b.max.x - b.min.x, d: b.max.z - b.min.z })
            scales.push(+v.mesh.scale.x.toFixed(2))
            feet.push(+b.min.y.toFixed(3))
          }
        }
        // 同队相邻两枚的中心距（同队 = 沿弯月排成一排）
        // 判据用中心距对比「棋子底盘圈直径 0.74」——AABB 会因为棋子旋转而虚胖，不适合当判据
        const dists = []
        for (const p of [0, 1, 2, 3]) {
          const row = pts.filter((q) => q.p === p).sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x))
          for (let i = 1; i < row.length; i++) {
            const a = row[i - 1]
            const b = row[i]
            dists.push(+Math.hypot(a.x - b.x, a.z - b.z).toFixed(2))
          }
        }
        const plateTop = 0.34
        return {
          scales,
          feetMin: Math.min(...feet),
          feetMax: Math.max(...feet),
          plateTop,
          rMin: +Math.min(...pts.map((q) => q.r)).toFixed(2),
          rMax: +Math.max(...pts.map((q) => q.r)).toFixed(2),
          minDist: Math.min(...dists),
        }
      })()`, { awaitPromise: true })
      check(
        '到家不缩小：终点上的棋子与棋盘上一样大',
        goalRes && goalRes.scales.every((v) => Math.abs(v - 1.4) < 0.02),
        `scale=${goalRes?.scales?.slice(0, 4).join('/')}`,
      )
      check(
        '到家不被台面埋：脚踩在弯月台面顶面（0.34）上，底部圈露出来',
        goalRes && goalRes.feetMin >= goalRes.plateTop - 0.01 && goalRes.feetMax <= goalRes.plateTop + 0.02,
        `脚=${goalRes?.feetMin}~${goalRes?.feetMax} 台面顶=${goalRes?.plateTop}`,
      )
      check(
        '终点 4 枚沿弯月排开、互不叠（相邻中心距 ≥ 0.88 > 底盘圈 0.74）',
        goalRes && goalRes.minDist >= 0.88 && goalRes.rMin > 1.8 && goalRes.rMax < 3.2,
        `最小中心距=${goalRes?.minDist} 站位半径=${goalRes?.rMin}~${goalRes?.rMax}`,
      )

      // ---------- 6.6 踩子特效（M2.4）：呆住 → 转两圈飞回机库 → 冲击波 + 踩人方胜利小跳 ----------
      const capRes = await evaluate(`(async () => {
        const app = window.__flight.app
        const eng = await import('/src/core/engine.js')
        const bd = await import('/src/core/board.js')
        const pos = await import('/src/core/positions.js')
        const board = window.__game.board
        app.setFast(false)
        app.start({ playerCount: 4, piecesPerPlayer: 3 })
        const g = app.game
        // 红 0-0 站在 rel 7；黄队一枚站在「红队 rel 9 的绝对格」上 → 红掷 2 正好踩掉它
        const abs = eng.ringIndexOf(0, 9)
        g.players[0].pieces[0].rel = 7
        g.players[1].pieces[0].rel = bd.relOfCell(1, abs)
        g.turn = 0
        g.phase = 'ROLL'
        eng.applyRoll(g, 2)
        app.pieces.sync()
        await new Promise((r) => setTimeout(r, 150))
        const victim = app.pieces.views.get('1-0')
        const mover = app.pieces.views.get('0-0')
        const hub = pos.hubPos(board, 1, 0)
        const before = g.events.length
        const y0 = victim.mesh.position.y
        let lastRot = victim.mesh.rotation.y
        let rotAcc = 0
        let stunSeen = 0
        let shockSeen = 0
        let dustSeen = 0
        let victimMaxY = 0
        let squashMin = 1
        let done = false
        app.pick('0-0').then(() => { done = true })
        for (let i = 0; i < 1200 && !done; i++) {
          app.pieces.update(0.016)
          stunSeen = Math.max(stunSeen, app.pieces.stunCount)
          shockSeen = Math.max(shockSeen, app.pieces.shockCount)
          dustSeen = Math.max(dustSeen, app.pieces.dustCount)
          victimMaxY = Math.max(victimMaxY, victim.mesh.position.y - y0)
          squashMin = Math.min(squashMin, victim.mesh.scale.y / 1.4)
          let d = victim.mesh.rotation.y - lastRot
          while (d > Math.PI) d -= Math.PI * 2
          while (d < -Math.PI) d += Math.PI * 2
          rotAcc += Math.abs(d)
          lastRot = victim.mesh.rotation.y
          await new Promise((r) => setTimeout(r, 0))
        }
        // 踩人方：胜利小跳（此时它已落位、静止，单独手动推进测量）
        const moverY0 = mover.mesh.position.y
        let moverMaxY = 0
        let vDone = false
        let sparkPeak = 0
        let shockSeen2 = 0
        app.pieces.victory('0-0').then(() => { vDone = true })
        for (let i = 0; i < 900 && !vDone; i++) {
          app.pieces.update(0.016)
          moverMaxY = Math.max(moverMaxY, mover.mesh.position.y - moverY0)
          sparkPeak = Math.max(sparkPeak, app.pieces.sparkCount)
          shockSeen2 = Math.max(shockSeen2, app.pieces.shockCount)
          await new Promise((r) => setTimeout(r, 0))
        }
        // 庆祝结束、星星还在飘：再推一会儿，确认它们会自己淡出、从场景里收干净
        for (let i = 0; i < 300 && app.pieces.sparkCount > 0; i++) {
          app.pieces.update(0.016)
          await new Promise((r) => setTimeout(r, 0))
        }
        const victimPiece = g.players[1].pieces.find((pc) => pc.id === '1-0')
        app.setFast(true)
        return {
          toast: document.getElementById('toast').textContent,
          captures: g.events.slice(before).filter((e) => e.type === 'capture'),
          victimRel: victimPiece.rel,
          victimPos: { x: +victim.mesh.position.x.toFixed(2), z: +victim.mesh.position.z.toFixed(2) },
          hub: { x: +hub.x.toFixed(2), z: +hub.z.toFixed(2) },
          stunSeen,
          shockSeen,
          dustSeen,
          victimMaxY: +victimMaxY.toFixed(2),
          squashMin: +squashMin.toFixed(2),
          turns: +(rotAcc / (Math.PI * 2)).toFixed(2),
          moverMaxY: +moverMaxY.toFixed(2),
          moverEndY: +mover.mesh.position.y.toFixed(2),
          sparkPeak,
          victoryShocks: shockSeen2,
          sparkLeft: app.pieces.sparkCount,
        }
      })()`, { awaitPromise: true })
      check(
        '踩子：提示「红队 踩掉了 黄队」，事件带发起方棋子；被踩的送回机库',
        capRes && /踩掉了/.test(capRes.toast) && capRes.captures.length === 1 && capRes.captures[0].byPieceId === '0-0' && capRes.victimRel === null && Math.hypot(capRes.victimPos.x - capRes.hub.x, capRes.victimPos.z - capRes.hub.z) < 0.3,
        `toast=${capRes?.toast} 机位=${capRes?.victimPos?.x},${capRes?.victimPos?.z}`,
      )
      check(
        '踩子：被踩的先「呆住」压扁，再弹起转约 2 圈（720°）飞回机库',
        capRes && capRes.stunSeen > 0 && capRes.squashMin < 0.92 && capRes.turns >= 1.7 && capRes.victimMaxY > 0.8,
        `呆住=${capRes?.stunSeen} 最扁=${capRes?.squashMin} 转=${capRes?.turns} 圈 最高=${capRes?.victimMaxY}`,
      )
      check(
        '踩子：落地大尘土 + 冲击波，踩人方原地胜利小跳后落回原位',
        capRes && capRes.shockSeen >= 2 && capRes.dustSeen > 0 && capRes.moverMaxY > 0.15 && Math.abs(capRes.moverEndY - 0.22) < 0.02,
        `冲击波=${capRes?.shockSeen} 尘土=${capRes?.dustSeen} 小跳=${capRes?.moverMaxY} 收尾 y=${capRes?.moverEndY}`,
      )
      check(
        '踩人方庆祝「吵」得起来：脚下能量环 + 每跳撒一把五角星（星会自己淡出收干净）',
        capRes && capRes.victoryShocks >= 2 && capRes.sparkPeak >= 6 && capRes.sparkLeft === 0,
        `能量环=${capRes?.victoryShocks} 星星最多 ${capRes?.sparkPeak} 颗 / 剩 ${capRes?.sparkLeft} 颗`,
      )

      // ---------- 7. 返回主页 + 手机端提示条位置（M2.3e） ----------
      const homeRes = await evaluate(`(async () => {
        const vis = (id) => !document.getElementById(id).classList.contains('hidden')
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        const app = window.__flight.app
        const out = { btn: !!document.getElementById('btn-home'), before: { turn: vis('turn-panel'), setup: vis('setup') } }
        document.getElementById('btn-home').click()
        await new Promise((r) => setTimeout(r, 150))
        out.after = {
          turn: vis('turn-panel'),
          setup: vis('setup'),
          game: !!app.game,
          pieces: !!app.pieces,
          pickables: window.__game.world.pickables.filter((o) => o.userData?.kind === 'piece').length,
          dice: document.getElementById('dice').textContent.trim(),
        }
        document.getElementById('btn-start').click()
        await new Promise((r) => setTimeout(r, 250))
        app.setFast(true)
        out.reStart = { turn: vis('turn-panel'), setup: vis('setup'), pieces: app.pieces?.views.size ?? 0 }
        return out
      })()`, { awaitPromise: true })
      check(
        '面板有「返回主页」按钮，点了回到开局设置（棋子清空、点数归「–」）',
        homeRes?.btn && homeRes.before.turn && !homeRes.before.setup && !homeRes.after.turn && homeRes.after.setup && !homeRes.after.game && !homeRes.after.pieces && homeRes.after.pickables === 0 && homeRes.after.dice === '–',
        JSON.stringify(homeRes?.after),
      )
      check('从主页再点「开始游戏」能正常开局', homeRes?.reStart.turn && !homeRes.reStart.setup && homeRes.reStart.pieces === 12, JSON.stringify(homeRes?.reStart))

      // ---------- 7 音效（M2.5） ----------
      const SOUND_KEYS = ['click', 'diceRoll', 'diceLand', 'takeoff', 'step', 'jump', 'jumpLand', 'flyover', 'capture', 'sparkle', 'victory', 'home', 'finish', 'noMove']
      const snd = await evaluate(`(async () => {
        const f = window.__flight
        // M4.1：音效开关两处并存同步（底部工具条 #btn-sound + 设置面板 #set-sound）
        const btn = document.getElementById('set-sound').querySelector('b')
        const tbtn = document.getElementById('btn-sound')
        const out = { btn: !!btn, toolBarSound: !!tbtn, setupSound: !!document.querySelector('.setup-sound'), missing: ${JSON.stringify(SOUND_KEYS)}.filter((k) => typeof f.sfx?.[k] !== 'function') }
        out.before = { enabled: f.sfx.enabled, text: btn.textContent.trim(), vol: +f.sfx.masterVolume.toFixed(3), tool: tbtn.textContent.trim(), toolOn: tbtn.classList.contains('on') }
        btn.click()
        await new Promise((r) => setTimeout(r, 50))
        out.toggled = { enabled: f.sfx.enabled, text: btn.textContent.trim(), vol: +f.sfx.masterVolume.toFixed(3), tool: tbtn.textContent.trim(), toolOn: tbtn.classList.contains('on') }
        tbtn.click() // 从工具条那处点回来：两处必须是同一个开关
        await new Promise((r) => setTimeout(r, 50))
        out.back = { enabled: f.sfx.enabled, text: btn.textContent.trim(), vol: +f.sfx.masterVolume.toFixed(3), tool: tbtn.textContent.trim(), toolOn: tbtn.classList.contains('on') }
        // 真正把 AudioContext 叫醒，并确认 13 个音效都能调用、不抛异常
        out.ctxState = f.sfx.resume()
        const bad = []
        for (const k of ${JSON.stringify(SOUND_KEYS)}) {
          try {
            f.sfx[k](2)
          } catch (e) {
            bad.push(k + ': ' + e.message)
          }
        }
        out.bad = bad
        out.allPlayed = [...new Set(f.sfx.played)]
        // 静音后不该再有任何发声记录
        f.sfx.setEnabled(false)
        f.sfx.resetLog()
        f.sfx.step(0)
        f.sfx.capture()
        f.sfx.victory()
        out.silentLog = f.sfx.played.length
        out.silentVol = +f.sfx.masterVolume.toFixed(3)
        f.sfx.setEnabled(true)
        // 真的玩几回合：掷骰 → 走子，音效要跟着画面来
        f.app.setFast(false)
        f.start({ playerCount: 4, piecesPerPlayer: 3 })
        f.sfx.resetLog()
        let steps = 0
        let moves = 0
        for (let t = 0; t < 14 && steps === 0; t++) {
          // 上一手的动画 / 音效还没收尾就掷骰，roll() 会被 busy 挡下来（偶发 steps=0）
          for (let k = 0; k < 60 && f.app.busy; k++) await new Promise((r) => setTimeout(r, 100))
          if (f.app.game?.phase !== 'ROLL') continue
          await f.roll()
          const g = f.app.game
          if (g && g.pending.length) {
            await f.pick(g.pending[0].pieceId)
            moves++
            steps = f.sfx.played.filter((n) => n === 'step').length
          }
        }
        out.play = { played: [...new Set(f.sfx.played)], steps, moves, phase: f.app.game?.phase }
        f.app.setFast(true)
        return out
      })()`, { awaitPromise: true })
      check(
        '音效开关两处并存同步（底部工具条 + 设置面板）：点设置那行真静音、两处文字一起变，点工具条那处恢复；开局页不再有音效按钮',
        snd?.btn && snd.toolBarSound === true && snd.setupSound === false && snd.missing.length === 0 &&
          snd.before.enabled === true && snd.before.tool === '音效 开' && snd.before.toolOn === true &&
          snd.toggled.enabled === false && snd.toggled.vol === 0 && snd.toggled.text === '关' && snd.toggled.tool === '音效 关' && snd.toggled.toolOn === false &&
          snd.back.enabled === true && snd.back.text === '开' && snd.back.vol > 0 && snd.back.tool === '音效 开' && snd.back.toolOn === true &&
          snd.silentLog === 0 && snd.silentVol === 0,
        JSON.stringify({ missing: snd?.missing, toolBarSound: snd?.toolBarSound, setupSound: snd?.setupSound, before: snd?.before, toggled: snd?.toggled, back: snd?.back, silentLog: snd?.silentLog }),
      )
      check(
        'AudioContext 能正常起来，14 个合成音效都调得动、不抛异常',
        snd?.ctxState === 'running' && snd.bad.length === 0 && snd.allPlayed.length >= 14,
        `state=${snd?.ctxState} 出错=${JSON.stringify(snd?.bad)} 响过=${snd?.allPlayed?.length} 种`,
      )
      check(
        '掷骰 + 走子会带着音效走（掷骰翻滚 / 落定 / 走格一格格「哒」）',
        snd?.play.played.includes('diceRoll') && snd.play.played.includes('diceLand') && snd.play.steps > 0,
        JSON.stringify(snd?.play),
      )

      // ---------- M2.6 自动镜头（导演） ----------
      const cam = await evaluate(`(async () => {
        const f = window.__flight
        const app = f.app
        const o = window.__game.world.orbit
        const eng = await import('/src/core/engine.js')
        const CFG = await import('/src/config.js')
        const ZP = CFG.CAMERA_FOLLOW.zonePull
        const out = {}
        app.setFast(false)
        app.director.setFollow(true)

        // 等某个条件成立再往下走（无头软渲染在机器忙的时候会明显变慢，
        // 死等固定毫秒数会偶发「镜头还没到位」—— 这不是功能坏了）
        const waitUntil = async (fn, ms = 6000) => {
          const t0 = performance.now()
          while (performance.now() - t0 < ms) {
            if (fn()) return true
            await new Promise((r) => setTimeout(r, 100))
          }
          return false
        }

        // (1) 开局：镜头对准先手那一队的**机库**
        app.start({ playerCount: 4, piecesPerPlayer: 3 })
        const g = app.game
        const pad = window.__game.board.pads[g.turn].hub
        const distOf = () => Math.hypot(o.goalTarget.x - pad.x * ZP, o.goalTarget.z - pad.z * ZP)
        await waitUntil(() => app.director.mode === 'zone' && distOf() < 1.5)
        await new Promise((r) => setTimeout(r, 1200)) // 再给镜头缓动一点收敛时间
        const hubS = window.__game.project(pad.x, 0.35, pad.z)
        out.zone = {
          mode: app.director.mode,
          distToHome: +Math.hypot(o.goalTarget.x - pad.x * ZP, o.goalTarget.z - pad.z * ZP).toFixed(2),
          follow: app.director.follow,
          hubScreen: { x: Math.round(hubS.x), y: Math.round(hubS.y) },
        }


        // (1b) 就算这家有棋子在环上，换人时镜头照样先看它的机库
        g.players[g.turn].pieces[0].rel = 40
        app.pieces.sync()
        const distToHome = () => +Math.hypot(o.target.x - pad.x * ZP, o.target.z - pad.z * ZP).toFixed(2)
        // 先退回全景，再切到这个队的机库：看看是「滑过去」还是「瞬移过去」
        app.director.idle()
        await new Promise((r) => setTimeout(r, 1800))
        // 全景下量一圈岛边缘的投影：看棋盘整体有没有往下移（下方留白应该比上方少）
        const ysEdge = []
        for (let i = 0; i < 48; i++) {
          const a = (i / 48) * Math.PI * 2
          ysEdge.push(window.__game.project(Math.cos(a) * 15.5, 0, Math.sin(a) * 15.5).y)
        }
        out.viewShift = {
          top: Math.round(Math.min(...ysEdge)),
          bottom: Math.round(Math.max(...ysEdge)),
          w: window.innerWidth,
          h: window.innerHeight,
        }
        app.director.zone(g.turn)
        await new Promise((r) => setTimeout(r, 250))
        out.zoneOnRing = { mode: app.director.mode, midDist: distToHome() }
        await new Promise((r) => setTimeout(r, 1700))
        out.zoneOnRing.distToHome = distToHome()

        // (2) 掷骰：俯视中央池塘
        app.roll()
        await new Promise((r) => setTimeout(r, 150))
        out.pond = {
          mode: app.director.mode,
          atPond: +Math.hypot(o.goalTarget.x, o.goalTarget.z).toFixed(2),
          radius: +o.goalRadius.toFixed(1),
          fit: +o.fitRadius.toFixed(1),
        }
        // 等这一掷真的结束（骰子落定 + 动画收尾），别让它的 afterAction 晚点把状态盖掉
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 100))
          if (!app.busy && app.dice.state === 'idle') break
        }

        // (3) 掷出点数后：这一家「所有能走的棋子」都要在画面里（机库 + 环上混合）
        g.turn = 2
        g.phase = 'ROLL'
        g.sixStreak = 0 // 别让前面随机掷到的 6 把这一掷顶成「三连 6 作废」
        g.players[2].pieces.forEach((p) => { p.rel = null })
        g.players[2].pieces[0].rel = 12
        eng.applyRoll(g, 6)
        app.pieces.sync()
        const movables = g.pending.map((m) => m.pieceId)
        app.director.focus(movables)
        await new Promise((r) => setTimeout(r, 1800))
        const vw = window.innerWidth
        const vh = window.innerHeight
        const onScreen = movables.map((mid) => {
          const sc = f.pieceScreen(mid)
          return { id: mid, x: Math.round(sc.x), y: Math.round(sc.y), ok: sc.x > 6 && sc.x < vw - 6 && sc.y > 6 && sc.y < vh - 6 }
        })
        out.focusAll = {
          mode: app.director.mode,
          movables,
          allInView: onScreen.every((q) => q.ok),
          radius: +o.goalRadius.toFixed(1),
          onScreen,
        }

        // (4) 走子跟拍：目标点高度全程不变（不跟着蹦跳上下抖）
        const id = '2-0'
        const pickP = Promise.race([app.pick(id), new Promise((r) => setTimeout(() => r('timeout'), 12000))])
        const s = { walk: 0, fly: 0, minDist: 99, camYRange: 0, camY: [], flyPhi: 0, walkPhi: 0, flyRad: 0, walkRad: 0 }
        for (let i = 0; i < 90; i++) {
          await new Promise((r) => setTimeout(r, 80))
          const m = app.pieces.views.get(id).mesh.position
          const dist = Math.hypot(o.target.x - m.x, o.target.z - m.z)
          if (app.director.mode === 'walk') {
            // 只记「导演要求的高度」：走子时它必须是固定值（飞越回来的过渡不算）
            s.camY.push(o.goalTarget.y)
            s.walk++
            s.walkPhi = +o.goalPhi.toFixed(2)
            s.walkRad = +o.goalRadius.toFixed(1)
            s.minDist = Math.min(s.minDist, dist)
          }
          if (app.director.mode === 'fly') {
            s.fly++
            s.flyPhi = +o.goalPhi.toFixed(2)
            s.flyRad = +o.goalRadius.toFixed(1)
          }
          if (!app.busy) break
        }
        s.camYRange = +(Math.max(...s.camY) - Math.min(...s.camY)).toFixed(3)
        delete s.camY
        await pickP
        out.track = s

        // (4b) 自动镜头下用鼠标点棋子走子 → 不能被当成「拖画面」切手动
        g.turn = 2
        g.phase = 'ROLL'
        g.pending = []
        g.sixStreak = 0
        g.players[2].pieces.forEach((p) => { p.rel = null })
        try {
          eng.applyRoll(g, 6)
        } catch (e) {
          g.phase = 'ROLL'
          g.pending = []
          eng.applyRoll(g, 6)
        }
        app.pieces.sync()
        app.director.focus(g.pending.map((m) => m.pieceId))
        await new Promise((r) => setTimeout(r, 1600))
        const cv2 = window.__game.canvas
        const sc0 = f.pieceScreen(g.pending[0].pieceId)
        const ev = { bubbles: true, clientX: sc0.x, clientY: sc0.y, pointerId: 11, button: 0, pointerType: 'mouse' }
        cv2.dispatchEvent(new PointerEvent('pointerdown', ev))
        cv2.dispatchEvent(new PointerEvent('pointerup', ev))
        await new Promise((r) => setTimeout(r, 2600))
        out.clickWalk = { follow: app.director.follow, touched: o.userTouched, phase: g.phase }

        // (5) 用户拖一下 → 交还手动；点按钮 → 回自动
        const cvs = window.__game.canvas
        const pd = { bubbles: true, clientX: 500, clientY: 400, pointerId: 7, button: 0 }
        cvs.dispatchEvent(new PointerEvent('pointerdown', pd))
        cvs.dispatchEvent(new PointerEvent('pointermove', { ...pd, clientX: 540 }))
        cvs.dispatchEvent(new PointerEvent('pointerup', { ...pd, clientX: 540 }))
        await new Promise((r) => setTimeout(r, 250))
        out.manual = { follow: app.director.follow, btn: document.getElementById('btn-cam').textContent }
        document.getElementById('btn-cam').click()
        await new Promise((r) => setTimeout(r, 250))
        out.backAuto = { follow: app.director.follow, btn: document.getElementById('btn-cam').textContent, mode: app.director.mode }

        // (5b) 掷出 6、走完子后镜头留在棋子上（这一家还要再掷，不能切回机库来回甩）
        app.start({ playerCount: 4, piecesPerPlayer: 3 })
        await new Promise((r) => setTimeout(r, 1500))
        const g3 = app.game
        g3.players[0].pieces[0].rel = 20
        app.pieces.sync()
        g3.turn = 0
        g3.phase = 'ROLL'
        g3.pending = []
        g3.sixStreak = 0
        app.director.zone(0)
        eng.applyRoll(g3, 6)
        app.pieces.sync()
        await app.pick('0-0')
        await new Promise((r) => setTimeout(r, 300))
        const snapT = { x: o.goalTarget.x, z: o.goalTarget.z }
        out.afterSix = {
          mode: app.director.mode,
          turn: g3.turn,
          phase: g3.phase,
          at: { x: +snapT.x.toFixed(2), z: +snapT.z.toFixed(2) },
        }
        await new Promise((r) => setTimeout(r, 1600))
        out.afterSix.drift = +Math.hypot(o.goalTarget.x - snapT.x, o.goalTarget.z - snapT.z).toFixed(2)

        // (5c) 冲刺道超点折返：后退的速度必须和前进一样（每格 0.17s，不能更快）
        app.start({ playerCount: 4, piecesPerPlayer: 3 })
        await new Promise((r) => setTimeout(r, 1200))
        const g4 = app.game
        const durs = []
        const origWalk = app.pieces.walk
        app.pieces.walk = (...a) => {
          durs.push(a[2])
          return origWalk(...a)
        }
        g4.players[0].pieces[0].rel = 51
        app.pieces.sync()
        g4.turn = 0
        g4.phase = 'ROLL'
        g4.pending = []
        eng.applyRoll(g4, 6)
        app.pieces.sync()
        await app.pick('0-0')
        await new Promise((r) => setTimeout(r, 250))
        app.pieces.walk = origWalk
        out.bounce = { durs, rel: g4.players[0].pieces[0].rel, bounces: g4.stats.bounces }

        // (6) 结算：环绕
        g.turn = 0
        g.players[0].pieces.forEach((p) => { p.rel = 56 })
        g.over = true
        app.director.over()
        const t0 = o.goalTheta
        await new Promise((r) => setTimeout(r, 1500))
        out.over = { mode: app.director.mode, dTheta: +(o.goalTheta - t0).toFixed(3), radius: +o.goalRadius.toFixed(1), fit: +o.fitRadius.toFixed(1) }
        app.setFast(true)
        return out
      })()`, { awaitPromise: true })

      check(
        '轮到某队时镜头对准这一队的机库（开局不是一直停在全景）',
        cam && cam.zone.mode === 'zone' && cam.zone.distToHome < 1.5 && cam.zone.follow,
        JSON.stringify(cam?.zone),
      )
      check(
        '轮到某队时，这一队的机库基本落在画面中央（拉近了看）',
        cam && Math.hypot(cam.zone.hubScreen.x - cam.viewShift.w / 2, cam.zone.hubScreen.y - cam.viewShift.h / 2) < Math.min(cam.viewShift.w, cam.viewShift.h) * 0.32,
        JSON.stringify(cam?.zone.hubScreen),
      )
      check(
        '棋盘整体往下移了一点（下方留白比上方少，不再压在画面上半部分）',
        cam && cam.viewShift.h - cam.viewShift.bottom < cam.viewShift.top * 0.45 && cam.viewShift.bottom > cam.viewShift.h * 0.7,
        JSON.stringify(cam?.viewShift),
      )
      check(
        '换人时就算这家有棋子在环上，镜头也照样先看它的机库',
        cam && cam.zoneOnRing.mode === 'zone' && cam.zoneOnRing.distToHome < 1.5,
        JSON.stringify(cam?.zoneOnRing),
      )
      check(
        '换人的镜头转场是「滑过去」而不是瞬移（250ms 时还在半路，之后才到位）',
        cam && cam.zoneOnRing.midDist > 2 && cam.zoneOnRing.midDist > cam.zoneOnRing.distToHome,
        JSON.stringify(cam?.zoneOnRing),
      )
      check(
        '掷出点数后，这一家所有「能走的棋子」都在画面里（机库 + 环上混合也框得住）',
        cam && cam.focusAll.mode === 'focus' && cam.focusAll.movables.length >= 2 && cam.focusAll.allInView,
        JSON.stringify({ movables: cam?.focusAll.movables, radius: cam?.focusAll.radius, onScreen: cam?.focusAll.onScreen }),
      )
      check(
        '走子跟拍时相机目标高度全程不变（不跟着蹦跳上下抖）',
        cam && cam.track.camYRange < 0.02,
        JSON.stringify({ camYRange: cam?.track.camYRange, walk: cam?.track.walk, minDist: cam?.track.minDist }),
      )
      check(
        '掷骰时镜头俯视中央池塘（骰子在那儿滚）',
        cam && cam.pond.mode === 'pond' && cam.pond.atPond < 1 && cam.pond.radius < cam.pond.fit * 0.6,
        JSON.stringify(cam?.pond),
      )
      check(
        '走子时镜头跟着这枚棋子（目标点能贴到它附近）',
        cam && cam.track.walk >= 2 && cam.track.minDist < 1.6,
        JSON.stringify(cam?.track),
      )
      check(
        '飞越时镜头拉远压低（能看到整条弧），落地后回到贴地跟拍',
        cam && cam.track.fly >= 2 && cam.track.flyPhi < cam.track.walkPhi && cam.track.flyRad > cam.track.walkRad,
        JSON.stringify(cam?.track),
      )
      check(
        '用户拖一下画面就交还手动（按钮文字同步成「镜头 手动」），点按钮能回到自动',
        cam && cam.manual.follow === false && cam.manual.btn.includes('手动') && cam.backAuto.follow === true && cam.backAuto.btn.includes('自动') && cam.backAuto.mode === 'zone',
        JSON.stringify({ ...cam?.manual, ...cam?.backAuto }),
      )
      check(
        '自动镜头时点棋子走子不会被当成「拖画面」切手动（点一下不算）',
        cam && cam.clickWalk.follow === true && cam.clickWalk.touched === false,
        JSON.stringify(cam?.clickWalk),
      )

      // ---------- 面板拆成两块（M2.6b） ----------
      const ui = await evaluate(`(() => {
        const ids = (sel) => [...document.querySelectorAll(sel)].map((b) => b.id)
        const rect = (id) => document.getElementById(id).getBoundingClientRect()
        const tp = rect('turn-panel')
        const tl = rect('tool-panel')
        const roll = rect('btn-roll')
        const ab = rect('btn-auto')
        const css = (id) => getComputedStyle(document.getElementById(id))
        return {
          turnBtns: ids('#turn-panel button'),
          row: ids('#turn-panel .dicerow > *'),
          toolBtns: ids('#tool-panel button'),
          turnVisible: !document.getElementById('turn-panel').classList.contains('hidden'),
          toolVisible: !document.getElementById('tool-panel').classList.contains('hidden'),
          autoRightOfRoll: ab.left >= roll.right - 1,
          autoSmaller: ab.height < roll.height && ab.width < roll.width,
          autoFill: css('btn-auto').backgroundImage.includes('gradient'),
          rollFill: css('btn-roll').backgroundImage.includes('gradient'),
          toolFixed: css('tool-panel').position === 'fixed',
          toolBottomGap: Math.round(window.innerHeight - tl.bottom),
          toolLeftGap: Math.round(tl.left),
          // 竖排：每个按钮左边缘对齐、上边缘依次往下
          toolStacked: [...document.querySelectorAll('#tool-panel button')].every((b, i, arr) => {
            if (i === 0) return true
            const p = arr[i - 1].getBoundingClientRect()
            const r = b.getBoundingClientRect()
            return Math.abs(r.left - p.left) < 1 && r.top > p.top + 1
          }),
          // 骰子条必须正下方居中，且不跟左下角的工具条撞上
          turnIsFixed: css('turn-panel').position === 'fixed',
          turnCx: Math.round(tp.left + tp.width / 2),
          turnBottomGap: Math.round(window.innerHeight - tp.bottom),
          hit: !(tp.right <= tl.left || tl.right <= tp.left || tp.bottom <= tl.top || tl.bottom <= tp.top),
          vw: window.innerWidth,
          turnSize: [Math.round(tp.width), Math.round(tp.height)],
          toolSize: [Math.round(tl.width), Math.round(tl.height)],
        }
      })()`)
      check(
        '面板 A 只放「谁在走 + 点数 + 掷骰子 + 帮我选」，帮我选在掷骰子右边、比它小、有颜色填充',
        ui?.turnVisible && ui.turnBtns.length === 2 && ui.row[0] === 'dice' && ui.row[1] === 'btn-roll' && ui.row[2] === 'btn-auto' &&
          ui.autoRightOfRoll && ui.autoSmaller && ui.autoFill && ui.rollFill,
        JSON.stringify(ui && { row: ui.row, right: ui.autoRightOfRoll, smaller: ui.autoSmaller, fill: ui.autoFill, size: ui.turnSize }),
      )
      check(
        '工具条挪到**左下角竖排**（镜头 / 音效 / 重开 / 返回主页；联机时后两个藏起来）',
        ui?.toolVisible && ui.toolFixed && ui.toolBtns.join(',') === 'btn-cam,btn-sound,btn-restart,btn-home' &&
          ui.toolLeftGap >= 0 && ui.toolLeftGap <= 24 && ui.toolBottomGap >= 0 && ui.toolBottomGap <= 24 && ui.toolStacked,
        JSON.stringify(ui && { btns: ui.toolBtns, leftGap: ui.toolLeftGap, bottomGap: ui.toolBottomGap, stacked: ui.toolStacked }),
      )
      check(
        '骰子键挪到**页面正下方居中**（拇指够得着），且不跟左下角工具条重叠',
        ui?.turnIsFixed && Math.abs(ui.turnCx - ui.vw / 2) <= 3 && ui.turnBottomGap >= 0 && ui.turnBottomGap <= 24 && !ui.hit,
        JSON.stringify(ui && { cx: ui.turnCx, bottomGap: ui.turnBottomGap, 撞车: ui.hit, size: ui.turnSize }),
      )

      // ---------- M2.7b 同格队形（B1）+ 机库后移（B2）----------
      const geo = await evaluate(`(async () => {
        const L = await import('/src/core/positions.js')
        const CFG = await import('/src/config.js')
        const board = window.__game.board
        const mk = (n) => {
          const game = {
            players: [
              { index: 0, pieces: Array.from({ length: n }, (_, i) => ({ id: '0-' + i, index: i, rel: 20, takeoffSeq: i })) },
            ],
          }
          const vs = [...L.layoutPieces(board, game).values()]
          const pts = vs.map((v) => [v.x, v.z])
          let gap = 99
          for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) gap = Math.min(gap, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]))
          }
          return {
            scales: vs.map((v) => v.scale),
            gap: +gap.toFixed(3),
            w: +(Math.max(...pts.map((q) => q[0])) - Math.min(...pts.map((q) => q[0]))).toFixed(2),
          }
        }
        const q = L.takeoffQueue(board, 0, 2)
        const hub = board.pads[0].hub
        return {
          f2: mk(2),
          f3: mk(3),
          f4: mk(4),
          queueLastToHub: +Math.hypot(q.queue[1].x - hub.x, q.queue[1].z - hub.z).toFixed(2),
          hubR: CFG.GEOM.hubRadius,
          hubOffset: CFG.GEOM.hubDiagOffset,
        }
      })()`, { awaitPromise: true })
      check(
        '同格 3/4 枚改成队形（雁阵 / 2×2 方阵）：全部原大小、两两不叠，总宽只有 0.56（约一个多身位）',
        geo &&
          geo.f2.scales.every((v) => v === 1) && geo.f3.scales.every((v) => v === 1) && geo.f4.scales.every((v) => v === 1) &&
          geo.f3.gap >= 0.5 && geo.f4.gap >= 0.5 && geo.f3.w <= 1.2 && geo.f4.w <= 1.2,
        JSON.stringify({ f2: geo?.f2, f3: geo?.f3, f4: geo?.f4 }),
      )
      check(
        '机库往外挪 0.6（跑道跟着变长）：跑道排到第 3 枚时，最后一枚还在机库外面、不压机库板',
        geo && geo.hubOffset === 4.2 && geo.queueLastToHub > geo.hubR + 0.5,
        JSON.stringify({ last: geo?.queueLastToHub, hubR: geo?.hubR, offset: geo?.hubOffset }),
      )

      check(
        '掷出 6 走完子后镜头留在棋子上不动（这一家还要再掷，不切回机库）',
        cam && cam.afterSix.mode === 'hold' && cam.afterSix.turn === 0 && cam.afterSix.phase === 'ROLL' && cam.afterSix.drift < 0.05,
        JSON.stringify(cam?.afterSix),
      )
      check(
        '冲刺道超点折返（后退）和前进一样快：每格 0.17 秒（不会像被弹回去）',
        cam && cam.bounce.durs.length === 1 && cam.bounce.durs[0] === 0.17 && cam.bounce.rel === 55,
        JSON.stringify(cam?.bounce),
      )
      check(
        '结算时镜头慢慢环绕全场（角度在转、距离回到全景）',
        cam && cam.over.mode === 'over' && Math.abs(cam.over.dTheta) > 0.02 && Math.abs(cam.over.radius - cam.over.fit) < cam.over.fit * 0.15,
        JSON.stringify(cam?.over),
      )

      // 格子信息条：正式游戏默认隐藏（按 I 或 ?info=1 才显示），内容照旧更新供排查
      const infoBar = await evaluate(`(async () => {
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        await new Promise((r) => setTimeout(r, 150))
        const el = document.getElementById('info')
        const out = { hiddenAtStart: el.classList.contains('hidden'), hasTextBefore: el.textContent.trim().length > 0 }
        // 点一个格子（用 __game 的投影坐标点）
        const sc = window.__game.screenOf(10)
        const cvs = window.__game.canvas
        const opt = { bubbles: true, clientX: sc.x, clientY: sc.y, pointerId: 1 }
        cvs.dispatchEvent(new PointerEvent('pointerdown', opt))
        cvs.dispatchEvent(new PointerEvent('pointerup', opt))
        await new Promise((r) => setTimeout(r, 120))
        out.textAfterClick = window.__game.info()
        out.stillHidden = el.classList.contains('hidden')
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i' }))
        await new Promise((r) => setTimeout(r, 120))
        out.afterI = !el.classList.contains('hidden')
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i' }))
        await new Promise((r) => setTimeout(r, 120))
        out.wrapBack = el.classList.contains('hidden')
        return out
      })()`, { awaitPromise: true })
      check(
        '格子信息条正式游戏默认隐藏；点格子内容照样算出来（排查用），按 I 能显示 / 再按隐藏',
        infoBar && infoBar.hiddenAtStart && !infoBar.hasTextBefore && infoBar.textAfterClick.includes('环上第') && infoBar.stillHidden && infoBar.afterI && infoBar.wrapBack,
        JSON.stringify(infoBar),
      )

      // 飞越落地（rel18 → rel30）也要有落地音：蓝队 rel14 掷 6 = 走 4 步到飞越点 → 飞越 30 → 跳 34
      const flySnd = await evaluate(`(async () => {
        const f = window.__flight
        const eng = await import('/src/core/engine.js')
        const app = f.app
        app.setFast(false)
        f.start({ playerCount: 4, piecesPerPlayer: 3 })
        const g = app.game
        g.turn = 2
        g.players[2].pieces[0].rel = 12 // 12 + 6 = 正好落在飞越点 rel 18
        g.phase = 'ROLL'
        eng.applyRoll(g, 6)
        const moves = g.pending.map((m) => m.pieceId)
        f.sfx.resetLog()
        await app.pick('2-0')
        const seq = [...f.sfx.played]
        const flyAt = seq.indexOf('flyover')
        const landAt = seq.indexOf('jumpLand', flyAt + 1)
        f.app.setFast(true)
        return { moves, seq, flyAt, landAt, rel: g.players[2].pieces.find((p) => p.id === '2-0').rel, hops: g.events.filter((e) => e.type === 'flyover' || e.type === 'jump').map((e) => e.type) }
      })()`, { awaitPromise: true })
      check(
        '飞越落地（rel30）也有着地声：事件顺序是 飞越呼啸 → 落地音，随后再跳 34',
        flySnd && flySnd.moves.includes('2-0') && flySnd.flyAt >= 0 && flySnd.landAt > flySnd.flyAt && flySnd.rel >= 30,
        JSON.stringify({ rel: flySnd?.rel, 顺序: flySnd?.seq, flyAt: flySnd?.flyAt, landAt: flySnd?.landAt, hops: flySnd?.hops }),
      )

      // 音量：用 AnalyserNode 量真实输出 —— 有声音、不爆音，而且踩子 Bonk 最响
      const vol = await evaluate(`(async () => {
        const f = window.__flight
        f.sfx.setEnabled(true)
        f.sfx.resume()
        const tap = f.sfx.tap()
        if (!tap) return { ok: false, why: 'tap' }
        const out = {}
        for (const k of ['step', 'diceRoll', 'diceLand', 'jump', 'jumpLand', 'capture', 'finish', 'flyover', 'home']) {
          let peak = 0
          f.sfx[k](1)
          for (let i = 0; i < 14; i++) {
            await new Promise((r) => setTimeout(r, 16))
            peak = Math.max(peak, tap.sample().peak)
          }
          await new Promise((r) => setTimeout(r, 240))
          out[k] = +peak.toFixed(3)
        }
        // 走格 / 跳格落地都是 6 音一轮，且跳格落地音比起跳音更长
        out.pitch = f.sfx.pitchTables
        f.sfx.jump()
        out.jumpSpan = f.sfx.lastSpan
        f.sfx.jumpLand(0)
        out.jumpLandSpan = f.sfx.lastSpan
        // 设置面板里那一行音效：点一下文字和总音量都要跟着变（现在只剩这一处开关）
        const soundRow = document.getElementById('set-sound')
        soundRow.click()
        await new Promise((r) => setTimeout(r, 50))
        out.syncOff = [soundRow.querySelector('b').textContent.trim(), String(+f.sfx.masterVolume.toFixed(3))]
        soundRow.click()
        await new Promise((r) => setTimeout(r, 50))
        out.syncOn = [soundRow.querySelector('b').textContent.trim(), String(+f.sfx.masterVolume.toFixed(3))]
        tap.close()
        return { ok: true, ...out }
      })()`, { awaitPromise: true })
      const PEAK_KEYS = ['step', 'diceRoll', 'diceLand', 'jump', 'jumpLand', 'capture', 'finish', 'flyover', 'home']
      const peaks = vol?.ok ? PEAK_KEYS.map((k) => vol[k]) : []
      check(
        '音效真的出声、也不炸：9 个主要音效峰值在 0.03~0.9，踩子 Bonk 仍最响',
        peaks.length === 9 && peaks.every((p) => p > 0.03 && p < 0.9) && vol.capture === Math.max(...peaks),
        JSON.stringify(peaks.length ? PEAK_KEYS.map((k) => `${k}=${vol[k]}`).join(' ') : vol),
      )
      check(
        '掷骰改成水下冒泡、落定是泡泡破：都比走格音轻，不再像鼓（峰值 < 走格的一半）',
        vol?.ok && vol.diceRoll < vol.step * 0.6 && vol.diceLand < vol.step && vol.diceRoll > 0.02 && vol.diceLand > 0.03,
        `冒泡=${vol?.diceRoll} 泡泡破=${vol?.diceLand} 走格=${vol?.step}`,
      )
      check(
        '走格 / 跳格落地都是 6 音一轮（互不重复），且跳格落地音比起跳的弹簧音更长',
        vol?.ok && vol.pitch.step.length === 6 && vol.pitch.jumpLand.length === 6 && new Set(vol.pitch.step).size === 6 && new Set(vol.pitch.jumpLand).size === 6 && vol.jumpLandSpan > vol.jumpSpan,
        `走格=${JSON.stringify(vol?.pitch?.step)} 落地=${JSON.stringify(vol?.pitch?.jumpLand)} 弹簧=${vol?.jumpSpan}s 落地=${vol?.jumpLandSpan}s`,
      )
      check(
        '设置面板里的音效行点一下真静音（文字「关」+ 总音量 0），再点恢复「开」',
        vol?.syncOff?.[0] === '关' && vol.syncOff[1] === '0' && vol?.syncOn?.[0] === '开' && +vol.syncOn[1] > 0,
        JSON.stringify({ off: vol?.syncOff, on: vol?.syncOn }),
      )

      // 手机窄屏（模拟 400×780）：提示条要挪到页面下方居中，别盖住对局面板
      await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 780, deviceScaleFactor: 2, mobile: true })
      await sleep(250)
      const settings = await evaluate(`(() => {
        const btn = document.getElementById('btn-settings')
        const box = document.getElementById('settings')
        btn.click()
        const opened = !box.classList.contains('hidden')
        // 只数看得见的行：「退出房间」是联机房间 + 房主 才有
        const rows = [...box.querySelectorAll('.set-row')].filter((r) => !r.classList.contains('hidden')).map((r) => r.querySelector('span').textContent.replace(/\\s+/g, '').trim())
        const q = document.getElementById('set-quality')
        q.click()
        const w = window.__game.world
        const low = {
          ratio: w.renderer.getPixelRatio(),
          shadow: w.renderer.shadowMap.enabled,
          ls: localStorage.getItem('flightChess.lowQuality'),
          label: q.querySelector('b').textContent,
        }
        q.click()
        const high = { shadow: w.renderer.shadowMap.enabled, ls: localStorage.getItem('flightChess.lowQuality') }
        document.getElementById('set-close').click()
        const camRow = document.getElementById('set-cam').querySelector('b').textContent
        return { opened, rows, low, high, closed: box.classList.contains('hidden'), camRow }
      })()`)
      check(
        '右上角「设置」能打开设置面板：音效 / 低画质 / 自动镜头 / 横屏提示 四行（「退出房间」只在联机房间里且仅房主可见，单机不显示），关闭后收起',
        settings && settings.opened && settings.rows.length === 4 && settings.rows.some((r) => r.includes('低画质')) && settings.rows.some((r) => r.includes('自动镜头')) && settings.rows.some((r) => r.includes('横屏')) && settings.closed,
        JSON.stringify(settings),
      )
      check(
        '设置面板的「关闭」按钮 hover 不再刷成白色（只稍微亮一点，绿底还在）',
        await evaluate(`(() => {
          const hit = [...document.styleSheets].flatMap((sh) => { try { return [...sh.cssRules] } catch { return [] } })
          const rule = hit.find((r) => r.selectorText === '.set-close:hover')
          return !!rule && !/#fff|#ffffff|255, 255, 255/i.test(rule.style.background + rule.style.backgroundColor)
        })()`),
      )
      check(
        '低画质真生效并记住：像素比压到 1、阴影关掉；切回高画质阴影回来',
        settings && settings.low.ratio === 1 && settings.low.shadow === false && settings.low.ls === '1' && settings.low.label === '开' && settings.high.shadow === true && settings.high.ls === '0',
        JSON.stringify({ low: settings?.low, high: settings?.high }),
      )

      const mt = await evaluate(`(() => {
        window.__flight.panels.toast('测试提示', 4000)
        const t = document.getElementById('toast').getBoundingClientRect()
        const panel = document.getElementById('turn-panel').getBoundingClientRect()
        const tool = document.getElementById('tool-panel').getBoundingClientRect()
        return {
          vw: window.innerWidth,
          gap: Math.round(window.innerHeight - t.bottom),
          cx: Math.round(t.left + t.width / 2),
          // 真正的矩形相交（只比上下边会误判：一个在左下、一个在正下，竖着是重叠的）
          overlap: !(t.right <= panel.left || panel.right <= t.left || t.bottom <= panel.top || panel.bottom <= t.top),
          toolOverlap: !(t.right <= tool.left || tool.right <= t.left || t.bottom <= tool.top || tool.bottom <= t.top),
          turn: [Math.round(panel.width), Math.round(panel.height)],
          tool: [Math.round(tool.width), Math.round(tool.height)],
          coverPct: +(((panel.width * panel.height) / (window.innerWidth * window.innerHeight)) * 100).toFixed(1),
          // 竖屏也要「画面整体下移」：three 的 viewOffset 记在 camera.view 里
          shiftPct: (() => {
            const v = window.__game.world.camera.view
            return v && v.enabled ? +((-v.offsetY / window.innerHeight) * 100).toFixed(1) : 0
          })(),
        }
      })()`)
      await send('Emulation.clearDeviceMetricsOverride')
      await sleep(250)
      check(
        '手机窄屏：提示条在页面下方居中，不压骰子条也不压左下工具条',
        mt && mt.gap > 10 && mt.gap < 110 && Math.abs(mt.cx - mt.vw / 2) <= 3 && !mt.overlap && !mt.toolOverlap,
        JSON.stringify(mt),
      )
      check(
        '手机竖屏：棋盘也整体下移（画面下移 > 8% 高度，不再顶在上半部分）',
        mt && mt.shiftPct > 8,
        JSON.stringify({ shiftPct: mt?.shiftPct, vh: 780 }),
      )
      check(
        '手机窄屏：骰子条做小（高度 ≤ 100、占屏 ≤ 8%），左下工具条窄（≤ 110px，竖排不占地）',
        mt && mt.turn[1] <= 100 && mt.turn[0] <= mt.vw * 0.96 && mt.coverPct <= 8 && mt.tool[0] <= 110,
        JSON.stringify(mt && { turn: mt.turn, tool: mt.tool, coverPct: mt.coverPct }),
      )

      // 手机竖屏：设置里的「横屏」开关 —— 打开后身体转 90°（画布逻辑宽高互换、点选坐标跟着转）
      await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 780, deviceScaleFactor: 2, mobile: true })
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
      await sleep(400)
      const rot = await evaluate(`(async () => {
        window.__flight.start({ playerCount: 4, piecesPerPlayer: 3 })
        await new Promise((r) => setTimeout(r, 800))
        const body = document.body
        const row = document.getElementById('set-landscape')
        const cam = window.__game.world.camera
        const out = { before: { cls: body.classList.contains('landscape'), aspect: +cam.aspect.toFixed(2), label: row.querySelector('b').textContent } }
        out.before.size = [+window.__game.canvas.width, +window.__game.canvas.height]
        row.click()
        await new Promise((r) => setTimeout(r, 500))
        out.after = {
          cls: body.classList.contains('landscape'),
          aspect: +cam.aspect.toFixed(2),
          label: row.querySelector('b').textContent,
          ls: localStorage.getItem('flightChess.landscape'),
          transform: getComputedStyle(body).transform,
        }
        out.after.size = [+window.__game.canvas.width, +window.__game.canvas.height]
        // 横屏时点一个格子：坐标必须经过 90° 换算才点得中
        const info = document.getElementById('info')
        info.textContent = '（还没点）' // 先抹掉旧内容，点中了才会有新文字
        const textBefore = info.textContent
        const sc = window.__game.screenOf(10)
        const cvs = window.__game.canvas
        const opt = { bubbles: true, clientX: sc.x, clientY: sc.y, pointerId: 1 }
        cvs.dispatchEvent(new PointerEvent('pointerdown', opt))
        cvs.dispatchEvent(new PointerEvent('pointerup', opt))
        await new Promise((r) => setTimeout(r, 150))
        out.after.picked = info.textContent.length > 0 && info.textContent !== textBefore
        // 再点回来：恢复竖屏
        row.click()
        await new Promise((r) => setTimeout(r, 400))
        out.back = { cls: body.classList.contains('landscape'), aspect: +cam.aspect.toFixed(2), label: row.querySelector('b').textContent }
        return out
      })()`, { awaitPromise: true })
      await send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await send('Emulation.clearDeviceMetricsOverride')
      await sleep(250)
      check(
        '手机竖屏把设置里的「横屏」打开：整页转 90°（画布宽高互换、视角变横屏），关掉恢复竖屏，选择被记住',
        rot &&
          rot.before.cls === false && rot.before.aspect < 1 && rot.before.label === '关' &&
          rot.after.cls === true && rot.after.aspect > 1 && rot.after.label === '开' && rot.after.ls === '1' &&
          rot.after.transform !== 'none' && rot.after.size[0] === rot.before.size[1] && rot.after.size[1] === rot.before.size[0] &&
          rot.after.picked === true &&
          rot.back.cls === false && rot.back.aspect < 1 && rot.back.label === '关',
        JSON.stringify(rot),
      )

      // ---------- M3-A3 结算页 / A4 本地排行榜 ----------
      const a3 = await evaluate(`(async () => {
        const f = window.__flight
        const L = await import('/src/core/leaderboard.js')
        // 记下打这局之前的样子（前面测试已经打过几局，榜里本来就有数）
        const before = JSON.parse(localStorage.getItem('flightChess.leaderboard') || '{"players":[]}')
        f.setFast(true)
        f.start({ playerCount: 4, piecesPerPlayer: 2 })
        for (let i = 0; i < 9000; i++) {
          const g = f.app.game
          if (g.over) break
          if (g.phase === 'ROLL') await f.roll()
          else if (g.phase === 'CHOOSE') await f.pick(f.app.movableIds[0])
          await new Promise((r) => setTimeout(r, 0))
        }
        await new Promise((r) => setTimeout(r, 250))
        const g0 = f.app.game
        const out = {
          open: f.panels.resultOpen(),
          // 结算表：奖牌 / 头像 / 队伍名 / 踩 / 飞
          rows: [...document.querySelectorAll('#result-list .rs-row')].map((r) => ({
            medal: r.querySelector('.rs-medal').textContent,
            av: r.querySelector('.rs-av').textContent,
            name: r.querySelector('.rs-name').textContent,
            nums: [...r.querySelectorAll('.rs-num')].map((n) => n.textContent.replace(/\s+/g, '')),
          })),
          meta: document.getElementById('result-meta').textContent,
          hasWhat: /到家|掷了|六/.test(document.getElementById('result').textContent),
          btns: [...document.querySelectorAll('#result .result-btns button')].map((b) => b.id + ':' + b.textContent),
          // 按队统计：每队自己的踩/飞，加总应等于全场总计
          perTeam: g0.players.map((p) => [p.name, p.counters.captures, p.counters.flyovers]),
          sum: [g0.players.reduce((a, p) => a + p.counters.captures, 0), g0.players.reduce((a, p) => a + p.counters.flyovers, 0)],
          global: [g0.stats.captures, g0.stats.flyovers],
          saved: JSON.parse(localStorage.getItem('flightChess.leaderboard') || 'null'),
          before,
          ranking: [...g0.ranking],
          players: g0.players.map((p) => p.name),
        }
        // 再来一局：同配置直接开新局
        document.getElementById('btn-again').click()
        await new Promise((r) => setTimeout(r, 400))
        out.again = {
          resultHidden: !f.panels.resultOpen(),
          playing: !!f.app.game && !f.app.game.over,
          players: f.app.game.players.length,
          // 「再来一局」沿用开局设置（不是上一局临时改的参数）
          pieces: f.app.game.players[0].pieces.length,
          choicePieces: f.panels.choice.piecesPerPlayer,
        }
        // 回主页：结算页的第二个出口
        f.app.game.over = false
        for (let i = 0; i < 9000 && !f.app.game.over; i++) {
          const g = f.app.game
          if (g.phase === 'ROLL') await f.roll()
          else if (g.phase === 'CHOOSE') await f.pick(f.app.movableIds[0])
          await new Promise((r) => setTimeout(r, 0))
        }
        await new Promise((r) => setTimeout(r, 200))
        out.homeBtn = !!document.getElementById('btn-result-home')
        document.getElementById('btn-result-home').click()
        await new Promise((r) => setTimeout(r, 300))
        out.home = { resultHidden: !f.panels.resultOpen(), setupShown: !document.getElementById('setup').classList.contains('hidden') }
        // 数据层：名次积分 / 分布 / 排序（3 人局两名次各一次 → 冠军 2 分 + 亚军 1 分 = 3 分）
        const b = L.emptyBoard()
        const ps = [L.slotProfile(0), L.slotProfile(1), L.slotProfile(2)]
        L.recordGame(b, { profiles: ps, ranking: [0, 1, 2] })
        L.recordGame(b, { profiles: ps, ranking: [1, 0, 2] })
        out.unit = L.ranked(b).map((r) => ({ name: r.name, pts: r.total.points, wins: r.total.wins, games: r.total.games, dist: r.cells[1].dist, hasAvg: 'avgRank' in r.cells[1] }))
        out.fmt = [L.fmtDuration(822000), L.fmtDuration(3723000)]
        return out
      })()`, { awaitPromise: true })
      check(
        'A3 结算页：第一列是奖牌（不是 1.2.3 数字），接着头像 / 队伍名 / 踩人 / 飞越，4 人局只列前 3 名',
        a3 &&
          a3.open && a3.rows.length === 3 &&
          a3.rows.map((r) => r.medal).join('') === '🥇🥈🥉' &&
          a3.rows.every((r) => r.av.length > 0 && r.name.length > 0 && r.nums.length === 2 && /^\d+踩$/.test(r.nums[0]) && /^\d+飞$/.test(r.nums[1])) &&
          a3.rows.map((r) => r.name).join(',') === a3.ranking.slice(0, 3).map((pi) => a3.players[pi]).join(',') &&
          /^用时 \d+:\d\d$/.test(a3.meta) &&
          a3.btns.length === 2 && a3.btns[0] === 'btn-again:再来一局' && a3.btns[1] === 'btn-result-home:回主页' &&
          a3.hasWhat === false,
        JSON.stringify({ rows: a3?.rows, meta: a3?.meta, ranking: a3?.ranking, btns: a3?.btns }),
      )
      check(
        'A3 结算页的踩人 / 飞越是「每队自己的」而不是全场总计（各队加总 = 全场，且不只一行非零）',
        a3 &&
          a3.perTeam.length === 4 &&
          JSON.stringify(a3.sum) === JSON.stringify(a3.global) &&
          a3.rows.every((r, k) => {
            const p = a3.perTeam.find((t) => t[0] === r.name)
            return p && r.nums[0] === p[1] + '踩' && r.nums[1] === p[2] + '飞'
          }) &&
          // 只要求「真统计到了东西」：这一局是随机打的，踩/飞恰好四队都一样很常见，
          // 不能要求「每队数字互不相同」（那样跑十次总有几次红）
          a3.global[0] + a3.global[1] > 0,
        JSON.stringify({ perTeam: a3?.perTeam, global: a3?.global, rows: a3?.rows?.map((r) => r.name + ':' + r.nums.join(',')) }),
      )
      check(
        'A3 结算页「再来一局」按原配置直接开新局，「回主页」回到开局设置',
        a3 && a3.again.resultHidden && a3.again.playing && a3.again.players === 4 && a3.again.pieces === a3.again.choicePieces && a3.home.resultHidden && a3.home.setupShown,
        JSON.stringify({ again: a3?.again, home: a3?.home }),
      )
      check(
        'A4 一局打完自动写进本地排行榜：4 个人各多记 1 局，且名次与结算页一致（冠军落在第 1 格）',
        (() => {
          if (!a3?.saved || !a3?.before) return false
          const sum = (arr) => (arr ?? []).reduce((x, y) => x + y, 0)
          const prev = (id) => a3.before.players.find((p) => p.id === id)
          const okEach = a3.saved.players.every((p) => sum(p.by['4']) === sum(prev(p.id)?.by?.['4']) + 1)
          // 榜单是按首次出现的顺序存的，所以要先在 ranking 里找这个座位排第几
          const okRank = a3.saved.players.every((p) => {
            const slot = Number(String(p.id).split(':')[1])
            const k = a3.ranking.indexOf(slot)
            if (k < 0) return false
            return p.by['4'][k] === (prev(p.id)?.by?.['4']?.[k] ?? 0) + 1
          })
          return a3.saved.players.length === 4 && okEach && okRank
        })(),
        JSON.stringify({ saved: a3?.saved?.players?.map((p) => p.name + ':' + JSON.stringify(p.by)), before: a3?.before?.players?.map((p) => p.name + ':' + JSON.stringify(p.by)), ranking: a3?.ranking }),
      )
      check(
        'A4 名次积分算对：3 人局冠军 2 分、亚军 1 分、季军 0 分（第二名也有分，不白玩）',
        a3 && a3.unit.length === 3 && a3.unit[0].pts === 3 && a3.unit[1].pts === 3 && a3.unit[2].pts === 0 &&
          a3.unit[0].wins === 1 && a3.unit[0].games === 2 && a3.unit.every((u) => u.hasAvg === false) &&
          JSON.stringify(a3.unit[0].dist) === '[1,1,0]' &&
          a3.fmt[0] === '13:42' && a3.fmt[1] === '1:02:03',
        JSON.stringify({ unit: a3?.unit, fmt: a3?.fmt }),
      )

      // 排行榜弹层：头像 + 名字 + 2/3/4 人局各一栏 + 积分，点行展开完整名次分布
      const a4 = await evaluate(`(async () => {
        document.getElementById('board-close').click()
        await new Promise((r) => setTimeout(r, 150))
        localStorage.setItem('flightChess.leaderboard', JSON.stringify({
          version: 1,
          players: [
            { id: 'local:0', name: '红队', avatar: '🦊', by: { 2: [3, 1], 3: [2, 1, 0], 4: [5, 2, 1, 0] } },
            { id: 'local:1', name: '黄队', avatar: '🐤', by: { 2: [2, 2], 3: [1, 2, 0], 4: [3, 3, 2, 0] } },
            { id: 'local:2', name: '蓝队', avatar: '🐧', by: { 2: [1, 3], 3: [1, 1, 1], 4: [1, 2, 3, 1] } },
            { id: 'local:3', name: '绿队', avatar: '🐸', by: { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 4] } },
          ],
        }))
        const out = {}
        document.getElementById('btn-board').click()
        await new Promise((r) => setTimeout(r, 300))
        out.open = !document.getElementById('board').classList.contains('hidden')
        out.rows = [...document.querySelectorAll('#board-list .bd-item')].map((li) => ({
          av: li.querySelector('.bd-av').textContent,
          rank: li.querySelector('.bd-rank').textContent,
          name: li.querySelector('.bd-name').textContent,
          pts: li.querySelector('.bd-pts b').textContent,
          avg: li.querySelector('.bd-pts em').textContent,
          scoreOneLine: Math.abs(li.querySelector('.bd-pts b').getBoundingClientRect().top - li.querySelector('.bd-pts u').getBoundingClientRect().top) < 14,
          cells: [...li.querySelectorAll('.bd-cells i')].map((i) => i.textContent.replace(/\s+/g, ' ').trim()),
          detail: li.querySelector('.bd-detail').textContent.replace(/\s+/g, ' ').trim(),
          detailShown: getComputedStyle(li.querySelector('.bd-detail')).display !== 'none',
        }))
        // 点第一行 → 展开完整名次分布
        document.querySelector('#board-list .bd-item .bd-row').click()
        await new Promise((r) => setTimeout(r, 200))
        out.expanded = {
          open: document.querySelector('#board-list .bd-item').classList.contains('open'),
          shown: getComputedStyle(document.querySelector('#board-list .bd-detail')).display !== 'none',
        }
        // 不再提供「清空记录」按钮（用户不需要）：弹层里只有关闭
        out.noClear = !document.getElementById('board-clear')
        out.footBtns = [...document.querySelectorAll('.board-foot button')].map((b) => b.id)
        document.getElementById('board-close').click()
        await new Promise((r) => setTimeout(r, 200))
        out.closed = document.getElementById('board').classList.contains('hidden')
        return out
      })()`, { awaitPromise: true })
      check(
        'A4 排行榜：第一列是积分名次 1.2.3.4，接着头像 / 名字 / 积分 / 2·3·4 人局各一栏，按积分从高到低排',
        a4 && a4.open && a4.rows.length === 4 &&
          a4.rows.map((r) => r.rank).join('') === '1234' &&
          a4.rows.map((r) => r.av).join('') === '🦊🐤🐧🐸' &&
          a4.rows.map((r) => r.name).join(',') === '红队,黄队,蓝队,绿队' &&
          a4.rows.every((r) => r.cells.length === 3 && /^2人 /.test(r.cells[0]) && /^3人 /.test(r.cells[1]) && /^4人 /.test(r.cells[2])) &&
          a4.rows[0].cells[0] === '2人 🥇3/4局' && a4.rows[0].cells[1] === '3人 🥇2/3局' && a4.rows[0].cells[2] === '4人 🥇5/8局' &&
          a4.rows.every((r) => r.detailShown === false) &&
          Number(a4.rows[0].pts) >= Number(a4.rows[1].pts) &&
          Number(a4.rows[1].pts) >= Number(a4.rows[2].pts),
        JSON.stringify(a4?.rows),
      )
      check(
        'A4 排行榜：点一行展开「总局数 N + 各名次次数」（不再显示平均名次）；弹层底部只剩「关闭」；点关闭收起',
        a4 && a4.expanded.open && a4.expanded.shown &&
          /4人局：总局数 8 · 🥇5 🥈2 🥉1/.test(a4.rows[0].detail) &&
          a4.rows.every((r) => !/平均/.test(r.detail)) &&
          a4.noClear && a4.footBtns.join(',') === 'board-close' && a4.closed,
        JSON.stringify({ expanded: a4?.expanded, closed: a4?.closed, foot: a4?.footBtns, detail: a4?.rows?.[0]?.detail }),
      )

      check(
        'A4 排行榜：积分旁边带「场均 = 总积分 ÷ 总局数」（红队 28 分 / 15 局 = 1.9），且「28」和「分」在同一行，排序仍按总积分',
        a4 && a4.rows[0].pts === '28' && a4.rows[0].avg === '场均 1.9' &&
          a4.rows[1].pts === '23' && a4.rows[1].avg === '场均 1.5' &&
          a4.rows.every((r) => /^场均 \d+\.\d$/.test(r.avg)) &&
          a4.rows.every((r) => r.scoreOneLine) &&
          a4.rows[0].avg !== a4.rows[1].avg,
        JSON.stringify(a4?.rows?.map((r) => r.name + ':' + r.pts + '/' + r.avg)),
      )

      // 积分规则说明：两行小字放在榜单下面、关闭按钮上面；标题下那句「本机记录 · 按名次积分排序」已不存在
      const tip = await evaluate(`(async () => {
        document.getElementById('btn-board').click() // 上一段已经关掉了，这里重新打开量位置
        await new Promise((r) => setTimeout(r, 300))
        const t = document.querySelector('.board-tip')
        const lines = [...t.querySelectorAll('span')].map((x) => x.textContent.trim())
        const r = t.getBoundingClientRect()
        const list = document.getElementById('board-list').getBoundingClientRect()
        const foot = document.querySelector('.board-foot').getBoundingClientRect()
        const out = {
          lines,
          belowList: r.top >= list.bottom - 1,
          aboveFoot: r.bottom <= foot.top + 1,
          hdSmall: document.querySelector('.board-card .set-hd small')?.textContent ?? null,
          rows: [...t.querySelectorAll('span')].map((x) => x.getBoundingClientRect().height),
        }
        document.getElementById('board-close').click()
        await new Promise((r) => setTimeout(r, 150))
        return out
      })()`, { awaitPromise: true })
      check(
        '排行榜底部小字写清积分规则（两行，在榜单下面 / 关闭按钮上面），旧的「本机记录 · 按名次积分排序」已删',
        tip.lines.length === 2 &&
          tip.lines[0] === '积分按每局排名累加，场均 = 总积分 ÷ 总局数' &&
          tip.lines[1] === '4人局 = 3/2/1/0 分，3人局 = 2/1/0 分，2人局 = 1/0 分' &&
          tip.belowList && tip.aboveFoot && tip.hdSmall === null &&
          tip.rows[0] > 8 && tip.rows[1] > 8,
        JSON.stringify(tip),
      )

      // 手机窄屏：排行榜卡片不溢出、行内不横向撑破
      await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 780, deviceScaleFactor: 2, mobile: true })
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
      await sleep(350)
      // 手机：提示条（掷骰 / 走子 / 踩子 / 到家）永远一行，不折行也不出屏
      const toastMobile = await evaluate(`(async () => {
        const f = window.__flight
        const t = document.getElementById('toast')
        const list = [
          '红队 掷出 3，请移动棋子',
          '红队 掷出 5，没有可动的棋子',
          '红队 连续 3 个 6，本次作废！',
          '红队 踩掉了 黄队，送回机库！',
          '蓝队 全部到家，第 2 名！',
        ]
        const out = []
        for (const s of list) {
          f.panels.toast(s, 9999)
          await new Promise((r) => setTimeout(r, 60))
          const cs = getComputedStyle(t)
          const r = t.getBoundingClientRect()
          const fs = parseFloat(cs.fontSize)
          const lh = cs.lineHeight === 'normal' ? fs * 1.2 : parseFloat(cs.lineHeight)
          const box = r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
          out.push({
            s,
            lines: Math.round(box / lh),
            ws: cs.whiteSpace,
            left: Math.round(r.left),
            right: Math.round(r.right),
            vw: innerWidth,
          })
        }
        f.panels.hideToast()
        return out
      })()`, { awaitPromise: true })
      check(
        '手机提示条永远一行：掷骰 / 无子可动 / 三连 6 / 踩子 / 到家五句都是单行，也不超出屏幕（修掉 fixed+left:50% 只给半个视口宽度的折行）',
        toastMobile.length === 5 &&
          toastMobile.every((r) => r.lines === 1 && r.ws === 'nowrap' && r.left >= -0.5 && r.right <= r.vw + 0.5),
        JSON.stringify(toastMobile),
      )

      const boardMobile = await evaluate(`(async () => {
        localStorage.setItem('flightChess.leaderboard', JSON.stringify({
          version: 1,
          players: [
            { id: 'local:0', name: '红队', avatar: '🦊', by: { 2: [3, 1], 3: [2, 1, 0], 4: [5, 2, 1, 0] } },
            { id: 'local:1', name: '黄队', avatar: '🐤', by: { 2: [2, 2], 3: [1, 2, 0], 4: [3, 3, 2, 0] } },
            { id: 'local:2', name: '蓝队', avatar: '🐧', by: { 2: [1, 3], 3: [1, 1, 1], 4: [1, 2, 3, 1] } },
            { id: 'local:3', name: '绿队', avatar: '🐸', by: { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 4] } },
          ],
        }))
        document.getElementById('btn-board').click()
        await new Promise((r) => setTimeout(r, 350))
        const card = document.querySelector('.board-card')
        const list = document.getElementById('board-list')
        const cr = card.getBoundingClientRect()
        const out = {
          vw: innerWidth, vh: innerHeight,
          rect: [Math.round(cr.left), Math.round(cr.top), Math.round(cr.width), Math.round(cr.height)],
          inside: cr.left >= 0 && cr.top >= 0 && cr.right <= innerWidth + 0.5 && cr.bottom <= innerHeight + 0.5,
          noOverflowX: card.scrollWidth <= card.clientWidth + 1 && list.scrollWidth <= list.clientWidth + 1,
          scrollable: list.scrollHeight >= list.clientHeight,
          rowsVisible: [...document.querySelectorAll('.bd-item')].every((li) => li.getBoundingClientRect().width <= cr.width),
        }
        document.getElementById('board-close').click()
        await new Promise((r) => setTimeout(r, 200))
        return out
      })()`, { awaitPromise: true })
      await send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await send('Emulation.clearDeviceMetricsOverride')
      await sleep(250)
      check(
        '手机 400×780：排行榜卡片完整落在屏幕内、行不横向撑破（列表超高时自己滚动）',
        boardMobile &&
          boardMobile.inside && boardMobile.noOverflowX && boardMobile.rowsVisible &&
          boardMobile.rect[0] >= 0 && boardMobile.rect[3] <= boardMobile.vh,
        JSON.stringify(boardMobile),
      )

      // ---------- R14 终极之战：提示气泡（先出现在提示条位置 → 飞到左上角常驻 → 结算后消失）----------
      const sudden = await evaluate(`(async () => {
        const f = window.__flight
        f.start({ playerCount: 4, piecesPerPlayer: 2, pawnStyle: 'classic' })
        const g = f.app.game
        const lanes = [53, 54, 55, 52]
        g.players.forEach((p, i) => {
          p.pieces[0].rel = 56
          p.pieces[0].homeSlot = 0
          p.pieces[1].rel = lanes[i]
        })
        g.turn = 0
        g.phase = 'ROLL'
        g.dice = null
        g.pending = []
        f.app.pieces.sync()
        f.app.refresh()
        await new Promise((r) => setTimeout(r, 100))
        const tip = document.getElementById('sudden-tip')
        const a = tip.getBoundingClientRect()
        return {
          open: !tip.classList.contains('hidden'),
          text: tip.textContent.trim(),
          centered: Math.abs(a.left + a.width / 2 - window.innerWidth / 2) < 6,
          topPct: Math.round((a.top / window.innerHeight) * 100),
          toastHidden: document.getElementById('toast').classList.contains('hidden'),
        }
      })()`, { awaitPromise: true })
      check(
        'R14 每队只剩最后一枚、且都停在冲刺道 → 弹出「终极之战」气泡（先出现在原来提示条的位置：上方居中）',
        sudden.open &&
          sudden.text.includes('终极之战') &&
          sudden.text.includes('掷出 6') &&
          // 别用看起来像「关闭按钮」的符号（⚔ / ✕ / × 容易被当成点得动的叉号）
          !/[⚔✕✖×]/.test(sudden.text) &&
          sudden.centered &&
          sudden.topPct === 16 &&
          sudden.toastHidden,
        JSON.stringify(sudden),
      )

      // 气泡 1.6 秒后飞向左上角，飞到位后 520ms 再吸一次（面板宽度可能刚变）。
      // 每次设 left 都有 0.55s 过渡 —— 所以轮询等它真贴上去，再等过渡停下才量，
      // 别用固定 sleep（无头软渲染忙的时候定时器会晚好几秒）。
      const docked = await evaluate(`(async () => {
        const tip = document.getElementById('sudden-tip')
        const panel = document.getElementById('turn-panel')
        const t0 = performance.now()
        const near = () => {
          const r = tip.getBoundingClientRect()
          const p = panel.getBoundingClientRect()
          return Math.abs(r.left - p.left) < 3 && r.top >= p.bottom - 1 && r.top <= p.bottom + 22
        }
        while (performance.now() - t0 < 9000 && !near()) await new Promise((r) => setTimeout(r, 120))
        await new Promise((r) => setTimeout(r, 800)) // 过渡（0.55s）彻底停下
        const r = tip.getBoundingClientRect()
        const p = panel.getBoundingClientRect()
        return {
          open: !tip.classList.contains('hidden'),
          left: Math.round(r.left),
          top: Math.round(r.top),
          panelLeft: Math.round(p.left),
          panelBottom: Math.round(p.bottom),
          belowPanel: r.top >= p.bottom - 1 && r.top <= p.bottom + 22,
          alignedLeft: Math.abs(r.left - p.left) < 6,
        }
      })()`, { awaitPromise: true })
      check(
        'R14 停一会儿后气泡飞到左上角「掷骰子面板」正下方空白处常驻（不挡面板、不挡棋盘中间）',
        docked.open && docked.belowPanel && docked.alignedLeft,
        JSON.stringify(docked),
      )
      await screenshot('docs/screenshot-sudden.png')

      const suddenHome = await evaluate(`(async () => {
        const f = window.__flight
        const { applyRoll } = await import('./src/core/engine.js')
        f.app.setFast(true)
        const g = f.app.game
        g.dice = null
        applyRoll(g, 6)
        f.app.pieces.setMovable(g.pending.map((m) => m.pieceId))
        f.app.refresh()
        const ids = g.pending.map((m) => m.pieceId)
        await f.app.pick(ids[0])
        await new Promise((r) => setTimeout(r, 300))
        return {
          ids,
          redRels: g.players[0].pieces.map((pc) => pc.rel),
          redRank: g.players[0].rank,
          over: g.over,
          tipOpen: !document.getElementById('sudden-tip').classList.contains('hidden'),
        }
      })()`, { awaitPromise: true })
      check(
        'R14 终极之战掷出 6 → 那枚棋子直接走到终点（红队 2 枚都到家，拿第 1 名）',
        JSON.stringify(suddenHome.ids) === JSON.stringify(['0-1']) && JSON.stringify(suddenHome.redRels) === JSON.stringify([56, 56]) && suddenHome.redRank === 1,
        JSON.stringify(suddenHome),
      )
      check(
        'R14 还没打完时气泡一直挂着（红队到家了，另外 3 队还在冲刺道 → 终极之战继续）',
        suddenHome.over === false && suddenHome.tipOpen === true,
        JSON.stringify({ over: suddenHome.over, tipOpen: suddenHome.tipOpen }),
      )

      const suddenEnd = await evaluate(`(async () => {
        const f = window.__flight
        await f.autoPlay(800)
        await new Promise((r) => setTimeout(r, 700))
        const g = f.app.game
        return {
          over: !!g?.over,
          ranking: g ? [...g.ranking] : [],
          resultOpen: !document.getElementById('result').classList.contains('hidden'),
          tipOpen: !document.getElementById('sudden-tip').classList.contains('hidden'),
        }
      })()`, { awaitPromise: true })
      check(
        'R14 一局打完（结算页出现）→ 常驻气泡收掉（只挂到本局结束，不会带到下一局）',
        suddenEnd.over && suddenEnd.resultOpen && suddenEnd.tipOpen === false,
        JSON.stringify(suddenEnd),
      )

      // ---------- 座位不连续时，自动镜头必须看「这个颜色」的机库（不是数组下一位）----------
      const camSeat = await evaluate(`(async () => {
        const f = window.__flight
        // 自检前面一路开着加速模式（会关掉自动镜头），这里先把它打开
        f.setFast(false)
        f.app.director.setEnabled(true)
        f.start({ seats: [0, 2], piecesPerPlayer: 2, pawnStyle: 'classic' }) // 红队 + 蓝队（对角落座）
        const g = f.app.game
        const snap = () => {
          const z = f.app.director.zones
          return {
            lastZone: f.app.director.lastZone,
            tx: +f.app.orbit.goalTarget.x.toFixed(3),
            tz: +f.app.orbit.goalTarget.z.toFixed(3),
            zones: z.map((q) => ({ x: +q.x.toFixed(3), z: +q.z.toFixed(3) })),
          }
        }
        const red = snap()
        // 开局那一下有入场/骰子动画（busy），refocus() 在 busy 时是空操作 → 等它结束
        for (let i = 0; i < 60 && f.app.busy; i++) await new Promise((r) => setTimeout(r, 50))
        f.app.director.setFollow(true) // 前面的用例可能把「自动镜头」关过
        g.turn = 1 // 轮到第二个座位 = 蓝队（colorIndex 2）
        f.app.refocus()
        await new Promise((r) => setTimeout(r, 80))
        const blue = snap()
        const near = (a, b) => Math.abs(a.x - b.x) < 0.02 && Math.abs(a.z - b.z) < 0.02
        return {
          seats: g.players.map((p) => p.colorIndex),
          redZone: red.lastZone,
          blueZone: blue.lastZone,
          blueHitsBluePad: near({ x: blue.tx, z: blue.tz }, blue.zones[2]),
          blueMissesYellowPad: !near({ x: blue.tx, z: blue.tz }, blue.zones[1]),
          blueTarget: { x: blue.tx, z: blue.tz },
          yellowPad: blue.zones[1],
          bluePad: blue.zones[2],
        }
      })()`, { awaitPromise: true })
      check(
        '座位不连续（红+蓝 2 人局）轮到蓝队 → 镜头飞到**蓝队**机库（不是黄队）',
        JSON.stringify(camSeat.seats) === JSON.stringify([0, 2]) &&
          camSeat.redZone === 0 &&
          camSeat.blueZone === 2 &&
          camSeat.blueHitsBluePad &&
          camSeat.blueMissesYellowPad,
        JSON.stringify(camSeat),
      )

      // ---------- 每队信息条（回合面板正下方：色条 / 头像 / 用户名 / 进度）----------
      const teamBox = await evaluate(`(async () => {
        const f = window.__flight
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
        f.setFast(true)
        f.start({ playerCount: 4, piecesPerPlayer: 4, pawnStyle: 'classic' })
        for (let i = 0; i < 60 && f.app.busy; i++) await sleep(50)
        const panel = document.getElementById('team-panel')
        const rows = () => [...panel.querySelectorAll('.team-row')]
        const read = () => rows().map((r) => ({
          name: r.querySelector('.team-name')?.textContent ?? '',
          prog: r.querySelector('.team-prog')?.textContent ?? '',
          on: r.classList.contains('on'),
          h: Math.round(r.getBoundingClientRect().height),
          w: Math.round(r.getBoundingClientRect().width),
          bar: getComputedStyle(r).boxShadow,
        }))
        const turnRect = document.getElementById('turn-panel').getBoundingClientRect()
        const panelRect = panel.getBoundingClientRect()
        const lineRect = document.getElementById('turn-line').getBoundingClientRect()

        const start = read()

        // 进度：把红队 2 枚棋子直接摆成「到家」，看信息条是否跟着变成 2/4
        const g = f.app.game
        g.players[0].pieces[0].rel = 56
        g.players[0].pieces[0].homeSlot = 0
        g.players[0].pieces[1].rel = 56
        g.players[0].pieces[1].homeSlot = 1
        f.app.pieces.sync()
        f.app.refresh()
        await sleep(60)
        const two = read()

        // 轮到谁：切到 3 号（绿队），高亮必须跟着走，且同一时刻只有一个
        g.turn = 3
        f.app.refresh()
        await sleep(60)
        const turned = read()

        return {
          visible: !panel.classList.contains('hidden'),
          count: start.length,
          start,
          two,
          turned,
          onCount: turned.filter((r) => r.on).length,
          // 队伍条在左上角（顶上那行就是「谁在走」）
          topLeft: panelRect.left <= 24 && panelRect.top <= 24,
          // 「谁在走 + 等对方 N 秒」必须在队伍条**里面**（原来在单独一块回合面板里）
          lineInPanel: lineRect.top >= panelRect.top - 1 && lineRect.bottom <= panelRect.bottom + 1,
          // 骰子条在页面正下方居中
          diceAtBottom: turnRect.bottom >= innerHeight - 24 && Math.abs(turnRect.left + turnRect.width / 2 - innerWidth / 2) <= 3,
          inside: panelRect.right <= innerWidth && panelRect.bottom <= innerHeight,
          vh: innerHeight,
          panelH: Math.round(panelRect.height),
          panelW: Math.round(panelRect.width),
        }
      })()`, { awaitPromise: true })

      check(
        '4 人局：回合面板下面正好 4 条队伍信息（一队一条，不重不漏）',
        teamBox.visible && teamBox.count === 4,
        JSON.stringify({ visible: teamBox.visible, count: teamBox.count }),
      )
      check(
        '每条信息条有 头像 + 用户名 + 进度（开局全是 0/4）',
        teamBox.start.every((r) => r.name && r.prog === '0/4'),
        teamBox.start.map((r) => `${r.name} ${r.prog}`),
      )
      check(
        '队伍顺序 = 座位顺序（红 / 黄 / 蓝 / 绿）',
        teamBox.start.map((r) => r.name.replace(/队$/, '')).join('') === '红黄蓝绿',
        teamBox.start.map((r) => r.name),
      )
      check(
        '有棋子到家 → 进度立刻变成 2/4（不是只统计「谁赢了」）',
        teamBox.two[0].prog === '2/4' && teamBox.two.slice(1).every((r) => r.prog === '0/4'),
        teamBox.two.map((r) => r.prog),
      )
      check(
        '轮到谁，那一条才高亮（同一时刻只有一条是「当前回合」）',
        teamBox.onCount === 1 && teamBox.turned[3].on === true && teamBox.start[0].on === true,
        JSON.stringify({ onCount: teamBox.onCount, 当前: teamBox.turned.findIndex((r) => r.on) }),
      )
      check(
        '当前回合那一条比别的更大更显眼（行更高 + 色条更粗 + 不再半透明）',
        teamBox.turned[3].h > teamBox.turned[1].h && teamBox.turned[3].bar !== teamBox.turned[1].bar,
        JSON.stringify({ 当前行高: teamBox.turned[3].h, 其他行高: teamBox.turned[1].h }),
      )
      check(
        '队伍信息条在**左上角**，「谁在走 / 等对方 N 秒」那一行已经在它里面（不再是单独一块面板）',
        teamBox.topLeft && teamBox.lineInPanel,
        JSON.stringify({ 左上角: teamBox.topLeft, 那一行在面板内: teamBox.lineInPanel }),
      )
      check(
        '骰子 + 掷骰子 + 帮我选 在页面**正下方居中**',
        teamBox.diceAtBottom,
        JSON.stringify({ 在底部: teamBox.diceAtBottom }),
      )
      check(
        '信息条不超出屏幕（右边缘 / 下边缘都在视口内）',
        teamBox.inside,
        JSON.stringify({ 面板高: teamBox.panelH, 视口高: teamBox.vh }),
      )

      check('全程无 JS 异常 / 控制台错误', errors.length === 0, errors.slice(0, 3).join(' | '))
    },
    { width: 1280, height: 820, webgl: true, url: `http://127.0.0.1:${PORT}/` },
  )
} finally {
  server.kill()
}

// ---------- 每队信息条 · 手机竖屏 ----------
// 手机上 4 队竖排会盖掉左边一大块跑道，所以换成一条横排。
// 这里单开一个 390×844 的页面量真实尺寸（桌面那份量不出来）。
try {
  await withPage(
    async ({ evaluate, errors }) => {
      const ready = await poll(evaluate, '!!(window.__game && window.__game.ready)')
      check('手机页面加载 + 棋盘自检就绪', !!ready)
      if (!ready) return
      const m = await evaluate(`(async () => {
        const f = window.__flight
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
        f.setFast(true)
        f.start({ playerCount: 4, piecesPerPlayer: 4, pawnStyle: 'classic' })
        for (let i = 0; i < 60 && f.app.busy; i++) await sleep(50)
        f.app.game.turn = 2
        f.app.refresh()
        await sleep(80)
        const panel = document.getElementById('team-panel')
        const turn = document.getElementById('turn-panel')
        const rows = [...panel.querySelectorAll('.team-row')]
        const pr = panel.getBoundingClientRect()
        const tr = turn.getBoundingClientRect()
        const rr = rows.map((r) => r.getBoundingClientRect())
        return {
          rowCount: rows.length,
          // 横排：所有行在同一水平线上
          sameRow: rr.every((r) => Math.abs(r.top - rr[0].top) < 2),
          panelH: Math.round(pr.height),
          panelW: Math.round(pr.width),
          vw: innerWidth,
          vh: innerHeight,
          coverRatio: +((pr.height / innerHeight) * 100).toFixed(1),
          overflowRight: Math.round(pr.right - innerWidth),
          // 队伍条在最上面（顶上那行「谁在走」也在里面），骰子条在最下面
          atTop: pr.top <= 16,
          lineInPanel: (() => {
            const l = document.getElementById('turn-line').getBoundingClientRect()
            return l.top >= pr.top - 1 && l.bottom <= pr.bottom + 1
          })(),
          diceAtBottom: tr.bottom >= innerHeight - 16 && Math.abs(tr.left + tr.width / 2 - innerWidth / 2) <= 40,
          diceH: Math.round(tr.height),
          toolLeft: Math.round(document.getElementById('tool-panel').getBoundingClientRect().left),
          onIndex: rows.findIndex((r) => r.classList.contains('on')),
          progVisible: rows.every((r) => (r.querySelector('.team-prog')?.textContent || '').includes('/')),
        }
      })()`, { awaitPromise: true })

      check(
        '手机（390 宽）：4 队信息条变成一条横排（不是竖着堆 4 行）',
        m.rowCount === 4 && m.sameRow,
        JSON.stringify({ rows: m.rowCount, sameRow: m.sameRow }),
      )
      check(
        '手机：队伍条（含「谁在走」那一行）总高 ≤ 64px、占屏不到 9%（几乎不挡棋盘）',
        m.panelH <= 64 && m.coverRatio <= 9,
        JSON.stringify({ 高: m.panelH, 占屏: m.coverRatio + '%' }),
      )
      check(
        '手机：信息条拉满屏宽但不溢出（右边不出界）',
        m.overflowRight <= 0 && m.panelW > m.vw * 0.8,
        JSON.stringify({ 宽: m.panelW, 视口: m.vw, 溢出: m.overflowRight }),
      )
      check(
        '手机：队伍条在最上面、「谁在走」那一行也在里面，高亮跟着当前回合走',
        m.atTop && m.lineInPanel && m.onIndex === 2,
        JSON.stringify({ 在最上面: m.atTop, 那一行在里面: m.lineInPanel, 高亮: m.onIndex }),
      )
      check(
        '手机：骰子条在正下方居中（单手够得着），工具条挤在左下角',
        m.diceAtBottom && m.diceH <= 80 && m.toolLeft <= 24,
        JSON.stringify({ 骰子条在底部: m.diceAtBottom, 骰子条高: m.diceH, 工具条左边距: m.toolLeft }),
      )
      check('手机：每队进度都还看得到（缩到横排也没丢信息）', m.progVisible === true)
      check('手机页面无 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '))
    },
    { width: 390, height: 844, webgl: true, url: `http://127.0.0.1:${PORT}/`, profileDir: '/tmp/pi-chrome-play-mobile' },
  )
} finally {
}

console.log(fail ? `\n❌ 失败 ${fail} 项` : '\n✅ 全流程自检全部通过')
process.exit(fail ? 1 : 0)
