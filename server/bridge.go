package main

// 与聊天室的对接（M4.3b）。照抄 towerGame/server 的做法，只换成飞行棋的语义。
//
// 三块：
//  1) 桥接通道（nichijouSDK.Bridge）：上报「谁在什么状态」+ 房间卡片文案；接收公屏聊天、
//     用户离开房间、房间被关闭这三种事件。
//  2) 身份：/ws?token=<JWT> 验签（hub.identify 已有）；/api/me 用同一张令牌换「我是谁」。
//  3) 头像：JWT 里的 Avatar 是图片地址，页面不直接引用（跨域会污染 canvas），
//     改成走 /api/avatar 代理，只放行房间内成员用过的头像主机。

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/BlackCarDriver/nichijouSDK"
)

// ---------------------------------------------------------------------------
// 状态计算（给桥接上报用）
// ---------------------------------------------------------------------------

// StateOf 某个人当前在聊天室里该显示成什么状态：
//
//	playing     对局中（在座位上）
//	waiting     在座位上，等开局
//	spectating  观战席
func (r *Room) StateOf(userID string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.stateOfLocked(userID)
}

func (r *Room) stateOfLocked(userID string) string {
	seat := r.seatIndexOfLocked(userID)
	if seat < 0 {
		return "spectating"
	}
	if r.phase == PhasePlaying {
		return "playing"
	}
	return "waiting"
}

// AllStates 全量状态快照（桥接每次上报都要一份完整的）
func (r *Room) AllStates() map[string]string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]string, len(r.members))
	for id := range r.members {
		out[id] = r.stateOfLocked(id)
	}
	return out
}

// RoomLP 房间卡片副文案（聊天室限制 24 字符 / 64 字节，这里都很短）
func (r *Room) RoomLP() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return "房间已关闭"
	}
	switch r.phase {
	case PhasePlaying:
		return "对局中-飞行棋"
	case PhaseOver:
		return "结算中-飞行棋"
	}
	seated, ready := 0, 0
	for i := 0; i < SeatCount; i++ {
		if r.seats[i].Member != nil {
			seated++
			if r.seats[i].Ready {
				ready++
			}
		}
	}
	if seated >= 2 && ready == seated {
		return "等待开始"
	}
	if seated > 0 {
		return "等待对手"
	}
	return "等待加入"
}

// KickUser 聊天室通知「这个人已经离开房间」：立刻清掉，不等 30 秒宽限
func (r *Room) KickUser(userID string) {
	r.mu.Lock()
	m := r.members[userID]
	if m == nil {
		r.mu.Unlock()
		return
	}
	conn := m.conn
	r.dropMemberLocked(m)
	r.mu.Unlock()
	if conn != nil {
		conn.close()
	}
	log.Printf("[bridge] %s 离开聊天室，已清出房间", m.Nick)
}

// CloseRoom 房间被聊天室关闭：停止接纳新连接，把在打的对局判无效
func (r *Room) CloseRoom() {
	r.mu.Lock()
	r.closed = true
	r.phase = PhaseIdle
	r.state = nil
	r.seatOrder = nil
	r.turnAt = -1
	r.deadline = time.Time{}
	var conns []*Conn
	for _, m := range r.members {
		if m.conn != nil {
			conns = append(conns, m.conn)
		}
	}
	r.mu.Unlock()
	for _, c := range conns {
		c.push(OutMsg{Type: "error", Code: "room-closed", Message: "房间已关闭"})
		c.close()
	}
	log.Printf("[bridge] 房间已关闭，停止接纳新连接")
}

// BroadcastChat 聊天室里的公屏消息转发给房间里的所有人
func (r *Room) BroadcastChat(nick, text string, ts int64) {
	if ts <= 0 {
		ts = time.Now().Unix()
	}
	r.mu.Lock()
	conns := make([]*Conn, 0, len(r.members))
	for _, m := range r.members {
		if m.conn != nil {
			conns = append(conns, m.conn)
		}
	}
	r.mu.Unlock()
	for _, c := range conns {
		c.push(OutMsg{Type: "chat", From: nick, Text: text, At: ts})
	}
}

// AvatarHosts 房间内成员用过的头像主机（/api/avatar 的白名单）
func (r *Room) AvatarHosts() map[string]bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string]bool{}
	for _, m := range r.members {
		if h := hostOfURL(m.Avatar); h != "" {
			out[h] = true
		}
	}
	return out
}

func hostOfURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

// ---------------------------------------------------------------------------
// 桥接：把上面这些接到 nichijouSDK
// ---------------------------------------------------------------------------

// bridgeReady 四个必填项齐了才连桥接
func (c *Config) bridgeReady() bool {
	return !c.NoBridge && c.PublicKey != nil && c.RoomID > 0 && c.IntegrationID != "" && c.BridgeSecret != ""
}

func (c *Config) missingBridgeFields() []string {
	var out []string
	if c.NoBridge {
		return append(out, "-no-bridge 已指定")
	}
	if c.PublicKey == nil {
		out = append(out, "验签公钥")
	}
	if c.RoomID <= 0 {
		out = append(out, "房间号 roomId")
	}
	if c.IntegrationID == "" {
		out = append(out, "接入方 integrationId")
	}
	if c.BridgeSecret == "" {
		out = append(out, "桥接密钥 bridgeSecret")
	}
	return out
}

// chatroomWSBase 把 http(s) 基地址换成 ws(s)（SDK 自己也会做一次，这里提前算好方便打日志）
func chatroomWSBase(base string) string {
	b := strings.TrimRight(strings.TrimSpace(base), "/")
	switch {
	case strings.HasPrefix(b, "https://"):
		return "wss://" + strings.TrimPrefix(b, "https://")
	case strings.HasPrefix(b, "http://"):
		return "ws://" + strings.TrimPrefix(b, "http://")
	}
	return b
}

// startBridge 起桥接通道（连不上就退避重连，SDK 内部处理）
func startBridge(cfg *Config, room *Room) *nichijouSDK.Bridge {
	b := nichijouSDK.NewBridge(nichijouSDK.Config{
		ChatroomWSBase: chatroomWSBase(cfg.Chatroom),
		RoomID:         cfg.RoomID,
		IntegrationID:  cfg.IntegrationID,
		BridgeSecret:   cfg.BridgeSecret,
		SecretVersion:  int64(cfg.SecretVersion),
		InstanceID:     cfg.InstanceID,
		PublicKey:      cfg.PublicKey,
	}, nichijouSDK.Hooks{
		States: func() map[string]nichijouSDK.State {
			out := map[string]nichijouSDK.State{}
			for id, st := range room.AllStates() {
				out[id] = nichijouSDK.State{State: st}
			}
			return out
		},
		RoomLP:       room.RoomLP,
		OnUserLeave:  room.KickUser,
		OnChat:       room.BroadcastChat,
		OnRoomClosed: room.CloseRoom,
	})
	go b.Run()
	log.Printf("[bridge] 已连接聊天室通道 %s（房间 %d · 接入方 %s · 密钥版本 %d · 实例 %s）",
		chatroomWSBase(cfg.Chatroom), cfg.RoomID, cfg.IntegrationID, cfg.SecretVersion, cfg.InstanceID)
	return b
}

// ---------------------------------------------------------------------------
// HTTP：/api/me 与 /api/avatar
// ---------------------------------------------------------------------------

// handleMe 用同一张 JWT 换「我是谁」（页面加载时显示真实昵称/头像用，不建游戏连接）
func (h *Hub) handleMe(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if h.cfg.PublicKey == nil {
		// 本地 dev 模式：告诉前端「没有真身份，照常用 ?dev=」而不是报错
		_ = json.NewEncoder(w).Encode(map[string]any{"devMode": true})
		return
	}
	token := strings.TrimSpace(r.URL.Query().Get("token"))
	if token == "" {
		http.Error(w, "missing token", http.StatusUnauthorized)
		return
	}
	claims, err := nichijouSDK.VerifyJWT(token, h.cfg.PublicKey, h.cfg.IntegrationID, h.cfg.RoomID)
	if err != nil {
		http.Error(w, "invalid token", http.StatusUnauthorized)
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{
		"devMode": false,
		"nick":    claims.Sub,
		"avatar":  claims.Avatar,
		"frame":   claims.Frame,
		"roleId":  claims.RoleID,
		// 头像走代理：跨域图片进 <canvas> 会污染画布（3D 里要画到纹理上）
		"avatarUrl": "/api/avatar?token=" + url.QueryEscape(token) + "&url=" + url.QueryEscape(claims.Avatar),
	})
}

// 头像代理缓存：同一个地址 1 小时内不重复下载
type avatarEntry struct {
	data []byte
	ct   string
	at   time.Time
}

var (
	avatarMu      sync.Mutex
	avatarCache   = map[string]avatarEntry{}
	avatarHTTP    = &http.Client{Timeout: 6 * time.Second}
	avatarMaxByte = int64(512 * 1024)
)

// handleAvatar 代理头像图片。
//
// 为什么不直接 <img src="https://…">：
//   - 跨域图片读不到像素，3D 里要把它画到棋子/座位卡的纹理上就会被拦截
//   - 头像服务器不一定给 CORS 头
//   - 本地联调时头像是 http:// 地址，https 页面会被混合内容拦
//
// 安全：只代理**当前 JWT 里**的头像，或者**房间内某位成员用过的头像主机**，
// 不接受任意 URL；只放行 image/*；上限 512KB。
func (h *Hub) handleAvatar(w http.ResponseWriter, r *http.Request) {
	if h.cfg.PublicKey == nil {
		http.NotFound(w, r)
		return
	}
	token := strings.TrimSpace(r.URL.Query().Get("token"))
	if token == "" {
		http.Error(w, "missing token", http.StatusUnauthorized)
		return
	}
	claims, err := nichijouSDK.VerifyJWT(token, h.cfg.PublicKey, h.cfg.IntegrationID, h.cfg.RoomID)
	if err != nil {
		http.Error(w, "invalid token", http.StatusUnauthorized)
		return
	}
	target := strings.TrimSpace(claims.Avatar)
	if want := strings.TrimSpace(r.URL.Query().Get("url")); want != "" && want != target {
		// 页面上要显示**别人**的头像 → 只放行房间成员用过的主机
		host := hostOfURL(want)
		if host == "" || !h.room.AvatarHosts()[host] {
			log.Printf("[avatar] 不在白名单：%s", want)
			http.NotFound(w, r)
			return
		}
		target = want
	}
	if hostOfURL(target) == "" {
		http.NotFound(w, r)
		return
	}

	avatarMu.Lock()
	entry, ok := avatarCache[target]
	avatarMu.Unlock()
	if ok && time.Since(entry.at) < time.Hour {
		writeAvatar(w, entry)
		return
	}

	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	resp, err := avatarHTTP.Do(req)
	if err != nil {
		log.Printf("[avatar] 下载失败 %s: %v", target, err)
		http.NotFound(w, r)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		http.NotFound(w, r)
		return
	}
	ct := resp.Header.Get("Content-Type")
	if !strings.HasPrefix(ct, "image/") {
		log.Printf("[avatar] 不是图片 %s: %s", target, ct)
		http.NotFound(w, r)
		return
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, avatarMaxByte+1))
	if err != nil || len(data) == 0 || int64(len(data)) > avatarMaxByte {
		http.NotFound(w, r)
		return
	}
	entry = avatarEntry{data: data, ct: ct, at: time.Now()}
	avatarMu.Lock()
	if len(avatarCache) > 256 {
		avatarCache = map[string]avatarEntry{}
	}
	avatarCache[target] = entry
	avatarMu.Unlock()
	writeAvatar(w, entry)
}

func writeAvatar(w http.ResponseWriter, e avatarEntry) {
	w.Header().Set("Content-Type", e.ct)
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_, _ = w.Write(e.data)
}
