package main

import "encoding/json"

// 协议：JSON over WebSocket，连 /ws。M4.4 的前端 src/net 就按这份字段名来。
//
// 下行 type：
//   welcome  连接建立（只发给这条连接）：你是谁 + 房间号 + 你是不是房主
//   room     房间任何变化：座位 / 准备 / phase / 配置 / 观战席
//   game     对局快照 + 本次操作产生的事件（表现层播完动画用）
//   error    操作被拒绝：code + 人话
//   pong     心跳回应
//   chat     聊天室公屏转进游戏（from / text / at）
//
// 上行 type：
//   sit      上座 {seat}（-1 = 第一个空位）
//   stand    下座
//   ready    准备 {ready}
//   config   改配置 {piecesPerPlayer, pawnStyle}（仅房主）
//   start    开始游戏（仅房主）
//   roll     掷骰（服务端决定点数）
//   move     走子 {pieceId}
//   again    结算页「再来一局」= 回原座位 + 自动准备
//   spectate 结算页「返回观战席」= 下座
//   ping     心跳

// Profile 是给前端的身份信息（座位卡 / 榜单显示）
type Profile struct {
	UserID string `json:"userId"`
	Nick   string `json:"nick"`
	Avatar string `json:"avatar"`
}

// SeatView 一个座位
type SeatView struct {
	Index  int      `json:"index"`
	Member *Profile `json:"member"` // null = 空座
	Ready  bool     `json:"ready"`
	Online bool     `json:"online"`
}

// ConfigView 房主可调的配置
type ConfigView struct {
	PiecesPerPlayer int    `json:"piecesPerPlayer"`
	PawnStyle       string `json:"pawnStyle"`
}

// RoomView 房间整体视图
type RoomView struct {
	Phase      string     `json:"phase"` // IDLE | PLAYING | OVER
	Host       int        `json:"host"`  // 座位号，-1 = 没人
	Seats      []SeatView `json:"seats"` // 固定 4 项
	Spectators []Profile  `json:"spectators"`
	Config     ConfigView `json:"config"`
	ReadyCount int        `json:"readyCount"`
	CanStart   bool       `json:"canStart"`
	StartHint  string     `json:"startHint"`
	Seated     int        `json:"seated"`
}

// OutMsg 下行报文（字段按 type 取舍）
type OutMsg struct {
	Type string `json:"type"`

	// welcome
	You       *Profile `json:"you,omitempty"`
	RoomID    int      `json:"roomId,omitempty"`
	ServerNow int64    `json:"serverNow,omitempty"`
	DevMode   bool     `json:"devMode,omitempty"`

	// room
	Room *RoomView `json:"room,omitempty"`

	// game
	Game     json.RawMessage `json:"game,omitempty"`
	Events   json.RawMessage `json:"events,omitempty"`
	GameID   int             `json:"gameId,omitempty"`
	TurnLeft int             `json:"turnLeft,omitempty"` // 托管倒计时（秒），给人看
	Sudden   bool            `json:"sudden,omitempty"`   // R14 终极之战
	Resume   bool            `json:"resume,omitempty"`   // true = 进房/重连补发的当前局面（别重播动画）

	// chat（聊天室公屏转进游戏里）
	From string `json:"from,omitempty"`
	Text string `json:"text,omitempty"`
	At   int64  `json:"at,omitempty"`

	// error / pong
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

// InMsg 上行报文
type InMsg struct {
	Type string `json:"type"`

	Seat            int    `json:"seat"`
	Ready           bool   `json:"ready"`
	PiecesPerPlayer int    `json:"piecesPerPlayer"`
	PawnStyle       string `json:"pawnStyle"`
	PieceID         string `json:"pieceId"`
}

// GameHead 只解析服务端关心的那几个字段（完整局面原样转发给前端）
type GameHead struct {
	Turn    int              `json:"turn"`
	Phase   string           `json:"phase"`
	Dice    *int             `json:"dice"`
	Over    bool             `json:"over"`
	Ranking []int            `json:"ranking"`
	Players []GameHeadPlayer `json:"players"`
}

type GameHeadPlayer struct {
	Index      int    `json:"index"`
	ColorIndex int    `json:"colorIndex"`
	Name       string `json:"name"`
	Rank       *int   `json:"rank"`
}
