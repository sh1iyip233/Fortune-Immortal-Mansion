"use strict";
/*
 * 交易 / 社交扩展子系统聚合器。
 * 各子系统拆分为 social_*.js，统一挂载到 handlers.js 的显式派发表。
 */

const createCommon = require("./social_common");
const createAuction = require("./social_auction");
const createExchange = require("./social_exchange");
const createRedPacket = require("./social_redpacket");
const createShiTu = require("./social_shitu");
const createRankHighlight = require("./social_rank");
const createShare = require("./social_share");
const createCard = require("./social_card");
const createMail = require("./social_mail");

function createSocialHandlers(api) {
  if (!api.config) api.config = require("./config");
  if (!api.world) api.world = require("./world_state");
  const C = createCommon(api);
  const modules = [
    createAuction(api, C),
    createExchange(api, C),
    createRedPacket(api, C),
    createShiTu(api, C),
    createRankHighlight(api, C),
    createShare(api, C),
    createCard(api, C),
    createMail(api, C)
  ];
  const handlers = {};
  const responseNames = {};
  const extras = {};
  modules.forEach(function (mod) {
    if (mod && mod.handlers) {
      Object.keys(mod.handlers).forEach(function (k) { handlers[k] = mod.handlers[k]; });
    }
    if (mod && mod.responseNames) {
      Object.keys(mod.responseNames).forEach(function (k) { responseNames[k] = mod.responseNames[k]; });
    }
    if (mod && mod.privilegeNotify) extras.privilegeNotify = mod.privilegeNotify;
  });

  function loginPushes() {
    const out = [];
    return out;
  }

  return {
    handlers: handlers,
    responseNames: responseNames,
    privilegeNotify: extras.privilegeNotify,
    loginPushes: loginPushes,
    common: C
  };
}

module.exports = createSocialHandlers;
