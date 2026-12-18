# 推送到钉钉（一步步）

本工具推送到钉钉，**只走 WorkBuddy 的「钉钉」连接器自带的官方 CLI `dws`**（dingtalk-workspace-cli）：不配 webhook、不建机器人、不保存任何密钥或 ID。

## 前置条件

- 已安装并登录 WorkBuddy 桌面端
- WorkBuddy 里已连接「钉钉」连接器

## 步骤

### 第 1 步：在 WorkBuddy 里连接钉钉

1. 打开 WorkBuddy 桌面端
2. 打开 WorkBuddy 的「连接器」面板（左侧「专家·技能·连接器」）
3. 搜索「钉钉」，点「连接」
4. 按提示登录钉钉并授权（用你自己的钉钉账号）
5. 回到 WorkBuddy，确认钉钉连接器显示已连接

> 连接后 WorkBuddy 会自动装好 `dws` 并完成登录，不需要你自己装任何东西。

### 第 2 步：运行推送设置向导

```powershell
cd "$env:USERPROFILE\.workbuddy\skills\workbuddy-checkin"
node scripts\setup_notify.js
```

向导会检测连接状态：

```
  飞书   ...
  钉钉   ✅ 已连接
```

看到 `钉钉 ✅ 已连接` 后：

1. 问「启用钉钉推送？」→ 输入 `y` 回车
2. 问「现在发一条测试消息？」→ 输入 `y` 回车
3. 终端显示 `钉钉：✅ 已发送，请查看钉钉消息`，你的钉钉里会收到一条本人发来的 DING 消息

### 第 3 步：确认之后会收到什么

- **签到 / 派喵有结果时**：即时推一条小报告
- **每天 17:30**（可在 `config/schedule.json` 的 `summaryAt` 改）：推一条当日汇总

## 验证与排错

```powershell
# 看连接/登录状态
node scripts\wb_notify.js --status

# 只发一条钉钉测试消息
node scripts\wb_notify.js --dingtalk
```

| 提示 | 原因与处理 |
|---|---|
| `未找到 dws` | WorkBuddy 还没连钉钉。回到第 1 步连接；连接后 `dws` 由 WorkBuddy 自动安装 |
| `dws 未返回有效结果` | 钉钉连接器登录过期。WorkBuddy → 连接器 → 钉钉 → 重新连接 |
| `未取到本人的 openDingTalkId` | 先重跑 `node scripts\wb_notify.js --dingtalk`；仍不行说明 `dws` 版本变化，请反馈 issue |

## 关闭推送

重新运行 `node scripts\setup_notify.js`，在「启用钉钉推送？」时输入 `n`；
或把 `config\notify.json` 里的 `"dingtalk": { "enabled": false }` 改回 `false`。

## 原理（不涉及账号数据）

`scripts\wb_notify.js` 做三件事：

1. 跑 `dws contact user get-self --format json`，从结果里读当前登录者自己的 `openDingTalkId`
2. 用本人身份发一条应用内 DING（免费通道）：
   `dws ding message send-personal --users <自己的openDingTalkId> --type app --content <卡片> --format json -y`
3. `openDingTalkId` 每次运行时现取，不写入仓库，也不保存到配置文件
