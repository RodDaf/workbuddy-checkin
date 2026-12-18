"use strict";
/**
 * WorkBuddy 旅行 Buddy 自动派送 / 自动领取（wbipc 本地通道，零依赖）
 *
 * 原理：与 wb_checkin.js 一致。v5.7+ 登录令牌 at-rest 加密，外部无法离线解密；
 * 本脚本不接触令牌，改走桌面端自带的 wbipc → wb.request/http.fetch 代理，
 * 由客户端本体附加身份头，等价于在应用内点「派出去 / 领取奖励」。
 *
 * 官方规则（活动页活动规则原文，2026-11-13 核对）：
 *   - 旅行时长由系统在 [1, 4] 小时区间随机确定，单次奖励 [5, 10] 积分随机
 *   - 每位用户每日可派 Buddy 1 次，达上限后当日不再可派，按自然日重置
 *   - Buddy 回家后须在下一次主动发起旅行之前领取奖励，逾期未领视为放弃
 * 因此状态机严格按 arrived -> claim -> idle -> depart 顺序，绝不跳过领取。
 *
 * 服务端 travel/status 是真值，含 state / arrive_at / server_now / reward_credit /
 * daily_limit_reached。本地不保存任何状态，重启、休眠、关机后重新查询即可，
 * 避免本地时间戳漂移导致误判。
 *
 * 用法：
 *   node wb_travel.js             自动判定（推荐，幂等，可高频重复执行）
 *   node wb_travel.js --status    只看旅行状态原始 JSON，不做任何写操作
 *   node wb_travel.js --claim     强制领取（调试用）
 *   node wb_travel.js --depart    强制派出（调试用，会消耗当日名额）
 *   node wb_travel.js --help
 *
 * 环境变量：
 *   WB_TRAVEL_LOG_DIR       日志目录（默认 <skill>/logs）
 *   WORKBUDDY_CONFIG_DIR    WorkBuddy 配置目录（默认 ~/.workbuddy）
 *   WB_TRAVEL_LOCATION_ID   派送地点 id（默认 1 咖啡馆；1~4 奖励与时长区间相同）
 *   WB_DUMP=1               打印接口原始响应
 *
 * 退出码 0 = 正常（含幂等命中、等待中）；1 = 失败。日志不含任何凭据。
 */
const fs = require("fs");
const path = require("path");
const net = require("net");
const os = require("os");
const crypto = require("crypto");
const { sendReport, localDay } = require("./wb_report");
const SOURCE = "派喵";

const CONFIG_DIR = process.env.WORKBUDDY_CONFIG_DIR || path.join(os.homedir(), ".workbuddy");
const EP_PATH = path.join(CONFIG_DIR, "wbipc", "endpoint.json");
const LOG_DIR = process.env.WB_TRAVEL_LOG_DIR || path.join(__dirname, "..", "logs");
const LOG_PATH = path.join(LOG_DIR, "travel.log");
const LOCATION_ID = Number(process.env.WB_TRAVEL_LOCATION_ID || 1);

// 代理对 /v2/... 与不带前缀的路径都能规范化，两个都试以兼容版本差异
const P_STATUS = ["/v2/activity/growth/buddy/travel/status", "/activity/growth/buddy/travel/status"];
const P_CLAIM = ["/v2/activity/growth/buddy/travel/claim", "/activity/growth/buddy/travel/claim"];
const P_DEPART = ["/v2/activity/growth/buddy/travel/depart", "/activity/growth/buddy/travel/depart"];

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  process.stdout.write([
    "WorkBuddy 旅行 Buddy 自动派送 / 领取",
    "",
    "  node wb_travel.js            自动判定（幂等，可高频重复执行）",
    "  node wb_travel.js --status   只看状态，不做写操作",
    "  node wb_travel.js --claim    强制领取（调试）",
    "  node wb_travel.js --depart   强制派出（调试，消耗当日名额）",
    "",
    "环境变量：WB_TRAVEL_LOG_DIR、WORKBUDDY_CONFIG_DIR、WB_TRAVEL_LOCATION_ID、WB_DUMP=1",
    "退出码：0=正常（含等待中/幂等命中），1=失败",
    "",
  ].join("\n"));
  process.exit(0);
}

function log(msg) {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  const ts = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const line = `[${ts}] ${msg}`;
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(LOG_PATH, line + "\n", "utf8"); } catch {}
  return line;
}
// done 的第二个参数是一份小报告；旅行中 / 幂等命中 / --status 不传，就不推送
// stdout 约定：最后一行永远是结论；上面一行 [日志] 告知本机日志文件位置
function done(msg, rep) {
  if (rep) sendReport(rep);
  if (!process.argv.includes("--status")) process.stdout.write(`[日志] ${LOG_PATH}\n`);
  process.stdout.write(msg + "\n");
  process.exit(0);
}
function fail(msg) {
  log(msg);
  sendReport({
    source: SOURCE, action: "自动派送 / 领取", ok: false, error: msg,
    impact: "本轮未成功；下次唤醒（5 分钟内）自动重试，奖励领取窗口宽到下次派出前",
  });
  process.stdout.write(`[日志] ${LOG_PATH}\n`);
  process.stdout.write(msg + "\n");
  process.exit(1);
}

if (!fs.existsSync(EP_PATH)) fail("失败：未找到 wbipc/endpoint.json（WorkBuddy 桌面端未运行？）");
const EP = JSON.parse(fs.readFileSync(EP_PATH, "utf8"));
const PIPE_PATH = "\\\\.\\pipe\\" + String(EP.endpoint).replace(/^\\\\\.\\pipe\\/, "");
const TICKET = EP.ticket;

const b64url = b => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha16 = s => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
function transcriptBuf(role, t) {
  const parts = [role === "server" ? "wbipc-s" : "wbipc-c", String(t.protocol), t.endpoint, t.clientNonce, t.serverNonce];
  const out = [];
  for (const p of parts) { const b = Buffer.from(p, "utf8"); const l = Buffer.alloc(4); l.writeUInt32BE(b.length, 0); out.push(l, b); }
  return Buffer.concat(out);
}
const proof = (role, t) => crypto.createHmac("sha256", TICKET).update(transcriptBuf(role, t)).digest("base64url");

const clientNonce = b64url(crypto.randomBytes(32));
let serverNonce = "";
const transcript = () => ({ protocol: 1, endpoint: PIPE_PATH, clientNonce, serverNonce });

const sock = net.connect({ path: PIPE_PATH });
let buf = Buffer.alloc(0);
let stage = "hello";
let nextId = 1;
const pending = new Map();
let channel = null;

function send(o) { sock.write(JSON.stringify(o) + "\n"); }
function rpc(method, params, mode) {
  const id = nextId++;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    const m = { jsonrpc: "2.0", id, method, params: params || {} };
    if (mode) m.mode = mode;
    send(m);
  });
}
function fetchProxy(method, p, bodyObj) {
  const params = { method, path: p, headers: {} };
  if (bodyObj !== undefined) {
    params.headers["content-type"] = "application/json";
    params.body_b64 = Buffer.from(JSON.stringify(bodyObj), "utf8").toString("base64");
  }
  return rpc(`${channel}/http.fetch`, params, "call");
}

const guard = setTimeout(() => fail("失败：与 WorkBuddy 本地通道通信超时"), 25000);
sock.on("error", e => fail("失败：无法连接 WorkBuddy 本地通道（" + e.message + "）"));
sock.on("connect", () => send({
  type: "session_hello", protocol_min: 1, protocol_max: 1,
  client_nonce: clientNonce, ticket_id: sha16(TICKET),
  client: { kind: "cli", id: "workbuddy-buddy-travel", version: "1" },
}));
sock.on("data", async chunk => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const i = buf.indexOf(10);
    if (i < 0) return;
    const line = buf.subarray(0, i).toString("utf8");
    buf = buf.subarray(i + 1);
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    try { await handle(msg); } catch (e) { fail("失败：" + (e && e.message ? e.message : String(e))); }
  }
});

async function handle(msg) {
  if (msg.type === "session_hello_error") return fail("失败：本地通道握手被拒绝（" + msg.code + "）");
  if (msg.type === "session_challenge" && stage === "hello") {
    serverNonce = msg.server_nonce || "";
    if (proof("server", transcript()) !== msg.server_proof) return fail("失败：本地通道服务端校验失败");
    stage = "prove";
    send({ type: "session_prove", client_proof: proof("client", transcript()) });
    return;
  }
  if (msg.type === "session_hello_ack") { stage = "ready"; return run(); }
  if (msg.jsonrpc !== undefined) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) return p.rej(new Error(msg.error.message || JSON.stringify(msg.error)));
    return p.res(msg.result);
  }
}

function b64json(b64) { try { return JSON.parse(Buffer.from(b64 || "", "base64").toString("utf8")); } catch { return null; } }
function dump(tag, r) {
  if (process.env.WB_DUMP) process.stdout.write("[raw " + tag + "] HTTP " + r.status + " " + JSON.stringify(b64json(r.body_b64)) + "\n");
}
async function callApi(method, paths, bodyObj) {
  let last = null;
  for (const p of paths) {
    const r = await fetchProxy(method, p, bodyObj);
    dump(method + " " + p, r);
    last = r;
    if (r.status !== 404) return r;
  }
  return last;
}
function checkAuth(r) {
  if (r.status === 401 || r.status === 403) fail("失败：登录态已失效（HTTP " + r.status + "），请打开 WorkBuddy 重新登录后重试");
}

async function getStatus() {
  const r = await callApi("GET", P_STATUS);
  checkAuth(r);
  if (!r || r.status !== 200) return fail("失败：查询旅行状态异常（HTTP " + (r ? r.status : "?") + "）");
  const body = b64json(r.body_b64) || {};
  if (body.code !== 0) return fail("失败：旅行状态接口 code=" + body.code + " msg=" + (body.msg || ""));
  return { data: body.data || {}, raw: body };
}

// 以服务端时间为准修正本机时钟偏移，输出「还剩多久」，不用本地倒计时当真值
function remainingOf(d) {
  const now = Math.floor(Date.now() / 1000);
  const offset = (d.server_now || now) - now;
  return (d.arrive_at || 0) - (now + offset);
}
function fmtSec(n) {
  n = Math.max(0, Math.floor(n));
  const p = x => String(x).padStart(2, "0");
  return p(Math.floor(n / 3600)) + ":" + p(Math.floor(n % 3600 / 60)) + ":" + p(n % 60);
}

async function doClaim() {
  const r = await callApi("POST", P_CLAIM, {});
  checkAuth(r);
  const b = (r && b64json(r.body_b64)) || {};
  if (b.code === 0) {
    const credit = (b.data && b.data.credit != null) ? b.data.credit : (b.data && b.data.reward_credit != null) ? b.data.reward_credit : "?";
    log(`领取成功 +${credit} 积分`);
    return { ok: true, credit };
  }
  // 幂等 / 无可领：不当失败，由后续 status 复核决定下一步
  log(`领取未产生新奖励（HTTP ${r ? r.status : "?"} code=${b.code != null ? b.code : "?"} msg=${b.msg || ""}）`);
  return { ok: false, msg: b.msg || "" };
}

async function doDepart() {
  const r = await callApi("POST", P_DEPART, { location_id: LOCATION_ID });
  checkAuth(r);
  const b = (r && b64json(r.body_b64)) || {};
  if (b.code !== 0) return { ok: false, msg: `HTTP ${r ? r.status : "?"} code=${b.code != null ? b.code : "?"} msg=${b.msg || ""}` };
  const st = await getStatus();
  const d = st.data;
  const left = fmtSec(remainingOf(d));
  const place = (d.location && d.location.name) || ("地点#" + LOCATION_ID);
  log(`已派出 Buddy → ${place}，预计 ${left} 后回家，本期奖励 ${d.reward_credit != null ? d.reward_credit : "?"} 积分`);
  return { ok: true, left, place, credit: d.reward_credit };
}

async function run() {
  const gp = await rpc("broker/GetPipe", { pipe: "wb.request" });
  channel = gp.channel;

  const st = await getStatus();
  if (process.argv.includes("--status")) return done("[状态] " + JSON.stringify(st.raw));

  if (process.argv.includes("--claim")) {
    const c = await doClaim();
    return done(c.ok ? `领取成功 +${c.credit} 积分` : "领取未产生新奖励（可能已领取或尚未到家）");
  }
  if (process.argv.includes("--depart")) {
    const d = await doDepart();
    return done(d.ok ? `已派出，预计 ${d.left} 后回家` : "失败：派送未成功（" + d.msg + "）");
  }

  const d = st.data;
  const state = d.state || "idle";

  if (state === "arrived") {
    // 硬规则：先领取，绝不跳过领取直接派下一次
    const c = await doClaim();
    const st2 = await getStatus();
    const d2 = st2.data;
    let dep = null;
    if (d2.state === "idle" && !d2.daily_limit_reached) dep = await doDepart();

    const place = (d.location && d.location.name) || "咖啡馆";
    const next = dep && dep.ok ? `已再派出，预计 ${dep.left} 后回家` : "今日名额已用完，明日 00:00 后自动派出";
    const msg = log(
      (c.ok ? `领取成功 +${c.credit} 积分` : "到家状态已处理，未产生新奖励") +
      (dep ? (dep.ok ? `；已再派出，预计 ${dep.left} 后回家` : `；暂未派出（${dep.msg}）`) : "；今日名额已用完，等次日 0 点重置")
    );
    // 幂等复核（已领取 / 未到家）不算成功也不算失败，不单独推报告
    const rep = c.ok ? {
      source: SOURCE, action: "领取奖励", ok: true,
      credit: Number.isFinite(Number(c.credit)) ? Number(c.credit) : undefined,
      creditText: Number.isFinite(Number(c.credit)) ? undefined : "+? 积分（接口未返回具体数值）",
      eventKey: "travel:claim:" + localDay(),
      lines: [
        ["Buddy", `${place} · 已回家`],
        ["下一步", next],
      ],
    } : null;
    return done(msg, rep);
  }

  if (state === "traveling") {
    const left = fmtSec(remainingOf(d));
    const place = (d.location && d.location.name) || "未知地点";
    return done(`旅行中（${place}），剩余 ${left}，本期预计 +${d.reward_credit != null ? d.reward_credit : "?"} 积分，无需操作`);
  }

  // idle
  if (d.daily_limit_reached) return done("今日已派过 1 次（官方每日上限 1 次），等次日 0 点重置");
  const dep = await doDepart();
  if (!dep.ok) return fail("失败：派送未成功（" + dep.msg + "）");
  const msg = log(`已派出 Buddy → ${dep.place}，预计 ${dep.left} 后回家，本期奖励 ${dep.credit != null ? dep.credit : "?"} 积分`);
  return done(msg, {
    source: SOURCE, action: "派出 Buddy", ok: true,
    creditText: `无（本期预计 +${dep.credit != null ? dep.credit : "?"} 积分，到家后到账）`,
    lines: [
      ["地点", dep.place],
      ["预计回家", `${dep.left} 后`],
      ["下一步", "到家后自动领取；官方每日仅可派 1 次"],
    ],
  });
}
