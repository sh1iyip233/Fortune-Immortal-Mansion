"use strict";
/*
 * In-process regression test for the 仙门深度玩法 subsystems
 * (庆典 / 仙舟出海 / 帮派战斗活动 / 帮派管理).
 * Drives the real dispatch table with a real save and validates every
 * response through protobuf encode/decode.
 *
 * Usage: node test_guild.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

// Standalone runs must never write into server/data: create a throwaway data dir
// unless the caller (e.g. run_all_tests.js) already provided ZH_DATA_DIR.
let autoTempDataDir = null;
if (!process.env.ZH_DATA_DIR) {
  autoTempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-guild-test-"));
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
const config = require("./lib/config");
const createSpiritPool = require("./lib/guild_spirit_pool");
const worldState = require("./lib/world_state");
const createGuildHandlers = require("./lib/guild_handlers");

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
  // 部分老协议在 proto 中只有 CS 请求没有对应 SC 回包，服务端仅做状态变更（允许空回包）
  function callEmpty(name, body) {
    called.add(name);
    const responses = handlers.handle(ctx, { name: name, body: body || {} });
    assert(Array.isArray(responses), name + " returned non-array");
    assert(handlers.isExplicit(name), name + " not explicitly dispatched");
    responses.forEach(function (r) {
      assert(!!r.name, name + " response without name");
      assert(proto.idByName(r.name) !== null, name + " -> " + r.name + " is not a registered SC frame");
      const buf = proto.encodeMessage(r.name, r.obj || {});
      const back = proto.decodeMessage(r.name, buf);
      assert(back && typeof back === "object", name + " -> " + r.name + " decode failed");
    });
    if (responses.length === 0) {
      assert(name === "CSGuildRemKickedNoticeReq", name + " unexpectedly returned no frames");
    }
    return responses;
  }

  // 建立仙门（消耗 1000 灵玉）
  const guildName = ("测" + String(userId)).slice(0, 6);
  let r = call("CSCreateGuildReq", { GuildName: guildName });
  assert(first(r).Result === 0 && Number(first(r).NewGuildId) > 0, "create guild");
  const g = s.guild;
  assert(g && Number(g.id) > 0 && g.name === guildName && Number(g.presidentRoleId) === userId, "guild bound to creator as president");
  assert(Array.isArray(g.members) && g.members.length === 1 && Number(g.members[0].roleId) === userId && Number(g.members[0].position) === 1, "guild member list contains creator");
  assert(Number(s.items["2"]) === 1000000 - 1000, "create guild consumed 1000 lingyu");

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
  assert(snap.obj.MyLikedChestIds.length === 0, "snapshot initially no liked chests");
  const openNtf = find(r, "SCGuildCelebrationChestActOpenNtf");
  assert(openNtf && Number(openNtf.obj.GuildId) === Number(g.id) && Number(openNtf.obj.StartTimeSec) > 0, "chest act open ntf pushed");
  const changedNtf0 = find(r, "SCGuildCelebrationChestActChestChangedNtf");
  assert(changedNtf0 && changedNtf0.obj.UpsertedChests.length >= 30, "chest changed ntf pushed on wave generation");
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
  const likeChanged = find(r, "SCGuildCelebrationChestActChestChangedNtf");
  assert(likeChanged && likeChanged.obj.UpsertedChests.some(function (c) { return Number(c.ChestId) === chestId && Number(c.LikeCount) === 1; }), "chest like pushes chest changed ntf");

  // 快照 MyLikedChestIds 必须按角色正确读取（修复原先写 [chestId] 读 [roleId] 错位）
  r = call("CSGuildCelebrationInfoReq", { GuildId: g.id });
  const snapAfterLike = find(r, "SCGuildCelebrationChestActSnapshotNtf");
  assert(snapAfterLike && snapAfterLike.obj.MyLikedChestIds.indexOf(chestId) >= 0, "snapshot shows my liked chest id");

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

  // ================= 仙门灵池 / 赐福 / 莲花（安全修复回归） =================
  const lvRows = config.rawTable("alliancegift_tballiancegiftdroplv");
  assert(createSpiritPool.levelForExp(lvRows, 0) === 1, "poolLevel exp 0 -> lv1");
  assert(createSpiritPool.levelForExp(lvRows, 149999) === 1, "poolLevel 149999 -> lv1 (no double accumulation)");
  assert(createSpiritPool.levelForExp(lvRows, 150000) === 2, "poolLevel 150000 -> lv2");
  assert(createSpiritPool.levelForExp(lvRows, 250000) === 3, "poolLevel 250000 -> lv3");
  delete s.items["642"]; delete s.items["634"]; delete s.items["635"];
  // 付费赐福缺少配置消耗道具时拒绝
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 6 });
  assert(Number(first(r).BlessingUniqueId) === 0, "send paid blessing without cost item rejected");
  assert(Number(g.spiritPoolExp || 0) === 0, "rejected blessing does not add exp");
  // 冒用他人 RoleId 发送被拒绝
  s.items["634"] = 2;
  r = call("CSSendBlessReq", { RoleId: userIdB, CfgId: 10001 });
  assert(Number(first(r).BlessingUniqueId) === 0, "send blessing with impersonated roleId rejected");
  // 未配置消耗的付费档位被拒绝
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 2731 });
  assert(Number(first(r).BlessingUniqueId) === 0, "unconfigured paid tier rejected");
  // 正常发送付费赐福：扣对应配置道具（642）并增加经验，推送灵池通知
  s.items["642"] = 1;
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 6 });
  const spUid6 = Number(first(r).BlessingUniqueId);
  assert(spUid6 > 0 && Number(s.items["642"] || 0) === 0, "paid blessing consumes configured cost");
  assert(Number(g.spiritPoolExp) === 50, "paid blessing adds exp");
  assert(find(r, "SCGuildSpiritPoolNotifyNewResp") && find(r, "SCGuildSpiritPoolNotifyResp"), "send blessing pushes spirit pool notify");
  // 正常发送每日赐福（消耗 634）
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 10001 });
  const spUidNormal = Number(first(r).BlessingUniqueId);
  assert(spUidNormal > 0 && Number(s.items["634"] || 0) === 1, "normal blessing consumes configured cost");
  assert(Number(g.spiritPoolExp) === 60, "normal blessing adds exp");
  // 禁止领取自己发送的赐福
  r = call("CSBlessingTakeNewReq", { RoleId: userId, BlessingUniqueId: spUid6 });
  assert(Object.keys(first(r).Rewards || {}).length === 0, "cannot take own blessing");
  // 同门乙可以领取甲的赐福
  r = asB(function () { return call("CSBlessingTakeNewReq", { RoleId: userIdB, BlessingUniqueId: spUid6 }); });
  assert(Object.keys(first(r).Rewards || {}).length > 0 && find(r, "SCGuildSpiritPoolNotifyNewResp"), "other member takes blessing");
  // 每日领取上限（300）生效
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 10001 });
  const spUidNormal2 = Number(first(r).BlessingUniqueId);
  assert(spUidNormal2 > 0, "second normal blessing sent");
  const todayKey = new Date().toISOString().slice(0, 10);
  g.spiritPool.takeDaily = { day: todayKey, counts: {} };
  g.spiritPool.takeDaily.counts[String(userIdB)] = 300;
  r = asB(function () { return call("CSBlessingTakeBatchNewReq", { ChestType: 0 }); });
  assert(Number(first(r).GiftCount) === 0, "batch take respects daily limit");
  g.spiritPool.takeDaily.counts[String(userIdB)] = 0;
  r = asB(function () { return call("CSBlessingTakeBatchNewReq", { ChestType: 0 }); });
  assert(Number(first(r).GiftCount) === 2 && Object.keys(first(r).Rewards || {}).length > 0, "batch take succeeds under limit");
  // 一键领取忽略自己发送的赐福
  s.items["634"] = 1;
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 10001 });
  assert(Number(first(r).BlessingUniqueId) > 0, "own normal blessing sent");
  r = call("CSBlessingTakeBatchNewReq", { ChestType: 0 });
  assert(Number(first(r).GiftCount) === 0, "batch take skips own blessing");
  log("仙门灵池：等级阈值/付费消耗/防冒充/领取上限/通知推送");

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

  // 掠夺预告 / 换阵 / 掠夺（目标为真实存在的其他仙门，禁止合成不存在的敌船）
  const saveKeyE = "u_" + (userId + 10) + "_s_1";
  const userIdE = userId + 10;
  let se = null;
  store.runWithSave(saveKeyE, function () {
    se = store.loadSave(saveKeyE, { userId: userIdE, serverId: 1, roleId: userIdE, name: "敌对道友" });
    se.items = Object.assign({}, se.items, { 2: 100000 });
  });
  function asE(fn) { return store.runWithSave(saveKeyE, function () { return fn(se); }); }
  asE(function () {
    const re = call("CSCreateGuildReq", { GuildName: ("敌" + String(userIdE)).slice(0, 6) });
    assert(first(re).Result === 0 && Number(first(re).NewGuildId) > 0, "enemy guild create");
    const rq = call("CSQueryGuildFairyBoatReq", {});
    assert(rq[0].obj.Boat.length >= 1, "enemy guild boat created");
    if (se.guild && se.guild.members && se.guild.members[0]) se.guild.members[0].battleScore = 100;
    se.guild.fairyBoat.boats[0].guardRoleId = userIdE;
  });
  const enemyGuildId = Number(se.guild.id);
  const enemyBoatUid = Number(se.guild.fairyBoat.boats[0].uid);

  // 不存在的敌对仙门不可预览/攻击
  r = call("CSAttackGuildFairyBoatPreviewReq", { Id: 5001, GuildId: 99999, Vwid: 1 });
  let atkPrevBad = first(r);
  assert(!atkPrevBad.EnemyRoleSimple.RoleId && atkPrevBad.EnemyArmyDetail.length === 0, "preview nonexistent guild rejected/empty");

  r = call("CSAttackGuildFairyBoatPreviewReq", { Id: enemyBoatUid, GuildId: enemyGuildId, Vwid: 1 });
  let atkPrev = first(r);
  assert(atkPrev.SelfRoleSimple.RoleId === userId && atkPrev.EnemyRoleSimple.RoleId > 0, "attack preview roles");
  assert(atkPrev.SelfArmyDetail[0].Fairys.length > 0 && atkPrev.SelfArmyDetail[0].Combat > 0, "attack preview self army non-empty");
  assert(atkPrev.EnemyArmyDetail.length === 3, "attack preview enemy army");

  r = call("CSAttackGuildFairyBoatSwitchFormationReq", { FromType: 120001, ToType: 120002 });
  let sw = first(r);
  assert(sw.SelfArmyDetail.some(function (d) { return Number(d.FormationType) === 120001; }) &&
    sw.SelfArmyDetail.some(function (d) { return Number(d.FormationType) === 120002; }), "switch formation keeps both types");

  r = call("CSAttackGuildFairyBoatReq", { Id: 5001, GuildId: 99999, Vwid: 1 });
  assert(first(r).ErrCode !== 0 && first(r).Items.length === 0, "attack nonexistent guild rejected");

  r = call("CSAttackGuildFairyBoatReq", { Id: enemyBoatUid, GuildId: enemyGuildId, Vwid: 1 });
  let atk = first(r);
  assert(atk.ErrCode === 0 && atk.result === 1, "attack guild boat win");
  assert(atk.BattleResult.length === 3 && atk.BattleResult.every(function (b) { return Number(b.WinFormationType) === Number(b.LeftFormationType); }), "attack battle result");
  assert(atk.Items.length > 0, "attack yields rob rewards");
  assert(Number(se.guild.fairyBoat.boats[0].robCount) === 1 && se.guild.fairyBoat.boats[0].fightRecords.length === 1, "attack state persisted on target boat");

  // 目标飞舟被打劫次数达到上限后拒绝
  se.guild.fairyBoat.boats[0].robCount = 2;
  r = call("CSAttackGuildFairyBoatReq", { Id: enemyBoatUid, GuildId: enemyGuildId, Vwid: 1 });
  assert(first(r).ErrCode === 3 && first(r).Items.length === 0, "target boat rob limit enforced");
  se.guild.fairyBoat.boats[0].robCount = 1;
  // 每日攻击次数达到上限后拒绝
  const dailySnap = Object.assign({}, s.guildBoatDaily);
  s.guildBoatDaily.attackCount = 10;
  r = call("CSAttackGuildFairyBoatReq", { Id: enemyBoatUid, GuildId: enemyGuildId, Vwid: 1 });
  assert(first(r).ErrCode === 2 && first(r).Items.length === 0, "daily attack limit enforced");
  s.guildBoatDaily = dailySnap;
  log("仙门飞舟：查询/任命预览/守护者/登舱/感谢/刷新/阵型/掠夺");

  // 飞舟详情（本盟 + 分享查询）
  r = call("CSQueryGuildFairyBoatDetailReq", { Vwid: 1, NodeId: boatUid, GuildId: g.id });
  assert(Number(first(r).Boat.UId) === boatUid && first(r).Boat.ParticipateInfos.length === 5, "guild boat detail");
  r = call("CSQueryGuildFairyBoatFromShareReq", { Vwid: 1, NodeId: enemyBoatUid, GuildId: enemyGuildId });
  assert(first(r).Boat.IsFromShare === true && Number(first(r).Boat.UId) === enemyBoatUid, "guild boat from share");
  r = call("CSQueryGuildFairyBoatFromShareReq", { Vwid: 1, NodeId: 5001, GuildId: 99999 });
  assert(!first(r).Boat.UId, "nonexistent guild shared boat rejected/empty");

  // 同门乙（守护者）打开感谢列表并领取仙舟令
  asB(function () {
    const rb = call("CSRecieveGuildFairyBoatReq", { UId: boatUid });
    const recv = find(rb, "SCRecieveGuildFairyBoatItemResp");
    assert(recv && recv.obj.Rewards.length === 1 && Number(recv.obj.Rewards[0].ItemNum) === 2, "guard receives thank tokens");
    assert(Number(sb.items["87"]) >= 202, "guard received item 87");
  });
  r = call("CSQueryGuildFairyBoatDetailReq", { Vwid: 1, NodeId: boatUid, GuildId: g.id });
  assert(first(r).Boat.ThankInfoList[0].IsRecieved === true, "thank marked received");

  // 付费金舟：必须消耗玄金鲲鹏令（900/901），无效/无道具时不发舟
  delete s.items["900"]; delete s.items["901"];
  r = call("CSSetOutPaidGuildFairyBoatReq", {});
  assert(find(r, "SCSetOutPaidGuildFairyBoatResp"), "paid guild boat response");
  let paidQuery0 = find(r, "SCQueryGuildFairyBoatResp");
  assert(paidQuery0 && Number(paidQuery0.obj.SetOutPaidGuildFairyBoatCount) === 0, "paid guild boat rejected without item");
  assert(!paidQuery0.obj.Boat.some(function (b) { return Number(b.GuildBoatType) === 2 && Number(b.EndTimeMs) > 0; }), "no golden boat without cost item");

  s.items["900"] = 1;
  s.items["901"] = 1;
  r = call("CSSetOutPaidGuildFairyBoatReq", {});
  assert(find(r, "SCSetOutPaidGuildFairyBoatResp"), "paid guild boat response");
  let paidQuery = find(r, "SCQueryGuildFairyBoatResp");
  assert(paidQuery && Number(paidQuery.obj.SetOutPaidGuildFairyBoatCount) === 1, "paid guild boat count");
  assert(Number(s.items["900"] || 0) === 0 && Number(s.items["901"] || 0) === 1, "paid golden boat consumes configured item");
  const goldBoat = paidQuery.obj.Boat.find(function (b) { return Number(b.GuildBoatType) === 2 && Number(b.EndTimeMs) > 0; });
  assert(goldBoat && goldBoat.ParticipateInfos.every(function (c) { return Number(c.Quality) === 6; }), "golden guild boat quality 6 and dispatched");
  assert(Number(goldBoat.GuardRoleSimple.RoleId) === userId, "golden boat guarded by buyer");
  log("仙门飞舟：详情/分享/领取/金舟");

  // ================= 共享仙舟 / 幸运仙舟全链路 =================
  r = call("CSQueryShareFairyBoatListReq", {});
  assert((first(r).Boats || []).length >= 1 && first(r).Boats[0].ShareCode, "share boat list seeded with code");
  r = call("CSQueryGuildReadyShareBoatReq", {});
  assert((first(r).Boats || []).length >= 1, "guild ready share boat list");
  // 主号放舟（每日限 1 次）：首次成功写入出航记录并返回列表
  r = call("CSSetOutShareFairyBoatReq", {});
  assert((first(r).Boats || []).length >= 1, "set out share fairy boat response list");
  const setOutCount1 = (s.fairyBoatShare.setOutRecords || []).length;
  r = call("CSSetOutShareFairyBoatReq", {});
  assert((s.fairyBoatShare.setOutRecords || []).length === setOutCount1, "share boat set out daily limit");
  const mainShareRec = Object.values(worldState.data().fairyShareBoats.boats).find(function (b) {
    return Number(b.ownerRoleId) === userId;
  });
  assert(mainShareRec && mainShareRec.nodeId > 0 && mainShareRec.shareCode, "main share boat persisted in world state");
  const mainShareNodeId = Number(mainShareRec.nodeId);
  // 敌方仙门（E）放舟作为其他仙舟目标
  let eShareNodeId = 0;
  let eShareCode = "";
  asE(function () {
    call("CSSetOutShareFairyBoatReq", {});
  });
  const eShareRec = Object.values(worldState.data().fairyShareBoats.boats).find(function (b) {
    return Number(b.ownerRoleId) === userIdE;
  });
  assert(!!eShareRec && Number(eShareRec.ownerRoleId) === userIdE, "enemy share boat created");
  eShareNodeId = Number(eShareRec.nodeId);
  eShareCode = String(eShareRec.shareCode || "");
  // 按分享码查询 / 错误分享码
  r = call("CSQueryShareBoatByCodeReq", { Code: eShareCode, Vwid: 1, NodeId: eShareNodeId });
  assert((first(r).Boats || []).some(function (b) { return Number(b.NodeId) === eShareNodeId; }), "query share boat by code");
  r = call("CSQueryShareBoatByCodeReq", { Code: "NO_SUCH_CODE" });
  assert((first(r).Boats || []).length === 0, "unknown share code returns empty");
  // 其他仙舟列表 / 刷新
  r = call("CSQueryOtherFairyBoatInfoReq", { ForbidSelfServer: false });
  let otherInfo = first(r);
  assert((otherInfo.Boats || []).some(function (b) { return Number(b.NodeId) === eShareNodeId; }), "other fairy boat info lists enemy boat");
  assert(Number(otherInfo.GuildBoat.GuildId) === Number(g.id), "other info includes own guild boat");
  r = call("CSRefreshOtherFairyBoatReq", {});
  assert((first(r).Boats || []).some(function (b) { return Number(b.NodeId) === eShareNodeId; }), "refresh other fairy boats");
  // 详情
  r = call("CSQueryFairyBoatDetailReq", { Vwid: 1, NodeId: eShareNodeId });
  assert(Number(first(r).Boat.NodeId) === eShareNodeId && Number(first(r).Boat.OwnerRoleId) === userIdE, "fairy boat detail");
  r = call("CSQueryFairyBoatDetailReq", { Vwid: 1, NodeId: 99999999 });
  assert(Number(first(r).Boat.NodeId) === 0, "nonexistent fairy boat detail empty");
  // 加入共享仙舟（重复加入不重复占位；错误 nodeId 拒绝）
  r = call("CSGetInShareBoatReq", { OwnerRoleId: userIdE, NodeId: eShareNodeId });
  assert(Number(first(r).Boat.NodeId) === eShareNodeId && first(r).Boat.RoleList.some(function (x) { return Number(x.RoleId) === userId; }), "join share boat");
  r = call("CSGetInShareBoatReq", { OwnerRoleId: userIdE, NodeId: 99999999 });
  assert(!first(r).Boat.NodeId, "join nonexistent share boat rejected");
  // 通缉目标
  r = call("CSSetFairyBoatWantedRoleReq", { WantedRoleId: userIdB });
  assert((first(r).WantedList || []).indexOf(userIdB) >= 0, "set wanted role");
  r = call("CSSetFairyBoatWantedRoleReq", { WantedRoleId: 987654321 });
  assert((first(r).WantedList || []).indexOf(987654321) < 0, "nonexistent wanted role not added");
  // 出航记录 / 标记 / 取消标记 / 详情
  r = call("CSQueryFairyBoatSetOutRecordReq", {});
  assert((first(r).Records || []).length >= 1, "set out records listed");
  const setOutLogId = Number(first(r).Records[0].LogId);
  assert(setOutLogId > 0, "set out record log id");
  r = call("CSMarkFairyBoatSetOutRecordReq", { Id: setOutLogId });
  assert(find(r, "SCMarkFairyBoatSetOutRecordResp"), "mark set out record resp");
  r = call("CSQueryFairyBoatSetOutMarkReq", {});
  assert((first(r).Records || []).some(function (x) { return Number(x.LogId) === setOutLogId && x.IsMark === true; }), "marked set out records listed");
  r = call("CSUnMarkFairyBoatSetOutRecordReq", { Id: setOutLogId });
  assert(find(r, "SCUnMarkFairyBoatSetOutRecordResp"), "unmark set out record resp");
  r = call("CSQueryFairyBoatSetOutMarkReq", {});
  assert(!(first(r).Records || []).some(function (x) { return Number(x.LogId) === setOutLogId; }), "unmarked set out record removed from mark list");
  r = call("CSQueryFairyBoatSetOutRecordDetailReq", { TargetRoleId: userId, NodeId: mainShareNodeId });
  assert(Number(first(r).record.CfgId) > 0 && (first(r).WantedList || []).indexOf(userIdB) >= 0, "set out record detail");
  r = call("CSQueryFairyBoatSetOutRecordDetailReq", { TargetRoleId: 987654321, NodeId: 0 });
  assert(!first(r).record.CfgId, "set out record detail nonexistent empty");
  // 目标阵容详情
  r = call("CSQueryFairyBoatTargetRoleFormationDetailReq", { FormationType: 130001, TargetRoleId: userIdB });
  assert(Number(first(r).roleSimple.RoleId) === userIdB && Number(first(r).ArmyDetail.Combat) > 0, "target role formation detail");
  r = call("CSQueryFairyBoatTargetRoleFormationDetailReq", { FormationType: 130001, TargetRoleId: 987654321 });
  assert(!Number(first(r).ArmyDetail.Combat), "target role formation nonexistent empty");
  // 掠夺共享仙舟：查询预览不消耗 / 不存在目标 / 攻击自己；两次成功达上限；第三次拒绝
  r = call("CSAttackFairyBoatReq", { Vwid: 1, NodeId: eShareNodeId, Query: true });
  assert(first(r).ErrCode === 0 && first(r).Items.length === 0, "attack fairy boat query preview");
  r = call("CSAttackFairyBoatReq", { Vwid: 1, NodeId: 99999999 });
  assert(first(r).ErrCode !== 0 && first(r).Items.length === 0, "attack nonexistent fairy boat rejected");
  r = call("CSAttackFairyBoatReq", { Vwid: 1, NodeId: mainShareNodeId });
  assert(first(r).ErrCode !== 0 && first(r).Items.length === 0, "attack own share fairy boat rejected");
  r = call("CSAttackFairyBoatReq", { Vwid: 1, NodeId: eShareNodeId });
  assert(first(r).ErrCode === 0 && Number(first(r).result) === 1 && first(r).Items.length > 0, "attack share boat win yields rewards");
  assert(Number(eShareRec.robCount) === 1 && eShareRec.fightRecords.length >= 1, "share boat rob state persisted");
  r = call("CSAttackFairyBoatReq", { Vwid: 1, NodeId: eShareNodeId });
  assert(first(r).ErrCode === 0 && first(r).Items.length > 0 && Number(eShareRec.robCount) === 2, "second attack wins until target rob limit");
  r = call("CSAttackFairyBoatReq", { Vwid: 1, NodeId: eShareNodeId });
  assert(first(r).ErrCode === 4 && first(r).Items.length === 0, "target share boat rob limit enforced");
  // 每日攻击次数上限
  eShareRec.robCount = 0;
  s.fairyBoatShare.daily.attackCount = 10;
  r = call("CSAttackFairyBoatReq", { Vwid: 1, NodeId: eShareNodeId });
  assert(first(r).ErrCode === 2 && first(r).Items.length === 0, "daily share boat attack limit enforced");
  s.fairyBoatShare.daily.attackCount = 0;
  // 战报与详情
  r = call("CSQueryFairyBoatFightRecordReq", {});
  let fbRecords = first(r).Records || [];
  assert(fbRecords.length >= 2, "share boat fight records recorded");
  const fbLogId = Number(fbRecords[0].LogId);
  r = call("CSQueryFairyBoatFightRecordDetailReq", { LogId: fbLogId });
  assert(Number(first(r).LogId) === fbLogId && Number(first(r).Summary.BatchId) === fbLogId, "fight record detail summary");
  r = call("CSQueryFairyBoatFightRecordDetailReq", { LogId: 99999999 });
  assert(!first(r).Summary.BatchId, "nonexistent fight record detail empty");
  // 分享仙舟奖励领取与防重复
  r = call("CSGetShareFairyBoatRewardsReq", { NodeId: eShareNodeId });
  assert((first(r).Rewards || []).length > 0 && Number(first(r).Boat.NodeId) === eShareNodeId, "get share boat rewards");
  r = call("CSGetShareFairyBoatRewardsReq", { NodeId: eShareNodeId });
  assert((first(r).Rewards || []).length === 0, "share boat rewards not repeatable");
  // 仙舟到期领取（GetFairyBoatRewardReq）：未到期不可领，到期可领一次
  r = asE(function () { return call("CSGetFairyBoatRewardReq", { BoatIdx: 0 }); });
  assert((first(r).Items || []).length === 0, "fairy boat reward rejected before arrival");
  eShareRec.endTimeMs = Date.now() - 1000;
  r = asE(function () { return call("CSGetFairyBoatRewardReq", { BoatIdx: 0 }); });
  assert((first(r).Items || []).length > 0 && first(r).boat.IsReceived === true, "fairy boat reward granted after arrival");
  r = asE(function () { return call("CSGetFairyBoatRewardReq", { BoatIdx: 0 }); });
  assert((first(r).Items || []).length === 0, "fairy boat reward not repeatable");
  log("共享仙舟：放舟/分享码/其他仙舟/加入/通缉/出航记录/阵容/掠夺/战报/领奖/到期领取");

  // ================= 仙门周星 =================
  function weekStartMsOf(now) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    const dow = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dow);
    return d.getTime();
  }
  const weekMs = weekStartMsOf(Date.now());
  r = call("CSGuildWeeklyStarInfoReq", { WeekStartMs: weekMs });
  let ws = first(r);
  assert(ws.Error === 0 && Number(ws.WeekStartMs) === weekMs, "weekly star info base");
  assert(ws.Awards.length >= 1 && ws.Awards[0].Ranking.length >= 2, "weekly star awards ranking");
  assert(ws.LikeStages.length === 3, "weekly star like stages");
  assert(ws.ShouldShowNotice === true, "weekly star notice flag initially true");

  // 给同门乙点赞（带表情）
  r = call("CSGuildWeeklyStarLikeReq", { WeekStartMs: weekMs, AwardType: 1, TargetRoleId: userIdB, EmojiId: 1 });
  let wsLike = first(r);
  assert(wsLike.Error === 0 && wsLike.IsLiked === true && wsLike.LikeCount === 1, "weekly star like target");
  assert(wsLike.TotalLikeCount === 1 && wsLike.PersonalLikeCount === 1, "weekly star like totals");
  assert(wsLike.EmojiDetails.length === 1 && Number(wsLike.EmojiDetails[0].Count) === 1, "weekly star emoji detail");
  assert(find(r, "SCGuildWeeklyStarLikeChangedNtf"), "weekly star like changed ntf");
  // 重复点赞不重复计数
  r = call("CSGuildWeeklyStarLikeReq", { WeekStartMs: weekMs, AwardType: 1, TargetRoleId: userIdB, EmojiId: 1 });
  assert(first(r).LikeCount === 1 && first(r).TotalLikeCount === 1, "weekly star like idempotent");

  // 个人累计 1 次点赞 -> 可领第 1 档阶段奖励
  r = call("CSGuildWeeklyStarClaimStageRewardReq", { WeekStartMs: weekMs, StageId: 1 });
  let wsClaim = first(r);
  assert(wsClaim.Error === 0 && wsClaim.StageId === 1 && wsClaim.Items.length > 0, "weekly star claim stage 1");
  r = call("CSGuildWeeklyStarClaimStageRewardReq", { WeekStartMs: weekMs, StageId: 1 });
  assert(first(r).Error !== 0 && first(r).Items.length === 0, "weekly star duplicate stage claim rejected");
  r = call("CSGuildWeeklyStarClaimStageRewardReq", { WeekStartMs: weekMs, StageId: 3 });
  assert(first(r).Error !== 0, "weekly star unmet stage claim rejected");

  // 提醒/结果已读标记
  r = call("CSGuildWeeklyStarMarkNoticeShownReq", { WeekStartMs: weekMs });
  assert(first(r).Error === 0 && Number(first(r).WeekStartMs) === weekMs, "weekly star mark notice");
  r = call("CSGuildWeeklyStarMarkResultViewedReq", { WeekStartMs: weekMs });
  assert(first(r).Error === 0 && Number(first(r).WeekStartMs) === weekMs, "weekly star mark result viewed");
  r = call("CSGuildWeeklyStarInfoReq", { WeekStartMs: weekMs });
  ws = first(r);
  assert(ws.ShouldShowNotice === false, "weekly star notice cleared");
  assert(ws.TotalLikeCount === 1 && ws.PersonalLikeCount === 1, "weekly star info like persisted");
  assert(ws.LikeStages[0].Claimed === true, "weekly star stage claimed flag");

  // 历史（分页）
  r = call("CSGuildWeeklyStarHistoryReq", { CursorWeekStartMs: 0, Limit: 5 });
  let wsHist = first(r);
  assert(wsHist.Error === 0 && wsHist.Records.length === 5 && wsHist.HasMore === true, "weekly star history page 1");
  assert(Number(wsHist.NextCursorWeekStartMs) > 0 && wsHist.Records[0].Mvp.RoleId > 0, "weekly star history cursor/mvp");
  r = call("CSGuildWeeklyStarHistoryReq", { CursorWeekStartMs: Number(wsHist.NextCursorWeekStartMs), Limit: 5 });
  let wsHist2 = first(r);
  assert(wsHist2.Records.length === 3 && wsHist2.HasMore === false, "weekly star history page 2");
  log("仙门周星：信息/点赞/阶段奖励/标记/历史");

  // ================= 仙门单 Boss =================
  callEmpty("CSGuildSingleBossChallengeReq", {});
  assert(Number(g.singleBoss.challengeCount[String(userId)]) === 1, "single boss challenge count");
  assert(Number(g.singleBoss.totalDamage) > 0, "single boss damage recorded");
  let singleRewardFrames = callEmpty("CSGuildSingleBossProgressRewardReq", {});
  assert(Array.isArray(singleRewardFrames) && singleRewardFrames.some(function (f) { return f.name === "SCItemListResp"; }), "single boss progress reward returns state SC frame");
  assert(Array.isArray(g.singleBoss.rankList) && g.singleBoss.rankList.length >= 1, "single boss rank list persisted");
  let singleRankFrames = callEmpty("CSGuildSingleBossRankListReq", {});
  const singleRankFrame = find(singleRankFrames, "SCQueryGuildWeekBossRankListResp");
  assert(singleRankFrame && singleRankFrame.obj.RankList.length >= 1 && Number(singleRankFrame.obj.RankList[0].RoleId) === userId, "single boss rank list returns real state SC frame");
  assert(g.singleBoss.rankList[0].RoleId === userId, "single boss rank first is self");
  // 无伤害成员不能领取个人进度奖励（不能靠仙门总伤害白嫖）
  let singleRewardB = asB(function () { return callEmpty("CSGuildSingleBossProgressRewardReq", {}); });
  assert(singleRewardB.some(function (f) { return f.name === "SCItemListResp"; }), "single boss reward negative path returns state SC frame");
  assert(!g.singleBoss.claimed[String(userIdB)] || g.singleBoss.claimed[String(userIdB)].length === 0, "zero-damage member cannot claim progress reward");
  asB(function () { callEmpty("CSGuildSingleBossChallengeReq", {}); });
  asB(function () { callEmpty("CSGuildSingleBossProgressRewardReq", {}); });
  assert((g.singleBoss.claimed[String(userIdB)] || []).indexOf(1) >= 0, "member with personal damage can claim stage 1");
  // 单 Boss 每日次数上限 3
  callEmpty("CSGuildSingleBossChallengeReq", {});
  callEmpty("CSGuildSingleBossChallengeReq", {});
  let singleCapFrames = callEmpty("CSGuildSingleBossChallengeReq", {});
  assert(Number(g.singleBoss.challengeCount[String(userId)]) === 3, "single boss daily challenge cap enforced");
  assert(singleCapFrames.some(function (f) { return f.name === "SCItemListResp"; }), "single boss cap returns state SC frame");
  log("仙门单 Boss：挑战/进度奖励/排行");

  // ================= 仙门周 Boss =================
  r = call("CSQueryGuildWeekBossStatusReq", {});
  let wbStatus = first(r);
  assert(wbStatus.BossPos.X > 0 && wbStatus.BossPos.Y > 0, "week boss status pos");
  const bossId = Number(g.weekBoss.bossId) || 0;
  // 以真实成员伤害状态模拟击杀/攻击结算后的数据
  g.weekBoss.bossId = bossId || 10101;
  g.weekBoss.attackCountByRole[String(userId)] = 1;
  g.weekBoss.damageByRole[String(userId)] = 20000000000;
  g.weekBoss.totalDamage = 20000000000;
  r = call("CSQueryGuildWeekBossActInfoReq", {});
  let wbAct = first(r);
  assert(wbAct.Status === 1 && wbAct.TotalGuildDamage === 20000000000, "week boss act info damage");
  assert(Number(wbAct.Damage) === 20000000000 && wbAct.AttackCount === 1, "week boss act info self");
  assert(wbAct.RewardIdList.length > 0, "week boss eligible reward ids");
  assert(Number(wbAct.BestRoleInfo.RoleSimple.RoleId) === userId, "week boss best role");
  r = call("CSQueryGuildWeekBossStatusReq", {});
  assert(first(r).Status === 1 && first(r).AttackCount === 1, "week boss status after attack");
  r = call("CSQueryGuildWeekBossAttackRecordsReq", {});
  let wbRec = first(r);
  assert(wbRec.RecordList.length === 1 && wbRec.RecordList[0].RecordList.length >= 2, "week boss attack records");
  assert(Number(wbRec.RecordList[0].RecordList[0].Damage) === 20000000000, "week boss record max damage");
  r = call("CSQueryGuildWeekBossRankListReq", { Index: 0, Type: 1 });
  let wbRank = first(r);
  assert(wbRank.RankList.length >= 2 && Number(wbRank.RankList[0].RoleId) === userId, "week boss rank list");
  assert(Number(wbRank.SelfRank.RoleId) === userId && Number(wbRank.SelfRank.Rank) === 1, "week boss self rank");
  r = call("CSQueryGuildWeekBossRankDetailReq", { Index: 0, Type: 1, RoleId: userId });
  assert(Number(first(r).ArmyInfoStruct.RoleSimple.RoleId) === userId, "week boss rank detail army");
  r = call("CSGetGuildWeekBossDamageRewardReq", { RewardIdList: [] });
  let wbRew = first(r);
  assert(wbRew.Rewards.length > 0 && wbRew.RewardIdList.length > 0, "week boss damage reward granted");
  r = call("CSGetGuildWeekBossDamageRewardReq", { RewardIdList: wbRew.RewardIdList });
  assert(first(r).Rewards.length === 0, "week boss damage reward not repeated");
  // 零伤害/零次数成员不得领取排名或伤害奖励（修复 rank=1 写死与 maxAttacks 漏洞）
  g.weekBoss.attackCountByRole[String(userIdB)] = 0;
  g.weekBoss.damageByRole[String(userIdB)] = 0;
  let wbActB = asB(function () { return first(call("CSQueryGuildWeekBossActInfoReq", {})); });
  assert(wbActB.RewardIdList.length === 0 && Number(wbActB.Rank) === 0 && Number(wbActB.AttackCount) === 0, "zero-damage member not eligible for week boss rewards");
  let wbRewB = asB(function () { return first(call("CSGetGuildWeekBossDamageRewardReq", { RewardIdList: [14, 1, 5] })); });
  assert(wbRewB.Rewards.length === 0 && wbRewB.RewardIdList.length === 0, "zero-damage member cannot claim rank/damage rewards");
  g.weekBoss.attackCountByRole[String(userIdB)] = 1;
  g.weekBoss.damageByRole[String(userIdB)] = 0;
  let wbRewB2 = asB(function () { return first(call("CSGetGuildWeekBossDamageRewardReq", { RewardIdList: [14, 1] })); });
  assert(wbRewB2.Rewards.length === 0, "attack with zero damage cannot claim week boss rewards");
  log("仙门周 Boss：状态/活动信息/战报/排行/详情/伤害奖励");

  // ================= 讨价还价商店 =================
  r = call("CSGuildFetchBargainStoreInfoReq", {});
  let bg = first(r);
  assert(bg.OriginPrice === 1000 && bg.CurrPrice === 1000 && bg.BuyItems.length === 1, "bargain info initial");
  assert(bg.CanBargainMemberCount >= 2, "bargain can bargain members");
  r = call("CSGuildBargainStoreBargainReq", {});
  let bgBargain = first(r);
  assert(bgBargain.Result === 0 && bgBargain.BargainRecords.length === 1, "bargain reduce price");
  assert(g.bargainStore.currPrice < 1000, "bargain price decreased");
  assert(find(r, "SCGuildBargainNewPriceNtf"), "bargain new price ntf");
  r = call("CSGuildBargainStoreBargainReq", {});
  assert(first(r).Result === 2702, "same member cannot bargain twice");
  asB(function () {
    const rb = call("CSGuildBargainStoreBargainReq", {});
    assert(first(rb).Result === 0 && first(rb).BargainRecords.length === 2, "second member bargains");
  });
  r = call("CSGuildBargainStoreFakeTimesReq", { FakeTimes: 1 });
  assert(first(r).Result === 0, "bargain fake times resp");
  const priceBeforeBuy = Number(g.bargainStore.currPrice);
  const count62Before = Number(s.items["62"]) || 0;
  const lingyuBeforeBuy = Number(s.items["2"]) || 0;
  // 不允许客户端 BuyItems 低价买任意道具或超出服务端商品数量
  asB(function () {
    const b62 = Number(sb.items["62"]) || 0;
    const b2 = Number(sb.items["2"]) || 0;
    let rb = call("CSGuildBargainStoreBuyReq", { BuyTsMillis: Date.now(), BuyItems: [{ ItemId: 1, Count: 1 }] });
    assert(first(rb).Result === 2700 && first(rb).BuyItems.length === 0, "bargain buy arbitrary item rejected");
    rb = call("CSGuildBargainStoreBuyReq", { BuyTsMillis: Date.now(), BuyItems: [{ ItemId: 62, Count: 99999 }] });
    assert(first(rb).Result === 2700 && first(rb).BuyItems.length === 0, "bargain buy over-limit count rejected");
    assert((Number(sb.items["62"]) || 0) === b62 && (Number(sb.items["2"]) || 0) === b2, "rejected bargain buy grants/consumes nothing");
    assert(!g.bargainStore.buyers[String(userIdB)], "rejected bargain buyer not marked");
  });
  r = call("CSGuildBargainStoreBuyReq", { BuyTsMillis: Date.now(), BuyItems: [{ ItemId: 62, Count: 2 }] });
  let bgBuy = first(r);
  assert(bgBuy.Result === 0 && bgBuy.BuyItems.length === 1 && Number(bgBuy.BuyItems[0].Count) === 2, "bargain buy success");
  assert((Number(s.items["62"]) || 0) === count62Before + 2, "bargain buy grants items");
  assert((Number(s.items["2"]) || 0) === lingyuBeforeBuy - priceBeforeBuy, "bargain buy consumes lingyu");
  r = call("CSGuildBargainStoreBuyReq", { BuyTsMillis: Date.now(), BuyItems: [{ ItemId: 62, Count: 2 }] });
  assert(first(r).Result === 2703, "bargain duplicate buy rejected");
  log("讨价还价商店：信息/砍价/假次数/购买");

  // ================= 仙门宝库 =================
  let trFetchFrames = callEmpty("CSGuildTreasureFetchListReq", {});
  assert(trFetchFrames.some(function (x) { return x.name === "SCItemListResp"; }), "treasure fetch returns state SC frame");
  assert(Array.isArray(g.guildTreasure.fetchList) && g.guildTreasure.fetchList.length > 0, "treasure fetch list built");
  const beforeTreasure2 = Number(s.items["2"]) || 0;
  let trFrames = callEmpty("CSGuildTakeTreasureAllReq", {});
  assert((Number(s.items["2"]) || 0) > beforeTreasure2, "take treasure all grants items");
  assert(g.guildTreasure.fetchList.length === 0, "take treasure all clears list");
  assert(trFrames.length > 0 && trFrames.some(function (x) { return x.name === "SCItemListResp"; }), "take treasure all item push");
  // 同一天再次 Fetch→TakeAll 不能重复刷奖
  const afterTake2 = Number(s.items["2"]) || 0;
  let trFetchFrames2 = callEmpty("CSGuildTreasureFetchListReq", {});
  assert(g.guildTreasure.fetchList.length === 0 && trFetchFrames2.some(function (x) { return x.name === "SCItemListResp"; }), "treasure fetch blocked after daily claim");
  let trFrames2 = callEmpty("CSGuildTakeTreasureAllReq", {});
  assert((Number(s.items["2"]) || 0) === afterTake2 && trFrames2.some(function (x) { return x.name === "SCItemListResp"; }), "take treasure all cannot repeat same day");
  const beforeBig = Number(s.items["80007"]) || 0;
  let bigFrames1 = callEmpty("CSGuildTakeBigTreasureReq", {});
  assert((Number(s.items["80007"]) || 0) === beforeBig + 1 && bigFrames1.length > 0, "take big treasure grants once");
  let bigFrames2 = callEmpty("CSGuildTakeBigTreasureReq", {});
  assert((Number(s.items["80007"]) || 0) === beforeBig + 1 && bigFrames2.length > 0, "take big treasure daily limit");
  log("仙门宝库：取宝列表/领取全部/大宝库");

  // ================= 仙门动员 =================
  r = call("CSGuildMobilizeInfoReq", {});
  let mob = first(r);
  assert(mob.GuildUnlocked === true && mob.Taskes.length >= 22, "mobilize info tasks generated");
  assert(mob.RemainingClaimQuota === 8 && mob.TotalClaimQuota === 8, "mobilize initial quota");
  const personalSlot = mob.Taskes.find(function (x) { return Number(x.TaskType) === 2 && Number(x.State) === 1; });
  assert(!!personalSlot, "mobilize personal slot available");
  r = call("CSGuildMobilizeTaskOpReq", { Op: 1, Slot: { TaskType: 2, Index: personalSlot.Index, TaskUid: personalSlot.TaskUid } });
  let slotNtf = find(r, "SCGuildMobilizeTaskSlotNtf");
  assert(slotNtf && Number(slotNtf.obj.TaskSlot[0].State) === 2 && Number(slotNtf.obj.TaskSlot[0].DeadlineMs) > Date.now(), "mobilize claim task -> in progress");
  r = call("CSGuildMobilizeInfoReq", {});
  assert(first(r).RemainingClaimQuota === 7, "mobilize claim consumes quota");
  r = call("CSGuildMobilizeTaskOpReq", { Op: 5, Slot: { TaskType: 2, Index: personalSlot.Index, TaskUid: personalSlot.TaskUid } });
  slotNtf = find(r, "SCGuildMobilizeTaskSlotNtf");
  assert(Number(slotNtf.obj.TaskSlot[0].State) === 3, "mobilize speed up completes task");
  r = call("CSGuildMobilizeTaskOpReq", { Op: 3, Slot: { TaskType: 2, Index: personalSlot.Index, TaskUid: personalSlot.TaskUid } });
  slotNtf = find(r, "SCGuildMobilizeTaskSlotNtf");
  assert(Number(slotNtf.obj.TaskSlot[0].State) === 5, "mobilize task reward finished");
  r = call("CSGuildMobilizeInfoReq", {});
  mob = first(r);
  assert(Number(mob.PersonalScore) >= 4000 && Number(mob.GuildScore) >= 4000, "mobilize task score added");
  assert(Number(mob.PersonalRank) === 1, "mobilize personal rank self first");

  r = call("CSGuildMobilizeClaimStageRewardReq", { StageId: 1 });
  let mobStage = first(r);
  assert(mobStage.Rewards.length > 0 && mobStage.ClaimedStageIds.indexOf(1) >= 0, "mobilize claim stage reward");
  r = call("CSGuildMobilizeClaimStageRewardReq", { StageId: 1 });
  assert(first(r).Rewards.length === 0, "mobilize stage reward not repeated");

  r = call("CSGuildMobilizeBuyQuotaReq", { BuyCount: 1 });
  let mobBuy = first(r);
  assert(mobBuy.BoughtQuotaToday === 1 && mobBuy.RemainingClaimQuota === 8, "mobilize buy quota");

  r = call("CSGuildMobilizeGuildRankReq", {});
  let mobGrank = first(r);
  assert(mobGrank.RankList.length >= 1 && Number(mobGrank.SelfRank.GuildId) === Number(g.id), "mobilize guild rank");
  r = call("CSGuildMobilizePersonalRankReq", {});
  let mobPrank = first(r);
  assert(mobPrank.RankList.length >= 2 && Number(mobPrank.SelfRank.RoleId) === userId && Number(mobPrank.SelfRank.Rank) === 1, "mobilize personal rank");

  r = call("CSGuildMobilizeVaultDataReq", {});
  let mobVault = first(r);
  assert(mobVault.RemainingSlots.length === 8 && Number(mobVault.RemainingSlots[0].RemainingSlots) === 15, "mobilize vault data");
  r = call("CSGuildMobilizeVaultQueryAssignInfoReq", {});
  assert(first(r).UnassignedRoles.length >= 2 && first(r).AssignedRoles.length === 0, "mobilize vault assign info");
  r = call("CSGuildMobilizeVaultAssignReq", { TierId: 1, TargetRoleId: [userId] });
  let mobAssign = first(r);
  assert(mobAssign.TargetRoleId.length === 1 && Number(mobAssign.TargetRoleId[0]) === userId && mobAssign.RemainingSlots === 14, "mobilize vault assign");
  assert(find(r, "SCGuildMobilizeVaultAssignNtf"), "mobilize vault assign ntf");
  r = call("CSGuildMobilizeVaultDataReq", {});
  assert(Number(first(r).RemainingSlots[0].RemainingSlots) === 14, "mobilize vault remaining decremented");
  r = call("CSGuildMobilizeVaultQueryAssignInfoReq", {});
  assert(first(r).AssignedRoles.some(function (x) { return Number(x.RoleId) === userId; }), "mobilize vault assigned role");
  r = call("CSGuildMobilizeVaultAssignRecordReq", { TierId: 1 });
  assert(first(r).Records.length === 1 && Number(first(r).Records[0].RewardedPlayerInfo.RoleId) === userId, "mobilize vault assign record");
  r = call("CSGuildMobilizeInfoReq", {});
  assert(first(r).VaultReceived === true, "mobilize vault received flag");
  log("仙门动员：任务/阶段奖励/购买次数/排行/宝库分配");

  // ================= 3V3 帮战 =================
  r = call("CSQueryGuildBattle3V3ActInfoReq", {});
  let b3 = first(r);
  assert(b3.Status === 1 && Number(b3.Result.Rank) === 1 && b3.UniqueId, "3v3 act info");
  assert(Number(b3.EnemyGuildInfo.GuildId) > 0 && b3.SelfRoundInfos.length === 1, "3v3 act enemy/round info");
  r = call("CSDoGuildBattle3V3SignupReq", {});
  let b3Sign = first(r);
  assert(b3Sign.SignupRoleSimpleList.some(function (x) { return Number(x.RoleId) === userId; }), "3v3 signup");
  r = call("CSInviteGuildBattle3V3SignupReq", { RoleList: [userIdB], UninvitableCount: 1 });
  let b3Invite = first(r);
  assert(Number(b3Invite.InvitedTimeMap[String(userIdB)]) > 0 && b3Invite.UninvitableCount === 1, "3v3 invite record");
  r = call("CSQueryGuildBattle3V3RouteReq", {});
  let b3Route = first(r);
  assert(b3Route.SelfRouteRoleInfos.length >= 2 && b3Route.EnemyRouteRoleInfos.length >= 1, "3v3 routes self/enemy");
  assert(Number(b3Route.EnemyGuildSimple.GuildSimple.GuildId) > 0, "3v3 enemy stage rank");
  r = call("CSChangeGuildBattle3V3RouteReq", { Route: 1, FormationList: [1, 2, 3] });
  assert(find(r, "SCChangeGuildBattle3V3RouteResp"), "3v3 change route resp");
  r = call("CSQueryGuildBattle3V3ActInfoReq", {});
  assert(first(r).IsModified === true && first(r).ModifiedRoleList.indexOf(userId) >= 0, "3v3 modified role recorded");
  r = call("CSChangeMemberGuildBattle3V3RouteReq", { MemberRoleIds: [userIdB], Route: 2 });
  let b3MemberRoute = first(r);
  assert(b3MemberRoute.RouteRoleInfos.some(function (x) { return Number(x.RoleSimple.RoleId) === userIdB && Number(x.Route) === 2; }), "3v3 change member route");
  r = call("CSQueryGuildBattle3V3RollBackRouteReq", {});
  let b3Roll = first(r);
  assert(b3Roll.RouteRoleInfos.length >= 2 && !b3Roll.RouteRoleInfos.some(function (x) { return Number(x.RoleSimple.RoleId) === userIdB && Number(x.Route) === 2; }), "3v3 rollback route");
  r = call("CSQueryGuildBattle3V3GroupRankReq", {});
  let b3Grank = first(r);
  assert(b3Grank.RankList.length === 2 && Number(b3Grank.SelfRank.Rank) === 1, "3v3 group rank");
  r = call("CSQueryGuildBattle3V3StageRankReq", {});
  let b3Srank = first(r);
  assert(b3Srank.RankList.length === 2 && Number(b3Srank.SelfRank.GuildSimple.GuildId) === Number(g.id), "3v3 stage rank");
  r = call("CSQueryGuildBattle3V3OperationLogReq", {});
  assert(first(r).LogList.length >= 3, "3v3 operation logs");
  r = call("CSQueryGuildBattle3V3RoleArmyInfoReq", { RoleId: userId, GuildId: g.id });
  let b3Army = first(r);
  assert(b3Army.ArmyDetails.length === 3 && b3Army.ArmyDetails[0].Fairys.length > 0 && b3Army.FabaoInfo, "3v3 role army info");
  r = call("CSQueryGuildBattle3V3RoundInfoReq", {});
  let b3Round = first(r);
  assert(b3Round.RoundInfos.length === 1 && b3Round.RoundInfos[0].BattleGuilds[0].GuildInfos.length === 2, "3v3 round info");
  r = call("CSQueryGuildBattle3V3BattleReplay", { ReplayId: 1 });
  let b3Replay = first(r).Replay;
  assert(Number(b3Replay.ReplayId) === 1 && Number(b3Replay.TopGuildId) === Number(g.id), "3v3 battle replay");
  assert(b3Replay.GuildSimpleInfoMap && Object.keys(b3Replay.GuildSimpleInfoMap).length >= 2, "3v3 replay guild map");
  log("3V3 帮战：活动/报名/邀请/分路/回退/排行/日志/阵容/轮次/回放");

  // 3V3 配置驱动阶段与真实成员战力排行（非硬编码 2:1 或 2 行假榜）
  r = call("CSQueryGuildBattle3V3ActInfoReq", {});
  let b3ActReal = first(r);
  assert(b3ActReal.BigStage >= 1 && b3ActReal.BigStage <= 3 && b3ActReal.SmallStage >= 1 && b3ActReal.SmallStage <= 4, "3v3 stage derived from three_lane_arena config");
  assert(Number(b3ActReal.NextPhaseTimeMs) > Date.now(), "3v3 next phase time computed");
  assert(Number(b3ActReal.SelfRoundInfos[0].GuildInfos[0].WinRouteCount) + Number(b3ActReal.SelfRoundInfos[0].GuildInfos[1].WinRouteCount) === 3, "3v3 win route counts derived from real route powers");
  r = call("CSQueryGuildBattle3V3GroupRankReq", {});
  let b3GroupReal = first(r);
  assert(b3GroupReal.RankList.length >= 2 && Number(b3GroupReal.RankList[0].Score) >= Number(b3GroupReal.RankList[1].Score), "3v3 group rank sorted by real score");
  assert(Number(b3GroupReal.SelfRank.GuildSimple.GuildId) === Number(g.id), "3v3 self rank points to own guild");

  // ================= 仙门对决（GvGDuel）+ 宗门悬赏 + GvG 宝藏 + 修缮/护盾/捐献/飞升 =================
  r = call("CSQueryGvGDuelPersonalInfoReq", {});
  let duelP = first(r);
  const pChestRows = config.rawTable("gvgduel_tbgvgduelchest").filter(function (row) { return Number(row.group_id) === 101; });
  assert(duelP.ActId > 0 && duelP.ThemeId > 0 && Number(duelP.CurScore) > 0 && Number(duelP.DayNumber) >= 1 && Number(duelP.EndTimeMs) > Date.now(), "gvGDuel personal info real state");
  assert(duelP.RewardIdList.indexOf(110001) >= 0, "gvGDuel base chest eligibility from score threshold");
  assert(duelP.RewardIdList.every(function (id) {
    const row = pChestRows.find(function (r2) { return Number(r2.id) === Number(id); });
    return !!row && Number(row.score) <= Number(duelP.CurScore);
  }), "gvGDuel all eligible chests meet personal score threshold");
  const unqualifiedPersonalRow = pChestRows.find(function (row) { return Number(row.score) > Number(duelP.CurScore); });
  if (unqualifiedPersonalRow) {
    assert(duelP.RewardIdList.indexOf(Number(unqualifiedPersonalRow.id)) < 0, "gvGDuel ineligible personal chest excluded");
  }
  assert(duelP.AllianceChestIdList.indexOf(110001) >= 0, "gvGDuel base alliance chest eligibility from guild score");
  const acRowsAll = config.rawTable("gvgduel_tbgvgduelalliancechest").filter(function (row) { return Number(row.group_id) === 101; });
  assert(duelP.AllianceChestIdList.every(function (id) {
    const row = acRowsAll.find(function (r2) { return Number(r2.id) === Number(id); });
    return !!row && Number(row.score) <= Number(duelP.GuildScore);
  }), "gvGDuel all eligible alliance chests meet guild score threshold");
  const unqualifiedAllianceRow0 = acRowsAll.find(function (row) { return Number(row.score) > Number(duelP.GuildScore); });
  if (unqualifiedAllianceRow0) {
    assert(duelP.AllianceChestIdList.indexOf(Number(unqualifiedAllianceRow0.id)) < 0, "gvGDuel ineligible alliance chest excluded");
  }
  r = call("CSGetGvGDuelChestRewardReq", { ChestIdList: [110001] });
  assert(first(r).ChestIdList.indexOf(110001) >= 0 && first(r).Items.length > 0, "gvGDuel personal chest reward granted");
  r = call("CSGetGvGDuelChestRewardReq", { ChestIdList: [110001] });
  assert(first(r).ChestIdList.length === 0 && first(r).Items.length === 0, "gvGDuel personal chest not repeatable");
  r = call("CSGetGvGDuelChestRewardReq", { ChestIdList: [120001, 999999] });
  assert(first(r).ChestIdList.length === 0 && first(r).Items.length === 0, "gvGDuel invalid or other-group chest rejected");
  r = asB(function () { return call("CSQueryGvGDuelPersonalInfoReq", {}); });
  const bDuelP = first(r);
  const bUnqualifiedRow = pChestRows.find(function (row) { return Number(row.score) > Number(bDuelP.CurScore); });
  const bUnqualifiedId = bUnqualifiedRow ? Number(bUnqualifiedRow.id) : 999999;
  r = asB(function () { return call("CSGetGvGDuelChestRewardReq", { ChestIdList: [bUnqualifiedId] }); });
  assert(first(r).Items.length === 0 && first(r).ChestIdList.length === 0, "gvGDuel unqualified personal chest rejected for low-score member");
  r = call("CSGetGvGDuelAllianceChestRewardReq", { ChestId: 110001 });
  assert(first(r).ChestIdList.indexOf(110001) >= 0 && first(r).Items.length > 0 && Number(first(r).GuildScore) > 0, "gvGDuel alliance chest granted");
  r = call("CSGetGvGDuelAllianceChestRewardReq", { ChestId: 110001 });
  assert(first(r).ChestIdList.length === 0 && first(r).Items.length === 0, "gvGDuel alliance chest not repeatable");
  const curDuelGuildScore = Number(first(call("CSQueryGvGDuelPersonalInfoReq", {})).GuildScore) || 0;
  const highAllianceRow = config.rawTable("gvgduel_tbgvgduelalliancechest").find(function (row) {
    return Number(row.group_id) === 101 && Number(row.score) > curDuelGuildScore && Number(row.id) !== 110001;
  });
  const unqualifiedAllianceId = highAllianceRow ? Number(highAllianceRow.id) : 999999;
  r = call("CSGetGvGDuelAllianceChestRewardReq", { ChestId: unqualifiedAllianceId });
  assert(first(r).Items.length === 0 && first(r).ChestIdList.length === 0, "gvGDuel unqualified alliance chest rejected");
  r = call("CSQueryGvGDuelGuildInfoReq", {});
  let duelG = first(r);
  assert(Number(duelG.AttackGuildInfo.GuildId) === Number(g.id) && Number(duelG.DefendGuildInfo.GuildId) === enemyGuildId, "gvGDuel guild info real attack/defend guilds");
  assert(duelG.ResultList.length >= 1 && Number(duelG.GuildScore) > 0 && duelG.CanContribute === true, "gvGDuel guild info real score/results");
  r = call("CSQueryGvGDuelDailyResultReq", { DayNumber: 1 });
  let duelDaily = first(r);
  assert(Number(duelDaily.AttackGuildInfo.GuildId) === Number(g.id) && Number(duelDaily.DefendGuildInfo.GuildId) === enemyGuildId, "gvGDuel daily result real guilds");
  r = call("CSQueryGvGDuelWeeklyRankListReq", {});
  let duelRank = first(r);
  assert((duelRank.RankList || []).length >= 2 && Number(duelRank.SelfRank.RoleSimple.RoleId) === userId && Number(duelRank.SelfRank.CurScore) > 0, "gvGDuel weekly rank real members");
  assert(duelRank.RankList.every(function (x, i, arr) { return i === 0 || Number(arr[i - 1].CurScore) >= Number(x.CurScore); }), "gvGDuel weekly rank sorted by score");
  r = call("CSQueryEnemyGuildPositionReq", { GuildId: enemyGuildId });
  assert(Number(first(r).Position.X) > 0 && Number(first(r).Position.Y) > 0 && Number(first(r).Vwid) === 1 && Number(first(r).ServerId) === 1, "enemy guild position");

  // 宗门悬赏（Delegation）
  r = call("CSDelegationGuildInfoReq", {});
  let delInfo = first(r).DelegationInfos || [];
  assert(delInfo.length >= 2 && delInfo.some(function (x) { return Number(x.OwnerId) === userId; }), "delegation guild info lists real tasks");
  const delTask = delInfo.find(function (x) { return Number(x.OwnerId) === userId && Number(x.Status) !== 2; });
  const delTaskId = Number(delTask.Id);
  assert(delTaskId > 0 && Number(delTask.pos.X) > 0 && Number(delTask.pos.Y) > 0, "delegation task real pos");
  r = call("CSGetDelegationPosReq", { Id: delTaskId });
  assert(Number(first(r).pos.X) > 0 && Number(first(r).pos.Y) > 0, "get delegation pos");
  r = call("CSGetDelegationPosReq", { Id: 99999999 });
  assert(Number(first(r).pos.X) === 0, "nonexistent delegation pos empty");
  r = call("CSGenGuideDelegationReq", { IsGuide: true });
  const guideNodeId = Number(first(r).NodeId);
  assert(guideNodeId > 0 && Number(first(r).pos.X) > 0, "gen guide delegation");
  r = call("CSGenGuideDelegationReq", { IsGuide: true });
  assert(Number(first(r).NodeId) === guideNodeId, "guide delegation idempotent");
  r = call("CSSearchRandomDelegationPosReq", {});
  assert(Number(first(r).Pos.X) > 0, "search random delegation pos");
  r = call("CSAssistDelegationReq", { OwnerId: userId, Id: delTaskId });
  assert(first(r).isSuccess === false && first(r).Items.length === 0, "cannot assist own delegation");
  r = asB(function () { return call("CSAssistDelegationReq", { OwnerId: userId, Id: delTaskId }); });
  assert(first(r).isSuccess === true && first(r).Items.length > 0 && Number(first(r).AssistRoleId) === userIdB, "assist other member delegation");
  r = asB(function () { return call("CSAssistDelegationReq", { OwnerId: userId, Id: delTaskId }); });
  assert(first(r).isSuccess === false && first(r).Items.length === 0, "assist delegation not repeatable");
  r = call("CSStartDelegationReq", { Id: delTaskId });
  assert(find(r, "SCStartDelegationResp"), "start delegation for rob test");
  r = call("CSRobDelegationReq", { OwnerId: userId, Id: delTaskId, vwid: 1 });
  assert(first(r).Items.length === 0, "cannot rob own delegation");
  r = asB(function () { return call("CSRobDelegationReq", { OwnerId: userId, Id: delTaskId, vwid: 1 }); });
  assert(first(r).Items.length > 0 && Number(first(r).RobberRoleId) === userIdB && Number(first(r).NodeId) === delTaskId, "rob delegation success");
  r = asB(function () { return call("CSRobDelegationReq", { OwnerId: userId, Id: delTaskId, vwid: 1 }); });
  assert(first(r).Items.length === 0, "rob delegation not repeatable");
  const mainDel = (s.delegation.infos || []).find(function (x) { return Number(x.Id) === delTaskId; });
  assert(!!mainDel, "main delegation task persisted");
  mainDel.EndTsMs = Date.now() - 1000;
  r = call("CSCompleteDelegationReq", { Id: [delTaskId] });
  assert((s.delegation.logs || []).length >= 1, "delegation complete creates log");
  r = call("CSAddDelegationLogEmojiReq", { Id: delTaskId, EmojiId: 3, TargetRoleId: userIdB });
  assert(find(r, "SCAddDelegationLogEmojiResp") && (s.delegation.logs || []).some(function (l) { return Number(l.EmojiId) === 3; }), "add delegation log emoji persisted");

  // GvG 宝藏
  s.items["735"] = 1;
  r = call("CSOpenGvgTreasure", { IdentifyCfgId: 735 });
  let gvgEnt = first(r).GvgTreasureEntity || {};
  assert(Number(gvgEnt.UniqueId) > 0 && Number(gvgEnt.CfgId) > 0 && (gvgEnt.GvgTreasureSlots || []).length > 0 && Number(gvgEnt.Cp) > 0, "open gvg treasure consumes identify item and creates entity");
  const gvgUid = Number(gvgEnt.UniqueId);
  assert(Number(s.items["735"] || 0) === 0, "identify item consumed");
  r = call("CSOpenGvgTreasure", { IdentifyCfgId: 735 });
  assert(!Number(first(r).GvgTreasureEntity.UniqueId), "open gvg treasure without item rejected");
  r = call("CSOpenGvgTreasure", { IdentifyCfgId: 9999 });
  assert(!Number(first(r).GvgTreasureEntity.UniqueId), "invalid identify config rejected");
  r = call("CSPutOnGvgTreasure", { UniqueId: gvgUid });
  assert((first(r).GvgTreasureEntities || []).some(function (x) { return Number(x.UniqueId) === gvgUid && x.IsPutOn === true; }), "put on gvg treasure");
  r = call("CSTakeOffGvgTreasure", { UniqueId: gvgUid });
  assert(Number(first(r).GvgTreasureEntity.UniqueId) === gvgUid && first(r).GvgTreasureEntity.IsPutOn === false, "take off gvg treasure");
  r = call("CSLockGvgTreasure", { UniqueIds: [gvgUid], OpType: 1 });
  assert((first(r).GvgTreasureEntities || []).some(function (x) { return Number(x.UniqueId) === gvgUid && x.LockStatus === true; }), "lock gvg treasure");
  r = call("CSSellGvgTreasure", { UniqueIds: [gvgUid] });
  assert((first(r).UniqueIds || []).length === 0 && (first(r).Rewards || []).length === 0, "locked gvg treasure cannot be sold");
  r = call("CSLockGvgTreasure", { UniqueIds: [gvgUid], OpType: 0 });
  assert((first(r).GvgTreasureEntities || []).some(function (x) { return Number(x.UniqueId) === gvgUid && x.LockStatus === false; }), "unlock gvg treasure");
  r = call("CSSellGvgTreasure", { UniqueIds: [gvgUid] });
  assert((first(r).UniqueIds || []).indexOf(gvgUid) >= 0 && (first(r).Rewards || []).length > 0, "sell gvg treasure yields rewards");
  r = call("CSSellGvgTreasure", { UniqueIds: [gvgUid] });
  assert((first(r).UniqueIds || []).length === 0, "sold gvg treasure cannot be sold again");

  // 仙门修缮 / 护盾 / 捐献 / 功法标记 / 飞升
  r = call("CSGetGuildRepairRankInfoReq", {});
  let repInfo = first(r);
  assert(Number(repInfo.GuildInfo.GuildID) === Number(g.id) && Number(repInfo.RepairProgress) >= 0 && Number(repInfo.FeiShengTime) >= 0, "guild repair rank info");
  r = call("CSGetGuildRepairRankListReq", {});
  assert((first(r).Infos || []).some(function (x) { return Number(x.GuildID) === Number(g.id); }), "guild repair rank list includes guild");
  const repairBefore = Number(g.repairExp) || 0;
  const item3Before = Number(s.items["3"]) || 0;
  r = call("CSGuildRepairAddExpReq", {});
  let repAdd = first(r);
  assert(Number(repAdd.AddExp) > 0 && Number(repAdd.ReduceItemCount) > 0 && (repAdd.Items || []).length > 0 && Number(g.repairExp) > repairBefore && Number(s.items["3"]) < item3Before, "guild repair add exp consumes configured item and persists");
  // 道具不足不得增加修缮度
  s.items["3"] = 0;
  const repairAfterGood = Number(g.repairExp) || 0;
  r = call("CSGuildRepairAddExpReq", {});
  assert(Number(first(r).AddExp) === 0 && (first(r).Items || []).length === 0 && Number(g.repairExp) === repairAfterGood, "guild repair add exp rejected without item");
  // 仙门捐献
  s.items["3"] = 0;
  const donateBefore = Number(g.donateCount) || 0;
  r = call("CSGuildDonateReq", {});
  assert(Number(g.donateCount) === donateBefore, "guild donate rejected without item");
  s.items["3"] = 1000;
  const repairBeforeDonate = Number(g.repairExp) || 0;
  r = call("CSGuildDonateReq", {});
  assert(find(r, "SCGuildDonateResp") && Number(g.donateCount) === donateBefore + 1 && Number(g.repairExp) > repairBeforeDonate && Number(s.items["3"]) === 500, "guild donate consumes item and adds repair exp");
  // 护盾升级：条件不足拒绝；满足后升级成功
  g.repairExp = 0;
  if (!g.guildShield) g.guildShield = { lv: 1, hp: 0, lastUpdateMs: Date.now(), taskRewarded: [] };
  g.guildShield.lv = 1;
  g.guildShield.taskRewarded = [];
  g.shieldLv = 1;
  r = call("CSUpdateGuildShieldLv", {});
  assert(Number(first(r).SCError && first(r).SCError.ErrCode) !== 0 && Number(g.shieldLv) === 1, "guild shield upgrade rejected when requirement unmet");
  g.repairExp = 5000;
  r = call("CSUpdateGuildShieldLv", {});
  assert(Number(first(r).SCError && first(r).SCError.ErrCode) === 0 && Number(g.shieldLv) === 2, "guild shield upgrade succeeds");
  // 飞升：修缮未满拒绝；满进度可飞升
  g.repairExp = 0;
  g.feiSheng = false;
  g.feiShengTime = 0;
  r = call("CSGuildFeiSheng", {});
  assert(!g.feiSheng, "guild feisheng rejected before repair complete");
  g.repairExp = 5000;
  r = call("CSGuildFeiSheng", {});
  assert(g.feiSheng === true && Number(g.feiShengTime) > 0 && find(r, "SCGMForceGuildFeiShengResp"), "guild feisheng succeeds with full repair progress");
  // 功法标记
  r = call("CSGuildTechMarkReq", { TechNodeId: 1001, TechNodeType: 2 });
  assert(Number(first(r).TechNodeId) === 1001 && Number(first(r).TechNodeType) === 2 && Number(g.tech.markNodeId) === 1001, "guild tech mark persisted");
  log("仙门对决/宗门悬赏/GvG宝藏/修缮护盾捐献/功法标记/飞升");

  // ================= guild_handlers.loginPushes 登录推送 =================
  const stubApi = {
    store: store, config: config, proto: proto, world: worldState,
    addItem: function (st, id, n) { st.items[String(id)] = (Number(st.items[String(id)]) || 0) + n; },
    itemListPush: function (st) { return { name: "SCItemListResp", obj: { RoleId: st.player.roleId, ItemList: [] } }; },
    playerCombatScore: function (st) { return 2000; },
    roleSimpleStruct: function (st, online) { return { RoleId: st.player.roleId, Name: st.player.name, CombatScore: 2000, GuildId: st.guild ? Number(st.guild.id) || 0 : 0, GuildName: st.guild ? st.guild.name : "", Online: !!online }; },
    guildState: function (st) { return st.guild || null; },
    guildMembers: function (gg, st) { return gg ? (gg.members || []) : []; },
    guildById: function (gid) { return g && Number(g.id) === Number(gid) ? g : null; },
    allGuilds: function () { return [g]; },
    loadGuildRegistry: function () { return null; },
    persistGuildRegistry: function () {},
    guildNewActiveState: function () { return { daily: 0, weekly: 0 }; },
    applyToOtherPlayer: function () { return false; },
    offlinePlayerInfo: function (rid) { return (rid === userIdB) ? { key: saveKeyB, state: sb } : null; },
    guildBasicObj: function () { return {}; },
    selfGuildInfoObj: function () { return {}; },
    guildApplyList: function () { return []; },
    guildApplyInfoObj: function () { return {}; },
    guildLogPush: function () {},
    evaluateTasks: function () { return []; },
    taskChangedPush: function () { return null; }
  };
  const gh = createGuildHandlers(stubApi);
  const loginFrames = gh.loginPushes(s, ctx);
  assert(Array.isArray(loginFrames) && loginFrames.length >= 3, "guild loginPushes returns frames");
  loginFrames.forEach(function (f) {
    assert(!!proto.byName[f.name], "loginPushes frame known in proto: " + f.name);
    const b = proto.decodeMessage(f.name, proto.encodeMessage(f.name, f.obj || {}));
    assert(!!b, "loginPushes frame roundtrip " + f.name);
  });
  assert(loginFrames.some(function (f) { return f.name === "SCSpiritPoolInfoNewResp"; }) && loginFrames.some(function (f) { return f.name === "SCGuildCelebrationInfoResp"; }) && loginFrames.some(function (f) { return f.name === "SCQueryGuildFairyBoatResp"; }), "guild loginPushes includes spirit pool/celebration/fairyboat state");
  log("guild_handlers.loginPushes：登录推送灵池/庆典/飞舟/动员状态帧");

  // ================= 仙门管理 =================
  const saveKeyC = "u_" + (userId + 2) + "_s_1";
  const userIdC = userId + 2;
  let sc = null;
  store.runWithSave(saveKeyC, function () {
    sc = store.loadSave(saveKeyC, { userId: userIdC, serverId: 1, roleId: userIdC, name: "同门丙" });
    sc.items = Object.assign({}, sc.items, { 2: 100000 });
  });
  function asC(fn) {
    return store.runWithSave(saveKeyC, function () { return fn(sc); });
  }

  asC(function () { store.save(); });

  // 文本安全 / 推荐邀请 / 仙门内榜
  r = call("CSGuildCheckTextSafeReq", { Text: "仙门公告内容" });
  assert(first(r).IsSafe === true && first(r).Text === "仙门公告内容", "guild text safe ok");
  r = call("CSGuildCheckTextSafeReq", { Text: "x".repeat(400) });
  assert(first(r).IsSafe === false, "guild text too long rejected");
  r = call("CSGuildFetchSuggestPlayersReq", {});
  assert(first(r).Result === 0 && first(r).SuggestPlayers.some(function (x) { return Number(x.RoleId) === userIdC; }), "fetch suggest players");
  const sugC = first(r).SuggestPlayers.find(function (x) { return Number(x.RoleId) === userIdC; });
  assert(sugC && Number(sugC.BattleScore) > 1, "suggest player uses real combat score (not 1)");
  r = call("CSGuildInnerRankingQueryReq", { RankingType: 1 });
  assert(first(r).RankingInfos.length >= 2 && Number(first(r).RankingInfos[0].RoleSimpleInfo.RoleId) > 0, "guild inner ranking");
  log("文本安全/推荐邀请/仙门内榜");

  // 域外天魔 Boss：战备/移动/历史/世界伤害排行
  r = call("CSGvgGuildBossPrepareReq", { Vmid: 1, HardLevel: 2, TimeIdx: 1 });
  assert(find(r, "SCGvgGuildBossPrepareResp") && Number(s.gvgBoss.hardLevel) === 2, "gvg boss prepare");
  r = call("CSGvgGuildBossMoveReq", { Vmid: 1, PosX: 10, PosY: 20 });
  assert(Number(first(r).Vmid) === 1 && Number(s.gvgBoss.posX) === 10, "gvg boss move");
  s.gvgBoss.totalDamage = 1000000000000;
  s.gvgBoss.records = [{ roleId: userId, damage: 1000000000000 }];
  r = call("CSGvgGuildBossHistoryInfoReq", {});
  assert(Number(first(r).HistoryTotalDamage) === 1000000000000, "gvg boss history info");
  r = call("CSGvgGuildBossClaimHistoryRewardReq", { RewardIds: [] });
  assert(first(r).ClaimedRewardIds.length > 0 && Number(first(r).HistoryTotalDamage) === 1000000000000, "gvg boss claim history reward");
  r = call("CSGvgGuildBossWorldDamageRankReq", { Vwid: 1, StartIdx: 0, Count: 10 });
  assert(first(r).RankRows.length >= 1 && Number(first(r).SelfGuildRow.Damage) === 1000000000000, "gvg boss world damage rank");
  log("域外天魔 Boss：战备/移动/历史/历史领奖/世界伤害排行");

  // 投票
  r = call("CSCreateGuildVotingReq", { Title: "仙门活动时间", Options: { 1: "周六", 2: "周日" }, EndTime: Math.floor(Date.now() / 1000) + 3600, Multi: 0 });
  let voteInfo = first(r).Info;
  assert(Number(voteInfo.VotingId) > 0 && Number(voteInfo.RoleId) === userId, "voting created");
  const votingId = Number(voteInfo.VotingId);
  r = call("CSQueryGuildVotingsInfoReq", {});
  assert(first(r).Votings.length === 1 && Number(first(r).Votings[0].VotingId) === votingId, "voting query");
  r = call("CSGuildVoteReq", { VotingId: votingId, Options: [2] });
  let voteAfter = first(r).Info;
  assert(Number(voteAfter.VotingCount["2"]) === 1 && voteAfter.VotedPlayerCount === 1 && voteAfter.Voted.indexOf(2) >= 0, "voting vote self");
  asB(function () {
    const rb = call("CSGuildVoteReq", { VotingId: votingId, Options: [2] });
    assert(Number(first(rb).Info.VotingCount["2"]) === 2 && first(rb).Info.VotedPlayerCount === 2, "voting vote B");
  });
  r = call("CSDeleteGuildVotingReq", { VotingId: votingId });
  assert(first(r).Votings.length === 0, "voting deleted");
  log("投票：创建/查询/投票/删除");

  // 世界树
  s.items["990042"] = 50000;
  r = call("CSQueryCurrentWorldTreeInfoReq", {});
  let wtInfo = first(r);
  assert(Number(wtInfo.ActivityId) > 0 && Number(wtInfo.ServerTotalValue) >= 0, "world tree info");
  r = call("CSWorldTreeDonateReq", { Count: 20000, DonateItemId: 990042 });
  let wtDonate = first(r);
  assert(wtDonate.Count === 20000 && wtDonate.AddDonateExp === 20000 && wtDonate.SelfTotalDonate === 20000, "world tree donate");
  assert(wtDonate.ServerTotalValue >= 20000 && wtDonate.ServerLevel >= 1, "world tree total/level");
  assert(Number(s.items["990042"]) === 30000, "world tree consumes item");
  r = call("CSQueryWorldTreeDonateRankReq", { ActId: Number(wtDonate.ActivityId) });
  let wtRank = first(r);
  assert(wtRank.RankList.some(function (x) { return Number(x.RoleId) === userId && Number(x.Score) >= 20000; }), "world tree rank list");
  assert(Number(wtRank.SelfRole.RoleId) === userId && Number(wtRank.SelfRole.Score) >= 20000, "world tree self rank");
  r = call("CSQueryCurrentWorldTreeInfoReq", {});
  assert(Number(first(r).ServerTotalValue) >= 20000, "world tree total persisted");
  log("世界树：信息/捐献/排行");

  // 改名 / 微信信息 / 门派 / 加入条件
  const lingyuBeforeRename = Number(s.items["2"]) || 0;
  const newName = ("名" + String(userId)).slice(0, 6);
  r = call("CSChangeGuildNameReq", { GuildName: newName });
  assert(first(r).GuildInfo.GuildName === newName, "guild rename");
  assert((Number(s.items["2"]) || 0) === lingyuBeforeRename - 300, "guild rename cost");
  r = call("CSGuildSetWechatInfoReq", { WeChatInfo: "wx_group_123" });
  assert(first(r).Result === 0 && g.wechatInfo === "wx_group_123", "guild wechat info");
  r = call("CSGuildSetInitialSectReq", { GuildSect: 2 });
  assert(Number(first(r).GuildSect) === 2 && Number(first(r).GuildBannerColor) > 0, "guild initial sect");
  // 普通成员无权修改门派；已设置后不可重复设置，非法门派 ID 被拒绝
  r = asB(function () { return call("CSGuildSetInitialSectReq", { GuildSect: 4 }); });
  assert(Number(first(r).GuildSect) === 2, "non-manager cannot change initial sect");
  r = call("CSGuildChangeSectReq", { GuildSect: 99 });
  assert(first(r).Result === 1, "invalid sect id rejected");
  r = call("CSGuildChangeSectReq", { GuildSect: 3 });
  assert(first(r).Result === 0 && Number(g.sect) === 3, "guild change sect");
  r = call("CSGuildAlterJoinCondReq", { NeedApprove: true, BattleScoreRequirement: 123, RefuseApplyWhenFull: true, RoleJuLingZhenRequirement: 4 });
  assert(first(r).Result === 0 && g.needApprove === true && Number(g.joinBattleScoreRequirement) === 123 && g.refuseApplyWhenFull === true, "guild join cond");
  r = call("CSGuildShareReq", {});
  assert(first(r).Result === 0, "guild share");
  log("改名/微信/门派/加入条件/分享");

  // 职位自定义名称 / 自定义权限
  r = call("CSGuildEditPositionCustomNameReq", { PositionCustomNames: [{ Position: 10, CustomName: "门主" }, { Position: 12, CustomName: "弟子" }] });
  let posResp = first(r);
  assert(posResp.Error === 0 && posResp.PositionCustomNames.length === 2, "position custom names");
  r = call("CSGuildEditCustomAuthReq", { EditRoleIds: [userId], EditAuthInfos: [{ IsCustomEdit: true, EnableAuthIds: [1, 2] }] });
  assert(find(r, "SCGuildEditCustomAuthResp"), "edit custom auth resp");
  r = call("CSGuildCustomAuthQueryReq", {});
  let authQs = first(r);
  const authIdx = authQs.RoleSimpleInfo.findIndex(function (x) { return Number(x.RoleId) === userId; });
  assert(authIdx >= 0 && authQs.AuthInfoList[authIdx].IsCustomEdit === true && authQs.AuthInfoList[authIdx].EnableAuthIds.length === 2, "custom auth query");
  log("职位自定义名称/自定义权限");

  // 定时公告
  const sendTime = Math.floor(Date.now() / 1000) + 3600;
  r = call("CSGuildModifyScheduledInnerNoticeReq", { ScheduleTag: 0, InnerNotice: "今晚八点仙门集合", SendTimeSec: sendTime });
  assert(first(r).Error === 0, "scheduled notice create");
  r = call("CSGuildScheduledInnerNoticeQueryReq", {});
  let notices = first(r).Items;
  assert(notices.length === 1 && notices[0].InnerNotice === "今晚八点仙门集合" && Number(notices[0].ScheduleTag) > 0, "scheduled notice query");
  const tag = Number(notices[0].ScheduleTag);
  r = call("CSGuildModifyScheduledInnerNoticeReq", { ScheduleTag: tag, InnerNotice: "改期到九点", SendTimeSec: sendTime + 3600 });
  assert(first(r).Error === 0, "scheduled notice modify");
  r = call("CSGuildScheduledInnerNoticeQueryReq", {});
  assert(first(r).Items.length === 1 && first(r).Items[0].InnerNotice === "改期到九点", "scheduled notice updated");
  r = call("CSGuildCancelScheduledInnerNoticeReq", { ScheduleTag: tag });
  assert(first(r).Error === 0, "scheduled notice cancel");
  r = call("CSGuildScheduledInnerNoticeQueryReq", {});
  assert(first(r).Items.length === 0, "scheduled notice removed");
  log("定时公告：创建/查询/修改/取消");

  // 邀请 / 查看邀请 / 接受邀请
  // 普通成员无邀请权限；邀请不存在的角色应被拒绝
  r = asB(function () { return call("CSGuildInvitePlayerReq", { TargetRoleId: userIdC }); });
  assert(first(r).Result === 1, "regular member cannot invite player");
  r = call("CSGuildInvitePlayerReq", { TargetRoleId: 987654321 });
  assert(first(r).Result === 1, "invite nonexistent role rejected");
  r = call("CSGuildInvitePlayerReq", { TargetRoleId: userIdC });
  assert(first(r).Result === 0 && Number(first(r).TargetRoleId) === userIdC, "guild invite player");
  r = call("CSGuildViewInviteReq", { GuildId: g.id });
  assert(first(r).Result === 0 && Number(first(r).GuildId) === Number(g.id), "guild view invite");
  // 满员时即使持有邀请也必须拒绝（不可绕过人数上限）
  const origMembers = g.members.slice();
  const cap = Number((config.guildLevelRow(Math.max(0, (Number(g.level) || 1) - 1)) || {}).member) || 50;
  for (let i = g.members.length; i < cap; i++) g.members.push({ roleId: 880000 + i, position: 12, name: "占位" });
  r = asC(function () { return call("CSGuildAcceptInviteReq", { TargetGuildId: g.id }); });
  assert(first(r).Result === 3, "accept invite respects guild member limit even with invite");
  g.members = origMembers;
  r = asC(function () { return call("CSGuildAcceptInviteReq", { TargetGuildId: g.id }); });
  assert(first(r).Result === 0 && sc.guild && Number(sc.guild.id) === Number(g.id), "guild accept invite");
  assert(g.members.some(function (m) { return Number(m.roleId) === userIdC; }), "invited member joined guild");

  // 批量审核申请（先前申请留下的机器人申请一并同意）
  r = call("CSGuildHandleApplyPlayerBatchReq", { IsAccept: true });
  let batch = first(r);
  assert(batch.Result === 0 && batch.ApplyInfos.length === 0, "batch handle applies");
  assert(g.members.length >= 4, "batch accept added members");

  // 拒绝批量申请时清理申请人的 guildApply 记录，且普通成员无审批权限
  const saveKeyD = "u_" + (userId + 3) + "_s_1";
  const userIdD = userId + 3;
  let sd = null;
  store.runWithSave(saveKeyD, function () {
    sd = store.loadSave(saveKeyD, { userId: userIdD, serverId: 1, roleId: userIdD, name: "申请丁" });
    sd.items = Object.assign({}, sd.items, { 2: 100000 });
  });
  function asD(fn) { return store.runWithSave(saveKeyD, function () { return fn(sd); }); }
  asD(function () { call("CSGuildApplyJoinReq", { GuildId: g.id }); });
  assert(!!sd.guildApply && Number(sd.guildApply.guildId) === Number(g.id), "applicant D has guildApply");
  r = asB(function () { return call("CSGuildHandleApplyPlayerBatchReq", { IsAccept: false }); });
  assert(first(r).Result === 1, "regular member cannot handle apply batch");
  r = call("CSGuildHandleApplyPlayerBatchReq", { IsAccept: false });
  assert(first(r).Result === 0 && (g.applies || []).length === 0, "reject batch clears applies");
  const dApplyAfter = asD(function () { const cur = store.get(); return cur.guildApply || null; });
  assert(dApplyAfter === null, "reject batch clears applicant guildApply");

  // 被踢通知确认（无回包）
  callEmpty("CSGuildRemKickedNoticeReq", {});
  assert(Number(s.kickedNoticeAckAt) > 0, "rem kicked notice ack");
  log("邀请/接受邀请/批量审核/被踢通知");

  // 弹劾：同门乙 + 同门丙 联名达到过半门槛，门主转交
  asB(function () {
    const rb = call("CSGuildImpeachReq", {});
    assert(first(rb).Result === 0, "impeach vote recorded");
  });
  asC(function () {
    call("CSGuildImpeachReq", {});
  });
  assert(Number(g.presidentRoleId) === userIdB, "impeach transferred presidency");
  const newPres = g.members.find(function (m) { return Number(m.roleId) === userIdB; });
  assert(newPres && Number(newPres.position) === 1, "new president position set");
  log("弹劾：联名弹劾/门主转交");

  // 解散仙门（由新门主执行）
  r = asB(function () { return call("CSGuildDisbandReq", {}); });
  assert(first(r).Result === 0, "guild disband");
  assert(sb.guild === null, "disband clears member guild");
  log("仙门解散");

  // ================= 覆盖审计 =================
  const kw = [
    "GuildCelebration", "GuildFairyBoat", "AttackGuildFairyBoat",
    "GuildWeeklyStar", "GuildSingleBoss", "GuildBattle3V3", "GuildMobilize",
    "GuildBargainStore", "GuildFetchBargainStoreInfoReq",
    "GuildTake", "GuildTreasureFetchList", "GuildWeekBoss",
    "GuildVoting", "GuildVoteReq", "GuildImpeach", "WorldTree", "GuildDisband",
    "ChangeGuildName", "CustomAuth", "PositionCustomName", "ScheduledInnerNotice",
    "GuildInvitePlayerReq", "GuildViewInvite", "GuildAcceptInvite", "RemKickedNotice", "AlterJoinCond",
    "GuildChangeSect", "GuildSetInitialSect", "HandleApplyPlayerBatch", "GuildShareReq", "SetWechatInfo",
    "FetchSuggestPlayers", "CheckTextSafe", "InnerRankingQuery", "GvgGuildBossPrepare", "GvgGuildBossMove",
    "GvgGuildBossHistoryInfo", "GvgGuildBossClaimHistoryReward", "GvgGuildBossWorldDamageRank"
  ];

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
