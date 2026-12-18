"use strict";
/**
 * 安装后自检 / 首次体验报告
 *
 * 真跑一次签到与派喵判定（两者幂等：已签/已派只会如实报状态，不会重复领取），
 * 然后展示：结果、当前定时、推送是否就绪、日志在哪、怎么改时间。
 * 由 install.ps1 在安装末尾自动调用；之后可随时手动重跑。
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { loadSchedule } = require("./wb_schedule");
const { loadConfig, feishuStatus, dingtalkStatus } = require("./wb_notify");

const SKILL = path.join(__dirname, "..");
const LOG_DIR = process.env.WB_REPORT_LOG_DIR || path.join(SKILL, "logs");
const REPORT_DIR = path.join(SKILL, "reports");
const SEP = "────────────────────────────────────";
const pad = (n) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const stripTs = (s) => String(s || "").replace(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\s*/, "");

function runScript(name) {
  const r = spawnSync(process.execPath, [path.join(__dirname, name)], {
    encoding: "utf8", timeout: 90000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  });
  const out = `${r.stdout || ""}`.trim();
  const lines = out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return { status: r.status, last: lines.length ? lines[lines.length - 1] : "", out };
}

function friendlyError(msg) {
  let m = String(msg || "").replace(/^失败：/, "");
  if (m.includes("endpoint.json")) return "WorkBuddy 桌面端未运行（请先打开 WorkBuddy 并登录，再重跑本命令）";
  if (m.includes("登录态已失效")) return "WorkBuddy 登录态已过期（请重新登录 WorkBuddy 后再试）";
  if (m.includes("无法连接")) return "连不上 WorkBuddy 本地通道（请重启 WorkBuddy 后再试）";
  if (m.includes("超时")) return "与 WorkBuddy 本地通道通信超时（请重启 WorkBuddy 后再试）";
  return m;
}

function checkinVerdict(r) {
  const last = stripTs(r.last) || "（脚本没有输出）";
  if (last.includes("签到成功")) return "✅ " + last.replace(/^.*?签到成功/, "签到成功");
  if (last.includes("今日已签到")) return "✅ 今日已签到（此前已签，无需重复领取）";
  if (last.startsWith("失败：") || /失败：/.test(last)) return "⚠️ " + friendlyError(last.replace(/^.*?失败：/, ""));
  return "⚠️ " + last;
}

function travelVerdict(r) {
  const last = stripTs(r.last) || "（脚本没有输出）";
  if (last.includes("领取成功")) return "✅ " + last.replace(/^.*?领取成功/, "领取成功");
  if (last.includes("已派出")) return "✅ " + last.replace(/^.*?已派出/, "已派出");
  if (last.includes("旅行中")) return "⏳ " + last;
  if (last.includes("今日已派过")) return "✅ 今日已派喵（今日名额已用完，明日 0 点后自动再派）";
  if (last.includes("失败：")) return "⚠️ " + friendlyError(last.replace(/^.*?失败：/, ""));
  return "⚠️ " + last;
}

function pushStatusLine() {
  const cfg = loadConfig();
  const list = [
    { name: "飞书", st: feishuStatus(), on: cfg.feishu.enabled },
    { name: "钉钉", st: dingtalkStatus(), on: cfg.dingtalk.enabled },
  ];
  const online = list.filter((x) => x.st.connected && x.st.openId !== "");
  const usable = list.filter((x) => x.on && x.st.connected && (x.st.openId !== ""));
  const off = list.filter((x) => x.st.connected && x.st.openId !== "" && !x.on).map((x) => x.name);
  const notConn = list.filter((x) => !x.st.connected || x.st.openId === "").map((x) => x.name);

  if (usable.length) {
    let s = "✅ 已启用：" + usable.map((x) => x.name).join(" + ");
    if (notConn.length) s += "；未连接：" + notConn.join("、") + "（已跳过）";
    return s;
  }
  if (list.some((x) => x.on)) {
    return "⏭ 已启用但未连接：" + notConn.join("、") + "（已跳过；连接后运行 node scripts/setup_notify.js）";
  }
  if (online.length) {
    return `⏭ 已连接 ${online.map((x) => x.name).join("、")}，但推送未开启（运行 node scripts/setup_notify.js）`;
  }
  return "⏭ 未连接飞书 / 钉钉，已跳过（不影响签到；连接后运行 node scripts/setup_notify.js）";
}

function main() {
  const checkin = runScript("wb_checkin.js");
  const travel = runScript("wb_travel.js");
  const s = loadSchedule();
  const pushLine = pushStatusLine();

  const L = [];
  L.push("【WorkBuddy 签到助手 · 安装自检】");
  L.push(SEP);
  L.push("签到测试   " + checkinVerdict(checkin));
  L.push("派喵测试   " + travelVerdict(travel));
  L.push("推送状态   " + pushLine);
  L.push(SEP);
  L.push("当前定时");
  L.push("  签到   每天 " + s.checkinTimes.join("、") + "（幂等，可多时间点兜底）");
  L.push("  派喵   每 " + s.travelIntervalMinutes + " 分钟自动判定（该派就派、到家就领）");
  L.push("  推送   每天 " + s.summaryAt + " 汇总一次；签到/派喵有结果时也会即时推");
  L.push(SEP);
  L.push("记录保存在本地");
  L.push("  签到日志  " + path.join(LOG_DIR, "checkin.log"));
  L.push("  派喵日志  " + path.join(LOG_DIR, "travel.log"));
  L.push("  巡检日志  " + path.join(LOG_DIR, "daily.log"));
  L.push("  汇总归档  " + path.join(REPORT_DIR, today() + ".md") + "（有推送/汇总时生成）");
  L.push(SEP);
  L.push("时间不满意？");
  L.push("  直接对 WorkBuddy 说「把签到时间改成 09:30」");
  L.push("  或运行：node scripts/set_schedule.js");
  L.push("  查看/修改推送：node scripts/setup_notify.js");
  L.push("");

  process.stdout.write(L.join("\n") + "\n");
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}
}

try { main(); } catch (e) {
  process.stdout.write("首次自检异常：" + (e && e.message ? e.message : String(e)) + "\n");
}
