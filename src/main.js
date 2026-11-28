/**
 * 入口：棋盘数据 + 3D 世界 + 热座对局。
 *
 * M0 的调试能力全部保留：点格子看 rel 刻度、D 切格号层、R 复位视角。
 * M1 新增：开局设置 → 掷骰 → 选子 → 走子动画 → 结算。
 */
import * as THREE from 'three'
import { BOARD, COLORS, ringIndexFor, playerColorIndex, diagonalOpponent, GEOM } from './config.js'
import { buildBoard, assertBoard, relOfCell } from './core/board.js'
import { createWorld } from './render/scene.js'
import { createPanels } from './ui/panels.js'
import { createGameApp } from './game.js'
import { loadBoard, saveBoard, recordGame, ranked, slotProfile } from './core/leaderboard.js'
import {
  emptyRoom,
  addSpectator,
  takeSeat,
  leaveSeat,
  setReady,
  setConfig,
  deriveHost,
  seatOf,
  isHost,
  canStart,
  gameOptions,
  clearReady,
  SEAT_NAMES,
} from './core/seat.js'
import { createRoom } from './ui/room.js'
import { createNetClient, wsUrlFromLocation } from './net/client.js'
import { ShellBridge } from './net/shell.js'
import { avatarHTML, setAvatarToken } from './ui/avatar.js'
import { createSfx, loadSfxPref, saveSfxPref } from './render/sfx.js'
import { initScreen, setLandscape, localSize, pageToLocal, localToPage } from './render/screen.js'

const canvas = document.getElementById('scene')
const hud = {
  info: document.getElementById('info'),
  fps: document.getElementById('fps'),
}

const board = buildBoard()
const checks = assertBoard(board)
const world = createWorld(canvas, board)
initScreen(canvas)

// ---------- 本地偏好（低画质 / 横屏）：先读出来，尺寸和样式要靠它 ----------
const PREF = { low: 'flightChess.lowQuality', landscape: 'flightChess.landscape' }
const prefOn = (key, dflt = false) => {
  try {
    const v = localStorage.getItem(key)
    return v === null ? dflt : v === '1'
  } catch {
    return dflt
  }
}
const prefSave = (key, on) => {
  try {
    localStorage.setItem(key, on ? '1' : '0')
  } catch {}
}

let lowQuality = prefOn(PREF.low, false)
let landscapeOn = prefOn(PREF.landscape, false)
// 横屏是「整个 body 转 90°」：必须在第一次 fit() 之前就位，否则首帧尺寸是错的
setLandscape(landscapeOn)
document.body.classList.toggle('landscape', landscapeOn)

// ---------- 尺寸 ----------
function fit() {
  // 横屏开关开着时，画布的「逻辑宽高」是反过来的（100vh × 100vw）
  const { w, h } = localSize()
  world.resize(w, h)
  world.orbit.fit(world.camera.aspect)
}
window.addEventListener('resize', fit)
fit()

// ---------- 音效 ----------
// 全部现场合成（见 render/sfx.js），开关记在 localStorage，下次打开还是上次的选择
const sfx = createSfx({ enabled: loadSfxPref() })

// ---------- 三种模式 ----------
//   solo    缺省，单机热座（现有全部自检走这条，行为一点没变）
//   preview ?room=1，本地假数据的房间页（M4.1 做的，用来一个人看界面，不联网）
//   online  真联机：一切以服务端为准（M4.4 + M4.3b）
//   ?online=1       强制联机（服务端本地跑起来后用这个，配 ?dev=昵称 当假身份）
//   ?room=<房号>     聊天室给的房间号 → 联机（房号 ≠ 1 时自动认作联机）
//   被聊天室里嵌成 iframe、或地址带 #ticket=（新标签页进房）→ 也自动认作联机，
//   否则从聊天室点进来会掉进单机热座（M4.3b 踩过的坑）
const QS = new URLSearchParams(location.search)
const ROOM_ARG = QS.get('room')
const FORCE_ONLINE = QS.has('online')
const IN_SHELL =
  (typeof window !== 'undefined' && window.parent !== window) || /(?:^|[#&])ticket=/.test(location.hash || '')
const MODE = FORCE_ONLINE
  ? 'online'
  : ROOM_ARG === '1'
    ? 'preview'
    : ROOM_ARG !== null || IN_SHELL
      ? 'online'
      : 'solo'
// 我自己。预览模式是假身份；联机时由服务端 welcome 消息填真实身份（聊天室 JWT 或 ?dev=昵称）
let SELF = { userId: 'me', name: '我', avatar: '🧑' }
// 当前操控的人：平时就是 SELF；只在 ?room=1 预览模式里可以临时切成某个假人（测试用）
let ME = SELF
// 用户口径：进房间默认在观战席，自己点空座位上座
let room = addSpectator(emptyRoom({ id: 'LOCAL' }), ME).room
let roomUI = null
let ROOM_ID = MODE === 'online' && ROOM_ARG && ROOM_ARG !== '1' ? ROOM_ARG : MODE === 'online' ? '本机' : 'LOCAL'
let net = null
// 预览用假玩家（M4.3 联网后删掉）：点「加个假人」依次上座并自动准备，方便一个人也能试玩
const FAKES = [
  { userId: 'fake:1', name: '小明', avatar: '🦊' },
  { userId: 'fake:2', name: '阿强', avatar: '🐧' },
  { userId: 'fake:3', name: '小美', avatar: '🐸' },
]
let fakeIdx = 0

// ---------- 聊天室外壳（M4.3b）：内嵌 iframe / #ticket= 两种方式拿真身份 ----------
const shell = new ShellBridge()
// 聊天室签的 JWT（'' = 没有，用 ?dev= 假身份）
let NET_TOKEN = QS.get('token') || ''
// 外壳换了新令牌（大约每小时一次）→ 存起来，重连时带上新的
shell.onChange((evt) => {
  if (evt.type !== 'token') return
  NET_TOKEN = evt.token
  setAvatarToken(NET_TOKEN)
  // 已经连上了就静默重连一次，用新令牌（旧令牌过期前不重连也行，这里只保证不卡在过期上）
  if (net && !net.ready) net.retry()
})

function syncRoom() {
  if (roomUI?.open()) roomUI.refresh(room, ME)
}

// 房主随时能在设置里退出房间（回到房间页/观战席）。
// 之前只在「点开始的那一瞬间」设过一次，对局中刷新页面或重连后按钮就没了 —— 用户实测踩到。
function syncHostQuit() {
  // 只有「对局中 / 结算页」才给房主这个键：房间页上本来就能改配置、能点开始，不需要「结束」
  const inGame = room?.phase === 'PLAYING' || room?.phase === 'OVER'
  panels.setQuitVisible(MODE !== 'solo' && inGame && isHost(room, ME.userId))
}

// ---------- 联机（M4.4）：服务端是唯一真相源 ----------
// 前端只做两件事：把点击变成消息发出去；把服务端推来的局面照着画。
if (MODE === 'online') {
  // 页面地址上已经带了身份（?token= / ?dev=）就同步连，自检走的就是这条；
  // 否则先问聊天室外壳要令牌（iframe 里等 postMessage，独立页用 #ticket= 换），拿到再连。
  if (NET_TOKEN || QS.get('dev')) {
    setAvatarToken(NET_TOKEN)
    net = createNetClient({
      url: wsUrlFromLocation(location.search, { token: NET_TOKEN }),
      onMessage: onNetMessage,
      onStatus: onNetStatus,
    })
  } else {
    bootOnlineWithShell()
  }
}

async function bootOnlineWithShell() {
  const badge = document.getElementById('net-badge')
  if (badge && shell.inIframe) {
    badge.textContent = '正在向聊天室确认身份…'
    badge.className = 'net-badge show'
  }
  NET_TOKEN = (await shell.start()) || ''
  setAvatarToken(NET_TOKEN)
  if (MODE !== 'online') return
  net = createNetClient({
    url: wsUrlFromLocation(location.search, { token: NET_TOKEN }),
    onMessage: onNetMessage,
    onStatus: onNetStatus,
  })
}

/** 服务端的 RoomView → 前端这套房间结构（seat.js / room.js 一行都不用改） */
function roomFromServer(v) {
  return {
    id: ROOM_ID || '',
    online: true,
    phase: v.phase, // IDLE | PLAYING | OVER
    config: { piecesPerPlayer: v.config.piecesPerPlayer, pawnStyle: v.config.pawnStyle },
    seats: v.seats.map((s) =>
      s.member ? { userId: s.member.userId, name: s.member.nick, avatar: s.member.avatar, ready: !!s.ready, online: !!s.online } : null,
    ),
    spectators: (v.spectators || []).map((p) => ({ userId: p.userId, name: p.nick, avatar: p.avatar })),
    // 服务端也算了一份，这里只用来对齐（房主推导规则前后端一致：座位顺序第一个有人的人）
    host: v.host,
    canStart: v.canStart,
    startHint: v.startHint,
    readyCount: v.readyCount,
    seated: v.seated,
  }
}

/** 我在 players 里是第几个（-1 = 观战）。座位号就是颜色，红+蓝 2 人局时下标是 0/1、颜色是 0/2。 */
function syncMyIndex() {
  if (MODE !== 'online') return
  const g = app.game
  const mySeat = room.seats.findIndex((s) => s && s.userId === ME.userId)
  if (!g || mySeat < 0) {
    app.setMyIndex(-1)
    return
  }
  app.setMyIndex(g.players.findIndex((p) => p.colorIndex === mySeat))
}

function onNetMessage(msg) {
  if (msg.type === 'welcome') {
    SELF = { userId: msg.you.userId, name: msg.you.nick, avatar: msg.you.avatar }
    ME = SELF
    if (msg.roomId) ROOM_ID = String(msg.roomId)
    room = { ...room, id: ROOM_ID }
    document.title = `3D 飞行棋 · M4.5b · 房间 ${ROOM_ID}`
    return
  }

  if (msg.type === 'room') {
    const prevPhase = room.phase
    room = roomFromServer(msg.room)
    syncMyIndex()
    if (room.phase === 'PLAYING') {
      // 对局中：收起房间页（局面由 game 消息推来）
      roomUI?.hide()
    } else if (room.phase === 'OVER') {
      // 结算页留着给当局玩家看；旁人（没参与这局）回房间页
      if (!app.game) showHomeScreen()
    } else {
      // IDLE：回房间页
      if (app.game) app.home()
      showHomeScreen()
      if (prevPhase === 'OVER') panels.toast('回到房间，准备好了就打下一局', 2200)
    }
    syncRoom()
    syncHostQuit()
    return
  }

  if (msg.type === 'game') {
    roomUI?.hide()
    panels.setCountdown(msg.turnLeft)
    // 服务端用 room.config.pawnStyle 决定棋子长什么样
    app.applyServerGame(msg, { pawnStyle: room.config?.pawnStyle })
    syncMyIndex()
    return
  }

  if (msg.type === 'chat') {
    // 聊天室公屏转进游戏（M4.3b 先接到 toast 上；游戏内聊天面板 M4.5 再做）
    // 内容是别人打的字，必须转义再过 innerHTML
    const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    panels.toast(`<b>${esc(msg.from || '观众')}</b>：${esc(msg.text || '')}`, 2600)
    return
  }

  if (msg.type === 'error') {
    panels.toast(msg.message || '这个操作不行', 2200)
    // 这局没了（房主结束 / 有人掉线离开 / 全员掉线）→ 全员回房间页，别把人晾在棋盘上
    if (msg.code === 'game-aborted') app.home()
    // 被拒之后按钮状态要复原（比如掷骰被拒，别一直灰着）
    app.refresh()
    return
  }
}

function onNetStatus(status, detail) {
  const el = document.getElementById('net-badge')
  if (!el) return
  if (status === 'connecting') {
    el.textContent = '正在连服务器…'
    el.className = 'net-badge show'
  } else if (status === 'retrying') {
    el.textContent = `连接断开，正在重连${detail?.attempt > 1 ? `（第 ${detail.attempt} 次）` : ''}…`
    el.className = 'net-badge show bad'
  } else {
    el.className = 'net-badge'
  }
}

// ---------- 对局 ----------
const panels = createPanels({
  onStart: (choice) => app.start(choice),
  onRoll: () => app.roll(),
  onAuto: () => app.auto(),
  onCam: () => toggleCam(),
  onCamToggle: () => toggleCam(),
  onQualityToggle: () => applyQuality(!lowQuality),
  // fromResult：这次是从结算页的「再来一局」点的（工具条上的「重开」不带这个标记）
  onRestart: (fromResult) => {
    if (fromResult) {
      if (MODE === 'online') {
        // 联机：只发一句「再来一局」，服务端会把房间置回待开局，前端等 room 消息切页
        net?.send({ type: 'again' })
        return
      }
      if (MODE === 'preview') {
        // 预览：回房间页 + 仍在原座位 + 自动点上准备
        room = setReady({ ...room, phase: 'IDLE' }, ME.userId, true).room ?? room
        app.home()
        syncRoom()
        return
      }
      startAgain()
      return
    }
    app.start(panels.choice)
  },
  onHome: () => {
    if (MODE === 'online') {
      net?.send({ type: 'spectate' })
      return
    }
    if (MODE === 'preview') {
      // 预览：结算页「返回观战席」= 下座
      const r = leaveSeat({ ...room, phase: 'IDLE' }, ME.userId)
      room = r.room ?? room
      app.home()
      return
    }
    app.home()
  },
  // 设置里的「退出房间」= 房主结束这一局，全员回房间页重新配置再开局。
  // 不能发 stand：对局中禁下座，发了只会被拒（用户实测点了没反应就是这个）
  onQuitRoom: () => {
    if (MODE === 'online') {
      net?.send({ type: 'abort' })
      return
    }
    if (MODE !== 'preview') return
    if (!isHost(room, ME.userId)) return
    room = clearReady({ ...room, phase: 'IDLE' })
    app.home()
    syncRoom()
  },
  // A4 本地排行榜：每次打开都重新读一遍（可能刚打完一局，或别处清了记录）
  onBoardOpen: () => {
    board_ = loadBoard()
    panels.showBoard(ranked(board_))
  },
  onSoundToggle: () => {
    const on = sfx.setEnabled(!sfx.enabled)
    saveSfxPref(on)
    panels.setSound(on)
    sfx.click() // 开的时候「嗒」一下，关的时候不响（已经静音了）
  },
  // 横屏开关：开 = 整个画面转 90°（手机竖着拿也能看到横屏布局）
  onLandscapeToggle: () => applyLandscape(!landscapeOn),
  onChoiceChange: () => {},
})
panels.setSound(sfx.enabled)

// 主页（单机 = 开局设置页；联机 = 房间页）
const setupRaw = panels.showSetup.bind(panels)
function showHomeScreen() {
  if (MODE !== 'solo') {
    document.getElementById('setup').classList.add('hidden')
    // 房间页要连对局面板 / 工具条一起收起来 —— 否则房主点「退出房间」后
    // 房间页盖上来、棋盘下掉了，左上角那块「轮到 X」还挂在那儿没人清
    panels.hideAll()
    roomUI.show(room, ME)
  } else {
    setupRaw()
  }
}
// app.home() 内部调的是 panels.showSetup()，这里换掉它，一个入口两种归宿
panels.showSetup = showHomeScreen

// ---------- A4 本地排行榜：每局结束时按「玩家名次」写一条记录 ----------
// 单机阶段身份是占位假档案（红队/黄队/蓝队/绿队 + 小动物头像），接联机后换成真实昵称头像。
let board_ = loadBoard()

const app = createGameApp({
  board,
  world,
  panels,
  sfx,
  // 联机：把动作交给服务端（单机传 null，全部本地算）
  // 用 getNet 现取：真机要先向聊天室要令牌，net 会晚几秒才建好
  net: MODE === 'online' ? net : null,
  getNet: MODE === 'online' ? () => net : null,
  // 每队信息条上的头像：单机是占位小动物；联机/预览用座位上那个人的真头像
  playerAvatar: (p) => {
    if (MODE !== 'solo') {
      const seat = room?.seats?.[p.colorIndex]
      if (seat?.avatar) return seat.avatar
    }
    return slotProfile(p.colorIndex).avatar
  },
  // 一局结束（只调一次）：把名次写进本地排行榜
  // 联机不写：名次由服务端写进 board.json（M4.6 前端直接读服务端榜单）
  onGameOver: (g, meta = {}) => {
    if (meta.net) return
    recordGame(board_, {
      // 身份按 colorIndex 取（座位可以跳着坐，players 下标不再等于颜色）
      profiles: g.players.map((p) => slotProfile(p.colorIndex)),
      ranking: g.ranking,
    })
    saveBoard(board_)
    // 结算页如果开着就顺手刷新榜单（下次打开排行榜能看到）
    if (panels.boardOpen()) panels.showBoard(ranked(board_))
    // 预览房间：这一局结束后回到「房间待开局」，所有人取消准备
    if (MODE === 'preview') room = clearReady({ ...room, phase: 'IDLE' })
  },
})

// ---------- 房间页（M4.1，本地假数据）----------
/** 预览用：把一个假玩家放上第一个空位并直接准备好（M4.3 联网后删掉） */
function addFake() {
  const seat = room.seats.findIndex((s) => !s)
  if (seat < 0) return panels.toast('4 个座位都坐满了', 1600)
  const f = FAKES[fakeIdx++ % FAKES.length]
  room = takeSeat(room, f, seat).room
  room = setReady(room, f.userId, true).room
  syncRoom()
}

/** 房主点「开始游戏」：校验 2 人以上 + 全员准备，过了就真开局（几座准备就是几人局） */
function startRoomGame() {
  if (MODE === 'online') {
    // 联机：能不能开由服务端说了算（它看得见所有人的真实准备状态）
    net?.send({ type: 'start' })
    return
  }
  const check = canStart(room)
  if (!check.ok) {
    const mine = seatOf(room, ME.userId)
    if (check.code === 'not-ready' && check.notReady?.includes(mine)) {
      // 没准备的是自己 → 直接提醒（M4.3 由服务端给每个没准备的人单发一句）
      panels.toast('游戏快开始了，请点准备', 2400)
    } else {
      panels.toast(check.text, 2200)
    }
    return
  }
  room = { ...room, phase: 'PLAYING' }
  syncHostQuit()
  roomUI.hide()
  app.start(gameOptions(room))
}

roomUI = createRoom({
  preview: MODE === 'preview',
  onTake: (seat) => {
    if (MODE === 'online') return net?.send({ type: 'sit', seat })
    const r = takeSeat(room, ME, seat)
    if (r.error) return panels.toast(r.error.text, 1800)
    room = r.room
    syncRoom()
  },
  onLeave: () => {
    if (MODE === 'online') return net?.send({ type: 'stand' })
    const r = leaveSeat(room, ME.userId)
    if (r.error) return panels.toast(r.error.text, 1800)
    room = r.room
    syncRoom()
  },
  onReady: (v) => {
    if (MODE === 'online') return net?.send({ type: 'ready', ready: !!v })
    const r = setReady(room, ME.userId, v)
    if (r.error) return panels.toast(r.error.text, 1800)
    room = r.room
    syncRoom()
  },
  onConfig: (patch) => {
    // 服务端协议是扁平的：{ type:'config', piecesPerPlayer?, pawnStyle? }
    if (MODE === 'online') return net?.send({ type: 'config', ...patch })
    const r = setConfig(room, patch, ME.userId)
    if (r.error) return panels.toast(r.error.text, 1800)
    room = r.room
    syncRoom()
    if (r.changed) {
      // 用户口径：房主改配置**不清别人准备**，但给别人一条轻提示（M4.3 由服务端广播给每个座位）
      const what = patch.piecesPerPlayer !== undefined ? `每人 ${patch.piecesPerPlayer} 枚` : patch.pawnStyle === 'animal' ? '小动物棋子' : '小人物棋子'
      panels.toast(`已改成${what}，其他座位会收到提醒`, 2000)
    }
  },
  onStart: startRoomGame,
  onSettings: () => panels.showSettings(),
  onAddFake: addFake,
  // 测试用：列出「我 + 3 个假人」，标出谁在座；点一个就切换成他的视角
  // 只在 ?room=1 预览模式提供（联机时身份由服务端定，不能自己切）
  actas: () =>
    MODE === 'preview'
      ? [
          { ...SELF, seated: seatOf(room, SELF.userId) >= 0 },
          ...FAKES.map((f) => ({ ...f, seated: seatOf(room, f.userId) >= 0 })),
        ]
      : [],
  onActAs: actAs,
})

/** 测试用：切换当前操控的人（假人没上座的话先塞进第一个空位） */
function actAs(userId) {
  if (userId === SELF.userId) {
    ME = SELF
    syncRoom()
    return
  }
  const fake = FAKES.find((f) => f.userId === userId)
  if (!fake) return
  if (seatOf(room, fake.userId) < 0) {
    const seat = room.seats.findIndex((s) => !s)
    if (seat < 0) return panels.toast('4 个座位都坐满了', 1600)
    room = takeSeat(room, fake, seat).room
  }
  ME = fake
  syncRoom()
}

if (MODE !== 'solo') {
  document.body.classList.add('mode-room')
  document.getElementById('btn-result-home').textContent = '返回观战席'
  showHomeScreen()
}
if (MODE === 'online') {
  // 联机工具条只留镜头 + 音效（没有「重开」「返回主页」——这两件事得走房间流程）
  document.title = `3D 飞行棋 · 房间 ${ROOM_ID}`
}

// 浏览器要求：先有用户手势才允许出声。第一次点任何地方就把音频叫醒。
const unlock = () => sfx.resume()
window.addEventListener('pointerdown', unlock, { once: true })
window.addEventListener('keydown', unlock, { once: true })
// 所有按钮给一点「嗒」的反馈（音效开关自己也会走这里，静音时就自然没声）
document.addEventListener(
  'click',
  (e) => {
    if (e.target.closest('button')) sfx.click()
  },
  true,
)

function startAgain() {
  panels.hideResult()
  app.start(panels.choice)
}

// ---------- 格子信息条：正式游戏默认不显示（M0 调试残留，测试/排查时用） ----------
// 打开方式：按键盘 I 切换，或网址加 ?info=1。内容照常更新，只是不显示，
// 所以自检脚本读 window.__game.info() 依然拿得到文字。
let showInfo = new URLSearchParams(location.search).get('info') === '1'
function applyInfoBar() {
  hud.info.classList.toggle('hidden', !showInfo)
}
applyInfoBar()

// ---------- 点选：棋子 / 格子 ----------
const raycaster = new THREE.Raycaster()
const ndc = new THREE.Vector2()
let selected = null

function pickAt(clientX, clientY) {
  // 横屏开关会把 body 转 90°，所以坐标必须走 screen.js 统一换算
  const p = pageToLocal(clientX, clientY)
  ndc.x = (p.x / p.w) * 2 - 1
  ndc.y = -(p.y / p.h) * 2 + 1
  raycaster.setFromCamera(ndc, world.camera)
  const hits = raycaster.intersectObjects(world.pickables, false)
  return hits[0]?.object ?? null
}

function nameOf(c) {
  // 参数一律是 colorIndex（0 红 / 1 黄 / 2 蓝 / 3 绿）：座位可以跳着坐，players 下标不再等于颜色
  const col = COLORS[c] ?? COLORS[0]
  return `<b style="color:${'#' + col.hex.toString(16).padStart(6, '0')}">${col.name}</b>`
}

function describe(mesh) {
  if (!mesh) return '拖拽旋转 · 滚轮缩放 · 点棋盘上任意格子看它的 rel 刻度'
  const u = mesh.userData ?? {}
  if (u.kind === 'piece') {
    const g = app.game
    if (!g) return ''
    const p = g.players[u.player]
    const pc = p.pieces.find((x) => x.id === u.pieceId)
    const where =
      pc.rel === null
        ? '机库'
        : pc.rel === 0
          ? '起飞格 rel 0'
          : pc.rel === BOARD.goalRel
            ? '终点（已到家）'
            : pc.rel >= BOARD.homeFirstRel
              ? `冲刺道 rel ${pc.rel}`
              : `外环 rel ${pc.rel}`
    return `${nameOf(u.colorIndex ?? u.player)} 的 ${pc.index + 1} 号棋子 · <b>${where}</b>`
  }

  if (u.kind === 'ring') {
    const i = u.index
    const rels = []
    for (let p = 0; p < 4; p++) {
      const rel = relOfCell(p, i)
      rels.push(`${nameOf(p)} ${rel === null ? '×不走' : rel}`)
    }
    const tags = []
    for (let p = 0; p < 4; p++) {
      const rel = relOfCell(p, i)
      if (rel === BOARD.flyoverRel) tags.push(`${nameOf(p)} 的飞越点 ✈`)
      if (rel === BOARD.flyoverLandRel) tags.push(`${nameOf(p)} 的飞越落点 ✈→`)
      if (rel === BOARD.flyoverJumpRel) tags.push(`${nameOf(p)} 飞越后再跳的落点`)
      if (rel === BOARD.forkRel) tags.push(`${nameOf(p)} 的分岔口（进冲刺道，仍在外环）`)
      if (rel !== null && rel % BOARD.ownColorMod === BOARD.ownColorOffset) tags.push(`${nameOf(p)} 自己颜色格`)
    }
    return `<b>环上第 ${i + 1} 格</b> ｜ ${rels.join(' · ')}${tags.length ? '<br>' + tags.join(' ／ ') : ''}`
  }
  if (u.kind === 'takeoff') return `${nameOf(u.player)} 起飞台 <b>rel 0</b>（别人走不到 → <b>不会被踩</b>）`
  if (u.kind === 'hubSlot') return `${nameOf(u.player)} 机库停机位（安全区）`
  if (u.kind === 'lane') {
    const victim = u.rel === BOARD.flyoverCrossRel ? `　⚠ 飞越穿越点：${nameOf(diagonalOpponent(u.player))} 飞越时此格棋子被送回机库` : ''
    return `${nameOf(u.player)} 私有冲刺道 <b>rel ${u.rel}</b>${victim}`
  }
  if (u.kind === 'goal') return `${nameOf(u.player)} 终点 <b>rel ${BOARD.goalRel}</b>`
  return ''
}

function setSelected(mesh) {
  selected = mesh
  world.highlightAt(mesh)
  hud.info.innerHTML = mesh ? describe(mesh) : ''
}

let downAt = null
canvas.addEventListener('pointerdown', (e) => {
  downAt = { x: e.clientX, y: e.clientY, t: performance.now() }
})
canvas.addEventListener('pointerup', (e) => {
  if (!downAt) return
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y)
  const dt = performance.now() - downAt.t
  downAt = null
  if (moved > 8 || dt > 700) return // 拖拽 / 长按，不算点击
  const mesh = pickAt(e.clientX, e.clientY)
  // 点到棋子：现在正好轮到选子就走这一步；否则给一句提示（会自动消失）
  if (mesh?.userData?.kind === 'piece') {
    if (app.onPieceClick(mesh.userData)) return
    const msg = app.hintForPiece(mesh.userData)
    if (msg) {
      panels.toast(msg, 1700)
      return
    }
  }
  setSelected(mesh)
})

// ---------- 键盘 ----------
let debugPlayer = -1
function cycleDebug() {
  debugPlayer = debugPlayer >= 3 ? -1 : debugPlayer + 1
  world.setRelLayer(debugPlayer)
}

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase()
  if (k === 'd') cycleDebug()
  else if (k === 'r') {
    // 复位视角 = 回全景 + 重新打开自动镜头
    world.orbit.reset()
    app.director.setFollow(true)
    app.refocus()
    panels.setCam(true)
  } else if (k === 'c') {
    // C：镜头「自动 / 手动」切换（和面板按钮等价）
    toggleCam()
    panels.toast(app.director.follow ? '镜头：自动（跟着剧情走）' : '镜头：手动（自己拖）', 1500)
  }
  else if (k === ' ') {
    e.preventDefault()
    const g = app.game
    if (!g) return
    if (g.phase === 'CHOOSE') app.auto()
    else app.roll()
  } else if (k === 'i') {
    // 格子信息条开关：正式游戏用不着，排查格子/刻度时才打开
    showInfo = !showInfo
    applyInfoBar()
    panels.toast(showInfo ? '格子信息已显示（再按 I 关闭）' : '格子信息已隐藏', 1500)
  } else if (k === 'q') {
    applyQuality(!lowQuality)
  } else if (k === 'escape') {
    panels.hideSettings()
  }
})

// ---------- 低画质 / 横屏 ----------

/** 低画质：关阴影 + 像素比压到 1（手机省电、老机器更顺），记住选择 */
function applyQuality(on, silent = false) {
  lowQuality = !!on
  world.setQuality(lowQuality)
  prefSave(PREF.low, lowQuality)
  panels.setQuality(lowQuality)
  if (!silent) panels.toast(lowQuality ? '低画质已开（关阴影 · 更省电）' : '高画质（阴影回来了）', 1600)
}

/**
 * 横屏开关：把整个 <body> 转 90°（手机竖着拿也看到横屏布局），并记住选择。
 * 转完画布的逻辑宽高要互换 → 重新 fit()；镜头正在自动跟随的话顺便重新取景一次。
 */
function applyLandscape(on, silent = false) {
  landscapeOn = !!on
  setLandscape(landscapeOn)
  document.body.classList.toggle('landscape', landscapeOn)
  prefSave(PREF.landscape, landscapeOn)
  panels.setLandscape(landscapeOn)
  fit()
  if (app.director?.follow) app.refocus()
  if (!silent) panels.toast(landscapeOn ? '横屏：画面转了 90°，把手机横过来看' : '竖屏：画面转回来了', 1800)
}

/** 镜头「自动 / 手动」：底部按钮、设置里的行、C 键都是这一个入口 */
function toggleCam() {
  const on = !app.director.follow
  app.director.setFollow(on)
  if (on) app.refocus()
  panels.setCam(app.director.follow)
  panels.setSettingsCam(app.director.follow)
}

// ---------- 主循环 ----------
const clock = new THREE.Clock()
let frames = 0
let fpsT = 0

function loop() {
  const dt = Math.min(clock.getDelta(), 0.05)
  world.update(dt)
  app.director?.update(dt) // 自动镜头：先改目标，再让 orbit 插值过去
  // 用户拖了一下画面 → director 会把 follow 关掉，这里把按钮文字同步过来
  if (app.director) panels.setCam(app.director.follow)
  if (app.director) panels.setSettingsCam(app.director.follow)
  app.pieces?.update(dt)
  app.dice?.update(dt)
  world.render()
  frames++
  fpsT += dt
  if (fpsT > 0.5) {
    hud.fps.textContent = `${Math.round(frames / fpsT)} fps`
    frames = 0
    fpsT = 0
  }
  requestAnimationFrame(loop)
}
loop()

setSelected(null)

// 初始化：画质 + 设置行文字 + 横屏提示（手机上竖屏才提醒）
applyQuality(lowQuality, true)
panels.setSettingsCam(app.director.follow)
applyLandscape(landscapeOn, true)

// 自检结果打一到控制台，并暴露给自动化测试
const failed = checks.filter((c) => !c.ok)
console.log(`[board] 自检 ${checks.length - failed.length}/${checks.length} 通过`, failed)

window.__game = {
  ready: true,
  board,
  checks,
  world,
  canvas,
  THREE,
  Raycaster: THREE.Raycaster,
  setDebugPlayer: (p) => {
    debugPlayer = p
    world.setRelLayer(p)
  },
  stats: () => ({
    calls: world.renderer.info.render.calls,
    triangles: world.renderer.info.render.triangles,
    relLayer: world.relLayerPlayer,
  }),
  info: () => hud.info.textContent,
  // 3D 点 → 屏幕坐标（画布本地 → 视口；横屏开关时中间的 90° 旋转由 screen.js 处理）
  project: (x, y, z) => {
    const v = new THREE.Vector3(x, y, z).project(world.camera)
    const { w, h } = localSize()
    return localToPage(((v.x + 1) / 2) * w, (1 - (v.y + 1) / 2) * h)
  },
  screenOf: (i) => {
    const c = board.cells[i]
    const v = new THREE.Vector3(c.x, GEOM.cellHeight, c.z).project(world.camera)
    const { w, h } = localSize()
    return localToPage(((v.x + 1) / 2) * w, (1 - (v.y + 1) / 2) * h)
  },
}

// 对局接口（tools/play-check.mjs 用）
/** 上报一条启动信息：定位「点了没反应」时能直接看到浏览器/版本/关键能力 */
function reportBoot(ok, detail) {
  try {
    fetch('/__log', {
      method: 'POST',
      body: JSON.stringify({
        msg: ok ? 'boot-ok' : 'boot-fail',
        detail,
        ua: navigator.userAgent,
        href: location.href,
        importmap: !!(window.HTMLScriptElement && HTMLScriptElement.supports && HTMLScriptElement.supports('importmap')),
        webgl: (() => {
          try {
            return !!document.createElement('canvas').getContext('webgl2') || !!document.createElement('canvas').getContext('webgl')
          } catch {
            return false
          }
        })(),
      }),
    }).catch(() => {})
  } catch {}
}

reportBoot(true, { ready: true })

window.__flight = {
  app,
  panels,
  sfx,
  mode: MODE,
  // ---- 房间（M4.1，本地假数据；自检用）----
  room: () => room,
  get me() {
    return ME
  },
  actAs,
  roomUI,
  setRoom: (next) => {
    room = next
    syncRoom()
  },
  addFake,
  takeSeat: (seat) => {
    const r = takeSeat(room, ME, seat)
    if (!r.error) {
      room = r.room
      syncRoom()
    }
    return r.error ?? null
  },
  leaveSeat: () => {
    const r = leaveSeat(room, ME.userId)
    if (!r.error) {
      room = r.room
      syncRoom()
    }
    return r.error ?? null
  },
  setReady: (v) => {
    const r = setReady(room, ME.userId, v)
    if (!r.error) {
      room = r.room
      syncRoom()
    }
    return r.error ?? null
  },
  startRoom: () => startRoomGame(),
  showHomeScreen,
  // ---- 联机（M4.4）：自检用 ----
  net: () => net,
  netStatus: () => net?.status ?? 'idle',
  roomId: () => ROOM_ID,
  send: (msg) => net?.send(msg),
  start: (o) => app.start(o ?? panels.choice),
  roll: () => app.roll(),
  pick: (id) => app.pick(id),
  auto: () => app.auto(),
  autoPlay: (n) => app.autoPlay(n),
  setFast: (v) => app.setFast(v),
  state: () => {
    const g = app.game
    if (!g) return null
    return {
      phase: g.phase,
      turn: g.turn,
      dice: g.dice,
      over: g.over,
      ranking: [...g.ranking],
      busy: app.busy,
      pending: g.pending.map((m) => m.pieceId),
      players: g.players.map((p) => ({
        name: p.name,
        rank: p.rank,
        pieces: p.pieces.map((pc) => pc.rel),
      })),
      stats: { ...g.stats },
    }
  },
  pieceSize: (pieceId) => {
    const v = app.pieces?.views.get(pieceId)
    if (!v) return null
    const base = v.mesh.position.clone()
    const top = base.clone()
    top.y += 0.78 * v.mesh.scale.x
    const { h } = localSize()
    const proj = (p) => {
      const q = p.project(world.camera)
      return (1 - (q.y + 1) / 2) * h
    }
    return { height: Math.abs(proj(base) - proj(top)) }
  },
  pieceScreen: (pieceId) => {
    const v = app.pieces?.views.get(pieceId)
    if (!v) return null
    const p = v.mesh.position.clone()
    p.y += 0.45
    const ndcPos = p.project(world.camera)
    const { w, h } = localSize()
    return localToPage(((ndcPos.x + 1) / 2) * w, (1 - (ndcPos.y + 1) / 2) * h)
  },
}

/**
 * 调试：网址加 `?demo=sudden` 会直接摆好「终极之战」的局面
 * （每队 2 枚、1 枚已到家、最后一枚停在冲刺道），用来看提示气泡从上方飞到左上角那一下。
 */
if (new URLSearchParams(location.search).get('demo') === 'sudden') {
  setTimeout(() => {
    app.start({ ...panels.choice, piecesPerPlayer: 2 })
    const g = app.game
    const lanes = [53, 54, 55, 52] // 红 / 黄 / 蓝 / 绿 各自冲刺道上的位置
    g.players.forEach((p, i) => {
      p.pieces[0].rel = 56 // 到家
      p.pieces[0].homeSlot = 0
      p.pieces[1].rel = lanes[i]
    })
    g.turn = 0
    g.phase = 'ROLL'
    g.dice = null
    g.pending = []
    app.pieces.sync()
    app.refresh()
  }, 700)
}

/**
 * 调试：网址加 `?demo=capture` 会直接摆一个「红踩黄」的局面并演一次踩子特效。
 * 只是给人肉眼验收方便（正常玩不会触发；玩到踩子要等对手正好站在你落点上）。
 */
if (new URLSearchParams(location.search).get('demo') === 'capture') {
  setTimeout(async () => {
    const eng = await import('./core/engine.js')
    const bd = await import('./core/board.js')
    app.start(panels.choice)
    const g = app.game
    const abs = eng.ringIndexOf(0, 9) // 红队 rel 9 落在哪个绝对格
    g.players[0].pieces[0].rel = 7 // 红队：rel 7
    g.players[1].pieces[0].rel = bd.relOfCell(1, abs) // 黄队：站在红队 rel 9 那格上
    g.turn = 0
    g.phase = 'ROLL'
    eng.applyRoll(g, 2) // 掷 2 → 正好踩掉
    app.pieces.sync()
    panels.setDice(2)
    setTimeout(() => app.pick('0-0'), 600)
  }, 700)
}

// 供 tools/visual-check.mjs 使用的纯数据接口
window.__relIndex = (p, rel) => ringIndexFor(p, rel)
window.__light = (i) => {
  const n = COLORS[i].light
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
window.__colors = () =>
  COLORS.map((c) => ({ name: c.name, hex: c.hex, rgb: [(c.hex >> 16) & 255, (c.hex >> 8) & 255, c.hex & 255] }))
