/**
 * 屏幕坐标换算（支持「横屏开关」）
 *
 * 横屏的实现方式不是让浏览器转屏（浏览器不给这个权限），而是把整个 <body> 转 90°：
 *
 *   body.landscape { width: 100vh; height: 100vw;
 *                    transform-origin: 0 0;
 *                    transform: translateX(100vw) rotate(90deg) }
 *
 * 于是「画布本地坐标」和「视口坐标」差一个 90° 旋转。所有点选（射线拾取）、
 * 投影（把 3D 点换算成屏幕位置）都必须经过这里，否则手机横屏时点哪里都点不中。
 *
 * 变换推导（θ = 90°，顺时针；先旋转再平移）：
 *   视口 X = 100vw − 本地 y
 *   视口 Y = 本地 x
 * 反解：
 *   本地 x = 视口 Y
 *   本地 y = 100vw − 视口 X
 */
let canvas = null
let landscape = false

export function initScreen(cv) {
  canvas = cv
}

export function setLandscape(on) {
  landscape = !!on
}

export const isLandscape = () => landscape

/** 画布本地的逻辑尺寸（= 渲染尺寸，CSS 像素） */
export function localSize() {
  const w = window.innerWidth
  const h = window.innerHeight
  return landscape ? { w: h, h: w } : { w, h }
}

/** 视口坐标（pointer 事件的 clientX/clientY）→ 画布本地像素 */
export function pageToLocal(clientX, clientY) {
  if (!landscape) {
    const r = canvas.getBoundingClientRect()
    return { x: clientX - r.left, y: clientY - r.top, w: r.width, h: r.height }
  }
  return { x: clientY, y: window.innerWidth - clientX, w: window.innerHeight, h: window.innerWidth }
}

/** 画布本地像素 → 视口坐标（调试 / 测试里把 3D 点换算回屏幕位置） */
export function localToPage(lx, ly) {
  if (!landscape) {
    const r = canvas.getBoundingClientRect()
    return { x: r.left + lx, y: r.top + ly }
  }
  return { x: window.innerWidth - ly, y: lx }
}
