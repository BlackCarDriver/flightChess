/**
 * 音效（M2.5）：全部用 WebAudio 现场合成，**不用任何音频文件**（零资源、零加载、改一个数就能调手感）。
 *
 * 设计原则（「卡通 Q 弹」）：
 *   · 短 —— 每个音效 0.05~0.9 秒，不拖尾、不糊在一起
 *   · 亮 —— 多用 sine / triangle 的快速滑音，听起来「啵」「咻」「叮」
 *   · 有肉 —— 需要力度的（踩子 Bonk、骰子落水）加一层低通噪声当「撞击体」
 *
 * 浏览器有个硬规则：**没有用户手势就不许出声**。所以 AudioContext 是「第一次要点什么」时才建，
 * 并且每个音效播放前都尝试 resume() 一次（苹果 Safari / 手机浏览器都吃这一套）。
 *
 * 关闭音效只把总音量拉到 0，不销毁 AudioContext —— 再打开时立刻能响，不用等重新初始化。
 */

const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext || null : null

/** 总音量（0.45 大约是「旁边有人能听到、但不吵」） */
const MASTER = 0.7
/** 音效开关存在 localStorage，下次打开页面还是上次的选择 */
const STORE_KEY = 'flightChess.sfx'

export function loadSfxPref() {
  try {
    const v = localStorage.getItem(STORE_KEY)
    return v === null ? true : v === '1'
  } catch {
    return true
  }
}

export function saveSfxPref(on) {
  try {
    localStorage.setItem(STORE_KEY, on ? '1' : '0')
  } catch {}
}

/** 走格音高循环：**6 个音一轮**，听起来像「哒哒哒哒哒哒」，走一长串也不会单调 */
const STEP_PITCH = [262, 294, 330, 349, 392, 440]
/** 跳格落地音的音高循环：也是 6 音一轮，但音区更低、更「软着陆」 */
const JUMP_LAND_PITCH = [196, 220, 247, 262, 294, 330]

export function createSfx({ enabled = true } = {}) {
  let ctx = null
  let master = null
  let noiseBuf = null
  let on = !!enabled
  const played = [] // 最近播放过的音效名（自检 / 调试用）
  let lastAt = 0
  let spanMax = 0 // 最近一个音效「最长那个音符排到第几秒结束」（自检区分「谁更长」用）

  function ensure() {
    if (ctx || !AC) return ctx
    try {
      ctx = new AC()
      master = ctx.createGain()
      master.gain.value = on ? MASTER : 0
      // 压缩器：一堆音效叠在一起时不会爆音
      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -18
      comp.knee.value = 12
      comp.ratio.value = 6
      comp.attack.value = 0.003
      comp.release.value = 0.18
      master.connect(comp)
      comp.connect(ctx.destination)
      // 白噪声只生成一次，之后所有「撞击 / 呼啸」都复用这块 buffer
      const n = Math.floor(ctx.sampleRate * 1.2)
      noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate)
      const d = noiseBuf.getChannelData(0)
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1
    } catch {
      ctx = null
    }
    return ctx
  }

  /** 音效开关打开时才真正发声；关掉时连记录都不写（自检据此判断「静音了」） */
  function ready(name) {
    if (!on) return null
    const c = ensure()
    if (!c) return null
    if (c.state === 'suspended') c.resume().catch(() => {})
    played.push(name)
    if (played.length > 48) played.shift()
    spanMax = 0
    lastAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    return c
  }

  /** 一个音：可滑音、可选波形、指数包络（听起来最像「啵」） */
  function tone(c, { freq, to = null, type = 'sine', dur = 0.2, gain = 0.25, at = 0, attack = 0.006 }) {
    const t0 = c.currentTime + at
    const osc = c.createOscillator()
    osc.type = type
    osc.frequency.setValueAtTime(Math.max(20, freq), t0)
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur)
    const g = c.createGain()
    g.gain.setValueAtTime(0.0001, t0)
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + Math.min(attack, dur * 0.4))
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    osc.connect(g)
    g.connect(master)
    osc.start(t0)
    osc.stop(t0 + dur + 0.03)
    spanMax = Math.max(spanMax, at + dur)
  }

  /** 一段噪声：带滤波器扫频（呼啸 / 水花 / 撞击） */
  function noise(c, { dur = 0.3, gain = 0.2, at = 0, type = 'bandpass', from = 800, to = null, q = 1 }) {
    if (!noiseBuf) return
    const t0 = c.currentTime + at
    const src = c.createBufferSource()
    src.buffer = noiseBuf
    src.loop = true
    const f = c.createBiquadFilter()
    f.type = type
    f.Q.value = q
    f.frequency.setValueAtTime(Math.max(60, from), t0)
    if (to) f.frequency.exponentialRampToValueAtTime(Math.max(60, to), t0 + dur)
    const g = c.createGain()
    g.gain.setValueAtTime(0.0001, t0)
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + Math.min(0.03, dur * 0.3))
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    src.connect(f)
    f.connect(g)
    g.connect(master)
    src.start(t0)
    src.stop(t0 + dur + 0.03)
    spanMax = Math.max(spanMax, at + dur)
  }

  // ---------------- 各种音效 ----------------

  /** 按钮：轻轻一下「嗒」 */
  function click() {
    const c = ready('click')
    if (!c) return
    tone(c, { freq: 760, to: 620, type: 'sine', dur: 0.05, gain: 0.14 })
  }

  /**
   * 掷骰：**水下冒泡** —— 一串小气泡往上冒（频率一路缓慢升高），底下一层很轻的水声。
   * 刻意不要「鼓声」：没有任何低频的「咚」，也没有硬的撞击噪声。
   */
  function diceRoll() {
    const c = ready('diceRoll')
    if (!c) return
    // 很闷的一层水声（只做背景，音量压到最低，听不出来像摩擦）
    noise(c, { dur: 0.6, gain: 0.05, type: 'lowpass', from: 420, to: 280, q: 0.6 })
    // 气泡：间隔不均、每个都往上滑，越后面的泡越大越高
    const bubbles = [0.02, 0.09, 0.15, 0.23, 0.32, 0.4, 0.5, 0.58]
    bubbles.forEach((at, i) => {
      const base = 230 + i * 24
      tone(c, { freq: base, to: base * 2.1, type: 'sine', dur: 0.08 + (i % 3) * 0.02, gain: 0.062 + (i % 3) * 0.012, at, attack: 0.02 })
    })
  }

  /** 骰子点数出来：**泡泡破了** —— 一记高频短促的「啵」，尾巴带一点水花（不低沉、不像鼓） */
  function diceLand() {
    const c = ready('diceLand')
    if (!c) return
    tone(c, { freq: 680, to: 1500, type: 'sine', dur: 0.05, gain: 0.16, attack: 0.003 })
    tone(c, { freq: 1500, to: 520, type: 'sine', dur: 0.1, at: 0.045, gain: 0.1 })
    noise(c, { dur: 0.14, gain: 0.08, type: 'bandpass', from: 1000, to: 2400, q: 2 })
  }

  /** 起飞：向上的「嗖」+ 一点推力 */
  function takeoff() {
    const c = ready('takeoff')
    if (!c) return
    tone(c, { freq: 300, to: 840, type: 'triangle', dur: 0.28, gain: 0.3 })
    tone(c, { freq: 150, to: 300, type: 'sine', dur: 0.22, gain: 0.2 })
  }

  /** 走一格：「哒」（4 个音一轮，不会一直同一个音） */
  function step(i = 0) {
    const c = ready('step')
    if (!c) return
    const f = STEP_PITCH[((i % 6) + 6) % 6]
    tone(c, { freq: f, to: f * 0.82, type: 'sine', dur: 0.08, gain: 0.22 })
    noise(c, { dur: 0.03, gain: 0.09, type: 'bandpass', from: 2600, to: 2200, q: 1.6 })
  }

  /** 跳格起跳：弹簧「啵嘤」 */
  function jump() {
    const c = ready('jump')
    if (!c) return
    tone(c, { freq: 420, to: 980, type: 'sine', dur: 0.12, gain: 0.26 })
    tone(c, { freq: 980, to: 540, type: 'sine', dur: 0.13, at: 0.1, gain: 0.2 })
  }

  /**
   * 跳格落地：一声更「软」的着地音（比起跳那段再长一点点），
   * 音高按 6 音一轮循环 —— 连着跳好几次也不会一直是同一个音。
   */
  function jumpLand(i = 0) {
    const c = ready('jumpLand')
    if (!c) return
    const f = JUMP_LAND_PITCH[((i % 6) + 6) % 6]
    tone(c, { freq: f * 2.3, to: f, type: 'sine', dur: 0.22, gain: 0.22 })
    tone(c, { freq: f, to: f * 0.72, type: 'triangle', dur: 0.26, at: 0.05, gain: 0.14 })
  }

  /**
   * 飞越：**纯乐音的「咻——」**（低 → 高 → 落回）。
   * 之前用带通噪声扫频，听起来像「擦子 / 擦纸」，所以这次一点噪声都不放。
   */
  function flyover() {
    const c = ready('flyover')
    if (!c) return
    tone(c, { freq: 300, to: 1500, type: 'sine', dur: 0.5, gain: 0.2 })
    tone(c, { freq: 180, to: 760, type: 'triangle', dur: 0.45, at: 0.05, gain: 0.14 })
    tone(c, { freq: 1500, to: 700, type: 'sine', dur: 0.35, at: 0.48, gain: 0.11 })
  }

  /** 踩子 Bonk：低音「咚」+ 撞击噪声（最有存在感的一个） */
  function capture() {
    const c = ready('capture')
    if (!c) return
    tone(c, { freq: 160, to: 58, type: 'square', dur: 0.2, gain: 0.4 })
    tone(c, { freq: 96, to: 70, type: 'sine', dur: 0.3, gain: 0.34 })
    noise(c, { dur: 0.13, gain: 0.3, type: 'lowpass', from: 1400, to: 400, q: 1 })
  }

  /** 星星叮当：三颗高音「叮叮叮」 */
  function sparkle() {
    const c = ready('sparkle')
    if (!c) return
    const notes = [1318, 1568, 2093]
    notes.forEach((f, i) => tone(c, { freq: f, type: 'triangle', dur: 0.14, gain: 0.16, at: i * 0.055 }))
  }

  /** 踩人方庆祝：叮当 + 三音上行 */
  function victory() {
    const c = ready('victory')
    if (!c) return
    ;[523, 659, 784].forEach((f, i) => tone(c, { freq: f, type: 'triangle', dur: 0.18, gain: 0.24, at: i * 0.09 }))
    sparkle()
  }

  /** 到家：四音上行（比走格亮一点） */
  function home() {
    const c = ready('home')
    if (!c) return
    ;[523, 659, 784, 1046].forEach((f, i) => tone(c, { freq: f, type: 'sine', dur: 0.22, gain: 0.26, at: i * 0.085 }))
  }

  /** 有人全部到家 / 结算：一小段上行旋律 + 收尾亮音 */
  function finish() {
    const c = ready('finish')
    if (!c) return
    ;[659, 784, 988, 1318].forEach((f, i) => tone(c, { freq: f, type: 'triangle', dur: 0.5, gain: 0.24, at: i * 0.1 }))
    tone(c, { freq: 1568, type: 'sine', dur: 0.6, gain: 0.14, at: 0.42 })
    sparkle()
  }

  /** 不行 / 作废：下行两音「嗯-嗯」 */
  function noMove() {
    const c = ready('noMove')
    if (!c) return
    tone(c, { freq: 392, to: 360, type: 'triangle', dur: 0.1, gain: 0.2 })
    tone(c, { freq: 294, to: 262, type: 'triangle', dur: 0.16, at: 0.11, gain: 0.2 })
  }

  return {
    /** 第一次用户手势时调一下，把 AudioContext 从 suspended 里叫醒 */
    resume() {
      const c = ensure()
      if (c && c.state === 'suspended') c.resume().catch(() => {})
      return c?.state ?? 'none'
    },
    get enabled() {
      return on
    },
    setEnabled(v) {
      on = !!v
      if (master) master.gain.value = on ? MASTER : 0
      return on
    },
    /** 自检 / 调试口径 */
    get ctxState() {
      return ctx ? ctx.state : 'none'
    },
    get masterVolume() {
      return master ? master.gain.value : 0
    },
    get played() {
      return [...played]
    },
    /** 调试 / 自检：拿到真实输出节点，可以挂 AnalyserNode 量一量「是不是真有声音」 */
    tap() {
      const c = ensure()
      if (!c || !master) return null
      try {
        const an = c.createAnalyser()
        an.fftSize = 2048
        master.connect(an)
        return {
          ctx: c,
          analyser: an,
          sample() {
            const buf = new Float32Array(an.fftSize)
            an.getFloatTimeDomainData(buf)
            let peak = 0
            let sum = 0
            for (let i = 0; i < buf.length; i++) {
              const v = Math.abs(buf[i])
              if (v > peak) peak = v
              sum += v * v
            }
            return { peak, rms: Math.sqrt(sum / buf.length) }
          },
          close() {
            try {
              master.disconnect(an)
            } catch {}
          },
        }
      } catch {
        return null
      }
    },
    get lastAt() {
      return lastAt
    },
    /** 最近一个音效的总跨度（秒）：自检用来确认「跳格落地音比起跳音长」这类要求 */
    get lastSpan() {
      return +spanMax.toFixed(3)
    },
    /** 音高循环表（自检确认是 6 音一轮、且不重复） */
    get pitchTables() {
      return { step: [...STEP_PITCH], jumpLand: [...JUMP_LAND_PITCH] }
    },
    resetLog() {
      played.length = 0
    },
    click,
    diceRoll,
    diceLand,
    takeoff,
    step,
    jump,
    jumpLand,
    flyover,
    capture,
    sparkle,
    victory,
    home,
    finish,
    noMove,
  }
}
