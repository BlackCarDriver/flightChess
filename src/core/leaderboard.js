/**
 * 本地排行榜（M3-A4）：记录每个「玩家身份」在 2 / 3 / 4 人局里拿第几名的次数。
 *
 * 为什么记「名次分布」而不是只记冠军：
 *   规则里第一名到家后游戏不会停，剩下的人继续争第 2/3/4 名（最后一位自动拿最后一名）。
 *   只记冠军的话，其他人辛辛苦苦打完什么都没留下。所以这里把每个名次都记下来，
 *   排行榜再用「名次积分」= 每局（人数 − 名次）来排 —— 拿第二名也有分进账，不会白玩。
 *
 * 身份现在是「假档案」（单机占位）：
 *   id     = local:0..3   —— 稳定不变，统计一律按 id 聚合（以后改名/换头像都不丢记录）
 *   name   = 红队/黄队/蓝队/绿队
 *   avatar = 🦊🐤🐧🐸（将来换成聊天室头像，只需改 avatarOf() 的分支）
 *
 * 接联机时：把 slotProfile() 换成「聊天室下发的 profile」，recordGame() 一行都不用改。
 */
import { COLORS } from '../config.js'

export const LB_KEY = 'flightChess.leaderboard'

/** 4 个座位对应的小动物头像（和棋盘上的棋子一致：红狐狸 / 黄小鸡 / 蓝企鹅 / 绿青蛙） */
const SLOT_AVATAR = ['🦊', '🐤', '🐧', '🐸']

/** 局人数只用这三种（1 人局没意义，不记） */
export const COUNTS = [2, 3, 4]

/**
 * 单个座位的假档案（占位用）。
 * 接聊天室后：这里改成返回 `{ id: user.id, name: user.nick, avatar: user.avatarUrl }`
 */
export function slotProfile(slot) {
  const i = Math.max(0, Math.min(3, slot | 0))
  return { id: `local:${i}`, name: `${COLORS[i].name}队`, avatar: SLOT_AVATAR[i] }
}

/**
 * 头像渲染：现在只有 emoji；将来 profile.avatar 是网址（http… 或 data:）就渲染成图片。
 * 全项目只有这一处判断「头像长什么样」，联机时只改这里。
 */
export function avatarOf(profile) {
  const a = String(profile?.avatar ?? '')
  if (/^(https?:|data:image\/|\/)/.test(a)) return { kind: 'img', src: a }
  return { kind: 'text', text: a || '🙂' }
}

export function emptyBoard() {
  return { version: 1, players: [] }
}

/** 读 localStorage（坏数据 / 老格式一律当空榜，不让它把页面搞崩） */
export function loadBoard(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(LB_KEY)
    if (!raw) return emptyBoard()
    const data = JSON.parse(raw)
    if (!data || !Array.isArray(data.players)) return emptyBoard()
    const players = data.players
      .filter((p) => p && typeof p.id === 'string')
      .map((p) => ({ id: p.id, name: String(p.name ?? '玩家'), avatar: String(p.avatar ?? '🙂'), by: p.by ?? {} }))
    return { version: 1, players }
  } catch {
    return emptyBoard()
  }
}

export function saveBoard(board, storage = globalThis.localStorage) {
  try {
    storage?.setItem(LB_KEY, JSON.stringify(board))
  } catch {
    /* 隐私模式 / 存储满：记不住就算了，不能影响玩 */
  }
  return board
}

export function clearBoard(storage = globalThis.localStorage) {
  try {
    storage?.removeItem(LB_KEY)
  } catch {
    /* 同上 */
  }
  return emptyBoard()
}

/** 找这个人，没有就建一条（按 id 认人，改名不影响） */
function ensurePlayer(board, profile) {
  let rec = board.players.find((p) => p.id === profile.id)
  if (!rec) {
    rec = { id: profile.id, name: profile.name, avatar: profile.avatar, by: {} }
    board.players.push(rec)
  }
  // 名字/头像跟着最新一次的来（单机阶段不会变，联机后才有意义）
  if (profile.name) rec.name = profile.name
  if (profile.avatar) rec.avatar = profile.avatar
  return rec
}

/**
 * 记一局。
 * @param {object} board         loadBoard() 拿到的榜
 * @param {object} opts
 * @param {Array}  opts.profiles 按「玩家 index」排列的身份 [{id,name,avatar}, …]
 * @param {Array}  opts.ranking  到家顺序（玩家 index 数组，第一名在前）
 * @returns 新的 board（已就地改 + 可直接 saveBoard）
 */
export function recordGame(board, { profiles, ranking }) {
  const count = profiles.length
  if (!COUNTS.includes(count)) return board // 1 人局 / 异常配置不记
  const order = ranking?.length ? [...ranking] : profiles.map((_, i) => i)
  // 没进 ranking 的（理论上不会发生）按原顺序补在后面
  for (let i = 0; i < count; i++) if (!order.includes(i)) order.push(i)
  order.forEach((playerIndex, k) => {
    const profile = profiles[playerIndex]
    if (!profile) return
    const rec = ensurePlayer(board, profile)
    // 固定长度 count（第 1 名到第 count 名），避免稀疏数组序列化成 null
    const arr = (rec.by[count] ||= Array(count).fill(0))
    const rank = Math.min(k + 1, count)
    arr[rank - 1] = (arr[rank - 1] ?? 0) + 1
  })
  return board
}

/**
 * 某个玩家在「N 人局」里的小结：总局数 / 冠军数 / 积分 / 完整名次分布。
 * 不算平均名次 —— 用户明确说「平均第几名没意义，给我看总局数」。
 */
export function statsFor(rec, count) {
  const arr = rec.by?.[count] ?? []
  const games = arr.reduce((a, n) => a + (n ?? 0), 0)
  const wins = arr[0] ?? 0
  let points = 0
  arr.forEach((n, i) => {
    points += (n ?? 0) * Math.max(0, count - (i + 1)) // 第 1 名 = 人数−1 分，最后一名 = 0 分
  })
  return { count, games, wins, points, dist: arr }
}

/**
 * 总分 / 总局数 / 总冠军 / 场均（跨 2/3/4 人局合计）。
 * 场均 = 总积分 ÷ 总局数 —— 只给人看「单局水平」，不参与排序（排序还是先看总积分）。
 */
export function totals(rec) {
  let games = 0
  let wins = 0
  let points = 0
  for (const count of COUNTS) {
    const s = statsFor(rec, count)
    games += s.games
    wins += s.wins
    points += s.points
  }
  return { games, wins, points, avg: games ? points / games : 0 }
}

/**
 * 排序后的榜单行，给 UI 直接渲染。
 * 排序：总积分 → 总冠军 → 总局数（局数多的在前，说明更活跃）
 */
export function ranked(board) {
  return board.players
    .map((rec) => ({ ...rec, total: totals(rec), cells: COUNTS.map((c) => statsFor(rec, c)) }))
    .filter((row) => row.total.games > 0)
    .sort((a, b) => b.total.points - a.total.points || b.total.wins - a.total.wins || b.total.games - a.total.games)
}

/** 用时（毫秒）→ 13:42 / 1:02:03 */
export function fmtDuration(ms) {
  const total = Math.max(0, Math.round((ms ?? 0) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(h ? m : m).padStart(h ? 2 : 1, '0')
  const ss = String(s).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** 名次符号（榜单详情里的 🥇🥈🥉 4️⃣） */
export const RANK_ICON = ['🥇', '🥈', '🥉', '4️⃣']
