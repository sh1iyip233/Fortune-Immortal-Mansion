"use strict";
/*
 * Isolated regression test for the BattleStage offline hook (挂机收益 / 葫芦).
 *
 * Covers:
 *  - fresh role at 1-1 has no hook running, but OfflineLimit is the 12h ms cap
 *  - clearing 1-1 starts lastOfflineUpdate = now with an empty offline list
 *  - clicking below one offline_rate cycle returns empty rewards WITHOUT
 *    resetting timers/history; later clicks include the accumulated time
 *  - reward output matches barrier_tbbarrier (offline_rate / offline_rewards /
 *    offline_rewards_reward_id), grants items and pushes SCItemListResp
 *  - cross-stage segment banking + sub-cycle remainder carry-over
 *  - 12h cap truncation both on claim and on stage pass
 *  - legacy save migration (stage 1002 / pass 1001 without lastOfflineUpdate)
 *  - unified BattleStageStruct across every response/push plus login push
 *  - every emitted frame is validated through protobuf encode/decode
 *
 * Usage: node test_battle_offline.js
 */

if (!process.env.ZH_DATA_DIR) {
  const __fs = require("fs");
  const __os = require("os");
  const __path = require("path");
  const __dir = __path.join(
    __os.tmpdir(),
    "zh-battle-offline-test-" + process.pid + "-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36)
  );
  process.env.ZH_DATA_DIR = __dir;
  process.on("exit", function () {
    try { __fs.rmSync(__dir, { recursive: true, force: true }); } catch (e) {}
  });
}
delete process.env.ZH_SANDBOX_MODE;

const fs = require("fs");
const path = require("path");
const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const config = require("./lib/config");
const accounts = require("./lib/accounts");
const battleStage = require("./lib/battle_stage");

const LIMIT = 12 * 3600 * 1000; // 43,200,000 ms
const realNow = Date.now;
let clock = realNow();
Date.now = function () { return clock; };

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) {
  console.log("  [ok] " + msg);
}
function advance(ms) {
  clock += ms;
}

function makeCtx(extra) {
  return Object.assign({
    log: function () {},
    journal: function () {}
  }, extra || {});
}

function call(saveKey, name, body) {
  return store.runWithSave(saveKey, function () {
    const frames = handlers.handle(makeCtx(), {
      name: name,
      body: body || {},
      msgId: proto.idByName(name) || 0,
      cSerialId: 1
    });
    assert(Array.isArray(frames) && frames.length > 0, name + " returned no frames");
    frames.forEach(function (f) {
      assert(f && typeof f.name === "string" && f.name.indexOf("SC") === 0, name + " emitted invalid frame " + JSON.stringify(f && f.name));
      const buf = proto.encodeMessage(f.name, f.obj || {});
      const back = proto.decodeMessage(f.name, buf);
      assert(back && typeof back === "object", name + " -> " + f.name + " proto decode failed");
    });
    return frames;
  });
}

function first(frames) {
  return frames[0].obj || {};
}
function findFrame(frames, name) {
  return frames.find(function (f) { return f.name === name; }) || null;
}

function newRole(uid, name) {
  clock = realNow();
  const saveKey = "u_" + uid + "_s_1";
  store.runWithSave(saveKey, function () {
    store.loadSave(saveKey, { userId: uid, serverId: 1, roleId: uid, name: name || ("离线测试" + uid) });
  });
  return saveKey;
}

function startAndPass(saveKey, roleId, stageId, reqIndex) {
  let f = call(saveKey, "CSBattleStageStartReq", {
    RoleId: roleId,
    BattleStageId: stageId,
    BattleTypeId: 1,
    ReqIndex: reqIndex || 1,
    Query: false
  });
  const start = first(f);
  assert(start.BattleId === stageId && start.BattleV2 && start.BattleV2.ReportUniqueId, "CSBattleStageStartReq " + stageId + " returns report id");
  f = call(saveKey, "CSFightCheckReq", {
    BattleId: stageId,
    BattleType: 1,
    ReportUniqueId: start.BattleV2.ReportUniqueId,
    IsPass: true
  });
  const passFrame = findFrame(f, "SCBattleStagePassResp");
  assert(passFrame, "CSFightCheckReq " + stageId + " returns SCBattleStagePassResp");
  return f;
}

function rewardNum(rewards, itemId) {
  const it = (rewards || []).find(function (r) { return Number(r.ItemId) === Number(itemId); });
  return it ? Number(it.ItemNum) : 0;
}

function checkInfoShape(info, label) {
  assert(info && typeof info === "object", label + " BattleStageInfo missing");
  assert(typeof info.CurBattleStageId === "number", label + " CurBattleStageId missing");
  assert(typeof info.PassBattleStageId === "number", label + " PassBattleStageId missing");
  assert(Array.isArray(info.BattleStageOfflineList), label + " BattleStageOfflineList missing");
  assert(typeof info.LastOfflineUpdate === "number", label + " LastOfflineUpdate missing");
  assert(Array.isArray(info.BossStory), label + " BossStory missing");
  assert(Array.isArray(info.RewardedBossStageId), label + " RewardedBossStageId missing");
  assert(info.PassedIds && typeof info.PassedIds === "object", label + " PassedIds missing");
  assert(typeof info.ReceivedMaxChapterId === "number", label + " ReceivedMaxChapterId missing");
}

function run() {
  // ---------------------------------------------------------------------
  // 1) Fresh role at 1-1: hook not started yet, OfflineLimit still 12h ms.
  // ---------------------------------------------------------------------
  const key1 = newRole(950001, "新号离线");
  const s1 = store.runWithSave(key1, function () { return store.get(); });
  s1.battle = s1.battle || {};
  assert(Number(s1.battle.pass) === 0 && Number(s1.battle.stage) === 1001, "fresh role starts at 1-1 (stage=1001 pass=0)");
  assert(!(Number(s1.battle.lastOfflineUpdate) > 0) && Array.isArray(s1.battle.offlineList) && s1.battle.offlineList.length === 0, "fresh role hook not started in save");

  let frames = call(key1, "CSBattleStageInfoReq", { RoleId: 950001 });
  let resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "CSBattleStageInfoReq OfflineLimit === 43200000 (got " + resp.OfflineLimit + ")");
  assert(resp.IsOpen === false, "fresh role IsOpen false before CSOpenBattleStageReq");
  checkInfoShape(resp.BattleStageInfo, "fresh CSBattleStageInfoReq");
  assert(resp.BattleStageInfo.CurBattleStageId === 1001 && resp.BattleStageInfo.PassBattleStageId === 0, "fresh Cur/Pass stage");
  assert(resp.BattleStageInfo.BattleStageOfflineList.length === 0, "fresh BattleStageOfflineList empty");
  assert(resp.BattleStageInfo.LastOfflineUpdate === clock, "fresh serialized LastOfflineUpdate === now");

  frames = call(key1, "CSOpenBattleStageReq", { RoleId: 950001 });
  resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "SCOpenBattleStageResp OfflineLimit === 43200000");
  checkInfoShape(resp.BattleStageInfo, "fresh SCOpenBattleStageResp");
  assert(resp.BattleStageInfo.CurBattleStageId === 1001, "open keeps stage 1001");

  // Even after waiting, a role that has not cleared 1-1 gets no rewards and
  // no timers are touched.
  advance(5 * 60 * 1000);
  const freshLu = s1.battle.lastOfflineUpdate;
  const freshPlo = s1.player.lastOffline;
  frames = call(key1, "CSGetBattleStageOfflineRewardsReq", { RoleId: 950001 });
  resp = first(frames);
  assert(frames.length === 1, "pre-1-1 claim returns single frame");
  assert(resp.OfflineLimit === LIMIT && resp.OfflineDuration === 0, "pre-1-1 claim OfflineDuration 0 / limit 12h ms");
  assert(Array.isArray(resp.OfflineRewards) && resp.OfflineRewards.length === 0, "pre-1-1 claim yields no rewards");
  assert(resp.BattleStageInfo.BattleStageOfflineList.length === 0, "pre-1-1 BattleStageOfflineList stays empty");
  assert(s1.battle.lastOfflineUpdate === freshLu && s1.player.lastOffline === freshPlo, "pre-1-1 claim does not mutate timers");
  log("fresh 1-1: hook not started, OfflineLimit=43200000, pre-clear claim empty without reset");

  // ---------------------------------------------------------------------
  // 2) First clear 1-1 -> 1-2 starts the hook at now with empty history.
  // ---------------------------------------------------------------------
  const key2 = newRole(950002, "通关离线");
  const s2 = store.runWithSave(key2, function () { return store.get(); });
  frames = startAndPass(key2, 950002, 1001, 1);
  advance(5000); // the 5s spent inside the 1-1 fight must not be banked
  const passFrame = findFrame(frames, "SCBattleStagePassResp");
  // Re-read post-pass state (startAndPass advanced clock only after returning,
  // so check persisted fields via a fresh pass call would be wrong; instead the
  // fight happened at pass time, which is `clock - 5000`).
  const passTime = clock - 5000;
  assert(passFrame.obj.OfflineLimit === LIMIT, "SCBattleStagePassResp OfflineLimit === 43200000");
  checkInfoShape(passFrame.obj.BattleStageInfo, "pass 1-1");
  assert(passFrame.obj.BattleStageInfo.CurBattleStageId === 1002 && passFrame.obj.BattleStageInfo.PassBattleStageId === 1001, "pass 1-1 advances to 1002");
  assert(passFrame.obj.BattleStageInfo.BattleStageOfflineList.length === 0, "first clear starts with empty offline list");
  assert(passFrame.obj.BattleStageInfo.LastOfflineUpdate === passTime, "first clear initializes lastOfflineUpdate = pass time");
  assert(passFrame.obj.BattleStageInfo.PassedIds && Object.keys(passFrame.obj.BattleStageInfo.PassedIds).length === 0, "manual pass 1-1 keeps PassedIds empty");
  assert(s2.battle.passedRewarded && s2.battle.passedRewarded["1:1001"] === true, "manual pass 1-1 marks passedRewarded to block duplicate hook reward");
  assert(!s2.battle.hookPassedIds || !Object.keys(s2.battle.hookPassedIds).length, "manual pass 1-1 does not queue hookPassedIds");
  assert(s2.battle.lastOfflineUpdate === passTime && s2.battle.offlineList.length === 0 && s2.battle.open === true, "pass 1-1 persists hook state");
  // Regression: requesting hook settlement after manual clear returns empty and never double-grants first-clear rewards.
  const inv57AfterManual = Number(s2.items["57"]) || 0;
  const inv80001AfterManual = Number(s2.items["80001"]) || 0;
  frames = call(key2, "CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  resp = first(frames);
  assert(Array.isArray(resp.PassedStageIds.BattleStageId) && resp.PassedStageIds.BattleStageId.length === 0, "settlement after manual pass returns empty PassedStageIds");
  assert(Array.isArray(resp.Rewards) && resp.Rewards.length === 0, "settlement after manual pass returns empty Rewards (no double first-clear)");
  assert(resp.TotalFightTime === 0, "settlement after manual pass returns TotalFightTime 0");
  assert(resp.BattleStageInfo.PassedIds && Object.keys(resp.BattleStageInfo.PassedIds).length === 0, "settlement after manual pass keeps PassedIds empty");
  assert((Number(s2.items["57"]) || 0) === inv57AfterManual && (Number(s2.items["80001"]) || 0) === inv80001AfterManual, "settlement after manual pass does not duplicate items");
  log("pass 1-1: starts hook at pass time, empty offline list, PassedIds empty & no double first-clear reward");

  // ---------------------------------------------------------------------
  // 3) < 60s claim does not reset; accumulated 70s claim pays stage 1002
  //    config reward, adds items, pushes SCItemListResp and resets timers.
  // ---------------------------------------------------------------------
  const row1002 = config.barrierRow(1002);
  const base1002 = config.pairsToItems(row1002.offline_rewards);
  assert(base1002.length === 2 && base1002[0].ItemId === 57 && base1002[0].ItemNum === 23 &&
    base1002[1].ItemId === 80001 && base1002[1].ItemNum === 109, "barrier 1002 offline_rewards config sanity");

  clock = passTime;
  advance(30000); // 30s at 1002
  const luBeforeEmpty = s2.battle.lastOfflineUpdate;
  const ploBeforeEmpty = s2.player.lastOffline;
  const inv57Before = Number(s2.items["57"]) || 0;
  const inv80001Before = Number(s2.items["80001"]) || 0;

  frames = call(key2, "CSGetBattleStageOfflineRewardsReq", { RoleId: 950002 });
  resp = first(frames);
  assert(frames.length === 1, "30s claim returns only the response frame (no item push)");
  assert(resp.OfflineLimit === LIMIT, "30s claim OfflineLimit === 43200000");
  assert(resp.OfflineDuration === 30000, "30s claim OfflineDuration === 30000 ms (got " + resp.OfflineDuration + ")");
  assert(Array.isArray(resp.OfflineRewards) && resp.OfflineRewards.length === 0, "30s claim OfflineRewards empty");
  assert(resp.BattleStageInfo.LastOfflineUpdate === luBeforeEmpty, "30s claim echoes unchanged LastOfflineUpdate");
  assert(resp.BattleStageInfo.BattleStageOfflineList.length === 0, "30s claim echoes unchanged offline list");
  assert(s2.battle.lastOfflineUpdate === luBeforeEmpty, "30s claim must NOT reset battle.lastOfflineUpdate");
  assert(s2.player.lastOffline === ploBeforeEmpty, "30s claim must NOT reset player.lastOffline");
  assert((Number(s2.items["57"]) || 0) === inv57Before && (Number(s2.items["80001"]) || 0) === inv80001Before, "30s claim grants no items");

  advance(40000); // 30s + 40s = 70s total
  frames = call(key2, "CSGetBattleStageOfflineRewardsReq", { RoleId: 950002 });
  resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "70s claim OfflineLimit === 43200000");
  assert(resp.OfflineDuration === 70000, "70s claim OfflineDuration === 70000 ms (got " + resp.OfflineDuration + ")");
  assert(Array.isArray(resp.OfflineRewards) && resp.OfflineRewards.length === 2, "70s claim yields 2 merged rewards");
  assert(rewardNum(resp.OfflineRewards, 57) === 23 && rewardNum(resp.OfflineRewards, 80001) === 109, "70s rewards = 1002 offline_rewards x1 (23x57, 109x80001)");
  const itemPush = findFrame(frames, "SCItemListResp");
  assert(itemPush && Array.isArray(itemPush.obj.ItemList), "successful claim pushes SCItemListResp");
  assert((Number(s2.items["57"]) || 0) - inv57Before === 23, "inventory 57 increased by 23");
  assert((Number(s2.items["80001"]) || 0) - inv80001Before === 109, "inventory 80001 increased by 109");
  assert(resp.BattleStageInfo.BattleStageOfflineList.length === 0 && resp.BattleStageInfo.LastOfflineUpdate === clock, "claim response BattleStageInfo reset to now/empty");
  assert(s2.battle.lastOfflineUpdate === clock && s2.battle.offlineList.length === 0 && s2.player.lastOffline === clock, "claim resets persisted hook timers");
  const disk2 = JSON.parse(fs.readFileSync(path.join(store.SAVES_DIR, key2 + ".json"), "utf8"));
  assert(disk2.battle.lastOfflineUpdate === clock && Array.isArray(disk2.battle.offlineList) && disk2.battle.offlineList.length === 0, "claim persists reset state to disk");

  // Immediate re-click cannot double-claim and keeps the reset timestamp.
  frames = call(key2, "CSGetBattleStageOfflineRewardsReq", { RoleId: 950002 });
  resp = first(frames);
  assert((resp.OfflineRewards || []).length === 0 && resp.OfflineDuration === 0, "immediate re-click after claim yields no rewards");
  assert(s2.battle.lastOfflineUpdate === clock && s2.player.lastOffline === clock, "re-click does not advance reset timestamps");
  log("accumulate without reset (30s -> 70s), config 1002 rewards, inventory + SCItemListResp, reset & anti double-claim");

  // ---------------------------------------------------------------------
  // 4) Cross-stage segment banking + sub-cycle remainder carry-over.
  //    Clear 1-1 at T0 -> idle 40s at 1002 -> clear 1002 (banks 40000ms)
  //    -> idle 30s at 1003 -> claim = 40000+30000 = 70000ms -> 1 cycle 1003.
  // ---------------------------------------------------------------------
  const key3 = newRole(950003, "跨关承接");
  const s3 = store.runWithSave(key3, function () { return store.get(); });
  frames = startAndPass(key3, 950003, 1001, 1);
  assert(s3.battle.stage === 1002 && s3.battle.pass === 1001, "role 3 at 1002");
  advance(40000);
  frames = call(key3, "CSBattleStageStartReq", { RoleId: 950003, BattleStageId: 1002, BattleTypeId: 1, ReqIndex: 2 });
  assert(first(frames).BattleId === 1002, "started stage 1002");
  frames = call(key3, "CSBattleStagePassReq", { RoleId: 950003, PassBattleStageId: 1002 });
  resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "CSBattleStagePassReq OfflineLimit === 43200000 (got " + resp.OfflineLimit + ")");
  checkInfoShape(resp.BattleStageInfo, "pass 1002");
  assert(resp.BattleStageInfo.CurBattleStageId === 1003 && resp.BattleStageInfo.PassBattleStageId === 1002, "advanced 1002 -> 1003");
  assert(resp.BattleStageInfo.BattleStageOfflineList.length === 1, "1002 elapsed time banked into offline list");
  assert(resp.BattleStageInfo.BattleStageOfflineList[0].BattleStageId === 1002 &&
    resp.BattleStageInfo.BattleStageOfflineList[0].OfflineDuration === 40000, "banked segment {1002, 40000ms}");
  assert(resp.BattleStageInfo.LastOfflineUpdate === clock, "live segment restarts at pass time");

  advance(30000); // 30s at 1003
  frames = call(key3, "CSGetBattleStageOfflineRewardsReq", { RoleId: 950003 });
  resp = first(frames);
  const row1003 = config.barrierRow(1003);
  const base1003 = config.pairsToItems(row1003.offline_rewards);
  assert(base1003[0].ItemId === 57 && base1003[0].ItemNum === 25 && base1003[1].ItemId === 80001 && base1003[1].ItemNum === 118, "barrier 1003 offline_rewards config sanity");
  assert(resp.OfflineLimit === LIMIT && resp.OfflineDuration === 70000, "cross-stage OfflineDuration = 70000ms");
  assert(rewardNum(resp.OfflineRewards, 57) === 25 && rewardNum(resp.OfflineRewards, 80001) === 118, "1002 40s + 1003 30s carries remainder into one 1003 cycle");

  // Direct fixture for the documented 1001 40s + 1002 30s = 70s example.
  const key4 = newRole(950004, "余数示例");
  const s4 = store.runWithSave(key4, function () { return store.get(); });
  s4.battle.open = true;
  s4.battle.pass = 1001;
  s4.battle.stage = 1002;
  s4.battle.offlineList = [{ stageId: 1001, duration: 40000 }];
  s4.battle.lastOfflineUpdate = clock - 30000;
  frames = call(key4, "CSGetBattleStageOfflineRewardsReq", { RoleId: 950004 });
  resp = first(frames);
  assert(resp.OfflineDuration === 70000, "1001 40s + 1002 30s OfflineDuration = 70000ms");
  assert(rewardNum(resp.OfflineRewards, 57) === 23 && rewardNum(resp.OfflineRewards, 80001) === 109, "1001 40s + 1002 30s pays one 1002 cycle");
  log("cross-stage banking + remainder carry-over (40s+30s=70s -> 1002/1003 cycle)");

  // ---------------------------------------------------------------------
  // 5) 12h cap truncation on claim and on stage pass.
  // ---------------------------------------------------------------------
  const key5 = newRole(950005, "上限截断");
  frames = startAndPass(key5, 950005, 1001, 1);
  advance(15 * 3600 * 1000); // 15h > 12h cap
  frames = call(key5, "CSGetBattleStageOfflineRewardsReq", { RoleId: 950005 });
  resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "15h idle OfflineLimit === 43200000");
  assert(resp.OfflineDuration === LIMIT, "15h idle OfflineDuration clamped to 43200000 (got " + resp.OfflineDuration + ")");
  const cycles12h = LIMIT / 60000; // 720
  assert(rewardNum(resp.OfflineRewards, 57) === 23 * cycles12h, "12h reward 57 = 23 * 720");
  assert(rewardNum(resp.OfflineRewards, 80001) === 109 * cycles12h, "12h reward 80001 = 109 * 720");

  const key6 = newRole(950006, "关卡推进截断");
  const s6 = store.runWithSave(key6, function () { return store.get(); });
  frames = startAndPass(key6, 950006, 1001, 1);
  advance(13 * 3600 * 1000);
  frames = call(key6, "CSBattleStageStartReq", { RoleId: 950006, BattleStageId: 1002, BattleTypeId: 1, ReqIndex: 2 });
  assert(first(frames).BattleId === 1002, "started 1002 for clamp test");
  frames = call(key6, "CSBattleStagePassReq", { RoleId: 950006, PassBattleStageId: 1002 });
  resp = first(frames);
  assert(resp.BattleStageInfo.BattleStageOfflineList.length === 1 &&
    resp.BattleStageInfo.BattleStageOfflineList[0].OfflineDuration === LIMIT, "stage pass clamps banked offline total to 43200000ms");
  assert(s6.battle.lastOfflineUpdate === clock, "clamped pass restarts lastOfflineUpdate at now");
  log("12h cap truncation on claim (720 cycles) and on stage pass banking");

  // ---------------------------------------------------------------------
  // 6) Legacy save migration: stage 1002 / pass 1001 without lastOfflineUpdate.
  // ---------------------------------------------------------------------
  clock = realNow();
  const legacyUid = 950007;
  const legacyKey = "u_" + legacyUid + "_s_1";
  const legacyPlayerOffline = clock - 120000; // 2 minutes ago
  const legacySave = {
    version: 2,
    createdAt: clock - 86400000,
    lastLogin: clock - 3600000,
    player: {
      userId: legacyUid, roleId: legacyUid, serverId: 1, name: "老存档",
      level: 1, realm: 1, combot: 0, createTime: clock - 86400000,
      lastOffline: legacyPlayerOffline
    },
    battle: {
      open: true, stage: 1002, pass: 1001,
      bossStory: [1001], rewardedBossStageIds: [1001], receivedMaxChapterId: 1
    }
  };
  fs.writeFileSync(path.join(store.SAVES_DIR, legacyKey + ".json"), JSON.stringify(legacySave));
  const sLeg = store.runWithSave(legacyKey, function () {
    return store.loadSave(legacyKey, { userId: legacyUid, serverId: 1 });
  });
  assert(sLeg.battle.lastOfflineUpdate === legacyPlayerOffline, "legacy migration falls back to valid player.lastOffline");
  assert(Array.isArray(sLeg.battle.offlineList) && sLeg.battle.offlineList.length === 0, "legacy migration initializes offlineList");
  frames = call(legacyKey, "CSBattleStageInfoReq", { RoleId: legacyUid });
  resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "legacy SCBattleStageInfoResp OfflineLimit === 43200000");
  checkInfoShape(resp.BattleStageInfo, "legacy info");
  assert(resp.BattleStageInfo.LastOfflineUpdate === legacyPlayerOffline, "legacy serialized LastOfflineUpdate = original player.lastOffline");
  assert(resp.BattleStageInfo.BossStory.join(",") === "1001", "legacy BossStory preserved");
  assert(resp.BattleStageInfo.RewardedBossStageId.join(",") === "1001", "legacy RewardedBossStageId preserved");
  assert(resp.BattleStageInfo.ReceivedMaxChapterId === 1, "legacy ReceivedMaxChapterId preserved");
  assert(resp.BattleStageInfo.PassedIds && Object.keys(resp.BattleStageInfo.PassedIds).length === 0, "legacy save PassedIds is empty (does not derive from pass)");
  // Legacy save with passedRewarded already set must also serialize PassedIds as {}.
  const legacyRewUid = 950011;
  const legacyRewKey = "u_" + legacyRewUid + "_s_1";
  fs.writeFileSync(path.join(store.SAVES_DIR, legacyRewKey + ".json"), JSON.stringify({
    version: 2,
    createdAt: clock - 86400000,
    lastLogin: clock - 3600000,
    player: {
      userId: legacyRewUid, roleId: legacyRewUid, serverId: 1, name: "老存档已领",
      level: 1, realm: 1, combot: 0, createTime: clock - 86400000,
      lastOffline: legacyPlayerOffline
    },
    battle: {
      open: true, stage: 1002, pass: 1001,
      passedRewarded: { "1:1001": true },
      lastOfflineUpdate: legacyPlayerOffline, offlineList: []
    }
  }));
  const sLegRew = store.runWithSave(legacyRewKey, function () {
    return store.loadSave(legacyRewKey, { userId: legacyRewUid, serverId: 1 });
  });
  assert(sLegRew.battle.hookPassedIds && typeof sLegRew.battle.hookPassedIds === "object" && Object.keys(sLegRew.battle.hookPassedIds).length === 0, "legacy save initializes empty hookPassedIds");
  frames = call(legacyRewKey, "CSBattleStageInfoReq", { RoleId: legacyRewUid });
  resp = first(frames);
  assert(resp.BattleStageInfo.PassedIds && Object.keys(resp.BattleStageInfo.PassedIds).length === 0, "legacy save with passedRewarded also serializes PassedIds empty");
  frames = call(legacyKey, "CSGetBattleStageOfflineRewardsReq", { RoleId: legacyUid });
  resp = first(frames);
  assert(resp.OfflineDuration === 120000, "legacy 2min OfflineDuration = 120000ms");
  assert(rewardNum(resp.OfflineRewards, 57) === 46 && rewardNum(resp.OfflineRewards, 80001) === 218, "legacy 2min claim = 2 cycles of 1002");

  // Legacy saves with invalid player.lastOffline (0 or future) start at now.
  const badUid = 950008;
  const badKey = "u_" + badUid + "_s_1";
  fs.writeFileSync(path.join(store.SAVES_DIR, badKey + ".json"), JSON.stringify({
    version: 2, createdAt: clock - 3600000, lastLogin: clock - 3600000,
    player: { userId: badUid, roleId: badUid, serverId: 1, name: "坏时间", level: 1, realm: 1, lastOffline: clock + 60000 },
    battle: { open: true, stage: 1002, pass: 1001 }
  }));
  const sBad = store.runWithSave(badKey, function () {
    return store.loadSave(badKey, { userId: badUid, serverId: 1 });
  });
  assert(sBad.battle.lastOfflineUpdate === clock, "legacy future player.lastOffline falls back to now");

  const zeroUid = 950009;
  const zeroKey = "u_" + zeroUid + "_s_1";
  fs.writeFileSync(path.join(store.SAVES_DIR, zeroKey + ".json"), JSON.stringify({
    version: 2, createdAt: clock - 3600000, lastLogin: clock - 3600000,
    player: { userId: zeroUid, roleId: zeroUid, serverId: 1, name: "零时间", level: 1, realm: 1, lastOffline: 0 },
    battle: { open: true, stage: 1002, pass: 1001 }
  }));
  const sZero = store.runWithSave(zeroKey, function () {
    return store.loadSave(zeroKey, { userId: zeroUid, serverId: 1 });
  });
  assert(sZero.battle.lastOfflineUpdate === clock, "legacy zero player.lastOffline falls back to now");
  log("legacy save migration (player.lastOffline fallback / now / field preservation)");

  // ---------------------------------------------------------------------
  // 7) Unified BattleStageStruct across every handler + login push.
  // ---------------------------------------------------------------------
  const key7 = newRole(950010, "统一序列化");
  const s7 = store.runWithSave(key7, function () { return store.get(); });
  s7.battle.open = true;
  s7.battle.stage = 1002;
  s7.battle.pass = 1001;
  s7.battle.bossStory = [1001];
  s7.battle.rewardedBossStageIds = [1001];
  s7.battle.receivedMaxChapterId = 1;
  s7.battle.lastOfflineUpdate = clock;
  s7.battle.offlineList = [{ stageId: 1002, duration: 120000 }];

  function assertUnifiedInfo(info, label) {
    checkInfoShape(info, label);
    assert(info.CurBattleStageId === 1002 && info.PassBattleStageId === 1001, label + " Cur/Pass");
    assert(info.BattleStageOfflineList.length === 1 && info.BattleStageOfflineList[0].BattleStageId === 1002 &&
      info.BattleStageOfflineList[0].OfflineDuration === 120000, label + " offline list");
    assert(info.LastOfflineUpdate === clock, label + " LastOfflineUpdate");
    assert(info.BossStory.join(",") === "1001", label + " BossStory");
    assert(info.RewardedBossStageId.join(",") === "1001", label + " RewardedBossStageId");
    assert(info.ReceivedMaxChapterId === 1, label + " ReceivedMaxChapterId");
    assert(info.PassedIds && typeof info.PassedIds === "object" && Object.keys(info.PassedIds).length === 0, label + " PassedIds empty");
  }

  frames = call(key7, "CSBattleStageInfoReq", { RoleId: 950010 });
  resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "unified info OfflineLimit === 43200000");
  assertUnifiedInfo(resp.BattleStageInfo, "CSBattleStageInfoReq");

  frames = call(key7, "CSOpenBattleStageReq", { RoleId: 950010 });
  resp = first(frames);
  assert(resp.OfflineLimit === LIMIT, "unified open OfflineLimit === 43200000");
  assertUnifiedInfo(resp.BattleStageInfo, "CSOpenBattleStageReq");

  // CSBattenHookStartReq returns SCFight... + SCBattleStageInfoResp.
  frames = call(key7, "CSBattleHookStartReq", { RoleId: 950010, BattleStageId: 1002, Query: true });
  const hookInfoFrame = findFrame(frames, "SCBattleStageInfoResp");
  assert(hookInfoFrame, "CSBattleHookStartReq pushes SCBattleStageInfoResp");
  assert(hookInfoFrame.obj.OfflineLimit === LIMIT, "CSBattleHookStartReq OfflineLimit === 43200000");
  assertUnifiedInfo(hookInfoFrame.obj.BattleStageInfo, "CSBattleHookStartReq");

  // pve_misc (boss story / boss stage reward) uses the same serializer.
  frames = call(key7, "CSWatchBossStoryReq", { StageId: 1001 });
  resp = first(frames);
  assertUnifiedInfo(resp.BattleStageInfo, "CSWatchBossStoryReq");

  frames = call(key7, "CSGetBossStageRewardReq", { StageId: 1001 });
  resp = first(frames);
  assertUnifiedInfo(resp.BattleStageInfo, "CSGetBossStageRewardReq");

  // growth_battle passed battle reward also carries the unified serializer.
  frames = call(key7, "CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  resp = first(frames);
  assertUnifiedInfo(resp.BattleStageInfo, "CSBattleStageGetPassedBattleRewardReq");
  assert(Array.isArray(resp.PassedStageIds.BattleStageId) && resp.PassedStageIds.BattleStageId.length === 0, "CSBattleStageGetPassedBattleRewardReq empty claim PassedStageIds");
  assert(Array.isArray(resp.Rewards) && resp.Rewards.length === 0, "CSBattleStageGetPassedBattleRewardReq empty claim Rewards");

  // Login push: fresh account CSLogin must include SCBattleStageInfoResp with
  // OfflineLimit 43200000 and stay encodable with SCLoginComplete last.
  const reg = accounts.register({ username: "offline_login", password: "test1234", nickname: "离线登录" });
  assert(reg.status === 200 && reg.body && reg.body.ok === true, "register temp account for login push test");
  const loginUid = Number(reg.body.userId);
  const session = {
    authed: true, userId: loginUid, username: "offline_login", nickname: "离线登录",
    token: String(reg.body.token || ""), reLoginToken: "", serverId: 0, roleId: 0,
    saveKey: null, sSerialId: 0, shopInfoPushes: 0
  };
  const loginCtx = makeCtx({
    ws: null,
    session: session,
    isRoleOnline: function () { return false; },
    pushToRole: function () { return 0; },
    pushToAll: function () { return 0; },
    kickUserSessions: function () {}
  });
  const loginFrames = handlers.handle(loginCtx, {
    name: "CSLogin",
    body: { ServerId: 1, UserId: loginUid, RoleId: 0, ClientTS: clock, ClientPlatform: "windows" },
    msgId: proto.idByName("CSLogin"),
    cSerialId: 1
  });
  assert(Array.isArray(loginFrames) && loginFrames.length > 20, "CSLogin returns full login batch");
  loginFrames.forEach(function (f) {
    const buf = proto.encodeMessage(f.name, f.obj || {});
    const back = proto.decodeMessage(f.name, buf);
    assert(back && typeof back === "object", "CSLogin frame " + f.name + " decode failed");
  });
  const loginBattle = findFrame(loginFrames, "SCBattleStageInfoResp");
  assert(loginBattle, "CSLogin must push SCBattleStageInfoResp");
  assert(loginBattle.obj.OfflineLimit === LIMIT, "login SCBattleStageInfoResp OfflineLimit === 43200000");
  checkInfoShape(loginBattle.obj.BattleStageInfo, "login SCBattleStageInfoResp");
  assert(loginBattle.obj.BattleStageInfo.CurBattleStageId === 1001 && loginBattle.obj.BattleStageInfo.BattleStageOfflineList.length === 0, "login push fresh role info");
  assert(loginFrames[loginFrames.length - 1].name === "SCLoginComplete", "CSLogin still ends with SCLoginComplete");

  // ReLogin reconnect push also syncs BattleStage.
  const loginRespFrame = findFrame(loginFrames, "SCLoginResp");
  const reLoginToken = String((loginRespFrame.obj || {}).ReLoginToken || "");
  const reSession = {
    authed: false, userId: 0, username: "", nickname: "", token: "", reLoginToken: "",
    serverId: 0, roleId: 0, saveKey: null, sSerialId: 0, shopInfoPushes: 0
  };
  const reCtx = makeCtx({
    ws: null, session: reSession,
    isRoleOnline: function () { return false; },
    pushToRole: function () { return 0; },
    pushToAll: function () { return 0; },
    kickUserSessions: function () {}
  });
  const reFrames = handlers.handle(reCtx, {
    name: "CSReLogin",
    body: { RoleId: Number(loginRespFrame.obj.RoleId), ReLoginToken: reLoginToken },
    msgId: proto.idByName("CSReLogin"),
    cSerialId: 2
  });
  reFrames.forEach(function (f) {
    const buf = proto.encodeMessage(f.name, f.obj || {});
    const back = proto.decodeMessage(f.name, buf);
    assert(back && typeof back === "object", "CSReLogin frame " + f.name + " decode failed");
  });
  const reBattle = findFrame(reFrames, "SCBattleStageInfoResp");
  assert(reBattle && reBattle.obj.OfflineLimit === LIMIT, "CSReLogin pushes SCBattleStageInfoResp with OfflineLimit 43200000");

  // Regression: legacy saves (pass=1001, stage=1002, with or without passedRewarded)
  // must push PassedIds={} on login so the client never enters the hook-reward popup loop.
  [
    { user: "leg_plain", label: "legacy login without passedRewarded", passedRewarded: null },
    { user: "leg_rew", label: "legacy login with passedRewarded", passedRewarded: { "1:1001": true } }
  ].forEach(function (tc) {
    const regL = accounts.register({ username: tc.user, password: "test1234", nickname: "老号登录" });
    assert(regL.status === 200 && regL.body && regL.body.ok === true, tc.label + " register");
    const uidL = Number(regL.body.userId);
    const saveKeyL = "u_" + uidL + "_s_1";
    const saveObj = {
      version: 2,
      createdAt: clock - 86400000,
      lastLogin: clock - 3600000,
      player: {
        userId: uidL, roleId: uidL, serverId: 1, name: "老号" + uidL,
        level: 1, realm: 1, combot: 0, createTime: clock - 86400000,
        lastOffline: clock - 60000
      },
      battle: {
        open: true, stage: 1002, pass: 1001,
        bossStory: [1001], rewardedBossStageIds: [1001], receivedMaxChapterId: 1,
        lastOfflineUpdate: clock - 60000, offlineList: []
      }
    };
    if (tc.passedRewarded) saveObj.battle.passedRewarded = tc.passedRewarded;
    fs.writeFileSync(path.join(store.SAVES_DIR, saveKeyL + ".json"), JSON.stringify(saveObj));
    const sessL = {
      authed: true, userId: uidL, username: tc.user, nickname: "老号登录",
      token: String(regL.body.token || ""), reLoginToken: "", serverId: 0, roleId: 0,
      saveKey: null, sSerialId: 0, shopInfoPushes: 0
    };
    const ctxL = makeCtx({
      ws: null, session: sessL,
      isRoleOnline: function () { return false; },
      pushToRole: function () { return 0; },
      pushToAll: function () { return 0; },
      kickUserSessions: function () {}
    });
    const framesL = handlers.handle(ctxL, {
      name: "CSLogin",
      body: { ServerId: 1, UserId: uidL, RoleId: 0, ClientTS: clock, ClientPlatform: "windows" },
      msgId: proto.idByName("CSLogin"),
      cSerialId: 1
    });
    framesL.forEach(function (f) {
      const buf = proto.encodeMessage(f.name, f.obj || {});
      const back = proto.decodeMessage(f.name, buf);
      assert(back && typeof back === "object", tc.label + " frame " + f.name + " decode failed");
    });
    const bfL = findFrame(framesL, "SCBattleStageInfoResp");
    assert(bfL, tc.label + " pushes SCBattleStageInfoResp");
    assert(bfL.obj.BattleStageInfo.CurBattleStageId === 1002 && bfL.obj.BattleStageInfo.PassBattleStageId === 1001, tc.label + " keeps progress 1002/1001");
    assert(bfL.obj.BattleStageInfo.PassedIds && Object.keys(bfL.obj.BattleStageInfo.PassedIds).length === 0, tc.label + " PassedIds is {}");
  });

  // ---------------------------------------------------------------------
  // 8) Hook background battle (CSBattleStageBattleBackgroundReq) + settlement.
  // ---------------------------------------------------------------------
  const key8 = newRole(950020, "托管自动战斗");
  const s8 = store.runWithSave(key8, function () { return store.get(); });

  // Defeat: fresh role cannot beat stage 1001 (defender 120000 > starter 2650).
  frames = call(key8, "CSBattleStageBattleBackgroundReq", { RoleId: 950020, BattleTypeId: 1, BattleStageId: 1001, ReqIndex: 1 });
  const bgLose = first(frames);
  assert(bgLose.ErrorCode === 0, "background defeat returns ErrorCode 0");
  assert(bgLose.resp && bgLose.resp.WinTeamId === 2, "background defeat sets resp.WinTeamId = 2");
  assert(bgLose.BattleStageId === 1001 && bgLose.BattleTypeId === 1, "background defeat echoes stage/type id");
  assert(bgLose.BattleStageInfo.CurBattleStageId === 1001 && bgLose.BattleStageInfo.PassBattleStageId === 0, "background defeat does not advance stage/pass");
  assert(bgLose.BattleStageInfo.PassedIds && Object.keys(bgLose.BattleStageInfo.PassedIds).length === 0, "background defeat keeps PassedIds empty");

  // Boost combat so background battle wins stages 1001 and 1002.
  store.runWithSave(key8, function () {
    const st = store.get();
    st.fairies = [0, 1, 2, 3, 4].map(function () {
      return { cfgId: 81000, level: 33, star: 10, starStage: 10, realm: 33, honorLvl: 10, talentUsedTokens: 5000 };
    });
  });

  // Regression: invalid / out-of-range / non-main_stage background requests must not mutate state
  // and must return ErrorCode=0 + resp.WinTeamId=2 so client BattleAutoFight stops cleanly.
  [
    { label: "nonexistent stage 999999", body: { RoleId: 950020, BattleTypeId: 1, BattleStageId: 999999, ReqIndex: 11 } },
    { label: "skip ahead stage 1005 from 1-1", body: { RoleId: 950020, BattleTypeId: 1, BattleStageId: 1005, ReqIndex: 12 } },
    { label: "invalid stage 999", body: { RoleId: 950020, BattleTypeId: 1, BattleStageId: 999, ReqIndex: 13 } },
    { label: "non-main_stage type 6", body: { RoleId: 950020, BattleTypeId: 6, BattleStageId: 10001, ReqIndex: 14 } }
  ].forEach(function (tc) {
    frames = call(key8, "CSBattleStageBattleBackgroundReq", tc.body);
    const rj = first(frames);
    assert(rj.ErrorCode === 0 && rj.resp && rj.resp.WinTeamId === 2, tc.label + " returns ErrorCode 0 + WinTeamId 2");
    assert(rj.BattleStageInfo.CurBattleStageId === 1001 && rj.BattleStageInfo.PassBattleStageId === 0, tc.label + " does not advance progress");
    assert(rj.BattleStageInfo.PassedIds && Object.keys(rj.BattleStageInfo.PassedIds).length === 0, tc.label + " keeps PassedIds empty");
    assert(!s8.battle.hookPassedIds["1"] && !s8.battle.hookStartTime["1"], tc.label + " does not write main_stage hook queues");
    assert(!s8.battle.hookPassedIds["6"] && !s8.battle.hookStartTime["6"], tc.label + " does not write non-main_stage hook queues");
  });

  frames = call(key8, "CSBattleStageBattleBackgroundReq", { RoleId: 950020, BattleTypeId: 1, BattleStageId: 1001, ReqIndex: 2 });
  let bgWin = first(frames);
  assert(bgWin.ErrorCode === 0 && bgWin.resp && bgWin.resp.WinTeamId === 1, "background win returns ErrorCode 0 + WinTeamId 1");
  assert(bgWin.BattleStageId === 1001 && bgWin.BattleTypeId === 1, "background win echoes stage/type id");
  assert(bgWin.BattleStageInfo.CurBattleStageId === 1002 && bgWin.BattleStageInfo.PassBattleStageId === 1001, "background win advances 1001 -> 1002");
  const bgPassed1 = bgWin.BattleStageInfo.PassedIds["1"] || bgWin.BattleStageInfo.PassedIds[1];
  assert(bgPassed1 && bgPassed1.BattleStageId.indexOf(1001) >= 0, "background win records 1001 in PassedIds[1]");
  assert(Array.isArray(s8.battle.hookPassedIds["1"]) && s8.battle.hookPassedIds["1"].indexOf(1001) >= 0, "background win stores 1001 in hookPassedIds[1]");
  assert(Number(s8.battle.hookStartTime["1"]) > 0, "background win sets hookStartTime[1]");

  // Duplicate background pass for same stage does not duplicate hookPassedIds entry.
  frames = call(key8, "CSBattleStageBattleBackgroundReq", { RoleId: 950020, BattleTypeId: 1, BattleStageId: 1001, ReqIndex: 3 });
  assert(s8.battle.hookPassedIds["1"].filter(function (x) { return x === 1001; }).length === 1, "hookPassedIds dedupes repeated stage id");

  // Advance clock 12s, then also win 1002.
  advance(12000);
  frames = call(key8, "CSBattleStageBattleBackgroundReq", { RoleId: 950020, BattleTypeId: 1, BattleStageId: 1002, ReqIndex: 4 });
  bgWin = first(frames);
  assert(bgWin.ErrorCode === 0 && bgWin.resp.WinTeamId === 1, "background win 1002 succeeds");
  assert(bgWin.BattleStageInfo.CurBattleStageId === 1003 && bgWin.BattleStageInfo.PassBattleStageId === 1002, "background win advances 1002 -> 1003");
  const bgPassed2 = bgWin.BattleStageInfo.PassedIds["1"] || bgWin.BattleStageInfo.PassedIds[1];
  assert(bgPassed2 && bgPassed2.BattleStageId.indexOf(1001) >= 0 && bgPassed2.BattleStageId.indexOf(1002) >= 0, "PassedIds[1] accumulates hook pending stages");

  // Claim hook rewards: returns claimed ids, rewards, TotalFightTime, and response PassedIds is cleared.
  const inv57BeforeHook = Number(s8.items["57"]) || 0;
  advance(3000); // total elapsed since hookStartTime = 15000ms
  frames = call(key8, "CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  let claim = first(frames);
  assert(claim.BattleTypeId === 1, "hook claim BattleTypeId 1");
  assert(claim.PassedStageIds && Array.isArray(claim.PassedStageIds.BattleStageId), "hook claim PassedStageIds present");
  assert(claim.PassedStageIds.BattleStageId.join(",") === "1001,1002", "hook claim returns sorted claimed stage ids (got " + claim.PassedStageIds.BattleStageId.join(",") + ")");
  const r1001 = config.pairsToItems(config.barrierRow(1001).rewards);
  const r1002 = config.pairsToItems(config.barrierRow(1002).rewards);
  const exp57 = r1001.find(function (x) { return x.ItemId === 57; }).ItemNum + r1002.find(function (x) { return x.ItemId === 57; }).ItemNum;
  assert(rewardNum(claim.Rewards, 57) === exp57, "hook claim rewards sum barrier 1001+1002 rewards (57 x " + exp57 + ")");
  assert(claim.TotalFightTime === 15000, "hook claim TotalFightTime = elapsed ms (15000, got " + claim.TotalFightTime + ")");
  assert(claim.BattleStageInfo.PassedIds && Object.keys(claim.BattleStageInfo.PassedIds).length === 0, "hook claim response BattleStageInfo.PassedIds cleared");
  assert(!s8.battle.hookPassedIds["1"], "hookPassedIds[1] deleted after claim");
  assert(!s8.battle.hookStartTime["1"], "hookStartTime[1] deleted after claim");
  assert(s8.battle.passedRewarded["1:1001"] === true && s8.battle.passedRewarded["1:1002"] === true, "hook claim marks passedRewarded for claimed stages");
  assert((Number(s8.items["57"]) || 0) - inv57BeforeHook === exp57, "hook claim items granted to inventory");
  assert(!!findFrame(frames, "SCItemListResp"), "hook claim with rewards pushes SCItemListResp");

  // Second claim returns empty rewards/ids/time and does not duplicate items.
  const inv57AfterHook = Number(s8.items["57"]) || 0;
  frames = call(key8, "CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  claim = first(frames);
  assert(Array.isArray(claim.PassedStageIds.BattleStageId) && claim.PassedStageIds.BattleStageId.length === 0, "second hook claim returns empty PassedStageIds");
  assert(Array.isArray(claim.Rewards) && claim.Rewards.length === 0, "second hook claim returns empty Rewards");
  assert(claim.TotalFightTime === 0, "second hook claim returns TotalFightTime 0");
  assert(claim.BattleStageInfo.PassedIds && Object.keys(claim.BattleStageInfo.PassedIds).length === 0, "second hook claim keeps PassedIds empty");
  assert((Number(s8.items["57"]) || 0) === inv57AfterHook, "second hook claim does not duplicate items");

  // Regression: replaying an already claimed stage via background request must not revive PassedIds or hookStartTime.
  frames = call(key8, "CSBattleStageBattleBackgroundReq", { RoleId: 950020, BattleTypeId: 1, BattleStageId: 1001, ReqIndex: 5 });
  const bgReplay = first(frames);
  assert(bgReplay.ErrorCode === 0 && bgReplay.resp && bgReplay.resp.WinTeamId === 1, "replay background 1001 returns WinTeamId 1 without error");
  assert(bgReplay.BattleStageInfo.CurBattleStageId === 1003 && bgReplay.BattleStageInfo.PassBattleStageId === 1002, "replay background 1001 does not move progress backwards");
  assert(bgReplay.BattleStageInfo.PassedIds && Object.keys(bgReplay.BattleStageInfo.PassedIds).length === 0, "replay background 1001 does not revive PassedIds");
  assert(!s8.battle.hookPassedIds["1"] && !s8.battle.hookStartTime["1"], "replay background 1001 does not write hook queues");
  frames = call(key8, "CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  claim = first(frames);
  assert((claim.PassedStageIds.BattleStageId || []).length === 0 && (claim.Rewards || []).length === 0 && claim.TotalFightTime === 0, "settlement after replay background 1001 is empty with TotalFightTime 0");
  assert(Object.keys(claim.BattleStageInfo.PassedIds || {}).length === 0, "settlement after replay keeps PassedIds empty");

  // Regression: TotalFightTime clamps to int32 max (2147483647) and survives protobuf roundtrip non-negative.
  store.runWithSave(key8, function () {
    const st = store.get();
    st.battle.hookPassedIds = { "1": [1003] };
    st.battle.hookStartTime = { "1": clock - 3000000000 };
    st.battle.pass = 1002;
    st.battle.stage = 1003;
  });
  frames = call(key8, "CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  claim = first(frames);
  assert(claim.PassedStageIds.BattleStageId.join(",") === "1003", "overflow test claims stage 1003");
  assert(claim.TotalFightTime === 2147483647, "TotalFightTime clamps to int32 max 2147483647 (got " + claim.TotalFightTime + ")");
  assert(Object.keys(claim.BattleStageInfo.PassedIds || {}).length === 0, "overflow test clears PassedIds");
  log("background battle hook pass/claim/clear/idempotency/validation/overflow regression ok");

  // Sanity: shared module constant matches the 12h millisecond contract.
  assert(battleStage.OFFLINE_LIMIT_MS === 43200000, "battle_stage.OFFLINE_LIMIT_MS === 43200000");
  log("unified BattleStageStruct across handlers/pve_misc/growth_battle + login/reconnect push");

  console.log("ALL BATTLE STAGE OFFLINE CHECKS PASSED");
}

try {
  run();
} finally {
  Date.now = realNow;
}
