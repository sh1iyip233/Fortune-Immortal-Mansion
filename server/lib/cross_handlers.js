"use strict";
/*
 * 跨服 / 竞技 / 赛季子系统聚合器。
 * 各子系统拆分为 cross_*.js，统一挂载到 handlers.js 的显式派发表。
 */

const createCrossCommon = require("./cross_common");
const createPeakArena = require("./cross_peak_arena");
const createTransfer = require("./cross_transfer");
const createSeason = require("./cross_season");
const createWar = require("./cross_war");
const createFeisheng = require("./cross_feisheng");
const createMozai = require("./cross_mozai");

function createCrossHandlers(api) {
  if (!api.config) api.config = require("./config");
  if (!api.world) api.world = require("./world_state");
  const C = createCrossCommon(api);
  const modules = {
    peakArena: createPeakArena(api, C),
    transfer: createTransfer(api, C),
    season: createSeason(api, C),
    war: createWar(api, C),
    feisheng: createFeisheng(api, C),
    mozai: createMozai(api, C)
  };
  const moduleKeys = Object.keys(modules);
  const handlers = {};
  const responseNames = {};
  moduleKeys.forEach(function (name) {
    const mod = modules[name];
    if (mod && mod.handlers) {
      Object.keys(mod.handlers).forEach(function (k) { handlers[k] = mod.handlers[k]; });
    }
    if (mod && mod.responseNames) {
      Object.keys(mod.responseNames).forEach(function (k) { responseNames[k] = mod.responseNames[k]; });
    }
  });
  function tickWorld() {
    const now = C.nowMs();
    try { if (modules.war && typeof modules.war.tickWorld === "function") modules.war.tickWorld(now); }
    catch (e) { console.warn("[cross_handlers] war.tickWorld failed:", e && e.message ? e.message : e); }
    try {
      const s = api.store && typeof api.store.get === "function" ? api.store.get() : null;
      if (s && modules.season && typeof modules.season.tickWorld === "function") modules.season.tickWorld(s, now);
    } catch (e) {
      console.warn("[cross_handlers] season.tickWorld failed:", e && e.message ? e.message : e);
    }
  }
  // 登录推送：破界迁域主信息（客户端 ServerTransferMainData 依赖它判定 IsOpen 与时间轴）。
  function transferMainInfo(s) {
    if (!modules.transfer || typeof modules.transfer.mainInfoObj !== "function") return null;
    try { return modules.transfer.mainInfoObj(s); } catch (e) { return null; }
  }
  // 登录/重连统一推送：各子模块按需输出可编码的 SC* 帧，异常时记录 warn 不中断登录。
  function loginPushes(s, ctx) {
    const out = [];
    if (!s) return out;
    moduleKeys.forEach(function (name) {
      const mod = modules[name];
      if (!mod || typeof mod.loginPushes !== "function") return;
      try {
        const frames = mod.loginPushes(s, ctx);
        if (Array.isArray(frames)) {
          frames.forEach(function (f) {
            if (f && typeof f.name === "string" && f.name) out.push(f);
          });
        }
      } catch (e) {
        console.warn("[cross_handlers] " + name + ".loginPushes failed:", e && e.message ? e.message : e);
      }
    });
    return out;
  }
  return {
    handlers: handlers,
    responseNames: responseNames,
    common: C,
    modules: modules,
    tickWorld: tickWorld,
    transferMainInfo: transferMainInfo,
    loginPushes: loginPushes
  };
}

module.exports = createCrossHandlers;
