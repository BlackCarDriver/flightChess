/**
 * 头像显示（M4.3b）：聊天室给的 avatar 是**图片地址**，本地单机/预览是 emoji。
 *
 * 为什么图片要走自己的 /api/avatar 代理，而不是直接 <img src="https://…">：
 *   - 跨域图片进 3D 纹理 / canvas 会污染画布，读不到像素（自检的取色断言会全废）
 *   - 头像服务器不一定给 CORS 头
 *   - 本地联调时头像是 http:// 地址，https 页面会被混合内容拦掉
 */

let TOKEN = ''

/** 联机时把 JWT 存这儿，拼代理地址要用 */
export function setAvatarToken(token) {
  TOKEN = String(token || '')
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
}

const isURL = (s) => /^https?:\/\//i.test(String(s || ''))

/** 头像代理地址（同一个 token + url 回去，服务端会校验白名单） */
export function avatarSrc(a) {
  const s = String(a || '')
  if (!isURL(s)) return ''
  const q = new URLSearchParams({ url: s })
  if (TOKEN) q.set('token', TOKEN)
  return `/api/avatar?${q.toString()}`
}

/** 头像 HTML：真头像 → <img>，假头像 → emoji 文本 */
export function avatarHTML(a, cls = '') {
  const src = avatarSrc(a)
  const c = cls ? ` class="${cls}"` : ''
  if (src) return `<img${c} src="${esc(src)}" alt="" draggable="false">`
  return esc(String(a || '🙂'))
}

/** 是不是真头像（座位卡要换一圈「图片版」样式） */
export function isRealAvatar(a) {
  return isURL(a)
}
