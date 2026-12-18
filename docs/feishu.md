# 推送到飞书（一步步）

本工具推送到飞书，**只走 WorkBuddy 的「飞书」连接器自带的官方 CLI `lark-cli`**：不配 webhook、不建机器人、不保存任何密钥或 ID。

## 前置条件

- 已安装并登录 WorkBuddy 桌面端
- WorkBuddy 里已连接「飞书」连接器

## 步骤

### 第 1 步：在 WorkBuddy 里连接飞书

1. 打开 WorkBuddy 桌面端
2. 打开 WorkBuddy 的「连接器」面板（左侧「专家·技能·连接器」）
3. 搜索「飞书」，点「连接」
4. 按提示在浏览器里登录并授权（用你自己的飞书账号）
5. 回到 WorkBuddy，确认飞书连接器显示已连接

> 连接后 WorkBuddy 会自动装好 `lark-cli` 并完成授权，不需要你自己装任何东西。

### 第 2 步：运行推送设置向导

```powershell
cd "$env:USERPROFILE\.workbuddy\skills\workbuddy-checkin"
node scripts\setup_notify.js
```

向导会先检测连接状态：

```
【WorkBuddy 签到助手 · 推送设置】
推送走 WorkBuddy 连接器的官方 CLI：飞书 = lark-cli，钉钉 = dws；不保存任何密钥。

  飞书   ✅ 已连接
  钉钉   ❌ 未连接：...
```

看到 `飞书 ✅ 已连接` 后：

1. 问「启用飞书推送？」→ 输入 `y` 回车
2. 问「现在发一条测试消息？」→ 输入 `y` 回车
3. 终端显示 `飞书：✅ 已发送，请查看飞书消息`，你的飞书里会收到一条来自 WorkBuddy 飞书应用的消息

### 第 3 步：确认之后会收到什么

- **签到 / 派喵有结果时**：即时推一条小报告（当天同一事件只推一次）
- **每天 17:30**（可在 `config/schedule.json` 的 `summaryAt` 改）：推一条当日汇总

## 验证与排错

```powershell
# 看连接/登录状态
node scripts\wb_notify.js --status

# 只发一条飞书测试消息
node scripts\wb_notify.js --feishu
```

| 提示 | 原因与处理 |
|---|---|
| `未找到 lark-cli` | WorkBuddy 还没连飞书。回到第 1 步连接；连接后 `lark-cli` 会自动出现在 `%USERPROFILE%\.workbuddy\binaries\node\cli-connector-packages\` |
| `lark-cli auth status 未返回有效结果` | 飞书连接器授权过期。WorkBuddy → 连接器 → 飞书 → 重新授权 |
| 发送失败含 `permission` / `scope` / `Unauthorized` | 连接器授权失效或权限不足，重新连接飞书后再试 |

## 关闭推送

重新运行 `node scripts\setup_notify.js`，在「启用飞书推送？」时输入 `n`；
或把 `config\notify.json` 里的 `"feishu": { "enabled": false }` 改回 `false`。

## 原理（不涉及账号数据）

`scripts\wb_notify.js` 做三件事：

1. 跑 `lark-cli auth status`，从结果里读当前授权用户自己的 `openId`
2. 以 WorkBuddy 飞书应用的 bot 身份，给自己发一条私聊消息：
   `lark-cli im +messages-send --as bot --user-id <自己的openId> --text <卡片>`
3. 若 bot 身份被飞书拒绝，会退回 `--as user` 再试一次

`openId` 每次运行时现取，不写入仓库，也不保存到配置文件。
