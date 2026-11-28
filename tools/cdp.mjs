/** 无头 Chrome + CDP 的最小驱动，供 e2e 脚本复用。 */
import { spawn } from 'node:child_process'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function withPage(fn, { port = 9336, width = 430, height = 900, url, profileDir = '/tmp/pi-chrome-e2e', webgl = false } = {}) {
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      // 无头环境要跑 WebGL 时必须用 SwiftShader 软渲染，而且不能 --disable-gpu
      ...(webgl ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--disable-gpu']),
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--mute-audio',
      // 自检要能验证「音效真的接上了」：允许无手势播放，AudioContext 才不会一直 suspended
      '--autoplay-policy=no-user-gesture-required',
      // 无头窗口容易被判定成「不可见」→ rAF 被节流，游戏内时间几乎不走。
      // 这几个开关关掉后台/遮挡节流，并让页面保持 active。
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=CalculateNativeWinOcclusion',
      `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  const errors = []
  let ws
  let id = 0
  const pending = new Map()
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id
      pending.set(i, { resolve, reject })
      ws.send(JSON.stringify({ id: i, method, params }))
    })

  try {
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break
      } catch {}
      await sleep(200)
    }
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const page = list.find((t) => t.type === 'page')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r) => ws.addEventListener('open', r))
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id)
        pending.delete(m.id)
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
        return
      }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails
        errors.push(d.exception?.description || d.text)
      }
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        const t = `${m.params.entry.text || ''} ${m.params.entry.url || ''}`
        if (!/favicon/.test(t)) errors.push(t)
      }
    })

    await send('Runtime.enable')
    await send('Page.enable')
    await send('Log.enable')
    // 关掉 HTTP / 模块缓存：复用同一个 profileDir 时，改完代码跑测试才不会读到旧模块
    await send('Network.enable')
    await send('Network.setCacheDisabled', { cacheDisabled: true })
    await send('Page.navigate', { url })
    await sleep(1200)
    // 页面保持前台/可见：否则 rAF 被节流，游戏内时钟几乎不动
    await send('Page.bringToFront').catch?.(() => {})
    try {
      await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    } catch {}
    try {
      await send('Page.setWebLifecycleState', { state: 'active' })
    } catch {}

    const evaluate = async (expression, opts = {}) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, ...opts })
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      }
      return r.result.value
    }
    const click = async (x, y) => {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    }
    const screenshot = async (file) => {
      const s = await send('Page.captureScreenshot', { format: 'png' })
      const fs = await import('node:fs')
      fs.writeFileSync(file, Buffer.from(s.data, 'base64'))
    }

    return await fn({ evaluate, click, screenshot, send, errors, sleep })
  } finally {
    try {
      ws?.close()
    } catch {}
    chrome.kill()
  }
}

/**
 * 起一个本地静态服务器（用 tools/serve.mjs，带 no-store + /__log 上报端点），
 * 等端口真的可连了再返回 { kill }。
 */
export async function startStaticServer(port = 5599, { quiet = true } = {}) {
  const root = new URL('..', import.meta.url).pathname
  const proc = spawn(process.execPath, ['tools/serve.mjs', String(port)], {
    cwd: root,
    stdio: quiet ? 'ignore' : 'inherit',
  })
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' })
      if (r.ok) break
    } catch {}
    await sleep(120)
  }
  return {
    kill: () => {
      try {
        proc.kill()
      } catch {}
    },
  }
}

/** 取画布指定矩形（360x640 逻辑坐标）的平均颜色 */
export function probeColor(x0, y0, x1, y1) {
  return `(() => {
    const c = document.getElementById('game');
    const kx = c.width / 360, ky = c.height / 640;
    const w = Math.max(1, Math.round((${x1} - ${x0}) * kx));
    const h = Math.max(1, Math.round((${y1} - ${y0}) * ky));
    const d = c.getContext('2d').getImageData(Math.round(${x0} * kx), Math.round(${y0} * ky), w, h).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++ }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  })()`
}

/** 从页面里取画布指定矩形内的“亮像素”数（坐标用 360x640 逻辑像素），用于断言 UI 真的画出来了 */
export function brightProbe(x0, y0, x1, y1, threshold = 200) {
  return `(() => {
    const c = document.getElementById('game');
    const kx = c.width / 360, ky = c.height / 640;
    const w = Math.max(1, Math.round((${x1} - ${x0}) * kx));
    const h = Math.max(1, Math.round((${y1} - ${y0}) * ky));
    const d = c.getContext('2d').getImageData(Math.round(${x0} * kx), Math.round(${y0} * ky), w, h).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > ${threshold}) n++;
    return n;
  })()`
}
