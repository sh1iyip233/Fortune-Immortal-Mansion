"use strict";
/*
 * 限时运营小游戏（元宝树 / 赐福 / 活动开箱 / 炸弹 / 大富翁 / 宾果 / 方块 /
 * 云游）与仙门灵池祝福子系统聚合器。
 *
 * 每个子系统拆分为独立 activity_*.js / guild_spirit_pool.js，本文件负责：
 *   - 把所有显式 handler 与 responseNames 合并给 handlers.js；
 *   - 提供活动信息专属结构 (MTreeActInfo / CiFuInfo / OpenBoxInfo /
 *     BombInfo / MonopolyInfo / BlockInfo) 的注入钩子；
 *   - 提供 CSGetActivityRewardReq 的进度档位奖励扩展；
 *   - 提供活动进度数值与活动礼包 id 的扩展。
 */

const createCommon = require("./activity_common");
const createMoneyTree = require("./activity_moneytree");
const createCiFu = require("./activity_cifu");
const createOpenBox = require("./activity_openbox");
const createBomb = require("./activity_bomb");
const createMonopoly = require("./activity_monopoly");
const createBingo = require("./activity_bingo");
const createBlock = require("./activity_block");
const createYunYou = require("./activity_yunyou");
const createSpiritPool = require("./guild_spirit_pool");

function createActivityHandlers(api) {
  if (!api.config) api.config = require("./config");
  const C = createCommon(api);
  const modules = [
    createMoneyTree(api, C),
    createCiFu(api, C),
    createOpenBox(api, C),
    createBomb(api, C),
    createMonopoly(api, C),
    createBingo(api, C),
    createBlock(api, C),
    createYunYou(api, C),
    createSpiritPool(api, C)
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

  // Merge activity-specific info structs (MTreeActInfo, CiFuInfo, ...).
  function infoFor(s, activityId, actType, ast) {
    let merged = null;
    modules.forEach(function (mod) {
      if (!mod || typeof mod.info !== "function") return;
      const extra = mod.info(s, activityId, actType, ast);
      if (extra && typeof extra === "object") {
        merged = Object.assign(merged || {}, extra);
      }
    });
    return merged;
  }

  // Progress-reward hook for CSGetActivityRewardReq. Returns true when one of
  // the new activity types consumed the request (even if nothing was granted),
  // so the generic fallback branch does not run for them.
  function rewardFor(s, activityId, actType, rewardId, ast, grantAndMark) {
    let handled = false;
    modules.forEach(function (mod) {
      if (!mod || typeof mod.reward !== "function") return;
      if (mod.reward(s, activityId, actType, rewardId, ast, grantAndMark)) handled = true;
    });
    return handled;
  }

  function scoreFor(s, activityId, actType, ast) {
    for (let i = 0; i < modules.length; i++) {
      const mod = modules[i];
      if (mod && typeof mod.scoreOf === "function") {
        const value = mod.scoreOf(s, activityId, actType, ast);
        if (value !== null && value !== undefined) return value;
      }
    }
    return null;
  }

  function progressExtra(s, activityId, actType, ast, out) {
    modules.forEach(function (mod) {
      if (mod && typeof mod.progressExtra === "function") {
        const extra = mod.progressExtra(s, activityId, actType, ast);
        if (extra && typeof extra === "object") Object.assign(out, extra);
      }
    });
  }

  function grantIdsFor(activityId, actType) {
    for (let i = 0; i < modules.length; i++) {
      const mod = modules[i];
      if (mod && typeof mod.grantIdsFor === "function") {
        const ids = mod.grantIdsFor(activityId, actType);
        if (Array.isArray(ids) && ids.length) return ids.map(Number);
      }
    }
    return [];
  }

  function rankRowsFor(activityId) {
    for (let i = 0; i < modules.length; i++) {
      const mod = modules[i];
      if (mod && typeof mod.rankRows === "function") {
        const rows = mod.rankRows(Number(activityId) || 0);
        if (Array.isArray(rows) && rows.length) return rows;
      }
    }
    return [];
  }

  return {
    handlers: handlers,
    responseNames: responseNames,
    infoFor: infoFor,
    rewardFor: rewardFor,
    scoreFor: scoreFor,
    progressExtra: progressExtra,
    grantIdsFor: grantIdsFor,
    rankRowsFor: rankRowsFor
  };
}

module.exports = createActivityHandlers;
