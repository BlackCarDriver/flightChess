/**
 * 自动镜头「导演」（M2.6 / M2.6c）
 *
 * 只干一件事：随着游戏进程，把 OrbitCamera 的「目标点 / 角度 / 距离」改成这一刻想让人看到的地方，
 * 真正平滑移动交给 orbit.update()（帧率无关的指数平滑，`CAMERA.smoothTau`）。
 * 相机怎么动全是表现层，不影响规则。
 *
 * 镜头语言：
 *   轮到某队  → 看这一队的**机库**（不管它有没有棋子在环上）
 *   掷出点数后 → 把这一家**所有能走的棋子**框进画面（只有一枚能走就只框它）
 *   走子      → 跟着这枚棋子平移，但**目标点高度固定**（不跟着蹦跳上下抖）
 *   飞越      → 稍微拉远压低，跟着空中的弧线（这是唯一允许上下跟的镜头）
 *   结算      → 慢慢环绕全场
 *   待机/回主页 → 全景
 *
 * 用户只要自己拖一下（累计超过 6px）/ 滚一下滚轮，就立刻「交还控制权」
 * （orbit.userTouched=true），直到在面板上再点「镜头 自动」。
 */
import { CAMERA, CAMERA_FOLLOW as F, GEOM } from '../config.js'

/** 角度差取最短路径（避免视角从 +π 绕一圈转回 -π） */
const shortest = (from, to) => {
  let d = (to - from) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d < -Math.PI) d += Math.PI * 2
  return d
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

export function createDirector({ orbit, board, getPos }) {
  // 每队的「机库视角」：靶心对准机库（朝棋盘中心收一点点，让旁边几格也在画面里）
  const zones = board.pads.map((pad) => ({
    x: pad.hub.x * F.zonePull,
    z: pad.hub.z * F.zonePull,
    theta: Math.atan2(pad.hub.x, pad.hub.z),
  }))

  /** 某个点位作为靶心时，相机该转到哪个角度（从棋盘中心往外看） */
  const thetaOf = (x, z) => (Math.hypot(x, z) < 0.6 ? orbit.goalTheta : Math.atan2(x, z))

  let enabled = true // 加速模式（自动化自检）下关掉，镜头保持不动
  let follow = true // 自动镜头总开关（面板上的「镜头 自动 / 手动」）
  let track = null // { id, y: 固定高度 } 或 { id, lift, followY: true }
  let spin = 0 // 环绕速度（结算用）
  let mode = 'idle' // 'idle' / 'pond' / 'zone' / 'focus' / 'walk' / 'fly' / 'over'
  let lastZone = null // 最近一次 zone() 用的是哪个 colorIndex（自检用）

  function apply(f) {
    if (!enabled || !follow) return false
    if (f.target) {
      orbit.goalTarget.x = f.target.x
      orbit.goalTarget.y = f.target.y ?? 0
      orbit.goalTarget.z = f.target.z
    }
    if (f.theta != null) orbit.goalTheta += shortest(orbit.goalTheta, f.theta)
    if (f.phi != null) orbit.goalPhi = f.phi
    if (f.radius != null) {
      orbit.goalRadius = clamp(orbit.fitRadius * f.radius, CAMERA.minRadius, CAMERA.maxRadius)
    }
    if (f.spin != null) spin = f.spin
    return true
  }

  function setFollow(on) {
    follow = !!on
    if (follow) {
      // 重新交给自动：忘掉「用户动过」，连缩放也交回来
      orbit.userTouched = false
      orbit._userZoom = false
      spin = 0
    } else {
      spin = 0
    }
    return follow
  }

  function setEnabled(on) {
    enabled = !!on
    if (!enabled) {
      track = null
      spin = 0
      orbit.autoRotate = 0
    }
    return enabled
  }

  /** 掷骰：俯视池塘 */
  function pond() {
    mode = 'pond'
    track = null
    orbit.autoRotate = 0
    apply({ target: { x: 0, y: F.pondY, z: 0 }, phi: F.pondPhi, radius: F.pondRadius, spin: 0 })
  }

  /**
   * 轮到某队：看这一队的机库（它有棋子在外面也照样先看机库）。
   * ⚠️ 参数是 **colorIndex**（0 红 / 1 黄 / 2 蓝 / 3 绿），不是 players 数组下标 ——
   * 座位可以不连续（红+蓝 2 人局时蓝队是 players[1] 但颜色是 2），传错就会飞到别人家机库。
   */
  function zone(colorIndex) {
    mode = 'zone'
    lastZone = colorIndex
    track = null
    orbit.autoRotate = 0
    const home = zones[colorIndex] ?? zones[0]
    apply({
      target: { x: home.x, y: F.zoneY, z: home.z },
      theta: home.theta,
      phi: F.zonePhi,
      radius: F.zoneRadius,
      spin: 0,
    })
  }

  /**
   * 掷出点数后：把这些「可走动的棋子」全框进画面。
   * 只传能走的那些 id（不是所有棋子），一枚都没有就退回全景。
   */
  function focus(pieceIds) {
    mode = 'focus'
    track = null
    orbit.autoRotate = 0
    const pts = (pieceIds || []).map((id) => getPos?.(id)).filter(Boolean)
    if (!pts.length) return idle()

    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (const p of pts) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.z < minZ) minZ = p.z
      if (p.z > maxZ) maxZ = p.z
    }
    const cx = (minX + maxX) / 2
    const cz = (minZ + maxZ) / 2
    // 铺开的半径（以较长边为准）
    const span = Math.max(maxX - minX, maxZ - minZ) / 2
    // 距离 = 铺开半径 / 岛半径 × 倍数；整盘（半径 sandHalf）大约就是 1 倍 fitRadius
    const rel = clamp((span / GEOM.sandHalf) * F.focusSpanScale * F.focusPad, F.focusRadiusMin, 1.02)

    apply({
      target: { x: cx, y: F.focusY, z: cz },
      theta: thetaOf(cx, cz),
      phi: F.focusPhi,
      radius: rel,
      spin: 0,
    })
  }

  /** 走子：横向跟着这枚棋子，高度固定（不跟着蹦跳 / 走格抖动） */
  function walk(pieceId) {
    mode = 'walk'
    track = { id: pieceId, y: F.walkY }
    orbit.autoRotate = 0
    // 立刻把高度钉死（平滑交给 orbit），免得从飞越的高空切回来时有一帧停在半空
    orbit.goalTarget.y = F.walkY
    apply({ phi: F.walkPhi, radius: F.walkRadius, spin: 0 })
  }

  /** 飞越：拉远压低，看整条弧（跟着空中的高度） */
  function fly(pieceId) {
    mode = 'fly'
    track = { id: pieceId, lift: F.flyLift, followY: true }
    orbit.autoRotate = 0
    apply({ phi: F.flyPhi, radius: F.flyRadius, spin: 0 })
  }

  /**
   * 原地保持：什么都不改（掷出 6、走完子但这一家还要再掷一次时用）。
   * 镜头留在刚走完的棋子上，省得「回机库 → 再俯视池塘」来回甩。
   */
  function hold() {
    mode = 'hold'
    track = null
    orbit.autoRotate = 0
    spin = 0
  }

  /** 待机 / 回主页：全景 */
  function idle() {
    mode = 'idle'
    track = null
    orbit.autoRotate = 0
    apply({ target: { x: 0, y: 0, z: 0 }, phi: F.idlePhi, radius: F.idleRadius, spin: 0 })
  }

  /** 结算：慢慢环绕 */
  function over() {
    mode = 'over'
    track = null
    apply({ target: { x: 0, y: 0, z: 0 }, phi: F.overPhi, radius: F.overRadius, spin: F.overSpin })
  }

  function update(dt) {
    if (!enabled || !follow) return
    // 用户亲手动过镜头 → 立刻把控制权交还给人（面板按钮文字同步成「镜头 手动」）
    if (orbit.userTouched) {
      setFollow(false)
      return
    }
    if (track) {
      const p = getPos?.(track.id)
      if (p) {
        // 估计棋子速度（指数平滑），把目标点放到它「前方一点点」。
        // 相机本身是慢速平滑（CAMERA.smoothTau），不前视的话会一直落后半格，看着像在拖。
        if (track.px != null && dt > 0.001) {
          const a = 0.45
          const vx = (p.x - track.px) / dt
          const vz = (p.z - track.pz) / dt
          track.vx = track.vx == null ? vx : track.vx + (vx - track.vx) * a
          track.vz = track.vz == null ? vz : track.vz + (vz - track.vz) * a
        }
        track.px = p.x
        track.pz = p.z
        const lead = (track.followY ? F.flyLead : F.walkLead) || 0
        let lx = (track.vx || 0) * lead
        let lz = (track.vz || 0) * lead
        const lm = Math.hypot(lx, lz)
        if (lm > (F.leadMax || 2.2)) {
          lx *= F.leadMax / lm
          lz *= F.leadMax / lm
        }
        // 水平跟着棋子；高度要么固定（走子），要么跟着弧线（飞越）。
        // 平滑由 orbit.update() 统一做，这里不再额外插值 —— 免得两次插值叠成「追得太紧」。
        orbit.goalTarget.x = p.x + lx
        orbit.goalTarget.z = p.z + lz
        orbit.goalTarget.y = track.followY ? p.y + track.lift : track.y
      }
    }
    if (spin) orbit.goalTheta += spin * dt
  }

  return {
    pond,
    zone,
    focus,
    walk,
    hold,
    fly,
    idle,
    over,
    update,
    setFollow,
    setEnabled,
    /** 4 个机库视角（顺序 = colorIndex），自检用来核对「镜头到底看的是谁家」 */
    zones,
    get lastZone() {
      return lastZone
    },
    get follow() {
      return follow
    },
    get enabled() {
      return enabled
    },
    get mode() {
      return mode
    },
  }
}
