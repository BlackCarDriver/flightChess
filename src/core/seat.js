/**
 * 房间/座位规则（联机 M4 · 纯函数，浏览器和 Node 服务端共用一份）
 *
 * 座位固定 4 个，下标 = 颜色：0 红 / 1 黄 / 2 蓝 / 3 绿（跟飞行棋回合顺序一致）。
 * 座位可以跳着坐（红 + 蓝 2 人局），所以「参与人数」= 非空座位数。
 *
 * 约定：
 *   - 所有函数都是纯函数，返回新 room，不改入参；
 *   - 会失败的操作统一返回 { room, error }，error = { code, text }；
 *   - 房主不单独存，永远按「座位顺序里第一个有人的座位」推导。
 */

export const SEAT_COUNT = 4
export const SEAT_NAMES = ['红队', '黄队', '蓝队', '绿队']
export const MIN_PLAYERS = 2 // 飞行棋 1 个人没法玩（没有 AI）

export const DEFAULT_CONFIG = { piecesPerPlayer: 4, pawnStyle: 'classic' }

const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)))

/** 新房间：4 个空座位，没有观战者 */
export function emptyRoom(opts = {}) {
  return {
    id: opts.id ?? 'LOCAL',
    seats: Array.from({ length: SEAT_COUNT }, () => null),
    spectators: [],
    config: { ...DEFAULT_CONFIG, ...(opts.config ?? {}) },
    phase: 'IDLE', // IDLE | PLAYING | RESULT
  }
}

/** 房主 = 座位顺序（红→黄→蓝→绿）里第一个有人的座位；没人上座返回 null */
export function deriveHost(room) {
  const i = room.seats.findIndex((s) => s && s.userId) // 空位可能是 null
  return i < 0 ? null : i
}

/** 已上座的成员，按座位号升序（就是开局时的出手顺序） */
export function seated(room) {
  const out = []
  for (let i = 0; i < room.seats.length; i++) if (room.seats[i]) out.push({ seat: i, ...room.seats[i] })
  return out
}

/** 我坐在几号座位（-1 = 在观战席） */
export function seatOf(room, userId) {
  const i = room.seats.findIndex((s) => s && s.userId === userId)
  return i
}

export function isHost(room, userId) {
  const h = deriveHost(room)
  return h !== null && room.seats[h]?.userId === userId
}

export function readyCount(room) {
  return room.seats.filter((s) => s && s.ready).length
}

/**
 * 能不能开始（房主点了「开始游戏」时的校验，服务端也要用它，不能只信前端）。
 * 返回 { ok:true } 或 { ok:false, code, text, notReady? }
 */
export function canStart(room) {
  const list = seated(room)
  if (list.length < MIN_PLAYERS) {
    return { ok: false, code: 'few-players', text: `至少 ${MIN_PLAYERS} 人上座才能开始（现在 ${list.length} 人）` }
  }
  const notReady = list.filter((s) => !s.ready)
  if (notReady.length) {
    return {
      ok: false,
      code: 'not-ready',
      text: `${notReady.map((s) => s.name).join('、')} 还没准备好`,
      notReady: notReady.map((s) => s.seat),
    }
  }
  return { ok: true }
}

/** 上座（只能坐空位；已经在别的座位上必须先下座） */
export function takeSeat(room, member, seat) {
  if (!(seat >= 0 && seat < SEAT_COUNT)) return { room, error: { code: 'bad-seat', text: '没有这个座位' } }
  const cur = seatOf(room, member.userId)
  if (cur === seat) return { room, error: { code: 'already', text: '你已经坐在这了' } }
  if (cur >= 0) return { room, error: { code: 'seated', text: `你已经坐在${SEAT_NAMES[cur]}，想换座请先下座` } }
  if (room.seats[seat]) return { room, error: { code: 'taken', text: `${SEAT_NAMES[seat]} 已经有人了` } }
  const next = clone(room)
  next.seats[seat] = {
    userId: member.userId,
    name: member.name ?? '玩家',
    avatar: member.avatar ?? '🙂',
    ready: false, // 上座默认没准备
  }
  // 从观战席挪到座位上
  next.spectators = next.spectators.filter((s) => s.userId !== member.userId)
  return { room: next }
}

/** 下座 → 观战席（对局进行中不允许，否则那一队会没人指挥） */
export function leaveSeat(room, userId) {
  const seat = seatOf(room, userId)
  if (seat < 0) return { room, error: { code: 'not-seated', text: '你没在座位上' } }
  if (room.phase === 'PLAYING') return { room, error: { code: 'playing', text: '游戏进行中不能下座' } }
  const next = clone(room)
  const m = next.seats[seat]
  next.seats[seat] = null
  if (m && !next.spectators.some((s) => s.userId === m.userId)) {
    next.spectators.push({ userId: m.userId, name: m.name, avatar: m.avatar })
  }
  // 座位空了 → 剩下的人全部取消准备（开局人数变了，得重新确认）
  next.seats = next.seats.map((s) => (s ? { ...s, ready: false } : null))
  return { room: next }
}

/** 观战者进房（已在座的人不进观战席） */
export function addSpectator(room, member) {
  if (seatOf(room, member.userId) >= 0) return { room }
  const next = clone(room)
  if (!next.spectators.some((s) => s.userId === member.userId)) {
    next.spectators.push({ userId: member.userId, name: member.name ?? '玩家', avatar: member.avatar ?? '🙂' })
  }
  return { room: next }
}

/** 点「准备 / 取消准备」 */
export function setReady(room, userId, ready) {
  const seat = seatOf(room, userId)
  if (seat < 0) return { room, error: { code: 'not-seated', text: '先上座才能准备' } }
  const next = clone(room)
  next.seats[seat].ready = !!ready
  return { room: next }
}

/**
 * 房主改配置（每人几枚 / 棋子主题）。
 * 按用户口径：房主有话语权，随时能改，不改别人的准备状态。
 * 但会返回 changed=true，让 UI 给其他座位发一条「房主改了配置」的轻提示。
 */
export function setConfig(room, patch, byUserId) {
  if (!isHost(room, byUserId)) return { room, error: { code: 'not-host', text: '只有房主能改' } }
  const next = clone(room)
  let changed = false
  if (patch.piecesPerPlayer !== undefined) {
    const n = Number(patch.piecesPerPlayer)
    if ([2, 3, 4].includes(n) && n !== next.config.piecesPerPlayer) {
      next.config.piecesPerPlayer = n
      changed = true
    }
  }
  if (patch.pawnStyle !== undefined) {
    const s = String(patch.pawnStyle)
    if (['classic', 'animal'].includes(s) && s !== next.config.pawnStyle) {
      next.config.pawnStyle = s
      changed = true
    }
  }
  return { room: next, changed }
}

/** 开局前把房间配置转成 engine 需要的参数（seats 按座位号升序 = 出手顺序） */
export function gameOptions(room, extra = {}) {
  const list = seated(room)
  return {
    seats: list.map((s) => s.seat),
    names: list.map((s) => s.name),
    piecesPerPlayer: room.config.piecesPerPlayer,
    pawnStyle: room.config.pawnStyle,
    ...extra,
  }
}

/** 结算后：座位保留，全体取消准备（除了「再来一局」那位自己重新点） */
export function clearReady(room) {
  const next = clone(room)
  next.seats = next.seats.map((s) => (s ? { ...s, ready: false } : null))
  next.phase = 'IDLE'
  return next
}

/** 自检/调试用：一句话描述房间现状 */
export function describeRoom(room) {
  const h = deriveHost(room)
  const seats = room.seats.map((s, i) => (s ? `${SEAT_NAMES[i]}${s.ready ? '✅' : '⏳'}${i === h ? '👑' : ''}` : `${SEAT_NAMES[i]}·空`))
  return `${seats.join(' ')} ｜ 观战 ${room.spectators.length} ｜ ${readyCount(room)}/${seated(room).length} 已准备`
}
