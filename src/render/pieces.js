/**
 * 棋子表现层：动森风小动物棋子 + 补间动画
 *
 * 棋子造型：白色底座环 + 后脚 + 身体 + 大脑袋 + 眼睛/腮红 + 物种特征（狐狸/小鸡/企鹅/青蛙），
 * 全部程序化生成；换成 GLB 模型时只需替换 makePawn() 的返回值，其余代码不用动。
 *
 * M2.2「走格蹦跳」：每走一格都是 起跳压扁 → 腾空拉长 → 落地压扁 → 回弹，落地扬一圈尘土；
 * 站着不动时每隔几秒眨一下眼（两版棋子都通用，因为眼睛部件名都叫 eye）。
 */
import * as THREE from 'three'
import { COLORS, GEOM, PAWN_STYLE } from '../config.js'
import { layoutPieces, relPos, hubPos } from '../core/positions.js'

const PAWN_Y = GEOM.cellHeight // 棋子底面对齐格子上表面
const PAWN_SCALE = 1.4 // 棋子整体大小（棋盘 20×20 单位，1.4 ≈ 一格宽 0.72，手感饱满又不挡格）

/** M2.2 蹦跳手感参数（全部是「按比例」的量，不影响棋子尺寸） */
const HOP = {
  squashStart: 0.18, // 起跳前压扁：身体矮 18%、横向胖 10%
  stretchAir: 0.22, // 腾空最高点拉长 22%、横向收 11%
  squashLand: 0.2, // 落地压扁 20%
  upStart: 0.14, // 0 ~ 14% 是「蹲下去蓄力」阶段
  downAt: 0.84, // 84% 之后开始「砸向地面」
  rebound: 0.16, // 落地后回弹用时（秒）
  blinkEvery: [2.2, 5.6], // 两次眨眼之间的随机间隔
  blinkFirst: [0.8, 3.3], // 开局后第一次眨眼的随机延迟
  blinkDur: 0.11, // 一次眨眼用时（眼睛压扁到 12%）
}

/** 被踩（踩子）演出：呆住 → 弹起转两圈飞回机库 → 落地冲击；踩人的那头原地胜利小跳 */
const CAPTURE = {
  stun: 0.36, // 呆住多久（被踩的那一下先愣住）
  stunSquash: 0.16, // 呆住时压扁多少（被撞懵了）
  shake: 0.05, // 呆住时左右抖动的幅度
  shakeTimes: 3, // 抖几下
  fly: 0.95, // 飞回机库用时
  flyLift: 3.6, // 飞行弧线高度
  spin: 2, // 空中转几整圈（2 圈 = 720°）
  victoryHop: 0.24, // 胜利小跳：一次用时
  victoryLift: 0.3, // 胜利小跳：跳多高
  victoryTimes: 3, // 跳几下
  sparkCount: 8, // 每跳一次撒几颗小星星
}

/** 胜利星星：从棋子身上爆开、受重力下落、边转边淡出 */
const SPARKLE = { life: 0.75, gravity: 9.5, speed: [1.1, 2.7], rise: [0.4, 1.6], size: [0.85, 1.5] }

/** 落地扬起的尘土（M2.2b 加大过：原来太小看不清） */
const DUST = { ring: [0.26, 0.42], bit: 0.085, count: 7, life: 0.5, spread: 1.6 }

/**
 * 程序化「动森风」小动物棋子（→ 通关后可整块替换成 GLB 模型）。
 *
 * 统一骨架（局部坐标，总高 ≤ 0.80，乘 PAWN_SCALE 后世界高约 1.34，仍在头顶箭头下沿 1.43 之内）：
 *   白色底座环 → **四只脚（后脚 + 前脚，趴坐姿态）** → 椭球身体 → 大脑袋 → 眼睛（黑瞳 + 高光）→ 腮红 → 物种特征
 *
 * 物种按 colorIndex 定：0 红=小狐狸 / 1 黄=小鸡 / 2 蓝=小企鹅 / 3 绿=小青蛙
 * 朝向约定不变：脸（眼睛 / 喙 / 口鼻）永远朝 **+z**，棋子整体按行进方向旋转。
 * 每个部件都带 name，自动化测试可以据此检查「头/眼/脚/特征」是否齐全、有没有穿模。
 */
const SPECIES = ['fox', 'chick', 'penguin', 'frog']

/** 后脚（每只 2 只）：狐狸/青蛙在后（蹲坐），小鸡/企鹅居中（最初始版的样子） */
const FEET = {
  fox: { x: 0.108, y: 0.064, z: -0.105, r: 0.078, sca: [1, 0.55, 1.32] },
  chick: { x: 0.1, y: 0.058, z: 0.055, r: 0.07, sca: [1, 0.55, 1.25] },
  penguin: { x: 0.1, y: 0.058, z: 0.05, r: 0.07, sca: [1, 0.55, 1.25] },
  frog: { x: 0.112, y: 0.062, z: -0.1, r: 0.078, sca: [1, 0.55, 1.32] },
}

/**
 * 前肢（小手）：只有狐狸和青蛙有 —— 从身体**前面中间**往下垂，不是贴地的第 3/4 只脚。
 * 小鸡和企鹅本来就有「手」（翅膀 / 鳍），所以不再加前肢。
 */
const HANDS = {
  fox: { x: 0.098, y: 0.135, z: 0.128, r: 0.062, sca: [0.68, 1.85, 0.68], tilt: 0.1 },
  frog: { x: 0.104, y: 0.132, z: 0.132, r: 0.065, sca: [0.7, 1.8, 0.7], tilt: 0.12 },
}

/** 身体：狐狸要求「瘦长」（不圆鼓鼓），其它三只保持圆滚滚 */
const BODY = {
  fox: { y: 0.295, sca: [0.82, 1.18, 0.84] },
  chick: { y: 0.272, sca: [1.02, 0.92, 0.96] },
  penguin: { y: 0.278, sca: [0.96, 1, 0.94] },
  frog: { y: 0.268, sca: [1.08, 0.88, 1.02] },
}

/** 脑袋：狐狸头略小（身体瘦长后比例才协调） */
const HEAD = {
  fox: { r: 0.176, y: 0.585 },
  chick: { r: 0.185, y: 0.578 },
  penguin: { r: 0.185, y: 0.578 },
  frog: { r: 0.185, y: 0.572 },
}

function makeAnimalPawn(col, scale = 1, colorIndex = 0) {
  const g = new THREE.Group()
  const kind = SPECIES[colorIndex % SPECIES.length]
  const dark = new THREE.Color(col.hex).multiplyScalar(0.42)

  const bodyMat = new THREE.MeshLambertMaterial({ color: col.hex, emissive: col.hex, emissiveIntensity: 0.14 })
  const lightMat = new THREE.MeshLambertMaterial({ color: col.light, emissive: col.light, emissiveIntensity: 0.2 })
  const darkMat = new THREE.MeshLambertMaterial({ color: dark.getHex(), emissive: dark.getHex(), emissiveIntensity: 0.1 })
  const whiteMat = new THREE.MeshLambertMaterial({ color: 0xfdfdfb, emissive: 0xfdfdfb, emissiveIntensity: 0.12 })
  const pupilMat = new THREE.MeshLambertMaterial({ color: 0x33475b })
  const beakMat = new THREE.MeshLambertMaterial({ color: 0xf3a24d, emissive: 0xf3a24d, emissiveIntensity: 0.18 })
  const blushMat = new THREE.MeshLambertMaterial({ color: 0xf7a1b3, emissive: 0xf7a1b3, emissiveIntensity: 0.28 })
  const paw = new THREE.Color(col.hex).multiplyScalar(0.66)
  const pawMat = new THREE.MeshLambertMaterial({ color: paw.getHex(), emissive: paw.getHex(), emissiveIntensity: 0.1 })

  const SPH = (r, w = 16, h = 12) => new THREE.SphereGeometry(r, w, h)
  const CONE = (r, h, n = 10) => new THREE.ConeGeometry(r, h, n)
  /** 摆一个部件：rot（欧拉弧度）/ sca / 都可选 */
  const put = (name, geo, mat, pos, { rot = null, sca = null } = {}) => {
    const m = new THREE.Mesh(geo, mat)
    m.name = name
    m.position.set(pos[0], pos[1], pos[2])
    if (rot) m.rotation.set(rot[0], rot[1], rot[2])
    if (sca) m.scale.set(sca[0], sca[1], sca[2])
    g.add(m)
    return m
  }

  // ---------------- 共用骨架 ----------------
  // 白色底座环（远看 / 并排时能一眼认出「这是一枚棋子」）
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.035, 8, 20), whiteMat)
  ring.name = 'ring'
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.03
  g.add(ring)

  // 后脚（2 只）
  const fe = FEET[kind]
  for (const sx of [-1, 1]) put('foot', SPH(fe.r), pawMat, [sx * fe.x, fe.y, fe.z], { sca: fe.sca })

  // 前肢（小手）：狐狸 / 青蛙才有 —— 从身前中间垂下来，指尖离地一点点
  const ha = HANDS[kind]
  if (ha) {
    for (const sx of [-1, 1]) {
      put('frontFoot', SPH(ha.r, 12, 9), pawMat, [sx * ha.x, ha.y, ha.z], { rot: [0, 0, -sx * ha.tilt], sca: ha.sca })
    }
  }

  // 身体（狐狸瘦长、其它圆滚）
  const b = BODY[kind]
  put('body', SPH(0.235), bodyMat, [0, b.y, 0], { sca: b.sca })

  // 大脑袋（亮一档的颜色，和身体分层）
  const h = HEAD[kind]
  put('head', SPH(h.r), lightMat, [0, h.y, 0.005], { sca: [1, 0.96, 1] })

  // 腮红（两颊）
  put('blush', SPH(0.05, 12, 8), blushMat, [-0.138, h.y - 0.05, 0.108], { sca: [1, 0.62, 0.42] })
  put('blush', SPH(0.05, 12, 8), blushMat, [0.138, h.y - 0.05, 0.108], { sca: [1, 0.62, 0.42] })

  /** 标准眼睛：黑瞳 + 左上角白高光（青蛙用头顶凸眼，不走这里） */
  const eyes = (y, z, spread = 0.077, r = 0.046) => {
    for (const sx of [-1, 1]) {
      put('eye', SPH(r, 14, 10), pupilMat, [sx * spread, y, z])
      put('eyeShine', SPH(r * 0.42, 8, 6), whiteMat, [sx * spread + 0.015, y + r * 0.4, z + r * 0.42])
    }
  }

  // ---------------- 物种特征 ----------------
  if (kind === 'fox') {
    // 大尖耳朵（向外倾）+ 粉色内耳
    for (const sx of [-1, 1]) {
      put('ear', CONE(0.108, 0.2, 12), bodyMat, [sx * 0.132, 0.688, -0.012], { rot: [0, 0, -sx * 0.26] })
      put('earInner', CONE(0.058, 0.115, 10), blushMat, [sx * 0.136, 0.684, 0.04], { rot: [0.1, 0, -sx * 0.26] })
    }
    // 白色口鼻 + 小黑鼻头
    put('snout', SPH(0.088, 14, 10), whiteMat, [0, 0.532, 0.132], { sca: [1.02, 0.74, 0.92] })
    put('nose', SPH(0.036, 10, 8), pupilMat, [0, 0.576, 0.202])
    // 蓬松大尾巴（向后上翘，白尖）
    put('tail', CONE(0.105, 0.32), bodyMat, [0, 0.25, -0.235], { rot: [-1.18, 0, 0] })
    put('tailTip', SPH(0.055, 12, 9), whiteMat, [0, 0.335, -0.375])
    eyes(0.618, 0.148)
  } else if (kind === 'chick') {
    // 橙色小尖嘴（朝 +z）
    put('beak', CONE(0.058, 0.13), beakMat, [0, 0.548, 0.172], { rot: [Math.PI / 2, 0, 0] })
    // 头顶三根呆毛
    put('tuft', CONE(0.032, 0.1, 8), lightMat, [0, 0.712, -0.005], { rot: [-0.12, 0, 0.05] })
    put('tuft', CONE(0.024, 0.075, 6), lightMat, [-0.055, 0.702, 0.01], { rot: [-0.05, 0, 0.5] })
    put('tuft', CONE(0.024, 0.075, 6), lightMat, [0.055, 0.702, 0.01], { rot: [-0.05, 0, -0.5] })
    // 两侧小翅膀
    for (const sx of [-1, 1]) put('wing', SPH(0.115, 14, 10), bodyMat, [sx * 0.224, 0.3, 0.01], { sca: [0.42, 0.92, 1.08] })
    // 小尾巴：一颗黄色小圆球，长在屁股上
    put('tail', SPH(0.062, 14, 10), lightMat, [0, 0.238, -0.232])
    eyes(0.606, 0.152)
  } else if (kind === 'penguin') {
    // 白肚皮（贴在身体前侧）
    put('belly', SPH(0.195, 16, 12), whiteMat, [0, 0.3, 0.148], { sca: [0.92, 0.94, 0.52] })
    // 橙色扁嘴
    put('beak', CONE(0.05, 0.135), beakMat, [0, 0.548, 0.168], { rot: [Math.PI / 2, 0, 0], sca: [1.15, 1, 0.7] })
    // 手（鳍）：长椭圆朝下垂；上端贴身子、下端往外张一点（所以倾斜方向是 +sx）
    for (const sx of [-1, 1]) put('fin', SPH(0.1, 14, 10), bodyMat, [sx * 0.225, 0.315, 0.018], { rot: [0, 0, sx * 0.38], sca: [0.4, 1.3, 0.58] })
    eyes(0.606, 0.152, 0.072)
  } else {
    // 青蛙：头顶两只凸眼（不再画普通眼睛）
    for (const sx of [-1, 1]) {
      put('eyeBulge', SPH(0.082, 14, 10), lightMat, [sx * 0.118, 0.708, 0.072])
      put('eye', SPH(0.05, 12, 9), pupilMat, [sx * 0.124, 0.738, 0.138])
      put('eyeShine', SPH(0.021, 8, 6), whiteMat, [sx * 0.124 + 0.015, 0.754, 0.153])
    }
    // 大嘴巴（深色压扁球）
    put('mouth', SPH(0.098, 16, 8), darkMat, [0, 0.49, 0.128], { sca: [1.28, 0.3, 0.45] })
  }

  g.userData.species = kind
  // 记录未缩放时的真实头顶高度（狐狸耳朵最高 0.81、青蛙凸眼 0.78…），
  // 头顶箭头 / 光柱要靠它摆高度，否则耳朵会插进箭头里
  measure(g)
  g.scale.setScalar(scale)
  g.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true
      o.receiveShadow = false
    }
  })
  return g
}

/** 量出未缩放时的头顶高度，供头顶箭头 / 光柱按真实高度摆 */
function measure(g) {
  g.updateMatrixWorld(true)
  const bb = new THREE.Box3().setFromObject(g)
  g.userData.localTop = bb.max.y
  g.userData.localBottom = bb.min.y
}

/**
 * 最初版「小人」棋子：白色底座环 + 锥形身体 + 大圆脑袋 + 两只眼睛。
 * 保留它有两个原因：① 随时能一键退回最初版对比；② 换 GLB 时的最小可用替身。
 * （总高与动森版一样，都在 0.79 左右，所以布局、箭头、旗面间隙全部通用）
 */
export function makeClassicPawn(col, scale = 1) {
  const g = new THREE.Group()
  const bodyMat = new THREE.MeshLambertMaterial({ color: col.hex, emissive: col.hex, emissiveIntensity: 0.16 })
  const headMat = new THREE.MeshLambertMaterial({ color: col.light, emissive: col.light, emissiveIntensity: 0.22 })
  const whiteMat = new THREE.MeshLambertMaterial({ color: 0xfdfdfb, emissive: 0xfdfdfb, emissiveIntensity: 0.12 })
  const pupilMat = new THREE.MeshLambertMaterial({ color: 0x33475b })

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.035, 8, 20), whiteMat)
  ring.name = 'ring'
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.03
  g.add(ring)

  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.27, 0.46, 14), bodyMat)
  cone.name = 'body'
  cone.position.y = 0.26
  g.add(cone)

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 18, 14), headMat)
  head.name = 'head'
  head.position.set(0, 0.595, 0)
  g.add(head)

  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 10), pupilMat)
    eye.name = 'eye'
    eye.position.set(sx * 0.075, 0.63, 0.155)
    g.add(eye)
    const shine = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), whiteMat)
    shine.name = 'eyeShine'
    shine.position.set(sx * 0.075 + 0.016, 0.651, 0.185)
    g.add(shine)
  }

  g.userData.species = 'classic'
  measure(g)
  g.scale.setScalar(scale)
  g.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true
      o.receiveShadow = false
    }
  })
  return g
}

/** 造型开关：开局面板（房主选）/ config 默认 / 网址参数 ?pawn=classic 临时覆盖，三者优先级从高到低 */
const URL_STYLE = (() => {
  try {
    const q = new URLSearchParams(location.search).get('pawn')
    if (q === 'classic' || q === 'animal') return q
  } catch {
    /* node 环境没有 location，走 config */
  }
  return null
})()

let pawnStyle = URL_STYLE ?? PAWN_STYLE

/** 开局时由 game.start({ pawnStyle }) 设置：'animal' 小动物 / 'classic' 小人物 */
export function setPawnStyle(style) {
  if (style === 'animal' || style === 'classic') pawnStyle = style
  return pawnStyle
}

export function currentPawnStyle() {
  return pawnStyle
}

/** ⭐ 棋子造型的唯一入口（换 GLB 也只改这里） */
export function makePawn(col, scale = 1, colorIndex = 0) {
  return (pawnStyle === 'classic' ? makeClassicPawn : makeAnimalPawn)(col, scale, colorIndex)
}

export function createPieces({ board, game, scene }) {
  const group = new THREE.Group()
  scene.add(group)
  const views = new Map() // pieceId → { mesh, base, bob }
  const tweens = []
  const highlights = new Map() // pieceId → { ring, phase }
  let selectedId = null
  let t = 0

  // 尘土用的几何体只建一次（每次落地只新建材质）
  const DUST_RING_GEO = new THREE.RingGeometry(DUST.ring[0], DUST.ring[1], 18)
  const DUST_BIT_GEO = new THREE.SphereGeometry(DUST.bit, 6, 5)
  const puffs = []

  /** 落地扬尘：地上扩散一圈白环 + 几粒向外飞的小土粒，0.42 秒淡完自动回收 */
  function puff(x, y, z, power = 1) {
    const g = new THREE.Group()
    g.name = 'dust'
    g.position.set(x, y + 0.05, z)
    const ring = new THREE.Mesh(
      DUST_RING_GEO,
      new THREE.MeshBasicMaterial({ color: 0xf3e9d4, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide }),
    )
    ring.name = 'dustRing'
    ring.rotation.x = -Math.PI / 2
    ring.scale.setScalar(power)
    g.add(ring)
    const bits = []
    for (let i = 0; i < DUST.count; i++) {
      const m = new THREE.Mesh(
        DUST_BIT_GEO,
        new THREE.MeshLambertMaterial({ color: 0xf3e9d4, transparent: true, opacity: 0.85 }),
      )
      m.name = 'dustBit'
      const a = (i / DUST.count) * Math.PI * 2 + Math.random() * 0.7
      m.position.set(Math.cos(a) * 0.2 * power, 0.06, Math.sin(a) * 0.2 * power)
      m.userData.v = new THREE.Vector3(
        Math.cos(a) * DUST.spread * power,
        (0.95 + Math.random() * 0.6) * power,
        Math.sin(a) * DUST.spread * power,
      )
      g.add(m)
      bits.push(m)
    }
    group.add(g)
    puffs.push({ g, ring, bits, t: 0, power })
  }

  // ---------------- M2.3 飞越特效：蓄力 → 拖影 → 落地冲击波 ----------------
  const ghosts = [] // 飞行中的残影
  const shocks = [] // 落地冲击波（一圈圈扩散的亮环）
  const charges = [] // 蓄力（下蹲 + 脚下收拢的气流环）
  const SHOCK_GEO = new THREE.RingGeometry(0.95, 1, 40)
  const CHARGE_GEO = new THREE.RingGeometry(0.78, 1, 32)

  /** 落地冲击波：本色 + 白色的能量环一层层炸开 */
  function shock(x, y, z, color, { delay = 0, to = 3.2, dur = 0.44, opacity = 0.85 } = {}) {
    const mesh = new THREE.Mesh(
      SHOCK_GEO,
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
    )
    mesh.name = 'shock'
    mesh.rotation.x = -Math.PI / 2
    mesh.position.set(x, y + 0.04, z)
    mesh.visible = delay <= 0
    group.add(mesh)
    shocks.push({ mesh, t: 0, delay, from: 0.4, to, dur, opacity })
  }

  // 五角星薄片：只建一次几何，颜色靠材质（本色 / 白 / 亮黄随机）
  const STAR_GEO = (() => {
    const shape = new THREE.Shape()
    const R = 0.14
    const r = 0.062
    for (let i = 0; i < 10; i++) {
      const rad = i % 2 === 0 ? R : r
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2
      const x = Math.cos(a) * rad
      const y = Math.sin(a) * rad
      if (i === 0) shape.moveTo(x, y)
      else shape.lineTo(x, y)
    }
    shape.closePath()
    return new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: false })
  })()
  const sparkles = []

  /** 胜利的星星：一把五角星从身上炸开，边转边落边淡出（很吵，就是要看到「我赢了」） */
  function sparkle(x, y, z, color, count = CAPTURE.sparkCount) {
    for (let i = 0; i < count; i++) {
      const c = i % 3 === 0 ? 0xffffff : i % 3 === 1 ? 0xfff3b0 : color
      const mesh = new THREE.Mesh(
        STAR_GEO,
        new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
      )
      mesh.name = 'sparkle'
      const a = Math.random() * Math.PI * 2
      const sp = SPARKLE.speed[0] + Math.random() * (SPARKLE.speed[1] - SPARKLE.speed[0])
      mesh.position.set(x + Math.cos(a) * 0.12, y + 0.1 + Math.random() * 0.2, z + Math.sin(a) * 0.12)
      const sz = SPARKLE.size[0] + Math.random() * (SPARKLE.size[1] - SPARKLE.size[0])
      mesh.scale.setScalar(sz)
      mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3)
      group.add(mesh)
      sparkles.push({
        mesh,
        v: new THREE.Vector3(Math.cos(a) * sp, SPARKLE.rise[0] + Math.random() * (SPARKLE.rise[1] - SPARKLE.rise[0]), Math.sin(a) * sp),
        spin: new THREE.Vector3((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14),
        t: 0,
        life: SPARKLE.life * (0.8 + Math.random() * 0.4),
      })
    }
  }

  /**
   * 拖影：把棋子整只 clone 一份，所有部件换成同一个半透明的单色材质
   * （几何体共享，一次拖影只多 1 个材质，开销很小），0.34 秒淡出消失。
   */
  function spawnGhost(mesh, color) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending })
    const g = mesh.clone(true)
    g.userData = {}
    g.traverse((o) => {
      if (!o.isMesh) return
      if (o.name === 'hit') {
        o.visible = false
        return
      }
      o.userData = {}
      o.material = mat
      o.castShadow = false
    })
    g.name = 'ghost'
    group.add(g)
    ghosts.push({ g, mat, t: 0, dur: 0.42 })
  }

  /** 蓄力：压扁下蹲 + 脚下气流环从大收小（飞越前 0.26 秒，让人知道「要跳了」） */
  function charge(id, dur = 0.26) {
    const v = views.get(id)
    if (!v) return Promise.resolve()
    const ring = new THREE.Mesh(
      CHARGE_GEO,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
    )
    ring.name = 'chargeRing'
    ring.rotation.x = -Math.PI / 2
    ring.position.set(v.mesh.position.x, (v.groundY ?? PAWN_Y) + 0.04, v.mesh.position.z)
    group.add(ring)
    return new Promise((resolve) => charges.push({ v, ring, t: 0, dur, resolve, x0: v.mesh.position.x }))
  }

  /** 飞越落地的大冲击：大尘土 + 三圈冲击波 */
  function bigImpact(mesh, y) {
    const color = COLORS[mesh.userData?.colorIndex ?? 0].hex
    const x = mesh.position.x
    const z = mesh.position.z
    puff(x, y, z, 1.8)
    // 冲击波只是「一点余波」：两圈细细的、很淡
    shock(x, y, z, 0xffffff, { to: 2.2, dur: 0.38, opacity: 0.32 })
    shock(x, y, z, color, { to: 1.6, dur: 0.42, delay: 0.08, opacity: 0.2 })
  }

  /** 创建 / 重建全部棋子 */
  function build() {
    // 重开 / 换主题时把还在播的动画全部收尾，别让 await 卡在半路（棋子马上就拆掉了）
    for (const w of tweens.splice(0)) w.resolve?.()
    for (const c of charges.splice(0)) c.resolve?.()
    for (const st of stuns.splice(0)) st.resolve?.()
    for (const sp of sparkles.splice(0)) {
      group.remove(sp.mesh)
      sp.mesh.material.dispose()
    }
    for (const v of views.values()) group.remove(v.mesh)
    views.clear()
    for (const p of game.players) {
      const col = COLORS[p.colorIndex]
      for (const pc of p.pieces) {
        const mesh = makePawn(col, PAWN_SCALE, p.colorIndex)
        // 保留 makePawn 里写好的 userData.species，再补棋子身份字段
        mesh.userData = { ...mesh.userData, kind: 'piece', player: p.index, pieceId: pc.id, pieceIndex: pc.index, colorIndex: p.colorIndex }
        // 棋子可点击：把底座环和一个看不见的圆柱也加进去，点起来更容易
        // 半径 0.19（世界 ≈ 0.27）比并排间距 0.52 小，相邻棋子的点击区不会互相抢
        const hit = new THREE.Mesh(
          new THREE.CylinderGeometry(0.19, 0.19, 0.7, 8),
          new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
        )
        hit.position.y = 0.36
        hit.name = 'hit'
        hit.userData = mesh.userData
        mesh.add(hit)
        group.add(mesh)
        // 眼睛（黑瞳 + 高光）：眨眼时把它们压扁；两版棋子部件名一致，所以一份代码通吃
        const eyes = []
        mesh.traverse((o) => {
          if (o.isMesh && (o.name === 'eye' || o.name === 'eyeShine')) eyes.push({ o, sy: o.scale.y })
        })
        views.set(pc.id, {
          mesh,
          bob: 0,
          topLocal: mesh.userData.localTop ?? 1.1,
          baseScale: PAWN_SCALE,
          eyes,
          blinkAt: HOP.blinkFirst[0] + Math.random() * (HOP.blinkFirst[1] - HOP.blinkFirst[0]),
          blinkUntil: 0,
          punchT: 0,
        })
      }
    }
    sync(true)
  }

  /** 某枚棋子「规则算出来的」落点（起飞台 / 跑道队列 / 格子 / 终点） */
  function spotOf(id) {
    const l = layoutPieces(board, game).get(id)
    return l ? { x: l.x, z: l.z, y: l.y ?? GEOM.cellHeight, rot: l.rot ?? 0 } : null
  }

  /**
   * 从规则状态刷新所有棋子的位置。
   * smooth = true 时，「起飞台 / 跑道队列」上的棋子会滑过去而不是瞬移（前车走了，后车跟上）。
   */
  function sync({ smooth = false } = {}) {
    const layout = layoutPieces(board, game)
    for (const [id, v] of views) {
      const l = layout.get(id)
      if (!l) continue
      const onPad = typeof l.spot === 'string' && l.spot.startsWith('pad-')
      const gy = l.y ?? PAWN_Y
      const far = v.mesh.position.distanceTo(new THREE.Vector3(l.x, gy, l.z)) > 0.02
      v.groundY = gy
      if (smooth && onPad && far) {
        tweenTo(v.mesh, { x: l.x, z: l.z, y: gy }, 0.36, 0.1)
      } else {
        v.mesh.position.set(l.x, gy, l.z)
      }
      v.mesh.rotation.y = l.rot ?? 0
      const sc = PAWN_SCALE * (l.scale ?? 1)
      v.mesh.scale.setScalar(sc)
      v.baseScale = sc // 满格并排时会微缩，蹦跳/呼吸都在这个基准上按比例缩放
      v.spot = l.spot
      // 棋子实际头顶（世界坐标）：并排满格微缩时也跟着降下来
      v.topY = gy + (v.topLocal ?? 1.1) * PAWN_SCALE * (l.scale ?? 1)
    }
    refreshHighlights()
  }

  /** 当前回合玩家的机库发光圈 */
  let turnRing = null
  let turnGlow = null
  let turnPlayer = null
  function setTurn(playerIndex) {
    if (playerIndex === null || playerIndex === undefined || !game) {
      if (turnRing) turnRing.visible = false
      if (turnGlow) turnGlow.visible = false
      turnPlayer = null
      return
    }
    // 座位可以跳着坐：机库位置按 colorIndex 取，不按下标
    const col0 = game.players[playerIndex].colorIndex ?? playerIndex
    const hub = board.pads[col0].hub
    const col = COLORS[col0].hex
    if (!turnRing) {
      turnRing = new THREE.Mesh(
        new THREE.TorusGeometry(1.62, 0.1, 8, 48),
        new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.9, transparent: true, opacity: 0.95 }),
      )
      turnRing.rotation.x = -Math.PI / 2
      group.add(turnRing)
      turnGlow = new THREE.Mesh(
        new THREE.CircleGeometry(1.68, 40),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, depthWrite: false, blending: THREE.AdditiveBlending }),
      )
      turnGlow.rotation.x = -Math.PI / 2
      group.add(turnGlow)
    }
    for (const o of [turnRing, turnGlow]) {
      o.position.set(hub.x, PAWN_Y + 0.03, hub.z)
      o.material.color.setHex(col)
      if (o.material.emissive) o.material.emissive.setHex(col)
      o.visible = true
    }
    turnPlayer = playerIndex
  }

  /** 高亮「现在可以走」的棋子 */
  function setMovable(ids = []) {
    const set = new Set(ids)
    for (const id of [...highlights.keys()]) {
      if (!set.has(id)) {
        const h = highlights.get(id)
        for (const obj of [h.ring, h.arrow, h.beam]) {
          if (!obj) continue
          group.remove(obj)
          obj.traverse((o) => {
            o.geometry?.dispose?.()
            o.material?.dispose?.()
          })
        }
        highlights.delete(id)
      }
    }
    for (const id of set) {
      if (highlights.has(id)) continue
      const v = views.get(id)
      if (!v) continue
      const col = COLORS[game.players.find((p) => p.pieces.some((pc) => pc.id === id))?.colorIndex ?? 0]
      // 光圈：比棋子底盘大一圈，外面再套一层加色发光片，远看也能一眼找到能走的棋子
      const ring = new THREE.Group()
      const torus = new THREE.Mesh(
        new THREE.TorusGeometry(0.44, 0.055, 8, 28),
        new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.85, transparent: true, opacity: 0.95 }),
      )
      torus.rotation.x = -Math.PI / 2
      ring.add(torus)
      const glow = new THREE.Mesh(
        new THREE.CircleGeometry(0.52, 28),
        new THREE.MeshBasicMaterial({ color: col.hex, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending }),
      )
      glow.rotation.x = -Math.PI / 2
      glow.position.y = -0.012
      ring.add(glow)
      const gy = v.groundY ?? PAWN_Y
      ring.position.set(v.mesh.position.x, gy + 0.02, v.mesh.position.z)
      ring.userData = { kind: 'pieceHint', pieceId: id, colorIndex: col.colorIndex }
      group.add(ring)

      // 头顶的「向下箭头」：悬在棋子上方、上下浮动 + 自转，一眼就能看出这几枚可以走
      const arrow = new THREE.Group()
      const head = new THREE.Group()
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.26, 0.42, 4),
        new THREE.MeshLambertMaterial({
          color: 0xffffff,
          emissive: 0xffffff,
          emissiveIntensity: 0.95,
          transparent: true,
          opacity: 0.96,
        }),
      )
      cone.rotation.x = Math.PI // 尖朝下，指着棋子
      cone.rotation.y = Math.PI / 4
      head.add(cone)
      // 箭头外面套一圈本色，跟队伍色对应
      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(0.32, 0.05, 6, 24),
        new THREE.MeshBasicMaterial({ color: col.hex, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }),
      )
      halo.rotation.x = Math.PI / 2
      head.add(halo)
      // 箭头尖 = 棋子头顶上方 0.01（锥体高 0.42、尖朝下，所以中心抬 0.22）
      const baseY = (v.topY ?? gy + 1.1) + 0.22 - gy
      head.position.y = baseY
      arrow.add(head)
      arrow.position.set(v.mesh.position.x, gy, v.mesh.position.z)
      arrow.userData = { kind: 'pieceArrow', pieceId: id }
      group.add(arrow)

      // 一束本色「光柱」：从地面往上 1.1，加色混合。跳起来的时候它也跟着亮一下，
      // 余光扫过棋盘就能注意到（M1.4c：让"可走"这件事靠"动 + 亮"传达，而不是靠一个小箭头）
      const beamH = Math.max(1.1, (v.topY ?? gy + 1.1) - gy + 0.06)
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.3, 0.4, beamH, 18, 1, true),
        new THREE.MeshBasicMaterial({
          color: col.hex,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
        }),
      )
      beam.position.set(v.mesh.position.x, gy + beamH / 2, v.mesh.position.z)
      beam.userData = { kind: 'pieceBeam', pieceId: id, colorIndex: col.colorIndex }
      group.add(beam)

      // beamY 存「相对地面的半高」，refreshHighlights 每次再加上当前地面高度
      highlights.set(id, { ring, glow, arrow, beam, baseY, beamY: beamH / 2, phase: Math.random() * 6 })
    }
  }

  function refreshHighlights() {
    for (const [id, h] of highlights) {
      const v = views.get(id)
      if (!v) continue
      const gy = v.groundY ?? PAWN_Y
      h.ring.position.set(v.mesh.position.x, gy + 0.02, v.mesh.position.z)
      if (h.arrow) h.arrow.position.set(v.mesh.position.x, gy, v.mesh.position.z)
      if (h.beam) h.beam.position.set(v.mesh.position.x, gy + (h.beamY ?? 0.55), v.mesh.position.z)
    }
  }

  function setSelected(id) {
    selectedId = id
  }

  // ---------------- 补间动画 ----------------
  /** 两点角度之间的最短差（-π ~ π），保证转身是「就近转」而不是绕一大圈 */
  function shortestAngle(from, to) {
    let d = (to - from) % (Math.PI * 2)
    if (d > Math.PI) d -= Math.PI * 2
    if (d < -Math.PI) d += Math.PI * 2
    return d
  }

  /** pt 可以是 relPos() 的结果（带 dir）或 layoutPieces() 的落点（带 rot）→ 到站后脸朝那个方向 */
  const facingOf = (to) => (to.dir ? Math.atan2(to.dir.x, to.dir.z) : typeof to.rot === 'number' ? to.rot : null)

  /**
   * 蹦跳的「压扁 / 拉长」曲线（squash & stretch）：
   *   0 ~ 14%   蹲下去蓄力 → 最扁
   *   14 ~ 84%  腾空 → 最高点最瘦长
   *   84 ~ 100% 砸向地面 → 落地最扁（回弹交给 punchT 处理）
   */
  function squashCurve(u) {
    if (u < HOP.upStart) return -HOP.squashStart * Math.sin((u / HOP.upStart) * Math.PI * 0.5)
    if (u < HOP.downAt) return HOP.stretchAir * Math.sin(((u - HOP.upStart) / (HOP.downAt - HOP.upStart)) * Math.PI)
    return -HOP.squashLand * Math.sin(((u - HOP.downAt) / (1 - HOP.downAt)) * Math.PI * 0.5)
  }

  /** sq > 0 = 纵向拉长（横向收），sq < 0 = 纵向压扁（横向胖） */
  function applySquash(mesh, base, sq) {
    const wide = 1 - sq * 0.5
    mesh.scale.set(base * wide, base * (1 + sq), base * wide)
  }

  function tweenTo(mesh, to, dur, lift = 0.15, squash = false) {
    return new Promise((resolve) => {
      const rot = facingOf(to)
      const v = views.get(mesh.userData?.pieceId)
      // 上一格的落地回弹还没弹完就又起跳 → 直接交棒给新的 squash，避免两套缩放打架
      if (v) v.punchT = 0
      tweens.push({
        mesh,
        from: mesh.position.clone(),
        to: new THREE.Vector3(to.x, to.y ?? PAWN_Y, to.z),
        dur: Math.max(0.001, dur),
        t: 0,
        lift,
        squash,
        baseScale: v?.baseScale ?? PAWN_SCALE,
        rotFrom: rot == null ? 0 : mesh.rotation.y,
        rotDelta: rot == null ? 0 : shortestAngle(mesh.rotation.y, rot),
        hasRot: rot != null,
        resolve,
      })
    })
  }

  /** 沿一串点逐格蹦过去（每格 perCell 秒：压扁起跳 + 空中拉长 + 落地压扁扬尘 + 转向下一格） */
  async function walk(id, points, perCell = 0.09, onStep = null) {
    const v = views.get(id)
    if (!v) return
    for (let i = 0; i < points.length; i++) {
      await tweenTo(v.mesh, points[i], perCell, 0.3, true)
      // 落地那一刻才响「哒」：跳的时候配一声音，节奏和画面踩得上
      onStep?.(i)
    }
  }

  /** 一次性跳过去（起飞 / 跳格 / 回机库）。贴地滑行（lift 很小）不带 squash，避免「蹭」着走还压扁 */
  async function hopTo(id, pt, dur = 0.42, lift = 0.7) {
    const v = views.get(id)
    if (!v) return
    await tweenTo(v.mesh, pt, dur, lift, lift >= 0.25)
  }

  /**
   * 飞越：蓄力下蹲（0.26 秒）→ 沿飞越弧线飞过去（空中留一串拖影）→ 落地三圈冲击波 + 大尘土。
   * 弧线和地上画的那条虚线弧重合，不是一条直线。
   */
  async function flyArc(id, pt, dur = 0.8, lift = 3.2, { chargeDur = 0.26 } = {}) {
    const v = views.get(id)
    if (!v) return
    if (chargeDur > 0) await charge(id, chargeDur)
    await tweenArc(v.mesh, pt, dur, lift)
  }

  const stuns = [] // 被踩之后「呆住」的棋子

  /**
   * 呆住：被踩的那一刹那先愣在原地 —— 压扁一点、左右抖两下、脚下扬起小尘土。
   * 抖动幅度线性衰减，抖完自动交棒给 knockHome 的飞行。
   */
  function stun(id) {
    const v = views.get(id)
    if (!v) return Promise.resolve()
    puff(v.mesh.position.x, v.groundY ?? PAWN_Y, v.mesh.position.z, 0.6)
    return new Promise((resolve) => {
      stuns.push({ v, t: 0, dur: CAPTURE.stun, x0: v.mesh.position.x, z0: v.mesh.position.z, resolve })
    })
  }

  /**
   * 被踩：呆住（0.36 秒）→ 弹起转两圈（720°）飞回自己的机库停机位 → 落地大尘土 + 冲击波。
   * @param {string} id 被踩的棋子 @param {{x:number,z:number,y:number,dir:object}} pt 机库停机位
   */
  async function knockHome(id, pt) {
    const v = views.get(id)
    if (!v) return
    await stun(id)
    await tweenArc(v.mesh, pt, CAPTURE.fly, CAPTURE.flyLift, { spin: CAPTURE.spin, ghost: true, big: true })
  }

  /**
   * 踩人成功：发起方原地庆祝（很吵）—— 脚下两圈本色冲击波 → 连跳三下，
   * 每跳撒一把五角星 + 落地小尘土。全程不带位移，棋子不会被跳歪。
   */
  async function victory(id) {
    const v = views.get(id)
    if (!v) return
    const x = v.mesh.position.x
    const z = v.mesh.position.z
    const y = v.groundY ?? PAWN_Y
    const color = COLORS[v.mesh.userData?.colorIndex ?? 0].hex
    const stay = { x, y, z }
    // 先来一记：脚下本色能量环炸开
    shock(x, y, z, color, { to: 2.0, dur: 0.44, opacity: 0.55 })
    shock(x, y, z, 0xffffff, { to: 1.3, dur: 0.36, delay: 0.06, opacity: 0.38 })
    for (let i = 0; i < CAPTURE.victoryTimes; i++) {
      sparkle(x, y + 0.85, z, color) // 起跳同时撒星星
      await tweenTo(v.mesh, stay, CAPTURE.victoryHop, CAPTURE.victoryLift, true)
      puff(x, y, z, 0.75) // 落地小尘土
    }
  }

  function tweenArc(mesh, to, dur, lift, { spin = 0, ghost = true, big = true } = {}) {
    return new Promise((resolve) => {
      const rot = facingOf(to)
      const delta = rot == null ? 0 : shortestAngle(mesh.rotation.y, rot)
      // 转圈方向跟「最后要朝向哪」保持一致，这样净转角 = 圈数 + 朝向修正，不会少转
      const spinDir = delta < 0 ? -1 : 1
      tweens.push({
        mesh,
        from: mesh.position.clone(),
        to: new THREE.Vector3(to.x, to.y ?? PAWN_Y, to.z),
        dur,
        lift,
        arc: true,
        squash: true,
        spin: spin ? spin * spinDir : 0, // 空中转的圈数（被踩回机库 = 2 圈，方向同上）
        ghost: ghost ? COLORS[mesh.userData?.colorIndex ?? 0].hex : null, // 空中撒本色拖影
        big, // 落地时来一记大冲击
        baseScale: views.get(mesh.userData?.pieceId)?.baseScale ?? PAWN_SCALE,
        t: 0,
        rotFrom: rot == null ? 0 : mesh.rotation.y,
        rotDelta: rot == null ? 0 : shortestAngle(mesh.rotation.y, rot),
        hasRot: rot != null,
        resolve,
      })
    })
  }

  function update(dt) {
    t += dt
    for (let i = tweens.length - 1; i >= 0; i--) {
      const w = tweens[i]
      w.t += dt
      const u = Math.min(1, w.t / w.dur)
      const e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2
      if (w.arc) {
        // 二次贝塞尔：和地上那条飞越弧线一致（先抬到最高点再压下来）
        const m = 1 - e
        const cx = w.from.x + (w.to.x - w.from.x) * 0.5
        const cz = w.from.z + (w.to.z - w.from.z) * 0.5
        const cy = Math.max(w.from.y, w.to.y) + w.lift
        w.mesh.position.x = m * m * w.from.x + 2 * m * e * cx + e * e * w.to.x
        w.mesh.position.z = m * m * w.from.z + 2 * m * e * cz + e * e * w.to.z
        w.mesh.position.y = m * m * w.from.y + 2 * m * e * cy + e * e * w.to.y
      } else {
        w.mesh.position.x = w.from.x + (w.to.x - w.from.x) * e
        w.mesh.position.z = w.from.z + (w.to.z - w.from.z) * e
        w.mesh.position.y = w.from.y + (w.to.y - w.from.y) * e + Math.sin(Math.PI * u) * w.lift
      }
      if (w.hasRot) w.mesh.rotation.y = w.rotFrom + w.rotDelta * e + (w.spin ? w.spin * Math.PI * 2 * e : 0)
      if (w.squash) applySquash(w.mesh, w.baseScale, squashCurve(u))
      // 飞行中的拖影：每 0.22 秒在原地留一只半透明残影（很稀，只是「有速度感」）
      if (w.ghost && w.t - (w.lastGhost ?? -1) >= 0.22) {
        w.lastGhost = w.t
        spawnGhost(w.mesh, w.ghost)
      }
      if (u >= 1) {
        tweens.splice(i, 1)
        const v = views.get(w.mesh.userData?.pieceId)
        if (v) {
          w.mesh.scale.setScalar(v.baseScale ?? PAWN_SCALE)
          // 落地：压一下（punchT 负责 0.16 秒回弹）+ 扬尘土；飞越落地换成大冲击
          if (w.squash) {
            v.punchT = 0.0001
            if (w.big) bigImpact(w.mesh, v.groundY ?? PAWN_Y)
            else puff(w.mesh.position.x, v.groundY ?? PAWN_Y, w.mesh.position.z)
          }
        }
        w.resolve()
      }
    }
    // 呆住：压扁 + 左右抖几下（幅度随时间线性变小），抖动中不要被待机缩放覆盖
    for (let i = stuns.length - 1; i >= 0; i--) {
      const st = stuns[i]
      st.t += dt
      const u = Math.min(1, st.t / st.dur)
      const k = 1 - u
      const base = st.v.baseScale ?? PAWN_SCALE
      applySquash(st.v.mesh, base, -CAPTURE.stunSquash * (0.5 + 0.5 * Math.sin(u * Math.PI * 2)))
      st.v.mesh.position.x = st.x0 + Math.sin(u * Math.PI * 2 * CAPTURE.shakeTimes) * CAPTURE.shake * k
      st.v.mesh.rotation.z = Math.sin(u * Math.PI * 2 * CAPTURE.shakeTimes) * 0.1 * k
      if (u >= 1) {
        st.v.mesh.position.x = st.x0
        st.v.mesh.rotation.z = 0
        st.v.mesh.scale.setScalar(base)
        stuns.splice(i, 1)
        st.resolve()
      }
    }

    const busyMeshes = new Set(tweens.map((w) => w.mesh))
    for (const c of charges) busyMeshes.add(c.v.mesh)
    for (const st of stuns) busyMeshes.add(st.v.mesh)

    // 站着不动的棋子：待机呼吸 + 隔几秒眨眼 + 落地回弹（补间进行中的棋子由补间自己管缩放）
    for (const [, v] of views) {
      const mesh = v.mesh
      const base = v.baseScale ?? PAWN_SCALE
      if (busyMeshes.has(mesh)) {
        // 正在蹦：缩放完全交给补间，这里只处理眨眼
      } else if (v.punchT > 0) {
        v.punchT = Math.min(HOP.rebound, v.punchT + dt)
        const k = v.punchT / HOP.rebound
        applySquash(mesh, base, -HOP.squashLand * (1 - k) * (1 - k))
        if (v.punchT >= HOP.rebound) v.punchT = 0
      } else {
        // 站着不动：缩放回到标准值（不呼吸，只眨眼）
        mesh.scale.setScalar(base)
      }
      // 眨眼：到点了就把眼睛压扁 0.11 秒，然后排下一次
      if (t > v.blinkAt) {
        v.blinkUntil = t + HOP.blinkDur
        v.blinkAt = t + HOP.blinkEvery[0] + Math.random() * (HOP.blinkEvery[1] - HOP.blinkEvery[0])
      }
      const closed = t < v.blinkUntil
      for (const e of v.eyes) e.o.scale.y = closed ? e.sy * 0.12 : e.sy
    }

    // 胜利星星：往上抛 → 受重力下落 → 自转 → 淡出
    for (let i = sparkles.length - 1; i >= 0; i--) {
      const sp = sparkles[i]
      sp.t += dt
      const u = sp.t / sp.life
      sp.v.y -= SPARKLE.gravity * dt
      sp.mesh.position.addScaledVector(sp.v, dt)
      sp.mesh.rotation.x += sp.spin.x * dt
      sp.mesh.rotation.y += sp.spin.y * dt
      sp.mesh.rotation.z += sp.spin.z * dt
      sp.mesh.material.opacity = Math.max(0, 1 - u * u)
      if (u >= 1) {
        group.remove(sp.mesh)
        sp.mesh.material.dispose()
        sparkles.splice(i, 1)
      }
    }

    // 可走的棋子：底座环呼吸 + 棋子本身上下轻跳 + 光柱跟着亮
    for (const [id, h] of highlights) {
      const v = views.get(id)
      if (!v) continue
      const s = 1 + Math.sin(t * 4 + h.phase) * 0.16
      h.ring.scale.setScalar(s)
      h.glow.material.opacity = 0.18 + (0.5 + 0.5 * Math.sin(t * 4 + h.phase)) * 0.28

      // 轻跳：0.9 秒一次，最高 0.12。走到一半/正在补间时不动，避免和走格动画抢位置
      const hop = busyMeshes.has(v.mesh) ? 0 : Math.sin(Math.PI * ((t / 0.9 + h.phase * 0.16) % 1)) ** 2 * 0.12
      h.hop = hop
      if (!busyMeshes.has(v.mesh)) v.mesh.position.y = (v.groundY ?? PAWN_Y) + hop
      if (h.beam) {
        h.beam.material.opacity = 0.1 + (hop / 0.12) * 0.22
        h.beam.scale.set(1 + hop * 0.9, 1 + (hop / 0.12) * 0.12, 1 + hop * 0.9)
      }
    }
    if (turnRing && turnRing.visible) {
      const k = 0.5 + 0.5 * Math.sin(t * 2.6)
      turnRing.scale.setScalar(1 + k * 0.06)
      turnRing.material.opacity = 0.55 + k * 0.45
      turnGlow.material.opacity = 0.1 + k * 0.16
    }
    if (selectedId && views.has(selectedId) && !highlights.has(selectedId)) {
      const v = views.get(selectedId)
      v.mesh.position.y = (v.groundY ?? PAWN_Y) + 0.06 + Math.sin(t * 6) * 0.04
    }
    // 蓄力：压扁下蹲 + 脚下气流环从大收小 + 轻微颤抖
    for (let i = charges.length - 1; i >= 0; i--) {
      const c = charges[i]
      c.t += dt
      const u = Math.min(1, c.t / c.dur)
      applySquash(c.v.mesh, c.v.baseScale ?? PAWN_SCALE, -HOP.squashLand * 0.95 * Math.sin(u * Math.PI * 0.5))
      c.v.mesh.position.x = c.x0 + Math.sin(u * Math.PI * 6) * 0.014 * u
      c.ring.scale.setScalar(2.8 - u * 2.2)
      c.ring.material.opacity = (u < 0.75 ? u / 0.75 : (1 - u) / 0.25) * 0.8
      if (u >= 1) {
        group.remove(c.ring)
        c.ring.material.dispose()
        c.v.mesh.position.x = c.x0
        charges.splice(i, 1)
        c.resolve()
      }
    }

    // 飞越拖影：淡出 + 稍微膨胀
    for (let i = ghosts.length - 1; i >= 0; i--) {
      const q = ghosts[i]
      q.t += dt
      const k = Math.min(1, q.t / q.dur)
      q.mat.opacity = 0.3 * (1 - k) * (1 - k)
      q.g.scale.multiplyScalar(1 + dt * 0.35)
      if (k >= 1) {
        group.remove(q.g)
        q.mat.dispose()
        ghosts.splice(i, 1)
      }
    }

    // 落地冲击波：一圈圈向外炸开、快速变淡
    for (let i = shocks.length - 1; i >= 0; i--) {
      const s = shocks[i]
      s.t += dt
      if (s.t < s.delay) continue
      const u = Math.min(1, (s.t - s.delay) / s.dur)
      s.mesh.visible = true
      s.mesh.scale.setScalar(s.from + (s.to - s.from) * (1 - (1 - u) * (1 - u)))
      s.mesh.material.opacity = s.opacity * (1 - u) * (1 - u)
      if (u >= 1) {
        group.remove(s.mesh)
        s.mesh.material.dispose()
        shocks.splice(i, 1)
      }
    }

    // 尘土：白环扩散变淡 + 小土粒向外抛、落地、淡出
    for (let i = puffs.length - 1; i >= 0; i--) {
      const p = puffs[i]
      p.t += dt
      const k = Math.min(1, p.t / DUST.life)
      p.ring.scale.setScalar(p.power * (1 + k * 2.6))
      p.ring.material.opacity = 0.72 * (1 - k) * (1 - k)
      for (const b of p.bits) {
        b.position.addScaledVector(b.userData.v, dt)
        b.userData.v.y -= 2.6 * dt
        b.material.opacity = 0.9 * (1 - k)
        b.scale.setScalar(p.power * (1 - k * 0.45))
      }
      if (k >= 1) {
        group.remove(p.g)
        p.ring.material.dispose()
        for (const b of p.bits) b.material.dispose()
        puffs.splice(i, 1)
      }
    }

    // 可走棋子头顶的「向下箭头」：上下浮动 + 慢慢自转，远远就能看见「这枚能走」
    for (const [, h] of highlights) {
      if (!h.arrow) continue
      const head = h.arrow.children[0]
      // 棋子跳起来时箭头跟着一起抬（原来往下压，会插进棋子耳朵里）
      if (head) head.position.y = (h.baseY ?? 1.42) + Math.sin(t * 3.2 + h.phase) * 0.09 + (h.hop ?? 0) * 0.9
      h.arrow.rotation.y = t * 1.4 + h.phase
    }
  }

  return {
    group,
    build,
    sync,
    spotOf,
    setTurn,
    setMovable,
    setSelected,
    turnPos: () => (turnRing && turnRing.visible ? { x: turnRing.position.x, z: turnRing.position.z, player: turnPlayer } : null),
    walk,
    hopTo,
    flyArc,
    knockHome,
    victory,
    puff,
    get stunCount() {
      return stuns.length
    },
    get shockCount() {
      return shocks.length
    },
    get sparkCount() {
      return sparkles.length
    },
    get dustCount() {
      return puffs.length
    },
    update,
    views,
    relPos: (colorIndex, rel) => relPos(board, colorIndex, rel), // 参数是 colorIndex
    hubPos: (p, slot) => hubPos(board, p, slot),
  }
}
