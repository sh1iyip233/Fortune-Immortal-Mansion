"use strict";
/*
 * 跨服 / 竞技 / 赛季子系统回归测试：
 *   - 斗法台巅峰赛（报名 / 赛程配置 / 对阵 / 战报 / 排行 / 奖励 / 战吼）
 *   - 斗法台竞猜（竞猜信息 / 押注 / 取消 / 竞猜榜 / 历史）
 *
 * Usage: node test_cross.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

// Standalone runs must never write into server/data: create a throwaway data dir
// unless the caller (e.g. run_all_tests.js) already provided ZH_DATA_DIR.
let autoTempDataDir = null;
if (!process.env.ZH_DATA_DIR) {
  autoTempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-cross-test-"));
  process.env.ZH_DATA_DIR = autoTempDataDir;
}
function cleanupAutoTempDataDir() {
  if (!autoTempDataDir) return;
  const dir = autoTempDataDir;
  autoTempDataDir = null;
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) {}
}
process.on("exit", cleanupAutoTempDataDir);
process.on("SIGINT", function () { cleanupAutoTempDataDir(); process.exit(130); });
process.on("SIGTERM", function () { cleanupAutoTempDataDir(); process.exit(143); });

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const world = require("./lib/world_state");
const paths = require("./lib/paths");
const config = require("./lib/config");
const createCrossHandlers = require("./lib/cross_handlers");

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
  function readWorldDisk() { return JSON.parse(fs.readFileSync(paths.WORLD_STATE_PATH, "utf8")); }
  function makePlainAccount(key, sid, name) {
    const uid = Number(key.split("_")[1]);
    store.runWithSave(key, function () {
      store.loadSave(key, { userId: uid, serverId: sid, roleId: uid, name: name });
      store.save();
    });
    return {
      key: key,
      roleId: uid,
      call: function (reqName, body) {
        return store.runWithSave(key, function () { return call(reqName, body); });
      },
      state: function () { return store.peekSave(key); }
    };
  }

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
  const frBattle = fr.Records[0].Records[0];
  const frWins = fr.Records.reduce(function (n, rec) {
    return n + (rec.Records || []).filter(function (b) { return Number(b.Win) === 1; }).length;
  }, 0);
  const expectedKillScore = Number(frBattle.Win) === 1 ? Number(frBattle.WinScore) : Math.floor(Number(frBattle.LoseScore) / 2);
  assert(Number(frBattle.Win) === 1 && frWins === 1, "fresh registered player wins opening arena record against bots");
  assert(Number(fr.WinCount) === frWins && Number(fr.KillScore) === expectedKillScore && Number(fr.KillScore) > 0 && Number(fr.Rank) === regRank, "fight record stats match battle record");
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
  assert(ws.WinServerReward === true && ws.RewardList.length > 0 && find(r, "SCItemListResp"), "registered winner server participant claims reward");
  const winServerClaimed = ws.WinServerReward;
  r = call("CSGvgDouFaPeakArenaGetWinServerRewardReq", { CfgId: CFG });
  assert(first(r).WinServerReward === winServerClaimed && first(r).RewardList.length === 0 && !find(r, "SCItemListResp"), "win server reward idempotent");

  // 负向：未报名本配置的角色不能领取服务器胜利奖
  const winSid = Number(ws.WinServerId);
  const loseSid = winSid === 1 ? 2 : 1;
  const accNoPeak = makePlainAccount("u_" + (968000000 + Math.floor(Math.random() * 1000000)) + "_s_" + winSid, winSid, "未报名道友");
  const noPeakBagBefore = JSON.stringify(accNoPeak.state().items || {});
  r = accNoPeak.call("CSGvgDouFaPeakArenaGetWinServerRewardReq", { CfgId: CFG });
  assert(first(r).WinServerReward === false && first(r).RewardList.length === 0 && !find(r, "SCItemListResp"), "unregistered role cannot claim win server reward");
  assert(JSON.stringify(accNoPeak.state().items || {}) === noPeakBagBefore, "unregistered role receives no win server items");

  // 负向：已在败服报名的角色同样不能领取胜利服奖励
  const accLosePeak = makePlainAccount("u_" + (969000000 + Math.floor(Math.random() * 1000000)) + "_s_" + loseSid, loseSid, "败服道友");
  accLosePeak.call("CSGvgDouFaPeakArenaRegisterReq", { CfgId: CFG, Query: false });
  const loseBagBefore = JSON.stringify(accLosePeak.state().items || {});
  r = accLosePeak.call("CSGvgDouFaPeakArenaGetWinServerRewardReq", { CfgId: CFG });
  assert(first(r).WinServerReward === false && first(r).RewardList.length === 0 && !find(r, "SCItemListResp"), "losing server participant cannot claim win server reward");
  assert(JSON.stringify(accLosePeak.state().items || {}) === loseBagBefore, "losing server participant receives no win server items");
  log("巅峰赛奖励与胜利服奖励（幂等/参与归属校验）");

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

  // 负向：竞猜令不足导致扣费失败时，不记录下注且不推送背包
  const savedTokens131 = Number(s.items["131"]) || 0;
  s.items["131"] = 4;
  const noFundsGuess = first(call("CSPeakArenaQueryGuessInfoReq", { CfgId: CFG, Next: false })).GuessInfo;
  const noFundsRow = noFundsGuess.Battle.find(function (x) { return Number(x.RoleSimple.RoleId) === targetId; });
  const noFundsBets = Number(noFundsRow.Bets);
  const noFundsSelf = Number(noFundsRow.SelfBets);
  r = call("CSPeakArenaBettingReq", { CfgId: CFG, RoleID: targetId, Bets: 5 });
  const noFundsAfterRow = first(r).GuessInfo.Battle.find(function (x) { return Number(x.RoleSimple.RoleId) === targetId; });
  assert(!find(r, "SCItemListResp"), "failed betting (insufficient tokens) must not push item list");
  assert(Number(s.items["131"]) === 4, "failed betting leaves tokens unchanged");
  assert(Number(noFundsAfterRow.Bets) === noFundsBets && Number(noFundsAfterRow.SelfBets) === noFundsSelf, "failed betting not recorded in guess pool");
  s.items["131"] = savedTokens131;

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
  assert(!find(r, "SCItemListResp"), "betting on non-fighter must not push item list");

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

  // ================= 赛季转服 =================
  function makeAccount(key, sid, name) {
    const uid = Number(key.split("_")[1]);
    store.runWithSave(key, function () {
      const st = store.loadSave(key, { userId: uid, serverId: sid, roleId: uid, name: name });
      const boost = Date.now();
      st.player.level = boost;
      st.player.realm = 33;
      st.fairies = [{ cfgId: 81000, level: boost, star: 99, realm: 33 }];
      st.items = Object.assign({}, st.items, { 2: 1000000, 71008: 10, 71009: 10, 71010: 10 });
      store.save();
    });
    return {
      key: key,
      roleId: uid,
      call: function (reqName, body) {
        return store.runWithSave(key, function () { return call(reqName, body); });
      },
      state: function () { return store.peekSave(key); }
    };
  }
  function findServer(info, sid) {
    return (info.ServerInfoList || []).find(function (x) { return Number(x.OrgServerId) === sid; });
  }
  function findListEntry(list, sid) {
    return (list || []).find(function (x) { return Number(x.ServerId) === sid; });
  }
  const userIdB = 970000000 + Math.floor(Math.random() * 4000000);
  const accB = makeAccount("u_" + userIdB + "_s_2", 2, "转服乙");
  const userIdC = 975000000 + Math.floor(Math.random() * 4000000);
  const accC = makeAccount("u_" + userIdC + "_s_2", 2, "转服丙");
  const accA = { key: saveKey, roleId: userId, call: call, state: function () { return s; } };

  // 主角已提升战力，确保为 server 1 的天尊
  store.runWithSave(saveKey, function () {
    const boost = Date.now() + 1;
    s.player.level = boost;
    s.player.realm = 33;
    s.fairies = [{ cfgId: 81000, level: boost, star: 99, realm: 33 }];
    s.items = Object.assign({}, s.items, { 71008: 10, 71009: 10, 71010: 10 });
    store.save();
  });

  let rMain = accA.call("CSSeasonServerTransferMainInfoReq", {});
  let mi = first(rMain);
  assert(mi.TimeLine && Number(mi.TimeLine.ActEndTimeMs) > Number(mi.TimeLine.ActTransferStartTimeMs), "transfer timeline");
  assert(Number(mi.TimeLine.ActTransferStartTimeMs) <= Date.now() && Date.now() < Number(mi.TimeLine.ActEndTimeMs), "transfer stage active");
  assert(Array.isArray(mi.ServerInfoList) && mi.ServerInfoList.length === 2, "transfer server list");
  const s1Info = findServer(mi, 1);
  const s2Info = findServer(mi, 2);
  assert(s1Info && s2Info && s1Info.President && s2Info.President, "server president info");
  assert(Number(s1Info.President.RoleId) === userId, "boosted role is server 1 president");
  assert(Number(mi.SelfHeadCountType) >= 1 && Number(mi.SelfHeadCountType) <= 4, "self head count type");
  assert(mi.HasTransfered === false, "not transferred yet");
  assert(mi.GroupId && Number(s1Info.LeftHeadCount[2]) > 0 && Number(s1Info.HeadCountFloor[1]) > 0, "transfer quotas and floors");
  assert(Number(s1Info.AccountRoleCountLimit) >= 1, "account role limit");
  log("转服主信息与时间线");

  r = accA.call("CSSeasonServerTransferListNormalReq", {});
  let nl = first(r);
  assert(Array.isArray(nl.ApplyList) && nl.ApplyList.length === 1 && Number(nl.ApplyList[0].ServerId) === 2, "normal list target server");
  assert(Number(nl.ApplyList[0].ApplyStatus) === 0 && Number(nl.ApplyList[0].InviteStatus) === 0, "normal list initial status");
  r = accA.call("CSSeasonServerTransferListForPresidentReq", {});
  let pl = first(r);
  assert(Array.isArray(pl.InviteList) && Array.isArray(pl.ApplyList), "president list structure");
  log("转服普通/天尊列表");

  // 设置迁移条件：关闭自动审批，用于申请审核流程
  r = accA.call("CSSeasonServerTransferSetConditionReq", { AutoApprove: false, JulingZhenLvLimit: 0, PowerLimit: 0 });
  assert(find(r, "SCSeasonServerTransferMainInfoResp") || r[0].name === "SCSeasonServerTransferMainInfoResp", "set condition response");
  let mi2 = first(r);
  assert(findServer(mi2, 1).AutoApprove === false, "condition auto approve saved");
  log("转服条件设置");

  // 邀请流程：天尊邀请 -> 邀请列表可见 -> 被邀请者拒绝 -> 再邀请并接受
  r = accA.call("CSSeasonServerTransferInviteReq", { RoleId: accB.roleId });
  pl = first(r);
  let invB = (pl.InviteList || []).find(function (x) { return Number(x.PlayerInfo.RoleId) === accB.roleId; });
  assert(invB && Number(invB.InviteStatus) === 1, "invite appears in president invite list");
  r = accB.call("CSSeasonServerTransferListNormalReq", {});
  nl = first(r);
  let invNormal = findListEntry(nl.InviteList, 1);
  assert(invNormal && Number(invNormal.InviteStatus) === 1, "invite appears in normal invite list");

  r = accB.call("CSSeasonServerTransferRejectInviteReq", { TargetServerId: 1 });
  nl = first(r);
  invNormal = findListEntry(nl.InviteList, 1);
  assert(invNormal && Number(invNormal.InviteStatus) === 0, "reject invite clears status");

  r = accA.call("CSSeasonServerTransferInviteReq", { RoleId: accB.roleId });
  r = accB.call("CSSeasonServerTransferAcceptInviteReq", { TargetServerId: 1 });
  nl = first(r);
  invNormal = findListEntry(nl.InviteList, 1);
  assert(invNormal && Number(invNormal.InviteStatus) === 2, "accept invite -> joining");
  r = accA.call("CSSeasonServerTransferListForPresidentReq", {});
  pl = first(r);
  invB = (pl.InviteList || []).find(function (x) { return Number(x.PlayerInfo.RoleId) === accB.roleId; });
  assert(invB && Number(invB.InviteStatus) === 3, "president sees joining invite");
  log("转服邀请/拒绝/接受");

  // 确认迁移：按迁移道具成本扣除并标记已迁移
  const sb = accB.state();
  const costBefore = Number(sb.items["71008"]) || 0;
  r = accB.call("CSSeaonServerTransferConfirmReq", { TargetServerId: 1 });
  assert(r[0].name === "SCSeaonServerTransferConfirmResp", "confirm response");
  assert(find(r, "SCSeasonServerTransferMainInfoResp"), "confirm pushes main info");
  const miB = find(r, "SCSeasonServerTransferMainInfoResp").obj;
  assert(miB.HasTransfered === true, "confirm marks transferred");
  assert(Number(sb.items["71008"]) === costBefore - 2, "confirm consumes migration item");
  r = accB.call("CSSeaonServerTransferConfirmReq", { TargetServerId: 1 });
  assert(r[0].name === "SCError" && Number(r[0].obj.ErrCode) > 0, "duplicate confirm rejected");
  assert(Number(sb.items["71008"]) === costBefore - 2, "duplicate confirm does not consume again");
  r = accA.call("CSSeasonServerTransferListForPresidentReq", {});
  pl = first(r);
  invB = (pl.InviteList || []).find(function (x) { return Number(x.PlayerInfo.RoleId) === accB.roleId; });
  assert(invB && Number(invB.InviteStatus) === 2, "president sees joined invite");
  log("转服确认/扣道具/防重");

  // 申请流程（手动审核）：申请 -> 拒绝 -> 再申请 -> 通过 -> 确认
  r = accC.call("CSSeasonServerTransferSendApplyReq", { TargetServerId: 1 });
  nl = first(r);
  let applyC = findListEntry(nl.ApplyList, 1);
  assert(applyC && Number(applyC.ApplyStatus) === 1, "apply pending when auto approve off");
  r = accA.call("CSSeasonServerTransferListForPresidentReq", {});
  pl = first(r);
  let pApplyC = (pl.ApplyList || []).find(function (x) { return Number(x.PlayerInfo.RoleId) === accC.roleId; });
  assert(pApplyC && Number(pApplyC.ApplyStatus) === 1, "president sees pending apply");

  r = accA.call("CSSeasonServerTransferDealApplyReq", { RoleId: accC.roleId, Pass: false });
  pl = first(r);
  pApplyC = (pl.ApplyList || []).find(function (x) { return Number(x.PlayerInfo.RoleId) === accC.roleId; });
  assert(pApplyC && Number(pApplyC.ApplyStatus) === 0, "president rejects apply");
  r = accC.call("CSSeasonServerTransferSendApplyReq", { TargetServerId: 1 });
  nl = first(r);
  applyC = findListEntry(nl.ApplyList, 1);
  assert(applyC && Number(applyC.ApplyStatus) === 1, "reapply becomes pending again");

  r = accA.call("CSSeasonServerTransferDealApplyReq", { RoleId: accC.roleId, Pass: true });
  pl = first(r);
  pApplyC = (pl.ApplyList || []).find(function (x) { return Number(x.PlayerInfo.RoleId) === accC.roleId; });
  assert(pApplyC && Number(pApplyC.ApplyStatus) === 2, "president approves apply -> joining");
  r = accC.call("CSSeasonServerTransferListNormalReq", {});
  nl = first(r);
  applyC = findListEntry(nl.ApplyList, 1);
  assert(applyC && Number(applyC.ApplyStatus) === 2, "normal sees approved apply");

  const sc = accC.state();
  const cItemsBefore = {
    i08: Number(sc.items["71008"]) || 0,
    i09: Number(sc.items["71009"]) || 0,
    i10: Number(sc.items["71010"]) || 0
  };
  r = accC.call("CSSeaonServerTransferConfirmReq", { TargetServerId: 1 });
  assert(r[0].name === "SCSeaonServerTransferConfirmResp", "approved applicant confirms");
  assert(Number(sc.items["71008"]) === cItemsBefore.i08 - 2 && Number(sc.items["71009"]) === cItemsBefore.i09 && Number(sc.items["71010"]) === cItemsBefore.i10, "applicant confirm consumes exact migration cost (71008 x2)");
  assert(accC.state().cross && accC.state().cross.transfer && accC.state().cross.transfer.hasTransfered === true, "applicant marked transferred");
  log("转服申请/拒绝/通过/确认");

  // 自动审批分支
  r = accA.call("CSSeasonServerTransferSetConditionReq", { AutoApprove: true, JulingZhenLvLimit: 0, PowerLimit: 0 });
  assert(findServer(first(r), 1).AutoApprove === true, "auto approve enabled");
  const accD = makeAccount("u_" + (978000000 + Math.floor(Math.random() * 1000000)) + "_s_2", 2, "转服丁");
  r = accD.call("CSSeasonServerTransferSendApplyReq", { TargetServerId: 1 });
  nl = first(r);
  let applyD = findListEntry(nl.ApplyList, 1);
  assert(applyD && Number(applyD.ApplyStatus) === 2, "auto approve -> joining immediately");
  log("转服自动审批");

  // ================= 转服权限与接受邀请校验（负向） =================
  const accPlainS1 = makePlainAccount("u_" + (965000000 + Math.floor(Math.random() * 1000000)) + "_s_1", 1, "普通一员");
  const accPlainS2 = makePlainAccount("u_" + (966000000 + Math.floor(Math.random() * 1000000)) + "_s_2", 2, "待迁普通");
  // 非天尊不能改本服转服条件
  r = accPlainS1.call("CSSeasonServerTransferSetConditionReq", { AutoApprove: false, JulingZhenLvLimit: 2, PowerLimit: 999999999999 });
  assert(r[0].name === "SCError", "non-president cannot set transfer condition");
  const sv1Target = world.data().transfer.servers["1"];
  assert(sv1Target.autoApprove === true && Number(sv1Target.julingZhenLvLimit) === 0 && Number(sv1Target.powerLimit) === 0, "unauthorized condition change does not mutate server config");
  // 非天尊不能审批申请/发送邀请
  accPlainS2.call("CSSeasonServerTransferSendApplyReq", { TargetServerId: 1 });
  r = accPlainS1.call("CSSeasonServerTransferDealApplyReq", { RoleId: accPlainS2.roleId, Pass: false });
  assert(r[0].name === "SCError", "non-president cannot deal transfer apply");
  let plainApply = world.data().transfer.applies["1"] && world.data().transfer.applies["1"][String(accPlainS2.roleId)];
  assert(plainApply && plainApply.status === "joining", "unauthorized deal apply does not mutate apply");
  r = accPlainS1.call("CSSeasonServerTransferInviteReq", { RoleId: accPlainS2.roleId });
  assert(r[0].name === "SCError", "non-president cannot invite transfer target");
  assert(!(world.data().transfer.invites["1"] && world.data().transfer.invites["1"][String(accPlainS2.roleId)]), "unauthorized invite not recorded");
  // 邀请不存在角色被拒绝（不再回退到服 1）
  r = accA.call("CSSeasonServerTransferInviteReq", { RoleId: 123456789 });
  assert(r[0].name === "SCError", "invite nonexistent role rejected");

  // 邀请 -> 条件不满足拒绝 -> 拒绝后重邀 -> 名额已满拒绝 -> 恢复后接受
  r = accA.call("CSSeasonServerTransferInviteReq", { RoleId: accPlainS2.roleId });
  assert(r[0].name === "SCSeasonServerTransferListForPresidentResp", "president invites plain account");
  r = accA.call("CSSeasonServerTransferSetConditionReq", { AutoApprove: false, JulingZhenLvLimit: 0, PowerLimit: 999999999999 });
  assert(first(r).ServerInfoList.some(function (x) { return Number(x.OrgServerId) === 1 && Number(x.PowerLimit) === 999999999999; }), "power limit set");
  r = accPlainS2.call("CSSeasonServerTransferAcceptInviteReq", { TargetServerId: 1 });
  assert(r[0].name === "SCError", "accept invite rejected when transfer conditions unmet");
  r = accPlainS2.call("CSSeasonServerTransferListNormalReq", {});
  let invPlain = findListEntry(first(r).InviteList, 1);
  assert(invPlain && Number(invPlain.InviteStatus) === 1, "unmet condition leaves invite unaccepted");
  // 恢复条件
  r = accA.call("CSSeasonServerTransferSetConditionReq", { AutoApprove: false, JulingZhenLvLimit: 0, PowerLimit: 0 });
  assert(r[0].name === "SCSeasonServerTransferMainInfoResp", "conditions restored");
  // 拒绝邀请后不能直接接受，必须重新邀请
  r = accPlainS2.call("CSSeasonServerTransferRejectInviteReq", { TargetServerId: 1 });
  invPlain = findListEntry(first(r).InviteList, 1);
  assert(invPlain && Number(invPlain.InviteStatus) === 0, "plain account rejects invite");
  r = accPlainS2.call("CSSeasonServerTransferAcceptInviteReq", { TargetServerId: 1 });
  assert(r[0].name === "SCError", "cannot accept rejected invite without new invite");
  r = accA.call("CSSeasonServerTransferInviteReq", { RoleId: accPlainS2.roleId });
  assert(r[0].name === "SCSeasonServerTransferListForPresidentResp", "president re-invites plain account");
  // 名额已满时拒绝接受邀请
  const savedLeft = Object.assign({}, world.data().transfer.servers["1"].leftHeadCount);
  world.data().transfer.servers["1"].leftHeadCount = { 1: 0, 2: 0, 3: 0, 4: 0 };
  r = accPlainS2.call("CSSeasonServerTransferAcceptInviteReq", { TargetServerId: 1 });
  assert(r[0].name === "SCError", "accept invite rejected when target quota exhausted");
  r = accPlainS2.call("CSSeasonServerTransferListNormalReq", {});
  invPlain = findListEntry(first(r).InviteList, 1);
  assert(invPlain && Number(invPlain.InviteStatus) === 1, "quota failure leaves invite unaccepted");
  world.data().transfer.servers["1"].leftHeadCount = savedLeft;
  // 名额恢复后成功接受；本期已迁移角色不能再次接受邀请
  r = accPlainS2.call("CSSeasonServerTransferAcceptInviteReq", { TargetServerId: 1 });
  assert(r[0].name === "SCSeasonServerTransferListForNormalResp", "accept invite succeeds after conditions/quota restored");
  invPlain = findListEntry(first(r).InviteList, 1);
  assert(invPlain && Number(invPlain.InviteStatus) === 2, "accepted invite -> joining");
  r = accB.call("CSSeasonServerTransferAcceptInviteReq", { TargetServerId: 1 });
  assert(r[0].name === "SCError", "already transferred role cannot accept invite again");
  log("转服权限/条件/名额/状态机负向校验");

  // ================= S0 飞升 =================
  r = accA.call("CSS0AscensionRecordReq", { Offset: 0, Limit: 10 });
  let s0r = first(r);
  assert(Number(s0r.SelfRank) === 0, "not ascended before free ascension");
  assert(Array.isArray(s0r.Players), "ascension record players list");
  r = accA.call("CSS0FreeAscensionReq", {});
  let asc = first(r);
  assert(Number(asc.X) > 0 && Number(asc.Y) > 0, "free ascension returns move target");
  const ascX = Number(asc.X);
  const ascY = Number(asc.Y);
  r = accA.call("CSS0FreeAscensionReq", {});
  assert(Number(first(r).X) === ascX && Number(first(r).Y) === ascY, "free ascension position is stable");
  r = accA.call("CSS0AscensionRecordReq", { Offset: 0, Limit: 100 });
  s0r = first(r);
  assert(Number(s0r.SelfRank) > 0 && Number(s0r.Total) >= 1, "ascension record self rank after ascension");
  assert((s0r.Players || []).some(function (p) { return Number(p.RoleId) === userId; }), "ascension record includes self");
  log("S0 飞升记录与免费迁城");

  // ================= S2 资源田 / 势力值 =================
  const s2w = world.data().s2;
  const nodeA = 880000000 + (userId % 1000000);
  const nodeB = nodeA + 100;
  s2w.occupy = s2w.occupy || {};
  const seedFields = [2037, 2038, 2039, 2040, 2033, 2034];
  seedFields.forEach(function (cfgId, i) {
    const nid = nodeA + i;
    s2w.occupy[String(nid)] = {
      persistId: nid,
      cfgId: cfgId,
      ownerRoleId: userId,
      serverId: 1,
      state: 2,
      pos: { X: 1184 + i, Y: 914 + i, Vwid: 1 },
      occupyStartMs: Date.now() - 3600000,
      occupySuccessTimeMs: Date.now() - 3540000,
      abandonStartMs: 0,
      abandonSuccessTimeMs: 0
    };
  });
  s2w.occupy[String(nodeB)] = {
    persistId: nodeB,
    cfgId: 2017,
    ownerRoleId: accB.roleId,
    serverId: 2,
    state: 2,
    pos: { X: 1100, Y: 810, Vwid: 2 },
    occupyStartMs: Date.now() - 3600000,
    occupySuccessTimeMs: Date.now() - 3540000,
    abandonStartMs: 0,
    abandonSuccessTimeMs: 0
  };
  world.save();

  r = accA.call("CSS2ResourceOverviewReq", {});
  let ov = first(r);
  assert(Array.isArray(ov.OccupyResList) && ov.OccupyResList.length >= seedFields.length, "resource overview list");
  let nodeEntry = ov.OccupyResList.find(function (x) { return Number(x.PersistId) === nodeA; });
  assert(nodeEntry && Number(nodeEntry.State) === 2 && Number(nodeEntry.CfgId) === 2037, "resource overview entry");
  assert(nodeEntry.Position && Number(nodeEntry.Position.X) > 0 && Number(nodeEntry.Position.Y) > 0, "resource position");

  r = accA.call("CSS2OccupyResAbandonReq", { NodeId: nodeA });
  r = accA.call("CSS2ResourceOverviewReq", {});
  ov = first(r);
  nodeEntry = ov.OccupyResList.find(function (x) { return Number(x.PersistId) === nodeA; });
  assert(nodeEntry && Number(nodeEntry.State) === 3 && Number(nodeEntry.LastAbandonStartTimeMs) > 0 && Number(nodeEntry.AbandonSuccessTimeMs) > Number(nodeEntry.LastAbandonStartTimeMs), "abandon starts countdown");
  r = accA.call("CSS2OccupyResCancelAbandonReq", { NodeId: nodeA });
  r = accA.call("CSS2ResourceOverviewReq", {});
  ov = first(r);
  nodeEntry = ov.OccupyResList.find(function (x) { return Number(x.PersistId) === nodeA; });
  assert(nodeEntry && Number(nodeEntry.State) === 2 && Number(nodeEntry.LastAbandonStartTimeMs) === 0 && Number(nodeEntry.AbandonSuccessTimeMs) === 0, "cancel abandon restores occupied");
  log("S2 资源田总览/放弃/取消放弃");

  r = accA.call("CSS2GetNearestResourceZoneReq", {});
  let near = first(r).Pos;
  // S2 refresh table's closest valid point to default home (15,15) is (14,14) in Vwid 1.
  assert(near && Number(near.X) === 14 && Number(near.Y) === 14 && Number(near.Vwid) === 1, "nearest resource zone should be exact config point 14;14 vwid 1");
  log("S2 最近资源区");

  r = accA.call("CSS2ResourcePowerActivityReq", {});
  let pa = first(r);
  const expectedPower = 400 * 4 + 350 * 2;
  assert(Number(pa.Power) === expectedPower, "resource power from occupied fields");
  assert(Number(pa.PeriodId) >= 1 && Number(pa.EndTimeMs) > Number(pa.StartTimeMs), "resource power period window");
  assert(Number(pa.NextPeriodId) > 0 && Number(pa.NextEndTimeMs) > Number(pa.NextStartTimeMs), "next resource power period");
  assert(Array.isArray(pa.RewardedIds) && pa.RewardedIds.length === 0, "no rewards claimed initially");

  r = accA.call("CSS2ResourcePowerRankReq", { Limit: 10 });
  let pr = first(r);
  assert(Array.isArray(pr.RankList) && pr.RankList.length >= 1, "resource power rank list");
  assert(pr.SelfRank && Number(pr.SelfRank.Power) === expectedPower && Number(pr.SelfRank.Rank) >= 1, "resource power self rank");
  assert(pr.RankList.some(function (x) { return Number(x.RoleId) === userId && Number(x.Power) === expectedPower; }), "self in resource power rank");
  log("S2 势力值活动与排行");

  r = accA.call("CSS2ResourcePowerRewardReq", { RewardIds: [4] });
  let pwr = first(r);
  assert(pwr.Rewards && Object.keys(pwr.Rewards).length > 0, "resource power reward granted");
  assert((pwr.RewardedIds || []).indexOf(4) >= 0, "rewarded ids updated");
  assert(find(r, "SCItemListResp"), "item push after power reward");
  r = accA.call("CSS2ResourcePowerRewardReq", { RewardIds: [4] });
  pwr = first(r);
  assert(pwr.Rewards && Object.keys(pwr.Rewards).length === 0, "duplicate power reward rejected");
  assert((pwr.RewardedIds || []).indexOf(4) >= 0, "rewarded id persists");
  r = accA.call("CSS2ResourcePowerRewardReq", { RewardIds: [10] });
  pwr = first(r);
  assert(Object.keys(pwr.Rewards || {}).length === 0, "power reward below threshold rejected");
  r = accA.call("CSS2ResourcePowerActivityReq", {});
  assert((first(r).RewardedIds || []).indexOf(4) >= 0, "activity reflects rewarded ids");
  log("S2 势力值奖励领取与幂等");

  r = accA.call("CSS2NoviceExploreInfoReq", {});
  let nv = first(r);
  assert(nv.IsActive === true && Number(nv.EndTimeSec) > Number(nv.ServerTimeSec), "novice explore active window");
  const s2General = (config.rawTable("season_tbs2seasongeneralconfig") || [])[0] || {};
  const expectedFreeMoveCap = Math.max(1, Number(s2General.free_city_relocation_limit) || 5);
  const expectedRefundLimit = Math.max(0, Number(s2General.daily_defeat_return_count) || 8);
  assert(Number(nv.FreeMoveCap) === expectedFreeMoveCap && Number(nv.FreeMoveRemaining) === expectedFreeMoveCap, "novice explore free moves initialized to configured cap");
  assert(Number(nv.RefundDailyLimit) === expectedRefundLimit && Number(nv.RefundRemainingToday) === expectedRefundLimit, "novice explore refund info initialized to configured daily limit");
  assert(Number(nv.InstanceStartTimeSec) > 0 && Number(nv.RefundNextResetTimeSec) > 0, "novice explore timestamps");
  log("S2 新手探索信息");

  // ================= 终赛季预演 =================
  r = accA.call("CSFinalSeasonPreActInfoReq", {});
  let pre = first(r);
  assert(pre.PartServerIds.length === 2 && pre.ServerRankList.length === 2, "pre-act info server list");
  assert(Number(pre.ActStartTime) < Number(pre.EndTime) && Number(pre.MigrateEndTime) > 0, "pre-act info times");
  assert(pre.ServerRankList[0].Rank === 1 && pre.ServerRankList[0].Score >= pre.ServerRankList[1].Score, "pre-act server rank ordered");
  const storedPreTimes = world.data().finalPreAct.times;
  assert(storedPreTimes && Number(storedPreTimes.EndTime) === Number(pre.EndTime), "pre-act times persisted in world state");
  storedPreTimes.EndTime = Number(pre.EndTime) - 100;
  storedPreTimes.MigrateEndTime = Number(pre.MigrateEndTime) - 50;
  r = accA.call("CSFinalSeasonPreActInfoReq", {});
  const pre2 = first(r);
  assert(Number(pre2.EndTime) === Number(pre.EndTime) - 100 && Number(pre2.MigrateEndTime) === Number(pre.MigrateEndTime) - 50, "pre-act countdown does not reset on query");

  r = accA.call("CSFinalSeasonPreActRankListReq", { Type: 3 });
  let rl = first(r);
  assert(Number(rl.Type) === 3 && rl.ServerRankList.length === 2 && rl.PlayerRankList.length >= 1, "pre-act rank list server/player");
  assert(Array.isArray(rl.GuildRankList), "pre-act rank list guild array");
  assert(rl.PlayerRankList[0].Rank === 1 && rl.PlayerRankList[0].PlayerInfo, "pre-act player rank entry");
  if (rl.GuildRankList.length) assert(rl.GuildRankList[0].GuildInfo && Number(rl.GuildRankList[0].Rank) === 1, "pre-act guild rank entry");

  r = accA.call("CSFinalSeasonPreActRobBoatRankListReq", { ServerId: 1 });
  let rob = first(r);
  assert(Array.isArray(rob.PlayerRankList) && rob.PlayerRankList.length >= 1, "rob boat rank list");
  assert(rob.SelfScore && rob.SelfScore.PlayerInfo, "rob boat self score");
  assert(rob.PlayerRankList[0].Rank === 1 && Number(rob.PlayerRankList[0].Score) >= Number(rob.PlayerRankList[rob.PlayerRankList.length - 1].Score), "rob boat rank ordered");

  r = accA.call("CSFinalSeasonPreActScoreBriefListReq", { ServerId: 1 });
  let br = first(r);
  assert(br.ServerInfoList.length === 1 && Number(br.ServerInfoList[0].ServerId) === 1, "score brief server container");
  let briefs = br.ServerInfoList[0].ScoreBriefList;
  assert(Array.isArray(briefs) && briefs.length >= 1, "score brief list non-empty");
  assert(briefs.some(function (x) { return Number(x.RankType) === 1 && x.ServerInfo; }), "server score brief");
  assert(briefs.some(function (x) { return Number(x.RankType) === 3 && x.PlayerInfo && x.PlayerInfo.Attacker; }), "player score brief");

  r = accA.call("CSFinalSeasonPreActScoreDetailsReq", { ServerId: 1 });
  let det = first(r);
  assert(Number(det.ServerId) === 1 && Number(det.Score) > 0 && Number(det.Rank) >= 1, "score details server");
  assert(det.TopPlayer && det.SelfPlayer && det.SelfPlayer.PlayerInfo, "score details top/self player");
  assert(Array.isArray(det.TopGuild || []) || det.TopGuild === null || !!det.TopGuild, "score details top guild");
  log("终赛季预演信息/排行/抢船/得分来源/详情");

  r = accA.call("CSFinalSeasonPreActServerVolReq", {});
  let vol = first(r);
  assert(vol.ServerVolList.length === 2, "server vol list");
  assert(Array.isArray(vol.ServerVolList[0].Vol) && vol.ServerVolList[0].Vol.length >= 1, "default initial area ids");
  r = accA.call("CSFinalSeasonPreActServerVolUpdateReq", { Vol: [101, 102] });
  assert(r[0].name === "SCFinalSeasonPreActServerVolResp", "vol update response");
  let selfVol = (first(r).ServerVolList || []).find(function (x) { return Number(x.ServerId) === 1; });
  assert(selfVol && selfVol.Vol.length === 2 && Number(selfVol.Vol[0]) === 101 && Number(selfVol.Vol[1]) === 102 && Number(selfVol.VolResult) === 1, "server vol updated");
  r = accA.call("CSFinalSeasonPreActServerVolReq", {});
  selfVol = (first(r).ServerVolList || []).find(function (x) { return Number(x.ServerId) === 1; });
  assert(selfVol && selfVol.Vol.length === 2 && Number(selfVol.VolResult) === 1, "server vol persisted");

  // 负向：非本服天尊不可修改初始地
  r = accPlainS1.call("CSFinalSeasonPreActServerVolUpdateReq", { Vol: [103, 104] });
  assert(r[0].name === "SCError", "non-president cannot update server vol");
  let selfVol2 = (first(accA.call("CSFinalSeasonPreActServerVolReq", {})).ServerVolList || []).find(function (x) { return Number(x.ServerId) === 1; });
  assert(selfVol2 && selfVol2.Vol.length === 2 && Number(selfVol2.Vol[0]) === 101 && Number(selfVol2.Vol[1]) === 102, "unauthorized server vol update does not alter state");
  // 负向：全非法 ID 不保存且不清空原有选择
  r = accA.call("CSFinalSeasonPreActServerVolUpdateReq", { Vol: [99999, 88888] });
  assert(r[0].name === "SCError", "all-invalid server vol ids rejected");
  selfVol2 = (first(accA.call("CSFinalSeasonPreActServerVolReq", {})).ServerVolList || []).find(function (x) { return Number(x.ServerId) === 1; });
  assert(selfVol2 && selfVol2.Vol.length === 2 && Number(selfVol2.Vol[0]) === 101 && Number(selfVol2.Vol[1]) === 102 && Number(selfVol2.VolResult) === 1, "invalid vol update does not overwrite valid selection");
  // 混入非法 ID 时只保留合法配置 ID
  r = accA.call("CSFinalSeasonPreActServerVolUpdateReq", { Vol: [103, 99999] });
  assert(r[0].name === "SCFinalSeasonPreActServerVolResp", "mixed vol update accepted with valid subset");
  selfVol2 = (first(r).ServerVolList || []).find(function (x) { return Number(x.ServerId) === 1; });
  assert(selfVol2 && selfVol2.Vol.length === 1 && Number(selfVol2.Vol[0]) === 103, "mixed vol keeps only valid ids");
  log("终赛季初始地选择/更新（权限与非法ID校验）");

  store.runWithSave(saveKey, function () {
    if (!s.cross.finalPreAct) s.cross.finalPreAct = {};
    delete s.cross.finalPreAct.coldResistExp;
  });
  r = accA.call("CSFinalSeasonColdResistInfoReq", {});
  let cold = first(r);
  assert(Number(cold.TotalExp) >= 10 && Number(cold.Level) >= 1 && Number(cold.ColdResist) > 0, "cold resist info");
  assert(Number(s.cross.finalPreAct.coldResistExp) === Number(cold.TotalExp), "cold resist exp initialized on role");
  let diskSaveCold = JSON.parse(fs.readFileSync(path.join(paths.SAVES_DIR, saveKey + ".json"), "utf8"));
  assert(diskSaveCold.cross && diskSaveCold.cross.finalPreAct && Number(diskSaveCold.cross.finalPreAct.coldResistExp) === Number(cold.TotalExp), "cold resist query persists initialized exp to disk");
  store.runWithSave(saveKey, function () { delete s.cross.finalPreAct.coldResistExp; });
  r = accA.call("CSFinalSeasonColdResistCatchupPillPreviewReq", { ItemId: 1601 });
  let pill = first(r);
  assert(Number(pill.ItemId) === 1601 && pill.CanUse === true && Number(pill.GainExp) === 100, "catchup pill preview");
  assert(Number(pill.TargetTotalExp) === Number(pill.CurrentTotalExp) + 100, "catchup target exp");
  assert(Number(pill.TargetLevel) >= Number(pill.CurrentLevel), "catchup target level");
  assert(Number(pill.CurrentLevel) >= 1 && Number(pill.TargetLevel) >= 1, "catchup levels");
  diskSaveCold = JSON.parse(fs.readFileSync(path.join(paths.SAVES_DIR, saveKey + ".json"), "utf8"));
  assert(diskSaveCold.cross && diskSaveCold.cross.finalPreAct && Number(diskSaveCold.cross.finalPreAct.coldResistExp) === Number(pill.CurrentTotalExp), "catchup pill preview persists initialized cold resist exp");
  log("终赛季冷抗信息与追赶丹药预览（查询落盘）");

  // ================= 跨服通信：王座 Boss / 守军服务端权威模拟 =================
  delete world.data().throneBoss;
  // 清空所有角色的军队，确保当前确实无人攻打王座 Boss
  store.runWithSave(saveKey, function () { if (s.slg) s.slg.armies = []; });
  store.runWithSave(accB.key, function () { const sb = accB.state(); if (sb.slg) sb.slg.armies = []; });
  r = accA.call("CSHdThroneBossGameDataReq", {});
  let hd = first(r);
  assert(Number(hd.Vwid) === 1, "hd boss data vwid");
  const boss1 = world.data().throneBoss.bosses["1"];
  assert(boss1 && boss1.alive === true && Number(boss1.currentHp) === Number(boss1.maxHp), "boss full hp when nobody attacks");
  assert(Array.isArray(boss1.frames) && boss1.frames.length === 0 && Number(boss1.totalSoldierLoss) === 0, "boss takes no damage without real attackers");
  let bossStatusFrame = find(r, "SCThroneBossStatusNtf");
  assert(bossStatusFrame && bossStatusFrame.obj.IsAlive === true && Number(bossStatusFrame.obj.ParticipateCount) === 0, "throne boss status idle");
  assert(!find(r, "SCThroneBossBatchDamageNtf"), "no fake batch damage without attackers");

  // 负向：无人攻打即使经过 10 分钟也不能自动掉血/自杀
  boss1.lastUpdateMs = Date.now() - 10 * 60 * 1000;
  r = accA.call("CSHdThroneBossGameDataReq", {});
  assert(boss1.alive === true && Number(boss1.currentHp) === Number(boss1.maxHp) && boss1.frames.length === 0, "boss does not self-kill after 10 minutes idle");

  // 正向：派出真实军队攻打后才扣血并产生伤害帧
  store.runWithSave(saveKey, function () {
    if (!s.slg) s.slg = {};
    s.slg.armies = [{ id: 99001, formationType: 1, type: 1, state: "march", nodeType: 43, startAt: Date.now(), arriveAt: Date.now() + 60000, totalTime: 60000, toX: 10, toY: 10 }];
  });
  boss1.lastUpdateMs = Date.now() - 3000;
  r = accA.call("CSHdThroneBossGameDataReq", {});
  hd = first(r);
  assert(hd.EvilLayerInfo && hd.EvilLayerInfo.ArmyEvilLayers && Object.keys(hd.EvilLayerInfo.ArmyEvilLayers).length >= 1, "evil layers populated by real attacker");
  assert(hd.ArmyEvilLayers && Object.keys(hd.ArmyEvilLayers).length >= 1, "top-level evil layers");
  assert(Number(hd.LastReduceEvilTimeMs) > 0 && hd.EvilLayerInfo.ArmyLastRefreshMs && Object.keys(hd.EvilLayerInfo.ArmyLastRefreshMs).length >= 1, "evil layer timestamps");
  bossStatusFrame = find(r, "SCThroneBossStatusNtf");
  assert(Number(bossStatusFrame.obj.BattleStartTimeMs) > 0 && Number(bossStatusFrame.obj.ParticipateCount) >= 1, "throne boss status counters after real attack");
  assert(boss1.frames.length >= 1 && boss1.currentHp < boss1.maxHp && boss1.totalSoldierLoss > 0, "boss loses hp from real attackers");
  assert(Number(boss1.phaseId) >= 1 && Number(boss1.phaseId) <= 3 && Number(boss1.metaId) > 0, "boss phase/meta");
  assert(find(r, "SCThroneBossBatchDamageNtf") !== undefined, "boss batch damage frame after real attack");

  // 撤军后再次等待 10 分钟，Boss 不再继续掉血
  const hpAfterRealAttack = boss1.currentHp;
  const framesAfterRealAttack = boss1.frames.length;
  store.runWithSave(saveKey, function () { s.slg.armies = []; });
  boss1.lastUpdateMs = Date.now() - 10 * 60 * 1000;
  store.runWithSave(saveKey, function () { handlers.tick(); });
  assert(boss1.alive === true && Number(boss1.currentHp) === Number(hpAfterRealAttack) && boss1.frames.length === framesAfterRealAttack, "boss stops taking damage after attackers withdraw");
  log("王座 Boss 战况/邪恶能量层/仅真实攻打扣血");

  // 首次查询王座守军/占领点不再自动填满假驻防，也不写回假节点状态
  r = accA.call("CSQueryThroneBossEvilDefendDetailReq", { NodeId: 880502 });
  let ed = first(r);
  assert(Number(ed.NodeId) === 880502 && Number(ed.PosX) > 0 && Number(ed.PosY) > 0 && Number(ed.NodeType) === 43, "evil defend detail header");
  assert(Array.isArray(ed.ArmyInfos) && ed.ArmyInfos.length === 0, "evil defend no fake armies on first query");
  assert(Array.isArray(ed.PlayerInfos) && ed.PlayerInfos.length === 0, "evil defend no fake players on first query");
  assert(!(world.data().throneBoss.evilDefends && world.data().throneBoss.evilDefends["880502"]), "evil defend query does not mutate world state");

  r = accA.call("CSQueryHdBossDefenderDetailReq", { NodeId: 880601 });
  let hdd = first(r);
  assert(Number(hdd.NodeId) === 880601 && Number(hdd.PosX) > 0 && Number(hdd.PosY) > 0 && Number(hdd.NodeType) === 41, "hd boss defender header");
  assert(Array.isArray(hdd.ArmyInfos) && hdd.ArmyInfos.length === 0, "hd boss defender no fake armies on first query");
  assert(Array.isArray(hdd.PlayerInfos) && hdd.PlayerInfos.length === 0, "hd boss defender no fake players on first query");

  r = accA.call("CSQueryCapturePointGarrisonDetailReq", { NodeId: 980001 });
  let cg = first(r);
  assert(Number(cg.NodeId) === 980001 && Number(cg.PosX) > 0 && Number(cg.PosY) > 0 && Number(cg.NodeType) === 35, "capture point detail header");
  assert(Array.isArray(cg.ArmyInfos) && cg.ArmyInfos.length === 0, "capture point no fake armies on first query");
  assert(Array.isArray(cg.PlayerInfos) && cg.PlayerInfos.length === 0, "capture point no fake players on first query");

  // 修复坐标字段名：gvg_gvg_building 官方配置为 location
  r = accA.call("CSQueryCapturePointGarrisonDetailReq", { NodeId: 1 });
  let cgCfg = first(r);
  assert(Number(cgCfg.NodeId) === 1 && Number(cgCfg.PosX) === 576 && Number(cgCfg.PosY) === 659 && Number(cgCfg.NodeType) === 35, "capture point reads official location coordinates");
  assert(cgCfg.PlayerInfos.length === 0 && cgCfg.ArmyInfos.length === 0, "capture point config query no auto garrison");
  assert(!(world.data().throneBoss.capturePoints && world.data().throneBoss.capturePoints["1"]), "capture point query does not persist temp node");

  // 真实写入驻防后，查询能返回真实驻防玩家与军队
  world.data().throneBoss.evilDefends = world.data().throneBoss.evilDefends || {};
  world.data().throneBoss.evilDefends["880502"] = { nodeId: 880502, serverId: 1, posX: 12, posY: 12, nodeType: 43, garrisonRoleIds: [userId], updateMs: Date.now() };
  r = accA.call("CSQueryThroneBossEvilDefendDetailReq", { NodeId: 880502 });
  ed = first(r);
  assert(ed.PlayerInfos.some(function (p) { return Number(p.RoleId) === userId; }) && ed.ArmyInfos.length >= 1 && Number(ed.ArmyInfos[0].OwnerId) > 0, "evil defend shows real seeded garrison");

  world.data().throneBoss.capturePoints = world.data().throneBoss.capturePoints || {};
  world.data().throneBoss.capturePoints["1"] = { nodeId: 1, serverId: 1, posX: 576, posY: 659, nodeType: 35, guildId: 0, guildName: "", guildSimpleName: "", garrisonRoleIds: [userId], updateMs: Date.now() };
  r = accA.call("CSQueryCapturePointGarrisonDetailReq", { NodeId: 1 });
  cgCfg = first(r);
  assert(Number(cgCfg.PosX) === 576 && Number(cgCfg.PosY) === 659 && cgCfg.PlayerInfos.some(function (p) { return Number(p.RoleId) === userId; }), "capture point shows real seeded garrison");

  r = accA.call("CSFetchGvGBubbleInfoReq", {});
  let bubble = first(r);
  assert(bubble.ThroneBossInfo && Number(bubble.ThroneBossInfo.TotalLineCount) >= 1, "throne boss bubble line count");
  assert(Array.isArray(bubble.MingxiaoInfos) && bubble.MingxiaoInfos.length >= 2, "mingxiao bubble infos");
  assert(bubble.MingxiaoInfos.every(function (x) { return Number(x.RegionId) > 0 && Number(x.TotalDefendCount) >= 1; }), "mingxiao defend counts");
  log("王座守军/占领点驻防/官方坐标/跨服气泡");

  // ================= 跨服通信：跨服战场多账号实时匹配 =================
  const BFG = 2;
  const bw = world.data().battlefield;
  if (bw && bw.groups) { delete bw.groups["1"]; delete bw.groups["2"]; delete bw.groups["3"]; }
  // 读查询不现造日志/分组/报名记录
  r = accA.call("CSBattleFieldQueryBattleLogReq", {});
  assert(Array.isArray(first(r).Logs) && first(r).Logs.length === 0, "battlefield battle log empty without fake records");
  r = accA.call("CSQueryBattleFieldHistoryRecordReq", {});
  assert(Array.isArray(first(r).RecordList) && first(r).RecordList.length === 0, "battlefield history empty before playing");
  assert(!(world.data().battlefield.groups["1"] && world.data().battlefield.groups["1"].signups && world.data().battlefield.groups["1"].signups[String(userId)]), "query history does not inject fake signup");
  // 建筑查询使用官方配置坐标，且首次查询不自动创建报名/驻防/建筑状态
  r = accA.call("CSBattleFieldQueryBuildingDetailReq", { BuildingId: 2, GroupId: BFG });
  assert(Number(first(r).PosX) === 36 && Number(first(r).PosY) === 124, "battlefield building reads official coordinate");
  assert(Array.isArray(first(r).PlayerInfos) && first(r).PlayerInfos.length === 0 && first(r).ArmyInfos.length === 0, "building detail no auto garrison on first query");
  assert(!(world.data().battlefield.groups[String(BFG)] && world.data().battlefield.groups[String(BFG)].buildings && world.data().battlefield.groups[String(BFG)].buildings["2"]), "building detail query does not create building state");
  r = accA.call("CSBattleFieldQueryBuildingGarrisonReq", { BuildingId: 2, GroupId: BFG });
  assert(Number(first(r).PosX) === 36 && Number(first(r).PosY) === 124 && first(r).PlayerInfos.length === 0, "building garrison uses config coord and no fake garrison");
  // 未报名者不可征收自动补兵
  r = accC.call("CSBattleFieldPlayerCollectAutoSoldiersReq", { BattleFieldType: BFG });
  assert(Number(first(r).CollectNum) === 0, "unsigned role collects 0 auto soldiers");
  assert(!(world.data().battlefield.groups[String(BFG)] && world.data().battlefield.groups[String(BFG)].autoSoldiers && world.data().battlefield.groups[String(BFG)].autoSoldiers[String(accC.roleId)]), "unsigned collect does not write auto soldiers");
  // 无真实胜场时不能领连胜奖，且非法 ID 不会兜底线映射发奖
  const bagBeforeStreak = JSON.stringify(s.items || {});
  r = accA.call("CSGetBattleFieldStreakRewardReq", { RewardIdList: [1001, 1002, 99999] });
  assert(first(r).Rewards.length === 0 && !find(r, "SCItemListResp"), "streak rewards rejected without real win or valid id");
  assert(JSON.stringify(s.items || {}) === bagBeforeStreak, "invalid streak reward grants no items");

  r = accA.call("CSBattleFieldSignupReq", { SignupStatus: 1, GroupId: BFG });
  assert(first(r).SelfInfo && Number(first(r).SelfInfo.SignupStatus) === 1, "battlefield A signup");
  r = accB.call("CSBattleFieldSignupReq", { SignupStatus: 1, GroupId: BFG });
  assert(first(r).SelfInfo && Number(first(r).SelfInfo.SignupStatus) === 1, "battlefield B signup");
  const bfGroup = world.data().battlefield.groups[String(BFG)];
  const bfMatch = bfGroup.matches.find(function (m) {
    return (Number(m.leftRoleId) === userId && Number(m.rightRoleId) === accB.roleId) ||
      (Number(m.leftRoleId) === accB.roleId && Number(m.rightRoleId) === userId);
  });
  assert(bfMatch && Number(bfMatch.status) === 1, "two local accounts matched in real time");
  assert(Array.isArray(bfMatch.frames) && bfMatch.frames.length === 5, "match simulated frames");
  assert(bfGroup.logs.some(function (l) { return l.Args && l.Args.indexOf("跨服匹配成功") >= 0; }), "match success log");

  // 禁止修改他人 RoleId 的战场设置
  const bfBSn = bfGroup.signups[String(accB.roleId)];
  r = accA.call("CSBattleFieldChangeSettingReq", { RoleId: accB.roleId, GroupId: BFG, SetStatus: 0 });
  assert(r[0].name === "SCError", "cannot change another role's battlefield setting");
  assert(bfBSn && Number(bfBSn.signupStatus) === 1 && Number(bfBSn.joined) === 1, "other role's setting unchanged after unauthorized request");
  // 自动补兵：已报名首次可征收，冷却期内重复请求不再累加
  r = accA.call("CSBattleFieldPlayerCollectAutoSoldiersReq", { BattleFieldType: BFG });
  const autoCollected1 = Number(first(r).CollectNum);
  assert(autoCollected1 >= 1000, "signed role first auto soldiers collect");
  r = accA.call("CSBattleFieldPlayerCollectAutoSoldiersReq", { BattleFieldType: BFG });
  const autoCollected2 = Number(first(r).CollectNum);
  assert(autoCollected2 === autoCollected1, "repeat auto soldiers collect blocked by cooldown");
  assert(Number(world.data().battlefield.groups[String(BFG)].autoSoldiers[String(userId)]) === autoCollected1, "auto soldiers not inflated by repeat spam");

  r = accA.call("CSBattleFieldQueryBattleLogReq", {});
  assert(first(r).Logs.some(function (l) { return l.Args && l.Args.indexOf("跨服匹配成功") >= 0; }), "real battlefield log present");
  assert(!first(r).Logs.some(function (l) { return l.Args && l.Args.indexOf("驻守跨服战场") >= 0; }), "fake garrison log removed");

  r = accA.call("CSQueryBattleFieldRecordDetailReq", { RecordId: bfMatch.id });
  let bfDetail = first(r);
  assert(bfDetail.RecordSimple && Number(bfDetail.RecordSimple.RecordId) === Number(bfMatch.id), "battlefield record detail match");
  assert(bfDetail.SelfRankList.some(function (x) { return Number(x.RoleSimple.RoleId) === userId; }), "record detail self account");
  assert(bfDetail.SelfRankList.some(function (x) { return Number(x.RoleSimple.RoleId) === accB.roleId; }), "record detail opponent account");
  assert(bfDetail.EnemyRankList.length >= 1, "record detail enemy list");

  // 不存在的战报不串号回退、不新建假对局
  const bfMatchesBeforeInvalid = world.data().battlefield.groups[String(BFG)].matches.length;
  r = accA.call("CSQueryBattleFieldRecordDetailReq", { RecordId: 1, RecordIdStr: "bf-1" });
  const invDetail = first(r);
  assert(!invDetail.RecordSimple || !Number(invDetail.RecordSimple.RecordId), "nonexistent record detail returns no other record");
  assert(world.data().battlefield.groups[String(BFG)].matches.length === bfMatchesBeforeInvalid, "nonexistent record detail does not create fake match");

  r = accA.call("CSQueryBattleFieldHistoryRecordReq", {});
  assert(first(r).RecordList.some(function (x) { return Number(x.RecordId) === Number(bfMatch.id); }), "battlefield history includes match");
  // 未参与该场的账号历史中不能串入他人战报
  r = accC.call("CSQueryBattleFieldHistoryRecordReq", {});
  assert(!(first(r).RecordList || []).some(function (x) { return Number(x.RecordId) === Number(bfMatch.id); }), "other account history does not leak match records");

  bfMatch.endMs = Date.now() - 1;
  store.runWithSave(saveKey, function () { handlers.tick(); });
  assert(Number(bfMatch.status) === 2 && Number(bfMatch.winnerRoleId) > 0, "tick resolves battlefield match");
  assert(bfGroup.logs.some(function (l) { return l.Args && l.Args.indexOf("战斗结束") >= 0; }), "match end log");
  const winnerSn = bfGroup.signups[String(bfMatch.winnerRoleId)];
  assert(winnerSn && Number(winnerSn.score) > Number(winnerSn.combat), "winner gains battlefield score");

  // 连胜奖励必须校验真实 success_num 与合法配置 ID
  assert(Number(bfMatch.winnerRoleId) === userId, "boosted account A wins the match");
  r = accA.call("CSGetBattleFieldStreakRewardReq", { RewardIdList: [1001, 1002, 99999] });
  let streakClaim = first(r);
  assert(streakClaim.RewardedList.indexOf(1001) >= 0 && streakClaim.Rewards.length > 0 && find(r, "SCItemListResp"), "winner claims milestone 1 reward by real success_num");
  assert(streakClaim.RewardedList.indexOf(1002) < 0 && streakClaim.RewardedList.indexOf(99999) < 0, "streak reward rejects unmet success_num and invalid id");
  r = accA.call("CSGetBattleFieldStreakRewardReq", { RewardIdList: [1001] });
  assert(first(r).Rewards.length === 0 && !find(r, "SCItemListResp"), "duplicate streak reward rejected");

  // 单人匹配超时后镜像补位，保证单机也能完成战斗；同时验证查询推进路径会落盘
  const accE = makeAccount("u_" + (979000000 + Math.floor(Math.random() * 1000000)) + "_s_2", 2, "战场戊");
  r = accE.call("CSBattleFieldSignupReq", { SignupStatus: 1, GroupId: 3 });
  const bfGroup3 = world.data().battlefield.groups["3"];
  let eMatch = bfGroup3.matches[bfGroup3.matches.length - 1];
  assert(eMatch && Number(eMatch.status) === 0, "single player enters matching queue");
  eMatch.endMs = Date.now() - 1;
  r = accE.call("CSQueryBattleFieldRankReq", { Vwid: accE.roleId });
  assert(Number(eMatch.status) === 1 && Number(eMatch.rightRoleId) < 0 && eMatch.frames.length === 5, "query rank advances timeout into mirror opponent");
  const diskWorldAfterRank = readWorldDisk();
  const diskGroup3Match = diskWorldAfterRank.battlefield && diskWorldAfterRank.battlefield.groups && diskWorldAfterRank.battlefield.groups["3"] &&
    diskWorldAfterRank.battlefield.groups["3"].matches.find(function (m) { return Number(m.id) === Number(eMatch.id); });
  assert(diskGroup3Match && Number(diskGroup3Match.status) === 1 && Number(diskGroup3Match.rightRoleId) < 0, "advanceGroup mutation persisted by query rank path");
  eMatch.endMs = Date.now() - 1;
  store.runWithSave(accE.key, function () { handlers.tick(); });
  assert(Number(eMatch.status) === 2 && Number(eMatch.winnerRoleId) !== 0, "mirror match resolves");
  const diskWorldAfterTick = readWorldDisk();
  const diskGroup3Final = diskWorldAfterTick.battlefield.groups["3"].matches.find(function (m) { return Number(m.id) === Number(eMatch.id); });
  assert(diskGroup3Final && Number(diskGroup3Final.status) === 2, "resolved battlefield match persisted to world_state.json");
  log("跨服战场多账号实时匹配/镜像补位/结算/防刷与落盘");

  // ================= 新建领地周点数上限查询（E） =================
  assert(handlers.isExplicit("CSNewRbPointLimitInfoReq"), "CSNewRbPointLimitInfoReq must be explicitly dispatched");
  s.counters = s.counters || {};
  s.counters.gvgNewCoinWeekly = 1234;
  r = call("CSNewRbPointLimitInfoReq", {});
  assert(r[0].name === "SCNewRbPointLimitInfoResp" && Number(first(r).CurrentVal) === 1234, "CSNewRbPointLimitInfoReq returns weekly accumulated points");
  delete s.counters.gvgNewCoinWeekly;
  r = call("CSNewRbPointLimitInfoReq", {});
  assert(r[0].name === "SCNewRbPointLimitInfoResp" && Number(first(r).CurrentVal) === 0, "CSNewRbPointLimitInfoReq defaults CurrentVal to 0");
  log("新建领地周点数上限查询（CSNewRbPointLimitInfoReq -> SCNewRbPointLimitInfoResp.CurrentVal）");

  // ================= Batch B：S2 资源田占领创建完整闭环 =================
  function callKey(key, name, body) {
    return store.runWithSave(key, function () { return call(name, body); });
  }
  function topUp(key, extra) {
    store.runWithSave(key, function () {
      const st = store.peekSave(key);
      st.items = Object.assign({}, st.items || {}, extra || {});
      store.save();
    });
  }
  function readGuildsDisk() {
    try { return JSON.parse(fs.readFileSync(paths.GUILDS_PATH, "utf8")); } catch (e) { return { guilds: {} }; }
  }

  world.data().s2.occupy = {};
  world.data().s2.notices = {};
  world.saveNow();
  const s2KeyA = "u_" + (971000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const s2KeyB = "u_" + (972000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const accS2A = makePlainAccount(s2KeyA, 1, "灵田甲");
  const accS2B = makePlainAccount(s2KeyB, 1, "灵田乙");
  topUp(s2KeyA, { "15": 5000, "2": 100000 });
  topUp(s2KeyB, { "15": 5000 });

  r = accS2A.call("CSS2GetNearestResourceZoneReq", {});
  let s2Nodes = (accS2A.state().slg.nodes || []).filter(function (n) { return Number(n.type) === 53; });
  assert(s2Nodes.length >= 1, "S2 map nodes seeded for march");
  const s2Node = s2Nodes.find(function (n) { return Number(n.cfgId) === 2001; }) || s2Nodes[0];
  r = accS2A.call("CSArmySetout", { SetoutType: 1, NodeType: 53, X: Number(s2Node.x), Y: Number(s2Node.y) });
  assert(accS2A.state().slg.armies.length === 1 && Number(accS2A.state().slg.armies[0].nodeType) === 53, "S2 march army dispatched");
  store.runWithSave(s2KeyA, function () {
    accS2A.state().slg.armies[0].arriveAt = Date.now() - 1;
    handlers.tick();
  });
  let s2Occ = Object.values(world.data().s2.occupy).filter(function (e) { return Number(e.ownerRoleId) === accS2A.roleId; });
  assert(s2Occ.length === 1 && Number(s2Occ[0].state) === 1, "S2 march arrival creates occupying entry in world state");
  const s2Pid = Number(s2Occ[0].persistId);
  assert(Number(s2Occ[0].occupyStartMs) > 0 && Number(s2Occ[0].occupyEndMs) > Number(s2Occ[0].occupyStartMs), "S2 occupy timer initialized");
  assert(s2Occ[0].firstRewardGranted === true && Number(accS2A.state().items["181"] || 0) >= 40, "S2 first occupy reward granted from config");
  const diskS2 = readWorldDisk();
  assert(diskS2.s2 && diskS2.s2.occupy && diskS2.s2.occupy[String(s2Pid)] && Number(diskS2.s2.occupy[String(s2Pid)].state) === 1, "S2 occupy persisted to world_state.json");

  // 占领倒计时结束 -> state 2 + 推送 + 产出收取
  world.data().s2.occupy[String(s2Pid)].occupyEndMs = Date.now() - 1;
  r = accS2A.call("CSS2ResourceOverviewReq", {});
  assert(find(r, "SCS2OccupyResTakenNtf") !== undefined, "occupy completion notifies SCS2OccupyResTakenNtf");
  let s2OwnEntry = world.data().s2.occupy[String(s2Pid)];
  assert(s2OwnEntry && Number(s2OwnEntry.state) === 2 && Number(s2OwnEntry.occupySuccessTimeMs) > 0, "S2 occupy transitions to occupied state");
  s2OwnEntry.lastCollectMs = Date.now() - 3600 * 1000;
  const s2ItemBefore = Number(accS2A.state().items["181"] || 0);
  r = accS2A.call("CSS2ResourceOverviewReq", {});
  const s2ItemAfter = Number(accS2A.state().items["181"] || 0);
  assert(find(r, "SCItemListResp") !== undefined && s2ItemAfter - s2ItemBefore >= 40, "S2 produce collected on overview from hourly config rate");

  // 非法配置创建占领被拒绝
  r = accS2A.call("CSResourceZoneAttackInfoReq", { Action: "occupy", CfgId: 999999 });
  assert(!find(r, "SCS2OccupyResTakenNtf") && Object.keys(world.data().s2.occupy).length === 1, "invalid S2 field cfg rejected");

  // 升级 -> 2001(1级) 升至 2005(2级)
  r = accS2A.call("CSResourceZoneAttackInfoReq", { Action: "upgrade", NodeId: s2Pid });
  assert(!find(r, "SCError") && Number(world.data().s2.occupy[String(s2Pid)].cfgId) === 2005 && Number(world.data().s2.occupy[String(s2Pid)].level) === 2, "S2 field upgraded to next level config");
  // 驻守：非法目标拒绝，合法目标写入
  r = accS2A.call("CSResourceZoneAttackInfoReq", { Action: "garrison", NodeId: s2Pid, TargetRoleId: 987654321 });
  assert(find(r, "SCError") !== undefined && (world.data().s2.occupy[String(s2Pid)].garrisonRoleIds || []).length === 0, "garrison nonexistent role rejected");
  r = accS2A.call("CSResourceZoneAttackInfoReq", { Action: "garrison", NodeId: s2Pid, TargetRoleId: accS2B.roleId });
  assert(!find(r, "SCError") && world.data().s2.occupy[String(s2Pid)].garrisonRoleIds.indexOf(accS2B.roleId) >= 0, "garrison real role succeeded");
  // 转移：非拥有者拒绝；拥有者转移给真实角色生效并落盘
  r = accS2B.call("CSResourceZoneAttackInfoReq", { Action: "transfer", NodeId: s2Pid, TargetRoleId: accS2B.roleId });
  assert(find(r, "SCError") !== undefined && Number(world.data().s2.occupy[String(s2Pid)].ownerRoleId) === accS2A.roleId, "non-owner cannot transfer S2 field");
  r = accS2A.call("CSResourceZoneAttackInfoReq", { Action: "transfer", NodeId: s2Pid, TargetRoleId: accS2B.roleId });
  assert(!find(r, "SCError") && Number(world.data().s2.occupy[String(s2Pid)].ownerRoleId) === accS2B.roleId, "owner transfers S2 field to real role");
  const diskS2Transfer = readWorldDisk();
  assert(Number(diskS2Transfer.s2.occupy[String(s2Pid)].ownerRoleId) === accS2B.roleId, "S2 transfer persisted to world_state.json");
  r = accS2B.call("CSS2ResourceOverviewReq", {});
  assert(first(r).OccupyResList.some(function (x) { return Number(x.PersistId) === s2Pid && Number(x.CfgId) === 2005; }), "new owner overview shows transferred field");
  // 拥有上限负向：给 accS2B 塞满 10 块后再占领超限
  const s2SeedMax = 971500000 + (accS2B.roleId % 1000);
  for (let i = 0; i < 9; i++) {
    world.data().s2.occupy[String(s2SeedMax + i)] = {
      persistId: s2SeedMax + i, cfgId: 2002, ownerRoleId: accS2B.roleId, serverId: 1, state: 2,
      pos: { X: 1300 + i, Y: 900 + i, Vwid: 1 }, occupyStartMs: Date.now() - 10000, occupySuccessTimeMs: Date.now() - 5000,
      lastCollectMs: Date.now(), lastAbandonStartTimeMs: 0, abandonSuccessTimeMs: 0, garrisonRoleIds: []
    };
  }
  world.saveNow();
  r = accS2B.call("CSResourceZoneAttackInfoReq", { Action: "occupy", CfgId: 2003 });
  assert(!find(r, "SCS2OccupyResTakenNtf"), "S2 occupy limit exceeded rejected");
  // 清理超限种子后放弃 -> state 3 -> 到期删除
  for (let i = 0; i < 9; i++) delete world.data().s2.occupy[String(s2SeedMax + i)];
  world.saveNow();
  r = accS2B.call("CSS2OccupyResAbandonReq", { NodeId: s2Pid });
  assert(Number(world.data().s2.occupy[String(s2Pid)].state) === 3, "S2 abandon starts from valid owner");
  world.data().s2.occupy[String(s2Pid)].abandonSuccessTimeMs = Date.now() - 1;
  r = accS2B.call("CSS2ResourceOverviewReq", {});
  assert(!world.data().s2.occupy[String(s2Pid)], "S2 abandoned field removed after countdown");
  log("S2 资源田占领创建/升级/驻守/产出收取/转移/放弃闭环");

  // ================= Batch B：真实迁服与安全退盟 =================
  const s1LeadKey = "u_" + (973000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const s1MigKey = "u_" + (974000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const s2PresKey = "u_" + (975000000 + Math.floor(Math.random() * 1000000)) + "_s_2";
  const accGuildLead = makePlainAccount(s1LeadKey, 1, "迁服掌门");
  const accMigrator = makePlainAccount(s1MigKey, 1, "迁服弟子");
  const accS2Pres = makePlainAccount(s2PresKey, 2, "服二天尊");
  // 提升战力确保领导地位
  store.runWithSave(s1LeadKey, function () {
    const st = accGuildLead.state();
    const boost = Date.now() + 100000;
    st.player.level = boost; st.player.realm = 33;
    st.fairies = [{ cfgId: 81000, level: boost, star: 99, realm: 33 }];
    st.items = Object.assign({}, st.items, { "2": 1000000, "3": 1000000 });
    store.save();
  });
  store.runWithSave(s2PresKey, function () {
    const st = accS2Pres.state();
    const boost = Date.now() + 200000;
    st.player.level = boost; st.player.realm = 33;
    st.fairies = [{ cfgId: 81000, level: boost, star: 99, realm: 33 }];
    st.items = Object.assign({}, st.items, { "2": 1000000, "71008": 50, "71009": 50, "71010": 50 });
    store.save();
  });
  topUp(s1MigKey, { "71008": 50, "71009": 50, "71010": 50, "88888": 7 });
  r = accS2Pres.call("CSSeasonServerTransferMainInfoReq", {});
  assert(findServer(first(r), 2).President.RoleId === accS2Pres.roleId, "server 2 president resolved");
  r = accS2Pres.call("CSSeasonServerTransferSetConditionReq", { AutoApprove: true, JulingZhenLvLimit: 0, PowerLimit: 0 });
  assert(findServer(first(r), 2).AutoApprove === true, "server 2 auto approve enabled by president");

  r = accGuildLead.call("CSCreateGuildReq", { GuildName: "迁服测试盟" });
  const migGuildId = Number(first(r).NewGuildId);
  assert(migGuildId > 0, "guild created for migration test");
  r = accMigrator.call("CSGuildApplyJoinReq", { GuildId: migGuildId });
  r = accGuildLead.call("CSGuildHandleApplyPlayerReq", { Target: accMigrator.roleId, IsAccept: true });
  assert(accMigrator.state().guild && Number(accMigrator.state().guild.id) === migGuildId, "migrator joined guild before migration");
  let guildMembersBefore = (accGuildLead.state().guild.members || []).map(function (m) { return Number(m.roleId); });
  assert(guildMembersBefore.indexOf(accMigrator.roleId) >= 0, "guild members include migrator before migrate");

  r = accMigrator.call("CSSeasonServerTransferSendApplyReq", { TargetServerId: 2 });
  assert(findListEntry(first(r).ApplyList, 2).ApplyStatus === 2, "auto-approved apply to server 2 -> joining");
  const migItemsBefore = JSON.stringify(Object.assign({}, accMigrator.state().items || {}));
  const migItemsBeforeObj = JSON.parse(migItemsBefore);
  const migCostSum = function (obj) {
    return (Number(obj["71008"]) || 0) + (Number(obj["71009"]) || 0) + (Number(obj["71010"]) || 0);
  };
  const migCostBefore = migCostSum(migItemsBeforeObj);
  r = accMigrator.call("CSSeaonServerTransferConfirmReq", { TargetServerId: 2 });
  assert(r[0].name === "SCSeaonServerTransferConfirmResp", "confirm migration succeeds");
  const migState = accMigrator.state();
  assert(Number(migState.player.serverId) === 2, "player.serverId updated to target server after migration");
  assert(migState.guild === null, "migrator leaves original guild safely");
  const guildMembersAfter = (accGuildLead.state().guild.members || []).map(function (m) { return Number(m.roleId); });
  assert(guildMembersAfter.indexOf(accMigrator.roleId) < 0 && guildMembersAfter.indexOf(accGuildLead.roleId) >= 0, "guild member list synced without ghost member");
  const guildsDiskAfterMig = readGuildsDisk();
  const diskGuild = guildsDiskAfterMig.guilds && guildsDiskAfterMig.guilds[String(migGuildId)];
  assert(diskGuild && (diskGuild.members || []).every(function (m) { return Number(m.roleId) !== accMigrator.roleId; }), "guilds.json synced without ghost member");
  const migDisk = JSON.parse(fs.readFileSync(path.join(paths.SAVES_DIR, s1MigKey + ".json"), "utf8"));
  assert(Number(migDisk.player.serverId) === 2 && migDisk.player.name === "迁服弟子", "reloaded save has migrated serverId and intact player data");
  assert(Number(migDisk.items["88888"]) === 7, "migrated save keeps non-migration items intact");
  const migCostConsumed = migCostBefore - migCostSum(migDisk.items || {});
  assert(migCostConsumed >= 1 && migCostConsumed <= 2, "migration cost consumed from saved items");
  assert(migItemsBefore !== JSON.stringify(Object.assign({}, migState.items || {})), "migration mutated saved item bookkeeping");
  const trWorld = world.data().transfer;
  assert(trWorld.history && trWorld.history.some(function (h) { return Number(h.roleId) === accMigrator.roleId && Number(h.fromServerId) === 1 && Number(h.toServerId) === 2; }), "migration history recorded in world state");
  assert(trWorld.cooldowns && trWorld.cooldowns[String(accMigrator.roleId)] && Number(trWorld.cooldowns[String(accMigrator.roleId)].untilMs) > Date.now(), "migration cooldown recorded in world state");
  const diskMigWorld = readWorldDisk();
  assert(diskMigWorld.transfer.history.some(function (h) { return Number(h.roleId) === accMigrator.roleId; }), "migration history persisted to world_state.json");
  // 迁服后视角切到目标服
  r = accMigrator.call("CSSeasonServerTransferMainInfoReq", {});
  assert(first(r).HasTransfered === true, "post-migration main info marks transferred");
  assert(findListEntry(first(accMigrator.call("CSSeasonServerTransferListNormalReq", {})).ApplyList, 1).ServerId === 1, "post-migration normal list target is original server 1");
  // 冷却期负向校验
  const cooldownAccKey = "u_" + (976000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const accCooldown = makePlainAccount(cooldownAccKey, 1, "冷却道友");
  world.data().transfer.cooldowns[String(accCooldown.roleId)] = { untilMs: Date.now() + 60000, fromServerId: 1, toServerId: 2 };
  world.saveNow();
  r = accCooldown.call("CSSeasonServerTransferSendApplyReq", { TargetServerId: 2 });
  assert(r[0].name === "SCError" && (Number(r[0].obj.ErrCode) === 10 || Number(r[0].obj.ErrCode) === 3), "cooldown blocks transfer apply");
  delete world.data().transfer.cooldowns[String(accCooldown.roleId)];
  log("真实迁服：更新serverId/安全退盟/同步成员列表/历史与冷却/重读存档不丢档");

  // ================= Batch B：巅峰赛竞猜结算与派奖 =================
  store.runWithSave(saveKey, function () {
    s.items = Object.assign({}, s.items || {}, { "131": 1000 });
    store.save();
  });
  const BCFG = 500003;
  r = accA.call("CSGvgDouFaPeakArenaRegisterReq", { CfgId: BCFG, Query: false });
  assert(Number(first(r).CurrentRank) > 0, "peak arena register on settlement cfg");
  r = accA.call("CSPeakArenaQueryGuessInfoReq", { CfgId: BCFG, Next: false });
  const bGuess = first(r).GuessInfo;
  assert(bGuess && bGuess.Battle && bGuess.Battle.length === 2, "guess battle ready for settlement cfg");
  const bTarget = Number(bGuess.Battle[0].RoleSimple.RoleId);
  const bOther = Number(bGuess.Battle[1].RoleSimple.RoleId);
  // 负向：余额不足时不得记录下注且不推背包
  store.runWithSave(saveKey, function () { s.items["131"] = 3; store.save(); });
  r = accA.call("CSPeakArenaBettingReq", { CfgId: BCFG, RoleID: bTarget, Bets: 10 });
  assert(!find(r, "SCItemListResp") && Number(accA.state().items["131"]) === 3, "insufficient tokens bet rejected without item push");
  const bAfterFailRow = first(r).GuessInfo.Battle.find(function (x) { return Number(x.RoleSimple.RoleId) === bTarget; });
  assert(Number(bAfterFailRow.SelfBets) === 0, "insufficient tokens bet not recorded");
  store.runWithSave(saveKey, function () { s.items["131"] = 100; store.save(); });
  r = accA.call("CSPeakArenaBettingReq", { CfgId: BCFG, RoleID: bTarget, Bets: 10 });
  assert(find(r, "SCItemListResp") !== undefined && Number(accA.state().items["131"]) === 90, "valid bet deducts tokens and pushes bag");
  r = accA.call("CSPeakArenaQueryGuessInfoReq", { CfgId: BCFG, Next: true, WinnerRoleId: bTarget });
  const settledBattle = first(r).GuessInfo.Battle.find(function (x) { return Number(x.RoleSimple.RoleId) === bTarget; });
  assert(settledBattle && Number(settledBattle.Winnings) === 20, "settlement computes payout by odds (10*2=20)");
  assert(find(r, "SCItemListResp") !== undefined && Number(accA.state().items["131"]) === 110, "settlement prizes distributed to bag (90+20=110)");
  const bCfgState = world.data().peakArena.cfgs[String(BCFG)].guesses;
  const bKey = Object.keys(bCfgState.settlements)[0];
  assert(bCfgState.settlements[bKey].payouts[String(userId)] === 20, "settlement payout persisted in world state");
  assert(bCfgState.history.some(function (h) { return h.roundKey === bKey && Number(h.winnerRoleId) === bTarget && h.resolved === true; }), "settlement recorded in guess history");
  // 幂等：重复结算/重复领取不重复发奖
  r = accA.call("CSPeakArenaQueryGuessInfoReq", { CfgId: BCFG, Next: true, WinnerRoleId: bTarget });
  assert(!find(r, "SCItemListResp") && Number(accA.state().items["131"]) === 110, "repeat settlement does not double pay");
  r = accA.call("CSPeakArenaQueryAllGuessInfoReq", { CfgId: BCFG });
  assert(first(r).HistoryGuessInfos.length >= 2 && !find(r, "SCItemListResp"), "settled history visible without duplicate payout");
  // 已结算后禁止继续下注/撤销
  r = accA.call("CSPeakArenaBettingReq", { CfgId: BCFG, RoleID: bTarget, Bets: 5 });
  assert(!find(r, "SCItemListResp") && Number(accA.state().items["131"]) === 110, "betting after settlement rejected");
  r = accA.call("CSPeakArenaCancelBettingReq", { CfgId: BCFG, RoleID: bTarget });
  assert(!find(r, "SCItemListResp") && Number(accA.state().items["131"]) === 110, "cancel bet after settlement rejected");
  // 押错负向：结算后无派奖
  const BCFG2 = 500004;
  r = accA.call("CSGvgDouFaPeakArenaRegisterReq", { CfgId: BCFG2, Query: false });
  r = accA.call("CSPeakArenaQueryGuessInfoReq", { CfgId: BCFG2, Next: false });
  const b2 = first(r).GuessInfo.Battle;
  const losePick = Number(b2[0].RoleSimple.RoleId);
  const winPick = Number(b2[1].RoleSimple.RoleId);
  const tokensBeforeLose = Number(accA.state().items["131"]);
  r = accA.call("CSPeakArenaBettingReq", { CfgId: BCFG2, RoleID: losePick, Bets: 7 });
  assert(Number(accA.state().items["131"]) === tokensBeforeLose - 7, "losing side bet deducted");
  r = accA.call("CSPeakArenaQueryGuessInfoReq", { CfgId: BCFG2, Next: true, WinnerRoleId: winPick });
  assert(!find(r, "SCItemListResp") && Number(accA.state().items["131"]) === tokensBeforeLose - 7, "losing bet settled with no payout");
  const b2Settlements = world.data().peakArena.cfgs[String(BCFG2)].guesses.settlements;
  const b2Key = Object.keys(b2Settlements)[0];
  assert(!b2Settlements[b2Key].payouts[String(userId)], "losing bet has no payout entry");
  log("巅峰赛竞猜结算：胜负派奖/赔率/防重复领奖/历史/负向校验");

  // ================= Batch B：飞升大厅全链路 =================
  store.runWithSave(saveKey, function () {
    s.items = Object.assign({}, s.items || {}, { "167": 10000, "2": 1000000 });
    store.save();
  });
  const fsJoinKey = "u_" + (977000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const accFsJoin = makePlainAccount(fsJoinKey, 1, "飞升队友");
  topUp(fsJoinKey, { "167": 5000, "2": 5000 });

  r = accA.call("CSFeishengInfoReq", {});
  let fsUser = first(r).UserInfo;
  assert(fsUser && Number(fsUser.Level) === 1 && Number(fsUser.DailyFreeCount) >= 1, "feisheng initial user info valid (level not polluted by zero upgrade_exp)");
  r = accA.call("CSFeishengSelectDiscipleReq", { DiscipleId: 9999 });
  assert(Number(first(r).Error) > 0, "invalid feisheng disciple rejected");
  r = accA.call("CSFeishengSelectDiscipleReq", { DiscipleId: 2 });
  assert(Number(first(r).Error) === 0, "feisheng disciple selected");
  const freeBefore = Number(fsUser.DailyFreeCount);
  r = accA.call("CSFeishengMatchReq", { StageId: 2 });
  assert(Number(first(r).Error) > 0 && Number(first(accA.call("CSFeishengInfoReq", {})).UserInfo.DailyFreeCount) === freeBefore, "locked feisheng stage rejected without consuming free count");
  r = accA.call("CSFeishengMatchReq", { StageId: 1 });
  let fsRoom = first(r).RoomInfo;
  assert(Number(first(r).Error) === 0 && fsRoom && fsRoom.RoomId > 0 && fsRoom.Players.length === 2, "feisheng match creates room with mirror opponent");
  assert(Number(first(accA.call("CSFeishengInfoReq", {})).UserInfo.DailyFreeCount) === freeBefore - 1, "feisheng match consumes daily free count");
  r = accA.call("CSFeishengPlayCardsReq", { CardUids: [1, 2] });
  assert(Number(first(r).Error) === 0, "feisheng play cards accepted");
  r = accA.call("CSFeishengPlayCardsReq", { CardUids: [9999] });
  assert(Number(first(r).Error) > 0, "feisheng invalid card uid rejected");
  r = accA.call("CSFeishengPlayCardsReq", { CardUids: [1] });
  assert(Number(first(r).Error) > 0, "feisheng duplicate card uid rejected");
  r = accA.call("CSFeishengRoomOperateReq", { Ready: { Value: true } });
  assert(Number(first(r).Error) === 0, "feisheng ready toggled");
  r = accA.call("CSFeishengRoomOperateReq", { Start: {} });
  assert(Number(first(r).Error) === 0 && find(r, "SCNotifyFeishengResult") !== undefined, "feisheng room start simulates race and pushes result");
  const fsResult = find(r, "SCNotifyFeishengResult").obj;
  assert(Number(fsResult.FinalRank) >= 1 && fsResult.Rewards.length > 0 && Number(fsResult.AddExp) > 0, "feisheng race result has rank/rewards/exp");
  assert(find(r, "SCItemListResp") !== undefined, "feisheng race rewards pushed to bag");
  r = accA.call("CSFeishengReconnectReq1", {});
  assert(first(r).InRoom === true && first(r).RoomInfo && Number(first(r).RoomInfo.Status) === 7 && first(r).Snapshot, "feisheng reconnect returns room and battle snapshot");
  r = accA.call("CSFeishengShareRoomReq", {});
  assert(r[0].name === "SCFeishengShareRoomResp", "feisheng share room response");
  r = accA.call("CSFeishengSendEmojiReq", { EmojiId: 1 });
  assert(Number(first(r).Error) === 0 && find(r, "SCNotifyFeishengEmoji") !== undefined, "feisheng send emoji accepted and notified");
  r = accA.call("CSFeishengSendEmojiReq", { EmojiId: 2 });
  assert(Number(first(r).Error) > 0, "feisheng emoji cooldown enforced");
  r = accA.call("CSFeishengRoomOperateReq", { Exit: {} });
  assert(Number(first(r).Error) === 0, "feisheng exit room");
  // 等级礼包与每日福利（配置驱动 + 去重）
  store.runWithSave(saveKey, function () {
    const st = s.cross.feisheng;
    st.exp = 250;
    store.save();
  });
  r = accA.call("CSFeishengInfoReq", {});
  assert(Number(first(r).UserInfo.Level) === 5, "feisheng level derived from exp thresholds");
  r = accA.call("CSFeishengGetRewardReqV2", { Type: 0 });
  assert(Number(first(r).Error) === 0 && first(r).Items.length > 0 && find(r, "SCItemListResp") !== undefined, "feisheng level gift claimed from config");
  const fsRewarded = first(accA.call("CSFeishengInfoReq", {})).UserInfo.RewardedLevels;
  assert(fsRewarded.indexOf(5) >= 0, "feisheng reward level recorded");
  r = accA.call("CSFeishengGetRewardReqV2", { Type: 0 });
  assert(Number(first(r).Error) > 0 && first(r).Items.length === 0, "feisheng duplicate level gift rejected");
  r = accA.call("CSFeishengGetRewardReqV2", { Type: 1 });
  assert(Number(first(r).Error) === 0 && first(r).Items.some(function (it) { return Number(it.ItemId) === 167 && Number(it.ItemNum) === 20; }), "feisheng daily welfare claimed");
  r = accA.call("CSFeishengGetRewardReqV2", { Type: 1 });
  assert(Number(first(r).Error) > 0 && first(r).Items.length === 0, "feisheng duplicate welfare rejected");
  r = accA.call("CSFeishengGetRewardReqV2", { Type: 99 });
  assert(Number(first(r).Error) > 0 && first(r).Items.length === 0, "feisheng invalid reward type rejected");
  // 自建房：加入/越权开局/踢人/离开/重连
  r = accA.call("CSFeishengCreateRoomReq", { StageId: 1 });
  let fsCustom = first(r).RoomInfo;
  assert(Number(first(r).Error) === 0 && fsCustom && fsCustom.RoomType === 1 && fsCustom.RoomCode, "feisheng custom room created");
  r = accFsJoin.call("CSFeishengJoinRoomReq", { RoomCode: "000000" });
  assert(Number(first(r).Error) > 0, "feisheng invalid room code rejected");
  r = accFsJoin.call("CSFeishengJoinRoomReq", { RoomCode: fsCustom.RoomCode });
  assert(Number(first(r).Error) === 0 && first(r).RoomInfo.Players.length === 2, "feisheng second player joined room");
  r = accFsJoin.call("CSFeishengRoomOperateReq", { Start: {} });
  assert(Number(first(r).Error) > 0, "feisheng non-owner cannot start room");
  r = accA.call("CSFeishengRoomOperateReq", { Kick: { TargetRoleId: accFsJoin.roleId } });
  assert(Number(first(r).Error) === 0, "feisheng owner kicks member");
  r = accFsJoin.call("CSFeishengReconnectReq1", {});
  assert(first(r).InRoom === false, "feisheng kicked member reconnect returns not in room");
  r = accFsJoin.call("CSFeishengJoinRoomReq", { RoomCode: fsCustom.RoomCode });
  assert(Number(first(r).Error) === 0, "feisheng member rejoins custom room");
  r = accA.call("CSFeishengRoomOperateReq", { Start: {} });
  assert(Number(first(r).Error) === 0 && find(r, "SCNotifyFeishengResult") !== undefined, "feisheng custom room starts race");
  r = accFsJoin.call("CSFeishengInfoReq", {});
  assert(accFsJoin.state().cross.feisheng.finished && Object.keys(accFsJoin.state().cross.feisheng.finished).length >= 1, "feisheng second player receives room result on next info");
  r = accA.call("CSFeishengRoomOperateReq", { Exit: {} });
  r = accA.call("CSFeishengExitLobbyReq", {});
  assert(r[0].name === "SCFeishengExitLobbyResp", "feisheng exit lobby response");
  // 匹配中退出与心跳
  r = accA.call("CSFeishengMatchReq", { StageId: 1 });
  assert(Number(first(r).Error) === 0, "feisheng second match created");
  r = accA.call("CSFeishengLeaveMatchReq1", { StageId: 1 });
  assert(Number(first(r).Error) === 0, "feisheng leave match succeeds");
  r = accA.call("CSFeishengReconnectReq1", {});
  assert(first(r).InRoom === false, "feisheng after leave match not in room");
  r = accA.call("CSFeishengLobbyHeartbeatReq", {});
  assert(r[0].name === "SCFeishengLobbyHeartbeatResp", "feisheng lobby heartbeat response");
  r = accA.call("CSPlayerFeiSheng", {});
  assert(r[0].name === "SCError" && Number(first(r).ErrCode) === 0 && accA.state().cross.feisheng.playerAscended === true, "player feisheng marks state");
  log("飞升大厅：信息/匹配/房间/出牌/开赛/奖励/重连/踢人/心跳/退出");

  // ================= Batch B：赛季悟道推演 =================
  const ddKeyB = "u_" + (978000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const accDD2 = makePlainAccount(ddKeyB, 1, "推演乙");
  r = accA.call("CSSeasonDaoDeductionInfoReq", {});
  let ddInfo = first(r);
  assert(Number(ddInfo.Vwid) === 1 && Number(ddInfo.BookStartTimeSec) < Number(ddInfo.BookEndTimeSec) && Array.isArray(ddInfo.Infos), "dao deduction info has window and list");
  r = accA.call("CSSeasonDaoDeductionCheckPositionReq", { Position: { X: 120, Y: 80 } });
  assert(Number(first(r).Position.X) === 120 && Number(first(r).Position.Y) === 80, "dao deduction check position valid");
  r = accA.call("CSSeasonDaoDeductionCheckPositionReq", { Position: { X: -5, Y: 99999 } });
  assert(Number(first(r).Position.X) === 0 && Number(first(r).Position.Y) === 0, "dao deduction check position invalid clamped/rejected");
  const ddNowSec = Math.floor(Date.now() / 1000);
  r = accA.call("CSSeasonDaoDeductionBookReq", { DaoId: 1, StartTimeSec: ddNowSec, Position: { X: 120, Y: 80 } });
  let ddBookInfo = first(r).Info;
  assert(ddBookInfo && Number(ddBookInfo.VenueNodeId) > 0 && Number(ddBookInfo.DaoId) === 1 && Number(ddBookInfo.HostInfo.RoleId) === userId, "dao deduction book creates node");
  assert(find(r, "SCSeasonDaoDeductionChangedNtf") !== undefined, "dao deduction book pushes changed ntf");
  const ddNodeId = Number(ddBookInfo.VenueNodeId);
  r = accA.call("CSSeasonDaoDeductionBookReq", { DaoId: 2, StartTimeSec: ddNowSec, Position: { X: 88, Y: 66 } });
  assert(first(r).Info && Number(first(r).Info.VenueNodeId) === ddNodeId, "dao deduction same host idempotently returns existing node");
  r = accDD2.call("CSSeasonDaoDeductionBookReq", { DaoId: 1, StartTimeSec: ddNowSec, Position: { X: 120, Y: 80 } });
  assert(!first(r).Info || !Number(first(r).Info.VenueNodeId), "dao deduction overlapping position rejected");
  r = accA.call("CSSeasonDaoDeductionBookReq", { DaoId: 99, StartTimeSec: ddNowSec, Position: { X: 10, Y: 10 } });
  assert(!first(r).Info || !Number(first(r).Info.VenueNodeId), "dao deduction invalid DaoId rejected");
  const ddItemsBefore = Number(accA.state().items["2"] || 0);
  r = accA.call("CSSeasonDaoDeductionEnlightenReq", { VenueNodeId: ddNodeId });
  ddBookInfo = first(r).Info;
  assert(ddBookInfo && Number(ddBookInfo.TotalCompletedCount) === 1, "dao deduction enlighten increments completed count");
  assert(find(r, "SCSeasonDaoDeductionRewardNtf") !== undefined && find(r, "SCItemListResp") !== undefined, "dao deduction enlighten grants reward and pushes bag");
  assert(Number(accA.state().items["2"] || 0) > ddItemsBefore, "dao deduction reward items credited");
  r = accA.call("CSSeasonDaoDeductionEnlightenReq", { VenueNodeId: ddNodeId });
  assert(Number(first(r).Info.TotalCompletedCount) === 1 && !find(r, "SCSeasonDaoDeductionRewardNtf"), "dao deduction enlighten cooldown dedupe");
  r = accA.call("CSSeasonDaoDeductionPlatformInfoReq", { NodeId: ddNodeId });
  assert(first(r).Members.length === 1 && Number(first(r).Members[0].RoleInfo.RoleId) === userId && first(r).Members[0].IsMeditating === true, "dao deduction platform info returns members");
  r = accA.call("CSSeasonDaoDeductionInfoReq", {});
  ddInfo = first(r);
  assert((ddInfo.Infos || []).some(function (n) { return Number(n.VenueNodeId) === ddNodeId; }), "dao deduction info lists booked node");
  assert(Number(ddInfo.MyCompletedCounts[String(ddNodeId)]) === 1, "dao deduction info returns personal completed count");
  r = accA.call("CSSeasonDaoDeductionCancelReq", { VenueNodeId: ddNodeId });
  assert(first(r).Info && Number(first(r).Info.VenueNodeId) === ddNodeId && find(r, "SCSeasonDaoDeductionChangedNtf") !== undefined, "dao deduction cancel returns info and changed ntf");
  r = accA.call("CSSeasonDaoDeductionCancelReq", { VenueNodeId: ddNodeId });
  assert(!first(r).Info || !Number(first(r).Info.VenueNodeId), "dao deduction cancel nonexistent node returns empty");
  r = accA.call("CSSeasonDaoDeductionInfoReq", {});
  assert(!(first(r).Infos || []).some(function (n) { return Number(n.VenueNodeId) === ddNodeId; }), "dao deduction cancelled node removed from info");
  log("赛季悟道推演：信息/坐标校验/预约/顿悟奖励与冷却/平台成员/取消");

  // ================= Batch B：魔灾核心协议 =================
  const mzNoGuildKey = "u_" + (979000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const accMZNoGuild = makePlainAccount(mzNoGuildKey, 1, "无盟魔修");
  const mzMemberKey = "u_" + (980000000 + Math.floor(Math.random() * 1000000)) + "_s_1";
  const accMZMember = makePlainAccount(mzMemberKey, 1, "魔灾成员");
  r = accGuildLead.call("CSGvgMoZaiInfoReq", {});
  assert(Number(first(r).Id) > 0 && Number(first(r).StartTime) > 0, "mozai info id/start time");
  r = accGuildLead.call("CSGvgMoZaiRoleSelfInfoQueryReq", {});
  assert(first(r).CurHardLevel >= 1 && Array.isArray(first(r).GainedRewardIds) && Array.isArray(first(r).CleanedSeqIds), "mozai self info initial");
  r = accGuildLead.call("CSGvgMoZaiNestChooseLevelReq", { Level: 1 });
  assert(find(r, "SCGvgMoZaiRoleSelfInfoNtf") && Number(find(r, "SCGvgMoZaiRoleSelfInfoNtf").obj.CurHardLevel) === 1, "mozai choose level 1 succeeds");
  r = accGuildLead.call("CSGvgMoZaiNestChooseLevelReq", { Level: 2 });
  assert(find(r, "SCError") !== undefined && Number(find(r, "SCGvgMoZaiRoleSelfInfoNtf").obj.CurHardLevel) === 1, "mozai lock chosen level cannot change");
  r = accGuildLead.call("CSGvgMoZaiNestTryRefreshReq", { MonsterSeqId: 1 });
  assert(Number(first(r).PosX) > 0 && Number(first(r).PosY) > 0, "mozai nest try refresh returns position");
  r = accGuildLead.call("CSGvgMoZaiNestTryRefreshReq", { MonsterSeqId: 9999 });
  assert(Number(first(r).PosX) === 0 && Number(first(r).PosY) === 0, "mozai invalid monster seq rejected");
  r = accGuildLead.call("CSGvgMoZaiNestClaimRewardReq", { RewardId: 1 });
  assert(Number(first(r).RewardId) === 1 && find(r, "SCItemListResp") !== undefined, "mozai nest claim reward 1 succeeds");
  assert(first(r).PassedLevel >= 1 || Number(accGuildLead.state().cross.mozai.passedLevel) >= 1, "mozai nest claim advances personal passed level");
  r = accGuildLead.call("CSGvgMoZaiNestClaimRewardReq", { RewardId: 1 });
  assert(Number(first(r).RewardId) === 0 && !find(r, "SCItemListResp"), "mozai duplicate nest reward rejected");
  r = accGuildLead.call("CSGvgMoZaiNestClaimRewardReq", { RewardId: 9999 });
  assert(Number(first(r).RewardId) === 0 && !find(r, "SCItemListResp"), "mozai invalid nest reward rejected");
  r = accGuildLead.call("CSGvgMoZaiBossPreConditionInfoQueryReq", {});
  const mzFinishMap = first(r).RoleFinishInfoMap || {};
  assert(mzFinishMap["1"] && mzFinishMap["1"].RoleInfoList.some(function (x) { return Number(x.RoleInfo.RoleId) === accGuildLead.roleId; }), "mozai boss precondition query lists role finish");
  r = accGuildLead.call("CSGvgMoZaiGuildInfoQueryReq", {});
  let mzGuildInfo = first(r);
  assert(Number(mzGuildInfo.FinishedNum) >= 1 && Number(mzGuildInfo.BossMatchCondRoleCount["1"]) >= 1, "mozai guild info aggregates member finish");
  r = accGuildLead.call("CSGvgMoZaiBossSpawnReq", { BossLevel: 1 });
  const mzSpawnPosX = Number(first(r).PosX);
  const mzSpawnPosY = Number(first(r).PosY);
  assert(mzSpawnPosX > 0 && mzSpawnPosY > 0 && find(r, "SCGvgMoZaiGuildInfoNtf") !== undefined && find(r, "SCGvgMozaiGuildLeftBloodNtf") !== undefined, "mozai boss spawn success with guild notifies");
  mzGuildInfo = find(r, "SCGvgMoZaiGuildInfoNtf").obj;
  assert(mzGuildInfo.OpenedBossLevels.indexOf(1) >= 0 && mzGuildInfo.SpawnedPosX.indexOf(mzSpawnPosX) >= 0 && Number(mzGuildInfo.HideTimeMs) > Date.now(), "mozai guild info reflects spawned boss");
  r = accGuildLead.call("CSGvgMoZaiBossSpawnReq", { BossLevel: 1 });
  const mzDupGuildInfo = find(r, "SCGvgMoZaiGuildInfoNtf") && find(r, "SCGvgMoZaiGuildInfoNtf").obj;
  assert(Number(first(r).PosX) === mzSpawnPosX && mzDupGuildInfo && mzDupGuildInfo.SpawnedPosX.length === 1, "mozai duplicate same-level boss spawn idempotent");
  r = accGuildLead.call("CSGvgMoZaiBossSpawnReq", { BossLevel: 3 });
  assert(Number(first(r).PosX) === 0 && find(r, "SCError") !== undefined, "mozai boss spawn precondition unmet rejected");
  r = accMZMember.call("CSGuildApplyJoinReq", { GuildId: migGuildId });
  r = accGuildLead.call("CSGuildHandleApplyPlayerReq", { Target: accMZMember.roleId, IsAccept: true });
  assert(accMZMember.state().guild && Number(accMZMember.state().guild.id) === migGuildId, "mozai member joined guild");
  r = accMZMember.call("CSGvgMoZaiBossSpawnReq", { BossLevel: 1 });
  assert(Number(first(r).PosX) === 0 && find(r, "SCError") !== undefined, "mozai non-manager guild member cannot spawn boss");
  r = accMZNoGuild.call("CSGvgMoZaiGuildInfoQueryReq", {});
  assert(Array.isArray(first(r).OpenedBossLevels) && first(r).OpenedBossLevels.length === 0 && Number(first(r).LeftBloodPercent) === 100, "mozai no-guild info returns empty defaults");
  r = accMZNoGuild.call("CSGvgMoZaiBossSpawnReq", { BossLevel: 1 });
  assert(Number(first(r).PosX) === 0 && find(r, "SCError") !== undefined, "mozai spawn without guild rejected");
  log("魔灾核心：信息/个人进度/选难度/刷新/领奖/仙门开启/前置条件/权限");

  // ================= Batch B：cross_handlers.loginPushes =================
  function crossRealRoleEntries() {
    const out = [];
    store.listSaveKeys().forEach(function (key) {
      const st = store.peekSave(key);
      if (!st || !st.player) return;
      const rid = Number(st.player.roleId) || 0;
      if (!rid) return;
      out.push({ key: key, state: st, roleId: rid, name: st.player.name || "", serverId: Number(st.player.serverId) || 1, combat: 1000 });
    });
    return out;
  }
  const crossTest = createCrossHandlers({
    store: store,
    config: config,
    world: world,
    addItem: function (st, id, n) { st.items[String(id)] = (Number(st.items[String(id)]) || 0) + n; },
    consumeItems: function (st, id, n) {
      const have = Number(st.items[String(id)]) || 0;
      if (have < n) return false;
      if (have - n > 0) st.items[String(id)] = have - n; else delete st.items[String(id)];
      return true;
    },
    itemListPush: function (st) {
      return { name: "SCItemListResp", obj: { RoleId: st.player.roleId, ItemList: Object.keys(st.items || {}).map(function (k) { return { ItemId: Number(k), ItemNum: Number(st.items[k]) }; }) } };
    },
    playerCombatScore: function (st) { return Math.max(1, Number(st && st.player && st.player.level) || 1); },
    realRoleEntries: crossRealRoleEntries,
    realRoleById: function (rid) { return crossRealRoleEntries().find(function (x) { return x.roleId === Number(rid); }) || null; },
    serverTotals: function () {
      const roles = crossRealRoleEntries();
      const byServer = {};
      [1, 2].forEach(function (sid) {
        const list = roles.filter(function (x) { return x.serverId === sid; }).sort(function (a, b) { return b.combat - a.combat; });
        byServer[sid] = { serverId: sid, roles: list, guilds: [], topRole: list[0] || null, topGuild: null, totalScore: list.reduce(function (a, x) { return a + x.combat; }, 0), championCount: list.length };
      });
      return { roles: roles, guilds: [], byServer: byServer };
    }
  });
  const lpFrames = crossTest.loginPushes(accA.state(), ctx);
  assert(Array.isArray(lpFrames) && lpFrames.length >= 10, "cross_handlers.loginPushes returns frames");
  const lpNames = lpFrames.map(function (f) { return f.name; });
  ["SCPeakArenaQueryGuessInfoResp", "SCGvgDouFaPeakArenaQueryRewardResp", "SCSeasonServerTransferMainInfoResp",
    "SCS2ResourceOverviewResp", "SCFinalSeasonPreActInfoResp", "SCFinalSeasonColdResistInfoResp",
    "SCSeasonDaoDeductionInfoResp", "SCFeishengInfoResp", "SCGvgMoZaiInfoResp", "SCGvgMoZaiRoleSelfInfoNtf"
  ].forEach(function (n) { assert(lpNames.indexOf(n) >= 0, "loginPushes missing " + n); });
  lpFrames.forEach(function (f) {
    const buf = proto.encodeMessage(f.name, f.obj || {});
    const back = proto.decodeMessage(f.name, buf);
    assert(back && typeof back === "object", "loginPushes frame encodes: " + f.name);
  });
  log("cross_handlers.loginPushes 推送跨服赛季/转服/巅峰赛/飞升/推演/魔灾状态");

  // ================= 覆盖审计 =================
  const targets = Object.keys(proto.byName).filter(function (n) {
    if (!n.startsWith("CS")) return false;
    return (/PeakArena|Guess/.test(n)) ||
      /SeasonServerTransfer|CSSeaonServerTransferConfirm/.test(n) ||
      /^CSS0/.test(n) ||
      /^CSS2(OccupyRes|ResourcePower|ResourceOverview|GetNearestResourceZone|NoviceExplore)/.test(n) ||
      /^CSFinalSeason/.test(n) ||
      /ThroneBoss|HdBossDefender|CapturePointGarrison|FetchGvGBubbleInfo/.test(n);
  });
  const targetsB = [
    "CSResourceZoneAttackInfoReq",
    "CSFeishengInfoReq", "CSFeishengMatchReq", "CSFeishengLeaveMatchReq1", "CSFeishengCreateRoomReq",
    "CSFeishengJoinRoomReq", "CSFeishengRoomOperateReq", "CSFeishengSelectDiscipleReq", "CSFeishengPlayCardsReq",
    "CSFeishengGetRewardReqV2", "CSFeishengExitLobbyReq", "CSPlayerFeiSheng", "CSFeishengReconnectReq1",
    "CSFeishengLobbyHeartbeatReq", "CSFeishengSendEmojiReq", "CSFeishengShareRoomReq",
    "CSSeasonDaoDeductionInfoReq", "CSSeasonDaoDeductionCheckPositionReq", "CSSeasonDaoDeductionBookReq",
    "CSSeasonDaoDeductionCancelReq", "CSSeasonDaoDeductionEnlightenReq", "CSSeasonDaoDeductionPlatformInfoReq",
    "CSGvgMoZaiInfoReq", "CSGvgMoZaiRoleSelfInfoQueryReq", "CSGvgMoZaiGuildInfoQueryReq",
    "CSGvgMoZaiNestChooseLevelReq", "CSGvgMoZaiNestTryRefreshReq", "CSGvgMoZaiNestClaimRewardReq",
    "CSGvgMoZaiBossSpawnReq", "CSGvgMoZaiBossPreConditionInfoQueryReq"
  ];
  const allTargets = Array.from(new Set(targets.concat(targetsB)));
  const missing = allTargets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const noRespMap = allTargets.filter(function (n) {
    const rn = handlers.resolveResponseName(n);
    return !rn || proto.idByName(rn) === null;
  });
  assert(noRespMap.length === 0, "target protocols without valid response mapping: " + noRespMap.join(","));
  const untested = allTargets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 巅峰赛/竞猜 + Batch B 目标协议 " + allTargets.length + " 条均显式派发、有合法回包映射且已覆盖");

  console.log("\nALL CROSS CHECKS PASSED (" + saveKey + ")");
});
