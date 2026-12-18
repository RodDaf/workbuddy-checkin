"use strict";
/**
 * 修改定时设置（写入 config/schedule.json，并重注册 Windows 计划任务）
 *
 * 用法：
 *   node scripts/set_schedule.js                         交互问答（直接回车保留当前值）
 *   node scripts/set_schedule.js --checkin 09:30,21:00 --summary 21:00 --travel 10
 *   node scripts/set_schedule.js --no-apply              只写配置，不重注册计划任务
 *
 * 在 WorkBuddy 对话里说「把签到时间改成 09:30」也可以让它运行本脚本。
 */
const path = require("path");
const readline = require("readline");
const { spawnSync } = require("child_process");
const { loadSchedule, saveSchedule, isValidTime } = require("./wb_schedule");

const args = process.argv.slice(2);
const NO_APPLY = args.includes("--no-apply");

function getFlagValues(name) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && i + 1 < args.length) out.push(args[i + 1]);
    else if (args[i].startsWith(name + "=")) out.push(args[i].slice(name.length + 1));
  }
  return out;
}
function hasFlag(name) {
  return args.some((a) => a === name || a.startsWith(name + "="));
}

function parseTimes(str) {
  const parts = String(str).split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  const bad = parts.filter((t) => !isValidTime(t));
  if (bad.length) return { err: `时间格式不对：${bad.join("、")}（要 24 小时制 HH:MM，如 09:30）` };
  const uniq = Array.from(new Set(parts)).sort();
  if (!uniq.length) return { err: "至少保留一个签到时间" };
  return { times: uniq };
}

function applyTasks() {
  if (NO_APPLY) { console.log("（--no-apply：未重注册计划任务）"); return true; }
  if (process.platform !== "win32") {
    console.log("（非 Windows：只保存了 schedule.json，计划任务未更新）");
    return true;
  }
  const installer = path.join(__dirname, "..", "install.ps1");
  const skillDir = path.join(__dirname, "..");
  const r = spawnSync(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer, "-UpdateTriggers", "-SkillDir", skillDir],
    { stdio: "inherit", windowsHide: true }
  );
  if (r.status !== 0) {
    console.log("");
    console.log("⚠️ 计划任务未更新（可能缺少权限）。请以管理员身份打开 PowerShell 后运行：");
    console.log(`  powershell -ExecutionPolicy Bypass -File "${installer}" -UpdateTriggers`);
    return false;
  }
  return true;
}

function summaryText(s) {
  return `签到 ${s.checkinTimes.join("、")}｜汇总 ${s.summaryAt}｜派喵每 ${s.travelIntervalMinutes} 分钟`;
}

async function interactive(cur) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((res) => {
    try { rl.question(q, (a) => res(String(a || "").trim())); } catch { res(""); }
  });
  const out = Object.assign({}, cur);
  try {
    for (let i = 0; i < 3; i++) {
      const a = await ask(`签到时间（多个用逗号分隔，回车保留 ${cur.checkinTimes.join(",")}）：`);
      if (!a) { out.checkinTimes = cur.checkinTimes; break; }
      const p = parseTimes(a);
      if (!p.err) { out.checkinTimes = p.times; break; }
      console.log("  " + p.err);
      if (i === 2) throw new Error(p.err);
    }
    for (let i = 0; i < 3; i++) {
      const a = await ask(`每日汇总推送时间（回车保留 ${cur.summaryAt}）：`);
      if (!a) { out.summaryAt = cur.summaryAt; break; }
      if (isValidTime(a)) { out.summaryAt = a; break; }
      console.log("  时间格式不对，要 HH:MM（如 18:30）");
      if (i === 2) throw new Error("汇总时间格式不对");
    }
    for (let i = 0; i < 3; i++) {
      const a = await ask(`派喵检查间隔（分钟，回车保留 ${cur.travelIntervalMinutes}）：`);
      if (!a) { out.travelIntervalMinutes = cur.travelIntervalMinutes; break; }
      const n = Number(a);
      if (Number.isInteger(n) && n >= 1 && n <= 1440) { out.travelIntervalMinutes = n; break; }
      console.log("  请输入 1–1440 的整数分钟");
      if (i === 2) throw new Error("派喵间隔不是有效分钟数");
    }
  } finally {
    try { rl.close(); } catch {}
  }
  return out;
}

(async () => {
  const cur = loadSchedule();
  let next = Object.assign({}, cur);

  if (hasFlag("--checkin")) {
    const vals = getFlagValues("--checkin");
    const p = parseTimes(vals.join(","));
    if (p.err) { console.log("错误：" + p.err); process.exit(1); }
    next.checkinTimes = p.times;
  }
  if (hasFlag("--summary")) {
    const v = getFlagValues("--summary")[0] || "";
    if (!isValidTime(v)) { console.log("错误：--summary 要 HH:MM（如 18:30）"); process.exit(1); }
    next.summaryAt = v;
  }
  if (hasFlag("--travel")) {
    const n = Number(getFlagValues("--travel")[0]);
    if (!Number.isInteger(n) || n < 1 || n > 1440) { console.log("错误：--travel 要 1–1440 的整数分钟"); process.exit(1); }
    next.travelIntervalMinutes = n;
  }
  if (!hasFlag("--checkin") && !hasFlag("--summary") && !hasFlag("--travel")) {
    next = await interactive(cur);
  }

  const saved = saveSchedule(next);
  console.log("");
  console.log("已保存：" + summaryText(saved));
  applyTasks();
})();
