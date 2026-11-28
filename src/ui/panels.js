/**
 * HUD 面板（纯 DOM，不碰 three.js）
 * 开局设置 / 对局面板 / 记分条 / 提示气泡 / 结算页
 */
import { COLORS, etaFor } from '../config.js'
import { avatarOf, fmtDuration, RANK_ICON, slotProfile } from '../core/leaderboard.js'
import { avatarHTML } from './avatar.js'

const $ = (id) => document.getElementById(id)
const hex = (n) => '#' + n.toString(16).padStart(6, '0')

export function createPanels(handlers = {}) {
  let suddenTimer = 0
  let suddenSettleTimer = 0

  /**
   * R14 气泡最终要停的地方：左上角「掷骰子面板」（#turn-panel）正下方 10px。
   * 横屏时 body 上有 transform，getBoundingClientRect 给的是「转过之后」的屏幕坐标，
   * 而 fixed 元素是相对 body 定位的 → 那种情况改用 offsetLeft/offsetTop 累加。
   */
  function suddenDockTarget() {
    const panel = document.getElementById('turn-panel')
    if (!panel) return { left: 12, top: 124 }
    if (document.body.classList.contains('landscape')) {
      let left = 0
      let top = 0
      let cur = panel
      while (cur && cur !== document.body) {
        left += cur.offsetLeft
        top += cur.offsetTop
        cur = cur.offsetParent
      }
      return { left: Math.round(left), top: Math.round(top + panel.offsetHeight + 10) }
    }
    const r = panel.getBoundingClientRect()
    if (!r.height) return { left: 12, top: 124 }
    return { left: Math.round(r.left), top: Math.round(r.bottom + 10) }
  }
  /**
   * 真正把气泡贴到面板下方。
   * ⚠️ 位置必须在这一刻（飞之前 / 飞的时候）**重新量一次**：
   * 触发后这 1.6 秒里记分条卡片数、面板宽度都可能有变化，提前 1.6 秒算出来的 left 会差几像素。
   */
  let suddenDocked = false
  function dockSuddenTip() {
    const tip = el.sudden
    if (!tip || tip.classList.contains('hidden')) return
    const at = suddenDockTarget()
    tip.style.left = at.left + 'px'
    tip.style.top = at.top + 'px'
    tip.style.transform = 'none'
  }

  // 窗口尺寸变了（转手机 / 横竖屏 / 拖动窗口）→ 已经停好的气泡跟着重新贴一次
  addEventListener('resize', () => {
    if (suddenDocked) dockSuddenTip()
  })

  const el = {
    setup: $('setup'),
    turn: $('turn-panel'),
    teams: $('team-panel'),
    teamList: $('team-list'),
    turnNet: $('turn-net'),
    tools: $('tool-panel'),
    segPlayers: $('seg-players'),
    segPieces: $('seg-pieces'),
    segPawn: $('seg-pawn'),
    eta: $('eta'),
    start: $('btn-start'),
    dot: $('turn-dot'),
    turnName: $('turn-name'),
    turnRank: $('turn-rank'),
    dice: $('dice'),
    roll: $('btn-roll'),
    auto: $('btn-auto'),
    cam: $('btn-cam'),
    sound: $('btn-sound'),
    restart: $('btn-restart'),
    home: $('btn-home'),
    info: $('info'),
    toast: $('toast'),
    sudden: $('sudden-tip'),
    result: $('result'),
    resultList: $('result-list'),
    resultMeta: $('result-meta'),
    again: $('btn-again'),
    resultHome: $('btn-result-home'),
    // A4 本地排行榜
    btnBoard: $('btn-board'),
    board: $('board'),
    boardList: $('board-list'),
    boardClose: $('board-close'),
    // M2.7 设置
    settings: $('settings'),
    btnSettings: $('btn-settings'),
    setClose: $('set-close'),
    setSound: $('set-sound'),
    setQuality: $('set-quality'),
    setCam: $('set-cam'),
    setLandscape: $('set-landscape'),
    setQuit: $('set-quit'),
  }

  // 默认 = 最经典的飞行棋玩法：4 人 / 每人 4 枚 / 小人物造型
  // （联机后由房主在房间里改，这里只是单机热座的默认值）
  const choice = { playerCount: 4, piecesPerPlayer: 4, pawnStyle: 'classic' }
  let cam = true // 镜头处于自动（和 director.follow 保持同步，见 main.js 的主循环）

  // ---- 联机的「该谁动 + 托管倒计时」（单机模式一律不显示）----
  let turnOpts = { mine: false, net: false, spec: false }
  let turnLeft = 0
  let turnTimer = null
  function clearTimer() {
    if (turnTimer) clearInterval(turnTimer)
    turnTimer = null
  }
  function stopCountdown() {
    clearTimer()
    turnLeft = 0
  }
  function renderTurnNet() {
    if (!el.turnNet) return
    if (!turnOpts.net) {
      el.turnNet.textContent = ''
      el.turnNet.className = 'turn-net'
      return
    }
    // 观战席：没上座也看不到「该你动」，直接写清楚自己在观战
    if (turnOpts.spec) {
      el.turnNet.textContent = '观战中'
      el.turnNet.className = 'turn-net'
      return
    }
    const who = turnOpts.mine ? '轮到你' : '等对方'
    el.turnNet.textContent = turnLeft > 0 ? `${who} · ${turnLeft} 秒` : who
    el.turnNet.className = 'turn-net' + (turnOpts.mine ? ' mine' : '') + (turnLeft > 0 && turnLeft <= 5 ? ' hurry' : '')
  }

  /** coerce：把 data-v 转成需要类型（人数/枚数用 Number，棋子主题用字符串） */
  function bindSeg(container, key, onChange, coerce = Number) {
    if (!container) return
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-v]')
      if (!btn) return
      choice[key] = coerce(btn.dataset.v)
      for (const b of container.querySelectorAll('button')) b.classList.toggle('on', b === btn)
      renderEta() // 人数 / 枚数变了就重算「这一局大概多久」
      onChange?.(choice)
    })
  }
  /**
   * 开局时长提示（M3-D）：按「人数 × 枚数」查 ETA_MINUTES，只说「这一局大约 N 分钟」。
   * 不给「正合适 / 偏长 / 偏短」的评判，也不变色 —— 就一句客观预估。
   */
  function renderEta() {
    if (!el.eta) return
    const min = etaFor(choice.playerCount, choice.piecesPerPlayer)
    el.eta.textContent = min ? `⏱ 这一局大约 ${Math.round(min)} 分钟` : ''
  }

  bindSeg(el.segPlayers, 'playerCount', handlers.onChoiceChange)
  bindSeg(el.segPieces, 'piecesPerPlayer', handlers.onChoiceChange)
  bindSeg(el.segPawn, 'pawnStyle', handlers.onChoiceChange, (v) => v)
  renderEta()

  el.start.addEventListener('click', () => handlers.onStart?.({ ...choice }))
  el.roll.addEventListener('click', () => handlers.onRoll?.())
  el.auto.addEventListener('click', () => handlers.onAuto?.())
  el.cam.addEventListener('click', () => handlers.onCam?.())
  el.restart.addEventListener('click', () => handlers.onRestart?.())
  el.home.addEventListener('click', () => handlers.onHome?.())
  // 音效开关有两处（底部工具条 + 设置面板），文字和状态要一起变（M4.1 起两处并存同步）
  el.setSound?.addEventListener('click', () => handlers.onSoundToggle?.())
  el.sound?.addEventListener('click', () => handlers.onSoundToggle?.())
  // ---- 设置弹层（M2.7）：音效 / 低画质 / 自动镜头 / 横屏提示 ----
  el.btnSettings?.addEventListener('click', () => {
    const open = el.settings.classList.contains('hidden')
    open ? el.settings.classList.remove('hidden') : el.settings.classList.add('hidden')
  })
  el.setClose?.addEventListener('click', () => el.settings.classList.add('hidden'))
  // 点遮罩空白处也能关
  el.settings?.addEventListener('click', (e) => {
    if (e.target === el.settings) el.settings.classList.add('hidden')
  })
  el.setQuality?.addEventListener('click', () => handlers.onQualityToggle?.())
  el.setCam?.addEventListener('click', () => handlers.onCamToggle?.())
  el.setLandscape?.addEventListener('click', () => handlers.onLandscapeToggle?.())
  // 联机房间里才有：只有房主看得见（等于「结束这一局并回房间」）
  el.setQuit?.addEventListener('click', () => {
    el.settings?.classList.add('hidden')
    handlers.onQuitRoom?.()
  })

  el.again.addEventListener('click', () => {
    el.result.classList.add('hidden')
    // 注意：结算页在这里已经关掉了，onRestart 里不能再用 resultOpen() 判断来源
    handlers.onRestart?.(true)
  })
  el.resultHome?.addEventListener('click', () => {
    el.result.classList.add('hidden')
    handlers.onHome?.()
  })

  // ---- 排行榜弹层（A4）：点开时由 main.js 负责填数据 ----
  const openBoard = () => {
    el.board.classList.remove('hidden')
    handlers.onBoardOpen?.()
  }
  const closeBoard = () => el.board.classList.add('hidden')
  el.btnBoard?.addEventListener('click', openBoard)
  el.boardClose?.addEventListener('click', closeBoard)
  el.board?.addEventListener('click', (e) => {
    if (e.target === el.board) closeBoard()
  })
  // 点某一行 → 展开这一位的完整名次分布（手机上主行只显示 🥇 数）
  el.boardList?.addEventListener('click', (e) => {
    const row = e.target.closest('.bd-item')
    if (!row) return
    row.classList.toggle('open')
  })

  let toastTimer = 0
  let toastToken = 0

  // 每队信息条的缓存：状态没变就不重画（重画会让 on/off 的过渡动画每次都重播）
  let teamsKey = ''

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

  return {
    choice,
    showSetup() {
      el.setup.classList.remove('hidden')
      el.turn.classList.add('hidden')
      el.teams?.classList.add('hidden')
      el.tools.classList.add('hidden')
    },
    showTurn() {
      el.setup.classList.add('hidden')
      el.turn.classList.remove('hidden')
      el.teams?.classList.remove('hidden')
      el.tools.classList.remove('hidden')
    },
    hideAll() {
      el.setup.classList.add('hidden')
      el.turn.classList.add('hidden')
      el.teams?.classList.add('hidden')
      el.tools.classList.add('hidden')
    },
    hideTeams() {
      el.teams?.classList.add('hidden')
      teamsKey = ''
    },
    /**
     * 每队一条：色条 + 头像 + 用户名 + 进度（到家几枚 / 共几枚）。
     * @param {Array} teams  [{ colorIndex, name, avatar, done, total, rank }]
     * @param {number} turn  现在轮到第几个（players 下标）；-1 / null = 不点亮
     */
    setTeams(teams = [], turn = null) {
      if (!el.teamList) return
      const key = JSON.stringify([turn, teams])
      if (key === teamsKey) return
      teamsKey = key
      el.teamList.innerHTML = teams
        .map((t, i) => {
          const col = COLORS[t.colorIndex] ?? COLORS[0]
          const on = i === turn
          // 进度小圆点：● = 到家，○ = 还没到。竖排时看得见，手机横排时隐藏
          const dots = Array.from({ length: t.total }, (_, k) => `<i class="${k < t.done ? 'on' : ''}"></i>`).join('')
          return `<div class="team-row${on ? ' on' : ''}" data-team="${i}" style="--tc:${hex(col.hex)};--tcl:${hex(col.light)}">
            <span class="team-bar"><u>${col.symbol}</u></span>
            <span class="team-face">${avatarHTML(t.avatar)}</span>
            <b class="team-name">${esc(t.name)}</b>
            <span class="team-prog">${t.done}/${t.total}</span>
            <span class="team-dots">${dots}</span>
            ${t.rank ? `<span class="team-rank">${RANK_ICON[t.rank - 1] ?? `第${t.rank}`}</span>` : ''}
          </div>`
        })
        .join('')
      el.teams.classList.remove('hidden')
    },
    /** opts.mine = 是不是轮到我（联机时用）；opts.net = 是否联机模式 */
    setTurn(player, opts = {}) {
      const col = COLORS[player.colorIndex]
      el.dot.style.background = hex(col.hex)
      el.dot.style.boxShadow = `0 0 0 3px ${hex(col.hex)}38`
      el.turnName.textContent = player.name
      el.turnName.style.color = hex(col.hex)
      el.turnRank.textContent = player.rank ? `第 ${player.rank} 名` : ''
      // 联机时把「该谁动」说清楚：轮到你 / 等别人（后面跟托管倒计时）
      turnOpts = { mine: !!opts.mine, net: !!opts.net, spec: !!opts.spec }
      if (!turnOpts.net) stopCountdown()
      renderTurnNet()
    },
    /** 服务端给的托管倒计时（秒）。本地每秒递减，下一次 game 消息再对齐 */
    setCountdown(sec) {
      const n = Number(sec) || 0
      clearTimer()
      turnLeft = 0
      // 不在这里判断「是不是联机」：第一条 game 消息进来时 setTurn 还没跑过，
      // 那时按 turnOpts.net 丢数会导致第一帧没有秒数（用户看到的就是「轮到你」光秃秃）
      if (n <= 0) {
        renderTurnNet()
        return
      }
      turnLeft = n
      renderTurnNet()
      turnTimer = setInterval(() => {
        turnLeft = Math.max(0, turnLeft - 1)
        renderTurnNet()
        if (turnLeft === 0) clearTimer()
      }, 1000)
    },
    setDice(n, rolling = false) {
      el.dice.textContent = n === null || n === undefined ? '–' : String(n)
      el.dice.classList.toggle('rolling', rolling)
    },
    setRollEnabled(on, label = '掷骰子') {
      el.roll.disabled = !on
      el.roll.textContent = label
    },
    setAutoEnabled(on) {
      el.auto.disabled = !on
    },
    /** 镜头状态：自动（跟着剧情走）/ 手动（用户自己拖） */
    setCam(on) {
      if (cam === !!on) return
      cam = !!on
      el.cam.textContent = cam ? '镜头 自动' : '镜头 手动'
      el.cam.classList.toggle('on', cam)
    },
    camOn() {
      return cam
    },
    /** 音效按钮：开着是「音效 开」+ 高亮，关掉是「音效 关」+ 变灰（工具条 + 设置面板一起同步） */
    setSound(on) {
      // 设置弹层里那一行只换右边的开关文字，左边的标题不跟着变
      if (el.setSound) {
        el.setSound.querySelector('b').textContent = on ? '开' : '关'
        el.setSound.classList.toggle('on', !!on)
      }
      if (el.sound) {
        el.sound.textContent = on ? '音效 开' : '音效 关'
        el.sound.classList.toggle('on', !!on)
      }
    },
    /** 联机房间里：只有房主能看到设置里的「退出房间」 */
    setQuitVisible(on) {
      el.setQuit?.classList.toggle('hidden', !on)
    },
    /** 从别处（房间页的「设置」）打开设置弹层 */
    showSettings() {
      el.settings?.classList.remove('hidden')
    },
    /** 低画质 / 横屏提示 / 自动镜头：设置行右侧的「开 / 关」+ 高亮 */
    setQuality(on) {
      const b = el.setQuality?.querySelector('b')
      if (b) b.textContent = on ? '开' : '关'
      el.setQuality?.classList.toggle('on', !!on)
    },
    /** 横屏开关：开 = 画面整体转 90°（手机竖着拿也看到横屏布局） */
    setLandscape(on) {
      const b = el.setLandscape?.querySelector('b')
      if (b) b.textContent = on ? '开' : '关'
      el.setLandscape?.classList.toggle('on', !!on)
    },
    /** 设置弹层里的「自动镜头」行（和底部工具条的「镜头 自动/手动」按钮是同一件事） */
    setSettingsCam(on) {
      const b = el.setCam?.querySelector('b')
      if (b) b.textContent = on ? '开' : '关'
      el.setCam?.classList.toggle('on', !!on)
    },
    settingsOpen() {
      return !el.settings.classList.contains('hidden')
    },
    hideSettings() {
      el.settings?.classList.add('hidden')
    },
    toast(text, ms = 2000, bg = null) {
      toastToken++
      const my = toastToken
      // 用 innerHTML：文案里的队伍符号是 <span class="team-sym">（内部生成，不含用户输入）
      el.toast.innerHTML = text
      el.toast.style.background = bg || ''
      el.toast.classList.remove('hidden')
      clearTimeout(toastTimer)
      toastTimer = setTimeout(() => {
        if (my === toastToken) el.toast.classList.add('hidden')
      }, ms)
    },
    hideToast() {
      el.toast.classList.add('hidden')
    },
    /**
     * 结算页：奖牌 / 头像 / 队伍名 / 踩人次数 / 飞越次数（都是「这一队」的数据，不是全场总计）。
     * 榜上最多 3 行 —— 4 人局第 4 名不占榜（名次照常记进排行榜，只是不在这里列出来）。
     * extra.ms 是本局真实用时，放在表格下面一行小字。
     */
    /**
     * R14 终极之战气泡：先在「提示条」的位置（页面上方居中）出现，停 1.6 秒，
     * 再带动效飞到左上角掷骰子面板下方的空白处，一直挂到本局结束。
     * 目标位置用 #turn-panel 实测（手机上 / 横屏下都能贴住）。
     */
    showSuddenTip() {
      const tip = el.sudden
      if (!tip) return
      clearTimeout(suddenTimer)
      // 起点：和 toast 同一个位置（top 16% 居中）
      tip.classList.remove('hidden')
      tip.style.left = '50%'
      tip.style.top = '16%'
      tip.style.transform = 'translateX(-50%)'
      void tip.offsetWidth // 先让起点落定，后面才有过渡
      suddenTimer = setTimeout(() => {
        dockSuddenTip()
        suddenDocked = true
        // 面板宽度/位置可能还在变（记分条卡片刚换行），飞到位后再吸一次，避免差几像素
        suddenSettleTimer = setTimeout(dockSuddenTip, 520)
      }, 1600)
    },
    hideSuddenTip() {
      clearTimeout(suddenTimer)
      clearTimeout(suddenSettleTimer)
      suddenDocked = false
      if (!el.sudden) return
      el.sudden.classList.add('hidden')
      el.sudden.style.left = ''
      el.sudden.style.top = ''
      el.sudden.style.transform = ''
    },
    suddenTipOpen() {
      return !!el.sudden && !el.sudden.classList.contains('hidden')
    },
    showResult(game, extra = {}) {
      const top = game.ranking.slice(0, 3)
      el.resultList.innerHTML = top
        .map((pi, k) => {
          const p = game.players[pi]
          const col = hex(COLORS[p.colorIndex].hex)
          const av = avatarOf(slotProfile(p.colorIndex))
          const avHtml =
            av.kind === 'img'
              ? `<img class="rs-av" src="${av.src}" alt="">`
              : `<span class="rs-av">${av.text}</span>`
          return `<div class="rs-row">
            <span class="rs-medal">${RANK_ICON[k] ?? ''}</span>
            ${avHtml}
            <b class="rs-name" style="color:${col}">${p.name}</b>
            <span class="rs-num">${p.counters?.captures ?? 0}<u>踩</u></span>
            <span class="rs-num">${p.counters?.flyovers ?? 0}<u>飞</u></span>
          </div>`
        })
        .join('')
      el.resultMeta.textContent = `用时 ${fmtDuration(extra.ms)}`
      el.result.classList.remove('hidden')
    },
    hideResult() {
      el.result.classList.add('hidden')
    },
    resultOpen() {
      return !el.result.classList.contains('hidden')
    },

    /**
     * 排行榜：rows = leaderboard.ranked(board) 的结果（已排序）。
     * 主行 = 头像 + 名字 + 三个分栏（🥇胜场/局数）；点一下展开完整名次分布。
     */
    showBoard(rows) {
      if (!el.boardList) return
      if (!rows.length) {
        el.boardList.innerHTML = '<li class="bd-empty">还没有记录，先玩一局吧 🎲</li>'
      } else {
        el.boardList.innerHTML = rows
          .map((row, k) => {
            const av = avatarOf(row)
            const head =
              av.kind === 'img'
                ? `<img class="bd-av" src="${av.src}" alt="">`
                : `<span class="bd-av">${av.text}</span>`
            const cells = row.cells
              .map(
                (c) =>
                  `<i><em>${c.count}人</em> ${c.games ? `🥇${c.wins}<u>/${c.games}局</u>` : '<s>无</s>'}</i>`,
              )
              .join('')
            // 详情：这一档人数下的总局数 + 各名次拿了几次（不算平均名次，用户觉得没意义）
            const detail = row.cells
              .map((c) => {
                if (!c.games) return `<i>${c.count}人局：还没玩过</i>`
                const dist = (c.dist ?? [])
                  .map((n, i) => (n ? `${RANK_ICON[i]}${n}` : ''))
                  .filter(Boolean)
                  .join(' ')
                return `<i>${c.count}人局：总局数 ${c.games} · ${dist}</i>`
              })
              .join('')
            return `<li class="bd-item${k === 0 ? ' top' : ''}">
              <button class="bd-row">
                <span class="bd-rank">${k + 1}</span>
                ${head}
                <span class="bd-name">${row.name}</span>
                <span class="bd-pts"><span class="bd-score"><b>${row.total.points}</b><u>分</u></span><em>场均 ${row.total.avg.toFixed(1)}</em></span>
                <span class="bd-cells">${cells}</span>
              </button>
              <div class="bd-detail">${detail}</div>
            </li>`
          })
          .join('')
      }
      el.board.classList.remove('hidden')
    },
    boardOpen() {
      return !el.board.classList.contains('hidden')
    },
    hideBoard() {
      el.board?.classList.add('hidden')
    },
  }
}
