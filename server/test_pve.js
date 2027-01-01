"use strict";
/*
 * In-process regression test for the PVE / exploration / cross-server war
 * subsystem. Drives handlers.handle with a real save and validates every
 * response through protobuf encode/decode. Also asserts every CS message in
 * the target protocol families is explicitly dispatched and covered here.
 *
 * Usage: node test_pve.js
 */

// Batch D: 未显式传入 ZH_DATA_DIR 时自动隔离到系统临时目录，避免污染 server/data/。
if (!process.env.ZH_DATA_DIR) {
  const __isoFs = require("fs");
  const __isoOs = require("os");
  const __isoPath = require("path");
  const __isoDir = __isoPath.join(__isoOs.tmpdir(), "zh-pve-test-" + process.pid + "-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36));
  process.env.ZH_DATA_DIR = __isoDir;
  process.on("exit", function () {
    try { __isoFs.rmSync(__isoDir, { recursive: true, force: true }); } catch (e) {}
  });
}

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
    assert(handlers.isExplicit(name), name + " is not explicitly dispatched");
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
  // 越级挑战被拒绝
  r = call("CSClimbingFightResultReq", { level: 10050, roundResult: 1 });
  assert(Number(first(r).roundResult) === 0 && first(r).Items.length === 0, "climbing skip-level rejected");
  assert(Number(s.pve.climbing.level) === 10001, "climbing level unchanged after skip attempt");
  // 首次通关发奖并推进
  r = call("CSClimbingFightResultReq", { level: 10001, roundResult: 1 });
  assert(Number(s.pve.climbing.level) === 10002, "climbing advanced after win");
  assert(first(r).Items.length > 0, "climbing win rewards");
  // 同层重复提交不得再发奖
  r = call("CSClimbingFightResultReq", { level: 10001, roundResult: 1 });
  assert(first(r).Items.length === 0, "climbing duplicate clear no reward");
  assert(Number(s.pve.climbing.level) === 10002, "climbing duplicate clear no advance");
  // 通关层奖励已随首通发放，不再通过 GetReward 重复领取
  r = call("CSClimbingGetRewardReq", { rewardType: 0, level: 10001 });
  assert(Array.isArray(first(r).Items) && first(r).Items.length === 0, "climbing duplicate level reward blocked");
  // 通关前 10 层后领取章节/里程碑奖励
  for (let i = 0; i < 9; i++) {
    const lv = Number(s.pve.climbing.level);
    call("CSClimbingFightResultReq", { level: lv, roundResult: 1 });
  }
  assert(Number(s.pve.climbing.level) === 10011, "climbing passed 10 levels");
  // 未到达的里程碑不可领
  r = call("CSClimbingGetRewardReq", { rewardType: 1, level: 10550 });
  assert(first(r).Items.length === 0, "climbing unreached milestone blocked");
  // 已到达里程碑可领一次
  r = call("CSClimbingGetRewardReq", { rewardType: 1, level: 10005 });
  assert(first(r).Items.length > 0, "climbing reached milestone granted");
  r = call("CSClimbingGetRewardReq", { rewardType: 1, level: 10005 });
  assert(first(r).Items.length === 0, "climbing milestone deduped");
  // 个人里程碑独立去重
  r = call("CSClimbingGetRewardReq", { rewardType: 3, level: 10005 });
  assert(first(r).Items.length > 0, "climbing personal milestone granted");
  r = call("CSClimbingGetRewardReq", { rewardType: 3, level: 10005 });
  assert(first(r).Items.length === 0, "climbing personal milestone deduped");
  r = call("CSClimbingGetChapterRewardReq", { chapter: 1001 });
  assert(first(r).Items.length > 0, "climbing chapter reward granted");
  r = call("CSClimbingGetChapterRewardReq", { chapter: 1001 });
  assert(first(r).Items.length === 0, "climbing chapter reward deduped");
  r = call("CSClimbingQueryServerLevelInfoReq", { level: 10001 });
  assert(first(r).passedCount >= 1, "climbing server level passed count");
  r = call("CSClimbingQueryRankListReq", {});
  assert(first(r).info.Players.length >= 1, "climbing rank list");
  r = call("CSGetClimbingGameReportsReq", {});
  assert(Array.isArray(first(r).Reports) && first(r).Reports.length >= 1, "climbing reports");
  call("CSQueryGuildClimbingDetailsReq", {});
  call("CSGetGuildClimbingChapterRewardReq", { ChapterId: 1001 });
  log("登天塔：信息/战斗去重/防跳关/奖励校验/章节/里程碑/排行/战报");

  // ================= 秘境迷宫 =================
  function findCell(playData, x, y) {
    const cells = (playData.NowLayer && playData.NowLayer.Cells) || [];
    return cells.find(function (c) { return Number(c.Point.X) === Number(x) && Number(c.Point.Y) === Number(y); }) || null;
  }
  function walkMazeToEnd(chapterId) {
    const st = s.pve.maze.plays[String(chapterId)];
    const end = st.NowLayer.EndPoint;
    let guard = 0;
    while ((Number(st.PlayerCurPoint.X) !== Number(end.X) || Number(st.PlayerCurPoint.Y) !== Number(end.Y)) && guard++ < 200) {
      let nx = Number(st.PlayerCurPoint.X);
      let ny = Number(st.PlayerCurPoint.Y);
      if (nx < Number(end.X)) nx++;
      else if (nx > Number(end.X)) nx--;
      else if (ny < Number(end.Y)) ny++;
      else if (ny > Number(end.Y)) ny--;
      const mr = call("CSSMazeMove", { CfgChapterId: chapterId, X: nx, Y: ny });
      assert(first(mr).Path.length >= 2, "maze walk move path");
    }
    const ir = call("CSSMazeInteract", { CfgChapterId: chapterId, X: end.X, Y: end.Y, ParaMap: {} });
    assert(first(ir).InteractCell && Number(first(ir).InteractCell.CellType) === 4, "maze interact end cell");
    assert(first(ir).Items.length > 0, "maze end cell reward");
    return first(ir).PlayData;
  }

  r = call("CSSMazeQueryChapterInfoMap", {});
  assert(Object.keys(first(r).ChapterInfoMap).length >= 3, "maze chapter info map");
  r = call("CSSMazeQueryChapterPlayData", { CfgChapterId: 1001, RadarTaskId: 0 });
  let play = first(r).PlayData;
  assert(play.NowLayer.Cells.length > 0 && play.CfgMazeChapterId === 1001, "maze play data grid");
  r = call("CSSMazeMove", { CfgChapterId: 1001, X: 1, Y: 0 });
  assert(first(r).Path.length >= 2, "maze move path");
  // 非法跨格/越界瞬移被拒绝
  r = call("CSSMazeMove", { CfgChapterId: 1001, X: 14, Y: 14 });
  assert(first(r).Path.length === 0, "maze teleport move rejected");
  assert(Number(s.pve.maze.plays["1001"].PlayerCurPoint.X) === 1 && Number(s.pve.maze.plays["1001"].PlayerCurPoint.Y) === 0, "maze position unchanged after illegal move");
  r = call("CSSMazeInteract", { CfgChapterId: 1001, X: 1, Y: 0, ParaMap: {} });
  assert(first(r).PlayData && !!first(r).InteractCell, "maze interact");
  const interactCell1 = findCell(first(r).PlayData, 1, 0);
  assert(interactCell1 && Number(interactCell1.CliSubState) === 2, "maze interact resolved cell");
  // 远程交互终点被拒绝
  r = call("CSSMazeInteract", { CfgChapterId: 1001, X: 14, Y: 14, ParaMap: {} });
  assert(first(r).Items.length === 0 && Number(first(r).InteractCell.CellType) === 0, "maze remote interact rejected");
  call("CSSMazeCliSetSubState", { CfgChapterId: 1001, X: 1, Y: 0, SubState: 2 });
  // 客户端尝试把已结算格子回退为未结算（用于重复领奖）应失败
  r = call("CSSMazeCliSetSubState", { CfgChapterId: 1001, X: 1, Y: 0, SubState: 1 });
  const cellAfterReset = findCell(first(r).PlayData, 1, 0);
  assert(cellAfterReset && Number(cellAfterReset.CliSubState) === 2, "maze resolved cell cannot downgrade");
  // 同层 ChoiceLayer 不得重置当前层进度
  r = call("CSSMazeChoiceLayer", { CfgChapterId: 1001, LayerIdx: 0 });
  assert(Number(first(r).PlayData.PlayerCurPoint.X) === 1, "maze same-layer choice no reset");
  // 未清当前层终点不得跳到下一层
  r = call("CSSMazeChoiceLayer", { CfgChapterId: 1001, LayerIdx: 1 });
  assert(Number(first(r).PlayData.PlayerCurLayerIdx) === 0, "maze skip layer rejected");
  r = call("CSMSazeSetBattleFairysReq", { CfgChapterId: 1001, FairyIds: [81000, 999999] });
  assert(first(r).PlayData.FairyIds.indexOf(81000) >= 0 && first(r).PlayData.FairyIds.indexOf(999999) < 0, "maze set battle fairys validates owned fairies");
  r = call("CSMazeTaskQuery", {});
  assert(Array.isArray(first(r).FinishedTaskIds), "maze task query");
  r = call("CSMazeTaskCommit", { TaskId: 80001 });
  assert(first(r).TaskIds.indexOf(80001) >= 0, "maze task commit");
  r = call("CSMazeTaskCommit", { TaskId: 80001 });
  assert(first(r).TaskIds.length === 0, "maze task commit deduped");
  // 未通关前 Destroy 发奖被拒绝
  r = call("CSSMazeDestoryChapter", { CfgChapterId: 1001 });
  assert(first(r).Items.length === 0, "maze destroy before clear rejected");
  r = call("CSMazeResetChapter", { CfgChapterId: 1001 });
  assert(Number(first(r).CfgChapterId) === 1001, "maze reset chapter");
  // Reset 同样不能绕过通关校验
  r = call("CSSMazeDestoryChapter", { CfgChapterId: 1001 });
  assert(first(r).Items.length === 0, "maze destroy after reset without clear rejected");
  // 正常通关：清第 0 层 -> 切第 1 层 -> 清终点
  r = call("CSSMazeQueryChapterPlayData", { CfgChapterId: 1001, RadarTaskId: 0 });
  assert(Number(first(r).PlayData.PlayerCurLayerIdx) === 0, "maze fresh play layer 0");
  walkMazeToEnd(1001);
  r = call("CSSMazeChoiceLayer", { CfgChapterId: 1001, LayerIdx: 1 });
  assert(Number(first(r).PlayData.PlayerCurLayerIdx) === 1, "maze advance to layer 1 after clearing layer 0");
  walkMazeToEnd(1001);
  r = call("CSSMazeDestoryChapter", { CfgChapterId: 1001 });
  assert(first(r).Items.length > 0, "maze destroy chapter rewards");
  // 重复 Destroy 不得再刷首通奖
  r = call("CSSMazeDestoryChapter", { CfgChapterId: 1001 });
  assert(first(r).Items.length === 0, "maze duplicate destroy no reward");
  // Reset 后 Destroy 也不得重置首通奖
  call("CSMazeResetChapter", { CfgChapterId: 1001 });
  r = call("CSSMazeDestoryChapter", { CfgChapterId: 1001 });
  assert(first(r).Items.length === 0, "maze reset cannot re-grant first-clear reward");
  log("秘境迷宫：网格边界/相邻移动/远程交互拦截/状态回退保护/逐层通关/首通去重");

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
  const energyBeforeExplore = Number(s.pve.xutian.energy);
  r = call("CSXutianExploreReq", { RequestId: "explore-1" });
  assert(first(r).Info.Encounter && Number(first(r).Info.Encounter.Id) > 0, "xutian explore encounter");
  assert(Number(s.pve.xutian.energy) === energyBeforeExplore - 1, "xutian explore consumes energy");
  const encId = Number(s.pve.xutian.encounter.Id);
  const energyBeforeStage = Number(s.pve.xutian.energy);
  r = call("CSXutianStageReq", { Stage: 2, RequestId: "stage-1" });
  assert(Number(s.pve.xutian.stage) === 2 && Number(s.pve.xutian.energy) === energyBeforeStage - 1, "xutian stage set and consumes energy");
  const enc2 = Number(s.pve.xutian.encounter.Id);
  r = call("CSXutianEncounterOperateReq", { EncounterId: enc2, Operation: 1 });
  assert(find(r, "SCXutianEncounterOperateResp"), "xutian encounter operate");
  const energyBeforeRefresh = Number(s.pve.xutian.energy);
  const refreshBefore = Number(s.pve.xutian.refreshCount || 0);
  r = call("CSXutianRefreshReq", { EncounterId: enc2 });
  assert(Number(s.pve.xutian.energy) === energyBeforeRefresh - 1 && Number(s.pve.xutian.refreshCount) === refreshBefore + 1, "xutian refresh consumes energy and counts");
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
  const item3BeforeBuy = Number(s.items["3"]);
  const energyBeforeBuy = Number(s.pve.xutian.energy);
  r = call("CSXutianBuyEnergyReq", { RequestId: "buy-1" });
  assert(first(r).Info.Self.BuyCount === 1, "xutian buy energy");
  assert(Number(s.items["3"]) === item3BeforeBuy - 100 && Number(s.pve.xutian.energy) === energyBeforeBuy + 5, "xutian buy energy deducts cost");
  r = call("CSXutianFormationReq", { Query: true, Save: { FairyPositions: { 1: 81000 }, ArtifactPositions: {}, FaBaoSkinId: 0 } });
  assert(first(r).Formation.BattleFormationType >= 1, "xutian formation");
  call("CSXutianTeamOperateReq", { Operation: 2, RequestId: "team-leave" });
  // 体力为 0 时禁止探索
  s.pve.xutian.energy = 0;
  s.pve.xutian.encounter = null;
  r = call("CSXutianExploreReq", { RequestId: "explore-no-energy" });
  assert(Number(s.pve.xutian.energy) === 0 && !s.pve.xutian.encounter, "xutian explore blocked at zero energy");
  // 禁止跳关
  s.pve.xutian.stage = 2;
  s.pve.xutian.energy = 5;
  r = call("CSXutianStageReq", { Stage: 5, RequestId: "stage-jump" });
  assert(Number(s.pve.xutian.stage) === 2 && Number(s.pve.xutian.energy) === 5, "xutian stage jump blocked");
  // 遭遇领奖型操作不得重复领
  r = call("CSXutianRefreshReq", { EncounterId: 0 });
  const encClaim = Number(s.pve.xutian.encounter && s.pve.xutian.encounter.Id);
  assert(encClaim > 0, "xutian refresh creates encounter for claim test");
  call("CSXutianMarkReq", { EncounterId: encClaim, Operation: 1 });
  r = call("CSXutianEncounterOperateReq", { EncounterId: encClaim, Operation: 3 });
  assert(first(r).Rewards && first(r).Rewards.length > 0, "xutian claim op grants once");
  r = call("CSXutianEncounterOperateReq", { EncounterId: encClaim, Operation: 3 });
  assert(!first(r).Rewards || first(r).Rewards.length === 0, "xutian claim op duplicate blocked");
  // 刷新次数上限
  s.pve.xutian.refreshCount = 5;
  s.pve.xutian.energy = 5;
  s.pve.xutian.encounter = null;
  r = call("CSXutianRefreshReq", { EncounterId: 0 });
  assert(Number(s.pve.xutian.energy) === 5 && !s.pve.xutian.encounter, "xutian refresh limit blocked");
  // 买体力扣费失败不得加体力
  const buyCountBeforeFail = Number(s.pve.xutian.buyCount);
  const energyBeforeBuyFail = Number(s.pve.xutian.energy);
  s.items["3"] = 0;
  r = call("CSXutianBuyEnergyReq", { RequestId: "buy-fail" });
  assert(Number(s.pve.xutian.energy) === energyBeforeBuyFail && Number(s.pve.xutian.buyCount) === buyCountBeforeFail, "xutian buy energy insufficient cost blocked");
  s.items["3"] = 200000;
  log("虚天：体力消耗/防跳关/遭遇防重复领奖/刷新限次/买体力扣费校验/队伍/排行/日志/布阵");

  // ================= 天南 =================
  r = call("CSTiannanInfoReq", { ActivityId: 1 });
  assert(first(r).Info.ActivityId === 1 && first(r).Info.TicketCount === 5, "tiannan info");
  // 跳序列被拒绝
  r = call("CSTiannanStartReq", { ActivityId: 1, ExpectedSequence: 99 });
  assert(!first(r).Info.CurrentEvent && Number(first(r).Info.TicketCount) === 5, "tiannan sequence jump rejected");
  // 无门票禁止开局
  s.pve.tiannan.activities["1"].ticketCount = 0;
  r = call("CSTiannanStartReq", { ActivityId: 1, ExpectedSequence: 1 });
  assert(!first(r).Info.CurrentEvent && Number(first(r).Info.TicketCount) === 0, "tiannan start blocked without ticket");
  s.pve.tiannan.activities["1"].ticketCount = 5;
  // 正常开局扣门票
  r = call("CSTiannanStartReq", { ActivityId: 1, ExpectedSequence: 1 });
  assert(first(r).Info.CurrentEvent && first(r).Info.CurrentEvent.Boxes.length >= 2, "tiannan start event");
  assert(Number(first(r).Info.TicketCount) === 4, "tiannan start deducts ticket");
  const evSeq = Number(s.pve.tiannan.activities["1"].currentEvent.Sequence);
  // 无效事件序列不得伪造新事件
  r = call("CSTiannanOpenCellReq", { ActivityId: 1, EventSequence: 99, Position: { X: 1, Y: 1 } });
  assert(Number(s.pve.tiannan.activities["1"].currentEvent.Sequence) === evSeq && first(r).OpenedCells.length === 0, "tiannan invalid sequence open rejected");
  r = call("CSTiannanOpenCellReq", { ActivityId: 1, EventSequence: evSeq, Position: { X: 1, Y: 1 } });
  assert(first(r).OpenedCells.length === 1, "tiannan open cell");
  // 无效 BoxUuid 拒绝而非兜底发奖
  r = call("CSTiannanFinishReq", { ActivityId: 1, EventSequence: evSeq, OptionId: 1, BoxUuid: "bad-box-uuid", OpenedCells: [{ X: 1, Y: 1 }] });
  assert(first(r).Rewards.length === 0 && Number(first(r).Info.Sequence) === evSeq, "tiannan invalid box rejected");
  // 正常完成
  r = call("CSTiannanFinishReq", { ActivityId: 1, EventSequence: evSeq, OptionId: 1, BoxUuid: "box-" + evSeq + "-1", OpenedCells: [{ X: 1, Y: 1 }] });
  assert(first(r).Info.Sequence === evSeq + 1, "tiannan finish advances sequence");
  assert(first(r).Rewards.length > 0, "tiannan valid box rewards");
  assert(Number(first(r).Info.TicketCount) === 4, "tiannan finish does not consume extra ticket");
  // 重复完成同一事件不得再领奖
  r = call("CSTiannanFinishReq", { ActivityId: 1, EventSequence: evSeq, OptionId: 1, BoxUuid: "box-" + evSeq + "-1", OpenedCells: [{ X: 1, Y: 1 }] });
  assert(first(r).Rewards.length === 0 && Number(first(r).Info.Sequence) === evSeq + 1, "tiannan duplicate finish blocked");
  r = call("CSTiannanCatchUpReq", { ActivityId: 1, ExpectedLevel: 3, ExpectedSequence: 5 });
  assert(first(r).Info.Level === 3 && first(r).Info.Sequence === 5, "tiannan catch up");
  r = call("CSTiannanClaimTasksReq", { ActivityId: 1, TaskIds: [1101, 1102], ExpectedSequence: 5 });
  assert(first(r).TaskIds.length === 2, "tiannan claim tasks");
  r = call("CSTiannanClaimTasksReq", { ActivityId: 1, TaskIds: [1101, 1102], ExpectedSequence: 5 });
  assert(first(r).TaskIds.length === 0, "tiannan claim tasks deduped");
  r = call("CSTiannanHistoryReq", { ActivityId: 1, Count: 10 });
  assert(first(r).Records.length >= 1, "tiannan history");
  log("天南：扣门票/防跳序列/无效Box拒绝/防重复完成/任务去重/追赶/历史");

  // ================= 精卫 / 流星 / 冥霄 =================
  r = call("CSQueryJingweiActInfoReq", {});
  assert(first(r).ActId > 0 && Array.isArray(first(r).RankList), "jingwei act info");
  assert(Number(first(r).HistoryAttackCount) === 0, "jingwei initial attack count zero");
  // 无怪物时攻击不结算也不涨攻击数
  r = call("CSGetJingweiProcessRewardReq", { RewardId: 4007101 });
  assert(first(r).Items.length === 0 && Number(s.pve.jingwei.historyAttackCount) === 0, "jingwei process reward without monster rejected");
  // 非法道具 ID 拒绝召唤
  r = call("CSGenJingweiNodeReq", { ItemId: 999999 });
  assert(Number(first(r).point.X) === 0 && s.pve.jingwei.monsters.length === 0, "jingwei gen invalid item rejected");
  // 扣费不足拒绝召唤
  s.items["88"] = 0;
  r = call("CSGenJingweiNodeReq", { ItemId: 88 });
  assert(Number(first(r).point.X) === 0 && s.pve.jingwei.monsters.length === 0, "jingwei gen insufficient item rejected");
  s.items["88"] = 50;
  // 正常召唤扣道具
  const item88Before = Number(s.items["88"]);
  r = call("CSGenJingweiNodeReq", { ItemId: 88 });
  assert(first(r).point && Number(first(r).point.X) > 0, "jingwei gen node point");
  assert(Number(s.items["88"]) === item88Before - 1 && s.pve.jingwei.monsters.length === 1, "jingwei gen consumes item and creates monster");
  // 攻击递增 historyAttackCount 并发奖
  r = call("CSGetJingweiProcessRewardReq", { RewardId: 4007101 });
  assert(first(r).Items.length > 0, "jingwei process reward");
  assert(Number(s.pve.jingwei.historyAttackCount) === 1, "jingwei attack increments historyAttackCount");
  assert(s.pve.jingwei.monsters.length === 0, "jingwei attack consumes monster");
  // 重复领奖/无怪空刷被拒绝
  r = call("CSGetJingweiProcessRewardReq", { RewardId: 4007101 });
  assert(first(r).Items.length === 0 && Number(s.pve.jingwei.historyAttackCount) === 1, "jingwei duplicate/no-monster attack blocked");
  r = call("CSMeteoActInfoReq", { Vwid: userId });
  assert(find(r, "SCMeteoActInfoNtf"), "meteo act info mapping");
  call("CSMeteoActOtherDetailReq", {});
  // 流星积分门槛不足拒绝
  r = call("CSMeteoGetSelfRewardReq", { RewardId: 100 });
  assert(first(r).Rewards.length === 0 && Number(first(r).Result) === 0, "meteo reward score threshold blocked");
  s.pve.meteo.totalScore = 15000;
  r = call("CSMeteoGetSelfRewardReq", { RewardId: 100 });
  assert(first(r).Rewards.length > 0 && Number(first(r).Result) === 1, "meteo self reward granted at threshold");
  r = call("CSMeteoGetSelfRewardReq", { RewardId: 100 });
  assert(first(r).Rewards.length === 0 && Number(first(r).Result) === 0, "meteo reward deduped");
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
  // 侵入者狩猎积分门槛不足拒绝
  r = call("CSGetMingXiaoActProgressRewardReq", { RewardIdList: [1], ActId: 1 });
  assert(first(r).RewardedIdList.length === 0 && first(r).rewards.length === 0, "mingxiao progress reward threshold blocked");
  s.pve.mingxiao.weekHuntCount = 5;
  r = call("CSGetMingXiaoActProgressRewardReq", { RewardIdList: [1], ActId: 1 });
  assert(first(r).RewardedIdList.length === 1 && first(r).rewards.length > 0, "mingxiao progress reward");
  r = call("CSGetMingXiaoActProgressRewardReq", { RewardIdList: [1], ActId: 1 });
  assert(first(r).RewardedIdList.length === 0 && first(r).rewards.length === 0, "mingxiao progress reward deduped");
  call("CSQueryMingXiaoAssistDetailReq", { NodeId: 1234 });
  r = call("CSQueryNearestMingXiaoInvaderReq", {});
  assert(!!first(r).Pos, "mingxiao nearest invader");
  log("精卫/流星/冥霄：召唤扣费校验/攻击计数/流星积分门槛/侵入者门槛与去重");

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
  // 伤害为 0 不能领 GVE 奖励
  r = call("CSGveBossGetGuildRewardReq", { RoleId: userId, RewardIdList: [10001] });
  assert(first(r).Items.length === 0, "gve reward blocked at zero damage");
  s.pve.gveBoss.totalDamage = 100000;
  r = call("CSGveBossGetGuildRewardReq", { RoleId: userId, RewardIdList: [10001] });
  assert(first(r).Items.length > 0, "gve boss guild reward");
  r = call("CSGveBossGetGuildRewardReq", { RoleId: userId, RewardIdList: [10001] });
  assert(first(r).Items.length === 0, "gve boss guild reward deduped");
  // 越档领取最高奖励被拒绝
  r = call("CSGveBossGetGuildRewardReq", { RoleId: userId, RewardIdList: [90045] });
  assert(first(r).Items.length === 0, "gve reward high threshold blocked");
  r = call("CSGveBossRewardRecordReq", { RoleId: userId });
  assert(first(r).PlayerRewardRecords.length >= 1 && first(r).PlayerRewardRecords.indexOf(10001) >= 0, "gve boss reward record");
  r = call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 9999 });
  assert(first(r).Items.length === 0, "monster boss sweep invalid level rejected");
  const staminaBefore = Number(s.items["15"] || 0);
  r = call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 1 });
  assert(first(r).Items.length > 0, "monster boss sweep");
  assert(Number(s.items["15"] || 0) === staminaBefore - 5, "monster boss sweep consumes stamina");
  assert(Number(s.pve.monsterBossSweep.count) === 1, "monster boss sweep daily count increments");
  r = call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 1 });
  assert(first(r).Items.length === 0 && Number(s.items["15"] || 0) === staminaBefore - 5, "monster boss sweep same level deduped");
  call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 2 });
  call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 3 });
  r = call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 4 });
  assert(first(r).Items.length === 0 && Number(s.pve.monsterBossSweep.count) === 3, "monster boss sweep daily limit blocked");
  // 体力不足拒绝
  s.pve.monsterBossSweep.dayKey = "2000-01-01";
  s.pve.monsterBossSweep.count = 0;
  s.pve.monsterBossSweep.sweptLevels = {};
  const saved15 = s.items["15"];
  s.items["15"] = 0;
  r = call("CSMonsterBossSweepReq", { RoleId: userId, BattleLvlId: 1 });
  assert(first(r).Items.length === 0 && Number(s.pve.monsterBossSweep.count) === 0, "monster boss sweep insufficient stamina blocked");
  s.items["15"] = saved15;
  r = call("CSQueryGveBossNodeInfoReq", {});
  assert(first(r).BossNodeDetailInfo.AttackerInfos.length >= 1, "gve query node info attackers");
  r = call("CSSlgFetchGveBossNodeInfoReq", {});
  assert(first(r).AttackerInfos.length >= 1 && Number(first(r).AttackerInfos[0].RoleId) === userId, "gve slg fetch node info real attackers");
  s.pve.gveBoss.isInBattle = true;
  const recallBefore = Number(s.pve.gveBoss.recallCount || 0);
  r = call("CSSlgGveBossRecallAllReq", {});
  assert(find(r, "SCSlgGveBossRecallAllResp"), "gve recall all mapping");
  assert(s.pve.gveBoss.isInBattle === false && Number(s.pve.gveBoss.recallCount) === recallBefore + 1, "gve recall settles battle state");
  log("世界 Boss：金 Boss/HD Boss/GVE 节点与召回/伤害门槛奖励/扫荡体力与次数去重");

  // ================= 荒原战争 =================
  r = call("CSQueryBarrenZoneWarActInfoReq", {});
  assert(first(r).InfoList.length >= 5, "barren act info nodes");
  // 非法区域被拒绝
  call("CSSelctBarrenZoneWarReq", { RegionId: 99, TimePhase: 1 });
  assert(Number(s.pve.barrenZoneWar.selectRegionId) === 0, "barren invalid region rejected");
  r = call("CSSelctBarrenZoneWarReq", { RegionId: 1, TimePhase: 1 });
  assert(find(r, "SCSelectBarrenZoneWarResp"), "barren select mapping");
  assert(Number(s.pve.barrenZoneWar.selectRegionId) === 1, "barren select persisted");
  // 同阶段禁止重复切换选择
  call("CSSelctBarrenZoneWarReq", { RegionId: 2, TimePhase: 1 });
  assert(Number(s.pve.barrenZoneWar.selectRegionId) === 1, "barren duplicate select blocked");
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
  // 非法分配对象与超额分配被拒绝
  call("CSDispatchBarrenZoneWarRewardReq", { displatchDict: { "9999999": 1 }, GroupType: 1 });
  assert(s.pve.barrenZoneWar.rewardAllocated === false && s.pve.barrenZoneWar.rewardRecords.length === 0, "barren dispatch invalid recipient rejected");
  const badDict = {};
  badDict[String(userId)] = 999;
  call("CSDispatchBarrenZoneWarRewardReq", { displatchDict: badDict, GroupType: 1 });
  assert(s.pve.barrenZoneWar.rewardAllocated === false && s.pve.barrenZoneWar.rewardRecords.length === 0, "barren dispatch excessive count rejected");
  r = call("CSDispatchBarrenZoneWarRewardReq", { displatchDict: (function () { const d = {}; d[String(userId)] = 1; return d; })(), GroupType: 1 });
  assert(find(r, "SCDistpatchBarrenZoneWarRewardResp"), "barren dispatch reward mapping");
  assert(s.pve.barrenZoneWar.rewardAllocated === true && s.pve.barrenZoneWar.rewardRecords.length === 1, "barren dispatch reward recorded");
  // 重复分配不得再领
  r = call("CSDispatchBarrenZoneWarRewardReq", { displatchDict: (function () { const d = {}; d[String(userId)] = 1; return d; })(), GroupType: 1 });
  assert(find(r, "SCDistpatchBarrenZoneWarRewardResp"), "barren duplicate dispatch response");
  assert(s.pve.barrenZoneWar.rewardRecords.length === 1, "barren duplicate dispatch blocked");
  log("荒原战争：选择合法性/防重复选择/点对点奖励分配校验与去重");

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
  assert(find(r, "SCGetBattleFieldStreakRewardResp") && Array.isArray(first(r).Rewards), "battlefield streak reward response");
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

  // ================= 训练场 / 斗法台 / 剧情与关卡奖励 / 科技阶段 =================
  // 训练场：未解锁时拒绝增加次数
  const before2Tg = Number(s.items["2"]) || 0;
  r = call("CSTraningGroundAddCountReq", { AddCount: 1 });
  assert(Number(first(r).Drops.UniqueId) === 0 && Number(s.items["2"]) === before2Tg, "training ground locked rejects add count");
  // 解锁训练场（building 31001）后可消耗灵玉增加次数并生成待领掉落
  s.buildings = s.buildings || [];
  if (!s.buildings.some(function (b) { return Number(b.id) === 31001; })) {
    s.buildings.push({ id: 31001, level: 2, lastCollect: Date.now(), upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
  }
  const tgBefore2 = Number(s.items["2"]) || 0;
  r = call("CSTraningGroundAddCountReq", { AddCount: 1 });
  let tg = first(r);
  assert(tg.Info && tg.Info.SystemOpen === true && Number(tg.Info.Level) === 2 && Number(tg.Info.CurrentCount) >= 1, "training ground add count updates info");
  assert(Number(s.items["2"]) === tgBefore2 - 10, "training ground add count consumes lingyu");
  assert(tg.Drops && Number(tg.Drops.UniqueId) > 0 && Array.isArray(tg.Drops.Rewards) && tg.Drops.Rewards.length > 0, "training ground add count produces drop reward");
  const tgDropId = Number(tg.Drops.UniqueId);
  const tgFirstItem = tg.Drops.Rewards[0];
  const beforeTgInv = Number(s.items[String(tgFirstItem.ItemId)]) || 0;
  r = call("CSGetTrainingGroundRewardReq", { UniqueId: tgDropId });
  assert((first(r).Items || []).length > 0, "training ground reward claim grants items");
  assert(Number(s.items[String(tgFirstItem.ItemId)]) === beforeTgInv + Number(tgFirstItem.ItemNum), "training ground reward added to inventory");
  r = call("CSGetTrainingGroundRewardReq", { UniqueId: tgDropId });
  assert((first(r).Items || []).length === 0, "training ground reward claim deduped");
  r = call("CSTraningGroundAddCountReq", { AddCount: 0 });
  assert(Number(first(r).Drops.UniqueId) === 0, "training ground invalid add count rejected");
  const tgCountBefore = Number(s.trainingGround && s.trainingGround.count) || 0;
  const saved2ForTg = Number(s.items["2"]) || 0;
  s.items["2"] = 0;
  r = call("CSTraningGroundAddCountReq", { AddCount: 1 });
  assert(Number(first(r).Drops.UniqueId) === 0 && Number(first(r).Info.CurrentCount) === tgCountBefore, "training ground insufficient lingyu rejected");
  s.items["2"] = saved2ForTg;

  // 斗法台：准备第二个真实角色作为对手
  const saveKeyB = "u_" + (userId + 1) + "_s_1";
  const userIdB = userId + 1;
  let sbFight = null;
  store.runWithSave(saveKeyB, function () {
    sbFight = store.loadSave(saveKeyB, { userId: userIdB, serverId: 1, roleId: userIdB, name: "斗法对手" });
    sbFight.arena = { score: 1200, rank: 1, attacks: 5, wins: 0 };
    sbFight.player.realm = 15;
    store.save();
  });
  s.arena = { score: 1000, rank: 2, attacks: 5, wins: 0 };
  s.fight = undefined;
  s.items["20"] = 3;
  r = call("CSFightInfoReq", { RoleId: userId });
  assert(Number(first(r).RoleId) === userId && Number(first(r).FightInfo.CurScore) === 1000, "fight info returns current score");
  assert((first(r).RankList || []).length >= 2, "fight info rank list includes real roles");
  r = call("CSOpenFightReq", { RoleId: userId });
  assert(Number(first(r).FightInfo.CurScore) === 1000 && (first(r).RankList || []).length >= 2, "open fight returns info and ranks");
  r = call("CSFightListReq", { RoleId: userId, IsRefresh: true });
  let fightOps = first(r).FightListRoleInfo || [];
  assert(fightOps.some(function (o) { return Number(o.RoleSimple.RoleId) === userIdB && Number(o.CurScore) === 1200; }), "fight list includes opponent with score");
  // 非法目标/自己 -> 拒绝且不扣斗法令
  const ticketBeforeInvalid = Number(s.items["20"]);
  r = call("CSEndFightReq", { RoleId: userId, TargetId: userId, Result: 1 });
  assert(Number(first(r).Result) === 0 && Number(s.items["20"]) === ticketBeforeInvalid, "end fight rejects self target");
  // 正常胜利：扣斗法令、加分、写历史与战报
  const counterBefore = Number(s.counters.arenaBattles) || 0;
  r = call("CSEndFightReq", { RoleId: userId, TargetId: userIdB, Result: 1 });
  let endResp = first(r);
  assert(Number(endResp.Result) === 1 && Number(endResp.TargetId) === userIdB, "end fight win accepted");
  assert(Number(s.arena.score) === 1010, "end fight win adds score");
  assert(Number(s.items["20"]) === ticketBeforeInvalid - 1, "end fight consumes challenge ticket");
  assert(Number(s.counters.arenaBattles) === counterBefore + 1, "end fight increments arenaBattles");
  assert(typeof endResp.BattleReportUrl === "string" && endResp.BattleReportUrl.length > 0, "end fight returns battle report url");
  const fightReportId = endResp.BattleReportUrl;
  // 未重新开启直接再次提交 -> 拒绝（防重放）
  r = call("CSEndFightReq", { RoleId: userId, TargetId: userIdB, Result: 1 });
  assert(Number(first(r).Result) === 0 && Number(s.arena.score) === 1010, "end fight replay rejected without open");
  // 失败分支扣分
  r = call("CSOpenFightReq", { RoleId: userId });
  r = call("CSEndFightReq", { RoleId: userId, TargetId: userIdB, Result: 2 });
  assert(Number(first(r).Result) === 2 && Number(s.arena.score) === 1005, "end fight lose deducts score");
  // 斗法令不足 -> 拒绝
  s.items["20"] = 0;
  r = call("CSOpenFightReq", { RoleId: userId });
  r = call("CSEndFightReq", { RoleId: userId, TargetId: userIdB, Result: 1 });
  assert(Number(first(r).Result) === 0 && Number(s.arena.score) === 1005, "end fight rejects without challenge ticket");
  s.items["20"] = 3;
  // 历史
  r = call("CSFightHistroyReq", { RoleId: userId, Cnt: 10 });
  assert((first(r).Records || []).length >= 2 && Number(first(r).Records[0].TargetInfo.RoleId) === userIdB, "fight history records");
  // 奖励领取（配置 gvg_doufa_stage_reward 1 档，要求挑战次数 >= 1）
  const before700 = Number(s.items["700"]) || 0;
  r = call("CSGetFightRewardReq", { RoleId: userId, RewardId: 1 });
  assert(Number(s.items["700"]) === before700 + 1, "fight reward granted by config");
  r = call("CSGetFightRewardReq", { RoleId: userId, RewardId: 1 });
  assert(Number(s.items["700"]) === before700 + 1, "fight reward deduped");
  r = call("CSGetFightRewardReq", { RoleId: userId, RewardId: 999999 });
  assert(Number(s.items["700"]) === before700 + 1, "fight reward invalid id rejected");
  // 战斗录像读取 V1 / V2
  r = call("CSGetBattleRecordReq", { RoleId: userId, RecordId: fightReportId });
  let recBuf = first(r).RecordData;
  assert(recBuf && recBuf.length > 0, "battle record v1 returns data");
  assert(JSON.parse(recBuf.toString("utf8")).type === "fight", "battle record v1 payload decodes");
  r = call("CSGetBattleRecordReqV2", { RoleId: userId, MultiRecordIds: [fightReportId, "missing-record"] });
  assert((first(r).MultiRecordIds || []).length === 2 && (first(r).MultiRecordDatas || []).length === 2, "battle record v2 returns parallel data");
  assert(first(r).MultiRecordDatas[0].length > 0 && first(r).MultiRecordDatas[1].length === 0, "battle record v2 missing record empty buffer");

  // 关卡剧情 /  Boss 通关奖励
  s.battle = Object.assign(s.battle || { open: true, stage: 1002, pass: 1001 }, { open: true, stage: 1002, pass: 1001 });
  r = call("CSWatchBossStoryReq", { StageId: 1001 });
  assert((first(r).BattleStageInfo.BossStory || []).indexOf(1001) >= 0, "watch boss story records stage");
  r = call("CSWatchBossStoryReq", { StageId: 999999 });
  assert((first(r).BattleStageInfo.BossStory || []).indexOf(999999) < 0, "watch boss story rejects invalid stage");
  r = call("CSGetBossStageRewardReq", { StageId: 1002 });
  assert((first(r).Rewards || []).length === 0, "boss stage reward rejects unpassed stage");
  const beforeBoss57 = Number(s.items["57"]) || 0;
  r = call("CSGetBossStageRewardReq", { StageId: 1001 });
  assert((first(r).Rewards || []).length > 0, "boss stage reward grants passed stage");
  assert(Number(s.items["57"]) === beforeBoss57 + 25, "boss stage reward added to inventory");
  assert((first(r).BattleStageInfo.RewardedBossStageId || []).indexOf(1001) >= 0, "boss stage reward recorded");
  r = call("CSGetBossStageRewardReq", { StageId: 1001 });
  assert((first(r).Rewards || []).length === 0, "boss stage reward deduped");

  // 科技阶段激活
  r = call("CSTechnologyStageActiveReq", { RoleId: userId, CfgStageId: 1 });
  assert(Number(first(r).Technology.CfgStageId) === 1 && first(r).Technology.IsActive === true, "technology stage active");
  assert(s.technology && s.technology.stages && s.technology.stages["1"] && s.technology.stages["1"].isActive === true, "technology stage persisted");
  r = call("CSTechnologyStageActiveReq", { RoleId: userId, CfgStageId: 999999 });
  assert(first(r).Technology.IsActive === false, "technology invalid stage rejected");
  r = call("CSTechnologyStageActiveReq", { RoleId: userIdB, CfgStageId: 1 });
  assert(first(r).Technology.IsActive === false, "technology other role rejected");
  log("训练场/斗法台/剧情与关卡奖励/科技阶段：扣费、冷却与重放拒绝、录像与去重");

  // ================= 雷达（堪舆任务）=================
  r = call("CSQueryRadarInfo", {});
  assert(find(r, "SCQueryRadarInfo") && first(r).RadarData, "radar query mapping");
  let radarTasks = first(r).RadarData.RadarTasks || [];
  assert(radarTasks.length >= 3, "radar query seeds at least 3 active tasks");
  const radarStartCounter = Number(s.counters.radar) || 0;
  const radarFinishedBefore = Number(s.radar.finishedTaskCnt) || 0;
  const radarPid1 = Number(radarTasks[0].PersistId);
  const radarPid2 = Number(radarTasks[1].PersistId);
  const radarPid3 = Number(radarTasks[2].PersistId);
  const radarTid1 = Number(radarTasks[0].TaskId);
  const radarTid2 = Number(radarTasks[1].TaskId);
  // 指派任务节点 -> status 2（进行中）
  r = call("CSAssignRadarTaskNode", { TaskPersistIds: [radarPid1] });
  let radarAssignResp = find(r, "SCAssignRadarTaskNode");
  assert(radarAssignResp && (radarAssignResp.obj.RadarData.RadarTasks || []).some(function (t) {
    return Number(t.PersistId) === radarPid1 && Number(t.Status) === 2;
  }), "radar assign node sets doing status");
  // 标记进行中 / 按 persistId 标记完成
  r = call("CSMarkRadarTaskAsDoing", { TaskId: radarTid2 });
  const radarDoingPush = find(r, "SCQueryRadarInfo");
  assert(radarDoingPush && (radarDoingPush.obj.RadarData.RadarTasks || []).some(function (t) {
    return Number(t.TaskId) === radarTid2 && Number(t.Status) === 2;
  }), "radar mark doing updates task status");
  r = call("CSMarkRadarTaskAsFinishedByPid", { TaskPersistId: radarPid3 });
  assert(find(r, "SCMarkRadarTaskAsFinishedByPid"), "radar mark finished by pid mapping");
  // 完成的任务可领奖一次，并推进计数和等级/补新任务
  r = call("CSTakeRadarTaskReward", { TaskPersistIds: [radarPid1] });
  let radarClaim = first(r);
  assert((radarClaim.Rewards || []).length > 0 && (radarClaim.SuccRewardTaskIds || []).indexOf(radarTid1) >= 0, "radar claim completed task grants rewards");
  assert(Number(s.counters.radar) === radarStartCounter + 1 && Number(s.radar.finishedTaskCnt) === radarFinishedBefore + 1, "radar claim increments counters");
  assert((radarClaim.RadarData.RadarTasks || []).every(function (t) { return Number(t.PersistId) !== radarPid1; }) && (radarClaim.RadarData.RadarTasks || []).length >= 3, "radar claim removes task and refills list");
  r = call("CSTakeRadarTaskReward", { TaskPersistIds: [radarPid1] });
  assert((first(r).Rewards || []).length === 0 && Number(s.counters.radar) === radarStartCounter + 1, "radar duplicate claim blocked");
  // 未开始的任务不可直接领奖
  r = call("CSQueryRadarInfo", {});
  radarTasks = first(r).RadarData.RadarTasks || [];
  const radarFresh = radarTasks.find(function (t) { return Number(t.Status) <= 1; });
  assert(!!radarFresh, "radar query has an unfinished task after refill");
  const radarFreshPid = Number(radarFresh.PersistId);
  r = call("CSTakeRadarTaskReward", { TaskPersistIds: [radarFreshPid] });
  assert((first(r).Rewards || []).length === 0, "radar claim unfinished task rejected");
  // 能量完成 / 直接按 TaskId 完成
  r = call("CSFinishRadarTaskByEnergy", { TaskPersistIds: [radarFreshPid] });
  assert(find(r, "SCAssignRadarTaskNode") && (first(r).RadarData.RadarTasks || []).some(function (t) {
    return Number(t.PersistId) === radarFreshPid && Number(t.Status) === 2;
  }), "radar finish by energy marks task doing");
  const radarDoneTask = (first(r).RadarData.RadarTasks || []).find(function (t) { return Number(t.PersistId) === radarFreshPid; });
  r = call("CSMarkRadarTaskAsFinished", { TaskId: Number(radarDoneTask.TaskId) });
  assert(find(r, "SCMarkRadarTaskAsFinished"), "radar mark finished mapping");
  log("雷达：任务种子/指派/标记/领奖发奖与去重/能量完成");

  // ================= 矿洞（真实网格/工具/每日免费/矿石领取）=================
  r = call("CSMineOpenReq", {});
  const mineOpen = first(r);
  assert(find(r, "SCMineOpenResp") && Array.isArray(mineOpen.Items) && mineOpen.Items.length >= 60, "mine open returns real grid");
  assert(Number(mineOpen.Deep) >= 1 && Number(mineOpen.DeepEnd) >= 20, "mine open depth bounds");
  assert(Number(mineOpen.ToolFreeLeftMap["90001"]) === 2 && Number(mineOpen.Cd) > 0, "mine open tool free limit and recovery cd");
  // 每日免费铁镐限 2 次
  s.items["90001"] = 0;
  r = call("CSMineFreeGetReq", { ItemId: 90001 });
  assert(Number(first(r).GainNum) === 1 && Number(s.items["90001"]) === 1, "mine free get first grants tool");
  r = call("CSMineFreeGetReq", { ItemId: 90001 });
  assert(Number(first(r).GainNum) === 1 && Number(s.items["90001"]) === 2, "mine free get second grants tool");
  r = call("CSMineFreeGetReq", { ItemId: 90001 });
  assert(Number(first(r).GainNum) === 0 && Number(s.items["90001"]) === 2, "mine free get daily limit blocked");
  r = call("CSMineFreeGetReq", { ItemId: 999999 });
  assert(Number(first(r).GainNum) === 0, "mine free get invalid tool rejected");
  r = call("CSMineCheckTieGaoReq", {});
  assert(Number(first(r).Cd) > 0 && Number(first(r).TieGaoMax) > 0, "mine tiegao cd check");
  // 越界挖矿不扣工具
  r = call("CSMineDigReq", { X: 99, Y: 1, ItemId: 90001 });
  assert((first(r).ChangedItems || []).length === 0 && Number(s.items["90001"]) === 2, "mine out-of-bounds dig rejected without consuming tool");
  // 找到有 HP 的矿块，用铁镐挖穿
  let mineTarget = null;
  Object.keys(s.mine.blocks).forEach(function (k) {
    const c = s.mine.blocks[k];
    if (!mineTarget && c && Number(c.hp) > 0 && Number(c.x) < 6 && Number(c.y) < 20) mineTarget = c;
  });
  assert(!!mineTarget, "mine grid has diggable blocks");
  const mineTx = Number(mineTarget.x) + 1;
  const mineTy = Number(mineTarget.y) + 1;
  const mineHp0 = Number(mineTarget.hp);
  r = call("CSMineDigReq", { X: mineTx, Y: mineTy, ItemId: 90001 });
  assert((first(r).ChangedItems || []).length >= 1 && Number(s.items["90001"]) === 1, "mine dig consumes tool and changes cell");
  assert(Number(s.mine.blocks[(mineTx - 1) + "_" + (mineTy - 1)].hp) === Math.max(0, mineHp0 - 1), "mine dig reduces cell hp");
  let mineDigGuard = 0;
  while (Number(s.mine.blocks[(mineTx - 1) + "_" + (mineTy - 1)].hp) > 0 && mineDigGuard++ < 5) {
    r = call("CSMineDigReq", { X: mineTx, Y: mineTy, ItemId: 90001 });
    assert((first(r).ChangedItems || []).length >= 1, "mine dig continues until block depleted");
  }
  // 工具耗尽拒绝
  s.items["90001"] = 0;
  r = call("CSMineDigReq", { X: mineTx, Y: mineTy, ItemId: 90001 });
  assert((first(r).ChangedItems || []).length === 0, "mine dig without tool rejected");
  // 已挖空且带矿石的格子可领取一次
  let oreCell = null;
  Object.keys(s.mine.blocks).forEach(function (k) {
    const c = s.mine.blocks[k];
    if (!oreCell && c && Number(c.hp) <= 0 && Number(c.oreType) > 0) oreCell = c;
  });
  assert(!!oreCell, "mine grid has revealed ore cells");
  const oreX = Number(oreCell.x) + 1;
  const oreY = Number(oreCell.y) + 1;
  r = call("CSMineGetItemReq", { X: oreX, Y: oreY });
  assert(Number(first(r).Reward.ItemId) > 0 && Number(first(r).Reward.Count) > 0, "mine get item grants ore reward");
  r = call("CSMineGetItemReq", { X: oreX, Y: oreY });
  assert(Number(first(r).Reward.Count) === 0, "mine get item duplicate blocked");
  log("矿洞：网格/每日免费工具限次/越界与缺工具拒绝/挖掘扣工具/矿石领取去重");

  // ================= 每日新闻（地标小报）=================
  r = call("CSDailyNewsDateListReq", { ServerId: 1 });
  const newsDates = first(r).NewsDates || [];
  assert(newsDates.length >= 2 && newsDates.every(function (d) { return Number(d) > 20000000; }), "daily news date list valid");
  const newsDate = Number(newsDates[0]);
  r = call("CSDailyNewsQueryReq", { NewsDate: newsDate, ServerId: 1 });
  const newsReport = (first(r).Reports || []).find(function (x) { return Number(x.NewsDate) === newsDate; });
  assert(newsReport && (newsReport.Items || []).length === 5, "daily news query returns 5 items for date");
  assert(newsReport.Items.every(function (it) { return Number(it.NewsId) > 0 && Array.isArray(it.DisplayArgs); }), "daily news items carry config id and display args");
  r = call("CSDailyNewsLikeReq", { NewsDate: newsDate, ItemIndex: 0, ServerId: 1, IsLike: true });
  assert(Number(first(r).LikeCount) === 1 && Number(first(r).ItemIndex) === 0, "daily news like increments once");
  r = call("CSDailyNewsLikeReq", { NewsDate: newsDate, ItemIndex: 0, ServerId: 1, IsLike: true });
  assert(Number(first(r).LikeCount) === 1, "daily news duplicate like idempotent");
  r = call("CSDailyNewsLikeReq", { NewsDate: newsDate, ItemIndex: 0, ServerId: 1, IsLike: false });
  assert(Number(first(r).LikeCount) === 0, "daily news unlike decrements");
  r = call("CSDailyNewsLikeReq", { NewsDate: 1, ItemIndex: 0, ServerId: 1, IsLike: true });
  assert(Number(first(r).LikeCount) === 0, "daily news invalid date like ignored");
  r = call("CSDailyNewsCurrentTop3Req", { ServerId: 1 });
  assert(first(r).Report && (first(r).Report.Items || []).length === 5, "daily news current top3 returns report");
  log("每日新闻：日期列表/按日查询 5 条真实小报/点赞幂等与取消/非法日期忽略/顶部小报");

  // ================= 钓鱼（活动 345，act_type 70）=================
  const fishUseItem = "1000008";
  s.activities = s.activities || {};
  delete s.activities["345"];
  // 无鱼饵禁止抽鱼
  s.items[fishUseItem] = 0;
  r = call("CSFishingDrawReq", { ActivityId: 345, MapId: 1, Count: 2 });
  assert(find(r, "SCFishingDrawResp") && (first(r).Fish || []).length === 0, "fishing draw without bait rejected");
  assert(Number((s.activities["345"] && s.activities["345"].data && s.activities["345"].data.totalDrawCnt) || 0) === 0, "fishing failed draw keeps totalDrawCnt zero");
  // 正常抽鱼扣鱼饵并记录图鉴
  s.items[fishUseItem] = 10;
  r = call("CSFishingDrawReq", { ActivityId: 345, MapId: 1, Count: 2 });
  const fishResp = first(r);
  assert((fishResp.Fish || []).length === 2 && Number(fishResp.ActivityId) === 345, "fishing draw returns two fish");
  assert(fishResp.Fish.every(function (f) { return Number(f.FishId) > 0 && Number(f.Weight) > 0 && Array.isArray(f.Rewards); }), "fishing draw fish fields valid");
  assert(Number(s.items[fishUseItem]) === 8, "fishing draw consumes one bait per cast");
  assert(Number(s.activities["345"].data.totalDrawCnt) === 2, "fishing draw persists total count");
  // 切换钓场
  r = call("CSFishingMapChangeReq", { ActivityId: 345, MapId: 2 });
  assert(find(r, "SCFishingMapChangeResp") && Number(first(r).MapId) === 2 && Number(s.activities["345"].data.mapId) === 2, "fishing map change persists");
  // 图鉴奖励按钓到的鱼领取一次，重复与未知鱼拒绝
  const caughtFishId = Number(fishResp.Fish[0].FishId);
  r = call("CSFishingBookRewardReq", { ActivityId: 345, MapId: 1, FishId: caughtFishId, Type: 1 });
  assert(find(r, "SCFishingBookRewardResp") && find(r, "SCItemListResp"), "fishing book reward first claim delivers items");
  assert(!!(s.activities["345"].data.book[String(caughtFishId)] || {}).rewarded, "fishing book reward marks fish rewarded");
  r = call("CSFishingBookRewardReq", { ActivityId: 345, MapId: 1, FishId: caughtFishId, Type: 1 });
  assert(!find(r, "SCItemListResp"), "fishing book reward duplicate yields no item push");
  r = call("CSFishingBookRewardReq", { ActivityId: 345, MapId: 1, FishId: 999999, Type: 1 });
  assert(!find(r, "SCItemListResp"), "fishing book reward unknown fish rejected");
  log("钓鱼：无鱼饵拒绝/抽鱼扣鱼饵与持久化/切图/图鉴奖励与去重");

  // ================= 覆盖审计 =================
  const kw = ["Climbing", "SMaze", "Maze", "XinMo", "Xutian", "Tiannan", "Jingwei", "JingWei", "Meteo", "MingXiao",
    "GoldenBoss", "HDBoss", "GveBoss", "MonsterBoss", "RegionWar", "BarrenZoneWar", "BattleField",
    "ZongMenLingQi", "AutoHunting", "AutoSearchKill"];
  const extraTargets = [
    "CSTraningGroundAddCountReq", "CSGetTrainingGroundRewardReq",
    "CSFightInfoReq", "CSOpenFightReq", "CSFightListReq", "CSEndFightReq", "CSGetFightRewardReq", "CSFightHistroyReq",
    "CSGetBattleRecordReq", "CSGetBattleRecordReqV2",
    "CSWatchBossStoryReq", "CSGetBossStageRewardReq", "CSTechnologyStageActiveReq",
    "CSQueryRadarInfo", "CSAssignRadarTaskNode", "CSMarkRadarTaskAsDoing", "CSMarkRadarTaskAsFinished",
    "CSMarkRadarTaskAsFinishedByPid", "CSFinishRadarTaskByEnergy", "CSTakeRadarTaskReward",
    "CSMineOpenReq", "CSMineFreeGetReq", "CSMineCheckTieGaoReq", "CSMineDigReq", "CSMineGetItemReq",
    "CSDailyNewsDateListReq", "CSDailyNewsQueryReq", "CSDailyNewsLikeReq", "CSDailyNewsCurrentTop3Req",
    "CSFishingDrawReq", "CSFishingMapChangeReq", "CSFishingBookRewardReq"
  ];
  // CSMazeSetBattleFairysResp 是回包消息（CS 前缀特例），不作为客户端请求校验
  const targets = Array.from(new Set(Object.keys(proto.byName).filter(function (n) {
    return n.startsWith("CS") && n !== "CSMazeSetBattleFairysResp" && kw.some(function (k) { return n.indexOf(k) >= 0; });
  }).concat(extraTargets)));
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  assert(!handlers.isExplicit("CSMazeSetBattleFairysResp"), "maze response name must not be registered as request handler");
  console.log("  [ok] 目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL PVE / EXPLORATION / WAR CHECKS PASSED (" + saveKey + ")");
});
