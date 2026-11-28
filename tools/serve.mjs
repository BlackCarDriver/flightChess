/**
 * 本地开发服务器（替代 python3 -m http.server）：
 * 一律发 Cache-Control: no-store，刷新必定拿到最新代码 —— 改完代码按 ⌘R 就生效。
 *
 * 用法：node tools/serve.mjs [端口]     默认 5599
 */
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { appendFileSync } from 'node:fs'
import { createReadStream, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'

const PORT = Number(process.argv[2] ?? 5599)
const ROOT = new URL('..', import.meta.url).pathname

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const LOG = '/tmp/flightChess-client.log'

createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0])
  // 浏览器端把启动错误 / 启动成功上报到这里，方便定位「点了没反应」这类问题
  if (url === '/__log') {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      try {
        appendFileSync(LOG, new Date().toISOString() + ' ' + body.slice(0, 4000) + '\n')
        console.log('client →', body.slice(0, 300))
      } catch {}
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end()
    })
    return
  }
  let file = normalize(join(ROOT, url))
  if (!file.startsWith(ROOT.replace(/\/$/, ''))) {
    res.writeHead(403).end('403')
    return
  }
  try {
    if (statSync(file).isDirectory()) file = join(file, 'index.html')
  } catch {
    res.writeHead(404, { 'Cache-Control': 'no-store' }).end('404 ' + url)
    return
  }
  try {
    const size = statSync(file).size
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
      'Content-Length': size,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    })
    createReadStream(file).pipe(res)
  } catch {
    res.writeHead(404, { 'Cache-Control': 'no-store' }).end('404')
  }
}).listen(PORT, '0.0.0.0', () => {
  console.log(`▶ 电脑打开：http://127.0.0.1:${PORT}/   （no-store：刷新一定拿最新代码）`)
  for (const list of Object.values(networkInterfaces())) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) console.log(`▶ 手机打开：http://${n.address}:${PORT}/`)
    }
  }
})
