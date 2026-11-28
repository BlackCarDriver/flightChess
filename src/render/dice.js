/**
 * 中央池塘里的 3D 骰子（M1 新增）
 *
 * 掷骰子时：骰子从水下翻着跟头绕池塘游一圈 → 冒水花 → 浮出水面 → 停成「掷出的点数朝上」。
 * 骰子是倒过角的圆润方块，点数用实体小圆片贴在六个面上（不用贴图，永远是正圆、够黑够大）。
 * 只在表现层，点数由引擎给（联机时就是服务端下发的点数）。
 */
import * as THREE from 'three'

const SIZE = 0.9 // 骰子边长（水池半径 1.35，浮起来后要够醒目）
const ROUND = 0.19 // 倒角半径 —— 圆滚滚的可爱骰子，不是尖角盒子
const WATER_Y = 0.1 // 池塘水面高度
const FLOAT_Y = WATER_Y + SIZE * 0.6 // 浮起后骰子中心高度
const SINK_Y = WATER_Y - SIZE * 0.9 // 沉底
const HALF = SIZE / 2
const PIP_R = 0.082 // 点数半径（够大够清楚）
const PIP_D = 0.175 // 点数离面中心的最大偏移

/** 三段动画时长（秒）。M1.3：整体提速，掷一次约 0.8 秒就出点数 */
const T_SPIN = 0.5 // 水下翻跟头绕池塘游一圈
const T_RISE = 0.3 // 浮出水面 + 转正
const T_SINK = 0.36 // 用完沉回水里
const T_RIPPLE = 0.7 // 一圈涟漪扩散完的时间

/** 面顺序（BoxGeometry 材质顺序）：+x, -x, +y, -y, +z, -z ——— 对面点数和为 7 */
const FACE_VALUE = { px: 2, nx: 5, py: 1, ny: 6, pz: 3, nz: 4 }

/** 一点 → 面上的点位（-1 / 0 / 1 的网格坐标） */
const PIPS = {
  1: [[0, 0]],
  2: [[-1, -1], [1, 1]],
  3: [[-1, -1], [0, 0], [1, 1]],
  4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
  6: [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 0], [1, 1]],
}

/** 六个面的法线 + 面内基向量（right / up），用来把点数摆到面上 */
const FACES = [
  { n: new THREE.Vector3(0, 1, 0), r: new THREE.Vector3(1, 0, 0), u: new THREE.Vector3(0, 0, -1), v: FACE_VALUE.py },
  { n: new THREE.Vector3(0, -1, 0), r: new THREE.Vector3(1, 0, 0), u: new THREE.Vector3(0, 0, 1), v: FACE_VALUE.ny },
  { n: new THREE.Vector3(1, 0, 0), r: new THREE.Vector3(0, 0, -1), u: new THREE.Vector3(0, 1, 0), v: FACE_VALUE.px },
  { n: new THREE.Vector3(-1, 0, 0), r: new THREE.Vector3(0, 0, 1), u: new THREE.Vector3(0, 1, 0), v: FACE_VALUE.nx },
  { n: new THREE.Vector3(0, 0, 1), r: new THREE.Vector3(1, 0, 0), u: new THREE.Vector3(0, 1, 0), v: FACE_VALUE.pz },
  { n: new THREE.Vector3(0, 0, -1), r: new THREE.Vector3(-1, 0, 0), u: new THREE.Vector3(0, 1, 0), v: FACE_VALUE.nz },
]

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

/** 倒角立方体：把 BoxGeometry 的顶点按到「内立方 + 圆角」上 */
function roundedBox(size, radius, seg = 6) {
  const g = new THREE.BoxGeometry(size, size, size, seg, seg, seg)
  const pos = g.attributes.position
  const inner = size / 2 - radius
  const v = new THREE.Vector3()
  const c = new THREE.Vector3()
  const d = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i)
    c.set(clamp(v.x, -inner, inner), clamp(v.y, -inner, inner), clamp(v.z, -inner, inner))
    d.copy(v).sub(c)
    if (d.lengthSq() > 1e-10) d.normalize().multiplyScalar(radius)
    pos.setXYZ(i, c.x + d.x, c.y + d.y, c.z + d.z)
  }
  g.computeVertexNormals()
  return g
}

/** 让「点数 n」那一面朝上的四元数 */
function quatForUp(n) {
  const q = new THREE.Quaternion()
  const axis = new THREE.Vector3()
  let angle = 0
  if (n === 1) angle = 0 // +y 面本来就是朝上的
  else if (n === 6) {
    axis.set(1, 0, 0)
    angle = Math.PI
  } else if (n === 2) {
    axis.set(0, 0, 1)
    angle = Math.PI / 2
  } else if (n === 5) {
    axis.set(0, 0, 1)
    angle = -Math.PI / 2
  } else if (n === 3) {
    axis.set(1, 0, 0)
    angle = -Math.PI / 2
  } else if (n === 4) {
    axis.set(1, 0, 0)
    angle = Math.PI / 2
  }
  if (angle) q.setFromAxisAngle(axis, angle)
  return q
}

const easeOut = (u) => 1 - Math.pow(1 - u, 3)
const lerp = (a, b, u) => a + (b - a) * u

export function createDice({ scene }) {
  const group = new THREE.Group()
  group.position.set(0, SINK_Y, 0)
  group.visible = false
  scene.add(group)

  const bodyMat = new THREE.MeshLambertMaterial({ color: 0xfbfaf5, emissive: 0xffffff, emissiveIntensity: 0.14 })
  const pipMat = new THREE.MeshBasicMaterial({ color: 0x2f3b4a })
  const fadeMats = [bodyMat, pipMat]

  const cube = new THREE.Mesh(roundedBox(SIZE, ROUND), bodyMat)
  cube.castShadow = true
  // 点数用实体小圆片贴在六个面上
  const pipGeo = new THREE.CircleGeometry(PIP_R, 18)
  const toZ = new THREE.Vector3(0, 0, 1)
  for (const f of FACES) {
    for (const [gx, gy] of PIPS[f.v]) {
      const pip = new THREE.Mesh(pipGeo, pipMat)
      pip.position
        .copy(f.n)
        .multiplyScalar(HALF + 0.004)
        .addScaledVector(f.r, gx * PIP_D)
        .addScaledVector(f.u, gy * PIP_D)
      pip.quaternion.setFromUnitVectors(toZ, f.n)
      cube.add(pip)
    }
  }
  group.add(cube)

  // 水面涟漪（三圈交替扩散）
  const ripples = []
  for (let i = 0; i < 3; i++) {
    const m = new THREE.Mesh(
      new THREE.TorusGeometry(0.5, 0.055, 6, 36),
      new THREE.MeshBasicMaterial({ color: 0xd9f2ff, transparent: true, opacity: 0, depthWrite: false }),
    )
    m.rotation.x = -Math.PI / 2
    m.position.y = WATER_Y + 0.02
    m.visible = false
    scene.add(m)
    ripples.push({ mesh: m, t: 9, delay: i * 0.12 })
  }

  let state = 'idle' // idle | spin | rise | hold | sink
  let t = 0
  let value = 1
  const fromQ = new THREE.Quaternion()
  let toQ = new THREE.Quaternion()
  const riseFrom = new THREE.Vector3()
  let resolveRoll = null

  function resetRipples() {
    for (const r of ripples) {
      r.t = 9
      r.mesh.visible = false
      r.mesh.material.opacity = 0
    }
  }

  /** 开始掷：把骰子塞回水里开始翻滚 */
  function begin(v) {
    value = v
    group.visible = true
    group.position.set(0, SINK_Y, 0)
    group.scale.setScalar(1)
    toQ = quatForUp(v)
    state = 'spin'
    t = 0
    for (const r of ripples) r.t = -r.delay
    for (const m of fadeMats) {
      m.transparent = false
      m.opacity = 1
    }
  }

  /** 掷骰动画：返回 Promise，浮出水面并显示点数时 resolve */
  function roll(v) {
    return new Promise((resolve) => {
      resolveRoll = resolve
      begin(v)
    })
  }

  /** 沉回水里 */
  function sink() {
    if (state === 'idle' || state === 'sink') return
    state = 'sink'
    t = 0
    riseFrom.copy(group.position)
  }

  function update(dt) {
    if (group.visible) {
      t += dt
      if (state === 'spin') {
        // 在水下翻着跟头绕池塘游一圈
        const u = Math.min(1, t / T_SPIN)
        const a = u * Math.PI * 2.4
        const rad = 0.5 * (1 - 0.35 * u)
        group.position.set(Math.sin(a) * rad, SINK_Y + Math.sin(u * Math.PI) * 0.34, Math.cos(a) * rad)
        cube.rotation.set(a * 3.1 + 0.6, a * 2.3, a * 1.7)
        cube.scale.setScalar(1 + Math.sin(t * 22) * 0.03)
        if (u >= 1) {
          state = 'rise'
          t = 0
          fromQ.copy(cube.quaternion)
          riseFrom.copy(group.position)
          // 从翻滚姿态转到「点数朝上」，套一个随机朝向看着更自然
          toQ = new THREE.Quaternion()
            .setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI * 2)
            .multiply(quatForUp(value))
        }
      } else if (state === 'rise') {
        const u = Math.min(1, t / T_RISE)
        const e = easeOut(u)
        group.position.set(lerp(riseFrom.x, 0, e), lerp(riseFrom.y, FLOAT_Y, e), lerp(riseFrom.z, 0, e))
        cube.quaternion.slerpQuaternions(fromQ, toQ, e)
        cube.scale.setScalar(1)
        if (u >= 1) {
          state = 'hold'
          t = 0
          resolveRoll?.()
          resolveRoll = null
        }
      } else if (state === 'hold') {
        // 浮在水面上轻轻上下浮动 + 微转，告诉玩家「就是这个点数」
        group.position.set(0, FLOAT_Y + Math.sin(t * 2.2) * 0.035, 0)
        cube.quaternion.copy(toQ)
        cube.rotateY(Math.sin(t * 0.9) * 0.05)
      } else if (state === 'sink') {
        const u = Math.min(1, t / T_SINK)
        group.position.y = lerp(riseFrom.y, SINK_Y, u * u)
        cube.quaternion.copy(toQ)
        for (const m of fadeMats) {
          m.transparent = true
          m.opacity = 1 - u * 0.9
        }
        if (u >= 1) {
          state = 'idle'
          group.visible = false
          resetRipples()
        }
      }
    }

    // 涟漪
    for (const r of ripples) {
      r.t += dt
      if (r.t < 0) continue
      const u = r.t / T_RIPPLE
      if (u >= 1 || state === 'idle') {
        r.mesh.visible = false
        r.mesh.material.opacity = 0
        if (u >= 1) r.t = -0.16 // 循环
        continue
      }
      r.mesh.visible = true
      const s = 0.35 + u * 1.5
      r.mesh.scale.set(s, s, 1)
      r.mesh.material.opacity = 0.55 * (1 - u)
    }
  }

  return {
    group,
    cube,
    update,
    roll,
    sink,
    hide() {
      state = 'idle'
      group.visible = false
      resetRipples()
    },
    get value() {
      return value
    },
    get state() {
      return state
    },
    get visible() {
      return group.visible
    },
  }
}
