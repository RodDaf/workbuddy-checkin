"use strict";
/**
 * WorkBuddy 每日积分签到（wbipc 本地通道 · v5.7+ 加密登录态适用）
 *
 * 原理：v5.7+ 登录令牌为 at-rest 加密，外部脚本无法离线解密。此处不接触令牌，
 * 而是通过 WorkBuddy 桌面端自身的本地 IPC（wbipc）调用其内建的
 * `wb.request/http.fetch` 代理：由客户端本体为请求附加 Authorization 等
 * 身份头，再转发到官方后端。等价于在应用内点「签到」，令牌全程不外泄。
 *
 * 流程：读 wbipc/endpoint.json -> HMAC 握手 -> GetPipe wb.request ->
 *       POST /v2/billing/meter/checkin-status -> 未签到则 POST daily-checkin
 *
 * 用法：
 *   node scripts/wb_checkin.js            正常签到（幂等，重复执行安全）
 *   node scripts/wb_checkin.js --status   只打印签到状态原始 JSON，不签到
 *   node scripts/wb_checkin.js --help     显示帮助
 * 环境变量：
 *   WB_CHECKIN_LOG_DIR   日志目录（默认 <skill>/logs）
 *   WORKBUDDY_CONFIG_DIR WorkBuddy 配置目录（默认 ~/.workbuddy）
 *   WB_DUMP=1            打印签到接口原始响应
 *
 * 输出：stdout 最后一行是结论，其上一行是 [日志] 路径；退出码 0=成功或今日已签，1=失败。
 *       日志不含任何凭据。
 */
const fs = require("fs");
const path = require("path");
const net = require("net");
const os = require("os");
const crypto = require("crypto");
const { sendReport, localDay } = require("./wb_report");
const SOURCE = "签到";

const CONFIG_DIR = process.env.WORKBUDDY_CONFIG_DIR || path.join(os.homedir(), ".workbuddy");
const EP_PATH = path.join(CONFIG_DIR, "wbipc", "endpoint.json");
// 脚本位于 <skill>/scripts/，日志默认写到 <skill>/logs/
const LOG_DIR = process.env.WB_CHECKIN_LOG_DIR || path.join(__dirname, "..", "logs");
const LOG_PATH = path.join(LOG_DIR, "checkin.log");

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  process.stdout.write([
    "WorkBuddy 每日积分签到（wbipc 本地通道）",
    "",
    "  node scripts/wb_checkin.js            正常签到（幂等）",
    "  node scripts/wb_checkin.js --status   只看签到状态，不签到",
    "  node scripts/wb_checkin.js --help     本帮助",
    "",
    "环境变量：WB_CHECKIN_LOG_DIR（日志目录）、WORKBUDDY_CONFIG_DIR（配置目录）、WB_DUMP=1（打印原始响应）",
    "退出码：0=成功或今日已签，1=失败",
    "",
  ].join("\n"));
  process.exit(0);
}

function log(msg) {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  const ts = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const line = `[${ts}] ${msg}`;
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(LOG_PATH, line + "\n", "utf8"); } catch {}
  return line;
}
// done 的第二个参数是一份小报告；幂等命中 / --status 不传，就不推送，避免刷屏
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
    source: SOURCE, action: "每日签到", ok: false, error: msg,
    impact: "本轮未签到；下次触发自动重试，当天首签前不影响积分",
  });
  process.stdout.write(`[日志] ${LOG_PATH}\n`);
  process.stdout.write(msg + "\n");
  process.exit(1);
}

if (!fs.existsSync(EP_PATH)) fail("失败：未找到 wbipc/endpoint.json（WorkBuddy 桌面端未运行？）");
const EP = JSON.parse(fs.readFileSync(EP_PATH, "utf8"));
const PIPE_PATH = "\\\\.\\pipe\\" + String(EP.endpoint).replace(/^\\\\\.\\pipe\\/, "");
const TICKET = EP.ticket;

const b64url = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha16 = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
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
sock.on("error", (e) => fail("失败：无法连接 WorkBuddy 本地通道（" + e.message + "）"));
sock.on("connect", () => send({
  type: "session_hello", protocol_min: 1, protocol_max: 1,
  client_nonce: clientNonce, ticket_id: sha16(TICKET),
  client: { kind: "cli", id: "workbuddy-checkin", version: "1" },
}));
sock.on("data", async (chunk) => {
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

async function run() {
  const gp = await rpc("broker/GetPipe", { pipe: "wb.request" });
  channel = gp.channel;

  const st = await fetchProxy("POST", "/v2/billing/meter/checkin-status", {});
  const stBody = b64json(st.body_b64) || {};
  if (st.status === 401 || st.status === 403) return fail("失败：登录态已失效（HTTP " + st.status + "），请打开 WorkBuddy 重新登录后重试");
  if (st.status !== 200) return fail("失败：查询签到状态异常（HTTP " + st.status + "）");
  const d = stBody.data || {};
  if (process.argv.includes("--status")) return done("[状态] " + JSON.stringify(stBody));
  if (d.today_checked_in === true) return done(log("今日已签到，无需重复领取"));

  const r = await fetchProxy("POST", "/v2/billing/meter/daily-checkin", {});
  const rb = b64json(r.body_b64) || {};
  if (process.env.WB_DUMP) process.stdout.write("[raw] HTTP " + r.status + " " + JSON.stringify(rb) + "\n");
  if (r.status === 401 || r.status === 403) return fail("失败：登录态已失效（HTTP " + r.status + "），请打开 WorkBuddy 重新登录后重试");
  if (r.status === 400 && JSON.stringify(rb).includes("10001")) return done(log("今日已签到，无需重复领取（接口返回已签到）"));
  if (rb.code === 0) {
    const credit = rb.data && rb.data.credit != null ? rb.data.credit : "?";
    const streak = rb.data && rb.data.streak_days != null ? rb.data.streak_days : "?";
    const n = Number(credit);
    const msg = log(`签到成功！+${credit} 积分，连续 ${streak} 天`);
    return done(msg, {
      source: SOURCE, action: "每日签到", ok: true,
      credit: Number.isFinite(n) ? n : undefined,
      creditText: Number.isFinite(n) ? undefined : "+? 积分（接口未返回具体数值）",
      eventKey: "checkin:" + localDay(),
      lines: [
        ["连续", `${streak} 天`],
        ["下一步", "明日自动再签，每日 +100 积分"],
      ],
    });
  }
  if (rb.code === 10001) return done(log("今日已签到，无需重复领取（接口返回已签到）"));
  return fail("失败：签到未成功（HTTP " + r.status + " code=" + (rb.code != null ? rb.code : "?") + " msg=" + (rb.msg || "") + "）");
}
