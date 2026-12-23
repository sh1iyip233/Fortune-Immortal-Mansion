"use strict";
/*
 * 跨服 / 竞技 / 赛季子系统回归测试：
 *   - 斗法台巅峰赛（报名 / 赛程配置 / 对阵 / 战报 / 排行 / 奖励 / 战吼）
 *   - 斗法台竞猜（竞猜信息 / 押注 / 取消 / 竞猜榜 / 历史）
 *
 * Usage: node test_cross.js
 */

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

const saveKey = "u_" + (960000000 + Math.floor(Math.random() * 4000000)) + "_s_1";
const userId = Number(saveKey.split("_")[1]);

const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {}
};

store.runWithSave(saveKey, function () {
  const s = store.loadSave(saveKey, { userId: userId, serverId: 1, roleId: userId, name: "跨服测试" });
  s.items = Object.assign({}, s.items, { 2: 1000000, 3: 1000000, 131: 1000 });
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

  // ================= 斗法台巅峰赛 =================
  const CFG = 500002;
  let r = call("CSGvgDouFaPeakArenaRegisterReq", { CfgId: CFG, Query: true });
  assert(Number(first(r).CurrentRank) === 0, "query before register returns rank 0");
  assert(Number(first(r).TotalCount) >= 2, "query total count includes seeded participants");

  r = call("CSGvgDouFaPeakArenaRegisterReq", { CfgId: CFG, Query: false });
  assert(Number(first(r).CurrentRank) > 0, "register returns current rank");
  const regRank = Number(first(r).CurrentRank);
  const totalCount = Number(first(r).TotalCount);
  assert(totalCount >= 2 && regRank <= totalCount, "register rank within total count");

  // 再次报名不重复占位
  r = call("CSGvgDouFaPeakArenaRegisterReq", { CfgId: CFG, Query: true });
  assert(Number(first(r).CurrentRank) === regRank && Number(first(r).TotalCount) === totalCount, "duplicate register is idempotent");
  log("巅峰赛报名与查询");

  r = call("CSGvgDouFaPeakArenaQueryConfigReq", { CfgId: CFG });
  let cfg = first(r).Config || {};
  assert(Number(first(r).CfgId) === CFG && Number(cfg.CfgId) === CFG, "config cfg id");
  assert(Number(cfg.EndSeconds) > Number(cfg.PrepareSeconds), "config time window");
  assert(Array.isArray(cfg.GroupSettings) && cfg.GroupSettings.length >= 3, "config group settings from gvg_peak_stage");
  assert(Array.isArray(cfg.TimeSettings) && cfg.TimeSettings.length >= 20, "config time settings from gvg_peak_stage_time");
  assert(Number(cfg.FightSeconds) === 300, "config fight seconds");
  log("巅峰赛赛程配置");

  r = call("CSGvgDouFaPeakArenaQueryFightInfoReq", { CfgId: CFG });
  let fi = first(r);
  assert(Number(fi.StageType) === 1000 && Number(fi.Round) === 1 && Number(fi.Group) === 1, "fight info stage");
  assert(fi.SelfInfo && fi.SelfInfo.RoleSimple && Number(fi.SelfInfo.RoleSimple.RoleId) === userId, "fight info self");
  assert(Number(fi.SelfInfo.Rank) === regRank, "fight info self rank");
  assert(fi.DuiShouInfo && fi.DuiShouInfo.RoleSimple && Number(fi.DuiShouInfo.RoleSimple.RoleId) !== userId, "fight info opponent");
  log("巅峰赛对阵信息");

  r = call("CSGvgDouFaPeakArenaQueryFightRecordReq", { CfgId: CFG, RoleId: userId });
  let fr = first(r);
  assert(Number(fr.RoleId) === userId && Array.isArray(fr.Records) && fr.Records.length >= 1, "fight record exists");
  assert(fr.Records[0].RoleSimple.length === 2 && fr.Records[0].Records.length >= 1, "fight record detail");
  assert(Number(fr.WinCount) >= 0 && Number(fr.KillScore) >= 0 && Number(fr.Rank) === regRank, "fight record stats");
  const winCount = Number(fr.WinCount);

  r = call("CSGvgDouFaPeakArenaQuerySpecialFightRecordReq", { CfgId: CFG, RoleId: userId, StageType: 1000, Round: 1 });
  let sfr = first(r);
  assert(Number(sfr.StageType) === 1000 && Number(sfr.Round) === 1 && sfr.Records.length >= 1, "special fight record filter");
  log("巅峰赛战报与专项战报");

  r = call("CSGvgDouFaPeakArenaGetSwissRoundRankReq", { CfgId: CFG, MinRank: 1, Count: 5 });
  let sr = first(r);
  assert(Array.isArray(sr.Infos) && sr.Infos.length >= 1 && sr.Infos.length <= 5, "swiss rank page");
  assert(sr.SelfRank && Number(sr.SelfRank.RoleSimple.RoleId) === userId && Number(sr.SelfRank.Rank) === regRank, "swiss self rank");
  assert(sr.Infos[0].Rank === 1 && sr.Infos[0].WinCount >= sr.Infos[sr.Infos.length - 1].WinCount, "swiss rank ordered");

  r = call("CSGvgDouFaPeakArenaGetStage8RankReq", { CfgId: CFG });
  let s8 = first(r);
  assert(Array.isArray(s8.Infos) && s8.Infos.length >= 1 && s8.Infos.length <= 8, "stage8 rank list");
  log("巅峰赛海选榜与八强榜");

  const cry = "仙途问道，唯我独尊";
  r = call("CSGvgDouFaPeakArenaSetBattleCryReq", { CfgId: CFG, BattleCry: cry });
  assert(first(r).BattleCry === cry, "battle cry saved");
  r = call("CSGvgDouFaPeakArenaQueryBattleCryV2Req", { CfgId: CFG, RoleIds: [userId] });
  assert(first(r).BattleCry[String(userId)] === cry, "battle cry query");
  log("巅峰赛冠军宣言");

  // 奖励状态与领取（海选赛：胜场奖励组 1001；名次奖励组 101）
  r = call("CSGvgDouFaPeakArenaQueryRewardReq", { CfgId: CFG });
  let rw = first(r);
  assert(Array.isArray(rw.RewardStates) && rw.RewardStates.length >= 1, "reward states");
  const st1000 = rw.RewardStates.find(function (x) { return Number(x.StageType) === 1000; });
  assert(st1000 && Array.isArray(st1000.StageRewardConfigIds) && Array.isArray(st1000.RankRewardConfigIds), "reward state stage 1000");
  assert(Number(rw.WinServerId) === 1 || Number(rw.WinServerId) === 2, "win server id");
  const beforeWinItem = Number(s.items["24"]) || 0;
  const eligibleStageId = Number(st1000.StageRewardConfigIds[0]);
  assert(eligibleStageId > 0 && winCount >= 1, "win count reward eligible");
  r = call("CSGvgDouFaPeakArenaGetRewardReq", { CfgId: CFG, StageType: 1000, RewardGroup: 1, ConfigId: eligibleStageId });
  let gr = first(r);
  assert(Array.isArray(gr.RewardList) && gr.RewardList.length > 0, "claim win count reward");
  assert(Number(s.items["24"]) >= beforeWinItem, "reward granted to bag");
  assert(find(r, "SCItemListResp"), "item list push after reward");
  r = call("CSGvgDouFaPeakArenaGetRewardReq", { CfgId: CFG, StageType: 1000, RewardGroup: 1, ConfigId: eligibleStageId });
  assert(first(r).RewardList.length === 0, "duplicate win count reward rejected");

  const eligibleRankId = Number(st1000.RankRewardConfigIds[0]);
  assert(eligibleRankId > 0, "rank reward eligible");
  r = call("CSGvgDouFaPeakArenaGetRewardReq", { CfgId: CFG, StageType: 1000, RewardGroup: 3, ConfigId: eligibleRankId });
  assert(first(r).RewardList.length > 0, "claim rank reward");
  r = call("CSGvgDouFaPeakArenaGetRewardReq", { CfgId: CFG, StageType: 1000, RewardGroup: 3, ConfigId: eligibleRankId });
  assert(first(r).RewardList.length === 0, "duplicate rank reward rejected");

  r = call("CSGvgDouFaPeakArenaGetRewardReq", { CfgId: CFG, StageType: 1000, RewardGroup: 1, ConfigId: 999999 });
  assert(first(r).RewardList.length === 0, "invalid config id rejected");

  r = call("CSGvgDouFaPeakArenaGetWinServerRewardReq", { CfgId: CFG });
  let ws = first(r);
  assert(Number(ws.CfgId) === CFG && typeof ws.WinServerReward === "boolean", "win server reward state");
  assert(Number(ws.WinServerId) === 1 || Number(ws.WinServerId) === 2, "win server id valid");
  const winServerClaimed = ws.WinServerReward;
  r = call("CSGvgDouFaPeakArenaGetWinServerRewardReq", { CfgId: CFG });
  assert(first(r).WinServerReward === winServerClaimed && first(r).RewardList.length === 0, "win server reward idempotent");
  log("巅峰赛奖励与胜利服奖励（幂等）");

  // ================= 斗法台竞猜 =================
  r = call("CSPeakArenaQueryGuessInfoReq", { CfgId: CFG, Next: false });
  let gi = first(r);
  assert(Number(gi.CfgId) === CFG && gi.GuessInfo && gi.GuessInfo.Battle.length === 2, "current guess battle pair");
  const targetId = Number(gi.GuessInfo.Battle[0].RoleSimple.RoleId);

  r = call("CSPeakArenaQueryAllGuessInfoReq", { CfgId: CFG });
  let allg = first(r);
  assert(allg.CurrentGuessInfos.length === 1 && allg.HistoryGuessInfos.length >= 1, "current + history guess infos");
  assert(allg.HistoryGuessInfos[0].Battle.length === 2, "history guess pair");
  log("竞猜信息与历史记录");

  const item131Before = Number(s.items["131"]) || 0;
  r = call("CSPeakArenaBettingReq", { CfgId: CFG, RoleID: targetId, Bets: 5 });
  let bet = first(r);
  const targetRow = bet.GuessInfo.Battle.find(function (x) { return Number(x.RoleSimple.RoleId) === targetId; });
  assert(targetRow && Number(targetRow.SelfBets) === 5, "betting records self bets");
  assert(Number(targetRow.Bets) >= 5, "betting adds total bets");
  assert(Number(s.items["131"]) === item131Before - 5, "betting consumes arena token");
  assert(find(r, "SCItemListResp"), "item push after betting");

  r = call("CSPeakArenaBettingReq", { CfgId: CFG, RoleID: 123456789, Bets: 5 });
  assert(Number(s.items["131"]) === item131Before - 5, "betting on non-fighter rejected");

  r = call("CSPeakArenaGetGuessRankListReq", { CfgId: CFG, MinRank: 1, Count: 50 });
  let grank = first(r);
  assert(Array.isArray(grank.Infos) && grank.Infos.length >= 1, "guess rank list");
  assert(grank.SelfRank && Number(grank.SelfRank.Bets) === 5 && Number(grank.SelfRank.Rank) >= 1, "guess rank self entry");
  assert(grank.Infos[0].Rank === 1, "guess rank ordered");
  log("竞猜押注与竞猜榜");

  r = call("CSPeakArenaCancelBettingReq", { CfgId: CFG, RoleID: targetId });
  let cancel = first(r);
  const cancelRow = cancel.GuessInfo.Battle.find(function (x) { return Number(x.RoleSimple.RoleId) === targetId; });
  assert(cancelRow && Number(cancelRow.SelfBets) === 0, "cancel clears self bets");
  assert(Number(s.items["131"]) === item131Before, "cancel refunds arena token");
  log("竞猜取消与返还");

  // ================= 覆盖审计 =================
  const targets = Object.keys(proto.byName).filter(function (n) {
    return n.startsWith("CS") && /PeakArena|Guess/.test(n) && !/GvgDouFaPeakArena/.test(n) ||
      (n.startsWith("CSGvgDouFaPeakArena"));
  });
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 巅峰赛/竞猜目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL CROSS CHECKS PASSED (" + saveKey + ")");
});
