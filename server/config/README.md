# 接入配置

聊天室管理端创建插件房后，会把「接入配置」整块返回给管理员。把它保存成本目录下的
`integration.json`（不要提交到公开仓库），本服务启动时自动读取。

```bash
# 1) 保存接入配置
cp config/integration.example.json config/integration.json
$EDITOR config/integration.json

# 2) 下载聊天室验签公钥（在 server/ 目录执行）
curl --fail http://127.0.0.1:4430/chat_room_server/plugin-jwt-public-key \
  -o config/plugin_jwt.pub.pem

# 3) 启动
go run .
```

字段说明见 `../../docs/ONLINE.md` 与 ChatRoomGameDemo 的《接入教程》。

## 本机现在用的就是围棋 demo 的那一套

`plugin_config.json` + `integration.json` + `plugin_jwt.pub.pem` 当前与 ChatRoomGameDemo 的 `weiqiGame/config/` 一致：

| 项 | 值 |
| --- | --- |
| 监听地址 | `:8090`（围棋 demo 的 `addr`） |
| 房间号 | `20000` |
| 接入方 | `intg_F4TcQdlgXfF0fvl5` |
| 密钥版本 | `4` |
| 桥接密钥 / 兑换凭证 | 同围棋 demo（`exchangeSecret` 为空） |
| 验签公钥 | 与围棋 demo 完全一致（md5 `cde075bfaf18a84ead4f55b19a68c7e4`） |
| 聊天室 | `http://localhost:4300`（围棋 demo 的本地地址） |

两个注意点：

1. **本地 4300 没起也能连**：这套密钥属于线上聊天室 `https://101.132.143.148`（它的公钥与 demo 公钥一致）。
   如果本机没有 4300 的本地聊天室/隧道，直接用另一份配置跑：

   ```bash
   cd server
   TOWER_INTEGRATION=config/integration.remote.json go run .
   # 或等价地：go run . -chatroom https://101.132.143.148
   ```

   房间 20000 的配置会随 `hello_ack` 打印在日志里（`title:本地测试1`、`template:embed`、`canvasRatio:16:9`）。
2. **同一房间只保留一条桥接连接**：本服务连上 20000 之后，再启动围棋 demo 会把这条连接顶掉（反之亦然）。
   要在同一房间对比两个游戏，先把其中一个停掉。

| 文件 | 内容 | 是否需要保密 |
| --- | --- | --- |
| `plugin_config.json` | 本服务部署参数（端口、页面目录、单局时长） | 否 |
| `integration.json` | 房间号、接入方 ID、桥接密钥、兑换凭证 | 是（仅服务端） |
| `plugin_jwt.pub.pem` | 聊天室验签公钥 | 否（可公开） |
