"use strict";
/*
 * 仙门深度玩法聚合器：庆典、仙舟出海、帮派战斗/活动、帮派管理。
 * 各子系统拆分为 guild_*.js，统一挂载到 handlers.js 的显式派发表。
 */

const createGuildCommon = require("./guild_common");
const createCelebration = require("./guild_celebration");
const createFairyBoat = require("./guild_fairyboat");
const createFairyBoatShare = require("./guild_fairyboat_share");
const createActivity = require("./guild_activity");
const createMobilize = require("./guild_mobilize");
const createBattle3v3 = require("./guild_battle3v3");
const createManage = require("./guild_manage");
const createDuelDelegation = require("./guild_duel_delegation");
const createSpiritPool = require("./guild_spirit_pool");
const createActivityCommon = require("./activity_common");

function createGuildHandlers(api) {
  if (!api.config) api.config = require("./config");
  const C = createGuildCommon(api);
  const modules = [
    createCelebration(api, C),
    createFairyBoat(api, C),
    createFairyBoatShare(api, C),
    createActivity(api, C),
    createMobilize(api, C),
    createBattle3v3(api, C),
    createManage(api, C),
    createDuelDelegation(api, C)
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

  function loginPushes(s, ctx) {
    const out = [];
    const spiritPoolMod = createSpiritPool(api, createActivityCommon(api));
    function safe(label, fn) {
      try {
        const frames = fn();
        if (!Array.isArray(frames)) return;
        frames.forEach(function (f) {
          if (!f || !f.name || !/^SC[A-Za-z0-9_]+$/.test(f.name)) return;
          if (api.proto && api.proto.byName && !api.proto.byName[f.name]) return;
          if (out.some(function (x) { return x.name === f.name; })) return;
          out.push(f);
        });
      } catch (e) {
        console.warn("[guild] loginPushes " + label + " failed: " + (e && e.message ? e.message : e));
      }
    }
    if (!s || !s.player) return out;
    const gid = s.guild ? Number(s.guild.id) || 0 : 0;
    safe("spiritPool", function () { return spiritPoolMod.handlers.CSSpiritPoolInfoNewReq(ctx || {}, { RoleId: Number(s.player.roleId) || 0 }); });
    safe("celebration", function () { return handlers.CSGuildCelebrationInfoReq(ctx || {}, { GuildId: gid }); });
    safe("fairyBoat", function () { return handlers.CSQueryGuildFairyBoatReq(ctx || {}, {}); });
    safe("mobilize", function () { return handlers.CSGuildMobilizeInfoReq(ctx || {}, {}); });
    return out;
  }

  return { handlers: handlers, responseNames: responseNames, loginPushes: loginPushes };
}

module.exports = createGuildHandlers;
