"use strict";
/*
 * World / alliance / cross-server systems regression test:
 *  - GVG tasks & dig rewards
 *  - guild rallies (create / join / speed-up / detail / cancel)
 *  - role-city assist (reinforce / garrison), guild help
 *  - cross-server throne (match info / rank / battle summary / king office / rewards)
 *  - season (group / dao hall / laws / S2 exchange / season team)
 *
 * Usage: node test_world.js   (server must be running on 127.0.0.1:5300)
 */

const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");

const HOST = process.env.ZH_HOST || "127.0.0.1";
const PORT = Number(process.env.ZH_PORT || 5300);
const URL = "ws://" + HOST + ":" + PORT + "/ws";
const API_BASE = "http://" + HOST + ":" + PORT;

function secretHash(e, t) {
  var i = 8e6,
    n = ((e << 12 >>> 0) - t >>> 0 << 6 >>> 0) - e >>> 0,
    a = ((t << 10 >>> 0) - e >>> 0 << 4 >>> 0) - t >>> 0;
  return ((n %= i) * (a %= i) & 4294967295) >>> 0;
}
function encodeClientFrame(msgId, cSerialId, payload) {
  const body = Buffer.from(payload);
  framing.xorCoding(msgId + cSerialId, body);
  const out = Buffer.alloc(10 + body.length);
  out[0] = (msgId >>> 8) & 255; out[1] = msgId & 255;
  out[2] = (cSerialId >>> 24) & 255; out[3] = (cSerialId >>> 16) & 255;
  out[4] = (cSerialId >>> 8) & 255; out[5] = cSerialId & 255;
  const h = secretHash(msgId, cSerialId);
  out[6] = (h >>> 24) & 255; out[7] = (h >>> 16) & 255; out[8] = (h >>> 8) & 255; out[9] = h & 255;
  body.copy(out, 10);
  return out;
}
function decodeServerFrame(buf) {
  const msgId = ((buf[0] << 8) | buf[1]) >>> 0;
  const cSerialId = (((buf[2] << 24) | (buf[3] << 16) | (buf[4] << 8) | buf[5]) >>> 0);
  const body = Buffer.from(buf.subarray(11));
  framing.xorCoding(msgId + cSerialId, body);
  return { msgId, cSerialId, name: proto.nameById(msgId), body };
}
async function api(path, opts) {
  const resp = await fetch(API_BASE + path, {
    method: (opts && opts.method) || "GET",
    headers: Object.assign({ "Content-Type": "application/json" }, (opts && opts.headers) || {}),
    body: opts && opts.body ? JSON.stringify(opts.body) : undefined
  });
  const text = await resp.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { raw: text }; }
  return { status: resp.status, data: data };
}
function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAILED: " + msg); }
function log(msg) { console.log("  [ok] " + msg); }
function num(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "object" && typeof v.toNumber === "function") return v.toNumber();
  return Number(v);
}

class Account {
  constructor(label, serverId) { this.label = label; this.serverId = serverId || 1; this.received = []; this.waiters = []; this.serial = 0; this.sendMarks = new Map(); }
  async registerAndLogin(prefix) {
    const username = prefix + "_" + Date.now().toString(36) + Math.floor(Math.random() * 1000);
    const reg = await api("/api/auth/register", { method: "POST", body: { username, password: "test1234", nickname: prefix } });
    assert(reg.status === 200 && reg.data.ok && reg.data.token, "register failed " + this.label);
    this.token = reg.data.token;
    this.userId = Number(reg.data.userId);
    this.gs = await new Promise(function (resolve, reject) {
      const s = new WebSocket(URL);
      const timer = setTimeout(function () { reject(new Error("ws timeout")); }, 5000);
      s.on("open", function () { clearTimeout(timer); resolve(s); });
      s.on("error", function (e) { clearTimeout(timer); reject(e); });
    });
    const self = this;
    this.gs.on("message", function (data) {
      const f = decodeServerFrame(data);
      f.obj = null;
      try { f.obj = proto.decodeMessage(f.name, f.body); } catch (e) { f.decodeError = e.message; }
      self.received.push(f);
      const pending = self.waiters; self.waiters = [];
      pending.forEach(function (w) { w(); });
    });
    await this.call("CSServerListLS", { UserId: this.userId, UserName: username, Token: this.token, ClientTS: Date.now() }, "SCServerListResp");
    const cid = this.send("CSLogin", { ServerId: this.serverId, UserId: this.userId, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows" });
    const lr = await this.waitFor(function (f) { return f.cSerialId === cid && f.name === "SCLoginResp"; }, 8000, "SCLoginResp");
    await this.waitFor(function (f) { return f.cSerialId === 0 && f.name === "SCLoginComplete"; }, 8000, "SCLoginComplete");
    this.roleId = Number(lr.obj.RoleId);
    return this;
  }
  send(name, obj) {
    const id = proto.idByName(name);
    if (id === null || id === undefined) throw new Error("unknown req " + name);
    this.serial += 1;
    const cid = this.serial;
    this.sendMarks.set(cid, this.received.length);
    this.gs.send(encodeClientFrame(id, cid, proto.encodeMessage(name, obj || {})), { binary: true });
    return cid;
  }
  waitFor(predicate, timeoutMs, label) {
    const self = this;
    return new Promise(function (resolve, reject) {
      const start = Date.now();
      function check() {
        const hit = self.received.find(predicate);
        if (hit) return resolve(hit);
        if (Date.now() - start > (timeoutMs || 5000)) return reject(new Error(self.label + " timeout waiting for " + (label || "frame")));
        setTimeout(check, 40);
      }
      check();
    });
  }
  async call(reqName, body, respName, timeoutMs) {
    const cid = this.send(reqName, body || {});
    const f = await this.waitFor(function (x) { return x.cSerialId === cid && x.name === respName; }, timeoutMs || 5000, respName);
    if (f.decodeError) throw new Error(respName + " decode error: " + f.decodeError);
    f.cid = cid;
    return f;
  }
  async pushed(cid, name, timeoutMs) {
    const self = this;
    const mark = this.sendMarks.has(cid) ? this.sendMarks.get(cid) : 0;
    return this.waitFor(function (f) {
      return self.received.indexOf(f) >= mark && f.cSerialId === 0 && f.name === name;
    }, timeoutMs || 7000, name);
  }
  close() { try { this.gs.close(); } catch (e) {} }
}

let ensuredGuildId = 0;
async function main() {
  const A = await new Account("A", 1).registerAndLogin("worldA");
  const B = await new Account("B", 1).registerAndLogin("worldB");
  const C = await new Account("C", 2).registerAndLogin("worldC");
  log("logged in A=" + A.roleId + "(s1) B=" + B.roleId + "(s1) C=" + C.roleId + "(s2)");

  // ---- GVG tasks ----
  const tl = await A.call("CSGvgTaskList", { GvgTaskModule: 0 }, "SCGvgTaskList");
  assert((tl.obj.Tasks || []).length >= 5, "gvg task list empty");
  const readyTasks = (tl.obj.Tasks || []).filter(function (t) { return Number(t.Status) === 1; });
  assert(readyTasks.length >= 1, "gvg task list has no claimable task");
  const taskId = Number(readyTasks[0].PersistId);
  const take = await A.call("CSGvgTaskTakeAward", { TaskModule: 0, TaskPersistIds: [taskId] }, "SCGvgTaskTakeAward");
  assert((take.obj.RewardList || []).length > 0, "gvg task claim gave no reward");
  const taskAfter = (take.obj.Tasks || []).find(function (t) { return Number(t.PersistId) === taskId; });
  assert(taskAfter && Number(taskAfter.Status) === 2, "gvg task not marked received");
  const takeAgain = await A.call("CSGvgTaskTakeAward", { TaskModule: 0, TaskPersistIds: [taskId] }, "SCGvgTaskTakeAward");
  assert((takeAgain.obj.RewardList || []).length === 0, "gvg task reward claimed twice");
  log("gvg tasks ok (" + tl.obj.Tasks.length + " tasks, claimed " + taskId + ")");

  // ---- GVG dig ----
  const digValid = await A.call("CSGvgQueryDigValidReq", { Vwid: 1 }, "SCGvgQueryDigValidResp");
  assert((digValid.obj.InfoList || []).length >= 3, "dig nodes missing");
  const digNodeId = Number(digValid.obj.InfoList[0].NodeId);
  const digInfo = await A.call("CSGvgQueryDigRewardInfoReq", { Vwid: 1, DigNodeId: digNodeId }, "SCGvgQueryDigRewardInfoResp");
  assert((digInfo.obj.RewardItems || []).length > 0, "dig reward info empty");
  const digGain = await A.call("CSGvgDigGainRewardReq", { Vwid: 1, DigNodeId: digNodeId }, "SCGvgDigGainRewardResp");
  assert(Number(digGain.obj.Result) === 0 && (digGain.obj.RewardItems || []).length > 0, "dig gain failed");
  const digGain2 = await A.call("CSGvgDigGainRewardReq", { Vwid: 1, DigNodeId: digNodeId }, "SCGvgDigGainRewardResp");
  assert(Number(digGain2.obj.Result) !== 0, "dig reward claimed twice");
  log("gvg dig ok (node " + digNodeId + " claimed once)");

  // ---- Rallies ----
  const cidEnterA = A.send("CSEnterMapReq", { X: 15, Y: 15 });
  const enterMarkA = A.sendMarks.get(cidEnterA) || 0;
  await A.waitFor(function (f) {
    return A.received.indexOf(f) >= enterMarkA && f.cSerialId === 0 && f.name === "SCNotifySceneMessages";
  }, 8000, "A scene messages");
  const sceneA = A.received.find(function (f) {
    return A.received.indexOf(f) >= enterMarkA && f.cSerialId === 0 && f.name === "SCNotifySceneMessages";
  });
  const nodeUpd = (sceneA.obj.messages || []).map(function (m) { return m.SCMapNodeUpdate; }).filter(Boolean)[0];
  assert(nodeUpd, "no world node pushed to A");
  const nx = Number(nodeUpd.X);
  const ny = Number(nodeUpd.Y);
  const rallyResp = await A.call("CSArmyGoToBattleReq", {
    FormationType: 40001, SoldierCnt: 100, TargetX: nx, TargetY: ny, ArmyType: 1,
    RallyParams: { WaitingTimeMinute: 5, LeaderArmyId: 0 }
  }, "SCArmyGoToBattleResp");
  assert((rallyResp.obj.ArmyInfoList || []).length === 1 && num(rallyResp.obj.RallyTypeId) > 0, "rally creation failed");
  const rallyArmyId = num(rallyResp.obj.ArmyInfoList[0].SlgArmyId);
  const rallies = await A.call("CSQueryGuildRallyInfosReq", {}, "SCQueryGuildRallyInfosResp");
  assert((rallies.obj.RallySimpleInfos || []).some(function (r) { return Number(r.JoinedRoleList && r.JoinedRoleList[0]) === A.roleId; }), "rally not listed for leader");
  const search = await A.call("CSMapNewRallySearch", {}, "SCMapNewRallySearch");
  assert(num(search.obj.NodeId) === rallyArmyId, "rally search did not find new rally");
  // B joins the rally (no need to load B's map nodes; rally record carries target).
  const joinResp = await B.call("CSArmyGoToBattleReq", {
    FormationType: 40001, SoldierCnt: 100, TargetX: nx, TargetY: ny, ArmyType: 1,
    RallyParams: { WaitingTimeMinute: 5, LeaderArmyId: rallyArmyId }
  }, "SCArmyGoToBattleResp");
  assert((joinResp.obj.ArmyInfoList || []).length === 1, "rally join failed");
  const bArmyId = num(joinResp.obj.ArmyInfoList[0].SlgArmyId);
  const detail = await A.call("CSQueryGuildRallyDetailReq", { ArmyId: rallyArmyId, Vwid: 1 }, "SCQueryGuildRallyDetailResp");
  assert((detail.obj.RallyInfo.ArmyInfos || []).length === 2, "rally detail should list both armies");
  const speed = await B.call("CSSlgRallyHelpSpeedUpReq", { LeaderArmyId: rallyArmyId, SpeedUpArmyId: bArmyId, UseItemId: 0, Vwid: 1, BattleFieldType: 0 }, "SCSlgRallyHelpSpeedUpResp");
  assert(speed.obj.SpeedChangedArmyInfo, "rally speedup missing progress");
  const batch = await A.call("CSBatchQueryGuildRallyDetailReq", { StartIdx: 0, ArmyIds: [rallyArmyId], VwidList: [1] }, "SCBatchQueryGuildRallyDetailResp");
  assert((batch.obj.RallyInfos || []).length === 1, "batch rally detail failed");
  const cancel = await A.call("CSSlgRallyForceCancelReq", { CancelArmyId: rallyArmyId, Vwid: 1, BattleFieldType: 0 }, "SCSlgRallyForceCancelResp");
  assert(num(cancel.obj.CancelArmyId) === rallyArmyId, "rally cancel failed");
  const ralliesAfter = await A.call("CSQueryGuildRallyInfosReq", {}, "SCQueryGuildRallyInfosResp");
  assert((ralliesAfter.obj.RallySimpleInfos || []).length === 0, "rally still listed after cancel");
  log("rally ok (create/join/detail/speedup/cancel)");

  // ---- Role city assist (reinforce / garrison) ----
  const assistResp = await B.call("CSArmyGoToBattleReq", { FormationType: 40001, SoldierCnt: 50, ArmyType: 1, RoleId: A.roleId, BattleFieldType: 0 }, "SCArmyGoToBattleResp");
  assert((assistResp.obj.ArmyInfoList || []).length === 1, "assist march failed");
  const assistId = num(assistResp.obj.ArmyInfoList[0].SlgArmyId);
  const assistList = await A.call("CSQueryRoleCityAssistInfoReq", { RoleId: A.roleId }, "SCQueryRoleCityAssistInfoResp");
  assert((assistList.obj.AssistArmyInfos || []).some(function (a) { return num(a.Id) === assistId && num(a.OwnerId) === B.roleId; }), "assist army missing on target city");
  const soldiers = await B.call("CSSlgQueryRoleCitySoldiersReq", { RoleId: A.roleId }, "SCSlgQueryRoleCitySoldiersResp");
  assert(num(soldiers.obj.Amount) > 0, "city soldiers query empty");
  await A.call("CSSlgRoleCityAssistKickReq", { KickArmyId: assistId, BattleFieldType: 0 }, "SCSlgRoleCityAssistKickResp");
  const assistAfter = await A.call("CSQueryRoleCityAssistInfoReq", { RoleId: A.roleId }, "SCQueryRoleCityAssistInfoResp");
  assert((assistAfter.obj.AssistArmyInfos || []).length === 0, "assist army not kicked");
  log("city assist ok (reinforce -> query -> kick)");

  // ---- Guild help ----
  await A.call("CSGuildAddMutualAidBuildingReq", { BuidlingId: 1001 }, "SCGuildAddMutualAidBuildingResp");
  const bList = await A.call("CSGuildGetMutualAidBuildingListReq", {}, "SCGuildGetMutualAidBuildingListResp");
  assert(bList.obj && Number(bList.obj.TodayRewardedCount) === 0, "mutual aid building list initial rewarded count should be 0");
  const help = await B.call("CSGuildHelpOtherReduceTimeReq", {}, "SCGuildHelpOtherReduceTimeResp");
  assert(num(help.obj.TodayRewardedCount) >= 1, "help rewarded count missing");
  log("guild help ok");

  // ---- Cross-server throne ----
  const tinfo = await A.call("CSSlgQueryThroneInfo", {}, "SCSlgQueryThroneInfo");
  assert(Number(tinfo.obj.ThroneStatusInfo.EndSec) > Number(tinfo.obj.ThroneStatusInfo.StartSec), "throne status window invalid");
  assert((tinfo.obj.CrossMatchInfo.RoundInfoList || []).length >= 1, "throne match info empty");
  const match = await A.call("CSCrossThroneMatchInfoReq", {}, "SCCrossThroneMatchInfoResp");
  assert(match.obj.TournamentServerInfo && match.obj.TournamentServerInfo["1"] && match.obj.TournamentServerInfo["2"], "throne server info missing");
  const units = await A.call("CSCrossThroneServerUnitInfo", { serverList: [1, 2] }, "SCCrossThroneServerUnitInfo");
  assert(units.obj.TournamentServerInfo && units.obj.TournamentServerInfo["2"], "server unit info missing");
  const node = await A.call("CSSlgQueryThroneNodeInfo", {}, "SCSlgQueryThroneNodeInfo");
  assert(node.obj.ThroneNodeInfo && num(node.obj.ThroneNodeInfo.Vwid) >= 1, "throne node info missing");
  const rank = await A.call("CSSlgCrossThroneScoreRankListReq", { Vwid: 1 }, "SCSlgCrossThroneScoreRankListResp");
  assert((rank.obj.RankList || []).length >= 2 && rank.obj.SelfRank, "cross throne rank missing");
  const summary = await A.call("CSSlgCrossThroneQueryBattleSummaryInfo", { Vwid: 1 }, "SCSlgCrossThroneQueryBattleSummaryInfo");
  assert(summary.obj.ThroneStatusInfo && summary.obj.DefenderServerUnitInfo && summary.obj.InvadeServerUnitInfo, "battle summary missing");
  const week = await A.call("CSCrossThroneWeekBattleReq", {}, "SCCrossThroneWeekBattleResp");
  assert(week.obj.LeftInfo && week.obj.RightInfo, "week battle info missing");
  const weekRank = await A.call("CSCrossThroneWeekBattleRankReq", {}, "SCCrossThroneWeekBattleRankResp");
  assert((weekRank.obj.PersonalRankList || []).length >= 2, "week battle rank empty");
  log("cross throne query ok (match/summary/rank/week)");

  // King office workflow: B applies, A approves, B gets office + king reward.
  await B.call("CSSlgThroneKingApplyOfficeId", { OfficeId: 10001 }, "SCSlgThroneKingApplyOfficeId");
  const applies = await A.call("CSSlgThroneKingQueryApplyList", { OfficeId: 10001 }, "SCSlgThroneKingQueryApplyList");
  assert((applies.obj.InfoList || []).some(function (c) { return num(c.RoleInfo.RoleId) === B.roleId; }), "office apply missing");
  const approveCid = A.send("CSSlgThroneKingApproveApply", { RoleId: B.roleId, OfficeId: 10001 });
  const approve = await A.waitFor(function (f) { return f.cSerialId === approveCid && f.name === "SCSlgThroneKingApproveApply"; }, 5000, "approve");
  const officeNtf = await B.waitFor(function (f) { return f.name === "SCSelfObtainThroneOfficeNtf" && Number(f.obj.OfficeId) === 10001; }, 5000, "office ntf");
  assert(officeNtf, "approved role did not get office ntf");
  const manager = await A.call("CSSlgThroneKingSetNotice", { Content: "仙门同心" }, "SCSlgThroneKingSetNotice");
  const mgrInfo = await A.call("CSSlgQueryThroneKingManagerInfo", { Vwid: 1 }, "SCSlgQueryThroneKingManagerInfo");
  assert(mgrInfo.obj.KingNotice === "仙门同心", "king notice not saved");
  assert(mgrInfo.obj.CurInfoMap && mgrInfo.obj.CurInfoMap["10001"], "office not listed in manager info");
  const kingReward = await A.call("CSSlgThroneKingTakeKingReward", {}, "SCSlgThroneKingTakeKingReward");
  assert((kingReward.obj.Items || []).length > 0, "king reward not granted");
  const kingReward2 = await A.call("CSSlgThroneKingTakeKingReward", {}, "SCSlgThroneKingTakeKingReward");
  assert((kingReward2.obj.Items || []).length === 0, "king reward granted twice");
  // Server-win reward: only the winning server gets items.
  const winA = await A.call("CSSlgCrossThroneTakeServerWinReward", { Vwid: 1 }, "SCSlgCrossThroneTakeServerWinReward");
  const winC = await C.call("CSSlgCrossThroneTakeServerWinReward", { Vwid: 2 }, "SCSlgCrossThroneTakeServerWinReward");
  const gotA = (winA.obj.Items || []).length > 0;
  const gotC = (winC.obj.Items || []).length > 0;
  assert(gotA !== gotC, "server win reward should only be granted to the winning server");
  log("throne king ok (notice/office/king reward/server-win reward)");

  // ---- Season ----
  // On a completely blank temp DB there are no guilds yet, so CSSeasonTeamRankResp
  // would legitimately carry an empty GuildRankList. If the world has no guild and
  // A is not in one, bootstrap one through real protocols (recharge -> create guild)
  // after first checking the world guild list.
  const guildListBefore = await A.call("CSGetAllGuildListReq", {}, "SCGetAllGuildListResp");
  assert(Array.isArray(guildListBefore.obj.Guilds), "world guild list malformed");
  if (guildListBefore.obj.Guilds.length === 0) {
    const topup = await A.call("CSGMRecharge", { CommodityId: 1000113 }, "SCGMRecharge");
    assert(Number(topup.obj.ErrCode) === 0, "guild bootstrap recharge failed: ErrCode=" + topup.obj.ErrCode);
    const guildName = "问道" + String(Date.now() % 10000).padStart(4, "0");
    const created = await A.call("CSCreateGuildReq", { GuildName: guildName }, "SCCreateGuildResp");
    assert(Number(created.obj.Result) === 0 && Number(created.obj.NewGuildId) > 0, "guild creation on blank world failed: Result=" + created.obj.Result);
    ensuredGuildId = Number(created.obj.NewGuildId);
    const guildListAfter = await A.call("CSGetAllGuildListReq", {}, "SCGetAllGuildListResp");
    assert((guildListAfter.obj.Guilds || []).some(function (g) { return Number(g.GuildID) === ensuredGuildId; }), "created guild missing from world guild list");
  }
  const groups = await A.call("CSSeasonGroupInfoReq", {}, "SCSeasonGroupInfoResp");
  assert((groups.obj.GroupInfos || []).length === 2, "season groups missing");
  const daoInfo = await A.call("CSSeasonDaoInfoReq", {}, "SCSeasonDaoInfoResp");
  assert(daoInfo.obj.Info && (daoInfo.obj.Info.Daos || []).length >= 4, "season dao info missing");
  const sel = await A.call("CSSeasonDaoSelectReq", { DaoIds: [1, 3] }, "SCSeasonDaoSelectResp");
  assert((sel.obj.DaoIds || []).length === 2, "season dao select failed");
  const selInfo = await A.call("CSSeasonDaoSelectInfoReq", {}, "SCSeasonDaoSelectInfoResp");
  assert((selInfo.obj.DaoIds || []).map(Number).indexOf(3) >= 0, "season dao selection not persisted");
  const hallInfo = await A.call("CSSeasonDaoHallInfoReq", {}, "SCSeasonDaoHallInfoResp");
  assert(hallInfo.obj.Info && hallInfo.obj.Info.CanClaimDailyReward === true, "season hall should be claimable");
  const hallSel = await A.call("CSSeasonDaoHallSelectReq", { DaoId: 2 }, "SCSeasonDaoHallSelectResp");
  assert(Number(hallSel.obj.Info.DaoId) === 2, "season hall select failed");
  const daily = await A.call("CSSeasonDaoHallDailyRewardReq", {}, "SCSeasonDaoHallDailyRewardResp");
  assert(daily.obj.Rewards && Object.keys(daily.obj.Rewards).length > 0, "season daily reward missing");
  const daily2 = await A.call("CSSeasonDaoHallDailyRewardReq", {}, "SCSeasonDaoHallDailyRewardResp");
  assert(Object.keys(daily2.obj.Rewards || {}).length === 0, "season daily reward claimed twice");
  const lawInfo = await A.call("CSSeasonDaoLawInfoReq", {}, "SCSeasonDaoLawInfoResp");
  assert((lawInfo.obj.Laws || []).length === 3, "season laws missing");
  const useLaw = await A.call("CSSeasonDaoUseLawReq", { DaoId: 1 }, "SCSeasonDaoUseLawResp");
  assert(useLaw.obj.Law && Number(useLaw.obj.Law.DaoId) === 1, "season use law failed");
  const hist = await A.call("CSSeasonDaoUseHistoryReq", {}, "SCSeasonDaoUseHistoryResp");
  assert((hist.obj.DaoUseHistory || []).length >= 1, "season law history missing");
  const exch = await A.call("CSS2SeasonResExchangeQueryInfoReq", { TargetItemId: 6 }, "SCS2SeasonResExchangeInfoResp");
  assert((exch.obj.DataList || []).length >= 2, "S2 exchange list missing");
  const pre = await A.call("CSFinalSeasonPreActInfoReq", {}, "SCFinalSeasonPreActInfoResp");
  assert((pre.obj.PartServerIds || []).length === 2, "final season pre act info missing");
  const cold = await A.call("CSFinalSeasonColdResistInfoReq", {}, "SCFinalSeasonColdResistInfoResp");
  assert(Number(cold.obj.ColdResist) > 0, "cold resist info missing");
  // Season team
  const createTeam = await A.call("CSSeasonTeamCreateReq", { TeamName: "问道盟", Announcement: "同心问道", TeamFlag: { FlagId: 1, ColorId: 2 } }, "SCSeasonTeamCreateResp");
  assert(Number(createTeam.obj.Result) === 0, "season team create failed");
  const teamList = await A.call("CSSeasonTeamFetchListReq2", {}, "SCSeasonTeamFetchListResp2");
  assert((teamList.obj.TeamList || []).length >= 1, "season team list empty");
  const teamId = Number(teamList.obj.TeamList[0].TeamId);
  const applyJoin = await B.call("CSSeasonTeamApplyJoinReq", { TeamId: teamId }, "SCSeasonTeamApplyJoinResp");
  assert(Number(applyJoin.obj.Result) === 0, "season team apply join failed");
  const teamInfo = await B.call("CSFetchSeasonTeamInfoReq", { TeamId: teamId, Vwid: 1 }, "SCFetchSeasonTeamInfoResp");
  assert(teamInfo.obj.TeamInfo && teamInfo.obj.TeamInfo.TeamName === "问道盟", "season team info missing");
  const teamRank = await A.call("CSSeasonTeamRankReq", {}, "SCSeasonTeamRankResp");
  assert((teamRank.obj.TeamRankList || []).length >= 1 && (teamRank.obj.GuildRankList || []).length >= 1, "season team rank missing");
  assert(Number(teamRank.obj.GuildRankList[0].GuildId) > 0, "guild rank entry missing guild id");
  if (ensuredGuildId) {
    assert(teamRank.obj.SelfGuildInfo && Number(teamRank.obj.SelfGuildInfo.GuildId) === ensuredGuildId, "season team rank self guild missing created guild");
  }
  log("season ok (dao hall/laws/S2 exchange/pre-act/team)");

  console.log("\nALL WORLD / CROSS-SERVER REGRESSION CHECKS PASSED");
  A.close(); B.close(); C.close();
  setTimeout(function () { process.exit(0); }, 150);
}

main().catch(function (e) {
  console.error("\nTEST FAILED: " + (e && e.stack || e));
  process.exit(1);
});
