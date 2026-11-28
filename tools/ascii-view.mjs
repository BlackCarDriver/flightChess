/**
 * 把截屏降采样成 ASCII 字符画，方便「没有眼睛」时也能核对画面结构。
 * 用法：node tools/ascii-view.mjs [图片路径] [宽 列数]
 */
import { readFileSync } from 'node:fs'
import { withPage, sleep } from './cdp.mjs'

const file = process.argv[2] || new URL('../docs/screenshot-m0.png', import.meta.url).pathname
const COLS = Number(process.argv[3] || 72)

const b64 = readFileSync(file).toString('base64')

await withPage(
  async ({ evaluate }) => {
    const art = await evaluate(
      `(async () => {
        const img = new Image()
        img.src = 'data:image/png;base64,${b64}'
        await img.decode()
        const cols = ${COLS}
        const rows = Math.round((cols * img.naturalHeight) / img.naturalWidth / 2.1)
        const c = document.createElement('canvas')
        c.width = cols
        c.height = rows
        const ctx = c.getContext('2d')
        ctx.drawImage(img, 0, 0, cols, rows)
        const d = ctx.getImageData(0, 0, cols, rows).data
        const pal = [
          ['R', [242, 114, 140]], ['Y', [247, 201, 72]], ['B', [90, 169, 230]], ['G', [105, 201, 138]],
          ['.', [169, 223, 154]], [',', [234, 223, 196]], ['~', [142, 212, 242]], [' ', [214, 240, 255]],
          ['#', [255, 255, 255]], ['*', [120, 160, 120]],
        ]
        let out = ''
        for (let y = 0; y < rows; y++) {
          let line = ''
          for (let x = 0; x < cols; x++) {
            const i = (y * cols + x) * 4
            const px = [d[i], d[i + 1], d[i + 2]]
            let best = '?'
            let bd = 1e9
            for (const [ch, col] of pal) {
              const dist = (px[0] - col[0]) ** 2 + (px[1] - col[1]) ** 2 + (px[2] - col[2]) ** 2
              if (dist < bd) { bd = dist; best = ch }
            }
            line += best
          }
          out += line + '\\n'
        }
        return out
      })()`,
      { awaitPromise: true },
    )
    console.log(art)
    console.log('图例：R红 Y黄 B蓝 G绿 .=草 ,=沙 ~=池塘 空格=天空 #=白 *=深绿/树')
  },
  { width: 400, height: 300, url: 'about:blank' },
)
await sleep(100)
