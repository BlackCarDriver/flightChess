/**
 * 文字精灵（格号调试层、终点符号、HUD 内的浮动提示都用它）。
 * 用 canvas 画字 → CanvasTexture → Sprite，永远面向相机。
 */
import * as THREE from 'three'

const hex = (n) => '#' + n.toString(16).padStart(6, '0')

/**
 * @param {string} text
 * @param {{color?:number, bg?:number|string, alpha?:number, scale?:number, bold?:boolean, padding?:number}} o
 */
export function makeTextSprite(text, o = {}) {
  const { color = 0x33475b, bg = null, alpha = 1, scale = 0.5, bold = true, padding = 10 } = o
  const dpr = 2
  const fontPx = 34
  const font = `${bold ? '700 ' : ''}${fontPx}px -apple-system, "PingFang SC", Helvetica, sans-serif`

  const measure = document.createElement('canvas').getContext('2d')
  measure.font = font
  const w = Math.ceil(measure.measureText(text).width) + padding * 2
  const h = fontPx + padding * 2

  const c = document.createElement('canvas')
  c.width = w * dpr
  c.height = h * dpr
  const ctx = c.getContext('2d')
  ctx.scale(dpr, dpr)
  if (bg != null) {
    ctx.fillStyle = typeof bg === 'number' ? hex(bg) : bg
    const r = h / 2
    ctx.beginPath()
    ctx.roundRect(1, 1, w - 2, h - 2, r)
    ctx.fill()
  }
  ctx.font = font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = typeof color === 'number' ? hex(color) : color
  ctx.fillText(text, w / 2, h / 2 + 1)

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: alpha, depthWrite: false, depthTest: false })
  const sprite = new THREE.Sprite(mat)
  const s = scale * 0.016
  sprite.scale.set(w * s, h * s, 1)
  sprite.renderOrder = 10
  return sprite
}
