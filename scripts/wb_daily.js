"use strict";
/**
 * WorkBuddy 每日自动巡检（纯脚本，由 Windows 计划任务 WorkBuddyDailyAuto 调用）
 *
 * 每天两次触发（08:00 / 17:30），每次做：
 *   1. 幂等补一次签到（万一 WorkBuddy 自动化那次没跑）
 *   2. 幂等跑一次派喵自动判定（该派就派、到家就领）
 *   3. 17:30 那次，额外推一份「当日汇总」小卡片到钉钉（一天只推一份）
 *   4. 汇总里带「漏签」统计：近 7 天哪些自然日没有任何本地签到记录，
 *      昨日漏签单独提醒。判定由 wb_report.js 的 missedCardLines() 负责，
 *      会用签到连续天数反证，避免把「手动签到但脚本没跑」误报成漏签。
 *
 * 默认汇总时间 17:30：赶在常见下班关机前，避免晚间任务根本跑不到。
 * 目标机器作息不同可用环境变量 WB_DAILY_SUMMARY_AT=HH:MM 调整。
 *
 * 为什么还要它：事件触发的报告只告诉你「刚刚发生了什么」，这份是「今天整体怎样」，
 * 并且把签到/派喵再兜一遍底。全部幂等，重复跑不会重复领、不会重复推。
 *
 * 用法：
 *   node wb_daily.js             正常巡检（17:30 及之后会推汇总）
 *   node wb_daily.js --dry-run   只读演练：不执行签到/派送、不推送，只打印卡片
 *
 * 约束：stdout 保持单行结论；不接触登录令牌；日志不含凭据。
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { sendReport, localDay, balanceLine, missedCardLines } = require("./wb_report");
const { loadSchedule } = require("./wb_schedule");

const SCHEDULE = loadSchedule();

const SCRIPTS = __dirname;
const SKILL = path.join(SCRIPTS, "..");
const LOG_DIR = process.env.WB_REPORT_LOG_DIR || path.join(SKILL, "logs");
const LEDGER = process.env.WB_REPORT_LEDGER_PATH || path.join(LOG_DIR, "credits.json");
const NODE = process.execPath;
const DRY = process.argv.includes("--dry-run");
// 汇总时间阈值（HH:MM，本地时间）：读 config/schedule.json 的 summaryAt，
// 可用环境变量 WB_DAILY_SUMMARY_AT 临时覆盖（调试/测试用）。
// 读取顺序：环境变量 > schedule.json > 17:30
const SUMMARY_AT = process.env.WB_DAILY_SUMMARY_AT || SCHEDULE.summaryAt || "17:30";
const SUMMARY_MIN = (() => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(SUMMARY_AT);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 17 * 60 + 30;
})();
const SEP = "──────────────";

const pad = (n) => String(n).padStart(2, "0");
const fmtSec = (n) => {
  n = Math.max(0, Math.floor(n));
  return `${pad(Math.floor(n / 3600))}:${pad(Math.floor(n % 3600 / 60))}:${pad(n % 60)}`;
};

function audit(msg) {
  const d = new Date();
  const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(path.join(LOG_DIR, "daily.log"), `[${ts}] ${msg}\n`, "utf8"); } catch {}
}
function readText(p) { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } }
function readJson(p, fb) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fb; } }

function runScript(name, args) {
  const r = spawnSync(NODE, [path.join(SCRIPTS, name), ...(args || [])], {
    encoding: "utf8", timeout: 90000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
  });
  const out = (r.stdout || "").trim();
  return { ok: r.status === 0, last: out.split("\n").filter(Boolean).pop() || "", out };
}

function getStatus() {
  const r = runScript("wb_travel.js", ["--status"]);
  const i = r.out.indexOf("{");
  if (i < 0) return {};
  try { return (JSON.parse(r.out.slice(i)).data) || {}; } catch { return {}; }
}

function checkinLine(day) {
  const txt = readText(path.join(LOG_DIR, "checkin.log"));
  const re = new RegExp("\\[" + day + " [^\\]]*\\] 签到成功！\\+(\\d+) 积分，连续 (\\d+) 天", "g");
  let m, last = null;
  while ((m = re.exec(txt)) !== null) last = m;
  if (last) return `✅ +${last[1]} 积分 · 连续 ${last[2]} 天`;
  return "今日已签到（幂等命中）";
}

function travelLine(day) {
  const txt = readText(path.join(LOG_DIR, "travel.log"));
  const re = new RegExp("\\[" + day + " [^\\]]*\\] 领取成功 \\+(\\d+) 积分", "g");
  let m, last = null;
  while ((m = re.exec(txt)) !== null) last = m;
  if (last) return `✅ 已领取 +${last[1]} 积分`;
  const sent = new RegExp("\\[" + day + " [^\\]]*\\] 已派出 Buddy").test(txt);
  return sent ? "已派出，等待回家" : "本日暂无领取记录";
}

function stateLine(d) {
  const now = Math.floor(Date.now() / 1000);
  const offset = (d.server_now || now) - now;
  const left = (d.arrive_at || 0) - (now + offset);
  const place = (d.location && d.location.name) || "咖啡馆";
  const reward = d.reward_credit != null ? `+${d.reward_credit}` : "?";
  if (d.state === "traveling") return `旅行中（${place}），剩 ${fmtSec(left)}，本期预计 ${reward} 分`;
  if (d.state === "arrived") return "已到家，等待自动领取";
  if (d.daily_limit_reached) return "今日名额已用完，明日 00:00 后自动派出";
  return "空闲，下次唤醒自动派出";
}

function failCount(day) {
  const txt = readText(path.join(LOG_DIR, "report.log"));
  const re = new RegExp("\\[" + day + " [^\\]]*\\][^\\n]*/ 失败 →", "g");
  return (txt.match(re) || []).length;
}

function buildCard(ledger, day, d, ctx) {
  const t = ledger.days[day] || { checkin: 0, travel: 0, total: 0 };
  return [
    `【WorkBuddy 每日自动巡检】${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    SEP,
    `今日   签到 +${t.checkin} ｜ 派喵 +${t.travel} ｜ 合计 +${t.total}`,
    `累计   +${ledger.total} 积分（脚本统计，仅签到+派喵）`,
    `余额   ${balanceLine()}`,
    SEP,
    `签到   ${ctx.checkin}`,
    `派喵   ${ctx.travel}`,
    `状态   ${ctx.state}`,
    `失败   ${ctx.fails} 次`,
    ...missedCardLines(day),      // 漏签（含昨日未运行提醒），只在 17:30 汇总里出现
    SEP,
    "自动   " + "每天 " + SCHEDULE.checkinTimes.join(" / ") + " 巡检；派喵每 " + SCHEDULE.travelIntervalMinutes + " 分钟判定",
  ].join("\n");
}

function main() {
  const d = new Date(), day = localDay();

  // dry-run 绝不执行写动作：签到 / 派送可能真领奖，只读状态即可
  const checkin = DRY ? { ok: true, last: "（dry-run 未执行）" } : runScript("wb_checkin.js");
  const travel = DRY ? { ok: true, last: "（dry-run 未执行）" } : runScript("wb_travel.js");
  const st = getStatus();
  const ledger = readJson(LEDGER, { total: 0, days: {} });

  const ctx = {
    checkin: checkinLine(day),
    travel: travelLine(day),
    state: stateLine(st),
    fails: failCount(day),
  };
  const card = buildCard(ledger, day, d, ctx);

  if (DRY) {
    process.stdout.write("=== DRY RUN 汇总卡片（未执行签到/派送、未推送）===\n" + card + "\n");
    process.stdout.write(`=== 动作结果 ===\n签到：${checkin.last}\n派喵：${travel.last}\n状态：${ctx.state}\n`);
    return;
  }

  const doSummary = (d.getHours() * 60 + d.getMinutes()) >= SUMMARY_MIN;
  audit(`签到=${checkin.last} | 派喵=${travel.last} | 汇总=${doSummary ? "推送" : "未到点"}`);

  if (!doSummary) {
    process.stdout.write(`巡检完成（未到汇总时间）；签到：${checkin.last}；派喵：${travel.last}\n`);
    return;
  }

  const r = sendReport({
    source: "每日汇总", action: "自动巡检", ok: true,
    eventKey: "daily:" + day,           // 一天只推一份，重复触发被抑制
    cardOverride: () => card,           // 复用去重 / 归档 / 钉钉推送，不另写一套
  });
  process.stdout.write(`巡检完成；汇总推送${r.ok ? "成功" : (r.skipped ? "跳过（" + r.reason + "）" : "失败（" + r.reason + "）")}\n`);
}

try { main(); } catch (e) {
  audit("巡检异常：" + (e && e.message ? e.message : String(e)));
  process.stdout.write("失败：每日巡检异常（" + (e && e.message ? e.message : String(e)) + "）\n");
  process.exit(1);
}
