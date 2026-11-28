package main

import (
	"crypto/rand"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/BlackCarDriver/nichijouSDK"
	"github.com/gorilla/websocket"
)

const (
	writeWait  = 10 * time.Second
	pongWait   = 75 * time.Second
	pingPeriod = 30 * time.Second
	maxMsgSize = 16 * 1024
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	// 页面可能被聊天室以外壳 iframe 承载；身份由 JWT 保证，Origin 不参与鉴权
	CheckOrigin: func(r *http.Request) bool { return true },
}

// Conn 一条 WebSocket 连接。发送走带缓冲的队列，慢客户端只丢它自己的消息，不拖累整个房间。
type Conn struct {
	ws     *websocket.Conn
	send   chan []byte
	done   chan struct{}
	once   sync.Once
	member *Member
}

func newConn(ws *websocket.Conn) *Conn {
	return &Conn{ws: ws, send: make(chan []byte, 64), done: make(chan struct{})}
}

func (c *Conn) close() {
	c.once.Do(func() {
		close(c.done)
		_ = c.ws.Close()
	})
}

func (c *Conn) push(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	select {
	case <-c.done:
		return
	default:
	}
	select {
	case c.send <- b:
	case <-c.done:
	default: // 队列满：丢这一条（下一帧 game 快照会补上）
	}
}

func (c *Conn) writePump() {
	t := time.NewTicker(pingPeriod)
	defer t.Stop()
	for {
		select {
		case <-c.done:
			return
		case b := <-c.send:
			_ = c.ws.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.ws.WriteMessage(websocket.TextMessage, b); err != nil {
				c.close()
				return
			}
		case <-t.C:
			_ = c.ws.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.ws.WriteMessage(websocket.PingMessage, nil); err != nil {
				c.close()
				return
			}
		}
	}
}

func (c *Conn) readLoop(room *Room) {
	defer func() {
		room.Disconnect(c.member)
		c.close()
	}()
	c.ws.SetReadLimit(maxMsgSize)
	_ = c.ws.SetReadDeadline(time.Now().Add(pongWait))
	c.ws.SetPongHandler(func(string) error {
		return c.ws.SetReadDeadline(time.Now().Add(pongWait))
	})
	for {
		_, data, err := c.ws.ReadMessage()
		if err != nil {
			return
		}
		var in InMsg
		if err := json.Unmarshal(data, &in); err != nil {
			c.push(OutMsg{Type: "error", Code: "bad-json", Message: "看不懂这条消息"})
			continue
		}
		if err := room.Handle(c.member, in); err != nil {
			var re *RoomError
			if ok := asRoomError(err, &re); ok {
				c.push(OutMsg{Type: "error", Code: re.Code, Message: re.Message})
			} else {
				c.push(OutMsg{Type: "error", Code: "error", Message: err.Error()})
			}
		}
	}
}

func asRoomError(err error, dst **RoomError) bool {
	if re, ok := err.(*RoomError); ok {
		*dst = re
		return true
	}
	return false
}

// Hub 把 HTTP 请求、身份、房间状态机串起来
type Hub struct {
	cfg  *Config
	room *Room
}

func NewHub(cfg *Config, room *Room) *Hub {
	return &Hub{cfg: cfg, room: room}
}

// identify 认出这个人是谁。
//
//	有 token + 有公钥 → 聊天室签的 JWT（真身份）
//	否则            → 本地 dev 身份（?dev=昵称&avatar=🦊），只用来自己联调
func (h *Hub) identify(r *http.Request) (Profile, bool, error) {
	q := r.URL.Query()
	token := strings.TrimSpace(q.Get("token"))
	if token != "" && h.cfg.PublicKey != nil {
		claims, err := nichijouSDK.VerifyJWT(token, h.cfg.PublicKey, h.cfg.IntegrationID, h.cfg.RoomID)
		if err != nil {
			return Profile{}, false, err
		}
		// 与 towerGame 一致：聊天室里 Sub 就是昵称，Avatar 是图片地址
		return Profile{UserID: claims.Sub, Nick: claims.Sub, Avatar: claims.Avatar}, false, nil
	}
	nick := strings.TrimSpace(q.Get("dev"))
	if nick == "" {
		nick = "玩家" + randomToken(3)
	}
	avatar := strings.TrimSpace(q.Get("avatar"))
	if avatar == "" {
		avatar = randomAvatar()
	}
	return Profile{UserID: "dev:" + nick, Nick: nick, Avatar: avatar}, true, nil
}

func (h *Hub) handleWS(w http.ResponseWriter, r *http.Request) {
	prof, devMode, err := h.identify(r)
	if err != nil {
		log.Printf("[ws] 身份校验失败：%v", err)
		http.Error(w, "身份校验失败", http.StatusUnauthorized)
		return
	}
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	c := newConn(ws)
	m := &Member{UserID: prof.UserID, Nick: prof.Nick, Avatar: prof.Avatar, conn: c}
	c.member = m

	// 先欢迎（带上你是谁/房号），再由 Join 广播一次完整房间
	c.push(OutMsg{
		Type:      "welcome",
		You:       &prof,
		RoomID:    h.cfg.RoomID,
		ServerNow: time.Now().UnixMilli(),
		DevMode:   devMode,
	})
	m = h.room.Join(m)
	c.member = m
	log.Printf("[ws] %s 进入房间（dev=%v 头像=%q）", prof.Nick, devMode, prof.Avatar)

	go c.writePump()
	c.readLoop(h.room)
}

// handleBoard 排行榜：结构与前端 localStorage 那份一致，M4.6 直接换数据源
func (h *Hub) handleBoard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Query().Get("reset") == "1" {
		// 只在本地 dev 模式放行，避免线上被人一把清空
		if h.cfg.PublicKey == nil || h.cfg.RoomID == 0 {
			if err := h.room.store.Clear(); err != nil {
				log.Printf("清空排行榜失败：%v", err)
			}
		}
	}
	_ = json.NewEncoder(w).Encode(h.room.store.Snapshot())
}

func (h *Hub) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	view := h.room.View()
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":       true,
		"roomId":   h.cfg.RoomID,
		"devMode":  h.cfg.PublicKey == nil,
		"phase":    view.Phase,
		"seated":   view.Seated,
		"host":     view.Host,
		"rumble":   view.ReadyCount,
		"serverMs": time.Now().UnixMilli(),
	})
}

var avatarPool = []string{"🦊", "🐤", "🐧", "🐸", "🐱", "🐶", "🐨", "🐼"}

func randomAvatar() string {
	var b [1]byte
	if _, err := rand.Read(b[:]); err != nil {
		return avatarPool[0]
	}
	return avatarPool[int(b[0])%len(avatarPool)]
}

const tokenAlphabet = "abcdefghijklmnopqrstuvwxyz0123456789"

func randomToken(n int) string {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "x"
	}
	out := make([]byte, n)
	for i, b := range buf {
		out[i] = tokenAlphabet[int(b)%len(tokenAlphabet)]
	}
	return string(out)
}
