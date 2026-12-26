"use strict";
/*
 * VIP（仙尊）公共状态与派发辅助。
 *
 * 客户端 PlayerData.VipExp 来自背包道具 40（EItemCurrency.vip_exp）数量，
 * VipLv 由 VipData.CalculateVipLevel(VipExp) 本地计算；连续签到天数与特权
 * 到期时间来自 RoleInfo.VipSignCount/VipSignTime/VipEndTime；CounterData 中
 * daily_free_vip_exp=59、VipSignCount=183 用于按钮置灰与累计签到显示。
 */

const config = require("./config");

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (fallback || 0);
}

function table(name) {
  try {
    const rows = config.rawTable(name);
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    return [];
  }
}

function constantRow() {
  const rows = table("constant_tbconstant");
  return (Array.isArray(rows) ? rows[0] : rows) || {};
}

function todayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function yesterdayKey(ts) {
  const d = new Date(ts || Date.now());
  d.setDate(d.getDate() - 1);
  return todayKey(d.getTime());
}

function ensureVip(s) {
  if (!s.vip || typeof s.vip !== "object") s.vip = {};
  const v = s.vip;
  if (!Number.isFinite(Number(v.signCount)) || Number(v.signCount) < 0) v.signCount = 0;
  else v.signCount = Number(v.signCount);
  if (!Number.isFinite(Number(v.signTime)) || Number(v.signTime) < 0) v.signTime = 0;
  else v.signTime = Number(v.signTime);
  if (!Number.isFinite(Number(v.totalSignCount)) || Number(v.totalSignCount) < 0) v.totalSignCount = 0;
  else v.totalSignCount = Number(v.totalSignCount);
  if (v.endTimeMs === undefined || v.endTimeMs === null || !Number.isFinite(Number(v.endTimeMs))) v.endTimeMs = 0;
  else v.endTimeMs = Number(v.endTimeMs);
  if (typeof v.freeExpDay !== "string") v.freeExpDay = "";
  if (typeof v.signDayKey !== "string") v.signDayKey = "";
  return v;
}

// 连续签到第 day 天可领取的仙尊经验（官方常量：base + extra*(day-1)，封顶 limit）。
function dailyFreeVipExp(day) {
  const c = constantRow();
  const base = num(c.daily_base_vip_exp, 200);
  const extra = num(c.daily_extra_vip_exp, 10);
  const limit = num(c.daily_limit_vip_exp, 500);
  const d = Math.max(1, Math.floor(num(day, 1)));
  return Math.min(limit, base + extra * (d - 1));
}

// 返回毫秒级到期时间；-1 表示永久激活。
function vipEndTimeMs(s) {
  const v = ensureVip(s);
  if (v.endTimeMs === -1) return -1;
  return Math.max(0, num(v.endTimeMs));
}

// 协议/RoleInfo 使用秒级时间戳；-1 表示永久。
function vipEndTimeSec(s) {
  const ms = vipEndTimeMs(s);
  if (ms === -1) return -1;
  return ms > 0 ? Math.floor(ms / 1000) : 0;
}

// 获得 VIP 特权时间道具（191/192/193/194）：顺延到期时间；days<=0 表示永久。
function addVipPrivilegeTime(s, days, now) {
  const v = ensureVip(s);
  if (v.endTimeMs === -1) return false;
  const d = Number(days);
  if (!Number.isFinite(d)) return false;
  if (d <= 0) {
    v.endTimeMs = -1;
    return true;
  }
  const base = Math.max(now || Date.now(), num(v.endTimeMs));
  v.endTimeMs = base + Math.round(d * 86400 * 1000);
  return true;
}

// VIP 等级与客户端 VipData.CalculateVipLevel 完全一致：
// VipExp 仅取道具 40 数量，遍历 vip_tbsystemvip 顺序，命中首个
// `exp === 0 || exp > VipExp` 行的 real_lv；GetVipInfoByLv 取首个 real_lv 匹配行。
function vipLevelInfo(s) {
  const rows = table("vip_tbsystemvip");
  const exp = num(s && s.items && s.items["40"]);
  if (!rows.length) return { level: 0, row: null, exp: exp };
  let level = num(rows[0].real_lv, rows[0].lvl);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (num(row.exp) === 0 || num(row.exp) > exp) {
      level = num(row.real_lv, row.lvl);
      break;
    }
  }
  const infoRow = rows.find(function (r) { return num(r.real_lv) === level; }) || rows[0];
  return { level: level, row: infoRow, exp: exp };
}

// RoleInfo 中的 VIP 字段（proto 字段号 1000/1001/1002）。
function roleVipFields(s) {
  const v = ensureVip(s);
  return {
    VipSignCount: Math.max(0, Math.floor(num(v.signCount))),
    VipSignTime: num(v.signTime) > 0 ? Math.floor(num(v.signTime) / 1000) : 0,
    VipEndTime: vipEndTimeSec(s)
  };
}

// CounterData 同步：
//   DailyCounter[59] = daily_free_vip_exp（今日是否已领取）
//   Counter[183] = VipSignCount（累计签到/登录天数）
function counterMaps(s, now) {
  const v = ensureVip(s);
  const today = todayKey(now || Date.now());
  return {
    LastUpdateTime: now || Date.now(),
    DailyCounter: { "59": v.freeExpDay === today ? 1 : 0 },
    Counter: { "183": Math.max(0, Math.floor(num(v.totalSignCount))) }
  };
}

function counterInfoObj(s, now) {
  return counterMaps(s, now);
}

function counterNotifyObj(s, now) {
  return {
    RoleId: num(s.player && s.player.roleId),
    info: counterMaps(s, now)
  };
}

module.exports = {
  num: num,
  todayKey: todayKey,
  yesterdayKey: yesterdayKey,
  ensureVip: ensureVip,
  dailyFreeVipExp: dailyFreeVipExp,
  vipEndTimeMs: vipEndTimeMs,
  vipEndTimeSec: vipEndTimeSec,
  addVipPrivilegeTime: addVipPrivilegeTime,
  vipLevelInfo: vipLevelInfo,
  roleVipFields: roleVipFields,
  counterInfoObj: counterInfoObj,
  counterNotifyObj: counterNotifyObj
};
