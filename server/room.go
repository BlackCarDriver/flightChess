package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log"
	"sync"
	"time"

	"flightchess/server/internal/rules"
)

// 房间状态机（服务端权威）。
//
//	IDLE    在房间里等人：上座 / 下座 / 准备 / 房主调配置
//	PLAYING 对局中：只接受「当前该动的那个人」的 roll / move
//	OVER    结算页：可再开一局，或者下座回观战席
//
// 座位 = 颜色，固定 4 个（0 红 / 1 黄 / 2 蓝 / 3 绿）。可以不连续（红+蓝 2 人局），
// 引擎的 seats 参数就是为此加的。回合顺序永远按座位号升序，不看谁先上座。
const (
	PhaseIdle    = "IDLE"
	PhasePlaying = "PLAYING"
	PhaseOver    = "OVER"
	SeatCount    = 4
)

var seatNames = [SeatCount]string{"红队", "黄队", "蓝队", "绿队"}

// RoomError 带错误码，前端按 code 决定提示文案
type RoomError struct {
	Code    string
	Message string
}

func (e *RoomError) Error() string { return e.Message }

func rerr(code, format string, args ...any) *RoomError {
	return &RoomError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// Member 一个连进房间的人（可能在座位上，也可能在观战席）
type Member struct {
	UserID string
	Nick   string
	Avatar string

	conn  *Conn // nil = 掉线中
	offAt time.Time
}

func (m *Member) profile() Profile {
	return Profile{UserID: m.UserID, Nick: m.Nick, Avatar: m.Avatar}
}

func (m *Member) online() bool { return m != nil && m.conn != nil }

// Seat 一个座位
type Seat struct {
	Index  int
	Member *Member
	Ready  bool
}

type Room struct {
	cfg   *Config
	eng   *rules.Engine
	store *Store

	mu           sync.Mutex
	phase        string
	seats        [SeatCount]*Seat
	members      map[string]*Member // 全部在线过的人（含观战）
	config       ConfigView
	state        json.RawMessage // 服务端权威局面（引擎的 game 对象 JSON）
	gameID       int
	seatOrder    []int // 本局参与座位号（升序）
	turnAt       int   // 当前该动的 playerIndex（-1 = 无）
	deadline     time.Time
	overRecorded bool
	lastSudden   bool
	closed       bool // 聊天室把房间关了 → 不再接纳新连接
}

func NewRoom(cfg *Config, eng *rules.Engine, store *Store) *Room {
	r := &Room{
		cfg:     cfg,
		eng:     eng,
		store:   store,
		phase:   PhaseIdle,
		members: map[string]*Member{},
		config:  ConfigView{PiecesPerPlayer: 4, PawnStyle: "classic"},
		turnAt:  -1,
	}
	for i := 0; i < SeatCount; i++ {
		r.seats[i] = &Seat{Index: i}
	}
	return r
}

// ---------------------------------------------------------------------------
// 进出房间
// ---------------------------------------------------------------------------

// Join 连接进来：同一个人重复连接就顶掉旧的（不会出现两个人在同一座位）。
func (r *Room) Join(m *Member) *Member {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		if m.conn != nil {
			m.conn.push(OutMsg{Type: "error", Code: "room-closed", Message: "房间已关闭"})
		}
		return m
	}

	if old, ok := r.members[m.UserID]; ok {
		// 顶号：把旧连接关掉，座位/观战席都沿用
		if old.conn != nil && old.conn != m.conn {
			old.conn.close()
		}
		old.conn = m.conn
		old.Nick = m.Nick
		old.Avatar = m.Avatar
		old.offAt = time.Time{}
		m = old
	} else {
		r.members[m.UserID] = m
	}
	if m.conn != nil {
		m.conn.member = m
	}
	r.broadcastRoomLocked()
	// 断线重连 / 中途进房：立刻补一份当前局面，否则重连回来是一块空棋盘。
	// Resume=true 告诉前端「这是补发，不是新动作」→ 直接摆位，不重播动画。
	if m.conn != nil && r.state != nil {
		m.conn.push(OutMsg{
			Type:     "game",
			Game:     r.state,
			Events:   json.RawMessage("[]"),
			GameID:   r.gameID,
			TurnLeft: r.turnLeftLocked(),
			Sudden:   r.lastSudden,
			Resume:   true,
		})
	}
	return m
}

// Disconnect 连接断开：座位先留着（grace 秒内重连还能接着打），到点由 tick 清理。
func (r *Room) Disconnect(m *Member) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if m == nil {
		return
	}
	if cur, ok := r.members[m.UserID]; ok && cur == m {
		m.conn = nil
		m.offAt = time.Now()
	}
	r.broadcastRoomLocked()
}

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

func (r *Room) hostSeatLocked() int {
	for i := 0; i < SeatCount; i++ {
		if r.seats[i].Member != nil {
			return i
		}
	}
	return -1
}

func (r *Room) isHostLocked(m *Member) bool {
	return m != nil && r.hostSeatLocked() >= 0 && r.seats[r.hostSeatLocked()].Member.UserID == m.UserID
}

func (r *Room) seatIndexOfLocked(userID string) int {
	for i := 0; i < SeatCount; i++ {
		if r.seats[i].Member != nil && r.seats[i].Member.UserID == userID {
			return i
		}
	}
	return -1
}

func (r *Room) seatedOrderLocked() []int {
	out := []int{}
	for i := 0; i < SeatCount; i++ {
		if r.seats[i].Member != nil {
			out = append(out, i)
		}
	}
	return out
}

func (r *Room) playerIndexOfLocked(userID string) int {
	seat := r.seatIndexOfLocked(userID)
	if seat < 0 {
		return -1
	}
	for i, s := range r.seatOrder {
		if s == seat {
			return i
		}
	}
	return -1
}

func (r *Room) View() RoomView {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.viewLocked()
}

func (r *Room) viewLocked() RoomView {
	seats := make([]SeatView, SeatCount)
	ready := 0
	seated := 0
	for i := 0; i < SeatCount; i++ {
		s := r.seats[i]
		sv := SeatView{Index: i, Ready: s.Ready}
		if s.Member != nil {
			p := s.Member.profile()
			sv.Member = &p
			sv.Online = s.Member.online()
			seated++
			if s.Ready {
				ready++
			}
		}
		seats[i] = sv
	}
	spectators := []Profile{}
	for _, m := range r.members {
		if r.seatIndexOfLocked(m.UserID) < 0 {
			spectators = append(spectators, m.profile())
		}
	}
	host := r.hostSeatLocked()
	canStart, hint := r.startCheckLocked()
	return RoomView{
		Phase:      r.phase,
		Host:       host,
		Seats:      seats,
		Spectators: spectators,
		Config:     r.config,
		ReadyCount: ready,
		CanStart:   canStart,
		StartHint:  hint,
		Seated:     seated,
	}
}

// startCheckLocked 能不能开局 + 一句人话说明为什么不能
func (r *Room) startCheckLocked() (bool, string) {
	if r.phase == PhasePlaying {
		return false, "正在对局中"
	}
	order := r.seatedOrderLocked()
	if len(order) < 2 {
		return false, fmt.Sprintf("至少 2 人上座才能开始（现在 %d 人）", len(order))
	}
	notReady := []string{}
	for _, s := range order {
		if !r.seats[s].Ready {
			notReady = append(notReady, r.seats[s].Member.Nick)
		}
	}
	if len(notReady) > 0 {
		return false, fmt.Sprintf("还有人没准备：%s", joinNames(notReady))
	}
	return true, fmt.Sprintf("%d 人局 · 每人 %d 枚", len(order), r.config.PiecesPerPlayer)
}

func joinNames(names []string) string {
	out := ""
	for i, n := range names {
		if i > 0 {
			out += "、"
		}
		out += n
	}
	return out
}

// ---------------------------------------------------------------------------
// 广播
// ---------------------------------------------------------------------------

func (r *Room) broadcast(v any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.broadcastLocked(v)
}

func (r *Room) broadcastLocked(v any) {
	for _, m := range r.members {
		if m.conn != nil {
			m.conn.push(v)
		}
	}
}

func (r *Room) broadcastRoomLocked() {
	r.broadcastLocked(OutMsg{Type: "room", Room: ptr(r.viewLocked())})
}

func ptr[T any](v T) *T { return &v }

// ---------------------------------------------------------------------------
// 客户端操作
// ---------------------------------------------------------------------------

// Handle 处理一条上行报文。返回 error 时由调用方回 error 消息。
func (r *Room) Handle(m *Member, in InMsg) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return rerr("room-closed", "房间已关闭")
	}

	switch in.Type {
	case "ping":
		if m.conn != nil {
			m.conn.push(OutMsg{Type: "pong", ServerNow: time.Now().UnixMilli()})
		}
		return nil
	case "sit":
		return r.sitLocked(m, in.Seat)
	case "stand":
		return r.standLocked(m)
	case "ready":
		return r.readyLocked(m, in.Ready)
	case "config":
		return r.configLocked(m, in)
	case "start":
		return r.startLocked(m)
	case "roll":
		return r.rollByMemberLocked(m)
	case "move":
		return r.moveByMemberLocked(m, in.PieceID)
	case "again":
		return r.againLocked(m)
	case "abort":
		return r.abortByHostLocked(m)
	case "spectate":
		return r.standLocked(m)
	default:
		return rerr("bad-type", "不认识的操作：%s", in.Type)
	}
}

func (r *Room) sitLocked(m *Member, seat int) error {
	if r.phase == PhasePlaying {
		return rerr("playing", "对局中不能换座")
	}
	cur := r.seatIndexOfLocked(m.UserID)
	if cur >= 0 {
		if seat < 0 || seat == cur {
			return nil // 幂等
		}
		return rerr("seated", "你已经在%s座位上了，想换座得先下座", seatNames[cur])
	}
	if seat < 0 {
		seat = -1
		for i := 0; i < SeatCount; i++ {
			if r.seats[i].Member == nil {
				seat = i
				break
			}
		}
		if seat < 0 {
			return rerr("full", "4 个座位都坐满了")
		}
	}
	if seat >= SeatCount {
		return rerr("bad-seat", "座位号只有 0~3")
	}
	if r.seats[seat].Member != nil {
		return rerr("taken", "%s座位已经有人了", seatNames[seat])
	}
	r.seats[seat].Member = m
	r.seats[seat].Ready = false
	// 注意：上座**不能**动别人的准备。
	// 「每个人准备」是各自的意愿，新来一个人不代表等了半天的人要重新点一遍
	//（用户实测：A 上座并准备后 B 一上座，A 的准备被清掉了）
	r.broadcastRoomLocked()
	return nil
}

func (r *Room) standLocked(m *Member) error {
	if r.phase == PhasePlaying {
		return rerr("playing", "对局中不能下座（会把这局弄散）")
	}
	seat := r.seatIndexOfLocked(m.UserID)
	if seat < 0 {
		return nil
	}
	r.seats[seat].Member = nil
	r.seats[seat].Ready = false
	// 同理：下座只取消自己的准备，不牵连别人
	if r.phase == PhaseOver {
		r.phase = PhaseIdle
	}
	r.broadcastRoomLocked()
	return nil
}

func (r *Room) readyLocked(m *Member, ready bool) error {
	seat := r.seatIndexOfLocked(m.UserID)
	if seat < 0 {
		return rerr("not-seated", "先上座才能准备")
	}
	if r.phase == PhasePlaying {
		return rerr("playing", "对局中不用准备")
	}
	r.seats[seat].Ready = ready
	r.broadcastRoomLocked()
	return nil
}

// againLocked 结算页「再来一局」：留在原座位并自动准备
func (r *Room) againLocked(m *Member) error {
	seat := r.seatIndexOfLocked(m.UserID)
	if seat < 0 {
		return rerr("not-seated", "你不在座位上")
	}
	if r.phase == PhasePlaying {
		return rerr("playing", "对局还没结束")
	}
	// 从结算页回来时先把上一局的准备清干净（阵容可能变了，得重新确认）；
	// 已经在待开局状态里再点一次「再来一局」就不清别人的，只把自己点上。
	if r.phase == PhaseOver {
		for i := 0; i < SeatCount; i++ {
			r.seats[i].Ready = false
		}
	}
	r.phase = PhaseIdle
	r.seats[seat].Ready = true
	r.broadcastRoomLocked()
	return nil
}

func (r *Room) configLocked(m *Member, in InMsg) error {
	if !r.isHostLocked(m) {
		return rerr("not-host", "只有房主能改配置")
	}
	if r.phase == PhasePlaying {
		return rerr("playing", "对局中不能改配置")
	}
	changed := false
	if in.PiecesPerPlayer >= 2 && in.PiecesPerPlayer <= 4 && in.PiecesPerPlayer != r.config.PiecesPerPlayer {
		r.config.PiecesPerPlayer = in.PiecesPerPlayer
		changed = true
	}
	if in.PawnStyle == "classic" || in.PawnStyle == "animal" {
		if in.PawnStyle != r.config.PawnStyle {
			r.config.PawnStyle = in.PawnStyle
			changed = true
		}
	}
	if changed {
		// 用户口径：房主改配置**不清**别人准备，只给一句轻提示
		r.broadcastRoomLocked()
	}
	return nil
}

func (r *Room) startLocked(m *Member) error {
	if !r.isHostLocked(m) {
		return rerr("not-host", "只有房主能开始游戏")
	}
	if r.phase == PhasePlaying {
		return rerr("playing", "已经在打了")
	}
	ok, hint := r.startCheckLocked()
	if !ok {
		return rerr("cannot-start", "%s", hint)
	}
	order := r.seatedOrderLocked()
	names := make([]string, 0, len(order))
	for _, s := range order {
		names = append(names, r.seats[s].Member.Nick)
	}
	state, err := r.eng.Create(map[string]any{
		"seats":           order,
		"names":           names,
		"piecesPerPlayer": r.config.PiecesPerPlayer,
	})
	if err != nil {
		return rerr("engine", "开局失败：%v", err)
	}
	r.state = state
	r.gameID++
	r.seatOrder = order
	r.overRecorded = false
	r.lastSudden = false
	r.phase = PhasePlaying
	for _, s := range order {
		r.seats[s].Ready = false
	}
	var head GameHead
	_ = json.Unmarshal(state, &head)
	r.syncDeadlineLocked(head)
	r.broadcastRoomLocked()
	r.broadcastLocked(OutMsg{
		Type:     "game",
		Game:     state,
		Events:   json.RawMessage("[]"),
		GameID:   r.gameID,
		TurnLeft: r.turnLeftLocked(),
	})
	return nil
}

func (r *Room) rollByMemberLocked(m *Member) error {
	if r.phase != PhasePlaying || r.state == nil {
		return rerr("not-playing", "还没开局")
	}
	pi := r.playerIndexOfLocked(m.UserID)
	if pi < 0 {
		return rerr("not-player", "观战者不能掷骰子")
	}
	var head GameHead
	if err := json.Unmarshal(r.state, &head); err != nil {
		return rerr("engine", "局面数据坏了")
	}
	if head.Over {
		return rerr("over", "这局已经结束了")
	}
	if head.Turn != pi {
		return rerr("not-your-turn", "还没轮到你")
	}
	if head.Phase != "ROLL" {
		return rerr("bad-phase", "现在该选棋子，不是掷骰")
	}
	return r.rollAsLocked(pi)
}

// rollAsLocked 真正掷骰。dice 由内核按 seed 决定（含 R13 起飞保底），客户端插不上手。
func (r *Room) rollAsLocked(pi int) error {
	var seed int64
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		seed = time.Now().UnixNano()
	} else {
		seed = int64(binary.LittleEndian.Uint64(b[:]))
	}
	dice, err := r.eng.RollFor(r.state, seed)
	if err != nil {
		return rerr("engine", "掷骰失败：%v", err)
	}
	step, err := r.eng.Roll(r.state, dice)
	if err != nil {
		return rerr("engine", "掷骰失败：%v", err)
	}
	log.Printf("[room] %s 掷出 %d", r.playerNameLocked(pi), dice)
	return r.applyStepLocked(step)
}

func (r *Room) moveByMemberLocked(m *Member, pieceID string) error {
	if r.phase != PhasePlaying || r.state == nil {
		return rerr("not-playing", "还没开局")
	}
	pi := r.playerIndexOfLocked(m.UserID)
	if pi < 0 {
		return rerr("not-player", "观战者不能走子")
	}
	var head GameHead
	if err := json.Unmarshal(r.state, &head); err != nil {
		return rerr("engine", "局面数据坏了")
	}
	if head.Over {
		return rerr("over", "这局已经结束了")
	}
	if head.Turn != pi {
		return rerr("not-your-turn", "还没轮到你")
	}
	if head.Phase != "CHOOSE" {
		return rerr("bad-phase", "现在该掷骰子")
	}
	if pieceID == "" {
		return rerr("bad-move", "没指定棋子")
	}
	step, err := r.eng.Move(r.state, pieceID)
	if err != nil {
		return rerr("bad-move", "这枚棋子动不了：%v", err)
	}
	return r.applyStepLocked(step)
}

// applyStepLocked 把一次操作的结果落地 + 广播 + 重置托管倒计时
func (r *Room) applyStepLocked(step *rules.Step) error {
	if step == nil || len(step.Game) == 0 {
		return rerr("engine", "规则内核没有返回局面")
	}
	r.state = step.Game
	var head GameHead
	if err := json.Unmarshal(r.state, &head); err != nil {
		return rerr("engine", "局面解析失败")
	}
	sudden, _ := r.eng.IsSuddenDeath(r.state)
	r.lastSudden = sudden
	r.syncDeadlineLocked(head)
	r.broadcastLocked(OutMsg{
		Type:     "game",
		Game:     step.Game,
		Events:   step.Events,
		GameID:   r.gameID,
		TurnLeft: r.turnLeftLocked(),
		Sudden:   sudden,
	})
	if head.Over {
		r.settleLocked(head)
		r.broadcastRoomLocked()
	}
	return nil
}

func (r *Room) playerNameLocked(pi int) string {
	if pi >= 0 && pi < len(r.seatOrder) {
		if mb := r.seats[r.seatOrder[pi]].Member; mb != nil {
			return mb.Nick
		}
	}
	return "?"
}

func (r *Room) syncDeadlineLocked(head GameHead) {
	if r.phase != PhasePlaying || head.Over {
		r.turnAt = -1
		r.deadline = time.Time{}
		return
	}
	r.turnAt = head.Turn
	if r.cfg.TurnTimeout > 0 {
		r.deadline = time.Now().Add(time.Duration(r.cfg.TurnTimeout) * time.Second)
	} else {
		r.deadline = time.Time{}
	}
}

func (r *Room) turnLeftLocked() int {
	if r.deadline.IsZero() {
		return 0
	}
	left := int(time.Until(r.deadline).Seconds())
	if left < 0 {
		return 0
	}
	return left
}

// settleLocked 一局结束：名次写进排行榜文件（只写一次）
func (r *Room) settleLocked(head GameHead) {
	if r.overRecorded {
		return
	}
	r.overRecorded = true
	r.phase = PhaseOver
	r.turnAt = -1
	r.deadline = time.Time{}
	profiles := make([]Profile, 0, len(r.seatOrder))
	for _, s := range r.seatOrder {
		if r.seats[s].Member != nil {
			profiles = append(profiles, r.seats[s].Member.profile())
		}
	}
	if err := r.store.Record(profiles, head.Ranking); err != nil {
		log.Printf("排行榜写入失败：%v", err)
	}
	log.Printf("[room] 第 %d 局结束，名次 %v", r.gameID, head.Ranking)
}

// ---------------------------------------------------------------------------
// 定时器：托管 + 掉线清座
// ---------------------------------------------------------------------------

// Loop 每 500ms 跑一次：到点没操作就托管（掷骰 / 自动选子），掉线超时清座。
func (r *Room) Loop(ctx context.Context) {
	t := time.NewTicker(500 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			r.Tick(now)
		}
	}
}

func (r *Room) Tick(now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()

	// 1) 掉线超时：IDLE / OVER 时释放座位（对局中不释放，交给托管打完）
	if r.cfg.SeatGrace > 0 && r.phase != PhasePlaying {
		for _, m := range r.members {
			if m.conn != nil || m.offAt.IsZero() {
				continue
			}
			if now.Sub(m.offAt) < time.Duration(r.cfg.SeatGrace)*time.Second {
				continue
			}
			r.dropMemberLocked(m)
		}
	}

	// 1.5) 对局中所有人都掉线了 → 别让托管替空座位互相打下去。
	// 之前漏了这一步：两人都被清走/断开后 phase 还留在 PLAYING，托管每 30 秒替「?」掷一次骰，
	// 房间从此开不了新局（新来的人上不了座，看到的是上一局的残局）。用户实测踩到过。
	if r.phase == PhasePlaying {
		online := 0
		for _, seat := range r.seatOrder {
			if m := r.seats[seat].Member; m != nil && m.online() {
				online++
			}
		}
		if online == 0 {
			r.abortGameLocked("所有人都掉线了，这局作废")
			return
		}
	}

	// 2) 托管：轮到谁、超时了没
	if r.phase != PhasePlaying || r.state == nil || r.turnAt < 0 || r.deadline.IsZero() || now.Before(r.deadline) {
		return
	}
	var head GameHead
	if err := json.Unmarshal(r.state, &head); err != nil || head.Over {
		return
	}
	log.Printf("[room] 托管：%s（%s）", r.playerNameLocked(head.Turn), head.Phase)
	if head.Phase == "ROLL" {
		_ = r.rollAsLocked(head.Turn)
		return
	}
	if head.Phase == "CHOOSE" {
		id, err := r.eng.AutoPick(r.state)
		if err != nil || id == "" {
			log.Printf("[room] 托管选子失败：%v", err)
			r.syncDeadlineLocked(head)
			return
		}
		step, err := r.eng.Move(r.state, id)
		if err != nil {
			log.Printf("[room] 托管走子失败：%v", err)
			r.syncDeadlineLocked(head)
			return
		}
		_ = r.applyStepLocked(step)
	}
}

// inGameLocked 这个人是不是在「正在进行的这一局」里
func (r *Room) inGameLocked(userID string) bool {
	seat := r.seatIndexOfLocked(userID)
	if seat < 0 {
		return false
	}
	for _, s := range r.seatOrder {
		if s == seat {
			return true
		}
	}
	return false
}

// abortByHostLocked 房主主动「退出房间」= 结束这一局，全员回房间页。
//
// 为什么不是下座：M4 口径「对局中禁下座」（下座会把这局弄散）。
// 用户要的是「房主判断大家想重开 → 一按就回到房间页 → 重新配置再开局」，
// 所以这里只清局面、**保留座位**，所有人重新准备就能开下一局。
// 结算页（OVER）上也一样能用，省得卡在「再来一局 / 返回观战席」二选一。
func (r *Room) abortByHostLocked(m *Member) error {
	if !r.isHostLocked(m) {
		return rerr("not-host", "只有房主能结束这局")
	}
	if r.phase == PhasePlaying {
		r.abortGameLocked("房主结束了这局")
		return nil
	}
	if r.phase != PhaseOver {
		return rerr("idle", "现在还没开局，不用结束")
	}
	r.backToIdleLocked("房主结束了这局")
	return nil
}

// backToIdleLocked 把房间从「结算页」拉回待开局：清局面、清全员准备、广播
func (r *Room) backToIdleLocked(reason string) {
	r.phase = PhaseIdle
	r.state = nil
	r.seatOrder = nil
	r.turnAt = -1
	r.deadline = time.Time{}
	r.overRecorded = false
	r.lastSudden = false
	for i := 0; i < SeatCount; i++ {
		r.seats[i].Ready = false
	}
	log.Printf("[room] %s，回到待开局", reason)
	r.broadcastLocked(OutMsg{Type: "error", Code: "game-aborted", Message: reason})
	r.broadcastRoomLocked()
}

// abortGameLocked 对局作废：有人彻底离开（掉线超时 / 聊天室踢人）或全员掉线。
// 回 IDLE 清掉局面，所有人重新准备 —— 人数变了，原来那局的骰子已经不算数了。
func (r *Room) abortGameLocked(reason string) {
	if r.phase != PhasePlaying {
		return
	}
	log.Printf("[room] 第 %d 局作废：%s", r.gameID, reason)
	r.backToIdleLocked(reason)
}

// dropMemberLocked 把一个人彻底移出房间（离座 + 从观战席删掉）
func (r *Room) dropMemberLocked(m *Member) {
	inGame := r.phase == PhasePlaying && r.inGameLocked(m.UserID)
	seat := r.seatIndexOfLocked(m.UserID)
	if seat >= 0 {
		r.seats[seat].Member = nil
		r.seats[seat].Ready = false
		for i := 0; i < SeatCount; i++ {
			r.seats[i].Ready = false
		}
	}
	delete(r.members, m.UserID)
	log.Printf("[room] %s 掉线超时，已释放", m.Nick)
	if inGame {
		// 他在这局里 → 整局作废，否则局面里会留一个「没有对应玩家」的座位（托管替 ? 掷骰）
		r.abortGameLocked("有人掉线离开，这局作废")
		return
	}
	// 结算页上人都走光了 → 回房间等人，别把 OVER 状态吊在那儿
	if r.phase == PhaseOver && len(r.seatedOrderLocked()) == 0 {
		r.phase = PhaseIdle
		r.state = nil
		r.seatOrder = nil
		r.turnAt = -1
		r.deadline = time.Time{}
	}
	r.broadcastRoomLocked()
}
