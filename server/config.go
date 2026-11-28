package main

import (
	"crypto/rsa"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/BlackCarDriver/nichijouSDK"
)

// Config 运行参数。优先级：命令行 > 环境变量 > config/*.json > 默认值
// （与 towerGame 的同名实现保持一致的读取顺序，方便两个服务同时维护）。
type Config struct {
	Addr        string // 监听地址
	WebRoot     string // 页面目录（含 index.html）
	DataDir     string // 排行榜存档目录
	PubKeyPath  string // 聊天室验签公钥
	InstanceID  string
	TurnTimeout int  // 秒：轮到你操作多久没动就托管（0 = 不托管）
	SeatGrace   int  // 秒：掉线后座位保留多久
	NoBridge    bool // 强制不接聊天室（本地调试时不想让桥接一直重连）

	// 接入配置（config/integration.json，照抄围棋房那份）
	Chatroom       string
	RoomID         int
	IntegrationID  string
	BridgeSecret   string
	ExchangeSecret string
	SecretVersion  int

	PublicKey *rsa.PublicKey // 加载失败时 nil（= 只能本地 dev 模式）
}

// pluginConfig 是 config/plugin_config.json 的结构（本服务的部署参数）
type pluginConfig struct {
	Addr               string `json:"addr"`
	WebRoot            string `json:"webRoot"`
	InstanceID         string `json:"instanceId"`
	Pubkey             string `json:"pubkey"`
	TurnTimeoutSeconds int    `json:"turnTimeoutSeconds"`
	SeatGraceSeconds   int    `json:"seatGraceSeconds"`
	DataDir            string `json:"dataDir"`
}

func loadConfig() *Config {
	cfg := &Config{
		Addr:        ":8090",
		WebRoot:     "..",
		DataDir:     "data",
		PubKeyPath:  "config/plugin_jwt.pub.pem",
		InstanceID:  "flightchess",
		TurnTimeout: 30,
		SeatGrace:   30,
		Chatroom:    "http://localhost:4300",
	}

	// 1) config/plugin_config.json
	if raw, err := os.ReadFile("config/plugin_config.json"); err == nil {
		var pc pluginConfig
		if err := json.Unmarshal(raw, &pc); err == nil {
			if pc.Addr != "" {
				cfg.Addr = pc.Addr
			}
			if pc.WebRoot != "" {
				cfg.WebRoot = pc.WebRoot
			}
			if pc.InstanceID != "" {
				cfg.InstanceID = pc.InstanceID
			}
			if pc.Pubkey != "" {
				cfg.PubKeyPath = pc.Pubkey
			}
			if pc.TurnTimeoutSeconds > 0 {
				cfg.TurnTimeout = pc.TurnTimeoutSeconds
			}
			if pc.SeatGraceSeconds > 0 {
				cfg.SeatGrace = pc.SeatGraceSeconds
			}
			if pc.DataDir != "" {
				cfg.DataDir = pc.DataDir
			}
		}
	}

	// 2) config/integration.json（房间号 / 接入方 / 密钥）
	integrationPath := envOr("CHESS_INTEGRATION", "config/integration.json")
	if raw, err := os.ReadFile(integrationPath); err == nil {
		var ic nichijouSDK.IntegrationConfig
		if err := json.Unmarshal(raw, &ic); err == nil {
			cfg.Chatroom = orDefault(ic.Chatroom, cfg.Chatroom)
			cfg.RoomID = ic.RoomID
			cfg.IntegrationID = ic.IntegrationID
			cfg.BridgeSecret = ic.BridgeSecret
			cfg.ExchangeSecret = ic.ExchangeSecret
			cfg.SecretVersion = int(ic.SecretVersion)
		} else {
			log.Printf("接入配置解析失败：%v", err)
		}
	}

	// 3) 环境变量
	cfg.Addr = envOr("CHESS_ADDR", cfg.Addr)
	cfg.WebRoot = envOr("CHESS_WEB", cfg.WebRoot)
	cfg.DataDir = envOr("CHESS_DATA_DIR", cfg.DataDir)
	cfg.PubKeyPath = envOr("CHESS_PUBKEY", cfg.PubKeyPath)
	cfg.Chatroom = envOr("CHATROOM", cfg.Chatroom)
	if v := envInt("ROOM_ID"); v >= 0 {
		cfg.RoomID = v
	}
	cfg.IntegrationID = envOr("INTEGRATION_ID", cfg.IntegrationID)
	cfg.BridgeSecret = envOr("BRIDGE_SECRET", cfg.BridgeSecret)
	cfg.ExchangeSecret = envOr("EXCHANGE_SECRET", cfg.ExchangeSecret)
	if v := envInt("TURN_TIMEOUT_SECONDS"); v >= 0 {
		cfg.TurnTimeout = v
	}

	// 4) 命令行
	flag.StringVar(&cfg.Addr, "addr", cfg.Addr, "监听地址（默认 :8090，与围棋 demo 一致）")
	flag.StringVar(&cfg.WebRoot, "web", cfg.WebRoot, "页面目录")
	flag.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "排行榜存档目录")
	flag.StringVar(&cfg.PubKeyPath, "pubkey", cfg.PubKeyPath, "聊天室验签公钥")
	flag.StringVar(&cfg.Chatroom, "chatroom", cfg.Chatroom, "聊天室 HTTP 基地址")
	flag.IntVar(&cfg.RoomID, "room-id", cfg.RoomID, "插件房房间号（0 = 只提供页面，不接聊天室）")
	flag.StringVar(&cfg.IntegrationID, "integration-id", cfg.IntegrationID, "接入方 ID（JWT aud）")
	flag.StringVar(&cfg.BridgeSecret, "bridge-secret", cfg.BridgeSecret, "桥接密钥")
	flag.IntVar(&cfg.TurnTimeout, "turn-timeout", cfg.TurnTimeout, "托管秒数（0 = 关闭）")
	flag.IntVar(&cfg.SeatGrace, "seat-grace", cfg.SeatGrace, "掉线保留座位秒数")
	flag.BoolVar(&cfg.NoBridge, "no-bridge", cfg.NoBridge, "不接聊天室桥接（本地调试用）")
	flag.Parse()
	if envOr("CHESS_NO_BRIDGE", "") == "1" {
		cfg.NoBridge = true
	}

	// 公钥：有就加载（能验真 JWT），没有就只跑本地 dev 模式
	if cfg.RoomID > 0 {
		pub, err := nichijouSDK.LoadPublicKey(cfg.PubKeyPath)
		if err != nil {
			log.Printf("⚠️ 没加载到验签公钥（%v）→ 暂时只接受本地 dev 身份", err)
		} else {
			cfg.PublicKey = pub
		}
	}
	return cfg
}

// webRootAbs 把页面目录转成绝对路径（日志里看得明白）
func (c *Config) webRootAbs() string {
	abs, err := filepath.Abs(c.WebRoot)
	if err != nil {
		return c.WebRoot
	}
	return abs
}

func envOr(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func envInt(key string) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return -1
}

func orDefault(v, def string) string {
	if v != "" {
		return v
	}
	return def
}

func (c *Config) String() string {
	return fmt.Sprintf("addr=%s web=%s room=%d integration=%s timeout=%ds grace=%ds pubkey=%v",
		c.Addr, c.webRootAbs(), c.RoomID, c.IntegrationID, c.TurnTimeout, c.SeatGrace, c.PublicKey != nil)
}
