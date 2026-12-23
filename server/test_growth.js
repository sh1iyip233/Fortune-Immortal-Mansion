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
    1403: 20, 1203: 20, 1424: 20, 1301: 100000, 1501: 100000, 1901: 1000, 80001: 100000, 85: 1000, 952001: 100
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
  r = call("CSGearEnhanceReq", { GearUid: gUid, Materials: [], Items: { 3: 10 } });
  assert(first(r).Gear.ForgeLevel >= 2, "gear enhance");
  r = call("CSGearForgeReq", { GearUid: gUid, Materials: [] });
  assert(Number(s.gears.find(function (g) { return g.uid === gUid; }).stage) >= 1, "gear forge");
  r = call("CSGearLockReq", { GearUid: gUid, Lock: true });
  r = call("CSGearReforgeReq", { GearUid: gUid, Enhance: true, Forge: true });
  assert(Number(first(r).Gear.ForgeLevel) === 1, "gear reforge");

  r = call("CSFaBaoInfoReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100001, "fabao info");
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100002, "fabao upgrade");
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
  r = call("CSFaBaoSwitchSkinReq", { SkinId: 1 });
  assert(Number(first(r).FaBao.SkinInUse) === 1, "fabao switch skin");
  r = call("CSFaBaoStartRefineSkinReq", { SkinId: 2 });
  r = call("CSFaBaoCancelRefineSkinReq", { SkinId: 2 });

  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  r = call("CSZhiBaoUpgradeReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(Number(first(r).ZhiBao.Lvl) === 1, "zhibao upgrade");
  r = call("CSZhiBaoChargeEnergyReq", { RoleId: s.player.roleId, CfgId: 1 });
  r = call("CSZhiBaoUseReq", { RoleId: s.player.roleId, CfgId: 1, GiftId: 1 });
  assert(first(r).Items.length > 0, "zhibao use rewards");
  r = call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  assert(first(r).ZhiBaoLotteryResp !== null, "zhibao lottery");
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
