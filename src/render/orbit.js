/**
 * 轨道相机（自写，不依赖 three 的 examples，保证 vendor 只有一个文件）。
 *
 * 交互：
 *  - 单指拖拽 / 鼠标左键拖拽 → 绕棋盘旋转
 *  - 滚轮 / 双指捏合 → 缩放
 *  - 鼠标右键拖拽 / 双指同向拖拽 → 平移
 *  - R 键或双击 → 复位
 */
import * as THREE from 'three'
import { CAMERA, GEOM } from '../config.js'

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const DEG = Math.PI / 180

export class OrbitCamera {
  constructor(camera, dom) {
    this.camera = camera
    this.dom = dom
    this.target = new THREE.Vector3(0, 0, 0)
    this.goalTarget = new THREE.Vector3(0, 0, 0)
    this.theta = CAMERA.startThetaDeg * DEG
    this.phi = CAMERA.startPolarDeg * DEG
    this.radius = CAMERA.startRadius
    this.goalTheta = this.theta
    this.goalPhi = this.phi
    this.goalRadius = this.radius
    this.autoRotate = 0 // rad/s
    /**
     * 用户是否亲手动过镜头（拖拽 / 缩放 / 平移）。
     * 自动镜头（render/director.js）一旦看到它是 true 就把控制权交还给人，
     * 直到用户在面板上重新点「镜头 自动」。
     */
    this.userTouched = false

    this._pointers = new Map()
    this._lastPinch = 0
    this._userZoom = false
    this._inputUntil = 0 // 用户操作后的「跟手窗口」截止时间（performance.now）
    this.fitRadius = CAMERA.startRadius
    this._bind()
    this.apply(1)
  }

  /** 按屏幕比例算出「刚好装下整个岛」的距离；用户没手动缩放时自动跟随 */
  fit(aspect) {
    const vFov = CAMERA.fov * DEG
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect)
    const w = GEOM.sandHalf * 2 * 1.04
    const d = GEOM.sandHalf * 2 * Math.sin(this.goalPhi) * 1.18 + 3
    const r = Math.max(d / 2 / Math.tan(vFov / 2), w / 2 / Math.tan(hFov / 2)) * 1.06
    this.fitRadius = Math.min(r, CAMERA.maxRadius)
    if (!this._userZoom) {
      this.goalRadius = this.fitRadius
      this.radius = this.fitRadius
    }
    return this.fitRadius
  }

  /** 记一下「用户正在操作」：在接下来的一小段时间里相机用更快的插值（跟手） */
  _markInput() {
    this._inputUntil = performance.now() + 320
  }

  _bind() {
    const el = this.dom
    el.style.touchAction = 'none'

    el.addEventListener('pointerdown', (e) => {
      // 自动化测试会用假 pointerId 派发事件，此时 setPointerCapture 会抛 NotFoundError —— 包一层兜底
      try {
        el.setPointerCapture?.(e.pointerId)
      } catch {}
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, travel: 0 })
      this._markInput()
      // 注意：这里**不算**用户动过镜头。点棋子 / 点格子也会走 pointerdown，
      // 但那不是「拖画面」。只有累计真的拖动超过阈值（见 pointermove）才交还手动。
      if (this._pointers.size === 2) this._lastPinch = this._pinchDist()
    })

    el.addEventListener('pointermove', (e) => {
      const p = this._pointers.get(e.pointerId)
      if (!p) return
      const dx = e.clientX - p.x
      const dy = e.clientY - p.y
      p.x = e.clientX
      p.y = e.clientY
      // 累计位移超过 6px 才算「用户真的在拖画面」——点击棋子（手抖 1~2px）不会抢走自动镜头
      this._markInput()
      p.travel = (p.travel || 0) + Math.hypot(dx, dy)
      if (p.travel > 6) this.userTouched = true

      if (this._pointers.size === 1) {
        if (p.button === 2 || e.shiftKey) {
          this._pan(dx, dy)
        } else {
          this.goalTheta -= dx * 0.006
          this.goalPhi = clamp(this.goalPhi - dy * 0.006, CAMERA.minPolarDeg * DEG, CAMERA.maxPolarDeg * DEG)
        }
      } else if (this._pointers.size === 2) {
        const d = this._pinchDist()
        if (this._lastPinch > 0) {
          this.goalRadius = clamp((this.goalRadius * this._lastPinch) / d, CAMERA.minRadius, CAMERA.maxRadius)
          this._userZoom = true
        }
        this._lastPinch = d
        // 双指整体位移 → 平移
        this._pan(dx * 0.5, dy * 0.5)
      }
    })

    const up = (e) => {
      this._pointers.delete(e.pointerId)
      if (this._pointers.size < 2) this._lastPinch = 0
    }
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('pointerleave', up)

    el.addEventListener('wheel', (e) => {
      e.preventDefault()
      this._markInput()
      this.userTouched = true
      const k = Math.exp(e.deltaY * 0.0012)
      this.goalRadius = clamp(this.goalRadius * k, CAMERA.minRadius, CAMERA.maxRadius)
      this._userZoom = true
    }, { passive: false })

    el.addEventListener('dblclick', () => this.reset())
    el.addEventListener('contextmenu', (e) => e.preventDefault())
  }

  _pinchDist() {
    const [a, b] = [...this._pointers.values()]
    return Math.hypot(a.x - b.x, a.y - b.y) || 1
  }

  /** 给自动镜头（director）用：让出一帧的控制权（恢复自动时一起重置） */
  releaseToUser() {
    this.userTouched = true
  }

  _pan(dx, dy) {
    const s = this.radius * 0.0016
    const right = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2, this.theta + Math.PI / 2)
    const fwd = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2, this.theta)
    this.goalTarget.addScaledVector(right, -dx * s)
    this.goalTarget.addScaledVector(fwd, dy * s)
    const lim = 14
    this.goalTarget.x = clamp(this.goalTarget.x, -lim, lim)
    this.goalTarget.z = clamp(this.goalTarget.z, -lim, lim)
  }

  reset() {
    this.goalTheta = CAMERA.startThetaDeg * DEG
    this.goalPhi = CAMERA.startPolarDeg * DEG
    this.goalRadius = this.fitRadius
    this._userZoom = false
    this.goalTarget.set(0, 0, 0)
  }

  apply(k = 0.15) {
    this.theta += (this.goalTheta - this.theta) * k
    this.phi += (this.goalPhi - this.phi) * k
    this.radius += (this.goalRadius - this.radius) * k
    this.target.lerp(this.goalTarget, k)
    this.camera.position.setFromSphericalCoords(this.radius, this.phi, this.theta).add(this.target)
    this.camera.lookAt(this.target)
  }

  update(dt) {
    if (this.autoRotate) this.goalTheta += this.autoRotate * dt
    // 帧率无关的指数平滑：60fps 和 15fps 下「柔」的程度一样（以前固定 0.18/帧，帧率一低就变慢、一高就变冲）
    const d = Math.min(Math.max(dt, 0), 0.1)
    // 用户刚动过（拖拽 / 滚轮）→ 跟手；自动镜头 → 柔和
    const tau = performance.now() < this._inputUntil || this._pointers.size > 0 ? CAMERA.dragTau : CAMERA.smoothTau
    this.apply(1 - Math.exp(-d / tau))
  }
}
