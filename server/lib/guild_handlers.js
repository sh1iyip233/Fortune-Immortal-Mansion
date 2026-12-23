"use strict";
/*
 * 仙门深度玩法聚合器：庆典、仙舟出海、帮派战斗/活动、帮派管理。
 * 各子系统拆分为 guild_*.js，统一挂载到 handlers.js 的显式派发表。
 */

const createGuildCommon = require("./guild_common");
const createCelebration = require("./guild_celebration");
const createFairyBoat = require("./guild_fairyboat");
const createActivity = require("./guild_activity");
const createMobilize = require("./guild_mobilize");
const createBattle3v3 = require("./guild_battle3v3");
const createManage = require("./guild_manage");

function createGuildHandlers(api) {
  if (!api.config) api.config = require("./config");
  const C = createGuildCommon(api);
  const modules = [
    createCelebration(api, C),
    createFairyBoat(api, C),
    createActivity(api, C),
    createMobilize(api, C),
    createBattle3v3(api, C),
    createManage(api, C)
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
  return { handlers: handlers, responseNames: responseNames };
}

module.exports = createGuildHandlers;
