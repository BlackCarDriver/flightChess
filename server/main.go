// 3D 飞行棋 · 游戏服务端（Go）
//
// 职责分工：
//
//	Go     网络（WebSocket）、房间状态机、身份验签、排行榜存档、聊天室桥接
//	goja   规则内核（src/config.js + src/core/engine.js 的同一份源码，不改写）
//
// 启动：
//
//	cd server
//	go run .                        # 用 config/plugin_config.json + integration.json
//	go run . -addr :8090 -room-id 20000
//
// 页面在上一级目录（-web），服务同时把页面静态托管出去，所以只开一个端口就够。
package main

import (
	"context"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"flightchess/server/internal/rules"

	"github.com/BlackCarDriver/nichijouSDK"
)

func main() {
	cfg := loadConfig()
	log.Printf("飞行棋游戏服务：%s", cfg)

	eng, err := rules.New()
	if err != nil {
		log.Fatalf("规则内核加载失败：%v", err)
	}
	log.Printf("规则内核就绪（goja + 浏览器同款 engine.js）")

	store := NewStore(cfg.DataDir)
	room := NewRoom(cfg, eng, store)
	hub := NewHub(cfg, room)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go room.Loop(ctx)

	// 聊天室桥接（M4.3b）：上报「谁在什么状态」+ 房间卡片文案，接收公屏聊天 / 退房 / 关房。
	// 配置不全（本地没有 integration.json）就不连，服务照样能跑，只是用 ?dev= 假身份。
	if cfg.bridgeReady() {
		startBridge(cfg, room)
	} else {
		log.Printf("未接聊天室（缺：%s）→ 只接受本地 dev 身份 ?dev=昵称", strings.Join(cfg.missingBridgeFields(), "、"))
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", hub.handleWS)
	mux.HandleFunc("/api/board", hub.handleBoard)
	mux.HandleFunc("/api/me", hub.handleMe)
	mux.HandleFunc("/api/avatar", hub.handleAvatar)
	// 模板 B（新标签页进房）：一次性票据换成 JWT。兑换凭证只在服务端，页面拿不到。
	mux.Handle("/exchange", nichijouSDK.NewExchangeHandler(nichijouSDK.ExchangeConfig{
		ChatroomBase:   cfg.Chatroom,
		ExchangeSecret: cfg.ExchangeSecret,
	}))
	mux.HandleFunc("/healthz", hub.handleHealth)
	// 页面里的启动上报（index.html / main.js 会 POST 到这里）。
	// 用户说「点了没反应」时，翻服务端日志就能看到是哪个环节挂了。
	mux.HandleFunc("/__log", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			body, _ := io.ReadAll(io.LimitReader(r.Body, 8192))
			log.Printf("[client] %s", body)
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.Handle("/", noStore(http.FileServer(http.Dir(cfg.WebRoot))))

	if cfg.RoomID > 0 {
		log.Printf("接入配置：room=%d integration=%s chatroom=%s", cfg.RoomID, cfg.IntegrationID, cfg.Chatroom)
	}
	log.Printf("页面（聊天室插件房里直接进）：http://127.0.0.1%s/", cfg.Addr)
	log.Printf("本地自己试（假身份）：http://127.0.0.1%s/?online=1&dev=小明   （另开一个窗口换个昵称就是第二个人）", cfg.Addr)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("监听失败：%v", err)
	}
}

// noStore 禁掉浏览器缓存：改完代码刷新就是新的（与 tools/serve.mjs 行为一致）
func noStore(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		h.ServeHTTP(w, r)
	})
}
