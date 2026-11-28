/**
 * 视觉自检：截屏后回读像素，验证「画出来的颜色」和「几何数据」对得上。
 * 用法：node tools/visual-check.mjs
 *
 * 为什么需要它：布局/渲染 bug 大多肉眼才看得见。这个脚本把关键点投影到屏幕上再取色，
 * 相当于用程序替眼睛做一次核对（红/黄/蓝/绿四方 + 中央池塘）。
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { withPage, sleep, startStaticServer } from './cdp.mjs'

const PORT = 5599
const root = new URL('..', import.meta.url).pathname
const server = await startStaticServer(PORT)
await sleep(700)

let fail = 0
const check = (name, ok, extra = '') => {
  if (!ok) fail++
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? `  (${extra})` : ''}`)
}

try {
  await withPage(
    async ({ evaluate, screenshot, errors, send }) => {
      for (let i = 0; i < 40; i++) {
        if (await evaluate('!!window.__game?.ready').catch(() => false)) break
        await sleep(150)
      }
      // 吸附到一个能同时看到 4 个角的角度（同时改 current 与 goal，避免动画未收敛）
      await evaluate(`(() => {
        const o = window.__game.world.orbit
        o.goalPhi = o.phi = 0.88
        o.goalTheta = o.theta = 0.3
        o.goalRadius = o.radius = o.fitRadius
        o.apply(1)
      })()`)
      await sleep(500)

      const COLORS = await evaluate('window.__colors()')

      // 关键点：4 个玩家自己的颜色格（rel 2）+ 4 个终点台 + 4 条冲刺道 + 池塘中心
      const pts = await evaluate(`(() => {
        const COLORS = window.__colors()
        const g = window.__game
        const board = g.board
        const proj = (x, y, z) => g.project(x, y, z)
        const out = []
        for (let p = 0; p < 4; p++) {
          const cell = board.cells[window.__relIndex(p, 2)]
          out.push({ label: 'P' + p + ' rel2', kind: 'cell', p, ...proj(cell.x, 0.24, cell.z) })
          const goal = board.lanes[p].goal
          out.push({ label: 'P' + p + ' goal', kind: 'goal', p, ...proj(goal.x, 0.4, goal.z) })
          // 冲刺道第 3 格（rel 53）：颜色必须和外环同色（M0 调整项 ③）
          const lane = board.lanes[p].cells.find((c) => c.rel === 53)
          out.push({ label: 'P' + p + ' lane53', kind: 'lane', p, ...proj(lane.x, 0.3, lane.z) })
          // 终点三角旗：旗面又薄又小，沿旗面取 4 个点，只要能采到 1 个本色点就算画出来了。
          // M2.3f 起旗杆挪到了「弯月靠池塘那侧」、旗面也抬高了，位置一律从 scene.js 记的 art 里取。
          const fl = (window.__game.world.art || []).find((a) => a.tag === 'flag' && a.player === p)
          if (fl) {
            const flr = Math.hypot(fl.x, fl.z)
            const fox = fl.x / flr
            const foz = fl.z / flr
            for (const t of [0.2, 0.42, 0.62, 0.8]) {
              out.push({
                label: 'P' + p + ' flag',
                kind: 'flag',
                p,
                target: COLORS[p].rgb, // 旗面又薄又小 → 允许「框里有一个像素是本色」
                ...proj(fl.x + fox * (0.9 * t), fl.y - 0.25, fl.z + foz * (0.9 * t)),
              })
            }
          }
        }
        for (let p = 0; p < 4; p++) {
          const pad = board.pads[p]
          // 起飞台（白盘 + 本色的起飞箭头）+ 机库底板（浅色盘）都必须真的画出来了
          // 起飞台：白盘 + 本色箭头都很小，11×11 的平均色会被草色/阴影糊成一片，
          // 所以按「窗口里有没有一个像素够接近本色」来判（埋掉就一个都取不到）
          // 起飞台：白盘必须真的画出来（三角形本色箭头已换成旗子，本色改从旗面采样）
          out.push({
            label: 'P' + p + ' takeoff',
            kind: 'pad',
            p,
            target: [250, 250, 250],
            ...proj(pad.takeoff.x, 0.34, pad.takeoff.z),
          })
          out.push({ label: 'P' + p + ' hub', kind: 'hub', p, ...proj(pad.hub.x, 0.2, pad.hub.z) })
        }
        out.push({ label: 'pond', kind: 'pond', ...proj(0, 0.12, 0) })
        // 起飞台旗子（旗面中心由 scene.js 记在 art 里）
        for (const a of (window.__game.world.art || []).filter((x) => x.tag === 'takeoffFlag')) {
          out.push({
            label: 'P' + a.player + ' takeoffFlag',
            kind: 'takeoffFlag',
            p: a.player,
            target: COLORS[a.player].rgb,
            ...proj(a.fx, a.fy, a.fz),
          })
        }
        return out
      })()`)

      await screenshot('docs/screenshot-m0.png')
      const b64 = readFileSync(new URL('../docs/screenshot-m0.png', import.meta.url)).toString('base64')

      const results = await evaluate(
        `(async () => {
          const img = new Image()
          img.src = 'data:image/png;base64,${b64}'
          await img.decode()
          const c = document.createElement('canvas')
          c.width = img.naturalWidth
          c.height = img.naturalHeight
          const ctx = c.getContext('2d')
          ctx.drawImage(img, 0, 0)
          const kx = img.naturalWidth / window.innerWidth
          const ky = img.naturalHeight / window.innerHeight
          const pts = ${JSON.stringify(pts)}
          return pts.map((p) => {
            const px = Math.round(p.x * kx)
            const py = Math.round(p.y * ky)
            const n = 5
            const d = ctx.getImageData(Math.max(0, px - n), Math.max(0, py - n), n * 2 + 1, n * 2 + 1).data
            let r = 0, g = 0, b = 0, k = 0, best = Infinity
            for (let i = 0; i < d.length; i += 4) {
              r += d[i]; g += d[i + 1]; b += d[i + 2]; k++
              if (p.target) best = Math.min(best, Math.hypot(d[i] - p.target[0], d[i + 1] - p.target[1], d[i + 2] - p.target[2]))
            }
            return {
              label: p.label, kind: p.kind, p: p.p,
              rgb: [Math.round(r / k), Math.round(g / k), Math.round(b / k)],
              best: Number.isFinite(best) ? best : null,
            }
          })
        })()`,
        { awaitPromise: true },
      )

      const hexOf = (n) => '#' + n.toString(16).padStart(6, '0')
      const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

      const LIGHT = await evaluate('window.__game.board.pads.map(p => p.colorIndex)')
      // 三角旗按玩家聚合（4 个探针里采到 1 个本色即可）
      const flagBest = new Map()
      for (const r of results) {
        if (r.kind !== 'flag') continue
        const d = r.best ?? dist(r.rgb, COLORS[r.p].rgb)
        const cur = flagBest.get(r.p)
        if (!cur || d < cur.d) flagBest.set(r.p, { d, rgb: r.rgb })
      }
      for (const [p, best] of [...flagBest.entries()].sort((a, b) => a[0] - b[0])) {
        check(`P${p} flag 三角旗是本色 ${COLORS[p].name}`, best.d < 70, `采样=${best.rgb.join(',')} 最接近像素差=${best.d.toFixed(0)}`)
      }
      for (const r of results) {
        if (r.kind === 'flag') continue
        if (r.kind === 'pad') {
          // 起飞台是个白盘 → 窗口里得有一个接近纯白的像素（没被树/装饰埋掉）
          const ok = r.best != null && r.best < 70
          check(
            `${r.label} 起飞台白盘可见（没被埋掉）`,
            ok,
            `平均=${r.rgb.join(',')} 窗口内最接近白色=${r.best == null ? 'n/a' : r.best.toFixed(0)}`,
          )
          continue
        }
        if (r.kind === 'takeoffFlag') {
          // 旗面本色布 + 白箭头，被光照压暗 → 阈值放宽
          const ok = r.best != null && r.best < 90
          check(
            `${r.label} 旗面是本色 ${COLORS[r.p].name}`,
            ok,
            `平均=${r.rgb.join(',')} 窗口内最接近本色=${r.best == null ? 'n/a' : r.best.toFixed(0)}`,
          )
          continue
        }
        if (r.kind === 'hub') {
          const want = (await evaluate(`window.__light(${LIGHT[r.p]})`))
          const d = dist(r.rgb, want)
          check(`${r.label} 机库底板是浅${COLORS[r.p].name}`, d < 90, `rgb=${r.rgb.join(',')} 差=${d.toFixed(0)}`)
          continue
        }
        if (r.kind === 'pond') {
          // 池塘 = 浅蓝
          const d = dist(r.rgb, [0x8e, 0xd4, 0xf2])
          check(`${r.label} 是池塘蓝`, d < 70, `rgb=${r.rgb.join(',')}`)
          continue
        }
        const want = COLORS[r.p].rgb
        const d = dist(r.rgb, want)
        check(`${r.label} 颜色 = ${COLORS[r.p].name}(${hexOf(COLORS[r.p].hex)})`, d < 90, `rgb=${r.rgb.join(',')} 差=${d.toFixed(0)}`)
      }

      // 结构核对：三角旗 / 飞越起降小飞机 / 本色外圈 都真的加进了场景
      const art = await evaluate('window.__game.world.art')
      const count = (tag) => art.filter((a) => a.tag === tag).length
      const crescents = art.filter((a) => a.tag === 'goalCrescent')
      check(
        '4 块「围着池塘的弯月」终点台面（内缘离池塘、外缘离 rel 55 距离不变）',
        crescents.length === 4 &&
          crescents.every((a) => Math.abs(a.rIn - 1.76) < 0.02 && Math.abs(a.rOut - 3.24) < 0.02) &&
          new Set(crescents.map((a) => a.color)).size === 4,
        `goalCrescent=${crescents.length} rIn=${crescents.map((a) => a.rIn?.toFixed(2)).join('/')}`,
      )
      check('4 面终点三角旗（本色）', count('flag') === 4 && new Set(art.filter((a) => a.tag === 'flag').map((a) => a.color)).size === 4, `flag=${count('flag')}`)
      check('4 架起飞图标 + 4 架降落图标', count('planeUp') === 4 && count('planeDown') === 4, `up=${count('planeUp')} down=${count('planeDown')}`)
      const ownRings = art.filter((a) => a.tag === 'ownRing')
      const padRings = ownRings.filter((a) => (a.y ?? 0) > 0.28) // 起飞台台面比格子高（padTop ≈ 0.31）
      check('8 个本色外圈（飞越点 + 落点）', ownRings.length - padRings.length === 8, `ownRing=${count('ownRing') - padRings.length}`)
      check(
        '4 个起飞台本色外圈（贴在台面上、比白盘大一圈）',
        padRings.length === 4 && padRings.every((a) => a.radius >= 0.52),
        `padRing=${padRings.length} r=${padRings.map((a) => (a.radius ?? 0).toFixed(2)).join('/')}`,
      )
      check('4 根起飞台旗杆（各朝自己的 rel 1）', count('takeoffFlag') === 4 && new Set(art.filter((a) => a.tag === 'takeoffFlag').map((a) => a.toward)).size === 4, `takeoffFlag=${count('takeoffFlag')}`)
      check('8 个飞越点动态光圈（4 向外 + 4 向内）', count('pulseOut') === 4 && count('pulseIn') === 4, `out=${count('pulseOut')} in=${count('pulseIn')}`)
      check('12 个走向箭头（4 边 × 3）', count('flowArrow') === 12, `flowArrow=${count('flowArrow')}`)
      check('20 个冲刺道指向箭头（4 × 5 格）', count('laneArrow') === 20, `laneArrow=${count('laneArrow')}`)
      check('4 条飞越虚线 + 20 个方向箭头', count('flyDash') === 4 && count('flyArrow') === 20, `dash=${count('flyDash')} arrow=${count('flyArrow')}`)
      check('4 条机库↔起飞台 跑道（长度 ≥ 3.5）', count('taxi') === 4 && art.filter((a) => a.tag === 'taxi').every((a) => a.len >= 3.5), `taxi=${count('taxi')} 最长 ${Math.max(...art.filter((a) => a.tag === 'taxi').map((a) => a.len)).toFixed(2)}`)

      // 跑道上的白色虚线：只该落在「机库板外 → 起飞台前」，而且间距均匀（曾经有一条跑到机库板上）
      const dashes = await evaluate(`(async () => {
        const GEOM = (await import('/src/config.js')).GEOM
        const w = window.__game.world
        const board = window.__game.board
        return board.pads.map((pad) => {
          const ux = pad.taxi.to.x - pad.taxi.from.x
          const uz = pad.taxi.to.z - pad.taxi.from.z
          const tlen = Math.hypot(ux, uz)
          const nx = ux / tlen
          const nz = uz / tlen
          const ds = []
          w.scene.traverse((o) => {
            if (!o.isMesh) return
            const g = o.geometry?.parameters
            if (!g || Math.abs(g.height - 0.05) > 1e-6 || Math.abs(g.depth - 0.1) > 1e-6) return
            if (o.material?.color?.getHex() !== 0xffffff) return
            const dx = o.position.x - pad.taxi.from.x
            const dz = o.position.z - pad.taxi.from.z
            if (Math.abs(-dx * nz + dz * nx) > 0.05) return // 必须在这条跑道的中心线上
            ds.push(+((dx * nx + dz * nz)).toFixed(3))
          })
          ds.sort((a, b) => a - b)
          return {
            n: ds.length,
            ds,
            tlen: +tlen.toFixed(2),
            from: +(1.5 + GEOM.taxiDashInset).toFixed(3),
            to: +(tlen - GEOM.taxiDashInset).toFixed(3),
          }
        })
      })()`, { awaitPromise: true })
      const dashRow = (d) => {
        const step = (d.to - d.from) / (d.n + 1)
        // 每个白线在「第几等分」上 → 应该正好是 1,2,3…；同时首尾留白也等于这个 step
        return d.ds.map((v) => +((v - d.from) / step).toFixed(3))
      }
      const dashEnds = (d) => {
        const step = (d.to - d.from) / (d.n + 1)
        return [+(d.ds[0] - d.from).toFixed(3), +(d.to - d.ds[d.n - 1]).toFixed(3), +step.toFixed(3)]
      }
      const dashWant = await evaluate(`(async () => (await import('/src/config.js')).GEOM.taxiDashCount)()`, { awaitPromise: true })
      check(
        `跑道白虚线都画在「机库板外 → 起飞台前」（${dashWant} 条、一条都不压在机库板上）`,
        dashes.every((d) => d.n === dashWant && d.ds[0] > 1.5 + 0.2 && d.ds[d.n - 1] < d.tlen - 0.2),
        dashes.map((d) => `${d.n} 条 @${d.ds.join('/')} (长 ${d.tlen})`).join(' | '),
      )
      check(
        '跑道白虚线间距均匀（首尾留白、线间距离差 < 0.02）',
        dashes.every((d) => dashRow(d).every((v, i) => Math.abs(v - (i + 1)) < 0.02)),
        dashes.map((d, i) => `#${i} ${dashRow(d).join('/')} 首尾=${dashEnds(d).slice(0, 2).join('/')} step=${dashEnds(d)[2]}`).join(' | '),
      )

      check('无 JS 异常 / 控制台错误', errors.length === 0, errors.slice(0, 2).join(' | '))
      await send('Page.captureScreenshot', { format: 'png' })
    },
    { width: 1280, height: 800, webgl: true, url: `http://127.0.0.1:${PORT}/` },
  )
} finally {
  server.kill()
}

console.log(fail ? `\n❌ ${fail} 项视觉自检失败` : '\n✅ 视觉自检全部通过')
process.exit(fail ? 1 : 0)
