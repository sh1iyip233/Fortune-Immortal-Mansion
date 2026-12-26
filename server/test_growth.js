"use strict";
/*
 * In-process regression test for the growth / progression subsystems.
 *
 * It drives the real dispatch table (handlers.handle) with a real save and
 * validates every response through the protobuf encoder/decoder, so a broken
 * field name or a missing explicit handler fails immediately.
 *
 * Usage: node test_growth.js
 */

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const config = require("./lib/config");
const fs = require("fs");
const path = require("path");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

const saveKey = "u_" + (910000000 + Math.floor(Math.random() * 9000000)) + "_s_1";
const userId = Number(saveKey.split("_")[1]);

const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {}
};

store.runWithSave(saveKey, function () {
  const s = store.loadSave(saveKey, { userId: userId, serverId: 1, roleId: userId, name: "成长测试" });
  const now = Date.now();
  // 测试用资源与弟子（真实游戏里通过主线/任务获得）。
  s.items = Object.assign({}, s.items, {
    2: 100000, 3: 100000, 14: 100, 41: 1000, 39: 1000, 70: 1000,
    1403: 20, 1203: 20, 1424: 20, 1301: 100000, 1501: 100000, 1901: 1000, 80001: 100000, 85: 1000, 952001: 100,
    63: 30, 64: 30, 65: 400, 66: 30, 67: 30, 71: 5000, 6: 20000, 84: 10
  });
  s.apprentices = [
    { id: 2001, configId: 1, name: "弟子甲", realm: 1001, exp: 0, age: 18, lifetime: 100, deathTime: now + 1000000000, buildingId: 0, createTime: now, potential: 0, produce: 0, manage: 0, outdoor: 0, ability: 0, species: 1, attrs: [11] },
    { id: 2002, configId: 2, name: "弟子乙", realm: 1001, exp: 0, age: 18, lifetime: 100, deathTime: now + 1000000000, buildingId: 0, createTime: now, potential: 0, produce: 0, manage: 0, outdoor: 0, ability: 0, species: 1, attrs: [21] }
  ];

  function call(name, body) {
    const responses = handlers.handle(ctx, { name: name, body: body || {} });
    assert(Array.isArray(responses) && responses.length > 0, name + " returned no responses (explicit=" + handlers.isExplicit(name) + ")");
    responses.forEach(function (r) {
      assert(!!r.name, name + " response without name");
      const buf = proto.encodeMessage(r.name, r.obj || {});
      const back = proto.decodeMessage(r.name, buf);
      assert(back && typeof back === "object", name + " -> " + r.name + " decode failed");
    });
    return responses;
  }
  function first(responses) { return responses[0].obj || {}; }
  function find(responses, name) {
    return responses.find(function (r) { return r.name === name; });
  }
  function sumItems(list, itemId) {
    return (Array.isArray(list) ? list : []).reduce(function (a, it) {
      return a + (Number(it && it.ItemId) === Number(itemId) ? (Number(it.ItemNum) || 0) : 0);
    }, 0);
  }

  // ================= 主角成长 =================
  let r = call("CSMainRoleEatPillReq", { CostItems: [{ ItemId: 1403, Count: 1 }], ActionType: 0 });
  assert(Number(s.player.exp) === 5000, "main role pill exp");
  r = call("CSRoleLevelUp", {});
  assert(Number(s.player.level) === 2, "role level up");
  r = call("CSRoleRealmUpReq", {});
  assert(Number(s.player.realm) === 2, "role realm up");
  r = call("CSRoleCombat", {});
  assert(Number(first(r).CombatDic["1"]) > 0, "role combat");
  r = call("CSMainRoleEatPillReq", { CostItems: [{ ItemId: 1203, Count: 2 }], ActionType: 1 });
  log("主角吃丹/升级/境界/战力");

  // ================= 弟子成长 =================
  r = call("CSApprenticeEatPillReq", { ApprenticeId: 2001, CostItems: [{ ItemId: 1203, Count: 1 }], ActionType: 0 });
  assert(Number(s.apprentices[0].exp) >= 1000, "apprentice eat pill exp");
  r = call("CSApprenticeRealmUpReq", { ApprenticeId: 2001 });
  assert(s.apprentices[0].realm !== 1001, "apprentice realm up changed");
  r = call("CSApprenticeBatchRealmUpReq", { Reqs: [{ ApprenticeId: 2002 }] });
  assert(first(r).Resps.length === 1, "batch realm up response");
  r = call("CSApprenticeEatPillOneKeyReq", { ActionType: 0 });
  assert(Array.isArray(first(r).ApprenticeIds), "one key apprentice ids");
  r = call("CSApprenticeExtendLifeReq", { ExtendLifeInfos: [{ ApprenticeId: 2001, ItemId: 1901, Amount: 2 }] });
  r = call("CSApprenticeGetLvUpItemReq", { ApprenticeId: 2001 });
  assert(Array.isArray(first(r).Items) && first(r).Items.length > 0, "lv up item reward");
  s.apprentices[0].nextTryRealmUpTime = Date.now() + 3600000;
  r = call("CSAppRealmCdSpeedUpReq", { ApprenticeId: 2001, Lingyu: true });
  assert(Number(s.apprentices[0].nextTryRealmUpTime) === 0, "apprentice realm cd cleared");
  r = call("CSApprenticeLotteryReq", { Cnt: 2 });
  assert(first(r).Items.length === 2, "apprentice lottery");
  log("弟子吃丹/批量突破/延寿/升级道具/加速");

  // ================= 仙途天赋 =================
  r = call("CSPlayerPathInfoReq", {});
  assert(Number(first(r).PathInfo.CurPathId) === 1, "path info");
  r = call("CSPlayerPathTalentTreeReq", { TargetPathId: 1 });
  r = call("CSPlayerPathTalentAddPointReq", { NodeId: 1011 });
  assert(first(r).Nodes.some(function (n) { return Number(n.NodeId) === 1011 && Number(n.NodeLevel) >= 1; }), "talent node added");
  r = call("CSPlayerPathTalentResetReq", {});
  assert(first(r).Nodes.length === 0, "talent reset");
  r = call("CSPlayerPathRechooseReq", { NewPathId: 2 });
  assert(Number(find(r, "SCPlayerPathInfoResp").obj.PathInfo.CurPathId) === 2, "path rechoose");
  r = call("CSPlayerPathStartElixirFairReq", { ThemeId: 1 });
  const fairNodeId = first(r).NodeId;
  assert(fairNodeId > 0, "elixir fair started");
  r = call("CSPlayerPathQueryElixirFairRewardInfoReq", { NodeId: fairNodeId });
  assert(first(r).IsExist === true, "elixir fair exists");
  r = call("CSPlayerPathClaimElixirFairReq", { NodeId: fairNodeId });
  assert(first(r).Rewards.length > 0, "elixir fair claim rewards");
  r = call("CSPlayerPathSendPillReq", { TargetRoleId: 12345, PillId2Count: { 2: 1 } });
  assert(Number(first(r).SendPillCount) === 1, "path send pill");
  r = call("CSPlayerPathSendPillBySkillReq", { PillItemId: 2, TargetRoleId: [12345, 12346] });
  assert(Number(first(r).SendPillCount) >= 0, "path send pill by skill");
  log("仙途天赋/灵药宴/送丹");

  // ================= 神通 / 天书 / 羁绊 =================
  r = call("CSRoleShenTongInit", { ShenTongId: 1001 });
  assert(s.shentong.list.some(function (x) { return Number(x.shenTongId) === 1001; }), "shentong init");
  r = call("CSRoleShenTongLvUp", { ShenTongId: 1001 });
  const stItem = s.shentong.list.find(function (x) { return Number(x.shenTongId) === 1001; });
  assert(Number(stItem.level) >= 2, "shentong lv up");
  r = call("CSRoleShenTongEquip", { SlotIndex: 1, ShenTongId: 1001 });
  assert(Number(s.shentong.equipped[0]) === 1001, "shentong equip");
  r = call("CSRoleShenTongUnequip", { SlotIndex: 1 });
  assert(Number(s.shentong.equipped[0]) === 0, "shentong unequip");

  r = call("CSRoleSutraUnlockReq", { RoleId: s.player.roleId, SlotId: 1 });
  r = call("CSRoleSutraUpgradeReq", { RoleId: s.player.roleId, SutraId: 821001 });
  r = call("CSRoleSutraUpgradeAllReq", {});
  r = call("CSSutraBookUpgradeReq", { RoleId: s.player.roleId, BookId: 201, CurLvl: 1, Nextlvl: 2 });
  r = call("CSSutraLotteryReq", { RoleId: s.player.roleId, LotteryId: 1, Multi: false });
  r = call("CSSetSutraSlotReq", { RoleId: s.player.roleId, SutraId: 821001, SlotId: 1 });
  r = call("CSSetupSutraReq", {});
  r = call("CSDebrisMergeSutraReq", { RoleId: s.player.roleId, SutraId: 821001 });
  r = call("CSDebrisMergeSutraAllReq", {});
  r = call("CSResetSutraSlotReq", { RoleId: s.player.roleId });
  assert(s.sutra.wears.length === 0, "reset sutra slot");
  r = call("CSGMAddSutraReq", { RoleId: s.player.roleId, Sutras: [{ Id: 821002, StarLvl: 1 }] });
  r = call("CSGMRemoveSutraReq", { RoleId: s.player.roleId, SutraIds: [821002] });

  r = call("CSVinculoActive", { VinculoId: 1 });
  assert(s.vinculo.map["1"].active === true, "vinculo active");
  r = call("CSVinculoAddExp", { VinculoId: 1, CostItemMap: { 2: 2 } });
  assert(Number(s.vinculo.map["1"].exp) > 0 || Number(s.vinculo.map["1"].lv) > 1, "vinculo add exp");
  log("神通/天书/羁绊");

  // ================= 丹房 / 炼丹 =================
  r = call("CSQueryAlchimiaInfoReq", {});
  assert(first(r).Level >= 1, "alchimia info");
  r = call("CSQueryAlchimiaInfoReqV2", {});
  assert(first(r).AlchimiaFormulationGroupStructs.length > 0, "alchimia info v2");
  r = call("CSAlchimiaPreviewReq", { FormulationGroupId: 101 });
  assert(first(r).formPreviews.length === 1, "alchimia preview");
  r = call("CSUseFormulationItemReq", { ItemId: 101 });
  assert(first(r).IsSuccess === true, "use formulation item");
  r = call("CSAlchimiaExecReq", { FormulationGroupId: 101, Count: 2 });
  assert(first(r).FormulationGroupId === 101, "alchimia exec");
  r = call("CSStartAlchimiaReq", { FormulationGroupId: 101, Count: 2, LineType: 1 });
  assert(Number(first(r).Data.Count) === 2, "alchimia start line");
  r = call("CSAlchimiaSpeedUpReq", { Lingyu: true, LineType: 1 });
  r = call("CSRecieveAlchimiaRewardReq", { LineType: 1 });
  assert(first(r).TotalCount === 2, "alchimia receive");
  r = call("CSStartAlchimiaReq", { FormulationGroupId: 101, Count: 1, LineType: 1 });
  r = call("CSCancelAlchimiaReq", { LineType: 1 });
  assert(first(r).LineType === 1, "alchimia cancel");
  r = call("CSStartAlchimiaReq", { FormulationGroupId: 101, Count: 1, LineType: 1 });
  r = call("CSFixAlchimiaReq", {});
  assert(first(r).resp.FormulationGroupId === 101, "alchimia fix");
  r = call("CSSetAutoAlchRecoverPill", { IsOpen: true });
  r = call("CSNewbieFormulationGroupUnlockReq", { FormulationGroupId: 101 });
  log("丹房/炼丹整条链路");

  // ================= 渡劫 =================
  r = call("CSDuJieWorldStartReq", { DuJieId: 2 });
  assert(Number(first(r).DuJieId) === 2, "dujie start");
  r = call("CSQuerySelfBuildingDuJieReq", {});
  assert(first(r).SelfInfo.DuJieRoleInfo.RoleId > 0, "dujie self info");
  r = call("CSHelpBuidlingDuJieReq", { DuJieRole: 555, Code: "ABC", DuJieRoleMainCityLv: 5 });
  assert(first(r).TargetRoleDuJieInfo.BuildingDuJieCode === "ABC", "dujie help");
  r = call("CSGuildBuildingDuJieListReq", {});
  assert(first(r).Infos.length >= 1, "dujie guild list");
  r = call("CSDuJieFinishedReq", { DuJieType: 1 });
  r = call("CSGetBuildingDuJieReward", {});
  log("渡劫起劫/求助/完成/领奖");

  // ================= 编队 / 战斗队列 =================
  r = call("CSBattleFormationQuery", { BattleFormationType: 1 });
  assert(find(r, "SCBattleFormation").obj.Formation.BattleFormationType === 1, "formation query");
  r = call("CSBattleFormationMovePos", { BattleFormationType: 1, ToPos: { 1: 3 } });
  r = call("CSBattleFormationMoveFbPos", { BattleFormationType: 1, SkinId: 1 });
  r = call("CSBattleFormationMoveAfPos", { BattleFormationType: 1, ToPos: { 1: 1 } });
  r = call("CSBattleFormationSlgQuery1", { BattleFormationTypies: [1, 2], BattleFieldType: 1 });
  assert(first(r).Formations.length === 2, "slg query1");
  r = call("CSBattleFormationSlgQueryDefence", { BattleFieldType: 1 });
  assert(first(r).DefenseOrder.length === 5, "slg defence query");
  r = call("CSBattleFormationSlgChangeDefence", { DefenseOrder: [1, 2, 3, 4, 5], IsInDefense: { 1: true }, BattleFieldType: 1 });
  r = call("CSBattleFormationSetJoinOfflineReq", { IsForbidOffline: { 1: true }, DisableAutoJoinNormalRallyNpc: true });
  r = call("CSBattleFormationSlgMovePos", { BattleFormationType: 1, ToPos: { 1: 2 }, BattleFieldType: 1 });
  r = call("CSBattleFormationSlgMoveFbPos", { BattleFormationType: 1, SkinId: 2, BattleFieldType: 1 });
  r = call("CSBattleFormationSlgMoveAfPos", { BattleFormationType: 1, ToPos: { 1: 1 }, BattleFieldType: 1 });
  r = call("CSBattleFormationSlgMovePosMulti", { CSBattleFormationSlgMovePos: [{ BattleFormationType: 1, ToPos: { 1: 2 }, BattleFieldType: 1 }] });
  r = call("CSBattleFormationSlgMoveFbPosMulti", { Reqs: [{ BattleFormationType: 1, SkinId: 1, BattleFieldType: 1 }] });
  r = call("CSBattleFormationSlgMoveAfPosMulti", { CSBattleFormationSlgMoveAfPos: [{ BattleFormationType: 1, ToPos: { 1: 1 }, BattleFieldType: 1 }] });
  r = call("CSSyncBattleFormationReq", { FromBattleFormation: 1, ToBattleFormation: 2 });
  assert(first(r).Formations.length === 5, "sync formation");

  r = call("CSFightQueueQueryReq", { RoleId: s.player.roleId });
  r = call("CSFightQueueRoleInfoReq", { RoleId: s.player.roleId });
  assert(first(r).EditorInfos.length === 1, "fight queue role info");
  r = call("CSSetFightQueueEditorReq", { FairyIds: [81000], SutraIds: [821001], Soldiers: {} });
  r = call("CSFightQueueGoToBattleReq", { RoleId: s.player.roleId, QueueId: 1, FairyIds: [81000], SutraIds: [821001], TargetX: 10, TargetY: 10, ArmyType: 1 });
  assert(first(r).RoleInfo.QueueId === 1, "fight queue go battle");
  r = call("CSFightQueueQueryReq", { RoleId: s.player.roleId, QueueIds: [1] });
  assert(first(r).QueueInfos.length === 1, "fight queue query by id");
  r = call("CSFightQueueAddSutraIdsReq", { RoleId: s.player.roleId, QueueId: 1, SutraIds: [821001] });
  assert(first(r).RoleInfo.QueueId === 1, "fight queue add sutra");
  r = call("CSFightQueueRecalculateCombatReq", { RoleId: s.player.roleId, QueueId: 1, FairyIds: [81000], Soldiers: {} });
  assert(first(r).RoleInfo.QueueId === 1, "fight queue recalc");
  r = call("CSFightQueueSpeedUpReq", { QueueId: 1, UseItemId: 14 });
  r = call("CSFightQueueRecallReq", { QueueId: 1, UseItemId: 14 });
  r = call("CSFightQueueGMStartReq", { RoleId: s.player.roleId, QueueId: 2, SlgMosnsterId: 1, PosX: 5, PosY: 5, ReqIndex: 1 });
  assert(first(r).ReqIndex === 1, "fight queue gm start");
  r = call("CSFightQueueGMGoToBattleReq", { RoleId: s.player.roleId, QueueId: 2, FairyIds: [81000], SutraIds: [], ReqIndex: 2 });
  assert(first(r).ReqIndex === 2, "fight queue gm go battle");

  r = call("CSBattlePVPStartReq", { RoleId: s.player.roleId, BattleTypeId: 1, EnemyId: 12345, ReqIndex: 1, Query: true });
  assert(first(r).BattleV2.Attacker.RoleID > 0, "pvp start");
  r = call("CSBattleStageSimulateBattleReq", { RoleId: s.player.roleId, BattleStageId: 1001, BattleTypeId: 1, ReqIndex: 1 });
  assert(first(r).resp.Details.FightTime > 0, "simulate battle details");
  s.battle.pass = 1010;
  r = call("CSGetBattleStageChapterRewardReq", { ChapterId: 1 });
  assert(first(r).Rewards.length > 0, "chapter reward");
  r = call("CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  assert(first(r).PassedStageIds.BattleStageId.length >= 10, "passed battle reward");
  log("布阵/战斗队列/PVP/模拟战/章节与通关奖励");

  // ================= 装备 / 法宝 / 至宝 =================
  const gUid = s.gears[0].uid;
  // ---- 仙友装备 0 基等级与配置驱动强化 ----
  const starterGear = s.gears.find(function (g) { return g.uid === gUid; });
  assert(starterGear && Number(starterGear.level) === 0, "starter gear level should start at 0");
  const before201 = { i71: Number(s.items["71"]) || 0, i6: Number(s.items["6"]) || 0 };
  r = call("CSFairyGearEnhReq", { GearUid: gUid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 0, "700201 (group 201 maxLevel=0) must not be enhanceable");
  assert((Number(s.items["71"]) || 0) === before201.i71 && (Number(s.items["6"]) || 0) === before201.i6, "700201 enhance must not consume items");
  r = call("CSGearEnhanceReq", { GearUid: gUid, Materials: [], Items: { 3: 10 } });
  assert(first(r).Gear.ForgeLevel === 1, "gear enhance should go 0 -> 1, got " + first(r).Gear.ForgeLevel);
  r = call("CSGearForgeReq", { GearUid: gUid, Materials: [] });
  assert(Number(s.gears.find(function (g) { return g.uid === gUid; }).stage) >= 1, "gear forge");
  r = call("CSGearLockReq", { GearUid: gUid, Lock: true });
  r = call("CSGearReforgeReq", { GearUid: gUid, Enhance: true, Forge: true });
  assert(Number(first(r).Gear.ForgeLevel) === 0, "gear reforge should reset to 0, got " + first(r).Gear.ForgeLevel);

  // 打造 700301（enhanceGroup=301）后验证 0→1→2→3 配置扣费、上限 15 与属性行。
  const beforeCraftCount = (s.gears || []).length;
  const before65 = Number(s.items["65"]) || 0;
  r = call("CSFairyGearCraftReq", { CfgId: 700301 });
  const craftList = find(r, "SCFairyGearListResp");
  assert(craftList && craftList.obj.Gears.length === beforeCraftCount + 1, "craft 700301 failed");
  assert((Number(s.items["65"]) || 0) === before65 - 40, "craft 700301 should consume 65x40");
  const crafted = s.gears[s.gears.length - 1];
  assert(Number(crafted.cfgId) === 700301 && Number(crafted.level) === 0, "crafted 700301 must start at level 0");
  assert(Number((craftList.obj.Gears.find(function (g) { return Number(g.Uid) === Number(crafted.uid); }) || {}).Level) === 0, "crafted gear response Level must be 0");
  s.items["71"] = 5000;
  s.items["6"] = 20000;
  const before3Enh = Number(s.items["3"]) || 0;
  const spent71Before = Number((s.counters.itemSpent || {})["71"]) || 0;
  const spent6Before = Number((s.counters.itemSpent || {})["6"]) || 0;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 1, "700301 enhance should go 0 -> 1");
  assert(Number(s.items["71"]) === 4950 && Number(s.items["6"]) === 18750, "700301 enhance 0->1 cost should be 71x50 + 6x1250, items=" + s.items["71"] + "/" + s.items["6"]);
  assert(Number(s.items["3"]) === before3Enh, "700301 enhance must not consume item 3");
  assert((Number((s.counters.itemSpent || {})["71"]) || 0) === spent71Before + 50 && (Number((s.counters.itemSpent || {})["6"]) || 0) === spent6Before + 1250, "700301 enhance itemSpent counters mismatch");
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 2 && Number(s.items["71"]) === 4900 && Number(s.items["6"]) === 17500, "700301 enhance 1->2 cost should be 71x50 + 6x1250");
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 3 && Number(s.items["71"]) === 4850 && Number(s.items["6"]) === 16250, "700301 enhance 2->3 cost should be row2 71x50 + 6x1250");
  const enhAt3 = first(r).Gear;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 4 && Number(s.items["71"]) === 4750 && Number(s.items["6"]) === 13750, "700301 enhance 3->4 cost should be row3 71x100 + 6x2500");
  s.items["71"] = 49;
  s.items["6"] = 10000;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 4 && Number(s.items["71"]) === 49 && Number(s.items["6"]) === 10000, "700301 enhance insufficient must not level or consume");
  crafted.level = 14;
  s.items["71"] = 1000;
  s.items["6"] = 10000;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 5 });
  assert(Number(first(r).Gear.Level) === 15 && Number(s.items["71"]) === 850 && Number(s.items["6"]) === 6250, "700301 enhance 14->15 should consume row14 71x150 + 6x3750 and cap at 15");
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 15 && Number(s.items["71"]) === 850 && Number(s.items["6"]) === 6250, "700301 at max level 15 must not consume or level");
  const enh301 = config.table("fairygear_tbfairygearenhance").filter(function (r2) { return Number(r2.groupid) === 301; });
  const row3c = enh301.find(function (r2) { return Number(r2.level) === 3; });
  const expProps3 = {};
  (row3c.attr || []).forEach(function (p) { expProps3[Number(p[0])] = Number(p[1]); });
  assert(enhAt3 && enhAt3.Attrs && Number(enhAt3.Attrs.Props["22002"]) === Number(expProps3["22002"]) && Number(enhAt3.Attrs.Props["23002"]) === Number(expProps3["23002"]), "gear level 3 attrs must read enhance row level=3: " + JSON.stringify(enhAt3 && enhAt3.Attrs));
  const before3Dis = Number(s.items["3"]) || 0;
  r = call("CSFairyGearDisassembleReq", { GearUid: [crafted.uid] });
  assert((Number(s.items["3"]) || 0) === before3Dis + Math.max(50, 15 * 30), "gear disassemble level15 should refund 450 lingshi");

  // ---- 百炼坊材料转化（fairygear_tbfairygearmaterial 63..67）----
  s.items["63"] = 20; s.items["64"] = 20; s.items["65"] = 20; s.items["66"] = 20; s.items["67"] = 20;
  const before67Spent = Number((s.counters.itemSpent || {})["67"]) || 0;
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 4 });
  let matResp = find(r, "SCFairyMatAssembleResp");
  assert(matResp && matResp.obj.Items.length === 1 && Number(matResp.obj.Items[0].ItemId) === 66 && Number(matResp.obj.Items[0].ItemNum) === 1, "mat assemble 67x4 -> 66x1 items mismatch");
  assert(Number(s.items["67"]) === 16 && Number(s.items["66"]) === 21, "mat assemble 67x4 inventory mismatch");
  assert(find(r, "SCItemListResp"), "mat assemble must push SCItemListResp");
  assert(!find(r, "SCFairyQuery"), "mat assemble must not push SCFairyQuery");
  assert((Number((s.counters.itemSpent || {})["67"]) || 0) === before67Spent + 4, "mat assemble must track itemSpent 67");
  // 非 4 倍数向下取整：Num=6 只消耗 4 产 1。
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 6 });
  matResp = find(r, "SCFairyMatAssembleResp");
  assert(matResp.obj.Items.length === 1 && Number(matResp.obj.Items[0].ItemNum) === 1 && Number(s.items["67"]) === 12, "mat assemble Num=6 should floor to 4 consumed");
  // 数量不足 / 品质 5 不可合成，拒绝且不扣。
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 16 });
  assert(find(r, "SCFairyMatAssembleResp").obj.Items.length === 0 && Number(s.items["67"]) === 12, "mat assemble insufficient must reject");
  r = call("CSFairyMatAssembleReq", { CfgId: 63, Num: 4 });
  assert(find(r, "SCFairyMatAssembleResp").obj.Items.length === 0 && Number(s.items["63"]) === 20, "mat assemble quality 5 must reject");
  // 4:1 正向链 67->66->65->64->63。
  s.items["63"] = 20; s.items["64"] = 20; s.items["65"] = 20; s.items["66"] = 20; s.items["67"] = 20;
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 8 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 2 && Number(s.items["67"]) === 12 && Number(s.items["66"]) === 22, "chain 67x8 -> 66x2");
  r = call("CSFairyMatAssembleReq", { CfgId: 66, Num: 16 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 4 && Number(s.items["66"]) === 6 && Number(s.items["65"]) === 24, "chain 66x16 -> 65x4");
  r = call("CSFairyMatAssembleReq", { CfgId: 65, Num: 20 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 5 && Number(s.items["65"]) === 4 && Number(s.items["64"]) === 25, "chain 65x20 -> 64x5");
  r = call("CSFairyMatAssembleReq", { CfgId: 64, Num: 24 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 6 && Number(s.items["64"]) === 1 && Number(s.items["63"]) === 26, "chain 64x24 -> 63x6");
  // 反向 1:4 分解链 63->64->65->66->67。
  s.items["63"] = 2; s.items["64"] = 1; s.items["65"] = 1; s.items["66"] = 1; s.items["67"] = 0;
  r = call("CSFairyMatDisassembleReq", { CfgId: 63, Num: 1 });
  let disResp = find(r, "SCFairyMatDisassembleResp");
  assert(disResp && disResp.obj.Items.length === 1 && Number(disResp.obj.Items[0].ItemId) === 64 && Number(disResp.obj.Items[0].ItemNum) === 4, "mat disassemble 63x1 -> 64x4 items mismatch");
  assert(Number(s.items["63"]) === 1 && Number(s.items["64"]) === 5, "mat disassemble 63x1 inventory mismatch");
  assert(find(r, "SCItemListResp") && !find(r, "SCFairyQuery"), "mat disassemble must push item list only");
  r = call("CSFairyMatDisassembleReq", { CfgId: 64, Num: 1 });
  assert(Number(find(r, "SCFairyMatDisassembleResp").obj.Items[0].ItemNum) === 4 && Number(s.items["64"]) === 4 && Number(s.items["65"]) === 5, "chain disassemble 64x1 -> 65x4");
  r = call("CSFairyMatDisassembleReq", { CfgId: 65, Num: 1 });
  assert(Number(s.items["65"]) === 4 && Number(s.items["66"]) === 5, "chain disassemble 65x1 -> 66x4");
  r = call("CSFairyMatDisassembleReq", { CfgId: 66, Num: 1 });
  assert(Number(s.items["66"]) === 4 && Number(s.items["67"]) === 4, "chain disassemble 66x1 -> 67x4");
  r = call("CSFairyMatDisassembleReq", { CfgId: 67, Num: 1 });
  assert(find(r, "SCFairyMatDisassembleResp").obj.Items.length === 0 && Number(s.items["67"]) === 4, "mat disassemble quality 1 must reject");
  r = call("CSFairyMatDisassembleReq", { CfgId: 63, Num: 5 });
  assert(find(r, "SCFairyMatDisassembleResp").obj.Items.length === 0 && Number(s.items["63"]) === 1, "mat disassemble insufficient must reject");
  // 保留仙友碎片 fallback（传仙友 CfgId 时仍走原逻辑并推 SCFairyQuery）。
  const fbFairy = config.table("character_tbfairy").find(function (x) {
    return Number(x.id) > 0 && Number(x.debris_id) > 0 && Number(x.debris_num) > 0;
  });
  if (fbFairy) {
    s.items[String(fbFairy.debris_id)] = Math.max(Number(s.items[String(fbFairy.debris_id)]) || 0, Number(fbFairy.debris_num));
    r = call("CSFairyMatAssembleReq", { CfgId: Number(fbFairy.id), Num: 1 });
    assert(find(r, "SCFairyMatAssembleResp") && find(r, "SCFairyQuery"), "legacy fairy debris assemble fallback must stay intact");
  }

  // ---- 本命法宝登录/请求契约 ----
  r = call("CSFaBaoInfoReq", { RoleId: s.player.roleId });
  let fb = first(r);
  assert(Number(fb.FaBao.CfgId) === 100001 && Number(fb.FaBao.Schedule) === 0, "fabao info default cfg/schedule mismatch: " + JSON.stringify(fb.FaBao));
  assert(Array.isArray(fb.FaBaoDiamondList), "fabao info FaBaoDiamondList must be array");
  assert(Number(fb.Attrs.Props["21002"]) === 216 && Number(fb.Attrs.Props["22002"]) === 25 && Number(fb.Attrs.Props["23002"]) === 1, "fabao info attrs mismatch: " + JSON.stringify(fb.Attrs));
  assert(fb.AttrDetails && fb.AttrDetails["1"] && Number(fb.AttrDetails["1"].Props["21002"]) === 216, "fabao info AttrDetails[1] mismatch");
  assert(fb.AttrToFairyRate && Number(fb.AttrToFairyRate["21002"]) === 1000 && Number(fb.AttrToFairyRate["22002"]) === 1000 && Number(fb.AttrToFairyRate["23002"]) === 1000, "fabao AttrToFairyRate must be object map: " + JSON.stringify(fb.AttrToFairyRate));
  assert(Object.keys(fb.Skins || {}).length === 7 && fb.Skins["1"] && fb.Skins["1"].IsOwned === true && fb.Skins["2"] && fb.Skins["2"].IsOwned === false, "fabao skin ownership mismatch");
  r = call("CSFaBaoSwitchSkinReq", { SkinId: 2 });
  assert(Number(first(r).FaBao.SkinInUse) === 0, "fabao switch to unowned skin 2 must be rejected");
  r = call("CSFaBaoSwitchSkinReq", { SkinId: 1 });
  assert(Number(first(r).FaBao.SkinInUse) === 1, "fabao default skin 1 should be owned and switchable");
  let fbInfo = find(r, "SCFaBaoInfoResp");
  assert(fbInfo && fbInfo.obj.Skins["1"].IsOwned === true && fbInfo.obj.AttrDetails["1"] && fbInfo.obj.AttrToFairyRate["21002"] !== undefined, "fabao switch must push full SCFaBaoInfoResp");
  // 升级 100001 -> 100002 需 85x100；不足不升级不扣费。
  s.items["85"] = 99;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100001 && Number(s.items["85"]) === 99, "fabao upgrade must reject when 85 insufficient");
  s.items["85"] = 1000;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100002 && Number(s.items["85"]) === 900, "fabao upgrade 100001->100002 should consume 85x100");
  fbInfo = find(r, "SCFaBaoInfoResp");
  assert(fbInfo && Number(fbInfo.obj.Attrs.Props["21002"]) === 657 && fbInfo.obj.AttrDetails["1"] && Number(fbInfo.obj.AttrDetails["1"].Props["21002"]) === 657 && Number(fbInfo.obj.AttrToFairyRate["21002"]) === 1000, "fabao upgrade SCFaBaoInfoResp full fields mismatch");
  // 法宝满阶（100002 schedule=2）时主角突破应推进到下一 stage 首行（100003, schedule=0）并推 SCFaBaoInfoResp。
  s.fabao.cfgId = 100002;
  s.fabao.schedule = 2;
  const realmBeforeBreak = Number(s.player.realm);
  r = call("CSRoleRealmUpReq", {});
  assert(Number(s.player.realm) === realmBeforeBreak + 1, "role realm up for fabao breakthrough failed");
  const fbBreakInfo = find(r, "SCFaBaoInfoResp");
  assert(fbBreakInfo && Number(fbBreakInfo.obj.FaBao.CfgId) === 100003 && Number(fbBreakInfo.obj.FaBao.Schedule) === 0, "fabao breakthrough should advance 100002 -> 100003 schedule 0, got " + JSON.stringify(fbBreakInfo && fbBreakInfo.obj.FaBao));
  // 未满阶时普通境界突破不得推进法宝。
  s.fabao.cfgId = 100001;
  s.fabao.schedule = 0;
  const realmBeforeBreak2 = Number(s.player.realm);
  r = call("CSRoleRealmUpReq", {});
  assert(Number(s.player.realm) === realmBeforeBreak2 + 1 && Number(s.fabao.cfgId) === 100001 && Number(s.fabao.schedule) === 0, "fabao must not advance when current stage is not max");
  // stage_cost：100010 cost=85x100 + stage_cost=84x2；任一不足都不升级不扣费。
  s.fabao.cfgId = 100010;
  s.fabao.schedule = 5;
  s.items["85"] = 100;
  s.items["84"] = 1;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100010 && Number(s.items["85"]) === 100 && Number(s.items["84"]) === 1, "fabao upgrade must reject when stage_cost 84 insufficient");
  s.items["84"] = 2;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100011 && (Number(s.items["85"]) || 0) === 0 && (Number(s.items["84"]) || 0) === 0, "fabao upgrade 100010->100011 should consume cost+stage_cost");
  // 已满阶（100250 next_id=0）不再升级也不扣费。
  s.fabao.cfgId = 100250;
  s.fabao.schedule = 5;
  s.items["85"] = 100;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100250 && Number(s.items["85"]) === 100, "max fabao must not upgrade or consume");

  // ---- 旧存档一次性 0 基迁移（1 基 level4 -> 0 基 level3，属性行不变）----
  const oldKey = "u_" + (930000000 + Math.floor(Math.random() * 9000000)) + "_s_1";
  const oldPath = store.savePathFor(oldKey);
  fs.mkdirSync(path.dirname(oldPath), { recursive: true });
  const row201 = config.table("fairygear_tbfairygearenhance").find(function (r2) { return Number(r2.groupid) === 201 && Number(r2.level) === 0; });
  fs.writeFileSync(oldPath, JSON.stringify({
    version: 2,
    player: { userId: Number(oldKey.split("_")[1]), roleId: 10001, serverId: 1, name: "旧档迁移", realm: 1, level: 1 },
    items: {},
    gears: [
      { uid: 1, cfgId: 700301, level: 4, star: 0, stage: 0, fairyCfgId: 0 },
      { uid: 2, cfgId: 700201, level: 1, star: 0, stage: 0, fairyCfgId: 0 }
    ]
  }), "utf8");
  const oldState = store.loadSave(oldKey, { userId: Number(oldKey.split("_")[1]), serverId: 1, roleId: 10001, name: "旧档迁移" });
  assert(oldState.gearLevelZeroBased === true, "old save migration flag gearLevelZeroBased missing");
  assert(Number(oldState.gears[0].level) === 3 && Number(oldState.gears[1].level) === 0, "old save gear levels should migrate 4->3 and 1->0: " + JSON.stringify(oldState.gears.map(function (g) { return g.level; })));
  const migResps = store.runWithSave(oldKey, function () {
    return handlers.handle(ctx, { name: "CSFairyGearListReq", body: {} });
  });
  const migList = migResps.find(function (x) { return x.name === "SCFairyGearListResp"; });
  const migG301 = migList && migList.obj.Gears.find(function (g) { return Number(g.Uid) === 1; });
  const migG201 = migList && migList.obj.Gears.find(function (g) { return Number(g.Uid) === 2; });
  assert(migG301 && Number(migG301.Level) === 3 && Number(migG301.Attrs.Props["22002"]) === Number(expProps3["22002"]) && Number(migG301.Attrs.Props["23002"]) === Number(expProps3["23002"]), "migrated 700301 level3 attrs should remain row3: " + JSON.stringify(migG301));
  const exp201 = {};
  (row201.attr || []).forEach(function (p) { exp201[Number(p[0])] = Number(p[1]); });
  assert(migG201 && Number(migG201.Level) === 0 && Number(migG201.Attrs.Props["22002"]) === Number(exp201["22002"]) && Number(migG201.Attrs.Props["23002"]) === Number(exp201["23002"]), "migrated 700201 level0 should use row0 attrs: " + JSON.stringify(migG201));
  try { fs.unlinkSync(oldPath); } catch (e) {}

  r = call("CSFaBaoDiamondUpgradeReq", { RoleId: s.player.roleId, CfgId: 1 });
  r = call("CSFaBaoDiamondPromoteReq", { DiamondType: 1, CostDiamonds: {} });
  r = call("CSFaBaoSelectedDiamondReq", { RoleId: s.player.roleId, CfgIds: [1] });
  r = call("CSFaBaoUnSelectedDiamondReq", { RoleId: s.player.roleId, CfgIds: [1] });
  r = call("CSFaBaoDiamondAutoComposeReq", { DiamondType: 1, PreviewDiamonds: {} });
  r = call("CSFaBaoStartRefineSkinReq", { SkinId: 1 });
  r = call("CSFaBaoSpeedRefineSkinReq", { SkinId: 1, CostItems: [], Lingyu: true });
  r = call("CSFaBaoRefineSkinReq", { SkinId: 1 });
  assert(first(r).IsSucceed === true, "fabao refine skin");
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "玄天" });
  assert(first(r).SkinData.SkinNickName === "玄天", "fabao skin name");
  // 二次改名消耗 TbConstant.fabao_rename_cost（灵玉 2×200）；不足或超长拒绝且不改名不扣费。
  const lyBeforeRename2 = Number(s.items["2"]) || 0;
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "玄天剑" });
  assert(first(r).ErrCode === 0 && first(r).SkinData.SkinNickName === "玄天剑" && Number(first(r).SkinData.NameChangeCnt) === 2, "second fabao rename failed");
  assert(Number(s.items["2"]) === lyBeforeRename2 - 200, "second fabao rename should consume 2x200 lingyu, got " + s.items["2"] + " from " + lyBeforeRename2);
  s.items["2"] = 199;
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "玄天剑二" });
  assert(first(r).ErrCode !== 0 && first(r).SkinData.SkinNickName === "玄天剑" && Number(s.items["2"]) === 199, "rename insufficient lingyu must reject without change/charge");
  s.items["2"] = lyBeforeRename2 - 200;
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "七个字的法宝名" });
  assert(first(r).ErrCode !== 0 && first(r).SkinData.SkinNickName === "玄天剑", "rename over max length should reject");
  r = call("CSFaBaoSwitchSkinReq", { SkinId: 1 });
  assert(Number(first(r).FaBao.SkinInUse) === 1, "fabao switch skin");
  r = call("CSFaBaoStartRefineSkinReq", { SkinId: 2 });
  r = call("CSFaBaoCancelRefineSkinReq", { SkinId: 2 });

  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  let zBase = first(r);
  assert(zBase.Lottery && Number(zBase.Lottery.CfgId) >= 1 && Number(zBase.Lottery.CfgId) <= 4, "zhibao base info returns legal lottery cfgId");
  assert(Number(s.zhibaoLottery.cfgId) === Number(zBase.Lottery.CfgId) && Number(s.zhibaoLottery.startTime) > 0, "zhibao lottery cfgId/startTime persisted");
  assert(Array.isArray(zBase.ZhiBaoList) && zBase.ZhiBaoList.some(function (z) { return Number(z.CfgId) === 1; }), "zhibao base info starter zhibao");
  r = call("CSZhiBaoUpgradeReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(Number(first(r).ZhiBao.Lvl) === 1, "zhibao upgrade");
  r = call("CSZhiBaoChargeEnergyReq", { RoleId: s.player.roleId, CfgId: 1 });
  r = call("CSZhiBaoUseReq", { RoleId: s.player.roleId, CfgId: 1, GiftId: 1 });
  assert(first(r).Items.length > 0, "zhibao use rewards");

  // 旧存档 cfgId=0 兼容：BaseInfo 必须修正为合法档位并落盘。
  s.zhibaoLottery = { cfgId: 0, startTime: 0, freeCnt: 0 };
  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  zBase = first(r);
  assert(Number(zBase.Lottery.CfgId) === 1 && Number(zBase.Lottery.StartTime) > 0, "legacy cfgId=0 normalized to tier 1");
  assert(Number(s.zhibaoLottery.cfgId) === 1 && Number(s.zhibaoLottery.startTime) > 0, "normalized legacy lottery persisted");

  function setLottery(cfgId, freeCnt) {
    s.zhibaoLottery = { cfgId: cfgId, startTime: Date.now(), freeCnt: freeCnt || 0 };
  }
  function withRandom(value, fn) {
    const old = Math.random;
    Math.random = function () { return value; };
    try { return fn(); } finally { Math.random = old; }
  }

  // 单抽（不中至宝）：0.999 权重命中 gifts 末尾 [14,1,500]，并附带固定 gift。
  setLottery(1, 0);
  s.items["40"] = 0;
  const b39Single = Number(s.items["39"]) || 0;
  const b14Single = Number(s.items["14"]) || 0;
  r = withRandom(0.999, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  });
  let lotResp = first(r);
  assert(Number(lotResp.Lottery.CfgId) === 1 && Number(lotResp.Lottery.FreeCnt) === 0, "zhibao single paid draw keeps tier1 and FreeCnt 0");
  assert(Number(s.items["39"]) === b39Single - 1, "zhibao single draw consumes 1 item39");
  assert(Number(s.items["14"]) === b14Single + 501, "zhibao single draw grants gift(500) + weighted outcome(1) of item14");
  assert(sumItems(lotResp.Items, 80007) === 175 && sumItems(lotResp.Items, 2) === 3000 &&
    sumItems(lotResp.Items, 80001) === 6300 && sumItems(lotResp.Items, 14) === 501,
  "zhibao single draw response items match fixed gift + weighted outcome");
  assert(!find(r, "SCZhiBaoAddResp"), "weighted zhibao draw does not add zhibao");

  // 连抽：客户端 LOTTERY_COUNT_5=5，固定扣 5 个道具 39。
  setLottery(1, 0);
  s.items["40"] = 0;
  const b39Multi = Number(s.items["39"]) || 0;
  r = withRandom(0.999, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: true });
  });
  lotResp = first(r);
  assert(Number(lotResp.Lottery.CfgId) === 1, "zhibao multi draw keeps tier1");
  assert(Number(s.items["39"]) === b39Multi - 5, "zhibao multi draw consumes 5 item39");
  assert(lotResp.Items.length === 25 && sumItems(lotResp.Items, 14) === 2505, "zhibao multi draw returns 5 outcomes with gifts");
  assert(find(r, "SCZhiBaoBaseInfoResp") && Array.isArray(find(r, "SCZhiBaoBaseInfoResp").obj.ZhiBaoList), "zhibao multi draw returns base info list");

  // 道具不足：拒绝且不回退消耗道具 2，也不发奖；旧档/非法 cfgId 在失败分支也应归一化并落盘。
  s.zhibaoLottery = { cfgId: 0, startTime: 0, freeCnt: 0 };
  s.items["40"] = 0;
  const b14Fail = Number(s.items["14"]) || 0;
  const b2Fail = Number(s.items["2"]) || 0;
  s.items["39"] = 0;
  r = call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  lotResp = first(r);
  assert((lotResp.Items || []).length === 0, "zhibao draw rejected without cost item39");
  assert(Number(s.items["39"]) === 0 && Number(s.items["2"]) === b2Fail && Number(s.items["14"]) === b14Fail, "rejected zhibao draw keeps currencies/items untouched");
  assert(Number(lotResp.Lottery.CfgId) === 1 && Number(lotResp.Lottery.FreeCnt) === 0, "rejected zhibao draw still returns legal normalized lottery cfgId");
  const failDisk = JSON.parse(fs.readFileSync(store.savePathFor(saveKey), "utf8"));
  assert(Number(failDisk.zhibaoLottery && failDisk.zhibaoLottery.cfgId) === 1 && Number(failDisk.zhibaoLottery.startTime) > 0, "failed draw persisted normalized zhibao lottery cfgId/startTime");

  // 免费抽：VIP 经验(道具40) >= 当前档位 exp 且未拥有对应至宝时，每档 1 次。
  setLottery(1, 0);
  s.items["40"] = 3000;
  s.items["39"] = 0;
  r = withRandom(0.999, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  });
  lotResp = first(r);
  assert((lotResp.Items || []).length === 5 && Number(s.items["39"]) === 0, "zhibao free draw succeeds without cost item39");
  assert(Number(lotResp.Lottery.CfgId) === 1 && Number(lotResp.Lottery.FreeCnt) === 1, "zhibao free draw increments FreeCnt");
  assert(Number(s.zhibaoLottery.freeCnt) === 1, "zhibao free draw FreeCnt persisted");
  r = call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  lotResp = first(r);
  assert((lotResp.Items || []).length === 0 && Number(s.zhibaoLottery.freeCnt) === 1, "zhibao free draw only once per tier");

  // 命中至宝：返回激活道具 124（用于客户端新道具标识），自动转 125 并激活 cfgId4，随后档位推进到 tier2。
  setLottery(1, 0);
  s.items["40"] = 0;
  s.items["39"] = 10;
  const b125Rare = Number(s.items["125"]) || 0;
  assert(!(s.zhibaos || []).some(function (z) { return Number(z.cfgId) === 4; }), "zhibao4 unowned before rare hit");
  r = withRandom(0, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  });
  lotResp = first(r);
  assert(sumItems(lotResp.Items, 124) === 1 && sumItems(lotResp.Items, 14) === 500, "rare zhibao hit returns item124 + fixed gift");
  assert(!s.items["124"], "rare activation item auto-converted and not left in bag");
  assert((s.zhibaos || []).some(function (z) { return Number(z.cfgId) === 4; }), "rare hit activates zhibao cfgId4");
  assert((Number(s.items["125"]) || 0) === b125Rare, "activating zhibao4 consumes converted owning item 125");
  const zAdd = find(r, "SCZhiBaoAddResp");
  assert(zAdd && Number(zAdd.obj.ZhiBao.CfgId) === 4, "rare hit pushes SCZhiBaoAddResp for cfgId4");
  assert(Number(s.items["39"]) === 9, "rare hit consumes 1 item39");
  assert(Number(lotResp.Lottery.CfgId) === 2 && Number(lotResp.Lottery.FreeCnt) === 0, "after acquiring tier1 target lottery advances to tier2");
  assert(Number(s.zhibaoLottery.cfgId) === 2, "advanced zhibao lottery tier persisted");
  const rareDisk = JSON.parse(fs.readFileSync(store.savePathFor(saveKey), "utf8"));
  assert(Number(rareDisk.zhibaoLottery && rareDisk.zhibaoLottery.cfgId) === 2 && Number(rareDisk.zhibaoLottery.freeCnt) === 0, "advanced zhibao lottery tier(2) and freeCnt persisted on disk");
  assert(Array.isArray(rareDisk.zhibaos) && rareDisk.zhibaos.some(function (z) { return Number(z.cfgId) === 4; }), "acquired zhibao4 persisted on disk");
  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  zBase = first(r);
  assert(Number(zBase.Lottery.CfgId) === 2, "base info returns advanced lottery tier2");
  assert((zBase.ZhiBaoList || []).some(function (z) { return Number(z.CfgId) === 4; }), "base info list includes acquired zhibao4");

  // 已拥有档位自动跳过：tier2(zhibao2) 与 tier3(zhibao1 初始赠送) 均已拥有时推进到 tier4。
  s.zhibaos.push({ cfgId: 2, lvl: 0, energy: 200, lastRecoveryEnergyTime: Date.now(), lastChargeEnergyTime: 0, chargeEnergyCnt: 0, createdAt: Date.now() });
  s.zhibaoLottery = { cfgId: 2, startTime: Date.now(), freeCnt: 1 };
  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  zBase = first(r);
  assert(Number(zBase.Lottery.CfgId) === 4 && Number(zBase.Lottery.FreeCnt) === 0, "owned lottery tiers skipped to tier4 with FreeCnt reset");
  assert(Number(s.zhibaoLottery.cfgId) === 4, "skipped tier persisted");

  r = call("CSShowZhiBaoReq", { isShow: true });
  log("装备强化/锻造/重铸、本命法宝、至宝");

  // ================= 仙友后续养成 =================
  const fairyId = 81000;
  r = call("CSFairyQuery", {});
  r = call("CSFairyTalentUpgradeReq", { FairyId: fairyId, TreeType: 1, NodeId: 1011, SkillId: 10111 });
  assert(Object.keys(s.fairies[0].talentNodes).length > 0, "fairy talent node");
  r = call("CSGMAddTalentTokensReq", { Tokens: 5 });
  r = call("CSFairyTalentItemUseReq", { FairyId: fairyId, ItemId: 2, ItemCnt: 1 });
  r = call("CSFairyTalentFreeNodeChangeReq", { FairyId: fairyId, NodeId: 1011, FromSkillId: 10111, ToSkillId: 10112 });
  r = call("CSFairyTalentNodeResetReq", { FairyId: fairyId, NodeId: 1011, ResetNodes: [], ItemCnt: 0 });

  r = call("CSFairyRealmXiuWeiFeedReq", { FairyId: fairyId, Pills: [{ ItemId: 1403, Count: 1 }] });
  assert(Number(s.fairies[0].realmExp) > 0, "fairy realm exp feed");
  r = call("CSFairyRealmTuPoFeedReq", { FairyId: fairyId, Pills: [{ ItemId: 1424, Count: 1 }] });
  assert(Number(s.fairies[0].pillBonusRate) > 0, "fairy tu po feed");
  r = call("CSFairyRealmUpgradeReq", { FairyId: fairyId });
  assert(first(r).IsSuccess === true, "fairy realm upgrade");
  r = call("CSFairySkillUp", { CfgId: fairyId, SkillType: 2 });
  r = call("CSFairyHonorLvlUpgradeReq", { RoleId: s.player.roleId, FairyId: fairyId });
  assert(Number(s.fairies[0].honorLvl) >= 1, "fairy honor lvl up");
  r = call("CSFairyChangeCampReq", { FairyId: fairyId, Camp: 2, SkinId: 3 });
  assert(Number(s.fairies[0].camp) === 2, "fairy change camp");
  r = call("CSFairyActiveCampReq", { FairyId: fairyId, Camp: 3 });
  r = call("CSFairySleepwalkGroupReq", {});
  assert(first(r).SleepwalkGroup.length > 0, "fairy sleepwalk groups");
  r = call("CSFairySleepwalkReq", { LotteryGroupId: 1, SleepwalkCnt: 1, isFreeSleepwalk: true });
  assert(first(r).SleepwalkCnt === 1, "fairy sleepwalk");
  r = call("CSFairyDragonSleepwalkReq", { LotteryGroupId: 1, LotteryId: 1 });
  assert(first(r).Items.length > 0, "fairy dragon sleepwalk");

  r = call("CSFairyInit", { CfgId: 84090 });
  assert(s.fairies.some(function (f) { return Number(f.cfgId) === 84090; }), "fairy init");
  r = call("CSInitFairyWeapon", { CfgId: 80101 });
  r = call("CSEnhFairyWeapon", { CfgId: 80101 });
  r = call("CSFairyWeaponQuery", {});
  assert(first(r).FairyWeapons.length >= 1, "fairy weapon query");
  r = call("CSFairyActiveSkin", { CfgId: fairyId, SkinId: 2 });
  r = call("CSFairyUseSkin", { CfgId: fairyId, SkinId: 2 });
  r = call("CSFairyLikeSkin", { SkinId: 2 });
  r = call("CSFairyMyLikeSkin", {});
  r = call("CSResetFairyReq", { RoleId: s.player.roleId, FairyId: fairyId });
  assert(Number(s.fairies.find(function (f) { return Number(f.cfgId) === fairyId; }).level) === 1, "fairy reset");
  log("仙友天赋/武器/技能/境界/荣誉/阵营/梦游/重置");

  // ================= 宠物扩展 =================
  r = call("CSPetSkillUseReq", { PetIds: [1] });
  assert(Number(first(r).Pets[0].SkillCooldownEndAt) > Date.now(), "pet skill cooldown");
  r = call("CSPetPatrolDispatchReq", { TaskId: 0, PetId: 1 });
  r = call("CSGetPetPatrolInfoReq", {});
  assert(first(r).Tasks.length === 1, "pet patrol task exists");
  const patrolTaskId = first(r).Tasks[0].TaskId;
  r = call("CSPetPatrolClaimReq", { TaskId: patrolTaskId });
  assert(first(r).Rewards.length > 0, "pet patrol claim rewards");
  r = call("CSGetPetGuildTreasureInfoReq", {});
  const sharedList = first(r).Shared || [];
  assert(sharedList.length >= 1, "pet guild treasure shared");
  const treasureId = sharedList[0].TreasureId;
  r = call("CSPetGuildTreasureDetailReq", { TreasureId: treasureId });
  r = call("CSSharePetGuildTreasureReq", { TreasureId: treasureId });
  r = call("CSClaimPetGuildTreasureReq", { TreasureId: treasureId });
  assert(first(r).Rewards.length > 0, "pet guild treasure claim");
  r = call("CSPetReplaceRefineReq", { PetId: 1 });
  log("宠物技能/巡逻/帮派宝藏/洗练替换");

  // ================= 弟子社交 / 信件 =================
  r = call("CSDiscipleLettersReq", {});
  assert(first(r).Letters.length > 0, "letters list");
  const letterId = first(r).Letters[0].Id;
  r = call("CSDiscipleReadLetterReq", { LetterId: letterId });
  r = call("CSDiscipleComplaintLetterReq", { ApprenticeId: 2001, Trigger: 1 });
  assert(first(r).Generated === true, "complaint letter");
  r = call("CSDiscipleHelpsReq", {});
  assert(first(r).Helps.length > 0, "disciple helps");
  const helpId = first(r).Helps[0].Id;
  r = call("CSDiscipleAnswerHelpReq", { HelpId: helpId, Choice: 1 });
  r = call("CSDiscipleReadHelpFollowupReq", { HelpId: helpId });
  r = call("CSDiscipleFriendPossessReq", { FriendUserId: 777, ApprenticeId: 2001 });
  assert(first(r).Friend.FriendUserId === 777, "friend possess");
  r = call("CSDiscipleFriendInteractReq", { InteractType: 1, ApprenticeId: 2001 });
  assert(first(r).AffinityDelta > 0, "friend interact");
  r = call("CSDiscipleCollectionInfoReq", {});
  assert(first(r).AttrIds.length > 0, "collection info");
  const collectId = first(r).AttrIds[0];
  r = call("CSDiscipleCollectionRewardReq", { Id: collectId });
  assert(first(r).Items.length > 0, "collection reward");
  r = call("CSDiscipleLoyaltyInfoReq", {});
  assert(first(r).Loyalty.LoyaltyMilli > 0, "loyalty info");
  log("弟子信件/求助/好友/图鉴/忠诚度");

  // 所有目标子系统至少保存过一次
  try { store.save(); } catch (e) { console.log("  [warn] save failed: " + e.message); }
  console.log("\nALL GROWTH / PROGRESSION CHECKS PASSED (" + saveKey + ")");
});
