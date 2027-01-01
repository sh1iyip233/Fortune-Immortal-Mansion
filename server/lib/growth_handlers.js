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
const createSkin = require("./growth_skin");
const createTreasure = require("./growth_treasure");
const createChuanCheng = require("./growth_chuancheng");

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
    createPetDisciple(api, C),
    createSkin(api, C),
    createTreasure(api, C),
    createChuanCheng(api, C)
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
  const battle = modules[4];
  const equip = modules[5];
  const fairy = modules[6];
  const petDisciple = modules[7];
  const skin = modules[8];
  const treasure = modules[9];
  const chuanCheng = modules[10];
  if (equip && typeof equip.infoObj === "function") api.faBaoInfoObj = equip.infoObj;

  // 兼容文档/旧命名里的拼写差异（真实协议名为 CSAppRealmCdSpeedUpReq）。
  if (handlers.CSAppRealmCdSpeedUpReq) {
    handlers.CSAppRouteRealmCdSpeedUpReq = handlers.CSAppRealmCdSpeedUpReq;
    handlers.CSAppRouteRealmCdSpeedUp = handlers.CSAppRealmCdSpeedUpReq;
  }

  function safePush(out, label, fn) {
    try {
      const obj = fn();
      if (obj && typeof obj === "object") out.push({ name: label, obj: obj });
    } catch (e) {
      console.warn("[growth] loginPushes " + label + " failed: " + (e && e.message ? e.message : e));
    }
  }

  // Login push frames for the new systems so the client panels have data even
  // before the first explicit query.
  function loginPushes(s, ctx) {
    const out = [];
    safePush(out, "SCAlchimiaInfoResp", function () { return alchimia.infoObj(s); });
    safePush(out, "SCFaBaoInfoResp", function () { return equip.infoObj(s); });
    safePush(out, "SCPlayerPathInfoResp", function () { return { PathInfo: cultivation.pathInfoObj(s) }; });
    safePush(out, "SCRoleSutraListResp", function () { return cultivation.sutraListObj(s); });
    safePush(out, "SCNtfVinculoInfo", function () { return { VinculoMap: cultivation.vinculoMapObj(s) }; });
    safePush(out, "SCNewShenYouInfo2", function () { return { Infos: cultivation.shenyouInfo2Obj(s) }; });
    safePush(out, "SCFairyQuery", function () { return { Fairies: fairy.fairyListObj(s) }; });
    safePush(out, "SCPetResp", function () { return { Pets: petDisciple.petsObj(s) }; });
    safePush(out, "SCPetPatrolResp", function () { return petDisciple.patrolRespObj(s); });
    // SCQuerySingleBuildingDuJieResp 是客户端主动查询（CSQuerySelfBuildingDuJieReq）的响应，
    // 客户端收到后会无条件弹出 BuildInfoRiseShareInfoPop；绝不能在登录/重连时推送。
    // 这里只同步纯状态帧 SCQueryBuildingDuJieReward（更新 DuJieStatus / DuJieRewardCntUsed）。
    safePush(out, "SCQueryBuildingDuJieReward", function () {
      const d = C.dujieState(s);
      return { DuJieRewardCntUsed: C.num(d.rewardCntUsed), DuJieStatus: C.num(d.duJieStatus) };
    });
    safePush(out, "SCBattleFormation", function () { return { Formation: battle.formationObj(s, 1) }; });
    safePush(out, "SCFightQueueQueryResp", function () { return battle.fightQueueQueryObj(s); });
    safePush(out, "SCSkinInfoResp", function () { return skin.skinInfoObj(s); });
    safePush(out, "SCSkinMuseumInfoResp", function () { return { Info: skin.museumInfoObj(s) }; });
    safePush(out, "SCSkinMuseumHideStatusQueryResp", function () { return skin.hideStatusObj(s); });
    safePush(out, "SCTreasureListResp", function () { return treasure.treasureListObj(s); });
    safePush(out, "SCShowChuanChengResp", function () { return chuanCheng.ccShowObj(s); });
    safePush(out, "SCZhiBaoBaseInfoResp", function () { return equip.zhibaoBaseInfoObj(s); });
    return out;
  }

  return { handlers: handlers, responseNames: responseNames, loginPushes: loginPushes };
}

module.exports = createGrowthHandlers;
