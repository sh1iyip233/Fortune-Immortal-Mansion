"use strict";
/*
 * Aggregates the growth / progression subsystem handlers so handlers.js can
 * merge them into its explicit dispatch table with one call.
 */

const createCommon = require("./growth_common");
const createRole = require("./growth_role");
const createCultivation = require("./growth_cultivation");
const createAlchimia = require("./growth_alchimia");
const createDujie = require("./growth_dujie");
const createBattle = require("./growth_battle");
const createEquip = require("./growth_equip");
const createFairy = require("./growth_fairy");
const createPetDisciple = require("./growth_pet_disciple");

function createGrowthHandlers(api) {
  if (!api.config) api.config = require("./config");
  const C = createCommon(api);
  const modules = [
    createRole(api, C),
    createCultivation(api, C),
    createAlchimia(api, C),
    createDujie(api, C),
    createBattle(api, C),
    createEquip(api, C),
    createFairy(api, C),
    createPetDisciple(api, C)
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

  const cultivation = modules[1];
  const alchimia = modules[2];
  const equip = modules[5];
  if (equip && typeof equip.infoObj === "function") api.faBaoInfoObj = equip.infoObj;

  // 兼容文档/旧命名里的拼写差异（真实协议名为 CSAppRealmCdSpeedUpReq）。
  if (handlers.CSAppRealmCdSpeedUpReq) {
    handlers.CSAppRouteRealmCdSpeedUpReq = handlers.CSAppRealmCdSpeedUpReq;
    handlers.CSAppRouteRealmCdSpeedUp = handlers.CSAppRealmCdSpeedUpReq;
  }

  // Login push frames for the new systems so the client panels have data even
  // before the first explicit query.
  function loginPushes(s) {
    const out = [];
    try { out.push({ name: "SCAlchimiaInfoResp", obj: alchimia.infoObj(s) }); } catch (e) {}
    try { if (equip && typeof equip.infoObj === "function") out.push({ name: "SCFaBaoInfoResp", obj: equip.infoObj(s) }); } catch (e) {}
    try { out.push({ name: "SCPlayerPathInfoResp", obj: { PathInfo: cultivation.pathInfoObj(s) } }); } catch (e) {}
    try { out.push({ name: "SCRoleSutraListResp", obj: cultivation.sutraListObj(s) }); } catch (e) {}
    try { out.push({ name: "SCNtfVinculoInfo", obj: { VinculoMap: cultivation.vinculoMapObj(s) } }); } catch (e) {}
    try { out.push({ name: "SCNewShenYouInfo2", obj: { Infos: cultivation.shenyouInfo2Obj(s) } }); } catch (e) {}
    return out;
  }

  return { handlers: handlers, responseNames: responseNames, loginPushes: loginPushes };
}

module.exports = createGrowthHandlers;
