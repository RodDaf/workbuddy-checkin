# WorkBuddy 签到助手（自动签到 + 派喵 + 飞书/钉钉推送）

给 WorkBuddy 桌面端用的每日积分自动签到小工具：**签到、派喵（Buddy 旅行）自动派出/领取、签到结果保存本地日志、可选推送到飞书或钉钉**。

只用 WorkBuddy 客户端自带的本地通道与连接器 CLI：不碰登录令牌、不需要抓包/逆向密码、不保存任何账号信息。

> 仅支持 Windows（v1）。原理上依赖 WorkBuddy 桌面端运行且已登录，电脑关机/休眠时不执行。

---

## 30 秒安装

**方式 A：一行命令（推荐）**

在 PowerShell 里运行：

```powershell
irm https://raw.githubusercontent.com/RodDaf/workbuddy-checkin/main/install.ps1 | iex
```

**方式 B：下载 ZIP 双击装**

1. 打开 https://github.com/RodDaf/workbuddy-checkin → 点绿色 `Code` → `Download ZIP`
2. 解压后双击 `install.cmd`

**方式 C：git clone**

```powershell
git clone https://github.com/RodDaf/workbuddy-checkin.git "$env:USERPROFILE\.workbuddy\skills\workbuddy-checkin"
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.workbuddy\skills\workbuddy-checkin\install.ps1"
```

安装器会：把文件放到 `%USERPROFILE%\.workbuddy\skills\workbuddy-checkin\` → 注册计划任务 → 立刻跑一次**首次自检**（真测签到与派喵，都是幂等的，已签/已派只会如实报状态）。

### 前置条件

- Windows 10/11，已安装并登录 **WorkBuddy 桌面端**（安装时 WorkBuddy 需要在运行）
- Node.js（WorkBuddy 自带，一般无需另装）

---

## 装完会看到什么

```
【WorkBuddy 签到助手 · 安装自检】
────────────────────────────────────
签到测试   ✅ 今日已签到（此前已签，无需重复领取）
派喵测试   ✅ 今日已派喵（今日名额已用完，明日 0 点后自动再派）
推送状态   ⏭ 未连接飞书 / 钉钉，已跳过（不影响签到；连接后运行 node scripts/setup_notify.js）
────────────────────────────────────
当前定时
  签到   每天 08:00、17:30（幂等，可多时间点兜底）
  派喵   每 5 分钟自动判定（该派就派、到家就领）
  推送   每天 17:30 汇总一次；签到/派喵有结果时也会即时推
────────────────────────────────────
记录保存在本地
  签到日志  C:\Users\你\.workbuddy\skills\workbuddy-checkin\logs\checkin.log
  派喵日志  C:\Users\你\.workbuddy\skills\workbuddy-checkin\logs\travel.log
  巡检日志  ...\logs\daily.log
  汇总归档  ...\reports\2026-12-18.md（有推送/汇总时生成）
────────────────────────────────────
时间不满意？
  直接对 WorkBuddy 说「把签到时间改成 09:30」
  或运行：node scripts/set_schedule.js
```

- 提示「今日已签到」「今日已派喵」属于正常：接口幂等，不会重复领。
- 提示「未找到 wbipc/endpoint.json」= WorkBuddy 没开；「登录态已失效」= 重新登录 WorkBuddy。
- 积分活动由 WorkBuddy 官方决定，活动未开放时脚本会如实显示原因，不会编造数字。

---

## 默认定时与修改时间

默认（`config/schedule.json`）：

```json
{
  "checkinTimes": ["08:00", "17:30"],
  "summaryAt": "17:30",
  "travelIntervalMinutes": 5
}
```

| 项 | 默认 | 说明 |
|---|---|---|
| 签到巡检 | 每天 08:00、17:30 | 两次兜底；幂等，签过就跳过 |
| 派喵 | 每 5 分钟判断 | 该派就派、到家就领 |
| 每日汇总推送 | 17:30 | 以及签到/派喵有结果时的即时推送 |

**改时间**（保存后会自动重注册计划任务）：

```powershell
cd "$env:USERPROFILE\.workbuddy\skills\workbuddy-checkin"
node scripts\set_schedule.js
# 或直接指定：
node scripts\set_schedule.js --checkin 09:30,21:00 --summary 21:00 --travel 10
```

也可以在 WorkBuddy 对话里直接说「把签到时间改成 09:30」。

---

## 推送到飞书 / 钉钉（可选，不连也能用）

推送**只走 WorkBuddy 连接器的官方 CLI**，不配置 webhook、不保存密钥：

- 飞书 → `lark-cli`（WorkBuddy「飞书」连接器提供）
- 钉钉 → `dws`（WorkBuddy「钉钉」连接器提供）

步骤概要：

1. 打开 WorkBuddy →「连接器」（左侧「专家·技能·连接器」面板）→ 搜索「飞书」或「钉钉」→ 连接并按提示登录授权
2. 回到终端运行：

```powershell
cd "$env:USERPROFILE\.workbuddy\skills\workbuddy-checkin"
node scripts\setup_notify.js
```

向导会检测连接状态、让你选择开启哪个渠道，并发送一条测试消息。

详细图文步骤见 [docs/feishu.md](docs/feishu.md) 与 [docs/dingtalk.md](docs/dingtalk.md)。
没连接飞书/钉钉时，签到与派喵照常运行，推送自动跳过。

---

## 日志与归档

都在 `%USERPROFILE%\.workbuddy\skills\workbuddy-checkin\` 下：

| 路径 | 内容 |
|---|---|
| `logs\checkin.log` | 每次签到的结果（成功/已签/失败原因） |
| `logs\travel.log` | 派喵的派出、领取记录 |
| `logs\daily.log` | 每日巡检执行记录 |
| `logs\report.log` | 推送尝试记录（成功/跳过/失败原因） |
| `logs\credits.json` | 脚本统计的累计积分（非账户余额） |
| `reports\YYYY-MM-DD.md` | 每天的推送/汇总卡片归档 |

每次签到脚本结束时也会打印一行 `[日志] <checkin.log 路径>`。
积分活动、账号余额以 WorkBuddy 客户端内显示为准。

---

## 卸载

```powershell
cd "$env:USERPROFILE\.workbuddy\skills\workbuddy-checkin"
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
# 想连技能目录和日志一起删：
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall -RemoveFiles
```

卸载只移除计划任务；默认保留技能目录、配置、日志与归档。

---

## 常见问题

**Q：提示「未找到 wbipc/endpoint.json」**
WorkBuddy 桌面端没有运行。打开 WorkBuddy 并登录后重试；定时任务会在下一个时间点自动再试。

**Q：提示「本地通道握手被拒绝 / 无法连接本地通道」**
WorkBuddy 版本升级后本地通道变了，或进程卡住。先重启 WorkBuddy；仍不行说明客户端协议已更新，需要更新本工具。

**Q：能领多少积分？**
以 WorkBuddy 官方活动规则为准。脚本只负责调用签到/派喵接口，不保证每天一定有奖励；活动未开放时会显示原因。

**Q：我改了 schedule.json，为什么没按新时间切换？**
改完要运行 `node scripts\set_schedule.js`（它会顺带重注册任务），或手动执行
`powershell -ExecutionPolicy Bypass -File install.ps1 -UpdateTriggers`。

**Q：安装时提示计划任务注册失败（拒绝访问）**
用管理员身份打开 PowerShell，再执行：`powershell -ExecutionPolicy Bypass -File "<技能目录>\install.ps1" -UpdateTriggers`。

**Q：会不会上传我的数据？**
不会。脚本只写本地 `logs/`、`reports/`；推送只发给你自己配置的 WorkBuddy 飞书/钉钉连接器对应的本人账号。

---

## 原理与安全

- WorkBuddy v5.7+ 的登录令牌是 at-rest 加密的，外部无法离线解密。本工具**不读令牌、不解密**，而是读取桌面端启动时生成的 `%USERPROFILE%\.workbuddy\wbipc\endpoint.json`，走本地命名管道调用客户端内建的 `wb.request / http.fetch` 代理，由客户端本体为请求附加身份头——等价于在应用里点「签到」。
- 推送同理：只调用 WorkBuddy 连接器安装的 `lark-cli`（飞书）与 `dws`（钉钉），它们自己持有登录态。
- 本工具不是 WorkBuddy 官方作品；本地 IPC 与活动接口可能随客户端升级变化，升级后若失效请更新脚本或提 issue。
- 请遵守 WorkBuddy 用户协议，仅用于你自己的账号；不要用于多账号批量。

更多协议细节见 [references/wbipc-protocol.md](references/wbipc-protocol.md)。

## 免责声明

- 本项目是非官方开源工具，与 WorkBuddy、腾讯、字节跳动及其关联方**无任何关联**，未获其授权、认可或背书；相关名称与商标归各自权利人所有。
- 本项目代码由维护者借助 AI 工具生成并整理发布，**按“现状”提供，不附带任何明示或默示担保**。
- 本地 IPC 通道与签到接口可能随客户端升级而变化，本项目不保证长期可用；请遵守相关平台用户协议，**仅用于本人账号，禁止多账号批量、商用、代签或破解**。
- 使用本项目产生的全部风险由使用者自行承担。**完整条款见 [DISCLAIMER.md](DISCLAIMER.md)**；下载、安装或使用即视为同意该声明。

## 许可

[MIT](LICENSE)
