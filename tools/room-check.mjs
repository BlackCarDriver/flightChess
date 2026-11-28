/**
 * 房间/座位规则自检（M4.1）：不起服务器、不开浏览器，纯 Node 跑 src/core/seat.js。
 *
 * 用法：node tools/room-check.mjs
 */
import {
  SEAT_COUNT,
  emptyRoom,
  deriveHost,
  seated,
  seatOf,
  isHost,
  readyCount,
  canStart,
  takeSeat,
  leaveSeat,
  addSpectator,
  setReady,
  setConfig,
  gameOptions,
  clearReady,
  describeRoom,
} from '../src/core/seat.js'

let pass = 0
const fails = []
function ok(name, cond, extra = '') {
  if (cond) pass++
  else fails.push(`${name}${extra ? `  ← ${extra}` : ''}`)
}
const eq = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), `得到 ${JSON.stringify(a)}，期望 ${JSON.stringify(b)}`)

const ME = { userId: 'u:me', name: '我', avatar: '🧑' }
const A = { userId: 'u:a', name: '小明', avatar: '🦊' }
const B = { userId: 'u:b', name: '阿强', avatar: '🐧' }
const C = { userId: 'u:c', name: '小美', avatar: '🐸' }

/** 造一个房间：把 members 依次坐上指定座位 */
function roomWith(pairs = [], opts = {}) {
  let r = emptyRoom(opts)
  for (const [m, seat] of pairs) {
    const res = takeSeat(r, m, seat)
    if (res.error) throw new Error(`roomWith: ${res.error.text}`)
    r = res.room
    if (opts.readyAll) r = setReady(r, m.userId, true).room
  }
  return r
}

// ---------------------------------------------------------------- 空房间
{
  const r = emptyRoom({ id: 'A1B2' })
  eq('空的房间有 4 个座位，全空', r.seats.length, SEAT_COUNT)
  ok('空房间没有房主', deriveHost(r) === null)
  eq('空房间默认配置 = 每人 4 枚 + 小人物（经典）', r.config, { piecesPerPlayer: 4, pawnStyle: 'classic' })
  ok('空房间默认状态是「没开局」', r.phase === 'IDLE')
  eq('空房间没有观战者', r.spectators.length, 0)
}

// ---------------------------------------------------------------- 进房默认观战
{
  const r = addSpectator(emptyRoom(), ME).room
  eq('进房默认在观战席（没上座）', seatOf(r, ME.userId), -1)
  eq('观战席里有自己', r.spectators.map((s) => s.userId), [ME.userId])
  ok('只在观战席时不是房主', !isHost(r, ME.userId))
}

// ---------------------------------------------------------------- 房主 = 座位顺序第一个有人
{
  ok('房主推导：只有蓝队（座位 2）有人 → 蓝队是房主', deriveHost(roomWith([[ME, 2]])) === 2)
  ok('房主推导：红队和蓝队都有人 → 红队是房主（先看红）', deriveHost(roomWith([[ME, 2], [A, 0]])) === 0)
  const r = roomWith([[ME, 0], [A, 1], [B, 2]])
  ok('房主推导：红黄蓝都有人 → 红队是房主', deriveHost(r) === 0)
  ok('房主推导：红队下座 → 房主自动变成黄队（不单独存房主）', deriveHost(leaveSeat(r, ME.userId).room) === 1)
}

// ---------------------------------------------------------------- 上座 / 下座
{
  let r = addSpectator(emptyRoom(), ME).room
  const t = takeSeat(r, ME, 2)
  ok('能坐到空位（蓝队）', !t.error && t.room.seats[2]?.userId === ME.userId)
  ok('上座后从观战席移除', t.room.spectators.every((s) => s.userId !== ME.userId))
  ok('刚上座是「没准备」', t.room.seats[2].ready === false)

  r = t.room
  ok('座位被占时别人坐不进去', !!takeSeat(r, A, 2).error)
  ok('已经在座时不能再坐另一个座位（必须先下座）', takeSeat(r, ME, 1).error?.code === 'seated')
  ok('坐回自己的座位不算错（幂等）', takeSeat(r, ME, 2).error?.code === 'already')
  ok('不存在的座位号被拒', takeSeat(r, A, 4).error?.code === 'bad-seat')

  const l = leaveSeat(r, ME.userId)
  ok('下座后座位空出来', !l.error && l.room.seats[2] === null)
  ok('下座后回到观战席', l.room.spectators.some((s) => s.userId === ME.userId))
  ok('没在座时下座会报错', !!leaveSeat(l.room, ME.userId).error)

  // 座位空了 → 其他人都取消准备（人数变了要重新确认）
  let r2 = roomWith([[ME, 0], [A, 1], [B, 2]])
  r2 = setReady(setReady(setReady(r2, ME.userId, true).room, A.userId, true).room, B.userId, true).room
  eq('三人全准备', readyCount(r2), 3)
  const after = leaveSeat(r2, B.userId).room
  eq('有人下座 → 剩下的人准备状态全部清零（开局人数变了）', readyCount(after), 0)
}

// ---------------------------------------------------------------- 游戏中不能下座
{
  const r = { ...roomWith([[ME, 0], [A, 1]]), phase: 'PLAYING' }
  ok('游戏进行中不能下座（否则那一队没人指挥）', leaveSeat(r, ME.userId).error?.code === 'playing')
}

// ---------------------------------------------------------------- 准备 + 开始校验
{
  let r = roomWith([[ME, 0]])
  const few = canStart(r)
  ok('只有 1 人上座时不能开始（飞行棋没 AI，1 人没法玩）', !few.ok && few.code === 'few-players')
  ok('提示里写清「至少 2 人」', /至少 2 人/.test(few.text), few.text)

  r = roomWith([[ME, 0], [A, 2]])
  const nr = canStart(r)
  ok('2 人上座但都没准备 → 不能开始', !nr.ok && nr.code === 'not-ready')
  ok('提示里点名「谁还没准备好」', /我|小明/.test(nr.text), nr.text)
  eq('返回未准备的座位号（服务端据此给那几个人单发提醒）', nr.notReady.sort(), [0, 2])

  r = setReady(r, ME.userId, true).room
  ok('只准备了一个 → 还是不能开始', !canStart(r).ok)
  r = setReady(r, A.userId, true).room
  ok('全部准备好（2 人）→ 可以开始', canStart(r).ok)

  // 红 + 蓝（不连续）
  const g = canStart(roomWith([[ME, 0], [A, 2]], { readyAll: true }))
  ok('红队 + 蓝队（座位不连续）2 人全准备 → 可以开始', g.ok)

  ok('观战席的人不能准备', setReady(r, C.userId, true).error?.code === 'not-seated')
  ok('准备状态可以取消', setReady(r, A.userId, false).room.seats[2].ready === false)
}

// ---------------------------------------------------------------- 房主改配置
{
  let r = roomWith([[ME, 0], [A, 2]])
  r = setReady(r, A.userId, true).room
  ok('非房主不能改配置', setConfig(r, { piecesPerPlayer: 2 }, A.userId).error?.code === 'not-host')

  const c = setConfig(r, { piecesPerPlayer: 2 }, ME.userId)
  ok('房主能改「每人几枚」', !c.error && c.room.config.piecesPerPlayer === 2 && c.changed)
  eq(
    '按用户口径：房主改配置**不清**别人的准备状态',
    [readyCount(c.room), c.room.seats[2].ready],
    [1, true],
  )
  const c2 = setConfig(c.room, { pawnStyle: 'animal' }, ME.userId)
  ok('房主能改「棋子主题」', c2.room.config.pawnStyle === 'animal' && c2.changed)
  ok('改成一样的值 → changed=false（不用弹提示）', setConfig(c2.room, { pawnStyle: 'animal' }, ME.userId).changed === false)
  const bad = setConfig(r, { piecesPerPlayer: 5 }, ME.userId)
  ok('枚数只允许 2/3/4（乱传被忽略）', bad.room.config.piecesPerPlayer === 4 && !bad.changed)
  const bad2 = setConfig(r, { pawnStyle: 'robot' }, ME.userId)
  ok('棋子主题只允许 classic/animal（乱传被忽略）', bad2.room.config.pawnStyle === 'classic' && !bad2.changed)
}

// ---------------------------------------------------------------- 开局参数
{
  // 座位可以跳着坐：坐 2 和 0 → 出手顺序必须按座位号升序（红先蓝后），不是「谁先上座」
  const r = roomWith([[A, 2], [ME, 0]], { config: { piecesPerPlayer: 3, pawnStyle: 'animal' } })
  const o = gameOptions(r)
  eq('开局参数：seats 按座位号升序（坐 2 和 0 → [0,2]，先上座的蓝队不会抢先手）', o.seats, [0, 2])
  eq('开局参数：names 跟着座位走（先红后蓝，跟 seats 一一对应）', o.names, ['我', '小明'])
  eq('开局参数：带上房主选的每人枚数', o.piecesPerPlayer, 3)
  eq('开局参数：带上房主选的棋子主题', o.pawnStyle, 'animal')
}

// ---------------------------------------------------------------- 结算后
{
  const r = clearReady(roomWith([[ME, 0], [A, 2]], { readyAll: true }))
  eq('结算后：座位保留、全体取消准备', [r.seats.filter(Boolean).length, readyCount(r)], [2, 0])
  ok('结算后状态回到「没开局」', r.phase === 'IDLE')
}

// ---------------------------------------------------------------- 一句话描述
{
  const r = roomWith([[ME, 0], [A, 2]], { readyAll: true })
  const d = describeRoom(r)
  ok('describeRoom 能读出座位 / 准备 / 房主 / 观战人数', /红队✅👑/.test(d) && /蓝队✅/.test(d) && /黄队·空/.test(d), d)
}

// ---------------------------------------------------------------- 汇总
console.log(`✅ ${pass} 项通过`)
if (fails.length) {
  console.log(`\n❌ ${fails.length} 项失败：`)
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
console.log('✅ 房间自检全部通过')
