/**
 * 房间页（联机 M4）：4 个座位（红黄蓝绿）+ 观战席 + 房主配置区。
 *
 * 只负责画 DOM 和把点击转成回调，房间状态本身在 src/core/seat.js（纯函数），
 * 这样 M4.3 接服务端时这一层几乎不用改 —— 把 onXxx 换成发消息即可。
 *
 * 座位卡颜色跟着队伍走；👑 永远在「座位顺序里第一个有人的座位」上（房主可推导，不单独存）。
 */
import { COLORS, etaFor } from '../config.js'
import { SEAT_NAMES, SEAT_COUNT, deriveHost, seated, seatOf, readyCount, canStart } from '../core/seat.js'
import { avatarHTML } from './avatar.js'

const $ = (id) => document.getElementById(id)
const hex = (n) => '#' + n.toString(16).padStart(6, '0')

export function createRoom(handlers = {}) {
  const root = $('room')
  let lastKey = ''

  function seatCard(room, me, i) {
    const s = room.seats[i]
    const col = COLORS[i]
    const crown = deriveHost(room) === i ? '<span class="seat-crown">👑</span>' : ''
    if (!s) {
      return `<div class="seat empty" data-act="take" data-seat="${i}" style="--c:${hex(col.hex)}">
        <div class="seat-top"><span class="seat-team">${SEAT_NAMES[i]}</span>${crown}</div>
        <div class="seat-face">＋</div>
        <div class="seat-name">空位</div>
        <div class="seat-state">点一下上座</div>
      </div>`
    }
    const mine = s.userId === me.userId
    return `<div class="seat${mine ? ' mine' : ''}" data-seat="${i}" style="--c:${hex(col.hex)}">
      <div class="seat-top"><span class="seat-team">${SEAT_NAMES[i]}</span>${crown}</div>
      <div class="seat-face">${avatarHTML(s.avatar, 'seat-face-img')}</div>
      <div class="seat-name">${esc(s.name)}${mine ? '<i class="seat-me">你</i>' : ''}</div>
      <div class="seat-state ${s.ready ? 'ok' : ''}">${s.ready ? '已准备 ✅' : '没准备'}</div>
      ${mine ? `<button class="seat-btn" data-act="leave" data-seat="${i}">下座</button>` : ''}
    </div>`
  }

  function footHtml(room, me) {
    const mine = seatOf(room, me.userId)
    const host = deriveHost(room)
    const n = seated(room).length
    const r = readyCount(room)
    const countLine = `<div class="room-count">${r} 人已准备 · 共 ${n} 人上座</div>`

    if (host === null) {
      return `<div class="room-guest">${countLine}<p class="room-hint">还没有人上座。点一个座位坐下，你就是房主 👑</p></div>`
    }
    if (mine === host) {
      const cfg = room.config
      const cfgReady = !!room.seats[host]?.ready
      const min = etaFor(n, cfg.piecesPerPlayer)
      const check = canStart(room)
      return `<div class="room-host">
        <div class="field"><span>每人几枚</span>
          <div class="seg" id="room-pieces">
            ${[2, 3, 4].map((v) => `<button data-v="${v}" class="${cfg.piecesPerPlayer === v ? 'on' : ''}">${v} 枚</button>`).join('')}
          </div>
        </div>
        <div class="field"><span>棋子主题</span>
          <div class="seg" id="room-pawn">
            <button data-v="animal" class="${cfg.pawnStyle === 'animal' ? 'on' : ''}">小动物</button>
            <button data-v="classic" class="${cfg.pawnStyle === 'classic' ? 'on' : ''}">小人物</button>
          </div>
        </div>
        <div class="eta" id="room-eta">${min ? `⏱ 这一局大约 ${Math.round(min)} 分钟` : ''}</div>
        ${countLine}
        <button class="primary big${cfgReady ? ' ghost' : ''}" id="room-ready">${cfgReady ? '取消准备' : '准备'}</button>
        <button class="primary big" id="room-start" ${check.ok ? '' : 'disabled'} title="${check.ok ? '' : esc(check.text)}">开始游戏</button>
        <div class="room-hint">${check.ok ? '座位都准备好了，点上面开始' : esc(check.text)}</div>
        ${handlers.preview ? '<button class="room-fake" id="room-fake">＋ 加个假人（预览用）</button>' : ''}
      </div>`
    }
    if (mine >= 0) {
      const ready = room.seats[mine].ready
      return `<div class="room-guest">
        ${countLine}
        <button class="primary big ${ready ? 'ghost' : ''}" id="room-ready">${ready ? '取消准备' : '准备'}</button>
        <p class="room-hint">👑 ${SEAT_NAMES[host]} 是房主，他点「开始游戏」后就开始</p>
      </div>`
    }
    return `<div class="room-guest">${countLine}<p class="room-hint">你在观战席。点一个空座位上座，就能一起玩</p></div>`
  }

  /** 测试用（仅 ?room=1 预览模式）：一行按钮，用来把「当前操控的人」切成某个假人 */
  function actasHtml(me) {
    const list = handlers.actas?.() || []
    if (!list.length) return ''
    return `<div class="room-actas">
      <b>测试：当前操控</b>
      <span class="room-actas-list">
        ${list
          .map(
            (a) =>
              `<button data-actas="${esc(a.userId)}" class="${a.userId === me.userId ? 'on' : ''}${a.seated ? '' : ' off'}">${avatarHTML(a.avatar, 'av-tiny')} ${esc(a.name)}${a.seated ? '' : ' ↑'}</button>`,
          )
          .join('')}
      </span>
    </div>`
  }

  function render(room, me) {
    const host = deriveHost(room)
    const spect = room.spectators.filter((s) => s.userId !== me.userId)
    const meSpect = seatOf(room, me.userId) < 0
    const seatsHtml = Array.from({ length: SEAT_COUNT }, (_, i) => seatCard(room, me, i)).join('')
    root.innerHTML = `<div class="room-card">
      <div class="room-hd">
        <b>房间 <span class="room-code">${esc(room.id || 'LOCAL')}</span></b>
        <div class="room-hd-r">
          ${handlers.preview ? '<span class="room-preview">预览</span>' : ''}
          <button class="room-set" id="room-settings" title="设置">设置</button>
        </div>
      </div>
      <div class="room-seats">${seatsHtml}</div>
      <div class="room-spect">
        <b>观战席</b>
        <span class="room-spect-list">
          ${meSpect ? '<i class="room-spect-me">你</i>' : ''}
          ${spect.map((s) => `<i title="${esc(s.name)}">${avatarHTML(s.avatar, 'av-tiny')} ${esc(s.name)}</i>`).join('')}
          ${!spect.length && !meSpect ? '<em>还没有人观战</em>' : ''}
        </span>
      </div>
      ${footHtml(room, me)}
      ${actasHtml(me)}
    </div>`
    bind(room, me)
  }

  function bind(room, me) {
    const host = deriveHost(room)
    // 座位卡：空位 → 上座
    root.querySelectorAll('.seat[data-act="take"]').forEach((elx) => {
      elx.addEventListener('click', () => handlers.onTake?.(Number(elx.dataset.seat)))
    })
    // 自己的座位 → 下座
    root.querySelectorAll('.seat-btn[data-act="leave"]').forEach((elx) => {
      elx.addEventListener('click', (e) => {
        e.stopPropagation()
        handlers.onLeave?.()
      })
    })
    $('room-settings')?.addEventListener('click', () => handlers.onSettings?.())
    const onSeg = (wrap, key, coerce) => {
      wrap?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-v]')
        if (!btn) return
        handlers.onConfig?.({ [key]: coerce(btn.dataset.v) })
      })
    }
    onSeg($('room-pieces'), 'piecesPerPlayer', Number)
    onSeg($('room-pawn'), 'pawnStyle', String)
    $('room-start')?.addEventListener('click', () => handlers.onStart?.())
    $('room-ready')?.addEventListener('click', () => {
      const mine = seatOf(room, me.userId)
      if (mine < 0) return
      handlers.onReady?.(!room.seats[mine].ready)
    })
    $('room-fake')?.addEventListener('click', () => handlers.onAddFake?.())
    // 测试用：切换当前操控的人（点一个没上座的假人会先把他放上第一个空位）
    root.querySelectorAll('.room-actas-list button[data-actas]').forEach((b) => {
      b.addEventListener('click', () => handlers.onActAs?.(b.dataset.actas))
    })
    void host
  }

  return {
    /** 显示房间页（room / me 都是本地的房间状态） */
    show(room, me) {
      lastKey = JSON.stringify(room) + me.userId
      root.classList.remove('hidden')
      document.body.classList.add('room-mode')
      render(room, me)
    },
    hide() {
      root.classList.add('hidden')
      document.body.classList.remove('room-mode')
    },
    open() {
      return !root.classList.contains('hidden')
    },
    /** 状态变了就重画（联机时由服务端消息驱动） */
    refresh(room, me) {
      if (root.classList.contains('hidden')) return
      const key = JSON.stringify(room) + me.userId
      if (key === lastKey) return
      lastKey = key
      render(room, me)
    },
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
}
