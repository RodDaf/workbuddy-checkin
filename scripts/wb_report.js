"use strict";
/**
 * WorkBuddy 积分小报告（签到 + 派喵 共用）· B 方案小卡片
 *
 * 职责：
 *   1. 生成一张纯文本小卡片（成功 / 失败都生成）
 *   2. 本地留档 reports/YYYY-MM-DD.md，任何情况下都写
 *   3. 推送：经 wb_notify.js 走 WorkBuddy 连接器自带的官方 CLI（飞书 lark-cli / 钉钉 dws）
 *   4. 维护脚本累计积分账本 logs/credits.json（标注「脚本统计，非账户余额」）
 *
 * 重要约束：
 *   - 本模块绝不向 stdout 写任何内容。调用方（签到 / 派喵脚本）的 stdout
 *     仍是「最后一行结论」，现有自动化 prompt 依赖这一点，不能破坏。
 *   - 所有异常都被吞掉并记入 logs/report.log，绝不影响主流程的签到 / 派送。
 *   - 幂等命中（今日已签到 / 旅行中 / 今日已派过）由调用方决定不调用本模块，
 *     避免每 5 分钟刷屏。
 *   - 同一失败签名当天只推一次，避免桌面端没开时每 5 分钟推一条。
 *
 * 环境变量：
 *   WB_REPORT_PUSH=0        关闭推送（调试用，仍写本地归档）
 *   WB_NOTIFY_CONFIG        覆盖推送配置文件路径
 *   WB_REPORT_LOG_DIR       覆盖日志目录
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { sendCard } = require("./wb_notify");

const SKILL = path.join(__dirname, "..");
const LOG_DIR = process.env.WB_REPORT_LOG_DIR || path.join(SKILL, "logs");
const REPORT_DIR = process.env.WB_REPORT_ARCHIVE_DIR || path.join(SKILL, "reports");
const LEDGER_PATH = process.env.WB_REPORT_LEDGER_PATH || path.join(LOG_DIR, "credits.json");
const CHECKIN_LOG = path.join(LOG_DIR, "checkin.log");
const DAILY_LOG = path.join(LOG_DIR, "daily.log");
const MISSED_WINDOW = Math.max(1, Number(process.env.WB_MISSED_WINDOW_DAYS || 7) || 7);
const BALANCE_JS = path.join(__dirname, "wb_balance.js");
const SEP = "──────────────";

const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (d) => `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fullStamp = (d) => `${dayKey(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function loadJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; }
}
function saveJson(p, v) {
  try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2), "utf8"); } catch {}
}
function audit(msg) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, "report.log"), `[${fullStamp(new Date())}] ${msg}\n`, "utf8");
  } catch {}
}
function emptyLedger(day) {
  return {
    since: day, total: 0, by_source: { checkin: 0, travel: 0 }, days: {},
    seen: [], backfilled: [], failPushed: [],
    // 签到积分「入账」与「报告推送」解耦：回填和成功报告可能都碰到同一笔 +100，
    // 用这个数组保证当天签到只入账一次，但成功卡片照常推送。
    checkinAccounted: [],
  };
}
function addCredit(ledger, day, sourceKey, credit) {
  if (!ledger.days[day]) ledger.days[day] = { checkin: 0, travel: 0, total: 0 };
  ledger.days[day][sourceKey] += credit;
  ledger.days[day].total += credit;
  ledger.by_source[sourceKey] = (ledger.by_source[sourceKey] || 0) + credit;
  ledger.total += credit;
}

/**
 * 回填：报告启用前，今天的签到可能已经成功（如 09:40 +100）。
 * 从 checkin.log 里按当天日期读取「签到成功！+N 积分」，让「今日」一栏不漏账。
 * 只回填签到（当天签到不可能再成功第二次），不回填派喵领取（当天可能还没发生）。
 * 每个自然日只做一次。
 */
function backfillToday(ledger, day) {
  if (ledger.backfilled.includes(day)) return;
  let sum = 0;
  try {
    const txt = fs.readFileSync(CHECKIN_LOG, "utf8");
    const re = new RegExp("\\[" + day + " [^\\]]*\\] 签到成功！\\+(\\d+) 积分", "g");
    let m;
    while ((m = re.exec(txt)) !== null) sum += Number(m[1]) || 0;
  } catch {}
  if (sum > 0) {
    addCredit(ledger, day, "checkin", sum);
    // 关键：回填已把当天签到入账，标记后真实签到报告只推卡片、不再重复加分
    if (!ledger.checkinAccounted.includes(day)) ledger.checkinAccounted.push(day);
  }
  ledger.backfilled.push(day);
  audit(`账本回填 ${day} 签到 +${sum} 积分（来源 checkin.log）`);
}

/**
 * 账户总剩余积分（官方接口，只读）。失败时如实标注不可用，绝不编数字。
 * 同一次进程内复用结果，避免一张卡片查两次。
 */
let balanceCache = null;
function getBalance() {
  if (balanceCache) return balanceCache;
  let v = { ok: false, total: null, reason: "未查询" };
  try {
    const r = spawnSync(process.execPath, [BALANCE_JS], {
      encoding: "utf8", timeout: 12000, windowsHide: true, maxBuffer: 1024 * 1024,
    });
    const line = (r.stdout || "").trim().split("\n").filter(Boolean).pop();
    if (line) v = JSON.parse(line);
  } catch (e) { v = { ok: false, total: null, reason: e.message }; }
  balanceCache = v;
  return v;
}
function balanceLine() {
  const b = getBalance();
  return b.ok && Number.isFinite(b.total)
    ? `${b.total} 积分（账户总剩余 · 官方接口）`
    : `暂不可用（${b.reason || "接口异常"}）`;
}

/* ─────────────────────── 漏签检测 ───────────────────────
 * 口径（诚实优先，不能把「脚本没跑」直接当成「没签到」）：
 *   1. checkin.log 里出现「签到成功！」或「今日已签到」→ 当天已签到；
 *   2. 完全没有任何记录的日期先列为「疑似漏签」；
 *   3. 用签到接口返回的连续/累计天数做反证：若某无记录日夹在两次成功签到 A、B
 *      之间，且 streak(B) - streak(A) 恰好等于 A→B 的相隔天数，说明这段每天
 *      都签到了（很可能是手动签到或别的触发没写本地日志），剔除，避免误报；
 *   4. 末尾没有后续成功记录的日子（例如昨天）无法反证，保守保留为提醒。
 * 只看本地日志，不编造服务端数据；窗口默认近 7 天，可用 WB_MISSED_WINDOW_DAYS 调。
 */
function parseDayKey(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
function diffDays(a, b) { return Math.round((b.getTime() - a.getTime()) / 86400000); }

function missedCheckins(today) {
  const empty = { window: MISSED_WINDOW, since: today, days: [], top: [], more: 0, yesterday: null };
  const t = parseDayKey(today);
  if (!t) return empty;

  let txt = "";
  try { txt = fs.readFileSync(CHECKIN_LOG, "utf8"); } catch {}
  const signed = new Set(), failed = new Set(), successes = [];
  let first = null;
  const lineRe = /\[(\d{4}-\d{2}-\d{2})[^\]]*\]([^\n]*)/g;
  let m;
  while ((m = lineRe.exec(txt)) !== null) {
    const day = m[1], body = m[2] || "";
    if (!first || day < first) first = day;
    if (/签到成功！/.test(body)) {
      signed.add(day);
      const s = /连续\s*(\d+)\s*天/.exec(body);
      if (s) successes.push({ day, streak: Number(s[1]) });
    } else if (/今日已签到/.test(body)) {
      signed.add(day);                 // 服务端确认已签，也算「当天没漏」
    } else if (/失败：/.test(body)) {
      failed.add(day);
    }
  }
  successes.sort((a, b) => a.day.localeCompare(b.day));

  // 巡检日志：用来区分「整天没开机」和「开机了但签到失败」
  const dailyRuns = new Set();
  try {
    const dt = fs.readFileSync(DAILY_LOG, "utf8");
    for (const x of dt.matchAll(/\[(\d{4}-\d{2}-\d{2})[^\]]*\]/g)) dailyRuns.add(x[1]);
  } catch {}

  const winStartKey = dayKey(addDays(t, -(MISSED_WINDOW - 1)));
  const start = first ? (first > winStartKey ? first : winStartKey) : today;
  const yesterdayKey = dayKey(addDays(t, -1));
  const days = [];
  for (let d = parseDayKey(start); d && d < t; d = addDays(d, 1)) {
    const k = dayKey(d);
    if (signed.has(k)) continue;

    // 连续天数反证：这段区间若每天都签了，就不算漏签
    let A = null, B = null;
    for (const s of successes) if (s.day < k) A = s; else if (!B && s.day > k) B = s;
    if (A && B && Number.isFinite(A.streak) && Number.isFinite(B.streak)) {
      const gap = diffDays(parseDayKey(A.day), parseDayKey(B.day));
      if (gap > 0 && B.streak - A.streak === gap) continue;
    }

    const reason = failed.has(k)
      ? "签到失败"
      : (dailyRuns.has(k) ? "巡检已跑但未签到" : "未运行（未开机）");
    days.push({ date: k, reason });
  }

  return {
    window: MISSED_WINDOW,
    since: start,
    days,
    top: days.slice(-5),
    more: Math.max(0, days.length - 5),
    yesterday: days.find((x) => x.date === yesterdayKey) || null,
  };
}

/** 给汇总卡片用的漏签行；无漏签时只占一行，有漏签时最多三行。 */
function missedCardLines(today) {
  const r = missedCheckins(today);
  const short = (k) => k.slice(5);
  if (!r.days.length) return [`漏签   近 ${r.window} 天 0 天 ✅`];
  const L = [];
  const list = r.top.map((x) => short(x.date)).join(" ");
  L.push(`漏签   近 ${r.window} 天 ${r.days.length} 天｜${list}${r.more ? ` …(+${r.more})` : ""}`);
  if (r.yesterday) {
    L.push(`昨日   ⚠️ ${short(r.yesterday.date)} ${r.yesterday.reason}，若未手动签到则已过期`);
  }
  L.push("口径   按本地签到日志 + 连续天数推断，手动签到可能不在日志里");
  return L;
}

function buildCard(evt, ledger, today, d) {
  const L = [];
  L.push(`【WorkBuddy 积分小报告】${clock(d)}`);
  L.push(SEP);
  L.push(`来源   ${evt.source}`);
  L.push(`动作   ${evt.action}`);
  L.push(`结果   ${evt.ok ? "✅ 成功" : "❌ 失败"}`);
  if (evt.ok) {
    L.push(`本次   ${Number.isFinite(evt.credit) ? `+${evt.credit} 积分` : (evt.creditText || "—")}`);
  } else {
    L.push(`原因   ${evt.error || "未知错误"}`);
    L.push(`影响   ${evt.impact || "本轮未成功，下次唤醒自动重试"}`);
  }
  L.push(`今日   签到 +${today.checkin} ｜ 派喵 +${today.travel} ｜ 合计 +${today.total}`);
  L.push(`累计   +${ledger.total} 积分（脚本统计，仅签到+派喵）`);
  L.push(`余额   ${balanceLine()}`);
  L.push(SEP);
  for (const [k, v] of (evt.lines || [])) L.push(`${k}   ${v}`);
  L.push(`异常   ${evt.ok ? "无" : "见上"}`);
  return L.join("\n");
}

function archive(day, card, d) {
  try {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.appendFileSync(
      path.join(REPORT_DIR, `${day}.md`),
      `## ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}\n\n\`\`\`\n${card}\n\`\`\`\n\n`,
      "utf8"
    );
  } catch (e) { audit("本地归档失败：" + e.message); }
}

function pushNotify(card) {
  if (process.env.WB_REPORT_PUSH === "0") return { ok: false, skipped: true, reason: "WB_REPORT_PUSH=0" };
  try {
    const r = sendCard(card);
    if (r.skipped) return { ok: false, skipped: true, reason: r.reason || "未启用推送" };
    if (r.ok) return { ok: true };
    return { ok: false, reason: r.reason || "推送失败" };
  } catch (e) {
    return { ok: false, reason: e && e.message ? e.message : String(e) };
  }
}

/**
 * 生成并发送一份小报告。同步执行，返回 { ok, skipped, reason }。
 *
 * evt = {
 *   source:     "签到" | "派喵",
 *   action:     "每日签到" | "领取奖励" | "派出 Buddy" ...
 *   ok:         true | false,
 *   credit:     本次到账积分（数字，仅成功且有实际到账时给）,
 *   creditText: 无到账时的说明（如派出动作写「本期预计 +7 积分」）,
 *   eventKey:   去重键，如 "checkin:2026-11-13"（同一天同一事件不重复计入累计）,
 *   error:      失败原因,
 *   impact:     失败影响,
 *   lines:      [["连续", "34 天"], ["下一步", "..."]],
 * }
 */
function sendReport(evt) {
  try {
    const d = new Date(), day = dayKey(d);
    const ledger = loadJson(LEDGER_PATH, emptyLedger(day));
    // 兼容旧结构缺字段
    if (!ledger.by_source) ledger.by_source = { checkin: 0, travel: 0 };
    if (!ledger.days) ledger.days = {};
    if (!ledger.seen) ledger.seen = [];
    if (!ledger.backfilled) ledger.backfilled = [];
    if (!ledger.failPushed) ledger.failPushed = [];
    if (!ledger.checkinAccounted) ledger.checkinAccounted = [];
    if (!Number.isFinite(ledger.total)) ledger.total = 0;

    backfillToday(ledger, day);

    const sourceKey = evt.source === "签到" ? "checkin" : "travel";
    const key = evt.eventKey || "";

    // 成功事件按 eventKey 去重：既防重复计入累计，也防重复推送
    if (evt.ok && key) {
      if (ledger.seen.includes(key)) {
        saveJson(LEDGER_PATH, ledger);
        audit(`成功报告已处理过，抑制重复：${key}`);
        return { ok: false, skipped: true, reason: "同一事件已报告过" };
      }
      ledger.seen.push(key);
      if (Number.isFinite(evt.credit)) {
        // 当天签到若已被回填入账，只推成功卡片、不重复计分；其余来源正常累加
        const accounted = sourceKey === "checkin" && ledger.checkinAccounted.includes(day);
        if (!accounted) {
          addCredit(ledger, day, sourceKey, evt.credit);
          if (sourceKey === "checkin") ledger.checkinAccounted.push(day);
        }
      }
    }

    // 同一失败签名当天只报一次，防止桌面端没开时每 5 分钟一条
    let sig = "";
    if (!evt.ok) {
      sig = `${day}|${sourceKey}|${String(evt.error || "").slice(0, 80)}`;
      if (ledger.failPushed.includes(sig)) {
        saveJson(LEDGER_PATH, ledger);
        audit(`失败报告已处理过，抑制重复：${sig}`);
        return { ok: false, skipped: true, reason: "同一失败当天已报告过" };
      }
    }

    const today = ledger.days[day] || { checkin: 0, travel: 0, total: 0 };
    // cardOverride 可以是字符串或 (ctx) => string；让「每日汇总」这类自定义版式
    // 复用同一套去重 / 归档 / 推送 / 账本逻辑，不必另写一套推送代码
    const card = typeof evt.cardOverride === "function"
      ? evt.cardOverride({ ledger, today, day, date: d })
      : (evt.cardOverride || buildCard(evt, ledger, today, d));
    archive(day, card, d);

    const r = pushNotify(card);
    // 失败签名不论推送结果都记：推不出去也不反复重试刷屏，本地归档与 report.log 已留痕
    if (sig) ledger.failPushed.push(sig);
    saveJson(LEDGER_PATH, ledger);
    audit(`${evt.source} / ${evt.action} / ${evt.ok ? "成功" : "失败"} → 推送 ${r.ok ? "成功" : (r.skipped ? "跳过(" + r.reason + ")" : "失败(" + r.reason + ")")}`);
    return r;
  } catch (e) {
    audit("报告模块异常：" + (e && e.message ? e.message : String(e)));
    return { ok: false, reason: "报告模块异常" };
  }
}

const localDay = () => dayKey(new Date()); // 本地自然日，不能用 UTC（北京时间凌晨会差一天）

module.exports = { sendReport, localDay, balanceLine, getBalance, missedCheckins, missedCardLines };
