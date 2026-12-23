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

function createCrossHandlers(api) {
  if (!api.config) api.config = require("./config");
  if (!api.world) api.world = require("./world_state");
  const C = createCrossCommon(api);
  const modules = [
    createPeakArena(api, C),
    createTransfer(api, C),
    createSeason(api, C),
    createWar(api, C)
  ];
  const handlers = {};
  const responseNames = {};
  modules.forEach(function (mod) {
    if (mod && mod.handlers) {
      Object.keys(mod.handlers).forEach(function (k) { handlers[k] = mod.handlers[k]; });
    }
    if (mod && mod.responseNames) {
      Object.keys(mod.responseNames).forEach(function (k) { responseNames[k] = mod.responseNames[k]; });
    }
  });
  const war = modules[3];
  function tickWorld() {
    try { if (war && typeof war.tickWorld === "function") war.tickWorld(); } catch (e) {}
  }
  return { handlers: handlers, responseNames: responseNames, common: C, tickWorld: tickWorld };
}

module.exports = createCrossHandlers;
