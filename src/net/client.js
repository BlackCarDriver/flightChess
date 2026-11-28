/**
 * 联机客户端（M4.4）：一条 WebSocket + 自动重连 + 消息分发。
 *
 * 设计原则：**服务端是唯一真相源**。
 * 前端不自己算规则、不自己决定骰子点数，只做两件事：
 *   1. 把「我要掷骰 / 我要走这枚」发出去；
 *   2. 收到服务端推来的局面快照 + 事件流，照着播动画。
 *
 * 所以这个文件不碰任何棋规，它只是「一根会自己接回来的电话线」。
 *
 * 重连：断线后按 0.5s → 1s → 2s → 4s → 5s（封顶）退避重试，连上就重置。
 * 重连成功后服务端会补发一份当前局面（resume:true），棋盘状态自动对齐，不用刷新页面。
 */

const BACKOFF = [500, 1000, 2000, 4000, 5000]

export function createNetClient({ url, onMessage, onStatus }) {
  let ws = null
  let attempt = 0
  let closedByUs = false
  let reconnectTimer = null
  let status = 'idle' // idle | connecting | open | retrying | closed
  const pending = [] // 还没连上时先攒着，连上就发（比如「我一进房就点准备」）

  function setStatus(next, detail) {
    if (status === next) return
    status = next
    onStatus?.(next, detail)
  }

  function sendRaw(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj))
      return true
    }
    pending.push(obj)
    return false
  }

  function flush() {
    while (pending.length && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(pending.shift()))
    }
  }

  function connect() {
    clearTimeout(reconnectTimer)
    setStatus(attempt === 0 ? 'connecting' : 'retrying', { attempt })
    let sock
    try {
      sock = new WebSocket(url)
    } catch (e) {
      scheduleReconnect()
      return
    }
    ws = sock

    sock.addEventListener('open', () => {
      attempt = 0
      setStatus('open')
      flush()
    })

    sock.addEventListener('message', (ev) => {
      let msg
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }
      onMessage?.(msg)
    })

    sock.addEventListener('error', () => {
      // error 之后一定会有 close，重连统一在 close 里做，避免连两次
    })

    sock.addEventListener('close', () => {
      if (closedByUs) return
      setStatus('retrying', { attempt })
      scheduleReconnect()
    })
  }

  function scheduleReconnect() {
    if (closedByUs) return
    const wait = BACKOFF[Math.min(attempt, BACKOFF.length - 1)]
    attempt++
    clearTimeout(reconnectTimer)
    reconnectTimer = setTimeout(connect, wait)
  }

  connect()

  return {
    send: sendRaw,
    get status() {
      return status
    },
    get ready() {
      return status === 'open'
    },
    /** 主动断开（回主页时用），不再重连 */
    close() {
      closedByUs = true
      clearTimeout(reconnectTimer)
      setStatus('closed')
      try {
        ws?.close()
      } catch {}
      ws = null
    },
    /**
     * 自检用：模拟「网线被拔了」——直接关掉 socket 但**不标记主动退出**，
     * 于是会走正常的 close → 退避重连流程。用来验证断线重连不丢棋盘。
     */
    dropForTest() {
      try {
        ws?.close()
      } catch {}
    },
    /** 立刻重连（比如用户点了「重试」） */
    retry() {
      if (closedByUs) return
      attempt = 0
      clearTimeout(reconnectTimer)
      try {
        ws?.close()
      } catch {}
      connect()
    },
  }
}

/**
 * 用当前页面地址拼出 /ws 地址（服务端靠它认人）。
 *
 * 身份的三种来源，优先级从高到低：
 *   auth.token（聊天室外壳 / #ticket= 换来的 JWT）
 *   ?token=（页面地址上直接带的，调试用）
 *   ?dev=昵称&avatar=（本地假身份，没有聊天室时的兜底）
 */
export function wsUrlFromLocation(search = location.search, auth = {}) {
  const q = new URLSearchParams(search)
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const keep = new URLSearchParams()
  const token = auth.token ?? q.get('token')
  if (token) keep.set('token', token)
  for (const k of ['dev', 'avatar']) {
    const v = q.get(k)
    if (v) keep.set(k, v)
  }
  const tail = keep.toString()
  return `${proto}//${location.host}/ws${tail ? '?' + tail : ''}`
}
