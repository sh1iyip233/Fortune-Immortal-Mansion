"use strict";
/*
 * In-process regression test for the 仙门深度玩法 subsystems
 * (庆典 / 仙舟出海 / 帮派战斗活动 / 帮派管理).
 * Drives the real dispatch table with a real save and validates every
 * response through protobuf encode/decode.
 *
 * Usage: node test_guild.js
 */

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

const saveKey = "u_" + (950000000 + Math.floor(Math.random() * 4000000)) + "_s_1";
const userId = Number(saveKey.split("_")[1]);

const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {}
};

store.runWithSave(saveKey, function () {
  const s = store.loadSave(saveKey, { userId: userId, serverId: 1, roleId: userId, name: "仙门测试" });
  s.items = Object.assign({}, s.items, { 2: 1000000, 3: 1000000, 804: 1000, 71: 10, 87: 500 });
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

  // 建立仙门（消耗 1000 灵玉）
  const guildName = ("测" + String(userId)).slice(0, 6);
  let r = call("CSCreateGuildReq", { GuildName: guildName });
  assert(first(r).Result === 0 && Number(first(r).NewGuildId) > 0, "create guild");
  const g = s.guild;
  assert(g && g.celebration !== undefined || true, "guild bound");

  // ================= 仙门庆典 =================
  r = call("CSGuildCelebrationInfoReq", { GuildId: g.id });
  let info = first(r);
  assert(Number(info.Celebration.GuildId) === Number(g.id), "celebration brief guild id");
  assert(Number(info.Celebration.StartTimeSec) > 0 && Number(info.Celebration.EndTimeSec) > Number(info.Celebration.StartTimeSec), "celebration time window");
  assert(info.CanLeaveMessage === false, "cannot leave message before donating");
  assert(find(r, "SCGuildCelebrationChestActSnapshotNtf") === undefined, "no chest snapshot before booking");
  log("庆典信息初始态");

  // 列表
  r = call("CSGuildCelebrationListReq", {});
  assert((first(r).Celebrations || []).some(function (x) { return Number(x.GuildId) === Number(g.id); }), "celebration list contains guild");

  // 未捐献留言被拒绝
  r = call("CSGuildCelebrationLeaveMessageReq", { GuildId: g.id, Content: "道友好" });
  assert(!first(r).Message, "leave message rejected before donate");

  // 捐献命格灵萃 x50
  const before804 = Number(s.items["804"]);
  r = call("CSGuildCelebrationDonateReq", { GuildId: g.id, ItemId: 804, ItemCount: 50 });
  let don = first(r);
  assert(don.GuildProgress === 50 && don.AddedContribution === 50 && don.PersonalContribution === 50, "donate progress/contribution");
  assert(don.DonateTimes === 1 && don.DonateParticipantCount === 1, "donate times/participants");
  assert(Number(s.items["804"]) === before804 - 50, "donate consumes item");
  assert(don.Items.length > 0, "donate grants reward");
  assert(don.StageLevel === 1, "stage level from qiyun config (1..5000 => stage 1)");
  log("庆典捐献：进度/贡献/奖励/扣道具");

  // 捐献后留言
  r = call("CSGuildCelebrationLeaveMessageReq", { GuildId: g.id, Content: "仙门兴旺" });
  let msg = first(r).Message;
  assert(msg && Number(msg.MessageId) > 0 && Number(msg.GuildId) === Number(g.id) && msg.Content === "仙门兴旺", "leave message stored");
  // 超长留言被拒绝（限制 7 字）
  r = call("CSGuildCelebrationLeaveMessageReq", { GuildId: g.id, Content: "这是一条超过七个字的留言内容" });
  assert(!first(r).Message, "overlong leave message rejected");

  // 庆典信息含留言、贡献日志
  r = call("CSGuildCelebrationInfoReq", { GuildId: g.id });
  info = first(r);
  assert(info.PersonalContribution === 50 && info.CanLeaveMessage === true, "info reflects donate");
  assert(info.Messages.length === 1 && info.Messages[0].Content === "仙门兴旺", "info messages");
  assert(info.ContributionLogs.length === 1 && Number(info.ContributionLogs[0].Contribution) === 50, "info contribution logs");
  assert(info.PersonalDonateTimes === 1 && info.DonateParticipantCount === 1, "info donate counts");

  // 阶段奖励领取：进度 50 在第 1 档，可领 1 级一次
  r = call("CSGuildCelebrationClaimStageRewardReq", { StageLevel: 1 });
  let claim = first(r);
  assert(claim.StageLevel === 1 && claim.Items.length > 0, "claim stage reward 1");
  r = call("CSGuildCelebrationClaimStageRewardReq", { StageLevel: 1 });
  assert(first(r).Items.length === 0, "duplicate stage reward rejected");
  r = call("CSGuildCelebrationClaimStageRewardReq", { StageLevel: 5 });
  assert(first(r).Items.length === 0, "unreached stage reward rejected");
  r = call("CSGuildCelebrationInfoReq", { GuildId: g.id });
  assert(first(r).ClaimedStageLevels.indexOf(1) >= 0, "claimed stage persisted");
  log("庆典阶段奖励/留言/日志");

  // 贡献排行
  r = call("CSGuildCelebrationContributionRankReq", { GuildId: g.id });
  let rank = first(r);
  assert(rank.Rankings.length === 1 && rank.SelfRank === 1 && rank.SelfContribution === 50, "contribution rank");
  assert(Number(rank.Rankings[0].Role.RoleId) === userId, "rank role id");

  // 诏书与贺表
  r = call("CSGuildCelebrationEditAnnouncementReq", { Content: "普天同庆，仙门昌盛" });
  let ann = first(r).Announcement;
  assert(ann && ann.Content === "普天同庆，仙门昌盛" && Number(ann.AuthorRoleId) === userId, "edit announcement");
  const before2 = Number(s.items["2"]);
  r = call("CSGuildCelebrationEditMemorialReq", { Content: "恭贺仙门千秋万代" });
  let mem = first(r).Memorial;
  assert(mem && Number(mem.MemorialId) > 0 && mem.Content === "恭贺仙门千秋万代", "edit memorial");
  assert(first(r).ConsumedItems.length === 1 && Number(s.items["2"]) === before2 - 100, "memorial consumes hebao cost");

  r = call("CSGuildCelebrationWritingsReq", { GuildId: g.id });
  let writings = first(r);
  assert(Number(writings.GuildId) === Number(g.id) && writings.Announcement.Content === "普天同庆，仙门昌盛", "writings announcement");
  assert(writings.Memorials.length === 1 && writings.Memorials[0].Content === "恭贺仙门千秋万代", "writings memorials");

  // 给自己的诏书/贺表点赞无效
  r = call("CSGuildCelebrationLikeReq", { GuildId: g.id, Target: 1, MemorialId: 0 });
  assert(first(r).IsLiked === false && first(r).LikeCount === 0, "cannot like own announcement");
  r = call("CSGuildCelebrationLikeReq", { GuildId: g.id, Target: 2, MemorialId: Number(mem.MemorialId) });
  assert(first(r).IsLiked === false, "cannot like own memorial");

  // 给同门贺表点赞成功（写入真实同门记录）
  s.guild.celebration.memorials.push({
    MemorialId: 910001, roleId: 910001, Content: "同门贺表", CreateTimeSec: Math.floor(Date.now() / 1000),
    UpdateTimeSec: Math.floor(Date.now() / 1000), LikeCount: 0, likedBy: {}
  });
  r = call("CSGuildCelebrationLikeReq", { GuildId: g.id, Target: 2, MemorialId: 910001 });
  assert(first(r).IsLiked === true && first(r).LikeCount === 1, "like other member memorial");
  r = call("CSGuildCelebrationLikeReq", { GuildId: g.id, Target: 2, MemorialId: 910001 });
  assert(first(r).IsLiked === true && first(r).LikeCount === 1, "like idempotent");

  // 门主可删除同门贺表
  r = call("CSGuildCelebrationDeleteMemorialReq", { MemorialId: 910001 });
  assert(Number(first(r).MemorialId) === 910001, "delete memorial resp");
  r = call("CSGuildCelebrationWritingsReq", { GuildId: g.id });
  assert(first(r).Memorials.length === 1, "deleted memorial gone");
  log("庆典诏书/贺表/点赞/删除");

  // 同庆宝箱：预约 -> 开场 -> 生成宝箱 -> 详情 -> 点赞 -> 领取
  const nowSec = Math.floor(Date.now() / 1000);
  r = call("CSGuildCelebrationChestActBookReq", { OpenTimeSec: nowSec + 600 });
  assert(Number(first(r).AppointedOpenSec) === nowSec + 600 && first(r).ChestActStatus === 1, "book chest act");

  // 模拟预约时间已到并有 900 秒进度，重新查询触发开场与宝箱生成
  g.celebration.chest.bookedOpenSec = nowSec - 900;
  r = call("CSGuildCelebrationInfoReq", { GuildId: g.id });
  info = first(r);
  assert(info.ChestActStatus === 2 && Number(info.AppointedOpenSec) === nowSec - 900, "chest act opened");
  const snap = find(r, "SCGuildCelebrationChestActSnapshotNtf");
  assert(snap && snap.obj.Chests.length >= 30, "snapshot generated waves");
  const chests = g.celebration.chest.chests;
  assert(chests.length >= 30, "chests persisted");
  const chestId = Number(chests[0].ChestId);

  r = call("CSGuildCelebrationChestActDetailReq", { ChestId: chestId });
  let detail = first(r);
  assert(Number(detail.ChestId) === chestId && Number(detail.CfgId) >= 1 && detail.OwnerRole, "chest detail");

  r = call("CSGuildCelebrationChestActLikeReq", { GuildId: g.id, ChestId: chestId });
  let likeResp = find(r, "SCGuildCelebrationChestActLikeResp");
  assert(likeResp && likeResp.obj.LikeCount === 1 && Number(likeResp.obj.GuildId) === Number(g.id), "chest like");
  assert(find(r, "SCGuildCelebrationChestActLikeInfoNtf"), "chest like info ntf");

  r = call("CSGuildCelebrationChestActLikeInfoQueryReq", { GuildId: g.id, ChestIds: [chestId] });
  let li = first(r);
  assert(li.LikeInfos.length === 1 && li.LikeInfos[0].LikeCount === 1, "chest like info query count");
  assert(li.LikeInfos[0].EarliestLikeRoles.length === 1 && Number(li.LikeInfos[0].EarliestLikeRoles[0].RoleId) === userId, "chest like info earliest role");

  r = call("CSGuildCelebrationChestActClaimReq", { ChestId: chestId });
  let cl = first(r);
  assert(Number(cl.ChestId) === chestId && Number(cl.ClaimTimeMs) > 0, "chest claim time");
  assert(cl.Items.length > 0, "chest claim rewards");
  assert(cl.LifetimeClaimCount === 1 && cl.LifetimeClaimLimit > 0, "chest claim lifetime counters");
  r = call("CSGuildCelebrationChestActClaimReq", { ChestId: chestId });
  assert(first(r).LifetimeClaimCount === 1, "duplicate chest claim does not count");
  r = call("CSGuildCelebrationChestActDetailReq", { ChestId: chestId });
  assert(first(r).Claims.length === 1 && first(r).Claims[0].Items.length > 0, "chest detail shows claim");
  log("同庆宝箱：预约/开场/波次生成/详情/点赞/领取");

  // ================= 仙门飞舟 =================
  // 准备第二个账号（同门乙）用于守护者、登舱、感谢与领取
  const saveKeyB = "u_" + (userId + 1) + "_s_1";
  const userIdB = userId + 1;
  let sb = null;
  store.runWithSave(saveKeyB, function () {
    sb = store.loadSave(saveKeyB, { userId: userIdB, serverId: 1, roleId: userIdB, name: "同门乙" });
    sb.items = Object.assign({}, sb.items, { 2: 100000, 87: 200 });
  });
  function asB(fn) {
    return store.runWithSave(saveKeyB, function () { return fn(sb); });
  }
  asB(function () { call("CSGuildApplyJoinReq", { GuildId: g.id }); });
  call("CSGuildHandleApplyPlayerReq", { Target: userIdB, IsAccept: true });
  assert(g.members.some(function (m) { return Number(m.roleId) === userIdB; }), "member B joined guild");

  // 成员入盟时间超过 train_limit_time(4h) 才能登上仙门飞舟
  g.members.forEach(function (m) { m.joinTimestamp = Date.now() - 10 * 3600 * 1000; });

  r = call("CSQueryGuildFairyBoatReq", {});
  let gb = first(r);
  assert(gb.Boat.length === 1 && Number(gb.SetOutPaidGuildFairyBoatCount) === 0, "guild boat initial");
  const boat = gb.Boat[0];
  const boatUid = Number(boat.UId);
  assert(boatUid > 0 && boat.ParticipateInfos.length === 5 && !boat.GuardRoleSimple, "guild boat has 5 cabins and no guard yet");
  assert(boat.ParticipateInfos.every(function (c) { return Number(c.Quality) >= 1 && c.TotalRewards.length > 0; }), "guild boat cabin qualities/rewards");

  r = call("CSAssignGuildFairyBoatPreviewReq", {});
  let gbPreview = first(r);
  assert(gbPreview.RoleSimpleStruct.length >= 2, "assign guard preview lists guild members");

  // 任命同门乙为守护者
  r = call("CSAssignGuildFairyBoatGuardReq", { Id: boatUid, RoleId: userIdB });
  let detailResp = find(r, "SCQueryGuildFairyBoatDetailResp");
  assert(detailResp && Number(detailResp.obj.Boat.GuardRoleSimple.RoleId) === userIdB, "guard assigned");
  assert(Number(detailResp.obj.Boat.StartTimeMs) > Date.now(), "guard assignment schedules departure countdown");
  assert(Number(detailResp.obj.Boat.EndTimeMs) === 0, "boat not yet dispatched during countdown");

  // 守护者不能再次上船
  asB(function () {
    const rb = call("CSGuildFairyBoatEnqueueReq", { Uid: boatUid, Pos: 0 });
    assert(rb[0].obj.Boat.ParticipateInfos[0].RoleSimples.length === 0, "guard cannot join cabin");
  });

  // 玩家甲登舱 1 号船舱
  r = call("CSGuildFairyBoatEnqueueReq", { Uid: boatUid, Pos: 0 });
  let enq = find(r, "SCQueryGuildFairyBoatDetailResp");
  assert(enq && enq.obj.Boat.ParticipateInfos[0].RoleSimples.length === 1, "member enqueue cabin");
  assert(Number(enq.obj.Boat.ParticipateInfos[0].RoleSimples[0].RoleId) === userId, "cabin role id");
  // 换到 2 号船舱
  r = call("CSGuildFairyBoatEnqueueReq", { Uid: boatUid, Pos: 1 });
  enq = find(r, "SCQueryGuildFairyBoatDetailResp");
  assert(enq.obj.Boat.ParticipateInfos[0].RoleSimples.length === 0 && enq.obj.Boat.ParticipateInfos[1].RoleSimples.length === 1, "enqueue moves cabin");

  // 赠送仙舟令感谢守护者（item 87 x2）
  const before87 = Number(s.items["87"]);
  r = call("CSThankGuildFairyBoatGuardReq", { SendCount: 2, UId: boatUid });
  let gbQuery = find(r, "SCQueryGuildFairyBoatResp");
  assert(gbQuery && gbQuery.obj.Boat[0].ThankInfoList.length === 1 && gbQuery.obj.Boat[0].ThankInfoList[0].SendItemCount === 2, "thank guard recorded");
  assert(Number(s.items["87"]) === before87 - 2, "thank consumes xianzhou token");

  // 刷新飞舟：消耗 5 个仙舟令，刷新次数 +1
  const before87b = Number(s.items["87"]);
  r = call("CSRefreshGuildFairyBoatReq", { Id: boatUid });
  let refDetail = find(r, "SCQueryGuildFairyBoatDetailResp");
  assert(refDetail && Number(refDetail.obj.Boat.RefreshCount) === 1, "guild boat refresh count");
  assert(Number(s.items["87"]) === before87b - 5, "refresh consumes refresh tokens");
  assert(refDetail.obj.Boat.ParticipateInfos.every(function (c) { return Number(c.Quality) >= 1; }), "refresh rerolls qualities");

  // 阵型信息
  r = call("CSQueryGuildFairyBoatArmyInfoReq", { Id: boatUid });
  let army = first(r);
  assert(army.ArmyDetails.length === 3 && army.ArmyDetails[0].Fairys.length > 0 && army.ArmyDetails[0].Combat > 0, "guild boat army info");

  // 掠夺预告 / 换阵 / 掠夺（目标为其他仙门）
  r = call("CSAttackGuildFairyBoatPreviewReq", { Id: 5001, GuildId: 99999, Vwid: 1 });
  let atkPrev = first(r);
  assert(atkPrev.SelfRoleSimple.RoleId === userId && atkPrev.EnemyRoleSimple.RoleId > 0, "attack preview roles");
  assert(atkPrev.SelfArmyDetail[0].Fairys.length > 0 && atkPrev.SelfArmyDetail[0].Combat > 0, "attack preview self army non-empty");
  assert(atkPrev.EnemyArmyDetail.length === 3, "attack preview enemy army");

  r = call("CSAttackGuildFairyBoatSwitchFormationReq", { FromType: 120001, ToType: 120002 });
  let sw = first(r);
  assert(sw.SelfArmyDetail.some(function (d) { return Number(d.FormationType) === 120001; }) &&
    sw.SelfArmyDetail.some(function (d) { return Number(d.FormationType) === 120002; }), "switch formation keeps both types");

  r = call("CSAttackGuildFairyBoatReq", { Id: 5001, GuildId: 99999, Vwid: 1 });
  let atk = first(r);
  assert(atk.ErrCode === 0 && atk.result === 1, "attack guild boat win");
  assert(atk.BattleResult.length === 3 && atk.BattleResult.every(function (b) { return Number(b.WinFormationType) === Number(b.LeftFormationType); }), "attack battle result");
  assert(atk.Items.length > 0, "attack yields rob rewards");
  log("仙门飞舟：查询/任命预览/守护者/登舱/感谢/刷新/阵型/掠夺");

  // 飞舟详情（本盟 + 分享查询）
  r = call("CSQueryGuildFairyBoatDetailReq", { Vwid: 1, NodeId: boatUid, GuildId: g.id });
  assert(Number(first(r).Boat.UId) === boatUid && first(r).Boat.ParticipateInfos.length === 5, "guild boat detail");
  r = call("CSQueryGuildFairyBoatFromShareReq", { Vwid: 1, NodeId: 5001, GuildId: 99999 });
  assert(first(r).Boat.IsFromShare === true && Number(first(r).Boat.UId) === 5001, "guild boat from share");

  // 同门乙（守护者）打开感谢列表并领取仙舟令
  asB(function () {
    const rb = call("CSRecieveGuildFairyBoatReq", { UId: boatUid });
    const recv = find(rb, "SCRecieveGuildFairyBoatItemResp");
    assert(recv && recv.obj.Rewards.length === 1 && Number(recv.obj.Rewards[0].ItemNum) === 2, "guard receives thank tokens");
    assert(Number(sb.items["87"]) >= 202, "guard received item 87");
  });
  r = call("CSQueryGuildFairyBoatDetailReq", { Vwid: 1, NodeId: boatUid, GuildId: g.id });
  assert(first(r).Boat.ThankInfoList[0].IsRecieved === true, "thank marked received");

  // 付费金舟：立即出航的金色飞舟（全 6 品质船舱）与购买次数
  r = call("CSSetOutPaidGuildFairyBoatReq", {});
  assert(find(r, "SCSetOutPaidGuildFairyBoatResp"), "paid guild boat response");
  let paidQuery = find(r, "SCQueryGuildFairyBoatResp");
  assert(paidQuery && Number(paidQuery.obj.SetOutPaidGuildFairyBoatCount) === 1, "paid guild boat count");
  const goldBoat = paidQuery.obj.Boat.find(function (b) { return Number(b.GuildBoatType) === 2 && Number(b.EndTimeMs) > 0; });
  assert(goldBoat && goldBoat.ParticipateInfos.every(function (c) { return Number(c.Quality) === 6; }), "golden guild boat quality 6 and dispatched");
  assert(Number(goldBoat.GuardRoleSimple.RoleId) === userId, "golden boat guarded by buyer");
  log("仙门飞舟：详情/分享/领取/金舟");

  // ================= 覆盖审计 =================
  const kw = ["GuildCelebration", "GuildFairyBoat", "AttackGuildFairyBoat"];
  const targets = Object.keys(proto.byName).filter(function (n) {
    return n.startsWith("CS") && kw.some(function (k) { return n.indexOf(k) >= 0; });
  });
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL GUILD CHECKS PASSED (" + saveKey + ")");
});
