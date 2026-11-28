// Package rules 把浏览器那份规则内核（src/config.js + src/core/engine.js）搬进 Go。
//
// 做法：tools/bundle-rules.mjs 把两个源文件打成一个普通脚本 rules_bundle.js，
// 这里用 goja 加载它。服务端跑的就是**同一份规则源码**，不存在「Go 一份、JS 一份」
// 那种改了一边忘了另一边的双份真相问题。
//
// 约定：局面（game）永远是一个可以 JSON 序列化的普通对象。Go 侧不持有它，
// 每次操作都是「JSON 进 → 执行 → JSON 出」，所以断线重连、存档、回放天然支持。
package rules

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"sync"

	"github.com/dop251/goja"
)

//go:embed rules_bundle.js
var bundleJS string

// driverJS 是 Go 调用规则内核的窄接口。只暴露服务端需要的那几个动作，
// 参数/返回值全是 JSON 字符串 —— 跨语言边界不做复杂类型映射。
const driverJS = `(function () {
'use strict'
function parse(s) { return JSON.parse(s) }
function tail(g) { if (g.log && g.log.length > 60) g.log = g.log.slice(-60); return g }
globalThis.__rt = {
  create: function (optsJSON) {
    return JSON.stringify(tail(RULES.createGame(parse(optsJSON))))
  },
  // 掷骰：dice 由服务端决定（客户端无权指定）
  roll: function (stateJSON, dice) {
    var g = parse(stateJSON)
    g.events = []
    RULES.applyRoll(g, dice)
    return JSON.stringify({ game: tail(g), events: g.events })
  },
  // 含 R13 起飞保底：服务端只知道「该出几点」，具体几点由内核决定
  rollFor: function (stateJSON, seed) {
    var g = parse(stateJSON)
    return RULES.rollFor(g, RULES.makeRng(seed))
  },
  move: function (stateJSON, pieceId) {
    var g = parse(stateJSON)
    g.events = []
    var out = RULES.applyMove(g, pieceId)
    return JSON.stringify({ game: tail(g), events: g.events, hops: (out && out.hops) || [] })
  },
  autoPick: function (stateJSON) {
    return RULES.autoPick(parse(stateJSON)) || ''
  },
  sudden: function (stateJSON) {
    return !!RULES.isSuddenDeath(parse(stateJSON))
  }
}
})()`

// Step 是一次操作的产物：新局势 + 表现层要播的事件
type Step struct {
	Game   json.RawMessage `json:"game"`
	Events json.RawMessage `json:"events"`
	Hops   json.RawMessage `json:"hops,omitempty"`
}

// Engine 是规则内核的 Go 外壳。goja 的 Runtime 不是并发安全的，
// 所以所有调用串行化 —— 飞行棋一局只有几百次操作，这点开销可以忽略。
type Engine struct {
	mu  sync.Mutex
	vm  *goja.Runtime
	fns map[string]goja.Callable
}

func New() (*Engine, error) {
	vm := goja.New()
	vm.SetFieldNameMapper(nil) // 保持 JSON 原样，不做大小写映射
	if _, err := vm.RunString(bundleJS); err != nil {
		return nil, fmt.Errorf("规则内核加载失败：%w", err)
	}
	prog, err := goja.Compile("driver.js", driverJS, false)
	if err != nil {
		return nil, err
	}
	if _, err := vm.RunProgram(prog); err != nil {
		return nil, fmt.Errorf("驱动脚本加载失败：%w", err)
	}
	rtVal := vm.Get("__rt")
	if rtVal == nil {
		return nil, errors.New("驱动脚本没有注册 __rt")
	}
	rtObj := rtVal.ToObject(vm)
	e := &Engine{vm: vm, fns: map[string]goja.Callable{}}
	for _, name := range []string{"create", "roll", "rollFor", "move", "autoPick", "sudden"} {
		fn, ok := goja.AssertFunction(rtObj.Get(name))
		if !ok {
			return nil, fmt.Errorf("驱动脚本缺少 %s", name)
		}
		e.fns[name] = fn
	}
	return e, nil
}

// call 串行调用驱动函数。参数/返回值都是 string / int / bool 这类可直传的类型。
func (e *Engine) call(name string, args ...any) (goja.Value, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	vals := make([]goja.Value, len(args))
	for i, a := range args {
		vals[i] = e.vm.ToValue(a)
	}
	v, err := e.fns[name](goja.Undefined(), vals...)
	if err != nil {
		var ex *goja.Exception
		if errors.As(err, &ex) {
			return nil, errors.New(ex.String())
		}
		return nil, err
	}
	return v, nil
}

func (e *Engine) callJSON(name string, args ...any) (json.RawMessage, error) {
	v, err := e.call(name, args...)
	if err != nil {
		return nil, err
	}
	s := v.String()
	if !json.Valid([]byte(s)) {
		return nil, fmt.Errorf("%s 返回的不是 JSON", name)
	}
	return json.RawMessage(s), nil
}

// Create 造一局。opts 见 engine.js createGame：
// {seats:[颜色索引升序], names:[按座位顺序的名字], piecesPerPlayer}
func (e *Engine) Create(opts any) (json.RawMessage, error) {
	raw, err := json.Marshal(opts)
	if err != nil {
		return nil, err
	}
	return e.callJSON("create", string(raw))
}

// Roll 应用一次掷骰（dice 由服务端给）
func (e *Engine) Roll(state json.RawMessage, dice int) (*Step, error) {
	return e.step("roll", string(state), dice)
}

// Move 走子
func (e *Engine) Move(state json.RawMessage, pieceID string) (*Step, error) {
	return e.step("move", string(state), pieceID)
}

func (e *Engine) step(name string, args ...any) (*Step, error) {
	raw, err := e.callJSON(name, args...)
	if err != nil {
		return nil, err
	}
	st := &Step{}
	if err := json.Unmarshal(raw, st); err != nil {
		return nil, err
	}
	return st, nil
}

// RollFor 让内核决定点数（含 R13 起飞保底）。seed 由服务端用 crypto/rand 生成。
func (e *Engine) RollFor(state json.RawMessage, seed int64) (int, error) {
	v, err := e.call("rollFor", string(state), seed)
	if err != nil {
		return 0, err
	}
	return int(v.ToInteger()), nil
}

// AutoPick 托管自动选子
func (e *Engine) AutoPick(state json.RawMessage) (string, error) {
	v, err := e.call("autoPick", string(state))
	if err != nil {
		return "", err
	}
	return v.String(), nil
}

// IsSuddenDeath 终极之战（R14）
func (e *Engine) IsSuddenDeath(state json.RawMessage) (bool, error) {
	v, err := e.call("sudden", string(state))
	if err != nil {
		return false, err
	}
	return v.ToBoolean(), nil
}
