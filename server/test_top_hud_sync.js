"use strict";
/*
 * 顶部 HUD 实时同步回归测试（进程内驱动真实派发表 + protobuf 编解码 + 临时数据目录）
 *
 * 覆盖：
 * 1. 登录 / 重连下发完整顶部 HUD 快照：资源、建筑、弟子、战力（CombatDic 全部
 *    键落在客户端 DisplayCombatSet 且总和 === playerCombatScore）、境界奖励通知、
 *    时辰高光红点通知。
 * 2. 资源实时推送：SCItemChangeResp 非零 Delta / 准确 Finial / 扣到 0 /
 *    帧序（SCItemChangeResp 在 SCItemListResp 之前、主响应仍在首位）。
 *    覆盖建筑收菜、建造消耗到 0、任务领奖、坊市购买、后台发奖/PATCH。
 * 3. 战力实时推送：仙友升级、仙友穿装、神通初始化/装备、法宝升级、建筑即时升级、
 *    道具自动转弟子、遣散弟子，均收到 SCRoleCombatResp 且总和严格 === playerCombatScore。
 * 4. 顶部建筑/弟子模块：tick / CSBuildingRefreshV2 到期结算并推
 *    SCBuildingRefreshV2(Id, LEVELUP=0)、队列上限校验、早到 expand 不误报完成、
 *    模块升级 SCMiningInfoV2 先于 SCMiningModuleLevelUpResp、新建民居、
 *    道具加速、夫妻互助外源加速推送在线目标。
 * 5. 聚灵阵境界奖励领取 / 去重 / 持久化通知，管理员在线 PATCH/发奖推送。
 *
 * Usage: node test_top_hud_sync.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-hud-test-"));
process.env.ZH_DATA_DIR = tmpDir;
process.env.ZH_LOG = "0";

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const config = require("./lib/config");
const accounts = require("./lib/accounts");
const createAdminApi = require("./lib/admin_api");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function ok(msg) {
  console.log("  [ok] " + msg);
}
function find(frames, name) {
  return (frames || []).find(function (f) { return f && f.name === name; });
}
function indexOfName(frames, name) {
  return (frames || []).findIndex(function (f) { return f && f.name === name; });
}
function namesOf(frames) {
  return (frames || []).map(function (f) { return f.name; });
}

const DISPLAY_COMBAT_KEYS = [3, 5, 6, 7, 12, 14, 15, 16, 17, 18, 19, 20, 21, 28, 29, 30, 31, 32, 33, 36, 40, 42, 45, 46, 47, 48, 50, 200];

function combatTotal(dict) {
  return Object.keys(dict || {}).reduce(function (n, k) { return n + Number(dict[k] || 0); }, 0);
}

function assertEncodable(frames, label) {
  (frames || []).forEach(function (f) {
    assert(f && typeof f.name === "string" && f.name.length > 0, label + ": frame without name");
    assert(proto.idByName(f.name) !== null, label + ": unregistered frame " + f.name);
    const buf = proto.encodeMessage(f.name, f.obj || {});
    const back = proto.decodeMessage(f.name, buf);
    assert(back && typeof back === "object", label + ": " + f.name + " decode failed");
  });
}

const plainCtx = { log: function () {}, journal: function () {} };

function call(ctx, name, body, label) {
  const responses = handlers.handle(ctx, { name: name, body: body || {} });
  assert(Array.isArray(responses) && responses.length > 0, (label || name) + " returned no responses");
  assertEncodable(responses, label || name);
  return responses;
}

function login(uid) {
  const username = "hud_" + uid;
  const reg = accounts.register({ username: username, password: "pass1234", nickname: username });
  assert(reg && reg.status === 200 && reg.body && reg.body.ok, "register failed for " + username + ": " + JSON.stringify(reg));
  const userId = Number(reg.body.userId);
  const bearer = String(reg.body.token || "");
  const session = { authed: true, userId: userId, serverId: 1, token: bearer };
  const lctx = { session: session, log: function () {}, journal: function () {}, ws: null };
  const frames = call(lctx, "CSLogin", { UserId: userId, ServerId: 1 }, "CSLogin " + uid);
  const resp = find(frames, "SCLoginResp");
  assert(resp && Number(resp.obj.RoleId) > 0, "CSLogin missing RoleId");
  return {
    uid: uid,
    userId: userId,
    key: "u_" + userId + "_s_1",
    roleId: Number(resp.obj.RoleId),
    token: String(resp.obj.ReLoginToken || ""),
    authToken: bearer,
    frames: frames
  };
}

function relogin(user) {
  const session = {};
  const rctx = {
    session: session,
    log: function () {},
    journal: function () {},
    ws: null,
    kickUserSessions: function () {}
  };
  return call(rctx, "CSReLogin", { RoleId: user.roleId, ReLoginToken: user.token }, "CSReLogin " + user.uid);
}

function assertCombatFrame(frames, s, label) {
  const cf = find(frames, "SCRoleCombatResp");
  assert(!!cf, label + ": missing SCRoleCombatResp");
  const dict = cf.obj && cf.obj.CombatDic ? cf.obj.CombatDic : null;
  assert(!!dict && Object.keys(dict).length > 0, label + ": empty CombatDic");
  const keys = Object.keys(dict);
  assert(keys.length === DISPLAY_COMBAT_KEYS.length, label + ": CombatDic must contain all " + DISPLAY_COMBAT_KEYS.length + " DisplayCombatSet keys, got " + keys.length);
  DISPLAY_COMBAT_KEYS.forEach(function (k) {
    assert(Object.prototype.hasOwnProperty.call(dict, String(k)), label + ": CombatDic missing key " + k);
  });
  Object.keys(dict).forEach(function (k) {
    assert(DISPLAY_COMBAT_KEYS.indexOf(Number(k)) >= 0, label + ": CombatDic key " + k + " not in DisplayCombatSet");
    const v = Number(dict[k]);
    assert(Number.isFinite(v) && Number.isInteger(v) && v >= 0, label + ": CombatDic[" + k + "] must be a non-negative integer, got " + JSON.stringify(dict[k]));
  });
  const sum = combatTotal(dict);
  const score = handlers.playerCombatScore(s);
  assert(sum > 0, label + ": combat sum must be > 0");
  assert(sum === score, label + ": CombatDic sum " + sum + " !== playerCombatScore " + score + " (" + JSON.stringify(dict) + ")");
  return sum;
}

function assertChangeFrame(frames, s, beforeItems, label) {
  const afterItems = handlers.itemCountsSnapshot(s);
  const expected = handlers.diffItemCounts(beforeItems, afterItems);
  const cf = find(frames, "SCItemChangeResp");
  if (!expected.length) {
    assert(!cf, label + ": unexpected SCItemChangeResp " + JSON.stringify(cf && cf.obj));
    return null;
  }
  assert(!!cf, label + ": missing SCItemChangeResp (expected " + JSON.stringify(expected) + ")");
  assert(Number(cf.obj.RoleId) === Number(s.player.roleId), label + ": SCItemChangeResp RoleId mismatch");
  const list = cf.obj.DeltaList || [];
  assert(list.length === expected.length, label + ": DeltaList length " + list.length + " !== expected " + expected.length + " actual=" + JSON.stringify(list) + " expected=" + JSON.stringify(expected));
  const seen = {};
  list.forEach(function (d) {
    assert(Number(d.ItemId) > 0, label + ": invalid ItemId");
    assert(Number(d.Delta) !== 0, label + ": zero Delta must be filtered (item " + d.ItemId + ")");
    assert(Number.isFinite(Number(d.Finial)) && Number(d.Finial) >= 0, label + ": invalid Finial");
    assert(!seen[String(d.ItemId)], label + ": duplicate ItemId " + d.ItemId);
    seen[String(d.ItemId)] = true;
  });
  expected.forEach(function (e) {
    const hit = list.find(function (d) { return Number(d.ItemId) === Number(e.ItemId); });
    assert(!!hit, label + ": missing delta for item " + e.ItemId);
    assert(Number(hit.Delta) === Number(e.Delta), label + ": item " + e.ItemId + " Delta " + hit.Delta + " !== " + e.Delta);
    assert(Number(hit.Finial) === Number(e.Finial), label + ": item " + e.ItemId + " Finial " + hit.Finial + " !== " + e.Finial);
  });
  list.forEach(function (d) {
    const actual = Number(s.items[String(d.ItemId)]) || 0;
    assert(Number(d.Finial) === actual, label + ": Finial for item " + d.ItemId + " !== state " + actual);
  });
  // Frame ordering: primary response stays first; SCItemChangeResp must precede
  // the SCItemListResp snapshot whenever the handler emitted one after primary.
  const chIdx = frames.indexOf(cf);
  const listIdx = indexOfName(frames, "SCItemListResp");
  if (listIdx > 0) {
    assert(chIdx < listIdx, label + ": SCItemChangeResp(" + chIdx + ") must be before SCItemListResp(" + listIdx + "): " + namesOf(frames).join(","));
  }
  return cf;
}

// ===========================================================================
// 1) 登录契约
// ===========================================================================
(function loginContract() {
  const u = login(930001);
  const names = namesOf(u.frames);
  assert(u.frames[u.frames.length - 1].name === "SCLoginComplete", "CSLogin must end with SCLoginComplete");
  ["SCPropInfo", "SCBuildingInfoV2", "SCItemListResp", "SCApprenticeInfo", "SCRoleCombatResp",
    "SCNotifyBuildingJingJieRewardResp", "SCHighLightMainPageRewardNotify"].forEach(function (n) {
    assert(names.indexOf(n) >= 0, "CSLogin missing frame " + n);
  });
  const jj = find(u.frames, "SCNotifyBuildingJingJieRewardResp");
  assert(Array.isArray(jj.obj.BuildingLevels) && jj.obj.BuildingLevels.length === 0, "fresh login jingjie rewarded levels should be []");
  const hl = find(u.frames, "SCHighLightMainPageRewardNotify");
  assert(Array.isArray(hl.obj.CfgIds), "login SCHighLightMainPageRewardNotify.CfgIds must be array");
  store.runWithSave(u.key, function () {
    const s = store.get();
    const total = assertCombatFrame(u.frames, s, "login");
    assert(total === handlers.playerCombatScore(s), "login combat total must equal playerCombatScore");
    const map = handlers.roleCombatMap(s);
    assert(Object.keys(map).every(function (k) { return DISPLAY_COMBAT_KEYS.indexOf(Number(k)) >= 0; }), "roleCombatMap keys all in DisplayCombatSet");
    assert(combatTotal(map) === handlers.playerCombatScore(s), "roleCombatMap sum === playerCombatScore");
    // Login snapshot matches persisted state
    const snap = handlers.itemCountsSnapshot(s);
    const list = find(u.frames, "SCItemListResp").obj.ItemList || [];
    assert(list.length === Object.keys(snap).length, "login SCItemListResp count mismatch");
    assert(combatTotal(find(u.frames, "SCRoleCombatResp").obj.CombatDic) === handlers.playerCombatScore(s), "login CombatDic sum mismatch");
  });
  ok("CSLogin pushes 4 HUD snapshots + SCRoleCombatResp (all keys in DisplayCombatSet, sum === playerCombatScore) + jingjie/highlight notify");
})();

// ===========================================================================
// 2) 资源实时推送
// ===========================================================================
(function resourceSync() {
  const u = login(930002);
  store.runWithSave(u.key, function () {
    const s = store.get();

    // 2a) 建筑收菜（+item 7）→ SCItemChangeResp 在 SCItemListResp 之前
    s.items["3"] = 100;
    s.items["2"] = 100;
    delete s.items["7"];
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    b1001.lastCollect = Date.now() - 10 * 60 * 1000;
    store.save();
    let before = handlers.itemCountsSnapshot(s);
    let r = call(plainCtx, "CSBuildingCollectV2", { Id: 1001 });
    assert(r[0].name === "SCBuildingCollectV2", "collect primary should stay first: " + namesOf(r).join(","));
    let cf = assertChangeFrame(r, s, before, "building collect");
    assert(cf && cf.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 7 && Number(d.Delta) > 0 && Number(d.Finial) === Number(s.items["7"]); }), "collect should add item 7 with accurate Finial");
    assert(indexOfName(r, "SCItemChangeResp") < indexOfName(r, "SCItemListResp"), "collect: change before list");

    // 2b) 建造消耗恰好扣到 0：{ItemId:3, Delta:-10, Finial:0}
    s.items["3"] = 10; // 1001 lvl1->2 timed consume = [[3,10]]
    store.save();
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSBuildingLevelUpV2", { Id: 1001, Instant: false });
    assert(r[0].name === "SCBuildingInfoV2", "levelup must start with SCBuildingInfoV2: " + namesOf(r).join(","));
    assert(find(r, "SCBuildingLevelUpV2"), "timed upgrade primary missing");
    assert(Number(b1001.upgradeEnd) > Date.now(), "timed upgrade should have future upgradeEnd");
    cf = assertChangeFrame(r, s, before, "building upgrade consume to zero");
    assert(cf && cf.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 3 && Number(d.Delta) === -10 && Number(d.Finial) === 0; }), "consume to 0 must emit {Delta:-10, Finial:0}");
    assert(!find(r, "SCBuildingRefreshV2"), "timed start must not push completion REFRESH");
    assert(indexOfName(r, "SCBuildingLevelUpV2") < indexOfName(r, "SCItemChangeResp"), "change frame should be after primary response");
    assert(indexOfName(r, "SCItemChangeResp") < indexOfName(r, "SCItemListResp"), "change frame before item list");
    b1001.upgradeEnd = 0;
    store.save();

    // 2c) 失败操作（余额不足）不得误推 SCItemChangeResp
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSBuildingLevelUpV2", { Id: 1001, Instant: false });
    assert(!find(r, "SCItemChangeResp"), "failed upgrade must not push SCItemChangeResp");
    assertChangeFrame(r, s, before, "failed upgrade");

    // 2d) 任务领奖
    const task = (s.tasks || []).find(function (t) {
      return Number(t.status) === 1 && config.taskRewards(Number(t.taskId)).length > 0;
    });
    assert(!!task, "fresh account should have a claimable task with rewards");
    s.items["3"] = 0;
    delete s.items[String(config.taskRewards(Number(task.taskId))[0].ItemId)];
    store.save();
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSTaskGetRewardReq", { TaskIds: [Number(task.taskId)] });
    assert(r[0].name === "SCTaskGetRewardResp", "task claim primary first");
    cf = assertChangeFrame(r, s, before, "task reward");
    assert(!!cf, "task claim must push SCItemChangeResp");
    assert(indexOfName(r, "SCItemChangeResp") < indexOfName(r, "SCItemListResp"), "task claim: change before list");

    // 2e) 坊市购买（item 2 -> item 70）
    s.items["2"] = 1000;
    delete s.items["70"];
    store.save();
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSShopBuyItemReq", { ShopItemId: 1001, BuyCount: 1 });
    assert(Number(find(r, "SCShopBuyItemResp").obj.BuyCount) === 1, "shop purchase failed");
    cf = assertChangeFrame(r, s, before, "shop purchase");
    assert(cf && cf.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 2 && Number(d.Delta) === -400 && Number(d.Finial) === 600; }), "shop buy item 2 delta -400 Finial 600");
    assert(cf && cf.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 70 && Number(d.Delta) === 1 && Number(d.Finial) === 1; }), "shop buy item 70 delta +1 Finial 1");
    assert(indexOfName(r, "SCItemChangeResp") < indexOfName(r, "SCItemListResp"), "shop: change before list");
  });
  ok("resource flows (collect / consume-to-zero / failed no-op / task / shop) push exact SCItemChangeResp before SCItemListResp");
})();

// ===========================================================================
// 3) 战力实时推送
// ===========================================================================
(function combatSync() {
  const u = login(930003);
  store.runWithSave(u.key, function () {
    const s = store.get();
    let baseline = handlers.playerCombatScore(s);
    s.items["80001"] = 100000;
    s.items["2"] = 100000;
    s.items["3"] = 100000;
    s.items["4"] = 100000;
    s.items["85"] = 100;
    s.items["952001"] = 100;
    store.save();

    // 3a) 仙友升级
    const fairyCfg = Number(s.fairies[0].cfgId);
    let before = handlers.itemCountsSnapshot(s);
    let r = call(plainCtx, "CSFairyLevelUp", { CfgId: fairyCfg, AddLv: 2 });
    assert(find(r, "SCFairyLevelUp"), "fairy level up primary missing");
    let total = assertCombatFrame(r, s, "fairy level up");
    assert(total > baseline, "fairy level up must increase combat (" + baseline + " -> " + total + ")");
    assertChangeFrame(r, s, before, "fairy level up");
    baseline = total;

    // 3b) 仙友穿装
    const gear = (s.gears || []).find(function (g) { return Number(g.fairyCfgId) === 0; }) || s.gears[0];
    assert(!!gear, "fresh account should have starter gear");
    r = call(plainCtx, "CSFairyPutOnGear", { FairyCfgId: fairyCfg, GearUid: Number(gear.uid) });
    assert(find(r, "SCFairyPutOnGear"), "put on gear primary missing");
    total = assertCombatFrame(r, s, "fairy gear wear");
    assert(total > baseline, "gear wear must increase combat");
    assert(Number(find(r, "SCRoleCombatResp").obj.CombatDic["16"]) > 0, "equipped gear must contribute key 16 FairyGear");
    baseline = total;

    // 3b-2) 卸下最后一件装备：key 16 必须显式下发 0（不能省略，否则客户端残留旧桶）
    r = call(plainCtx, "CSFairyTakeOffGear", { GearUid: Number(gear.uid) });
    assert(find(r, "SCFairyTakeOffGear"), "take off gear primary missing");
    total = assertCombatFrame(r, s, "fairy gear take off");
    const dictOff = find(r, "SCRoleCombatResp").obj.CombatDic;
    assert(Number(dictOff["16"]) === 0, "unequipping last gear must emit CombatDic[16]=0, got " + JSON.stringify(dictOff["16"]));
    assert(total < baseline, "taking off gear must decrease combat (" + baseline + " -> " + total + ")");
    baseline = total;

    // 3c) 神通初始化 + 装备
    s.items["952001"] = 100;
    store.save();
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSRoleShenTongInit", { ShenTongId: 1001 });
    assert(find(r, "SCRoleShenTongInit"), "shentong init primary missing");
    total = assertCombatFrame(r, s, "shentong init");
    assert(total > baseline, "shentong init must increase combat");
    assertChangeFrame(r, s, before, "shentong init");
    assert(Number(find(r, "SCRoleCombatResp").obj.CombatDic["45"]) > 0, "shentong must contribute key 45 RoleShenTong");
    baseline = total;
    r = call(plainCtx, "CSRoleShenTongEquip", { ShenTongId: 1001, SlotIndex: 1 });
    total = assertCombatFrame(r, s, "shentong equip");
    assert(total > baseline, "shentong equip must increase combat");
    baseline = total;

    // 3d) 本命法宝升级
    s.items["85"] = 100;
    store.save();
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSFaBaoUpgradeReq", { RoleId: u.roleId });
    assert(Number(find(r, "SCFaBaoUpgradeResp").obj.FaBao.CfgId) === 100002, "fabao should upgrade 100001 -> 100002");
    total = assertCombatFrame(r, s, "fabao upgrade");
    assert(total > baseline, "fabao upgrade must increase combat (" + baseline + " -> " + total + ")");
    assertChangeFrame(r, s, before, "fabao upgrade");
    assert(indexOfName(r, "SCItemChangeResp") < indexOfName(r, "SCItemListResp"), "fabao: change before list");
    baseline = total;

    // 3e) 建筑即时升级 1001 Lv1 -> Lv2：消耗 + 奖励（自动转弟子）+ 刷新帧 + 战力递增
    const ownedBefore = (s.apprentices || []).length;
    s.items["3"] = 100000;
    s.items["2"] = 100000;
    store.save();
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSBuildingLevelUpV2", { Id: 1001, Instant: true });
    const info = find(r, "SCBuildingInfoV2");
    const b1001 = (info.obj.Buildings || []).find(function (b) { return Number(b.Id) === 1001; });
    assert(b1001 && Number(b1001.Level) === 2 && Number(b1001.UpgradeEndTime) === 0, "instant upgrade 1001 should reach Lv2");
    assert(r[0].name === "SCBuildingInfoV2" && r[1].name === "SCBuildingLevelUpV2", "instant upgrade frame order: info before levelup: " + namesOf(r).join(","));
    assert(indexOfName(r, "SCBuildingRefreshV2") > indexOfName(r, "SCBuildingLevelUpV2"), "instant upgrade must push REFRESH after completion");
    const refresh = find(r, "SCBuildingRefreshV2");
    assert(Number(refresh.obj.Id) === 1001 && Number(refresh.obj.Reason) === 0, "SCBuildingRefreshV2 must use Reason LEVELUP=0");
    const cf = assertChangeFrame(r, s, before, "instant building upgrade");
    assert(cf && cf.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 3 && Number(d.Delta) === -10 && Number(d.Finial) === Number(s.items["3"]); }), "instant upgrade consumes item 3 x10");
    assert(indexOfName(r, "SCItemChangeResp") < indexOfName(r, "SCItemListResp"), "instant upgrade: change before list");
    total = assertCombatFrame(r, s, "instant building upgrade");
    assert(total > baseline, "building upgrade must increase combat");
    assert(Number(find(r, "SCRoleCombatResp").obj.CombatDic["5"]) > 0, "building must contribute key 5 Building");
    const appUp = find(r, "SCApprenticeUpdate");
    assert(!!appUp && (appUp.obj.Apprentices || []).length >= 1, "level_up_reward auto-converted disciple must push SCApprenticeUpdate");
    assert((s.apprentices || []).length > ownedBefore, "auto-converted disciple should be added to owned apprentices");
    assert(Number(find(r, "SCRoleCombatResp").obj.CombatDic["21"]) > 0, "apprentices must contribute key 21 Disciple");
    baseline = total;

    // 3f) 使用道具自动转弟子（11107 -> 54002）：变更帧 + 弟子更新 + 战力帧同时下发
    s.items["11107"] = 2;
    store.save();
    before = handlers.itemCountsSnapshot(s);
    const ownedBefore2 = (s.apprentices || []).length;
    r = call(plainCtx, "CSUseItemReq", { ItemId: 11107, Count: 1 });
    assert(Number(find(r, "SCUseItemResp").obj.Count) === 1, "use item 11107 should consume 1");
    assert((s.apprentices || []).length === ownedBefore2 + 1, "item 11107 should auto-convert into one owned disciple");
    assert((s.apprentices || []).some(function (a) { return Number(a.configId) === 54002; }), "disciple 54002 missing after auto convert");
    assertChangeFrame(r, s, before, "item auto convert disciple");
    const cfConvert = find(r, "SCItemChangeResp");
    assert(cfConvert && cfConvert.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 11107 && Number(d.Delta) === -1 && Number(d.Finial) === 1; }), "item 11107 delta -1 Finial 1");
    const appUp2 = find(r, "SCApprenticeUpdate");
    assert(!!appUp2 && (appUp2.obj.Apprentices || []).length === 1 && Number(appUp2.obj.Apprentices[0].ConfigID) === 54002, "auto converted disciple must be pushed via SCApprenticeUpdate");
    total = assertCombatFrame(r, s, "auto convert disciple");
    assert(total > baseline, "recruiting auto-converted disciple must increase combat");
    baseline = total;

    // 3g) 遣散弟子：保留建筑槽位下标 + 推 SCApprenticeUpdate{Removed}
    const target = (s.apprentices || []).find(function (a) { return Number(a.configId) === 54002; });
    const other = (s.apprentices || []).find(function (a) { return Number(a.configId) !== 54002; });
    assert(!!target && !!other, "dismiss test requires two owned disciples");
    const b2001 = s.buildings.find(function (b) { return Number(b.id) === 2001; });
    b2001.apprentices = [0, Number(target.id), 0, Number(other.id)];
    store.save();
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSApprenticeDismissSpecialReq", { ConfigID: [54002] });
    assert(r[0].name === "SCApprenticeDismissSpecialResp", "dismiss primary should stay first");
    assert(!(s.apprentices || []).some(function (a) { return Number(a.configId) === 54002; }), "dismissed disciple still owned");
    assert(Number(b2001.apprentices[1]) === 0 && Number(b2001.apprentices[3]) === Number(other.id),
      "building apprentice slot positions must be preserved (got " + JSON.stringify(b2001.apprentices) + ")");
    const dismissUpdate = find(r, "SCApprenticeUpdate");
    assert(!!dismissUpdate && (dismissUpdate.obj.Removed || []).map(Number).indexOf(Number(target.id)) >= 0, "dismiss must push SCApprenticeUpdate with Removed ids");
    assert(!!find(r, "SCBuildingInfoV2"), "dismiss should push refreshed SCBuildingInfoV2 when building slots changed");
    total = assertCombatFrame(r, s, "dismiss disciple");
    assert(total < baseline, "dismissing a disciple must decrease combat");
    baseline = total;

    // 3h) 遣散全部剩余弟子：key 21 必须显式下发 0（避免客户端残留旧弟子战力桶）
    const allCfgIds = [];
    (s.apprentices || []).forEach(function (a) {
      const cid = Number(a.configId);
      if (cid > 0 && allCfgIds.indexOf(cid) < 0) allCfgIds.push(cid);
    });
    assert(allCfgIds.length > 0, "dismiss-all test requires remaining owned disciples");
    r = call(plainCtx, "CSApprenticeDismissSpecialReq", { ConfigID: allCfgIds });
    assert((s.apprentices || []).length === 0, "all owned disciples should be dismissed");
    total = assertCombatFrame(r, s, "dismiss all disciples");
    const dictZeroApp = find(r, "SCRoleCombatResp").obj.CombatDic;
    assert(Number(dictZeroApp["21"]) === 0, "dismissing all disciples must emit CombatDic[21]=0, got " + JSON.stringify(dictZeroApp["21"]));
    assert(total < baseline, "dismissing all disciples must decrease combat (" + baseline + " -> " + total + ")");
  });
  ok("combat sync (fairy lv/gear/shentong/fabao/building/auto-disciple/dismiss) pushes full DisplayCombatSet CombatDic and exact playerCombatScore sum");
})();

// ===========================================================================
// 4) 建筑 HUD：结算 / 刷新 / 队列 / 早到 expand / 模块序 / 新建民居 / 加速 / 夫妻互助
// ===========================================================================
(function buildingHud() {
  const u = login(930004);
  store.runWithSave(u.key, function () {
    const s = store.get();
    s.items["3"] = 100000;
    s.items["4"] = 100000;
    s.items["2"] = 100000;
    store.save();

    // 4a) 新建民居 2002：SCBuildingInitV2 + SCBuildingInfoV2 + SCBuildingRefreshV2(Id, LEVELUP)
    let beforeCombat = handlers.playerCombatScore(s);
    let beforeItems = handlers.itemCountsSnapshot(s);
    let r = call(plainCtx, "CSBuildingInitV2", { BuildingId: 2002 });
    assert(r[0].name === "SCBuildingInitV2", "CSBuildingInitV2 primary first: " + namesOf(r).join(","));
    const b2002 = (find(r, "SCBuildingInfoV2").obj.Buildings || []).find(function (b) { return Number(b.Id) === 2002; });
    assert(b2002 && Number(b2002.Level) === 1, "new FolkHouse 2002 should be Lv1");
    const initRefresh = find(r, "SCBuildingRefreshV2");
    assert(!!initRefresh && Number(initRefresh.obj.Id) === 2002 && Number(initRefresh.obj.Reason) === 0, "new building must push SCBuildingRefreshV2(Id, LEVELUP=0)");
    assert(indexOfName(r, "SCBuildingInfoV2") < indexOfName(r, "SCBuildingRefreshV2"), "new building: info before refresh");
    assert(!find(r, "SCBuildingChangeApprenticeV2"), "FolkHouse new building should rely on REFRESH (no ChangeApprentice workaround needed)");
    assertChangeFrame(r, s, beforeItems, "new FolkHouse");
    assert(Number(find(r, "SCBuildingRefreshV2").obj.Id) === 2002, "refresh id mismatch");
    let total = assertCombatFrame(r, s, "new building");
    assert(total > beforeCombat, "new building must increase combat");
    beforeCombat = total;

    // 4b) 定时建造 3001（Lv0），队列上限=1 时第二座 4001 应被拒绝
    r = call(plainCtx, "CSBuildingLevelUpV2", { Id: 3001, Instant: false });
    const b3001 = s.buildings.find(function (b) { return Number(b.id) === 3001; });
    assert(b3001 && Number(b3001.level) === 0 && Number(b3001.upgradeEnd) > Date.now(), "timed 3001 should start at Lv0");
    assert(!!find(r, "SCItemChangeResp"), "timed 3001 start consumes items -> change frame");
    const item3AfterStart = Number(s.items["3"]);
    beforeItems = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSBuildingLevelUpV2", { Id: 4001, Instant: false });
    assert(!s.buildings.some(function (b) { return Number(b.id) === 4001; }), "second timed upgrade must be rejected when queue limit (1) is full");
    assert(!find(r, "SCItemChangeResp"), "rejected queue upgrade must not push item change");
    assert(Number(s.items["3"]) === item3AfterStart, "rejected queue upgrade must not consume items");
    assertChangeFrame(r, s, beforeItems, "queue rejected");

    // 4c) CSBuildingRefreshV2 到期自动结算并推 REFRESH(Id, LEVELUP)
    b3001.upgradeEnd = Date.now() - 20;
    store.save();
    beforeCombat = handlers.playerCombatScore(s);
    r = call(plainCtx, "CSBuildingRefreshV2", { Id: 3001, Reason: 0 });
    const infoR = find(r, "SCBuildingInfoV2");
    const b3001Info = (infoR.obj.Buildings || []).find(function (b) { return Number(b.Id) === 3001; });
    assert(b3001Info && Number(b3001Info.Level) === 1 && Number(b3001Info.UpgradeEndTime) === 0, "CSBuildingRefreshV2 must settle expired upgrade");
    assert(r[0].name === "SCBuildingInfoV2", "refresh must lead with SCBuildingInfoV2");
    const refreshR = (r || []).filter(function (f) { return f.name === "SCBuildingRefreshV2"; });
    assert(refreshR.length === 1 && Number(refreshR[0].obj.Id) === 3001 && Number(refreshR[0].obj.Reason) === 0, "settled refresh must push exactly one LEVELUP REFRESH: " + JSON.stringify(refreshR));
    assert(indexOfName(r, "SCBuildingInfoV2") < indexOfName(r, "SCBuildingRefreshV2"), "refresh: info before REFRESH");
    total = assertCombatFrame(r, s, "refresh settlement");
    assert(total > beforeCombat, "settling building 3001 Lv0->1 must increase combat");
    beforeCombat = total;

    // 4d) tick() 到期结算（建筑 2001 Lv0 -> Lv1）
    const b2001 = s.buildings.find(function (b) { return Number(b.id) === 2001; });
    b2001.level = 0;
    b2001.upgradeEnd = Date.now() - 20;
    store.save();
    beforeCombat = handlers.playerCombatScore(s);
    beforeItems = handlers.itemCountsSnapshot(s);
    const tickFrames = handlers.tick();
    assertEncodable(tickFrames, "tick");
    const tickInfo = find(tickFrames, "SCBuildingInfoV2");
    assert(!!tickInfo, "tick settlement missing SCBuildingInfoV2");
    const b2001Info = (tickInfo.obj.Buildings || []).find(function (b) { return Number(b.Id) === 2001; });
    assert(b2001Info && Number(b2001Info.Level) === 1 && Number(b2001Info.UpgradeEndTime) === 0, "tick must settle expired 2001");
    const tickRefresh = tickFrames.find(function (f) { return f.name === "SCBuildingRefreshV2" && Number(f.obj.Id) === 2001; });
    assert(!!tickRefresh && Number(tickRefresh.obj.Reason) === 0, "tick settlement must push SCBuildingRefreshV2(2001, LEVELUP=0)");
    assert(indexOfName(tickFrames, "SCBuildingInfoV2") < tickFrames.indexOf(tickRefresh), "tick: info before REFRESH");
    assertChangeFrame(tickFrames, s, beforeItems, "tick settlement");
    total = assertCombatFrame(tickFrames, s, "tick settlement");
    assert(total > beforeCombat, "tick building settlement must increase combat");
    const tickAgain = handlers.tick();
    assert(!find(tickAgain, "SCBuildingRefreshV2"), "tick must not re-settle already completed buildings");
    beforeCombat = total;

    // 4e) CSSpiritBuildingExpand 未到期不误报完成；到期正常完成
    r = call(plainCtx, "CSBuildingLevelUpV2", { Id: 3001, Instant: false }); // lv1 -> lv2 timed
    assert(Number(b3001.upgradeEnd) > Date.now(), "3001 lv1->2 timed upgrade should start");
    r = call(plainCtx, "CSSpiritBuildingExpand", { BuildingId: 3001 });
    assert(!find(r, "SCSpiritBuildingExpand"), "early CSSpiritBuildingExpand must not return completion frame: " + namesOf(r).join(","));
    assert(!find(r, "SCBuildingLevelUpV2"), "early CSSpiritBuildingExpand must not push LevelUp");
    assert(Number(b3001.level) === 1 && Number(b3001.upgradeEnd) > Date.now(), "early CSSpiritBuildingExpand must not settle upgrade");
    assert(r.some(function (f) { return f.name === "SCBuildingInfoV2"; }), "early expand should still return snapshot");
    b3001.upgradeEnd = Date.now() - 20;
    store.save();
    beforeItems = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSSpiritBuildingExpand", { BuildingId: 3001 });
    assert(!!find(r, "SCSpiritBuildingExpand"), "due expand must return SCSpiritBuildingExpand");
    assert(!!find(r, "SCBuildingLevelUpV2"), "due expand must push SCBuildingLevelUpV2");
    assert(Number(b3001.level) === 2 && Number(b3001.upgradeEnd) === 0, "due expand should complete 3001 to Lv2");
    const expRefresh = find(r, "SCBuildingRefreshV2");
    assert(!!expRefresh && Number(expRefresh.obj.Id) === 3001 && Number(expRefresh.obj.Reason) === 0, "due expand must push LEVELUP refresh");
    assert(indexOfName(r, "SCSpiritBuildingExpand") < indexOfName(r, "SCBuildingLevelUpV2"), "expand completion frames order");
    assertChangeFrame(r, s, beforeItems, "due expand rewards");
    total = assertCombatFrame(r, s, "due expand");
    assert(total > beforeCombat, "expand completion must increase combat");
    beforeCombat = total;

    // 4f) 模块升级：SCBuildingInfoV2 先于 SCMiningModuleLevelUpResp；消耗与战力
    s.items["3"] = 1000;
    store.save();
    beforeItems = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSBuildingModuleLevelUpReq", { BuildingId: 2001, ModuleType: 100 });
    assert(r[0].name === "SCBuildingInfoV2", "module upgrade must lead with SCBuildingInfoV2: " + namesOf(r).join(","));
    assert(r[1].name === "SCBuildingModuleLevelUpResp", "module upgrade must put Resp after Info: " + namesOf(r).join(","));
    const modInfo = (r[0].obj.Buildings || []).find(function (b) { return Number(b.Id) === 2001; });
    assert(modInfo && modInfo.ModuleLevel && Number(modInfo.ModuleLevel["100"]) === 3, "BuildingInfoV2 must carry upgraded ModuleLevel 100=3");
    const modCf = assertChangeFrame(r, s, beforeItems, "module upgrade");
    assert(!!modCf && modCf.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 3 && Number(d.Delta) === -5; }), "module upgrade consumes item 3 x5");
    total = assertCombatFrame(r, s, "module upgrade");
    assert(total > beforeCombat, "module upgrade must increase combat");
    beforeCombat = total;

    // 4g) 加速道具 CSUseItemReq：推送 Info + SpeedUpV2 并缩短计时；加速到点推 LEVELUP + 战力
    r = call(plainCtx, "CSBuildingLevelUpV2", { Id: 3001, Instant: false }); // lv2 -> lv3 timed
    assert(Number(b3001.upgradeEnd) > Date.now(), "3001 lv2->3 timed upgrade should start");
    b3001.upgradeEnd = Date.now() + 180000;
    s.items["1015"] = 2;
    store.save();
    const endBefore = Number(b3001.upgradeEnd);
    beforeItems = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSUseItemReq", { ItemId: 1015, Count: 1 });
    assert(r[0].name === "SCUseItemResp", "use item primary first");
    assert(Number(find(r, "SCUseItemResp").obj.Count) === 1, "speedup item 1015 should be consumed");
    assert(Math.abs((endBefore - Number(b3001.upgradeEnd)) - 60000) <= 500, "speedup 1015 should reduce upgradeEnd by 60000ms");
    const spInfo = find(r, "SCBuildingInfoV2");
    const spFrame = find(r, "SCBuildingSpeedUpV2");
    assert(!!spInfo && !!spFrame && Number(spFrame.obj.Id) === 3001, "speedup item must push SCBuildingInfoV2 + SCBuildingSpeedUpV2(3001)");
    assert(indexOfName(r, "SCBuildingInfoV2") < indexOfName(r, "SCBuildingSpeedUpV2"), "speedup: info before SpeedUp frame");
    assertChangeFrame(r, s, beforeItems, "speedup item consume");
    // 加速至完成
    b3001.upgradeEnd = Date.now() + 1000;
    store.save();
    beforeCombat = handlers.playerCombatScore(s);
    beforeItems = handlers.itemCountsSnapshot(s);
    const lvBeforeSpeedFinish = Number(b3001.level);
    r = call(plainCtx, "CSUseItemReq", { ItemId: 1015, Count: 1 });
    assert(Number(b3001.level) === lvBeforeSpeedFinish + 1 && Number(b3001.upgradeEnd) === 0, "speedup reaching timer end must settle building");
    const spRefresh = find(r, "SCBuildingRefreshV2");
    assert(!!spRefresh && Number(spRefresh.obj.Id) === 3001 && Number(spRefresh.obj.Reason) === 0, "speedup completion must push LEVELUP refresh");
    assertChangeFrame(r, s, beforeItems, "speedup completion");
    total = assertCombatFrame(r, s, "speedup completion");
    assert(total > beforeCombat, "speedup completion must increase combat");

    // 4h) tick 体力恢复（item 15）也必须推送 SCItemChangeResp（非请求路径）
    s.items["15"] = 50;
    s.slg = { energyAt: Date.now() - 3600 * 1000 };
    store.save();
    beforeItems = handlers.itemCountsSnapshot(s);
    const energyFrames = handlers.tick();
    assertEncodable(energyFrames, "tick energy recovery");
    const energyChange = find(energyFrames, "SCItemChangeResp");
    assert(!!energyChange && energyChange.obj.DeltaList.some(function (d) {
      return Number(d.ItemId) === 15 && Number(d.Delta) > 0 && Number(d.Finial) === Number(s.items["15"]);
    }), "tick energy recovery must push SCItemChangeResp for item 15");
    assertChangeFrame(energyFrames, s, beforeItems, "tick energy recovery");
  });
  ok("building HUD (new FolkHouse / queue limit / tick & refresh settlement / early expand / module order / speedup item) ok");
})();

// ===========================================================================
// 5) 夫妻互助外源加速：向在线目标推送建筑刷新 / 加速帧
// ===========================================================================
(function coupleAidPush() {
  const a = login(930005);
  const b = login(930006);
  const pushed = {};
  const pushCtx = {
    log: function () {},
    journal: function () {},
    pushToRole: function (rid, frames) {
      pushCtx.pushCalls.push({ rid: rid, frames: frames });
      pushed[String(rid)] = (pushed[String(rid)] || []).concat(frames);
      return frames.length;
    },
    pushCalls: []
  };
  store.runWithSave(a.key, function () {
    const s = store.get();
    if (!s.couple || typeof s.couple !== "object") s.couple = {};
    s.couple.partnerRoleId = b.roleId;
    store.save();
  });
  store.runWithSave(b.key, function () {
    const s = store.get();
    s.buildings.push({
      id: 3001, level: 1, lastCollect: Date.now(), upgradeEnd: Date.now() + 40 * 60 * 1000,
      clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {}
    });
    store.save();
  });
  let r = null;
  store.runWithSave(a.key, function () {
    r = call(pushCtx, "CSCoupleAddMutualAidReq", { BuildingId: 3001 });
  });
  assert(r[0].name === "SCCoupleAddMutualAidResp", "couple aid primary first");
  const pFrames = pushed[String(b.roleId)] || [];
  assertEncodable(pFrames, "couple aid partner push");
  const pInfo = find(pFrames, "SCBuildingInfoV2");
  const pSpeed = find(pFrames, "SCBuildingSpeedUpV2");
  assert(!!pInfo && !!pSpeed && Number(pSpeed.obj.Id) === 3001, "partner aid must push SCBuildingInfoV2 + SCBuildingSpeedUpV2 to online partner");
  assert(pFrames.indexOf(pInfo) < pFrames.indexOf(pSpeed), "partner push: info before speedup");
  store.runWithSave(b.key, function () {
    const s = store.get();
    const bb = s.buildings.find(function (x) { return Number(x.id) === 3001; });
    assert(bb && Number(bb.upgradeEnd) < Date.now() + 40 * 60 * 1000, "partner building timer must be reduced by couple aid");
    assert(bb && Number(bb.level) === 1, "partner building should still be upgrading before help: level=" + (bb && bb.level));
  });
  // 缩短到即将到期，再由 CSHelpCoupleReduceTimeReq 触发结算
  store.runWithSave(b.key, function () {
    const s = store.get();
    const bb = s.buildings.find(function (x) { return Number(x.id) === 3001; });
    bb.upgradeEnd = Date.now() + 800;
    store.save();
  });
  delete pushed[String(b.roleId)];
  store.runWithSave(a.key, function () {
    r = call(pushCtx, "CSHelpCoupleReduceTimeReq", {});
  });
  assert(r[0].name === "SCHelpCoupleReduceTimeResp", "help couple primary first");
  const pFrames2 = pushed[String(b.roleId)] || [];
  assertEncodable(pFrames2, "help couple partner push");
  const pInfo2 = find(pFrames2, "SCBuildingInfoV2");
  const pRefresh2 = find(pFrames2, "SCBuildingRefreshV2");
  assert(!!pInfo2 && !!pRefresh2, "help couple must push SCBuildingInfoV2 + completion SCBuildingRefreshV2 to partner");
  assert(Number(pRefresh2.obj.Id) === 3001 && Number(pRefresh2.obj.Reason) === 0, "help couple completion refresh must be LEVELUP=0");
  assert(pFrames2.indexOf(pInfo2) < pFrames2.indexOf(pRefresh2), "help couple push: info before refresh");
  assert(!!find(pFrames2, "SCBuildingLevelUpV2"), "help couple completion must push SCBuildingLevelUpV2");
  store.runWithSave(b.key, function () {
    const s = store.get();
    const bb = s.buildings.find(function (x) { return Number(x.id) === 3001; });
    assert(bb && Number(bb.level) === 2 && Number(bb.upgradeEnd) === 0, "help couple should settle partner building to Lv2");
  });

  // 外源结算建筑 1001 Lv1->Lv2 的 level_up_reward 会自动转出 2 名弟子（10028/10029）：
  // 必须同时给在线目标推送带新弟子的 SCApprenticeUpdate，否则顶部弟子计数不刷新。
  let bAppsBefore = 0;
  store.runWithSave(b.key, function () {
    const s = store.get();
    const b1001 = s.buildings.find(function (x) { return Number(x.id) === 1001; });
    b1001.upgradeEnd = Date.now() + 500;
    bAppsBefore = (s.apprentices || []).length;
    store.save();
  });
  delete pushed[String(b.roleId)];
  store.runWithSave(a.key, function () {
    r = call(pushCtx, "CSHelpCoupleReduceTimeReq", {});
  });
  const pFrames3 = pushed[String(b.roleId)] || [];
  assertEncodable(pFrames3, "help couple auto-disciple push");
  const pRefresh3 = find(pFrames3, "SCBuildingRefreshV2");
  assert(!!pRefresh3 && Number(pRefresh3.obj.Id) === 1001 && Number(pRefresh3.obj.Reason) === 0, "help couple must push LEVELUP refresh for settled 1001");
  const pAppUpdate = find(pFrames3, "SCApprenticeUpdate");
  assert(!!pAppUpdate && (pAppUpdate.obj.Apprentices || []).length === 2, "help couple settling 1001 Lv2 must push SCApprenticeUpdate with 2 auto-converted disciples: " + namesOf(pFrames3).join(","));
  store.runWithSave(b.key, function () {
    const s = store.get();
    const b1001 = s.buildings.find(function (x) { return Number(x.id) === 1001; });
    assert(Number(b1001.level) === 2 && Number(b1001.upgradeEnd) === 0, "partner 1001 should settle to Lv2 via help couple");
    assert((s.apprentices || []).length === bAppsBefore + 2, "partner 1001 level_up_reward should add 2 owned disciples");
  });
  ok("couple mutual aid / help reduce time push SCBuildingInfoV2 + SpeedUp/Refresh(LEVELUP) to online partner and settle on completion");
})();

// ===========================================================================
// 6) 聚灵阵境界奖励领取 & 持久化通知
// ===========================================================================
(function jingJieRewards() {
  const u = login(930007);
  store.runWithSave(u.key, function () {
    const s = store.get();
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    b1001.level = 11; // row 11 jingjie_reward = [[70,10]]
    delete s.items["70"];
    store.save();
    let before = handlers.itemCountsSnapshot(s);
    let r = call(plainCtx, "CSGetBuildingJingJieRewardsReq", { BuildingLevel: 11 });
    assert(r[0].name === "SCGetBuildingJingJieRewardsResp", "jingjie claim primary first");
    assert(Number(r[0].obj.BuildingLevel) === 11, "jingjie claim echoes level 11");
    assert((r[0].obj.Items || []).some(function (it) { return Number(it.ItemId) === 70 && Number(it.ItemNum) === 10; }), "jingjie row 11 must grant item 70 x10");
    const cf = assertChangeFrame(r, s, before, "jingjie claim");
    assert(!!cf && cf.obj.DeltaList.some(function (d) { return Number(d.ItemId) === 70 && Number(d.Delta) === 10 && Number(d.Finial) === 10; }), "jingjie claim item 70 delta +10 Finial 10");
    assert(indexOfName(r, "SCItemChangeResp") < indexOfName(r, "SCItemListResp"), "jingjie claim: change before list");
    const notify = find(r, "SCNotifyBuildingJingJieRewardResp");
    assert(!!notify && (notify.obj.BuildingLevels || []).map(Number).indexOf(11) >= 0, "jingjie claim must push notify with claimed levels");
    // 重复领取：不得重复发奖
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSGetBuildingJingJieRewardsReq", { BuildingLevel: 11 });
    assert((r[0].obj.Items || []).length === 0, "duplicate jingjie claim must return empty Items");
    assert(!find(r, "SCItemChangeResp"), "duplicate jingjie claim must not push item change");
    assertChangeFrame(r, s, before, "jingjie duplicate");
    // 未达等级：拒绝
    before = handlers.itemCountsSnapshot(s);
    r = call(plainCtx, "CSGetBuildingJingJieRewardsReq", { BuildingLevel: 15 });
    assert((r[0].obj.Items || []).length === 0, "jingjie claim above SpiritClub level must be rejected");
    assert(!find(r, "SCItemChangeResp"), "rejected jingjie claim must not push item change");
  });
  // 重连通知携带已领取列表（覆盖语义）
  const reFrames = relogin(u);
  const reNotify = find(reFrames, "SCNotifyBuildingJingJieRewardResp");
  assert(!!reNotify && (reNotify.obj.BuildingLevels || []).map(Number).indexOf(11) >= 0, "CSReLogin must push claimed jingjie levels [11]");
  ok("jingjie reward claim / dedupe / level gate / relogin notify ok");
})();

// ===========================================================================
// 7) 断线重连 CSReLogin 补齐 4 类基础快照 + 战力 + 到期建筑结算
// ===========================================================================
(function reLoginSnapshots() {
  const u = login(930008);
  store.runWithSave(u.key, function () {
    const s = store.get();
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    b1001.upgradeEnd = Date.now() - 20; // expired -> completes on relogin
    store.save();
  });
  const reFrames = relogin(u);
  assert(reFrames[0].name === "SCReLoginResp", "CSReLogin first frame must be SCReLoginResp");
  const names = namesOf(reFrames);
  ["SCPropInfo", "SCPrivilegeCardInfoNotify", "SCItemListResp", "SCBuildingInfoV2", "SCApprenticeInfo",
    "SCRoleCombatResp", "SCNotifyBuildingJingJieRewardResp"].forEach(function (n) {
    assert(names.indexOf(n) >= 0, "CSReLogin missing frame " + n);
  });
  assert(!!find(reFrames, "SCBuildingRefreshV2"), "CSReLogin should push REFRESH for buildings settled during reconnect");
  assert(indexOfName(reFrames, "SCBuildingInfoV2") < indexOfName(reFrames, "SCBuildingRefreshV2"), "CSReLogin: info before REFRESH");
  store.runWithSave(u.key, function () {
    const s = store.get();
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    assert(Number(b1001.level) === 2 && Number(b1001.upgradeEnd) === 0, "CSReLogin must settle expired building 1001 to Lv2");
    assertCombatFrame(reFrames, s, "CSReLogin");
    const snap = handlers.itemCountsSnapshot(s);
    const list = find(reFrames, "SCItemListResp").obj.ItemList || [];
    assert(list.length === Object.keys(snap).length, "CSReLogin SCItemListResp should reflect settled final state");
  });
  ok("CSReLogin pushes SCItemListResp + SCBuildingInfoV2 + SCApprenticeInfo + SCRoleCombatResp (and settles expired buildings)");
})();

// ===========================================================================
// 7b) 渡劫登录同步：登录/重连绝不推 SCQuerySingleBuildingDuJieResp（客户端无条件弹分享窗）
// ===========================================================================
(function duJieLoginSync() {
  function assertNoSharePopup(frames, label) {
    assert(!find(frames, "SCQuerySingleBuildingDuJieResp"), label + " must not push SCQuerySingleBuildingDuJieResp: " + namesOf(frames).join(","));
    const reward = find(frames, "SCQueryBuildingDuJieReward");
    assert(!!reward, label + " missing SCQueryBuildingDuJieReward state sync: " + namesOf(frames).join(","));
    return reward;
  }
  function freshLoginFrames(user) {
    const session = { authed: true, userId: user.userId, serverId: 1, token: user.authToken || "" };
    const lctx = { session: session, log: function () {}, journal: function () {}, ws: null };
    const frames = call(lctx, "CSLogin", { UserId: user.userId, ServerId: 1 }, "CSLogin re " + user.uid);
    const resp = find(frames, "SCLoginResp");
    assert(resp && Number(resp.obj.RoleId) > 0, "CSLogin re missing RoleId");
    return {
      user: {
        uid: user.uid,
        userId: user.userId,
        key: user.key,
        roleId: Number(resp.obj.RoleId),
        token: String(resp.obj.ReLoginToken || ""),
        authToken: user.authToken || ""
      },
      frames: frames
    };
  }

  // a) 新号（建筑 1001 Lv1）：CSLogin / CSReLogin 不推 SCQuerySingleBuildingDuJieResp，但推状态帧
  const fresh = login(930010);
  store.runWithSave(fresh.key, function () {
    const s = store.get();
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    assert(b1001 && Number(b1001.level) === 1, "fresh account building 1001 should be Lv1");
  });
  let reward = assertNoSharePopup(fresh.frames, "fresh CSLogin");
  assert(Number(reward.obj.DuJieStatus) === 0, "fresh CSLogin DuJieStatus should be 0");
  const freshRe = relogin(fresh);
  reward = assertNoSharePopup(freshRe, "fresh CSReLogin");
  assert(Number(reward.obj.DuJieStatus) === 0, "fresh CSReLogin DuJieStatus should be 0");

  // b) 与 test2566 同构存档（建筑 1001 Lv4，dujie.duJieStatus=0, active=null）
  const iso = login(930011);
  store.runWithSave(iso.key, function () {
    const s = store.get();
    s.player.realm = 1;
    s.radar.level = 1;
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    b1001.level = 4;
    b1001.upgradeEnd = 0;
    b1001.modules = { "300": 15 };
    s.dujie = { rewardCntUsed: 0, duJieStatus: 0, helpers: [], helped: {}, active: null, startTime: 0, history: [] };
    store.save();
  });
  const isoLogin = freshLoginFrames(iso);
  reward = assertNoSharePopup(isoLogin.frames, "test2566-like CSLogin");
  assert(Number(reward.obj.DuJieStatus) === 0, "test2566-like CSLogin DuJieStatus should be 0");
  const isoRe = relogin(isoLogin.user);
  reward = assertNoSharePopup(isoRe, "test2566-like CSReLogin");
  assert(Number(reward.obj.DuJieStatus) === 0, "test2566-like CSReLogin DuJieStatus should be 0");

  // c) 宗主境界 14 且处于渡劫中：登录/重连仍不推 SCQuerySingleBuildingDuJieResp，状态帧为 InDuJie(2)
  const d14 = login(930012);
  store.runWithSave(d14.key, function () {
    const s = store.get();
    s.player.realm = 14;
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    b1001.level = 14;
    b1001.upgradeEnd = 0;
    s.dujie = {
      rewardCntUsed: 0,
      duJieStatus: 2,
      helpers: [],
      helped: {},
      active: {
        duJieId: 2,
        code: "DJ" + Number(s.player.roleId) + "-2",
        startAt: Date.now(),
        endAt: Date.now() + 1021750,
        duJieType: 1,
        finished: false
      },
      startTime: Date.now(),
      history: [],
      completedIds: [],
      claimedRewardIds: {},
      cooldownEnd: 0
    };
    store.save();
  });
  const d14Login = freshLoginFrames(d14);
  reward = assertNoSharePopup(d14Login.frames, "realm14 active CSLogin");
  assert(Number(reward.obj.DuJieStatus) === 2, "realm14 active CSLogin should sync InDuJie(2), got " + reward.obj.DuJieStatus);
  const d14Re = relogin(d14Login.user);
  reward = assertNoSharePopup(d14Re, "realm14 active CSReLogin");
  assert(Number(reward.obj.DuJieStatus) === 2, "realm14 active CSReLogin should sync InDuJie(2)");

  // d) 主动查询 CSQuerySelfBuildingDuJieReq、帮派渡劫列表及起劫失败路径：帧完整且 protobuf 可编解码
  store.runWithSave(d14Login.user.key, function () {
    let r = call(plainCtx, "CSQuerySelfBuildingDuJieReq", {}, "dujie self query");
    const selfFrame = find(r, "SCQuerySingleBuildingDuJieResp");
    assert(!!selfFrame && selfFrame.obj.SelfInfo, "CSQuerySelfBuildingDuJieReq must return SCQuerySingleBuildingDuJieResp");
    assert(Number(selfFrame.obj.SelfInfo.DuJieRoleInfo.JuLingZhenLevel) === 14, "active dujie self info JuLingZhenLevel must be 14");
    assert(Number(selfFrame.obj.SelfInfo.DuJieRoleType) === 1, "active dujie self info DuJieRoleType must be 1");
    assert(Number(selfFrame.obj.SelfInfo.DuJieRoleInfo.RoleId) === Number(d14Login.user.roleId), "active dujie self info RoleId mismatch");

    r = call(plainCtx, "CSGuildBuildingDuJieListReq", {}, "dujie guild list active");
    const g = find(r, "SCGuildBuildingDuJieListResp");
    assert(!!g && Array.isArray(g.obj.Infos) && g.obj.Infos.length === 1, "guild dujie list should include active dujie");
    assert(Number(g.obj.Infos[0].DuJieRoleInfo.JuLingZhenLevel) === 14, "guild dujie list JuLingZhenLevel must be 14");

    // 失败路径：重复起劫（已有未结束 active）与非法 DuJieId 均不得下发 SCQuerySingleBuildingDuJieResp
    r = call(plainCtx, "CSDuJieWorldStartReq", { DuJieId: 2 }, "dujie start while active");
    assert(!!find(r, "SCDuJieWorldStartResp") && !!find(r, "SCQueryBuildingDuJieReward"), "dujie start reject must return resp + reward state");
    assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie start reject must not push SCQuerySingleBuildingDuJieResp");
    r = call(plainCtx, "CSDuJieWorldStartReq", { DuJieId: 9999 }, "dujie start invalid id");
    assert(!!find(r, "SCDuJieWorldStartResp") && !!find(r, "SCQueryBuildingDuJieReward"), "dujie start invalid must return resp + reward state");
    assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie start invalid must not push SCQuerySingleBuildingDuJieResp");
  });

  // 起劫成功 -> 渡劫中 -> 完成：不推 SCQuerySingleBuildingDuJieResp，状态枚举与客户端一致
  const starter = login(930013);
  store.runWithSave(starter.key, function () {
    const s = store.get();
    s.player.realm = 14;
    const b1001 = s.buildings.find(function (b) { return Number(b.id) === 1001; });
    b1001.level = 14;
    b1001.upgradeEnd = 0;
    s.dujie = {
      rewardCntUsed: 0,
      duJieStatus: 0,
      helpers: [],
      helped: {},
      active: null,
      startTime: 0,
      history: [],
      completedIds: [],
      claimedRewardIds: {},
      cooldownEnd: 0
    };
    store.save();

    let r = call(plainCtx, "CSDuJieWorldStartReq", { DuJieId: 2 }, "dujie start success");
    const startResp = find(r, "SCDuJieWorldStartResp");
    assert(!!startResp && Number(startResp.obj.DuJieId) === 2, "dujie start success DuJieId should be 2");
    assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie start success must not push SCQuerySingleBuildingDuJieResp");
    const startState = find(r, "SCQueryBuildingDuJieReward");
    assert(!!startState && Number(startState.obj.DuJieStatus) === 2, "dujie start success must push InDuJie(2) state");

    r = call(plainCtx, "CSDuJieFinishedReq", { DuJieType: 1 }, "dujie finish too early");
    assert(Number(s.dujie.duJieStatus) === 2, "dujie early finish must keep InDuJie(2)");
    s.dujie.active.endAt = Date.now() - 1000;
    const item70BeforeFinish = Number(s.items["70"]) || 0;
    r = call(plainCtx, "CSDuJieFinishedReq", { DuJieType: 1 }, "dujie finish success");
    assert(!!find(r, "SCDuJieFinishedResp") && !!find(r, "SCQueryBuildingDuJieReward"), "dujie finish must return resp + reward state");
    assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie finish must not push SCQuerySingleBuildingDuJieResp");
    assert(Number(find(r, "SCQueryBuildingDuJieReward").obj.DuJieStatus) === 3, "dujie finish must sync DuJieSuccess(3)");
    assert(!find(r, "SCGetBuildingDuJieReward") && (Number(s.items["70"]) || 0) === item70BeforeFinish, "dujie finish must not grant reward before claim");
    r = call(plainCtx, "CSGetBuildingDuJieReward", {}, "dujie claim reward");
    const claimResp = find(r, "SCGetBuildingDuJieReward");
    assert(!!claimResp && (claimResp.obj.Rewards || []).length > 0, "dujie claim must return rewards");
    const claimState = find(r, "SCQueryBuildingDuJieReward");
    assert(!!claimState && Number(claimState.obj.DuJieStatus) === 4, "dujie claim must push DuJieRewardRecieved(4) state");
    assert((Number(s.items["70"]) || 0) === item70BeforeFinish + 10, "dujie claim must grant item 70 once");
    r = call(plainCtx, "CSGetBuildingDuJieReward", {}, "dujie claim duplicate");
    assert((find(r, "SCGetBuildingDuJieReward").obj.Rewards || []).length === 0 && Number(s.dujie.duJieStatus) === 4, "dujie duplicate claim must not grant again");

    // finished 后帮派列表为空；无 active 的 selfInfo 不伪造分享码且类型默认为 1
    r = call(plainCtx, "CSGuildBuildingDuJieListReq", {}, "dujie guild list finished");
    assert(find(r, "SCGuildBuildingDuJieListResp").obj.Infos.length === 0, "finished dujie should leave guild list");
    s.dujie.active = null;
    s.dujie.duJieStatus = 0;
    store.save();
    r = call(plainCtx, "CSQuerySelfBuildingDuJieReq", {}, "dujie self query inactive");
    const inactiveSelf = find(r, "SCQuerySingleBuildingDuJieResp");
    assert(!!inactiveSelf && inactiveSelf.obj.SelfInfo.BuildingDuJieCode === "" && Number(inactiveSelf.obj.SelfInfo.DuJieRoleType) === 1, "inactive self info must not fake code and must default DuJieRoleType=1");
  });

  ok("dujie login/reLogin never push SCQuerySingleBuildingDuJieResp; reward state + active query/start/finish protocols ok");
})();

// ===========================================================================
// 8) 管理员在线 PATCH / 发奖：SCItemChangeResp / SCItemListResp / SCRoleCombatResp / SCPropUpdate
// ===========================================================================
(async function adminHudPush() {
  const u = login(930009);
  const online = [{ roleId: u.roleId, saveKey: u.key, userId: u.userId, serverId: 1 }];
  const pushed = [];
  const admin = createAdminApi({
    startedAt: Date.now(),
    adminDistDir: path.join(tmpDir, "no-admin-dist"),
    getOnlinePlayers: function () { return online; },
    kickRole: function () { return 0; },
    kickUser: function () { return 0; },
    pushToRole: function (rid, frames) {
      if (Number(rid) === u.roleId) pushed.push(frames);
      return (frames || []).length;
    },
    pushToAll: function () { return 0; }
  });
  const server = http.createServer(function (req, res) {
    let urlObj;
    try { urlObj = new URL(req.url || "/", "http://127.0.0.1"); } catch (e) { urlObj = null; }
    if (urlObj) admin.handle(req, res, urlObj);
    else { res.writeHead(400); res.end("{}"); }
  });
  await new Promise(function (resolve) { server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  function reqJson(method, pathname, body, token) {
    return new Promise(function (resolve, reject) {
      const data = Buffer.from(JSON.stringify(body || {}));
      const headers = {
        "Content-Type": "application/json",
        "Content-Length": data.length
      };
      if (token) headers["Authorization"] = "Bearer " + token;
      const rq = http.request({ host: "127.0.0.1", port: port, path: pathname, method: method, headers: headers }, function (res) {
        let raw = "";
        res.on("data", function (c) { raw += c; });
        res.on("end", function () {
          try { resolve({ status: res.statusCode, json: JSON.parse(raw) }); }
          catch (e) { resolve({ status: res.statusCode, raw: raw }); }
        });
      });
      rq.on("error", reject);
      rq.end(data);
    });
  }
  try {
    const loginRes = await reqJson("POST", "/api/admin/login", { username: "admin", password: "admin123" });
    assert(loginRes.status === 200 && loginRes.json && loginRes.json.ok, "admin login failed: " + JSON.stringify(loginRes));
    const token = loginRes.json.data.token;

    // 8a) 在线发奖：SCItemChangeResp 在 SCItemListResp 之前，Delta/Finial 准确
    let before;
    store.runWithSave(u.key, function () { before = handlers.itemCountsSnapshot(store.get()); });
    pushed.length = 0;
    let r = await reqJson("POST", "/api/admin/players/" + u.roleId + "/grant", { items: [{ id: 3, count: 100 }, { id: 70, count: 5 }] }, token);
    assert(r.status === 200 && r.json && r.json.ok, "admin grant failed: " + JSON.stringify(r));
    assert(pushed.length > 0, "admin grant must push frames to online role");
    let frames = pushed[pushed.length - 1];
    assertEncodable(frames, "admin grant push");
    assert(frames[0].name === "SCItemChangeResp", "admin grant push should lead with SCItemChangeResp: " + namesOf(frames).join(","));
    assert(indexOfName(frames, "SCItemChangeResp") < indexOfName(frames, "SCItemListResp"), "admin grant: change before list");
    store.runWithSave(u.key, function () {
      const s = store.get();
      assertChangeFrame(frames, s, before, "admin grant");
      const list = find(frames, "SCItemListResp").obj.ItemList || [];
      const item3 = list.find(function (it) { return Number(it.ItemId) === 3; });
      assert(item3 && Number(item3.Count) === Number(s.items["3"]), "admin grant SCItemListResp must match final balance");
    });

    // 8b) 在线 PATCH 等级/境界/资源：推 SCRoleInfoUpdate + SCItemChangeResp + SCItemListResp + SCRoleCombatResp + SCPropUpdate
    store.runWithSave(u.key, function () { before = handlers.itemCountsSnapshot(store.get()); });
    pushed.length = 0;
    r = await reqJson("PATCH", "/api/admin/players/" + u.roleId, { level: 10, realm: 2, currencyDeltas: { 3: -50 } }, token);
    assert(r.status === 200 && r.json && r.json.ok, "admin patch failed: " + JSON.stringify(r));
    assert(pushed.length > 0, "admin PATCH must push frames to online role");
    frames = pushed[pushed.length - 1];
    assertEncodable(frames, "admin PATCH push");
    ["SCRoleInfoUpdate", "SCItemChangeResp", "SCItemListResp", "SCRoleCombatResp", "SCPropUpdate"].forEach(function (n) {
      assert(!!find(frames, n), "admin PATCH push missing frame " + n + ": " + namesOf(frames).join(","));
    });
    assert(indexOfName(frames, "SCItemChangeResp") < indexOfName(frames, "SCItemListResp"), "admin PATCH: change before list");
    store.runWithSave(u.key, function () {
      const s = store.get();
      assertChangeFrame(frames, s, before, "admin PATCH");
      const total = assertCombatFrame(frames, s, "admin PATCH");
      assert(total === handlers.playerCombatScore(s), "admin PATCH combat total must match authoritative score");
      const props = find(frames, "SCPropUpdate").obj.Props || {};
      assert(Number(props["21000"]) > 0 && Number(props["22000"]) > 0 && Number(props["23000"]) > 0, "admin PATCH SCPropUpdate must carry recalculated battle props");
    });
  } finally {
    await new Promise(function (resolve) { server.close(resolve); });
  }
  ok("admin online grant/PATCH push SCItemChangeResp + SCItemListResp + SCRoleCombatResp + SCPropUpdate with correct item/combat contract");
})()
  .then(function () {
    console.log("ALL TOP HUD SYNC CHECKS PASSED");
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  })
  .catch(function (err) {
    console.error(err && err.stack ? err.stack : err);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    process.exitCode = 1;
  });
