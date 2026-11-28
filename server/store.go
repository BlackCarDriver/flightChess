package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

// Store 排行榜存档。结构刻意与前端 src/core/leaderboard.js 一致，
// 这样 M4.6 让前端直接 GET /api/board 就能渲染，一行 UI 代码不用改。
//
//	{"version":1,"players":[
//	  {"id":"...","name":"...","avatar":"...","by":{"2":[1,0],"3":[2,1,0],"4":[3,2,1,0]}}
//	]}
//
// by["N"] 是长度 N 的数组：第 1 名几次、第 2 名几次…（和 leaderboard.js 的 recordGame 相同口径）
//
// 写盘方式参考梭哈模拟器 / towerGame store.go：
//
//	MkdirAll → 写 .tmp → rename（原子替换）
//	坏档 → 挪成 .bad，从空榜重来（绝不因为一个坏文件导致游戏起不来）
type Store struct {
	mu     sync.Mutex
	dir    string
	file   string
	board  Board
	loaded bool
}

type Board struct {
	Version int        `json:"version"`
	Players []BoardRow `json:"players"`
}

type BoardRow struct {
	ID     string           `json:"id"`
	Name   string           `json:"name"`
	Avatar string           `json:"avatar"`
	By     map[string][]int `json:"by"`
}

func NewStore(dir string) *Store {
	return &Store{
		dir:   dir,
		file:  filepath.Join(dir, "board.json"),
		board: Board{Version: 1, Players: []BoardRow{}},
	}
}

func (s *Store) read() {
	if s.loaded {
		return
	}
	s.loaded = true
	raw, err := os.ReadFile(s.file)
	if err != nil {
		return // 还没有存档：空榜即可
	}
	var b Board
	if err := json.Unmarshal(raw, &b); err != nil || b.Version != 1 {
		// 坏档：留个证据再从空开始
		_ = os.Rename(s.file, s.file+".bad")
		return
	}
	if b.Players == nil {
		b.Players = []BoardRow{}
	}
	for i := range b.Players {
		if b.Players[i].By == nil {
			b.Players[i].By = map[string][]int{}
		}
	}
	s.board = b
}

// write 原子落盘：先写 .tmp 再 rename
func (s *Store) write() error {
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s.board, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.file + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.file)
}

// Record 记一局。profiles 按「玩家顺序（座位升序）」排，ranking 是到家顺序的玩家下标。
// 人数不是 2/3/4 的局不记（和前端一致）。
func (s *Store) Record(profiles []Profile, ranking []int) error {
	count := len(profiles)
	if count < 2 || count > 4 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.read()

	order := make([]int, 0, count)
	seen := make([]bool, count)
	for _, idx := range ranking {
		if idx >= 0 && idx < count && !seen[idx] {
			seen[idx] = true
			order = append(order, idx)
		}
	}
	for i := 0; i < count; i++ { // 理论上不会有漏的，兜一下
		if !seen[i] {
			order = append(order, i)
		}
	}

	key := itoa(count)
	for place, playerIndex := range order {
		p := profiles[playerIndex]
		row := s.ensure(p)
		arr := row.By[key]
		if arr == nil {
			arr = make([]int, count)
		}
		for len(arr) < count {
			arr = append(arr, 0)
		}
		rank := place + 1
		if rank > count {
			rank = count
		}
		arr[rank-1]++
		row.By[key] = arr
	}
	return s.write()
}

func (s *Store) ensure(p Profile) *BoardRow {
	for i := range s.board.Players {
		if s.board.Players[i].ID == p.UserID {
			if p.Nick != "" {
				s.board.Players[i].Name = p.Nick
			}
			if p.Avatar != "" {
				s.board.Players[i].Avatar = p.Avatar
			}
			if s.board.Players[i].By == nil {
				s.board.Players[i].By = map[string][]int{}
			}
			return &s.board.Players[i]
		}
	}
	s.board.Players = append(s.board.Players, BoardRow{
		ID:     p.UserID,
		Name:   p.Nick,
		Avatar: p.Avatar,
		By:     map[string][]int{},
	})
	return &s.board.Players[len(s.board.Players)-1]
}

// Snapshot 给 /api/board 用
func (s *Store) Snapshot() Board {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.read()
	out := Board{Version: 1, Players: make([]BoardRow, len(s.board.Players))}
	copy(out.Players, s.board.Players)
	return out
}

// Clear 调试用（?reset=1）：清空存档
func (s *Store) Clear() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.board = Board{Version: 1, Players: []BoardRow{}}
	s.loaded = true
	return s.write()
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [8]byte
	i := len(b)
	neg := n < 0
	if neg {
		n = -n
	}
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}

var errNoSeat = errors.New("没有座位")
