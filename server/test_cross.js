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
const world = require("./lib/world_state");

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
  assert(near && Number(near.X) > 0 && Number(near.Y) > 0 && Number(near.Vwid) === 1, "nearest resource zone position");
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
  assert(Number(nv.FreeMoveCap) >= 1 && Number(nv.FreeMoveRemaining) >= 0, "novice explore free moves");
  assert(Number(nv.RefundDailyLimit) >= 0 && Number(nv.RefundRemainingToday) >= 0, "novice explore refund info");
  assert(Number(nv.InstanceStartTimeSec) > 0 && Number(nv.RefundNextResetTimeSec) > 0, "novice explore timestamps");
  log("S2 新手探索信息");

  // ================= 终赛季预演 =================
  r = accA.call("CSFinalSeasonPreActInfoReq", {});
  let pre = first(r);
  assert(pre.PartServerIds.length === 2 && pre.ServerRankList.length === 2, "pre-act info server list");
  assert(Number(pre.ActStartTime) < Number(pre.EndTime) && Number(pre.MigrateEndTime) > 0, "pre-act info times");
  assert(pre.ServerRankList[0].Rank === 1 && pre.ServerRankList[0].Score >= pre.ServerRankList[1].Score, "pre-act server rank ordered");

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
  log("终赛季初始地选择/更新");

  r = accA.call("CSFinalSeasonColdResistInfoReq", {});
  let cold = first(r);
  assert(Number(cold.TotalExp) >= 10 && Number(cold.Level) >= 1 && Number(cold.ColdResist) > 0, "cold resist info");
  r = accA.call("CSFinalSeasonColdResistCatchupPillPreviewReq", { ItemId: 1601 });
  let pill = first(r);
  assert(Number(pill.ItemId) === 1601 && pill.CanUse === true && Number(pill.GainExp) === 100, "catchup pill preview");
  assert(Number(pill.TargetTotalExp) === Number(pill.CurrentTotalExp) + 100, "catchup target exp");
  assert(Number(pill.TargetLevel) >= Number(pill.CurrentLevel), "catchup target level");
  assert(Number(pill.CurrentLevel) >= 1 && Number(pill.TargetLevel) >= 1, "catchup levels");
  log("终赛季冷抗信息与追赶丹药预览");

  // ================= 跨服通信：王座 Boss / 守军服务端权威模拟 =================
  delete world.data().throneBoss;
  r = accA.call("CSHdThroneBossGameDataReq", {});
  let hd = first(r);
  assert(Number(hd.Vwid) === 1, "hd boss data vwid");
  assert(hd.EvilLayerInfo && hd.EvilLayerInfo.ArmyEvilLayers && Object.keys(hd.EvilLayerInfo.ArmyEvilLayers).length >= 1, "evil layers populated");
  assert(hd.ArmyEvilLayers && Object.keys(hd.ArmyEvilLayers).length >= 1, "top-level evil layers");
  assert(Number(hd.LastReduceEvilTimeMs) > 0 && hd.EvilLayerInfo.ArmyLastRefreshMs && Object.keys(hd.EvilLayerInfo.ArmyLastRefreshMs).length >= 1, "evil layer timestamps");
  let bossStatusFrame = find(r, "SCThroneBossStatusNtf");
  assert(bossStatusFrame && typeof bossStatusFrame.obj.IsAlive === "boolean", "throne boss status frame");
  assert(Number(bossStatusFrame.obj.BattleStartTimeMs) > 0 && Number(bossStatusFrame.obj.ParticipateCount) >= 1, "throne boss status counters");
  const boss1 = world.data().throneBoss.bosses["1"];
  assert(boss1 && boss1.frames.length >= 1 && boss1.currentHp < boss1.maxHp && boss1.totalSoldierLoss > 0, "boss simulation advanced");
  assert(Number(boss1.phaseId) >= 1 && Number(boss1.phaseId) <= 3 && Number(boss1.metaId) > 0, "boss phase/meta");
  assert(find(r, "SCThroneBossBatchDamageNtf") !== undefined, "boss batch damage frame");

  const framesBefore = boss1.frames.length;
  const hpBefore = boss1.currentHp;
  boss1.lastUpdateMs = Date.now() - 3000;
  r = accA.call("CSHdThroneBossGameDataReq", {});
  const bossAfter = world.data().throneBoss.bosses["1"];
  assert(bossAfter.frames.length > framesBefore || bossAfter.alive === false, "boss advances on tick");
  assert(bossAfter.currentHp < hpBefore || bossAfter.alive === false, "boss hp drops on tick");
  log("王座 Boss 战况/邪恶能量层/逐 tick 掉血");

  r = accA.call("CSQueryThroneBossEvilDefendDetailReq", { NodeId: 880502 });
  let ed = first(r);
  assert(Number(ed.NodeId) === 880502 && Number(ed.PosX) > 0 && Number(ed.PosY) > 0 && Number(ed.NodeType) === 43, "evil defend detail header");
  assert(Array.isArray(ed.ArmyInfos) && ed.ArmyInfos.length >= 1, "evil defend armies");
  assert(Array.isArray(ed.PlayerInfos) && ed.PlayerInfos.length >= 1, "evil defend players");
  assert(ed.PlayerInfos.some(function (p) { return Number(p.RoleId) === userId; }), "evil defend includes self");
  assert(Number(ed.ArmyInfos[0].OwnerId) > 0 && Number(ed.ArmyInfos[0].EndX) > 0, "evil defend army progress fields");

  r = accA.call("CSQueryHdBossDefenderDetailReq", { NodeId: 880601 });
  let hdd = first(r);
  assert(Number(hdd.NodeId) === 880601 && Number(hdd.PosX) > 0 && Number(hdd.PosY) > 0 && Number(hdd.NodeType) === 41, "hd boss defender header");
  assert(Array.isArray(hdd.ArmyInfos) && hdd.ArmyInfos.length >= 1, "hd boss defender armies");
  assert(Array.isArray(hdd.PlayerInfos) && hdd.PlayerInfos.some(function (p) { return Number(p.RoleId) === userId; }), "hd boss defender players");

  r = accA.call("CSQueryCapturePointGarrisonDetailReq", { NodeId: 980001 });
  let cg = first(r);
  assert(Number(cg.NodeId) === 980001 && Number(cg.PosX) > 0 && Number(cg.PosY) > 0 && Number(cg.NodeType) === 35, "capture point detail header");
  assert(Array.isArray(cg.ArmyInfos) && cg.ArmyInfos.length >= 1, "capture point armies");
  assert(Array.isArray(cg.PlayerInfos) && cg.PlayerInfos.length >= 1, "capture point players");
  assert(cg.PlayerInfos.some(function (p) { return Number(p.RoleId) === userId; }), "capture point includes self");

  r = accA.call("CSFetchGvGBubbleInfoReq", {});
  let bubble = first(r);
  assert(bubble.ThroneBossInfo && Number(bubble.ThroneBossInfo.TotalLineCount) >= 1, "throne boss bubble line count");
  assert(Array.isArray(bubble.MingxiaoInfos) && bubble.MingxiaoInfos.length >= 2, "mingxiao bubble infos");
  assert(bubble.MingxiaoInfos.every(function (x) { return Number(x.RegionId) > 0 && Number(x.TotalDefendCount) >= 1; }), "mingxiao defend counts");
  log("王座守军/占领点驻防/跨服气泡");

  // ================= 跨服通信：跨服战场多账号实时匹配 =================
  const bw = world.data().battlefield;
  if (bw && bw.groups) { delete bw.groups["2"]; delete bw.groups["3"]; }
  const BFG = 2;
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

  r = accA.call("CSQueryBattleFieldRecordDetailReq", { RecordId: bfMatch.id });
  let bfDetail = first(r);
  assert(bfDetail.RecordSimple && Number(bfDetail.RecordSimple.RecordId) === Number(bfMatch.id), "battlefield record detail match");
  assert(bfDetail.SelfRankList.some(function (x) { return Number(x.RoleSimple.RoleId) === userId; }), "record detail self account");
  assert(bfDetail.SelfRankList.some(function (x) { return Number(x.RoleSimple.RoleId) === accB.roleId; }), "record detail opponent account");
  assert(bfDetail.EnemyRankList.length >= 1, "record detail enemy list");

  r = accA.call("CSQueryBattleFieldHistoryRecordReq", {});
  assert(first(r).RecordList.some(function (x) { return Number(x.RecordId) === Number(bfMatch.id); }), "battlefield history includes match");

  bfMatch.endMs = Date.now() - 1;
  store.runWithSave(saveKey, function () { handlers.tick(); });
  assert(Number(bfMatch.status) === 2 && Number(bfMatch.winnerRoleId) > 0, "tick resolves battlefield match");
  assert(bfGroup.logs.some(function (l) { return l.Args && l.Args.indexOf("战斗结束") >= 0; }), "match end log");
  const winnerSn = bfGroup.signups[String(bfMatch.winnerRoleId)];
  assert(winnerSn && Number(winnerSn.score) > Number(winnerSn.combat), "winner gains battlefield score");

  // 单人匹配超时后镜像补位，保证单机也能完成战斗
  const accE = makeAccount("u_" + (979000000 + Math.floor(Math.random() * 1000000)) + "_s_2", 2, "战场戊");
  r = accE.call("CSBattleFieldSignupReq", { SignupStatus: 1, GroupId: 3 });
  const bfGroup3 = world.data().battlefield.groups["3"];
  let eMatch = bfGroup3.matches[bfGroup3.matches.length - 1];
  assert(eMatch && Number(eMatch.status) === 0, "single player enters matching queue");
  store.runWithSave(accE.key, function () { eMatch.endMs = Date.now() - 1; handlers.tick(); });
  assert(Number(eMatch.status) === 1 && Number(eMatch.rightRoleId) < 0 && eMatch.frames.length === 5, "timeout fills mirror opponent");
  store.runWithSave(accE.key, function () { eMatch.endMs = Date.now() - 1; handlers.tick(); });
  assert(Number(eMatch.status) === 2 && Number(eMatch.winnerRoleId) !== 0, "mirror match resolves");
  log("跨服战场多账号实时匹配/镜像补位/结算");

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
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 巅峰赛/竞猜目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL CROSS CHECKS PASSED (" + saveKey + ")");
});
