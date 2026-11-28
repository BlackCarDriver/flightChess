/**
 * 聊天室外壳通信（照抄 towerGame/src/net/shell.js 的约定）。
 *
 * 两种承载方式：
 *   A 内嵌 iframe（插件房）：页面发 READY → 外壳回 INIT / TOKEN / ROOM_STATE；
 *     token 快过期时外壳会主动补发新 TOKEN，页面也能 REQUEST_TOKEN 主动要。
 *   B 新标签页（#ticket=...）：页面立刻清掉 fragment，再请求**自己的游戏服务**
 *     /exchange 换成 JWT（兑换凭证只在服务端，页面拿不到）。
 *
 * 安全：只接受父窗口发来的消息；发送用 '*' 是因为部署前不知道外壳 origin。
 */

export class ShellBridge {
  constructor() {
    this.inIframe = typeof window !== 'undefined' && window.parent !== window
    /** 模板 B：地址栏里带一次性票据 */
    this.hasTicket = typeof location !== 'undefined' && /(?:^|[#&])ticket=/.test(location.hash || '')
    /** 外壳下发的房间成员状态（仅展示用） */
    this.roomStates = []
    this.roomConfig = null
    /** 当前 JWT */
    this.token = ''
    this.expireAt = 0
    this.ticketNick = ''
    this.lastError = ''
    this.listeners = new Set()
    /** start() 的 Promise：拿到 token（或确定拿不到）才 resolve */
    this._ready = null
    this._resolve = null
    this._started = false

    if (typeof window !== 'undefined') {
      window.addEventListener('message', (e) => this._onMessage(e))
    }
  }

  onChange(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  _emit(evt) {
    for (const fn of this.listeners) fn(evt)
  }

  _onMessage(event) {
    if (!this.inIframe || event.source !== window.parent) return
    const data = event.data
    if (!data || typeof data !== 'object') return
    switch (data.type) {
      case 'INIT':
        this.roomConfig = data.config || null
        this._emit({ type: 'init', config: this.roomConfig })
        break
      case 'TOKEN':
        if (data.token) {
          this.token = String(data.token)
          this.expireAt = Number(data.expireAt) || 0
          this._settle()
          this._emit({ type: 'token', token: this.token, expireAt: this.expireAt })
        }
        break
      case 'ROOM_STATE':
        this.roomStates = Array.isArray(data.states) ? data.states : []
        this._emit({ type: 'roomstate', states: this.roomStates })
        break
      case 'FULLSCREEN_CHANGE':
        this._emit({ type: 'fullscreen', value: !!data.value })
        break
    }
  }

  _post(msg) {
    if (!this.inIframe) return false
    window.parent.postMessage(msg, '*')
    return true
  }

  _settle() {
    if (this._resolve) {
      const r = this._resolve
      this._resolve = null
      r(this.token)
    }
  }

  ready() {
    return this._post({ type: 'READY' })
  }

  requestToken() {
    return this._post({ type: 'REQUEST_TOKEN' })
  }

  resize() {
    return this._post({ type: 'RESIZE' })
  }

  fullscreen(on) {
    return this._post({ type: 'FULLSCREEN_REQUEST', value: !!on })
  }

  /**
   * 取身份令牌。返回 Promise<string>：拿到 token resolve(token)；确定拿不到 resolve('')。
   *   iframe  → READY + REQUEST_TOKEN，等外壳回 TOKEN（最多等 3 秒，免得页面一直转圈）
   *   独立页  → #ticket= 换 /exchange
   *   都没有  → 立刻 ''（= 本地 dev 模式，靠 ?dev= 假身份）
   */
  start() {
    if (this._ready) return this._ready
    this._ready = new Promise((resolve) => {
      this._resolve = resolve
    })
    if (this.inIframe) {
      this.ready()
      this.requestToken()
      // 外壳可能很晚才发 TOKEN：这里只等 3 秒，之后仍可以靠 onChange 收到
      setTimeout(() => this._settle(), 3000)
      return this._ready
    }
    if (this.hasTicket) {
      this._exchangeTicket()
      return this._ready
    }
    this._settle()
    return this._ready
  }

  async _exchangeTicket() {
    const params = new URLSearchParams((location.hash || '').replace(/^#/, ''))
    const ticket = params.get('ticket')
    // 立刻清掉地址栏里的票据，免得被复制 / 留在历史记录
    try {
      history.replaceState(null, '', location.pathname + location.search)
    } catch {}
    if (!ticket) {
      this.lastError = '缺少票据：请从聊天室插件房进入游戏'
      this._settle()
      return
    }
    try {
      const resp = await fetch('/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
      })
      if (!resp.ok) {
        this.lastError = '票据兑换失败，请从房间重新进入'
        console.warn('[shell]', this.lastError)
        this._settle()
        return
      }
      const data = await resp.json()
      this.token = String(data.token || '')
      this.ticketNick = String(data.nick || '')
      this._settle()
      if (this.token) this._emit({ type: 'token', token: this.token, expireAt: 0, nick: this.ticketNick })
    } catch {
      this.lastError = '票据兑换失败（游戏服务不可达）'
      console.warn('[shell]', this.lastError)
      this._settle()
    }
  }
}
