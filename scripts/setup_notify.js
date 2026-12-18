"use strict";
/**
 * 推送设置向导（飞书 / 钉钉）
 *
 * 只用 WorkBuddy 连接器的官方 CLI：飞书 lark-cli、钉钉 dws。
 * 使用前需在 WorkBuddy → 连接器 里连接并登录对应平台；
 * 向导只负责检测、开关、发测试消息，不保存任何账号 ID / 密钥。
 *
 * 用法：node scripts/setup_notify.js
 */
const readline = require("readline");
const {
  loadConfig, saveConfig,
  feishuStatus, dingtalkStatus,
  sendFeishu, sendDingtalk, TEST_TEXT,
} = require("./wb_notify");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

async function ask(question, def) {
  try {
    const a = (await rl.question(question)).trim();
    return a === "" ? def : a;
  } catch {
    return def;
  }
}
async function yesNo(question, def) {
  const d = def ? "Y/n" : "y/N";
  const a = (await ask(`${question}（${d}）`, "")).toLowerCase();
  if (!a) return !!def;
  return a === "y" || a === "yes" || a === "是";
}

function printChannel(st, key) {
  const name = st.name;
  if (!st.cli) {
    console.log(`  ${name.padEnd(4)} ❌ 未连接：${st.reason}`);
    if (key === "feishu") {
      console.log("       步骤：打开 WorkBuddy →「连接器」（左侧「专家·技能·连接器」面板）→ 搜索「飞书」→ 连接并按提示登录授权");
    } else {
      console.log("       步骤：打开 WorkBuddy →「连接器」（左侧「专家·技能·连接器」面板）→ 搜索「钉钉」→ 连接并按提示登录授权");
    }
    console.log("       完成后再运行一次本命令即可。");
  } else if (!st.connected) {
    console.log(`  ${name.padEnd(4)} ❌ 未就绪：${st.reason}`);
    console.log(`       打开 WorkBuddy → 连接器 → ${name} → 重新授权登录，然后重跑本命令`);
  } else if (!st.openId && key === "dingtalk") {
    console.log(`  ${name.padEnd(4)} ⚠️ 已登录但取不到本人 ID：${st.reason}`);
  } else {
    console.log(`  ${name.padEnd(4)} ✅ 已连接`);
  }
}

async function main() {
  console.log("【WorkBuddy 签到助手 · 推送设置】");
  console.log("推送走 WorkBuddy 连接器的官方 CLI：飞书 = lark-cli，钉钉 = dws；不保存任何密钥。");
  console.log("");

  const fSt = feishuStatus();
  const dSt = dingtalkStatus();
  printChannel(fSt, "feishu");
  printChannel(dSt, "dingtalk");
  console.log("");

  const cfg = loadConfig();
  let fEnable = cfg.feishu.enabled;
  let dEnable = cfg.dingtalk.enabled;

  if (fSt.connected) {
    fEnable = await yesNo("启用飞书推送（发到你的飞书，由 WorkBuddy 飞书连接器发出）？", true);
  } else {
    fEnable = cfg.feishu.enabled; // 没连接时保留原开关，运行时会自动跳过
  }
  if (dSt.connected) {
    dEnable = await yesNo("启用钉钉推送（以钉钉个人 DING 消息发出）？", true);
  } else {
    dEnable = cfg.dingtalk.enabled;
  }

  const saved = saveConfig({ feishu: { enabled: fEnable }, dingtalk: { enabled: dEnable } });
  console.log("");
  console.log("已保存配置：" + JSON.stringify(saved));

  const enabledCount = (saved.feishu.enabled ? 1 : 0) + (saved.dingtalk.enabled ? 1 : 0);
  if (enabledCount === 0) {
    console.log("");
    console.log("当前没有启用任何推送渠道。之后想开：运行 node scripts/setup_notify.js。");
    console.log("不启用推送不影响签到和派喵，结果照样写入本地 logs/ 与 reports/。");
    return;
  }

  const doTest = await yesNo("现在发一条测试消息确认？（会真实发给你本人）", true);
  if (doTest) {
    console.log("");
    if (saved.feishu.enabled) {
      const r = sendFeishu(TEST_TEXT);
      console.log(`  飞书：${r.ok ? "✅ 已发送，请查看飞书消息" : "❌ " + r.reason}`);
    }
    if (saved.dingtalk.enabled) {
      const r = sendDingtalk(TEST_TEXT);
      console.log(`  钉钉：${r.ok ? "✅ 已发送，请查看钉钉消息" : "❌ " + r.reason}`);
    }
  }

  console.log("");
  console.log("完成。之后：签到 / 派喵有结果时即时推送，每天按 schedule.json 的 summaryAt 推一次汇总。");
  console.log("修改推送开关：随时重跑 node scripts/setup_notify.js");
}

main()
  .catch((e) => {
    console.log("设置向导异常：" + (e && e.message ? e.message : String(e)));
    process.exitCode = 1;
  })
  .finally(() => {
    try { rl.close(); } catch {}
  });
