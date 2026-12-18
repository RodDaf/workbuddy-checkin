"use strict";
/**
 * WorkBuddy 账户积分余额（只读，wbipc 本地通道）
 *
 * 接口：POST /billing/meter/get-user-resource-summary  body {}
 *      注意：必须【不带 /v2 前缀】，带 /v2 会 404。
 * 返回：data.TotalCredits = 账户总剩余积分（字符串，可能带小数）
 *      网页端显示口径为 Math.floor(Number(TotalCredits))，这里保持一致。
 *
 * 由 wb_report.js 通过 spawnSync 调用，stdout 只输出一行 JSON：
 *   {"ok":true,"total":2653,"raw":"2653.33000127","package":"体验版"}
 *   {"ok":false,"reason":"..."}
 * 失败时也退出码 0，让报告模块优雅降级（显示「暂不可用」而不是编数字）。
 *
 * 约束：不接触登录令牌、不写日志、不推消息、不修改任何服务端状态。
 */
const fs = require("fs");
const path = require("path");
const net = require("net");
const os = require("os");
const crypto = require("crypto");

const CFG = path.join(os.homedir(), ".workbuddy", "wbipc", "endpoint.json");
const b64url = (b) => b.toString("base64url");
const sha16 = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);

function out(v) { process.stdout.write(JSON.stringify(v) + "\n"); process.exit(0); }

if (!fs.existsSync(CFG)) return out({ ok: false, reason: "未找到 wbipc/endpoint.json（桌面端未运行？）" });

let EP;
try { EP = JSON.parse(fs.readFileSync(CFG, "utf8")); } catch (e) { return out({ ok: false, reason: "endpoint.json 解析失败" }); }
const PIPE = "\\\\.\\pipe\\" + String(EP.endpoint).replace(/^\\\\\.\\pipe\\/, "");
const T = EP.ticket;

function tb(role, t) {
  const parts = [role === "server" ? "wbipc-s" : "wbipc-c", "1", t.endpoint, t.cn, t.sn];
  return Buffer.concat(parts.map((p) => {
    const b = Buffer.from(p, "utf8"), l = Buffer.alloc(4);
    l.writeUInt32BE(b.length, 0);
    return Buffer.concat([l, b]);
  }));
}
const pf = (role, t) => crypto.createHmac("sha256", T).update(tb(role, t)).digest("base64url");

let cn = b64url(crypto.randomBytes(32)), sn = "", stage = "hello", ch = null, buf = Buffer.alloc(0), id = 1;
const pend = new Map();
const sock = net.connect({ path: PIPE });

function send(o) { sock.write(JSON.stringify(o) + "\n"); }
function rpc(m, p, mode) {
  const i = id++;
  return new Promise((res, rej) => {
    pend.set(i, { res, rej });
    const q = { jsonrpc: "2.0", id: i, method: m, params: p || {} };
    if (mode) q.mode = mode;
    send(q);
  });
}
async function fetchProxy(method, p, bodyObj) {
  const params = { method, path: p, headers: {} };
  if (bodyObj !== undefined) {
    params.headers["content-type"] = "application/json";
    params.body_b64 = Buffer.from(JSON.stringify(bodyObj), "utf8").toString("base64");
  }
  return rpc(`${ch}/http.fetch`, params, "call");
}

sock.on("connect", () => send({
  type: "session_hello", protocol_min: 1, protocol_max: 1,
  client_nonce: cn, ticket_id: sha16(T),
  client: { kind: "cli", id: "workbuddy-balance", version: "1" },
}));
sock.on("error", (e) => out({ ok: false, reason: "无法连接本地通道：" + e.message }));
sock.on("data", async (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const i = buf.indexOf(10); if (i < 0) return;
    const line = buf.subarray(0, i).toString("utf8"); buf = buf.subarray(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    try {
      if (m.type === "session_hello_error") return out({ ok: false, reason: "握手被拒绝：" + m.code });
      if (m.type === "session_challenge" && stage === "hello") {
        sn = m.server_nonce || "";
        const t = { endpoint: PIPE, cn, sn };
        if (pf("server", t) !== m.server_proof) return out({ ok: false, reason: "服务端校验失败" });
        stage = "prove";
        send({ type: "session_prove", client_proof: pf("client", t) });
        return;
      }
      if (m.type === "session_hello_ack") {
        stage = "ready";
        const gp = await rpc("broker/GetPipe", { pipe: "wb.request" });
        ch = gp.channel;
        const r = await fetchProxy("POST", "/billing/meter/get-user-resource-summary", {});
        let body = null;
        try { body = JSON.parse(Buffer.from(r.body_b64 || "", "base64").toString("utf8")); } catch {}
        if (r.status !== 200 || !body || body.code !== 0 || !body.data) {
          return out({ ok: false, reason: `接口异常 HTTP ${r.status} code=${body && body.code}` });
        }
        const raw = String(body.data.TotalCredits ?? "");
        const n = Number(raw);
        if (!Number.isFinite(n)) return out({ ok: false, reason: "TotalCredits 非数字" });
        return out({
          ok: true, total: Math.max(0, Math.floor(n)), raw,
          package: body.data.SubscriptionPackageName || "",
        });
      }
      if (m.jsonrpc !== undefined) {
        const p = pend.get(m.id);
        if (p) { pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
      }
    } catch (e) { return out({ ok: false, reason: e.message }); }
  }
});
setTimeout(() => out({ ok: false, reason: "查询超时" }), 10000);
