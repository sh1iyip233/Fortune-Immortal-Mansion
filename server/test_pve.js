"use strict";
/*
 * In-process regression test for the PVE / exploration / cross-server war
 * subsystem. Drives handlers.handle with a real save and validates every
 * response through protobuf encode/decode. Also asserts every CS message in
 * the target protocol families is explicitly dispatched and covered here.
 *
 * Usage: node test_pve.js
 */

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

const saveKey = "u_" + (930000000 + Math.floor(Math.random() * 6000000)) + "_s_1";
const userId = Number(saveKey.split("_")[1]);

const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {}
};

store.runWithSave(saveKey, function () {
  const s = store.loadSave(saveKey, { userId: userId, serverId: 1, roleId: userId, name: "PVE测试" });
  s.items = Object.assign({}, s.items, { 2: 100000, 3: 200000, 4: 50000, 88: 50, 95002: 5, 95003: 5 });
  const called = new Set();

  function call(name, body) {
    called.add(name);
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
  function first(r) { return r[0].obj || {}; }
  function find(r, name) { return r.find(function (x) { return x.name === name; }); }

  // ================= 登天塔 =================
  let r = call("CSClimbingGetInfoReq", {});
  assert(find(r, "SCClimbingInfoResp"), "climbing info mapping");
  assert(Number(first(r).ClimbingInfo.level) === 10001, "climbing initial level");
  r = call("CSClimbingFightResultReq", { level: 10001, roundResult: 1 });
  assert(Number(s.pve.climbing.level) === 10002, "climbing advanced after win");
  assert(first(r).Items.length > 0, "climbing win rewards");
  r = call("CSClimbingGetRewardReq", { rewardType: 0, level: 10001 });
  assert(Array.isArray(first(r).Items), "climbing get reward");
  // 通关前 10 层后领取章节奖励
  for (let i = 0; i < 9; i++) {
    const lv = Number(s.pve.climbing.level);
    call("CSClimbingFightResultReq", { level: lv, roundResult: 1 });
  }
  r = call("CSClimbingGetChapterRewardReq", { chapter: 1001 });
  assert(first(r).Items.length > 0, "climbing chapter reward granted");
  r = call("CSClimbingQueryServerLevelInfoReq", { level: 10001 });
  assert(first(r).passedCount >= 1, "climbing server level passed count");
  r = call("CSClimbingQueryRankListReq", {});
  assert(first(r).info.Players.length >= 1, "climbing rank list");
  r = call("CSGetClimbingGameReportsReq", {});
  assert(Array.isArray(first(r).Reports) && first(r).Reports.length >= 1, "climbing reports");
  call("CSQueryGuildClimbingDetailsReq", {});
  call("CSGetGuildClimbingChapterRewardReq", { ChapterId: 1001 });
  log("登天塔：信息/战斗/奖励/章节/排行/战报");

  // ================= 秘境迷宫 =================
  r = call("CSSMazeQueryChapterInfoMap", {});
  assert(Object.keys(first(r).ChapterInfoMap).length >= 3, "maze chapter info map");
  r = call("CSSMazeQueryChapterPlayData", { CfgChapterId: 1001, RadarTaskId: 0 });
  let play = first(r).PlayData;
  assert(play.NowLayer.Cells.length > 0 && play.CfgMazeChapterId === 1001, "maze play data grid");
  r = call("CSSMazeMove", { CfgChapterId: 1001, X: 1, Y: 0 });
  assert(first(r).Path.length >= 2, "maze move path");
  r = call("CSSMazeInteract", { CfgChapterId: 1001, X: 1, Y: 0, ParaMap: {} });
  assert(first(r).PlayData && !!first(r).InteractCell, "maze interact");
  call("CSSMazeCliSetSubState", { CfgChapterId: 1001, X: 1, Y: 0, SubState: 2 });
  call("CSSMazeChoiceLayer", { CfgChapterId: 1001, LayerIdx: 0 });
  call("CSMSazeSetBattleFairysReq", { CfgChapterId: 1001, FairyIds: [81000] });
  call("CSMazeSetBattleFairysResp", {});
  r = call("CSMazeTaskQuery", {});
  assert(Array.isArray(first(r).FinishedTaskIds), "maze task query");
  r = call("CSMazeTaskCommit", { TaskId: 80001 });
  assert(first(r).TaskIds.indexOf(80001) >= 0, "maze task commit");
  r = call("CSMazeResetChapter", { CfgChapterId: 1001 });
  assert(Number(first(r).CfgChapterId) === 1001, "maze reset chapter");
  r = call("CSSMazeDestoryChapter", { CfgChapterId: 1001 });
  assert(first(r).Items.length > 0, "maze destroy chapter rewards");
  log("秘境迷宫：章节/地图/移动/交互/子状态/层选择/任务/重置/通关");

  // ================= 心魔 =================
  r = call("CSTryClearXinMoMonstersReq", {});
  assert(find(r, "SCTryClearXinMoMonstersResp"), "xinmo clear response");
  log("心魔清理");

  // ================= 虚天 / 灵墟 =================
  r = call("CSXutianInfoReq", {});
  assert(first(r).Info.Self.Energy >= 0 && first(r).Info.ActivityId === 1, "xutian info");
  r = call("CSXutianTeamListReq", { Offset: 0, Limit: 10 });
  assert(Array.isArray(first(r).Teams) && !!first(r).Info, "xutian team list");
  r = call("CSXutianTeamOperateReq", { Operation: 1, Name: "测试狩猎队", RequestId: "team-1" });
  assert(Number(first(r).Info.Team.Id) >= 1, "xutian create team");
  call("CSXutianTeamOperateReq", { Operation: 7, Name: "改名队", RequestId: "team-2" });
  call("CSXutianTeamOperateReq", { Operation: 8, RequestId: "team-3" });
  r = call("CSXutianExploreReq", { RequestId: "explore-1" });
  assert(first(r).Info.Encounter && Number(first(r).Info.Encounter.Id) > 0, "xutian explore encounter");
  const encId = Number(s.pve.xutian.encounter.Id);
  r = call("CSXutianStageReq", { Stage: 2, RequestId: "stage-1" });
  assert(Number(s.pve.xutian.stage) === 2, "xutian stage set");
  const enc2 = Number(s.pve.xutian.encounter.Id);
  r = call("CSXutianEncounterOperateReq", { EncounterId: enc2, Operation: 1 });
  assert(find(r, "SCXutianEncounterOperateResp"), "xutian encounter operate");
  r = call("CSXutianRefreshReq", { EncounterId: enc2 });
  const enc3 = Number(s.pve.xutian.encounter.Id);
  r = call("CSXutianMarkReq", { EncounterId: enc3, Operation: 1 });
  assert(first(r).Info.Marks.length >= 1, "xutian mark");
  r = call("CSXutianBattleReq", { EncounterId: enc3, Done: true });
  assert(find(r, "SCXutianBattleResp"), "xutian battle");
  assert(find(r, "SCXutianBattleEndResp"), "xutian battle end");
  r = call("CSXutianRankReq", { Type: 1, Limit: 10 });
  assert(first(r).Ranks.length >= 1, "xutian rank");
  r = call("CSXutianLogReq", { Type: 1 });
  assert(first(r).Logs.length >= 1, "xutian logs");
  r = call("CSXutianBuyEnergyReq", { RequestId: "buy-1" });
  assert(first(r).Info.Self.BuyCount === 1, "xutian buy energy");
  r = call("CSXutianFormationReq", { Query: true, Save: { FairyPositions: { 1: 81000 }, ArtifactPositions: {}, FaBaoSkinId: 0 } });
  assert(first(r).Formation.BattleFormationType >= 1, "xutian formation");
  call("CSXutianTeamOperateReq", { Operation: 2, RequestId: "team-leave" });
  log("虚天：信息/队伍建改/探索/阶段/遭遇/刷新/标记/战斗/排行/日志/买体力/布阵");

  // ================= 天南 =================
  r = call("CSTiannanInfoReq", { ActivityId: 1 });
  assert(first(r).Info.ActivityId === 1 && first(r).Info.TicketCount === 5, "tiannan info");
  r = call("CSTiannanStartReq", { ActivityId: 1, ExpectedSequence: 1 });
  assert(first(r).Info.CurrentEvent && first(r).Info.CurrentEvent.Boxes.length >= 2, "tiannan start event");
  const evSeq = Number(s.pve.tiannan.activities["1"].currentEvent.Sequence);
  r = call("CSTiannanOpenCellReq", { ActivityId: 1, EventSequence: evSeq, Position: { X: 1, Y: 1 } });
  assert(first(r).OpenedCells.length === 1, "tiannan open cell");
  r = call("CSTiannanFinishReq", { ActivityId: 1, EventSequence: evSeq, OptionId: 1, BoxUuid: "box-" + evSeq + "-1", OpenedCells: [{ X: 1, Y: 1 }] });
  assert(first(r).Info.Sequence === evSeq + 1, "tiannan finish advances sequence");
  r = call("CSTiannanCatchUpReq", { ActivityId: 1, ExpectedLevel: 3, ExpectedSequence: 5 });
  assert(first(r).Info.Level === 3 && first(r).Info.Sequence === 5, "tiannan catch up");
  r = call("CSTiannanClaimTasksReq", { ActivityId: 1, TaskIds: [1101, 1102], ExpectedSequence: 5 });
  assert(first(r).TaskIds.length === 2, "tiannan claim tasks");
  r = call("CSTiannanHistoryReq", { ActivityId: 1, Count: 10 });
  assert(first(r).Records.length >= 1, "tiannan history");
  log("天南：信息/开始/格子/完成/追赶/任务/历史");

  // ================= 精卫 / 流星 / 冥霄 =================
  r = call("CSQueryJingweiActInfoReq", {});
  assert(first(r).ActId > 0 && Array.isArray(first(r).RankList), "jingwei act info");
  r = call("CSGenJingweiNodeReq", { ItemId: 88 });
  assert(first(r).point && Number(first(r).point.X) > 0, "jingwei gen node point");
  r = call("CSGetJingweiProcessRewardReq", { RewardId: 4007101 });
  assert(first(r).Items.length > 0, "jingwei process reward");
  r = call("CSMeteoActInfoReq", { Vwid: userId });
  assert(find(r, "SCMeteoActInfoNtf"), "meteo act info mapping");
  call("CSMeteoActOtherDetailReq", {});
  r = call("CSMeteoGetSelfRewardReq", { RewardId: 100 });
  assert(first(r).Rewards.length > 0, "meteo self reward");
  r = call("CSMeteoQueryRoundDetailInfoReq", { RoundIdx: 1 });
  assert(!!first(r).RoundDetail, "meteo round detail");
  r = call("CSMeteoQueryRoundRankingInfoReq", { RoundIdx: 1, RankType: 1 });
  assert(first(r).RoleRankInfoList.length >= 1, "meteo ranking");
  r = call("CSMeteoQuerySelfRewardProgressInfoReq", {});
  assert(first(r).GainedRewardIds.length >= 1, "meteo progress");
  call("CSMeteoQueryTownCarryInfoReq", {});
  call("CSSlgMeteorNodeSearchV2", { MeteoCfgId: 100 });
  r = call("CSMingXiaoInfoReq", {});
  assert(Number(first(r).WeekChallengeCount) >= 0, "mingxiao info");
  r = call("CSMingXiaoActInfoReq", { ActId: 1 });
  assert(!!first(r).Pos, "mingxiao act info");
  r = call("CSGetMingXiaoActProgressRewardReq", { RewardIdList: [1], ActId: 1 });
  assert(first(r).RewardedIdList.length === 1 && first(r).rewards.length > 0, "mingxiao progress reward");
  call("CSQueryMingXiaoAssistDetailReq", { NodeId: 1234 });
  r = call("CSQueryNearestMingXiaoInvaderReq", {});
  assert(!!first(r).Pos, "mingxiao nearest invader");
  log("精卫/流星/冥霄：节点生成/进度奖励/活动排行/城车/寻星/入侵者");

  // ================= 世界 Boss =================
  r = call("CSFetchSelfFindGoldenBossReq", {});
  assert(first(r).BossInfos.length >= 1, "golden self boss");
  call("CSFetchGuildFindGoldenBossReq", {});
  r = call("CSFetchGuildGoldenBossEventReq", {});
  assert(first(r).ActEventInfos.length >= 1, "golden guild event");
  r = call("CSFetchGoldenBossDamageRankReq", {});
  assert(first(r).RoleRankInfoList.length >= 1, "golden damage rank");
  r = call("CSFetchHDBossRankReq", {});
  assert(first(r).RoleRankInfoList.length >= 1, "hd boss rank");
  r = call("CSGetHDBossDynamicRankReq", { Type: 1 });
  assert(first(r).RankList.length >= 1, "hd dynamic rank");
  call("CSGetHDBossDynamicSelfRankReq", {});
  r = call("CSGveBossInfoReq", {});
  assert(find(r, "SCNotifyClientGveBossMessage"), "gve boss info mapping");
  r = call("CSGveBossRankListReq", { RoleId: userId, Cnt: 10 });
  assert(first(r).RankList.length >= 1, "gve boss rank list");
  r = call("CSGveBossGetGuildRewardReq", { RoleId: userId, RewardIdList: [10001] });
  assert(first(r).Items.length > 0, "gve boss guild reward");
  r = call("CSGveBossRewardRecordReq", { RoleId: userId });
  assert(first(r).PlayerRewardRecords.length >= 1, "gve boss reward record");
  r = call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 1 });
  assert(first(r).Items.length > 0, "monster boss sweep");
  call("CSQueryGveBossNodeInfoReq", {});
  call("CSSlgFetchGveBossNodeInfoReq", {});
  call("CSSlgGveBossRecallAllReq", {});
  log("世界 Boss：金 Boss/HD Boss/GVE Boss/排行/奖励/扫荡");

  // ================= 荒原战争 =================
  r = call("CSQueryBarrenZoneWarActInfoReq", {});
  assert(first(r).InfoList.length >= 5, "barren act info nodes");
  r = call("CSSelctBarrenZoneWarReq", { RegionId: 1, TimePhase: 1 });
  assert(find(r, "SCSelectBarrenZoneWarResp"), "barren select mapping");
  r = call("CSQueryBarrenZoneWarRankReq", { Type: 1, RegionId: 1, LimitedCount: true });
  assert(first(r).RoleRankList.length >= 1, "barren rank");
  call("CSQueryBarrenZoneWarRewardRecordReq", {});
  r = call("CSBarrenZoneWarAutoQueryReq", { NodeId: 1001 });
  assert(first(r).Info.Enabled === false, "barren auto query");
  r = call("CSBarrenZoneWarAutoStopReq", {});
  assert(find(r, "SCBarrenZoneWarAutoStopResp"), "barren auto stop");
  call("CSBarrenZoneWarPersonalEventRecordReq", {});
  r = call("CSDispatchBarrenZoneWarRewardPreviewReq", {});
  assert(first(r).roleInfos.length >= 1, "barren dispatch preview");
  r = call("CSDispatchBarrenZoneWarRewardReq", { displatchDict: (function () { const d = {}; d[String(userId)] = 1; return d; })(), GroupType: 1 });
  assert(find(r, "SCDistpatchBarrenZoneWarRewardResp"), "barren dispatch reward mapping");
  log("荒原战争：信息/选择/排行/奖励记录/自动/个人事件/奖励分配");

  // ================= 跨服战场 =================
  r = call("CSQueryAllBattleFieldActInfoReq", {});
  assert(first(r).ActInfos.length >= 2, "battlefield all info");
  r = call("CSQueryBattleFieldActInfoReq", { GroupId: 1 });
  assert(first(r).GroupId === 1 && first(r).CanJoinBattle === true, "battlefield act info");
  r = call("CSQueryBattleFieldSignupListReq", { GroupId: 1 });
  assert(Array.isArray(first(r).MainForceList), "battlefield signup list");
  call("CSQueryBattleFieldSettingInfoReq", { GroupId: 1 });
  r = call("CSBattleFieldSignupReq", { SignupStatus: 1, GroupId: 1 });
  assert(first(r).SelfInfo.SignupStatus === 1, "battlefield signup");
  r = call("CSBattleFieldChangeSettingReq", { SetStatus: 2, RoleId: userId, GroupId: 1 });
  assert(find(r, "SCBattlFieldChangeSettingResp"), "battlefield change setting mapping");
  r = call("CSQueryBattleFieldHistoryRecordReq", {});
  assert(first(r).RecordList.length >= 1, "battlefield history");
  r = call("CSQueryBattleFieldRecordDetailReq", { RecordId: 1, RecordIdStr: "bf-1" });
  assert(find(r, "SCQueryBattlFieldRecordDetailResp"), "battlefield record detail mapping");
  call("CSBattleFieldPlayerEnterReq", { A: 1, GroupId: 1 });
  call("CSBattleFieldPlayerQuitReq", {});
  call("CSBattleFieldClearBFInfoReq", {});
  r = call("CSBattleFieldPlayerCollectAutoSoldiersReq", { BattleFieldType: 1 });
  assert(first(r).CollectNum >= 1000, "battlefield collect soldiers");
  r = call("CSBattleFieldQueryBuildingDetailReq", { BuildingId: 1 });
  assert(Number(first(r).BuildingId) === 1, "battlefield building detail");
  r = call("CSBattleFieldQueryBuildingGarrisonReq", { BuildingId: 1 });
  assert(Number(first(r).BuildingId) === 1, "battlefield building garrison");
  r = call("CSQueryBattleFieldRankReq", { Vwid: userId });
  assert(first(r).RankList.length >= 1, "battlefield rank");
  r = call("CSBattleFieldQueryBattleLogReq", {});
  assert(first(r).Logs.length >= 1, "battlefield battle log");
  r = call("CSQueryBattleFieldStreakRankListReq", {});
  assert(Array.isArray(first(r).RankList), "battlefield streak rank");
  r = call("CSGetBattleFieldStreakRewardReq", { RewardIdList: [1001] });
  assert(first(r).Rewards.length > 0, "battlefield streak reward");
  log("跨服战场：信息/报名/设置/历史/详情/进入退出/清空/征兵/建筑/排行/战报/连胜奖励");

  // ================= 区域战争 =================
  r = call("CSRegionWar_DeclareWar", { RegionId: 1, TimeIdx: 1, Vwid: userId });
  assert(find(r, "SCRegionWar_DeclareWar"), "region war declare");
  r = call("CSRegionWar_DeclareWarInfoReq", { RegionId: 1, Vwid: userId });
  assert(first(r).Level >= 1, "region war declare info");
  call("CSRegionWar_CancelDeclareWar", { RegionId: 1, Vwid: userId });
  call("CSRegionWar_AbandonBuilding", { RegionId: 2, Vwid: userId });
  call("CSRegionWar_CancelAbandonBuilding", { RegionId: 2, Vwid: userId });
  r = call("CSRegionWar_QueryForceListReq", { Vwid: userId });
  assert(first(r).RankList.length >= 1 && !!first(r).SelfRankInfo, "region war force list");
  r = call("CSRegionWar_QueryRegionBuildingReq", { Vwid: userId });
  assert(Array.isArray(first(r).OccupiedList) && first(r).OccupiableList.length >= 1, "region war buildings");
  r = call("CSRegionWar_QueryScoreListReq", { RegionId: 1, Vwid: userId });
  assert(first(r).RankList.length >= 1 && !!first(r).SelfRankInfo, "region war score list");
  call("CSRegionWar_AttackRecordListReq", {});
  log("区域战争：宣战/取消/放弃/取消放弃/宣告信息/兵力/建筑/积分/攻击记录");

  // ================= 宗门灵气 / 自动挂机 =================
  r = call("CSZongMenLingQiQuery", {});
  assert(find(r, "SCZongMenLingQiQuery") && find(r, "SCZongMenLingQiInfo"), "lingqi query responses");
  r = call("CSZongMenLingQiUnLockBook", { BookId: 101 });
  assert(find(r, "SCZongMenLingQiUnLockBook"), "lingqi unlock response");
  assert(s.pve.lingqi.unlocked.indexOf(101) >= 0, "lingqi book unlocked persisted");
  r = call("CSAutoHuntingSet", { MinLevel: 3, MaxLevel: 1, Stamina: 50 });
  assert(first(r).Result === true && s.pve.autoHunting.minLevel === 1 && s.pve.autoHunting.maxLevel === 3, "auto hunting set normalized");
  r = call("CSAutoSearchKillReq", { BattleFormationId: 1, AutoUseEnergy: true, MinSoldierPercent: 50, KillType: 1, SearchId: 2, SearchLevel: 5, TargetAttackTimes: 3, IsFirstSearchKill: true });
  assert(first(r).Result === 1, "auto search kill");
  r = call("CSAutoHuntingStop", { StopAll: true, AutoHuntingIndex: 1 });
  assert(find(r, "SCAutoHuntingArmyReturn"), "auto hunting stop mapping");
  assert(s.pve.autoHunting.active === false, "auto hunting stopped");
  log("宗门灵气/自动挂机/自动讨伐");

  // ================= 覆盖审计 =================
  const kw = ["Climbing", "SMaze", "Maze", "XinMo", "Xutian", "Tiannan", "Jingwei", "JingWei", "Meteo", "MingXiao",
    "GoldenBoss", "HDBoss", "GveBoss", "MonsterBoss", "RegionWar", "BarrenZoneWar", "BattleField",
    "ZongMenLingQi", "AutoHunting", "AutoSearchKill"];
  const targets = Object.keys(proto.byName).filter(function (n) {
    return n.startsWith("CS") && kw.some(function (k) { return n.indexOf(k) >= 0; });
  });
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL PVE / EXPLORATION / WAR CHECKS PASSED (" + saveKey + ")");
});
