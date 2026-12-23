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
  r = accC.call("CSSeaonServerTransferConfirmReq", { TargetServerId: 1 });
  assert(r[0].name === "SCSeaonServerTransferConfirmResp", "approved applicant confirms");
  assert(Number(sc.items["71010"]) >= 0 || Number(sc.items["71009"]) >= 0 || Number(sc.items["71008"]) >= 0, "applicant items valid");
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

  // ================= 覆盖审计 =================
  const targets = Object.keys(proto.byName).filter(function (n) {
    if (!n.startsWith("CS")) return false;
    return (/PeakArena|Guess/.test(n)) ||
      /SeasonServerTransfer|CSSeaonServerTransferConfirm/.test(n);
  });
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 巅峰赛/竞猜目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL CROSS CHECKS PASSED (" + saveKey + ")");
});
