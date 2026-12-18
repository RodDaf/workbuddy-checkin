"use strict";
/**
 * WorkBuddy 推送适配（飞书 / 钉钉）
 *
 * 只走 WorkBuddy 连接器自带的官方 CLI：
 *   飞书 -> lark-cli（@larksuite/cli，由 WorkBuddy「飞书」连接器安装并授权）
 *   钉钉 -> dws（dingtalk-workspace-cli，由 WorkBuddy「钉钉」连接器安装并授权）
 *
 * 不使用 webhook，不保存账号 ID / 密钥 / openId；收件人 ID 每次运行时从 CLI 读取。
 * 任一渠道不可用只跳过该渠道，不影响签到主流程。
 *
 * 命令行：
 *   node scripts/wb_notify.js --status     查看两个渠道的可用/登录状态
 *   node scripts/wb_notify.js --test       向已启用的渠道发一条测试消息
 *   node scripts/wb_notify.js --feishu     只测飞书
 *   node scripts/wb_notify.js --dingtalk   只测钉钉
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");

const SKILL_DIR = path.join(__dirname, "..");
const CONFIG_PATH = process.env.WB_NOTIFY_CONFIG || path.join(SKILL_DIR, "config", "notify.json");
const CLI_PKG_DIR = path.join(
  os.homedir(),
  ".workbuddy",
  "binaries",
  "node",
  "cli-connector-packages"
);
const TEST_TEXT =
  "【WorkBuddy 签到助手】推送测试\n如果你收到这条消息，说明推送渠道已配置成功。";

function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")); } catch {}
  return {
    feishu: { enabled: !!(cfg.feishu && cfg.feishu.enabled) },
    dingtalk: { enabled: !!(cfg.dingtalk && cfg.dingtalk.enabled) },
  };
}

function saveConfig(cfg) {
  const v = {
    feishu: { enabled: !!(cfg && cfg.feishu && cfg.feishu.enabled) },
    dingtalk: { enabled: !!(cfg && cfg.dingtalk && cfg.dingtalk.enabled) },
  };
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(v, null, 2) + "\n", "utf8");
  return v;
}

/* ───────────────────── CLI 定位 ───────────────────── */

function whichSync(name) {
  const cmd = process.platform === "win32" ? "where.exe" : "which";
  const r = spawnSync(cmd, [name], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  if (r.status !== 0) return null;
  const first = `${r.stdout || ""}`.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return first || null;
}

function jsFromShim(shim) {
  try {
    const txt = fs.readFileSync(shim, "utf8");
    const m = txt.match(/(%dp0%[\\/])?node_modules[\\/][^"\r\n]+?\.js/i);
    if (!m) return null;
    const rel = m[0].replace(/^%dp0%[\\/]/i, "").replace(/\//g, path.sep);
    const p = path.join(path.dirname(shim), rel);
    return fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

function findLarkCli() {
  const env = process.env.WB_LARK_BIN;
  if (env) {
    if (!fs.existsSync(env)) return { error: "WB_LARK_BIN 不存在：" + env };
    return /\.[cm]?js$/i.test(env) ? { type: "node", path: env } : { type: "exe", path: env };
  }
  const runJs = path.join(CLI_PKG_DIR, "node_modules", "@larksuite", "cli", "scripts", "run.js");
  if (fs.existsSync(runJs)) return { type: "node", path: runJs };
  const shim = whichSync("lark-cli");
  if (shim) {
    if (/\.(cmd|bat)$/i.test(shim)) {
      const js = jsFromShim(shim);
      if (js) return { type: "node", path: js };
    }
    return { type: "exe", path: shim };
  }
  return null;
}

function findDwsCli() {
  const env = process.env.WB_DWS_BIN;
  if (env) {
    if (!fs.existsSync(env)) return { error: "WB_DWS_BIN 不存在：" + env };
    return /\.[cm]?js$/i.test(env) ? { type: "node", path: env } : { type: "exe", path: env };
  }
  const js = path.join(CLI_PKG_DIR, "node_modules", "dingtalk-workspace-cli", "bin", "dws.js");
  if (fs.existsSync(js)) return { type: "node", path: js };
  const shim = whichSync("dws");
  if (shim) {
    if (/\.(cmd|bat)$/i.test(shim)) {
      const fromShim = jsFromShim(shim);
      if (fromShim) return { type: "node", path: fromShim };
    }
    return { type: "exe", path: shim };
  }
  const shim2 = path.join(CLI_PKG_DIR, "dws.cmd");
  if (fs.existsSync(shim2)) {
    const fromShim = jsFromShim(shim2);
    if (fromShim) return { type: "node", path: fromShim };
  }
  return null;
}

function runCli(cli, args, timeout) {
  if (!cli || cli.error) return { status: -1, out: "", err: (cli && cli.error) || "CLI 未找到" };
  const cmd = cli.type === "node" ? process.execPath : cli.path;
  const argv = cli.type === "node" ? [cli.path, ...args] : args;
  const r = spawnSync(cmd, argv, {
    encoding: "utf8",
    timeout: timeout || 30000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    status: r.status == null ? -1 : r.status,
    out: r.stdout || "",
    err: r.stderr || (r.error ? r.error.message : ""),
  };
}

/* ───────────────────── JSON 工具 ───────────────────── */

function parseJsonLoose(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  const i = text.indexOf("{");
  const j = text.lastIndexOf("}");
  if (i >= 0 && j > i) {
    try { return JSON.parse(text.slice(i, j + 1)); } catch {}
  }
  return null;
}

function deepFind(obj, keys, depth) {
  if (!obj || typeof obj !== "object" || (depth || 0) > 8) return undefined;
  const lower = keys.map((k) => k.toLowerCase());
  for (const k of Object.keys(obj)) {
    if (lower.includes(k.toLowerCase())) {
      const v = obj[k];
      if (typeof v === "string" && v) return v;
      if (typeof v === "number") return String(v);
    }
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === "object") {
      const r = deepFind(v, keys, (depth || 0) + 1);
      if (r) return r;
    }
  }
  return undefined;
}

function short(s, n) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

function tailError(r, n) {
  const txt = `${r.out || ""}\n${r.err || ""}`.trim();
  const lines = txt.split(/\r?\n/).filter(Boolean);
  return short(lines.slice(-3).join(" | ") || ("退出码 " + r.status), n || 300);
}

/* ───────────────────── 飞书（lark-cli） ───────────────────── */

function feishuStatus() {
  const cli = findLarkCli();
  if (!cli || cli.error) {
    return {
      name: "飞书", cli: false, connected: false,
      reason: (cli && cli.error) || "未找到 lark-cli（请先在 WorkBuddy 连接器中连接飞书）",
    };
  }
  const r = runCli(cli, ["auth", "status"], 25000);
  const j = parseJsonLoose(r.out);
  if (!j) {
    return {
      name: "飞书", cli: true, connected: false,
      reason: "lark-cli auth status 未返回有效结果（" + tailError(r, 120) + "）；请在 WorkBuddy 重新连接飞书",
    };
  }
  const user = (j.identities && j.identities.user) || {};
  const bot = (j.identities && j.identities.bot) || {};
  const openId = user.openId || user.open_id || "";
  if (!openId) {
    return {
      name: "飞书", cli: true, connected: false,
      reason: "lark-cli 已存在但未取到本人身份，请在 WorkBuddy 里重新授权飞书连接器",
    };
  }
  return {
    name: "飞书",
    cli: true,
    connected: true,
    openId,
    botReady: bot.available !== false && bot.status === "ready",
    userStatus: user.status || "",
    reason: "",
  };
}

function sendFeishu(text, opts) {
  const st = feishuStatus();
  if (!st.connected) return { ok: false, skipped: true, reason: st.reason };
  const cli = findLarkCli();
  const send = (as) => runCli(cli, ["im", "+messages-send", "--as", as, "--user-id", st.openId, "--text", String(text)], 30000);

  let r = send("bot");
  let firstReason = "";
  if (r.status !== 0) firstReason = tailError(r, 200);

  // 个别账号的 bot 身份不可用；退一步试用 user 身份（缺 scope 会明确报错）
  if (r.status !== 0 && !(opts && opts.noFallback)) {
    const r2 = send("user");
    if (r2.status === 0) return { ok: true, via: "user" };
    return { ok: false, reason: "bot: " + firstReason + "；user: " + tailError(r2, 160) };
  }
  if (r.status !== 0) return { ok: false, reason: firstReason };
  return { ok: true, via: "bot" };
}

/* ───────────────────── 钉钉（dws） ───────────────────── */

function collectOpenIdItems(obj, out) {
  const acc = out || [];
  if (!obj || typeof obj !== "object") return acc;
  if (!Array.isArray(obj)) {
    const oid = obj.openDingTalkId || obj.open_dingtalk_id;
    if (oid) acc.push(obj);
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === "object") collectOpenIdItems(v, acc);
  }
  return acc;
}

function dingtalkStatus() {
  const cli = findDwsCli();
  if (!cli || cli.error) {
    return {
      name: "钉钉", cli: false, connected: false,
      reason: (cli && cli.error) || "未找到 dws（请先在 WorkBuddy 连接器中连接钉钉）",
    };
  }
  const r = runCli(cli, ["contact", "user", "get-self", "--format", "json"], 25000);
  const j = parseJsonLoose(r.out);
  if (!j) {
    return {
      name: "钉钉", cli: true, connected: false,
      reason: "dws 未返回有效结果（" + tailError(r, 120) + "）；请在 WorkBuddy 重新连接钉钉",
    };
  }
  const self = j.data && typeof j.data === "object" ? j.data : j;
  const userId = deepFind(self, ["userId", "user_id"]);
  const name = deepFind(self, ["name", "userName", "nick"]);
  let openId = deepFind(self, ["openDingTalkId", "open_dingtalk_id"]);

  if (!openId && name) {
    // 有些版本 get-self 只给 userId，按姓名搜一下并匹配回本人
    const sr = runCli(cli, ["contact", "user", "search", "--query", name, "--format", "json"], 25000);
    const items = collectOpenIdItems(parseJsonLoose(sr.out));
    const hit = (userId && items.find((x) => String(x.userId || x.user_id || "") === String(userId))) || (items.length === 1 ? items[0] : null);
    if (hit) openId = hit.openDingTalkId || hit.open_dingtalk_id;
  }

  if (!openId) {
    return {
      name: "钉钉", cli: true, connected: true, openId: "",
      reason: "已登录钉钉，但未取到本人的 openDingTalkId（dws 版本或接口可能变化）",
    };
  }
  return { name: "钉钉", cli: true, connected: true, openId, userId, name, reason: "" };
}

function sendDingtalk(text) {
  const st = dingtalkStatus();
  if (!st.connected) return { ok: false, skipped: true, reason: st.reason };
  if (!st.openId) return { ok: false, reason: st.reason || "未取到本人 openDingTalkId" };
  const cli = findDwsCli();
  const args = [
    "ding", "message", "send-personal",
    "--users", st.openId,
    "--type", "app",
    "--content", String(text),
    "--format", "json",
    "-y",
  ];
  const r = runCli(cli, args, 30000);
  const out = `${r.out || ""}\n${r.err || ""}`.trim();
  if (r.status !== 0 || /"success"\s*:\s*false/i.test(out)) {
    return { ok: false, reason: tailError(r, 300) || "dws 发送失败" };
  }
  return { ok: true };
}

/* ───────────────────── 统一入口 ───────────────────── */

/**
 * 按 config/notify.json 的启用情况把文本推到已启用的渠道。
 * 返回 { ok, skipped, reason, results:[{channel, ok, reason}] }
 * 两个渠道都启用时，任意一个成功即 ok=true；失败原因逐条列出。
 */
function sendCard(card, opts) {
  const o = opts || {};
  if (process.env.WB_REPORT_PUSH === "0" && !o.force) {
    return { ok: false, skipped: true, reason: "WB_REPORT_PUSH=0", results: [] };
  }
  const cfg = loadConfig();
  const wantF = o.force ? o.channel === "feishu" : cfg.feishu.enabled;
  const wantD = o.force ? o.channel === "dingtalk" : cfg.dingtalk.enabled;
  if (!wantF && !wantD) {
    return { ok: false, skipped: true, reason: "未启用推送渠道（运行 node scripts/setup_notify.js 开启）", results: [] };
  }

  const results = [];
  if (wantF) results.push(Object.assign({ channel: "飞书" }, sendFeishu(card)));
  if (wantD) results.push(Object.assign({ channel: "钉钉" }, sendDingtalk(card)));
  const ok = results.some((r) => r.ok);
  const parts = results.map((r) => (r.ok ? `${r.channel}成功` : `${r.channel}失败（${short(r.reason, 100)}）`));
  return { ok, skipped: false, results, reason: ok ? "" : parts.join("；") };
}

module.exports = {
  TEST_TEXT,
  CONFIG_PATH,
  loadConfig,
  saveConfig,
  findLarkCli,
  findDwsCli,
  feishuStatus,
  dingtalkStatus,
  sendFeishu,
  sendDingtalk,
  sendCard,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--status")) {
    process.stdout.write(JSON.stringify({ feishu: feishuStatus(), dingtalk: dingtalkStatus() }, null, 2) + "\n");
    process.exit(0);
  }
  if (args.includes("--feishu")) {
    const st = feishuStatus();
    if (!st.connected) { process.stdout.write("飞书未连接：" + st.reason + "\n"); process.exit(1); }
    const r = sendFeishu(TEST_TEXT);
    process.stdout.write(JSON.stringify(r) + "\n");
    process.exit(r.ok ? 0 : 1);
  }
  if (args.includes("--dingtalk")) {
    const st = dingtalkStatus();
    if (!st.connected) { process.stdout.write("钉钉未连接：" + st.reason + "\n"); process.exit(1); }
    const r = sendDingtalk(TEST_TEXT);
    process.stdout.write(JSON.stringify(r) + "\n");
    process.exit(r.ok ? 0 : 1);
  }
  if (args.includes("--test")) {
    const r = sendCard(TEST_TEXT);
    process.stdout.write(JSON.stringify(r) + "\n");
    process.exit(r.ok ? 0 : 1);
  }
  process.stdout.write([
    "用法：",
    "  node scripts/wb_notify.js --status     查看飞书/钉钉连接与登录状态",
    "  node scripts/wb_notify.js --test       向已启用的渠道发送测试消息",
    "  node scripts/wb_notify.js --feishu     只测试飞书",
    "  node scripts/wb_notify.js --dingtalk   只测试钉钉",
    "",
  ].join("\n"));
}
