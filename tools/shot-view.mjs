/**
 * 按指定相机姿态截一张图（给人工核对用，不参与自检）。
 * 用法：node tools/shot-view.mjs [phi] [theta] [zoom] [输出路径] [hideUI] [targetX] [targetZ]
 *   phi   = 极角（弧度，0 = 正俯视，0.88 ≈ 斜 45°）
 *   theta = 方位角（弧度）
 *   zoom  = 相对自动取景半径的倍数（1 = 刚好装下整岛）
 * 例：node tools/shot-view.mjs 0.05 0 0.95 docs/screenshot-top.png 1
 */
import { spawn } from 'node:child_process'
import { withPage, sleep, startStaticServer } from './cdp.mjs'

const PORT = 5599
const root = new URL('..', import.meta.url).pathname
const server = await startStaticServer(PORT)
await sleep(700)

const phi = Number(process.argv[2] ?? 0.88)
const theta = Number(process.argv[3] ?? 0.3)
const zoom = Number(process.argv[4] ?? 1)
const out = process.argv[5] || 'docs/screenshot-view.png'
const hideUI = process.argv[6] === '1'
const tx = Number(process.argv[7] ?? 0)
const tz = Number(process.argv[8] ?? 0)

try {
  await withPage(
    async ({ evaluate, screenshot }) => {
      for (let i = 0; i < 40; i++) {
        if (await evaluate('!!window.__game?.ready').catch(() => false)) break
        await sleep(150)
      }
      await evaluate(`(() => {
        const o = window.__game.world.orbit
        o.goalPhi = o.phi = ${phi}
        o.goalTheta = o.theta = ${theta}
        o.goalRadius = o.radius = o.fitRadius * ${zoom}
        o.goalTarget.set(${tx}, 0, ${tz})
        o.target.set(${tx}, 0, ${tz})
        o.apply(1)
        ${
          hideUI
            ? "document.querySelectorAll('body *').forEach((e) => { if (e.tagName !== 'CANVAS') e.style.visibility = 'hidden' })"
            : ''
        }
      })()`)
      await sleep(700)
      await screenshot(out)
      console.log(`📸 ${out}  (phi=${phi} theta=${theta} zoom=${zoom})`)
    },
    { width: 1200, height: 1000, webgl: true, url: `http://127.0.0.1:${PORT}/` },
  )
} finally {
  server.kill()
}
