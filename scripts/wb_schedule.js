"use strict";
/**
 * 定时配置（config/schedule.json）读取、校验、保存。
 *
 * schedule = {
 *   checkinTimes: ["08:00", "17:30"],   // 每日巡检/签到时刻（幂等，可多个）
 *   summaryAt: "17:30",                  // 每日汇总推送时刻（会并入计划任务触发点）
 *   travelIntervalMinutes: 5             // 派喵检查间隔（分钟）
 * }
 *
 * 可用环境变量 WB_SCHEDULE_PATH 覆盖配置文件路径（测试用）。
 */
const fs = require("fs");
const path = require("path");

const DEFAULT_SCHEDULE = {
  checkinTimes: ["08:00", "17:30"],
  summaryAt: "17:30",
  travelIntervalMinutes: 5,
};

const SCHEDULE_PATH = process.env.WB_SCHEDULE_PATH || path.join(__dirname, "..", "config", "schedule.json");
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidTime(s) {
  return typeof s === "string" && TIME_RE.test(s);
}

function normalizeSchedule(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  let times = Array.isArray(src.checkinTimes) ? src.checkinTimes.filter(isValidTime) : [];
  times = Array.from(new Set(times)).sort();
  if (!times.length) times = DEFAULT_SCHEDULE.checkinTimes.slice();

  const summaryAt = isValidTime(src.summaryAt) ? src.summaryAt : DEFAULT_SCHEDULE.summaryAt;

  let travel = Number(src.travelIntervalMinutes);
  if (!Number.isFinite(travel) || travel < 1 || travel > 1440) travel = DEFAULT_SCHEDULE.travelIntervalMinutes;

  return {
    checkinTimes: times,
    summaryAt,
    travelIntervalMinutes: Math.floor(travel),
  };
}

function loadSchedule() {
  try {
    return normalizeSchedule(JSON.parse(fs.readFileSync(SCHEDULE_PATH, "utf8")));
  } catch {
    return normalizeSchedule({});
  }
}

function saveSchedule(s) {
  const v = normalizeSchedule(s);
  fs.mkdirSync(path.dirname(SCHEDULE_PATH), { recursive: true });
  fs.writeFileSync(SCHEDULE_PATH, JSON.stringify(v, null, 2) + "\n", "utf8");
  return v;
}

module.exports = {
  DEFAULT_SCHEDULE,
  SCHEDULE_PATH,
  isValidTime,
  normalizeSchedule,
  loadSchedule,
  saveSchedule,
};
