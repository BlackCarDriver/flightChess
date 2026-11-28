/**
 * 3D 世界：棋盘、装饰、标记物、格号调试层。
 * 只负责「把数据画出来」，不含任何规则逻辑。
 */
import * as THREE from 'three'
import { BOARD, CAMERA, COLORS, GEOM, ringIndexFor, cornerOfPlayer, diagonalOpponent, playerColorIndex } from '../config.js'
import { relOfCell } from '../core/board.js'
import { makeTextSprite } from './labels.js'
import { OrbitCamera } from './orbit.js'

const hex = (n) => '#' + n.toString(16).padStart(6, '0')

// ---------- 小工具 ----------
function roundedSquareShape(size, r) {
  const h = size / 2
  const s = new THREE.Shape()
  s.moveTo(-h + r, -h)
  s.lineTo(h - r, -h)
  s.absarc(h - r, -h + r, r, -Math.PI / 2, 0, false)
  s.lineTo(h, h - r)
  s.absarc(h - r, h - r, r, 0, Math.PI / 2, false)
  s.lineTo(-h + r, h)
  s.absarc(-h + r, h - r, r, Math.PI / 2, Math.PI, false)
  s.lineTo(-h, -h + r)
  s.absarc(-h + r, -h + r, r, Math.PI, Math.PI * 1.5, false)
  return s
}

const BEVEL = 0.14

/**
 * 圆角方形底板。topY = 这台板「上表面」的世界 y（倒角会额外占高度，所以不能直接用 depth 定位）。
 * 注意：倒角上下各占 BEVEL，几何总高 = depth + 2*BEVEL。
 */
function plate(size, r, depth, color, topY) {
  const geo = new THREE.ExtrudeGeometry(roundedSquareShape(size, r), {
    depth,
    bevelEnabled: true,
    bevelSize: 0.18,
    bevelThickness: BEVEL,
    bevelSegments: 2,
    curveSegments: 14,
  })
  geo.rotateX(-Math.PI / 2)
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color }))
  mesh.position.y = topY - (depth + BEVEL)
  mesh.receiveShadow = true
  return mesh
}

function disc(radius, h, color, x, z, y = 0) {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius * 0.96, h, 20),
    new THREE.MeshLambertMaterial({ color }),
  )
  mesh.position.set(x, y + h / 2, z)
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

/**
 * 终点台：围着池塘的一段「弯月」（环形扇段）。
 * 内缘 = 距池塘 0.41、外缘 = 距 rel 55 格 0.76（与原来圆盘台面完全一致，只是形状变了），
 * 这样 4 枚棋子能沿着弧面排开，不用缩小、也不会互相叠在一起。
 * @param {number} rIn 内半径 @param {number} rOut 外半径
 * @param {number} a0 起始角（世界角 atan2(z, x)） @param {number} a1 结束角
 * @param {number} h 台面厚度 @param {number} color 本色
 */
function crescentPlate(rIn, rOut, a0, a1, h, color) {
  const shape = new THREE.Shape()
  // Shape 建在 XY 平面上，稍后 rotation.x = -π/2 会让 shape 的 +y 变成世界的 −z，
  // 所以这里把角度取反号，镜像回来才能落在正确的方向上。
  shape.absarc(0, 0, rOut, -a1, -a0, false)
  shape.absarc(0, 0, rIn, -a0, -a1, true)
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments: 30 })
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color }))
  mesh.rotation.x = -Math.PI / 2
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

/** 旗面贴图：本色底 + 白色描边 + 一个朝 +x 的大箭头（表示「往这个方向起飞」） */
function makeFlagTexture(col) {
  const c = document.createElement('canvas')
  c.width = 132
  c.height = 92
  const g = c.getContext('2d')
  // 底：本色（下面压一点亮色，看起来是块布）
  g.fillStyle = hex(col.light)
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = hex(col.hex)
  g.fillRect(4, 4, c.width - 8, c.height - 8)
  // 白色外描边
  g.strokeStyle = '#ffffff'
  g.lineWidth = 7
  g.strokeRect(3.5, 3.5, c.width - 7, c.height - 7)
  // 白色粗箭头（朝 +x）
  g.fillStyle = '#ffffff'
  g.beginPath()
  const cy = c.height / 2
  g.moveTo(96, cy) // 箭尖
  g.lineTo(62, cy - 26)
  g.lineTo(62, cy - 10)
  g.lineTo(28, cy - 10)
  g.lineTo(28, cy + 10)
  g.lineTo(62, cy + 10)
  g.lineTo(62, cy + 26)
  g.closePath()
  g.fill()
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

function skyTexture() {
  const c = document.createElement('canvas')
  c.width = 4
  c.height = 256
  const ctx = c.getContext('2d')
  const g = ctx.createLinearGradient(0, 0, 0, 256)
  g.addColorStop(0, '#bfe6ff')
  g.addColorStop(0.5, '#e2f4ff')
  g.addColorStop(1, '#f7fcf3')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 4, 256)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/** 环上某格的行进方向（指向下一格，水平单位向量） */
function travelDir(cells, i) {
  const a = cells[i]
  const b = cells[(i + 1) % cells.length]
  const dx = b.x - a.x
  const dz = b.z - a.z
  const l = Math.hypot(dx, dz) || 1
  return { x: dx / l, z: dz / l }
}

/**
 * 一架低模小飞机（机头朝 +x、机翼水平）。用于「飞越点 = 起飞 / 落点 = 降落」的地面图案。
 */
function makePlane(colHex, scale = 2.2) {
  const g = new THREE.Group()
  const white = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.28 })
  const acc = new THREE.MeshLambertMaterial({ color: colHex, emissive: colHex, emissiveIntensity: 0.3 })

  // 机身
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.3, 8), white)
  body.rotation.z = Math.PI / 2
  body.castShadow = true
  g.add(body)
  // 机头
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.16, 8), white)
  nose.rotation.z = -Math.PI / 2
  nose.position.x = 0.23
  g.add(nose)
  // 主翼（本色）
  const wing = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.018, 0.42), acc)
  wing.position.set(-0.01, 0.01, 0)
  wing.rotation.y = 0.12
  wing.castShadow = true
  g.add(wing)
  // 尾翼
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.014, 0.17), acc)
  tail.position.set(-0.14, 0.01, 0)
  g.add(tail)
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.12, 0.016), acc)
  fin.position.set(-0.14, 0.07, 0)
  g.add(fin)
  g.scale.setScalar(scale)
  return g
}

/**
 * 两根短棒拼成的「>」箭头：尖端朝向 (dirX, dirZ)，平铺在地面上。
 * 走向箭头、冲刺道指向箭头都用它，保证样式一致。
 */
function makeChevron(dirX, dirZ, opt = {}) {
  const { len = 0.5, th = 0.62, width = 0.13, height = 0.05, color = 0xffffff, glow = 0.22, y = 0.035, center = false } = opt
  const g = new THREE.Group()
  const mat = new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: glow })
  // center=true 时把整个箭头的包围盒中心挪到原点（否则尖端在原点、箭身往后拖）
  const ox = center ? (len * Math.cos(th)) / 2 : 0
  for (const sgn of [1, -1]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(len, height, width), mat)
    bar.position.set(ox - (len * Math.cos(th)) / 2, 0, (sgn * len * Math.sin(th)) / 2)
    bar.rotation.y = sgn * th
    g.add(bar)
  }
  g.position.y = y
  g.rotation.y = Math.atan2(-dirZ, dirX)
  return g
}

// ---------- 主构建 ----------
export function createWorld(canvas, board) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))

  const scene = new THREE.Scene()
  scene.background = skyTexture()
  scene.fog = new THREE.Fog(0xe6f6ff, 55, 105)

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 400)
  const orbit = new OrbitCamera(camera, canvas)

  // 灯光
  const hemi = new THREE.HemisphereLight(0xffffff, 0xd6efc9, 1.15)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight(0xfff6df, 1.7)
  sun.position.set(14, 24, 12)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.camera.left = -18
  sun.shadow.camera.right = 18
  sun.shadow.camera.top = 18
  sun.shadow.camera.bottom = -18
  sun.shadow.camera.near = 1
  sun.shadow.camera.far = 70
  sun.shadow.bias = -0.0012
  sun.shadow.radius = 2
  scene.add(sun)

  // 岛屿底座：沙边 + 草面
  const island = new THREE.Group()
  // 草面上表面 = y 0（所有棋格、机库、树都以 y=0 为地面）
  island.add(plate(GEOM.sandHalf * 2, GEOM.sandCorner, 1.6, 0xeadfc4, -0.6))
  island.add(plate(GEOM.grassHalf * 2, GEOM.grassCorner, 0.52, 0xa9df9a, 0))
  scene.add(island)

  // 中央小池塘
  const pond = disc(GEOM.pondRadius, 0.1, 0x8ed4f2, 0, 0, 0.01)
  scene.add(pond)
  const pondRim = new THREE.Mesh(
    new THREE.TorusGeometry(GEOM.pondRadius, 0.1, 8, 40),
    new THREE.MeshLambertMaterial({ color: 0xf3efdf }),
  )
  pondRim.rotation.x = -Math.PI / 2
  pondRim.position.y = 0.09
  scene.add(pondRim)

  /**
   * 给某格加一圈「自身颜色」的外圈（样式同冲刺道的白圈，只是换成玩家本色）。
   * 本色圆盘 + 本色外圈靠亮度差区分：外圈加了自发光，看起来是道亮边。
   */
  function addOwnRing(cell, col, opts = {}) {
    const y = opts.y ?? GEOM.cellHeight + 0.012
    const radius = opts.radius ?? GEOM.cellRadius * 1.06
    art.push({ tag: 'ownRing', color: col.hex, x: cell.x, z: cell.z, y, radius })
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(radius, 0.055, 8, 28),
      new THREE.MeshLambertMaterial({ color: col.hex, emissive: col.hex, emissiveIntensity: 0.5 }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.set(cell.x, y, cell.z)
    scene.add(ring)
    return ring
  }

  /**
   * 飞越点 / 落点的「动态光圈」（M1.3）
   * inward=false：从格心向外扩散（起飞格 —— 表示「从这里飞出去」）
   * inward=true ：从格边缘向格心收拢（落点格 —— 表示「飞进来落在这里」）
   * 每格 2 圈错开相位，看起来是持续波动的。
   */
  const pulses = []
  function addPulse(cell, col, { inward }) {
    for (let k = 0; k < 2; k++) {
      const m = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.038, 6, 32),
        new THREE.MeshBasicMaterial({
          color: col.hex,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      m.rotation.x = -Math.PI / 2
      m.position.set(cell.x, GEOM.cellHeight + 0.022, cell.z)
      m.visible = false
      scene.add(m)
      pulses.push({ mesh: m, base: k * 0.5, inward, r0: GEOM.cellRadius * GEOM.pulseR0, r1: GEOM.cellRadius * GEOM.pulseR1 })
    }
    art.push({ tag: inward ? 'pulseIn' : 'pulseOut', color: col.hex, x: cell.x, z: cell.z })
  }

  /** 记录「新加的美术件」，供 visual-check 做结构核对 */
  const art = []

  // ---- 外环 52 格 ----
  const pickables = []
  const ringGroup = new THREE.Group()
  scene.add(ringGroup)

  board.cells.forEach((cell) => {
    const col = COLORS[cell.colorIndex]
    const mesh = disc(GEOM.cellRadius, GEOM.cellHeight, col.hex, cell.x, cell.z, 0)
    mesh.userData = { kind: 'ring', index: cell.i }
    ringGroup.add(mesh)
    pickables.push(mesh)
  })

  // ---- 外环 4 条边外侧的白色走向箭头（顺时针）----
  board.flowArrows.forEach((a) => {
    const g = makeChevron(a.dir.x, a.dir.z, { len: 0.5, y: 0.035 })
    g.position.x = a.x
    g.position.z = a.z
    scene.add(g)
    art.push({ tag: 'flowArrow', side: a.side, x: a.x, z: a.z, dir: a.dir })
  })

  // ---- 起飞台 / 机库 ----
  board.pads.forEach((pad) => {
    const col = COLORS[pad.colorIndex]
    const padR = GEOM.cellRadius * 1.15
    const padMesh = disc(padR, GEOM.padTop, 0xffffff, pad.takeoff.x, pad.takeoff.z, 0)
    padMesh.userData = { kind: 'takeoff', player: pad.player }
    scene.add(padMesh)
    pickables.push(padMesh)
    // 起飞台的本色外圈（和冲刺道 / 飞越点一样，一眼看出「这是哪一家的起飞台」）
    addOwnRing({ x: pad.takeoff.x, z: pad.takeoff.z }, col, {
      y: GEOM.padTop + 0.012,
      radius: padR + 0.05,
    })

    // 起飞台旗子（M1.3）：旗杆立在起飞台边缘，旗面上画一个指向自己 rel 1 的箭头。
    // 之前这里是个三角锥箭头，棋子站到起飞台上会穿模 → 换成「杆 + 牌」，牌面悬在棋子头顶之上。
    const rel1 = board.cells[pad.afterCell]
    const fx = rel1.x - pad.takeoff.x
    const fz = rel1.z - pad.takeoff.z
    const fl = Math.hypot(fx, fz) || 1
    const ux = fx / fl
    const uz = fz / fl
    // 旗杆立在起飞台「背后」（远离 rel 1 那一侧），不挡棋子也不挡视线
    const poleX = pad.takeoff.x - ux * 0.62
    const poleZ = pad.takeoff.z - uz * 0.62
    // M1.4：旗杆 2.05 → 2.5。可走棋子头顶的「向下箭头」在起飞台上会顶到旗面
    // （箭头尖 ≈ 1.94，旗面底原来 1.85）→ 把旗子整体抬高，两者彻底分开。
    const poleH = 2.5
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.045, poleH, 8),
      new THREE.MeshLambertMaterial({ color: 0xf7fbff, emissive: 0xf7fbff, emissiveIntensity: 0.25 }),
    )
    pole.position.set(poleX, poleH / 2, poleZ)
    pole.castShadow = true
    scene.add(pole)
    // 杆顶小圆球，看着更像个「旗杆」
    const knob = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 10, 8),
      new THREE.MeshLambertMaterial({ color: col.hex, emissive: col.hex, emissiveIntensity: 0.35 }),
    )
    knob.position.set(poleX, poleH + 0.05, poleZ)
    scene.add(knob)
    // 牌面：从杆顶朝 rel 1 方向水平伸出，略往上翘一点，俯视能看清箭头
    const flagW = 0.66 // 朝 rel 1 的长度
    const flagD = 0.46 // 宽度
    const flagGroup = new THREE.Group()
    flagGroup.position.set(poleX, poleH - 0.16, poleZ)
    flagGroup.rotation.y = Math.atan2(-uz, ux) // 让局部 +x 指向 rel 1
    const flagMat = new THREE.MeshLambertMaterial({
      map: makeFlagTexture(col),
      transparent: false,
      side: THREE.DoubleSide,
      emissive: 0xffffff,
      emissiveIntensity: 0.18,
    })
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(flagW, flagD), flagMat)
    flag.rotation.x = -Math.PI / 2 + 0.16 // 平放（略翘）：箭头在俯视视角里清清楚楚
    flag.position.x = flagW / 2
    flag.castShadow = true
    flagGroup.add(flag)
    flagGroup.userData = { kind: 'takeoffFlag', player: pad.player, toward: pad.afterCell }
    scene.add(flagGroup)
    art.push({
      tag: 'takeoffFlag',
      player: pad.player,
      toward: pad.afterCell,
      x: poleX,
      z: poleZ,
      // 旗面中心的世界坐标（visual-check 直接采样这里，看得见本色就说明旗子没被埋掉）
      fx: poleX + ux * (flagW / 2),
      fy: poleH - 0.16,
      fz: poleZ + uz * (flagW / 2),
      poleH,
    })

    // 机库 ↔ 起飞台的「跑道」：后续给已起飞棋子停放，越靠近对角越长
    const taxi = pad.taxi
    const tdx = taxi.to.x - taxi.from.x
    const tdz = taxi.to.z - taxi.from.z
    const tlen = Math.hypot(tdx, tdz)
    const tmat = new THREE.MeshLambertMaterial({ color: col.light })
    const path = new THREE.Mesh(new THREE.BoxGeometry(tlen, GEOM.taxiTop, GEOM.taxiWidth), tmat)
    path.position.set((taxi.from.x + taxi.to.x) / 2, GEOM.taxiTop / 2, (taxi.from.z + taxi.to.z) / 2)
    path.rotation.y = -Math.atan2(tdz, tdx)
    path.receiveShadow = true
    scene.add(path)
    // 跑道中间的白色虚线（一眼看出这是「能停车」的跑道）
    // 注意：跑道的起点是机库中心，所以按全长 1/4、2/4、3/4 摆的话，最靠后那条会落在机库板上。
    // 这里只在「机库板外 → 起飞台前」这一段里均匀摆，首尾各留 taxiDashInset。
    const dashMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.2 })
    const dashFrom = GEOM.hubRadius + GEOM.taxiDashInset
    const dashTo = tlen - GEOM.taxiDashInset
    const dashSpan = dashTo - dashFrom
    const dashN = dashSpan > 0.6 ? GEOM.taxiDashCount : 0
    const dashLen = Math.min(0.36, ((dashSpan / (dashN + 1)) * 7) / 10) // 线长恒定，靠间距区分疏密
    for (let k = 1; k <= dashN; k++) {
      const t = (dashFrom + (dashSpan * k) / (dashN + 1)) / tlen
      const dash = new THREE.Mesh(new THREE.BoxGeometry(dashLen, 0.05, 0.1), dashMat)
      dash.position.set(taxi.from.x + tdx * t, GEOM.taxiTop + 0.005, taxi.from.z + tdz * t)
      dash.rotation.y = -Math.atan2(tdz, tdx)
      scene.add(dash)
    }
    art.push({ tag: 'taxi', player: pad.player, len: tlen, width: GEOM.taxiWidth })

    // 机库底板 + 4 个停机位
    const hub = new THREE.Mesh(
      new THREE.CylinderGeometry(GEOM.hubRadius, GEOM.hubRadius + 0.06, GEOM.taxiTop, 24),
      new THREE.MeshLambertMaterial({ color: col.light }),
    )
    hub.position.set(pad.hub.x, GEOM.taxiTop / 2, pad.hub.z)
    hub.receiveShadow = true
    scene.add(hub)
    pad.slots.forEach((s) => {
      const slot = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.42, 0.06, 18),
        new THREE.MeshLambertMaterial({ color: col.hex }),
      )
      slot.position.set(s.x, GEOM.taxiTop + 0.03, s.z)
      slot.userData = { kind: 'hubSlot', player: pad.player }
      scene.add(slot)
      pickables.push(slot)
    })
  })

  // ---- 冲刺道 + 终点 ----
  board.lanes.forEach((lane) => {
    const col = COLORS[lane.colorIndex]
    lane.cells.forEach((c) => {
      const r = GEOM.laneCellRadius
      // 冲刺道格：和外环同一个颜色，外围加白圈（和外环区分开）
      const mesh = disc(r, GEOM.cellHeight * 1.15, col.hex, c.x, c.z, 0)
      mesh.userData = { kind: 'lane', player: lane.player, rel: c.rel }
      // 白色小箭头：指向终点，一眼看出这条道往里走
      {
        const chev = makeChevron(lane.dir.x, lane.dir.z, {
          len: 0.26,
          th: 0.7,
          width: 0.07,
          height: 0.032,
          glow: 0.4,
          center: true,
          y: GEOM.cellHeight * 1.15 + 0.02,
        })
        chev.position.x = c.x
        chev.position.z = c.z
        scene.add(chev)
        art.push({ tag: 'laneArrow', player: lane.player, rel: c.rel })
      }
      scene.add(mesh)
      pickables.push(mesh)

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(r * 0.96, 0.05, 8, 26),
        new THREE.MeshLambertMaterial({ color: 0xffffff }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(c.x, GEOM.cellHeight * 1.15 + 0.005, c.z)
      scene.add(ring)
    })
    // 终点台：一块围着池塘的弯月（4 块拼成一圈，块间留 8° 缝）
    const gRadius = Math.hypot(lane.goal.x, lane.goal.z) // 终点台圆心距棋盘中心
    const gIn = gRadius - GEOM.goalRadius
    const gOut = gRadius + GEOM.goalRadius
    const gAng = Math.atan2(lane.goal.z, lane.goal.x)
    const gHalf = Math.PI / 4 - (GEOM.goalArcGapDeg * Math.PI) / 180
    const goal = crescentPlate(gIn, gOut, gAng - gHalf, gAng + gHalf, GEOM.goalPlateH, col.hex)
    goal.userData = { kind: 'goal', player: lane.player }
    scene.add(goal)
    pickables.push(goal)
    art.push({ tag: 'goalCrescent', player: lane.player, color: col.hex, rIn: gIn, rOut: gOut })

    // 终点旗杆：立在弯月靠池塘那侧（避开棋子），杆子加高、旗面抬到棋子头顶之上
    const poleH = GEOM.goalFlagY - GEOM.goalPlateH + 0.1 // 杆顶比旗面顶边再高一点
    const fx = Math.cos(gAng) * (gIn + GEOM.goalFlagInset)
    const fz = Math.sin(gAng) * (gIn + GEOM.goalFlagInset)
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, poleH, 8),
      new THREE.MeshLambertMaterial({ color: 0xffffff }),
    )
    pole.position.set(fx, GEOM.goalPlateH - 0.15 + poleH / 2, fz)
    pole.castShadow = true
    scene.add(pole)
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), new THREE.MeshLambertMaterial({ color: 0xffffff }))
    knob.position.set(fx, GEOM.goalPlateH - 0.15 + poleH + 0.06, fz)
    scene.add(knob)

    // 三角旗（本色，向棋盘外侧飘）
    const flagShape = new THREE.Shape()
    flagShape.moveTo(0, 0)
    flagShape.lineTo(0.9, -0.25)
    flagShape.lineTo(0, -0.5)
    flagShape.closePath()
    const flag = new THREE.Mesh(
      new THREE.ShapeGeometry(flagShape),
      // 旗面是竖着的平面，正反两面受光差别大 → 加一点自发光，保证任何角度都是「本色三角」
      new THREE.MeshLambertMaterial({ color: col.hex, side: THREE.DoubleSide, emissive: col.hex, emissiveIntensity: 0.35 }),
    )
    flag.position.set(fx, GEOM.goalFlagY, fz)
    // 旗面朝向：旗子从旗杆往「棋盘外侧」展开
    const outAngle = Math.atan2(-fz, fx)
    flag.rotation.y = outAngle
    flag.castShadow = true
    scene.add(flag)
    art.push({ tag: 'flag', player: lane.player, color: col.hex, x: fx, z: fz, y: GEOM.goalFlagY })
  })

  // ---- 飞越点 / 飞越落点 / 分岔口 标记 ----
  // 格子朝棋盘外的方向（用于把地面图标挪到格子外侧，避开站在格上的棋子）
  const outwardOf = (cell) => {
    const l = Math.hypot(cell.x, cell.z) || 1
    return { x: cell.x / l, z: cell.z / l }
  }
  const bobbing = []
  const comets = []
  for (let p = 0; p < 4; p++) {
    const col = COLORS[playerColorIndex(p)]

    // 飞越点：飞机「起飞」图案（机头朝行进方向、抬头爬升）
    // 图标挪到格子**外侧**：棋子会站到这两格上，图标留在格心就会和棋子穿模
    const fc = board.cells[ringIndexFor(p, BOARD.flyoverRel)]
    const d = travelDir(board.cells, fc.i)
    const fo = outwardOf(fc)
    const up = makePlane(col.hex)
    up.position.set(fc.x + fo.x * 1.35, 2.05, fc.z + fo.z * 1.35)
    up.rotation.order = 'YZX'
    up.rotation.y = Math.atan2(-d.z, d.x) // 机头朝行进方向
    up.rotation.z = 0.55 // 抬头爬升
    scene.add(up)
    bobbing.push({ obj: up, base: 2.05, amp: 0.1, speed: 1.5 + p * 0.2 })
    addOwnRing(fc, col)
    addPulse(fc, col, { inward: false }) // 起飞格：光圈从格心向外扩散
    art.push({ tag: 'planeUp', player: p, color: col.hex, rel: BOARD.flyoverRel, x: up.position.x, z: up.position.z })

    // 飞越落点：飞机「降落」图案（机头朝行进方向、略低头、贴近地面）
    const lc = board.cells[ringIndexFor(p, BOARD.flyoverLandRel)]
    const dl = travelDir(board.cells, lc.i)
    const lo = outwardOf(lc)
    const down = makePlane(col.hex)
    down.position.set(lc.x + lo.x * 1.35, 1.8, lc.z + lo.z * 1.35)
    down.rotation.order = 'YZX'
    down.rotation.y = Math.atan2(-dl.z, dl.x)
    down.rotation.z = -0.26 // 低头下滑
    scene.add(down)
    bobbing.push({ obj: down, base: 1.8, amp: 0.07, speed: 1.9 })
    addOwnRing(lc, col)
    addPulse(lc, col, { inward: true }) // 落地格：光圈从四周向格心收拢
    art.push({ tag: 'planeDown', player: p, color: col.hex, rel: BOARD.flyoverLandRel, x: down.position.x, z: down.position.z })

    // 分岔口：指向冲刺道的小箭头
    const fk = board.cells[ringIndexFor(p, BOARD.forkRel)]
    const laneDir = board.lanes[p].dir
    // 分岔口箭头（压在第 50 格与第 51 格之间）：用自己本色，白色太容易混进白圈里
    const forkArrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.2, 0.5, 4),
      new THREE.MeshLambertMaterial({ color: col.hex, emissive: col.hex, emissiveIntensity: 0.25 }),
    )
    forkArrow.position.set(fk.x + laneDir.x * 0.55, 0.62, fk.z + laneDir.z * 0.55)
    forkArrow.rotation.x = Math.PI / 2
    forkArrow.rotation.z = -Math.atan2(laneDir.x, laneDir.z)
    scene.add(forkArrow)
  }

  // ---- 飞越弧线（虚线）+ 穿越点 ----
  board.flyovers.forEach((f) => {
    const col = COLORS[f.colorIndex]
    const curve = new THREE.QuadraticBezierCurve3(
      // 起降点抬到 1.7（比棋子最高点 1.31 还高）：弧线不会从站在格子上的棋子身上穿过去
      new THREE.Vector3(f.from.x, 1.7, f.from.z),
      new THREE.Vector3(f.control.x, 5.0, f.control.z),
      new THREE.Vector3(f.to.x, 1.7, f.to.z),
    )
    // 虚线：用一串短圆柱拼出来（Line 只有 1px 宽，远看几乎看不见）
    const dashMat = new THREE.MeshLambertMaterial({ color: col.hex, emissive: col.hex, emissiveIntensity: 0.55 })
    const dashGeo = new THREE.CylinderGeometry(0.06, 0.06, 1, 6)
    const up = new THREE.Vector3(0, 1, 0)
    const DASHES = 22
    const q = new THREE.Quaternion()
    for (let k = 0; k < DASHES; k++) {
      const t = (k + 0.5) / DASHES
      const p0 = curve.getPoint(Math.max(0, t - 0.012))
      const p1 = curve.getPoint(Math.min(1, t + 0.012))
      const len = Math.min(0.46, p0.distanceTo(p1))
      const dir = p1.clone().sub(p0).normalize()
      q.setFromUnitVectors(up, dir)
      const dash = new THREE.Mesh(dashGeo, dashMat)
      dash.position.copy(curve.getPoint(t))
      dash.quaternion.copy(q)
      dash.scale.set(1, len, 1)
      scene.add(dash)
    }
    art.push({ tag: 'flyDash', player: f.player ?? f.colorIndex, count: DASHES })

    // 方向指示：沿弧线放 5 个本色箭头（机头朝飞行方向），做得又大又亮
    for (const tt of [0.12, 0.31, 0.5, 0.69, 0.88]) {
      const p = curve.getPoint(tt)
      const tan = curve.getTangent(tt).normalize()
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.26, 0.66, 10),
        new THREE.MeshLambertMaterial({ color: col.hex, emissive: col.hex, emissiveIntensity: 0.85 }),
      )
      cone.position.copy(p)
      cone.quaternion.setFromUnitVectors(up, tan)
      scene.add(cone)
      // 白色小帽：让箭头在任何底色上都跳出来
      const cap = new THREE.Mesh(
        new THREE.ConeGeometry(0.11, 0.24, 8),
        new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.9 }),
      )
      cap.position.set(0, 0.19, 0)
      cone.add(cap)
      art.push({ tag: 'flyArrow', player: f.player ?? f.colorIndex, t: tt })
    }

    // 一颗沿弧线飞过去的光点：每秒都能看出「从哪飞到哪」
    const comet = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    )
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.34, 12, 10),
      new THREE.MeshBasicMaterial({ color: col.hex, transparent: true, opacity: 0.55 }),
    )
    comet.add(halo)
    scene.add(comet)
    comets.push({ curve, mesh: comet, speed: 0.32 + 0.04 * (f.player ?? 0), offset: 0.25 * (f.player ?? 0) })

    // 穿越点标记：冲刺道 rel 53 上的虚线光环（颜色 = 会踩到你的那个对手）
    const via = f.via
    const cross = new THREE.Mesh(
      new THREE.TorusGeometry(GEOM.cellRadius * 0.95, 0.045, 6, 22),
      new THREE.MeshBasicMaterial({ color: col.hex, transparent: true, opacity: 0.75 }),
    )
    cross.rotation.x = -Math.PI / 2
    cross.position.set(via.x, GEOM.cellHeight * 1.15 + 0.06, via.z)
    scene.add(cross)
  })

  // ---- 装饰：树、灌木、云 ----
  const deco = new THREE.Group()
  scene.add(deco)
  const treeAt = (x, z, s = 1) => {
    const g = new THREE.Group()
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16 * s, 0.2 * s, 0.8 * s, 7),
      new THREE.MeshLambertMaterial({ color: 0xc79b6b }),
    )
    trunk.position.y = 0.4 * s
    g.add(trunk)
    const leaves = [0, 1].map((k) => {
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry((0.78 - k * 0.18) * s, (0.95 - k * 0.12) * s, 9),
        new THREE.MeshLambertMaterial({ color: k === 0 ? 0x74c47f : 0x8ad892 }),
      )
      cone.position.y = (0.95 + k * 0.55) * s
      cone.castShadow = true
      return cone
    })
    g.add(...leaves)
    g.position.set(x, 0, z)
    deco.add(g)
  }
  GEOM.decoAngles.forEach((deg) => {
    // 装饰放在 4 个对角（折角外侧），不挡 4 条边上的机库/起飞台
    const a = (deg * Math.PI) / 180
    treeAt(Math.cos(a) * GEOM.treeRadius, Math.sin(a) * GEOM.treeRadius, 1.02)
  })
  const bushGeo = new THREE.SphereGeometry(0.5, 10, 8)
  for (const deg of GEOM.decoAngles) {
    for (let k = -1; k <= 1; k++) {
      if (k === 0) continue // 中间留一棵树的位置
      const a = ((deg * Math.PI) / 180) + k * 0.24
      const bush = new THREE.Mesh(bushGeo, new THREE.MeshLambertMaterial({ color: k < 0 ? 0x9fe0a8 : 0x8fd79b }))
      bush.position.set(Math.cos(a) * GEOM.bushRadius, 0.28, Math.sin(a) * GEOM.bushRadius)
      bush.scale.setScalar(0.7 + (((deg / 90) | 0) + k + 2) % 3 * 0.12)
      bush.castShadow = true
      deco.add(bush)
    }
  }
  // 天空不加云了：棋子飞越 / 走棋时云会飘到相机与棋盘之间挡视线（M2.3d 去掉）

  // ---- 格号调试层（D 键切换） ----
  let relLayer = null
  let relLayerPlayer = -1

  function clearRelLayer() {
    if (!relLayer) return
    scene.remove(relLayer)
    relLayer.traverse((o) => {
      if (o.material?.map) o.material.map.dispose()
      o.material?.dispose?.()
    })
    relLayer = null
    relLayerPlayer = -1
  }

  function setRelLayer(p) {
    clearRelLayer()
    if (p < 0) return
    relLayerPlayer = p
    relLayer = new THREE.Group()
    scene.add(relLayer)
    const col = COLORS[playerColorIndex(p)]
    const labelY = GEOM.cellHeight + 0.75

    for (const cell of board.cells) {
      const rel = relOfCell(p, cell.i)
      let text = rel === null ? '·' : String(rel)
      let bg = col.hex
      if (rel === BOARD.flyoverRel) text = `${rel}✈`
      else if (rel === BOARD.flyoverLandRel) text = `${rel}✈`
      else if (rel === BOARD.forkRel) text = `${rel}↘`
      const s = makeTextSprite(text, { bg, color: 0xffffff, scale: 0.34, padding: 7, alpha: rel === null ? 0.35 : 1 })
      s.position.set(cell.x, labelY, cell.z)
      relLayer.add(s)
    }
    for (const c of board.lanes[p].cells) {
      const s = makeTextSprite(String(c.rel), { bg: col.hex, color: 0xffffff, scale: 0.34, padding: 7 })
      s.position.set(c.x, labelY, c.z)
      relLayer.add(s)
    }
    const goal = board.lanes[p].goal
    const gs = makeTextSprite(`${goal.rel}★`, { bg: col.hex, color: 0xffffff, scale: 0.4, padding: 8 })
    gs.position.set(goal.x, labelY + 1.0, goal.z)
    relLayer.add(gs)

    const pad = board.pads[p]
    const ts = makeTextSprite('0 起飞', { bg: col.hex, color: 0xffffff, scale: 0.38, padding: 8 })
    ts.position.set(pad.takeoff.x, labelY, pad.takeoff.z)
    relLayer.add(ts)

    // 提示：自己永不踏足的两格
    const skipped = []
    for (const cell of board.cells) if (relOfCell(p, cell.i) === null) skipped.push(cell.i)
    skipped.forEach((i) => {
      const cell = board.cells[i]
      const s = makeTextSprite('×不走', { bg: 0x8899a6, color: 0xffffff, scale: 0.3, padding: 6, alpha: 0.55 })
      s.position.set(cell.x, labelY + 0.42, cell.z)
      relLayer.add(s)
    })
  }

  // ---- 高亮（hover / 选中） ----
  let highlight = null
  function highlightAt(mesh) {
    if (highlight) {
      scene.remove(highlight)
      highlight.geometry.dispose()
      highlight.material.dispose()
      highlight = null
    }
    if (!mesh) return
    const r =
      mesh.userData.kind === 'ring' ? GEOM.cellRadius * 1.4 : mesh.userData.kind === 'goal' ? 1.3 : GEOM.cellRadius * 1.05
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(r, 0.075, 8, 28),
      new THREE.MeshBasicMaterial({ color: 0xfff3b0 }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.set(mesh.position.x, mesh.position.y + mesh.geometry.parameters.height / 2 + 0.02, mesh.position.z)
    scene.add(ring)
    highlight = ring
  }

  function resize(w, h) {
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    // 画面整体下移一点：上面压着面板、下面是工具条，加上俯视透视，棋盘本来偏上。
    // 横屏开关开着时整个页面转了 90°，「下移」到了屏幕上会变成「左移」，反而把棋盘挤歪 → 直接不偏移。
    const rotated = document.body.classList.contains('landscape')
    const ratio = rotated ? 0 : h > w ? CAMERA.viewShiftPortrait : CAMERA.viewShiftLandscape
    const shift = Math.round(h * ratio)
    if (shift > 0) camera.setViewOffset(w, h, 0, -shift, w, h) // 负值 = 画面内容往下走
    else camera.clearViewOffset()
    camera.updateProjectionMatrix()
  }

  function setQuality(low) {
    renderer.setPixelRatio(low ? 1 : Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = !low
    sun.castShadow = !low
    scene.traverse((o) => {
      if (o.isMesh) o.material.needsUpdate = true
    })
  }

  let t = 0
  function update(dt) {
    t += dt
    orbit.update(dt)
    for (const b of bobbing) b.obj.position.y = b.base + Math.sin(t * b.speed) * b.amp
    for (const c of comets) {
      const u = (t * c.speed + c.offset) % 1.35
      if (u > 1) {
        c.mesh.visible = false
        continue
      }
      c.mesh.visible = true
      c.mesh.position.copy(c.curve.getPoint(u))
      const k = 1 - Math.abs(u - 0.5) * 0.6 // 中间稍大一点
      c.mesh.scale.setScalar(0.85 * k)
    }
    // 飞越点光圈：向外扩散 / 向内收拢，各 2 圈错开相位
    for (const q of pulses) {
      const u = (t * 0.55 + q.base) % 1
      q.mesh.visible = true
      const k = q.inward ? 1 - u : u // 向内：由大变小；向外：由小变大
      const rad = q.r0 + (q.r1 - q.r0) * k
      q.mesh.scale.set(rad, rad, 1)
      q.mesh.material.opacity = 0.75 * (q.inward ? 1 - k : 1 - u) * (0.35 + 0.65 * Math.sin(u * Math.PI))
    }
  }

  return {
    renderer,
    scene,
    camera,
    orbit,
    pickables,
    bobbing,
    pulses,
    art,
    resize,
    setQuality,
    update,
    setRelLayer,
    clearRelLayer,
    highlightAt,
    get relLayerPlayer() {
      return relLayerPlayer
    },
    /** 场景内部时钟（秒），测试用它和 pulse 的公式对齐 */
    get time() {
      return t
    },
    render: () => renderer.render(scene, camera),
  }
}
