# WorkBuddy 桌面端本地 IPC（wbipc）协议参考

本文件是排错与重写脚本时用的协议底稿。正常签到**不需要**读它 — 直接跑
`scripts/wb_checkin.js` 即可。仅当脚本报「未找到 endpoint.json」「握手被拒绝」
「无法连接本地通道」且确认桌面端在运行时，才需要回到这里核对协议是否随版本变更。

## 1. 端点发现

`~/.workbuddy/wbipc/endpoint.json`（Windows 下即 `%USERPROFILE%\.workbuddy\wbipc\endpoint.json`）：

```json
{ "endpoint": "\\\\.\\pipe\\wbipc-<id>", "ticket": "<ticket>" }
```

- `endpoint` 是命名管道名；`ticket` 是本次会话的引导密钥（每次桌面端启动重生成）。
- 文件不存在 ⇒ 桌面端未运行或从未启动过 ⇒ 直接放弃本次签到，等下次触发。
- 可用 `WORKBUDDY_CONFIG_DIR` 覆盖配置目录（脚本已支持，便于测试）。

## 2. 握手（HMAC-SHA256 三段式）

1. 客户端 → `session_hello`
   ```json
   { "type": "session_hello", "protocol_min": 1, "protocol_max": 1,
     "client_nonce": "<base64url(32 随机字节)>",
     "ticket_id": "<sha256(ticket) 十六进制前 16 位>",
     "client": { "kind": "cli", "id": "workbuddy-checkin", "version": "1" } }
   ```
2. 服务端 → `session_challenge`，含 `server_nonce`、`server_proof`。
   客户端**必须**先验服务端：`proof("server", transcript) === server_proof`，不匹配则中止。
3. 客户端 → `session_prove` `{ "type": "session_prove", "client_proof": "<proof>" }`
4. 服务端 → `session_hello_ack` ⇒ 会话就绪，可发 RPC。
5. 失败时服务端返回 `session_hello_error`，带 `code`。

### proof 计算

```
key = ticket
msg = LPconcat([
  role === "server" ? "wbipc-s" : "wbipc-c",
  String(protocol),        // "1"
  endpoint,                // 完整管道路径 "\\\\.\\pipe\\wbipc-<id>"
  clientNonce,
  serverNonce              // hello 阶段为空字符串
])
proof = base64url(HMAC-SHA256(key, msg))
```

`LPconcat` = 每段先写 4 字节大端长度前缀，再写 UTF-8 字节，最后整体拼接。

传输帧：每行一个 JSON（`\n` 结尾），双工。

## 3. 调用后端代理

- 枚举管道：`broker/ListPipes`（可见管道随版本变化，v5.7.7 实测为
  `wb.entitlement`、`wb.request`）。
- 取通道：`broker/GetPipe { pipe: "wb.request" }` → `{ "channel": "c:wb.request" }`
- 发起 HTTP（由客户端本体补 Authorization 等身份头）：
  ```json
  { "jsonrpc": "2.0", "id": 1,
    "method": "c:wb.request/http.fetch",
    "mode": "call",
    "params": { "method": "POST", "path": "/v2/billing/meter/checkin-status",
                "headers": { "content-type": "application/json" },
                "body_b64": "<base64(JSON)>" } }
  ```
  响应为 `{ status, headers, body_b64 }`，`body_b64` 需 base64 解码回 JSON。
- 无 body 的请求可省略 `body_b64`/`content-type`。

## 4. 业务端点

| 用途 | 方法 | 路径 |
|---|---|---|
| 查询签到状态 | POST | `/v2/billing/meter/checkin-status` |
| 领取每日签到 | POST | `/v2/billing/meter/daily-checkin` |

返回语义：`code === 0` 成功；`code === 10001` = 今天已签到（幂等兜底，重复触发安全）；
HTTP 401/403 = 登录态失效，需重新登录。

⚠️ 坑：`checkin-status` 返回的 `data.today_checked_in` **不可靠** —— 实测刚签到完仍为
`false`，所以不能只靠它判断，必须以 `daily-checkin` 的 `code=10001` 作为幂等兜底。

## 5. 排错对照表

| 现象 | 判断 | 处理 |
|---|---|---|
| `未找到 wbipc/endpoint.json` | 桌面端未运行 | 跳过，等下次触发 |
| `无法连接 WorkBuddy 本地通道` | 管道已失效（端点文件过期） | 重启桌面端后重试 |
| `本地通道握手被拒绝 (code)` | 协议版本变了 | 核对本文档流程，必要时重抓协议 |
| `服务端校验失败` | proof 算法不符 | 核对 LPconcat / role 前缀 |
| `登录态已失效 (HTTP 401/403)` | 需重新登录 | 打开 WorkBuddy 登录后重试 |
| `与本地通道通信超时` | 桌面端卡住 | 重启桌面端 |

## 6. 为什么不用「直接解密令牌」

v5.7+ 登录态以 at-rest 加密落盘（`$wbEncrypted`），解密密钥由客户端运行时持有。
外部脚本离线解密不可行；即使可行，令牌也等同账号密码，落地即风险。
走 wbipc 代理则令牌不落地、不解密、不回显，与用户在应用内点「签到」等价。
