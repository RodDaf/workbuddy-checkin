---
name: workbuddy-checkin
display_name: WorkBuddy 签到助手
description: WorkBuddy 签到助手 —— 自动完成 WorkBuddy「Buddy 加油站」每日积分签到与派喵（Buddy 旅行）自动派出/领取，记录保存本地日志，可选经 WorkBuddy 连接器的官方 CLI 推送到飞书或钉钉。触发词：WorkBuddy 签到、Buddy 加油站、每日积分、签到领积分、自动签到、签到任务、派喵、自动派喵、check-in、credits。
agent_created: true
---

# WorkBuddy 签到助手

> 每日积分自动签到 + 派喵（Buddy 旅行）自动派出/领取；结果落本地日志，可选推送飞书/钉钉。

## 用途

- 每天自动完成 WorkBuddy「Buddy 加油站」签到（幂等，可多时间点兜底）
- 派喵：回来自动领取、空闲自动派出（每 5 分钟判断，每日上限 1 次）
- 签到/派喵结果写入本地日志；每天汇总推送到飞书 / 钉钉（可选，需 WorkBuddy 连接器已连接）

## 何时使用

用户提到 WorkBuddy 签到、Buddy 加油站、每日积分、签到领积分、自动签到、派喵、check-in、credits，
或需要查看/修改签到时间、配置飞书/钉钉推送时使用本技能。

## 执行方式

```bash
node scripts/wb_checkin.js          # 立即签到（幂等）
node scripts/wb_travel.js           # 立即做一次派喵判定（幂等）
node scripts/set_schedule.js        # 改签到/汇总/派喵时间（交互）
node scripts/setup_notify.js        # 配置飞书/钉钉推送（交互）
node scripts/firstrun.js            # 重跑首次自检报告
node scripts/wb_notify.js --status  # 看飞书/钉钉连接状态
node scripts/wb_daily.js --dry-run  # 只读演练：打印汇总卡片，不执行不推送
```

### 输出约定（给自动化取结论用）

- stdout **最后一行**永远是结论；上面可能有一行 `[日志] <绝对路径>`（告知日志位置）。
- 退出码 `0` = 成功或今日已签/已派；`1` = 失败（stdout 已含原因）。
- 可选参数：签到 `--status` 只看状态；派喵 `--status` 只看状态（均不写操作）。

| 最后一行关键词 | 含义 | 回报 |
|---|---|---|
| `签到成功` | 本次领取成功 | 成功，附积分与连续天数 |
| `今日已签到` | 幂等命中 | 成功（无需重复领取） |
| `失败：未找到 wbipc/endpoint.json` | 桌面端未运行 | 应用未运行，已跳过，下次触发再签 |
| `失败：无法连接 WorkBuddy 本地通道` | 端点过期/管道失效 | 提示重启 WorkBuddy 后重试 |
| `失败：登录态已失效` | 登录过期 | 提示打开 WorkBuddy 重新登录后重试 |
| 其它 `失败：` | 未知 | 原样回报原因，勿反复重试 |

失败时**不要**改用其他途径（不要找令牌、不要解密、不要驱动 GUI）。

## 定时配置（config/schedule.json）

```json
{ "checkinTimes": ["08:00", "17:30"], "summaryAt": "17:30", "travelIntervalMinutes": 5 }
```

- 计划任务触发点 = `checkinTimes ∪ {summaryAt}`；派喵每 `travelIntervalMinutes` 分钟。
- 改时间用 `node scripts/set_schedule.js`（会写配置并重注册计划任务），或在 WorkBuddy 里
  直接按用户给出的时间运行：
  `node scripts/set_schedule.js --checkin 09:30 --summary 20:00 --travel 10`

## 推送（飞书 / 钉钉）

- 只走 WorkBuddy 连接器的官方 CLI：飞书 = `lark-cli`，钉钉 = `dws`；不保存任何 ID/密钥。
- 开关在 `config/notify.json`（`{"feishu":{"enabled":false},"dingtalk":{"enabled":false}}`）。
- 未连接/未启用时自动跳过，不影响签到；引导用户看 `docs/feishu.md`、`docs/dingtalk.md` 或跑 `scripts/setup_notify.js`。

## 前置条件

- WorkBuddy 桌面端处于**运行且已登录**状态（依赖 `~/.workbuddy/wbipc/endpoint.json` 与本地命名管道）。
- Node.js（零依赖，仅用标准库；WorkBuddy 自带 `~/.workbuddy/binaries/node/versions/*/node.exe`）。

## 原理（一句话）

不碰登录令牌：读取 `~/.workbuddy/wbipc/endpoint.json`，走本地命名管道调用客户端内建的
`wb.request/http.fetch` 代理，由客户端本体附加身份头。协议细节见 `references/wbipc-protocol.md`。

## 文件结构

```
SKILL.md                       本说明
install.ps1 / install.cmd      一键安装（技能目录 + 计划任务 + 首次自检）
scripts/wb_checkin.js          签到主脚本
scripts/wb_travel.js           派喵自动派出 / 领取
scripts/wb_daily.js            每日巡检 + 汇总
scripts/wb_report.js           报告卡片 / 账本 / 漏签检测
scripts/wb_balance.js          账户积分余额查询（只读）
scripts/wb_notify.js           飞书/钉钉推送（经连接器官方 CLI）
scripts/setup_notify.js        推送设置向导
scripts/set_schedule.js        修改定时设置
scripts/wb_schedule.js         定时配置读写
scripts/firstrun.js            安装后自检 / 首次体验报告
config/notify.example.json     推送配置模板（实际 notify.json 本地生成，不进 git）
config/schedule.example.json   定时配置模板（实际 schedule.json 本地生成，不进 git）
docs/feishu.md / dingtalk.md   一步步连接与推送教程
logs/ · reports/               运行后生成：日志与每日归档
```

## 安全与合规

- 不读取、不解密、不落盘、不回显登录令牌；令牌只在客户端进程内被附加到请求头。
- 签到/派喵请求由客户端代理发往 WorkBuddy 官方接口；推送只调用 WorkBuddy 连接器安装的官方 CLI。
- 不修改 WorkBuddy 本体，不模拟破解，不上传任何凭据。
- 遵守 WorkBuddy 用户协议，保持每日一次的正常频率；仅用于本人账号。
