/**
 * M0 冒烟测试：真实无头浏览器打开页面 → 断言渲染跑起来了 + 截屏。
 * 用法：node tools/smoke.mjs   （脚本自己起 http.server）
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

try {
  await withPage(
    async ({ evaluate, screenshot, errors, send }) => {
      // 等 __game 就绪
      let ready = false
      for (let i = 0; i < 40; i++) {
        ready = await evaluate('!!(window.__game && window.__game.ready)').catch(() => false)
        if (ready) break
        await sleep(150)
      }
      check('页面加载并初始化 __game', ready)
      if (!ready) {
        console.log('页面错误：', errors)
        return
      }

      const checks = await evaluate('window.__game.checks.map(c => ({name:c.name, ok:c.ok, extra:c.extra}))')
      const bad = checks.filter((c) => !c.ok)
      check(`棋盘几何自检 ${checks.length - bad.length}/${checks.length}`, bad.length === 0, bad.map((b) => b.name).join(','))

      const stats = await evaluate('window.__game.stats()')
      check('WebGL 有绘制调用', stats.calls > 20, `calls=${stats.calls}`)
      check('三角面数合理', stats.triangles > 5000, `tris=${stats.triangles}`)

      // 格号调试层
      await evaluate('window.__game.setDebugPlayer(0)')
      await sleep(300)
      const stats2 = await evaluate('window.__game.stats()')
      check('格号层开启后场景对象增加', stats2.relLayer === 0 && stats2.calls > stats.calls, `calls ${stats.calls}→${stats2.calls}`)

      // 点击已知格子（格号 10 → 界面上是「环上第 11 格」，格号从 1 开始数），断言 HUD 给出该格的 rel 刻度
      const pt = await evaluate('window.__game.screenOf(10)')
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 })
      await sleep(350)
      const info = await evaluate('window.__game.info()')
      check('点击格子 → HUD 显示 rel 刻度', info.includes('环上第 11 格'), info.slice(0, 70))

      await screenshot('docs/screenshot-m0.png')
      console.log('📸 docs/screenshot-m0.png')

      check('无 JS 异常 / 控制台错误', errors.length === 0, errors.slice(0, 3).join(' | '))
    },
    { width: 1280, height: 800, webgl: true, url: `http://127.0.0.1:${PORT}/` },
  )
} finally {
  server.kill()
}

console.log(fail ? `\n❌ 失败 ${fail} 项` : '\n✅ 冒烟测试全部通过')
process.exit(fail ? 1 : 0)
