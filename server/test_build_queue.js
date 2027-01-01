"use strict";
/*
 * 建造队列解锁回归测试（进程内驱动真实派发表 + protobuf 编解码）：
 * 1. 新号购买 100904/100905：立即推送 SCPropUpdate{1002:2/3} + SCPrivilegeCardInfoNotify(State=Unlock)
 *    并持久化特权卡/礼包历史；重复购买被限购拒绝。
 * 2. 代金券路径 CSBuyGiftRewardReq 同样生效。
 * 3. 旧存档（已购礼包/背包有队列道具/特权卡记录缺失）登录 CSLogin 时自愈并下发正确 1002。
 * 4. CSUseItemReq 使用 item 27 兜底激活。
 *
 * Usage: node test_build_queue.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-bq-test-"));
process.env.ZH_DATA_DIR = tmpDir;
process.env.ZH_LOG = "0";

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");

function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAILED: " + msg); }
function ok(msg) { console.log("  [ok] " + msg); }
function find(r, name) { return r.find(function (x) { return x.name === name; }); }
function call(ctx, name, body) {
  const responses = handlers.handle(ctx, { name: name, body: body || {} });
  assert(Array.isArray(responses) && responses.length > 0, name + " no responses");
  responses.forEach(function (r) {
    assert(!!r.name, name + " response without name");
    const buf = proto.encodeMessage(r.name, r.obj || {});
    const back = proto.decodeMessage(r.name, buf);
    assert(back && typeof back === "object", name + " -> " + r.name + " decode failed");
  });
  return responses;
}
const ctx = { log: function () {}, journal: function () {} };

// ---------- 1. 新号直接购买 100904 / 100905 ----------
(function freshPurchase() {
  const uid = 885000001;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "队列测试甲" });
    let r = call(ctx, "CSGMRecharge", { CommodityId: 100904, GoodsID: "SZTY206060012" });
    assert(find(r, "SCGMRecharge").obj.ErrCode === 0, "100904 recharge ok");
    const pu = find(r, "SCPropUpdate");
    assert(!!pu && Number(pu.obj.Props[1002]) === 2, "100904 purchase pushes building_queue=2");
    const pn = find(r, "SCPrivilegeCardInfoNotify");
    const c101 = pn && pn.obj.Cards.find(function (c) { return Number(c.PrivilegeId) === 101; });
    assert(c101 && Number(c101.State) === 3, "privilege 101 State=3 (Unlock)");
    assert(Number(s.recharge.history["100904"]) === 1, "history 100904=1");
    assert(Number(s.items["27"]) === 1, "item 27 granted");
    assert(s.privilege.cards["101"] && s.privilege.cards["101"].permanent === true, "privilege 101 persisted permanent");
    assert(Number(s.privilege.cards["101"].privilegeExpiredTime) > Date.now(), "privilege 101 expiry active");
    ok("100904 purchase -> SCPropUpdate 1002=2 + privilege 101 State=3 + item 27");

    r = call(ctx, "CSGMRecharge", { CommodityId: 100904, GoodsID: "SZTY206060012" });
    assert(find(r, "SCGMRecharge").obj.ErrCode === 2, "duplicate 100904 rejected");
    assert(!find(r, "SCPropUpdate"), "duplicate purchase no prop push");
    assert(Number(s.recharge.history["100904"]) === 1, "history still 1");

    r = call(ctx, "CSGMRecharge", { CommodityId: 100905, GoodsID: "SZTY206060030" });
    assert(find(r, "SCGMRecharge").obj.ErrCode === 0, "100905 recharge ok");
    const pu3 = find(r, "SCPropUpdate");
    assert(pu3 && Number(pu3.obj.Props[1002]) === 3, "100905 purchase pushes building_queue=3");
    const pn3 = find(r, "SCPrivilegeCardInfoNotify");
    const c104 = pn3 && pn3.obj.Cards.find(function (c) { return Number(c.PrivilegeId) === 104; });
    assert(c104 && Number(c104.State) === 3, "privilege 104 State=3");
    assert(Number(s.items["48"]) === 1, "item 48 granted");
    assert(Number(s.privilege.cards["104"].privilegeExpiredTime) > Date.now(), "privilege 104 active");
    ok("100905 purchase -> SCPropUpdate 1002=3 + privilege 104 State=3 + item 48");

    r = call(ctx, "CSGMRecharge", { CommodityId: 100905, GoodsID: "SZTY206060030" });
    assert(find(r, "SCGMRecharge").obj.ErrCode === 2, "duplicate 100905 rejected");
    ok("duplicate purchases rejected");
  });
})();

// ---------- 2. 代金券路径 CSBuyGiftRewardReq ----------
(function voucherPurchase() {
  const uid = 885000002;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "队列测试乙" });
    s.items["1"] = 100;
    const r = call(ctx, "CSBuyGiftRewardReq", { GiftId: 100904 });
    assert(find(r, "SCBuyGiftRewardResp"), "buy gift resp");
    const pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 2, "voucher purchase pushes building_queue=2");
    assert(find(r, "SCPrivilegeCardInfoNotify"), "voucher purchase pushes privilege notify");
    assert(Number(s.recharge.history["100904"]) === 1, "voucher history recorded");
    assert(Number(s.items["27"]) === 1, "voucher item 27 granted");
    ok("voucher purchase -> SCPropUpdate 1002=2 + privilege push");
  });
})();

// ---------- 3. 旧存档自愈 + 登录下发 ----------
function makeLegacy(uid, mutate) {
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "老存档" + uid });
    mutate(s);
    store.save();
  });
}
function login(uid) {
  const session = { authed: true, userId: uid, serverId: 1, token: "test_token" };
  const lctx = { session: session, log: function () {}, journal: function () {}, ws: null };
  return call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
}

(function legacyHeal() {
  const uidA = 885000003;
  makeLegacy(uidA, function (s) {
    s.recharge = { history: { "100904": 1 }, daily: { "100904": 1 }, weekly: {}, monthly: {}, activity: {}, firstRewards: {}, recentOrders: {}, lastUpdate: Date.now() };
    s.items["27"] = 1;
    delete s.privilege;
  });
  let r = login(uidA);
  let pi = find(r, "SCPropInfo");
  assert(pi && Number(pi.obj.Props[1002]) === 2, "legacy A login SCPropInfo 1002=2");
  let pn = find(r, "SCPrivilegeCardInfoNotify");
  let c101 = pn && pn.obj.Cards.find(function (c) { return Number(c.PrivilegeId) === 101; });
  assert(c101 && Number(c101.State) === 3, "legacy A login privilege 101 active");
  const keyA = "u_" + uidA + "_s_1";
  store.runWithSave(keyA, function () {
    const s = store.get();
    assert(s.privilege && s.privilege.cards && s.privilege.cards["101"] && s.privilege.cards["101"].permanent === true, "legacy A healed and persisted");
  });
  r = login(uidA);
  pi = find(r, "SCPropInfo");
  assert(pi && Number(pi.obj.Props[1002]) === 2, "legacy A relogin still 1002=2");
  ok("legacy A (history 100904 + item27) healed on login, 1002=2 persists across relogin");

  const uidB = 885000004;
  makeLegacy(uidB, function (s) {
    s.recharge = { history: { "100904": 1 }, daily: {}, weekly: {}, monthly: {}, activity: {}, firstRewards: {}, recentOrders: {}, lastUpdate: Date.now() };
    delete s.items["27"];
    delete s.privilege;
  });
  r = login(uidB);
  pi = find(r, "SCPropInfo");
  assert(pi && Number(pi.obj.Props[1002]) === 2, "legacy B (history only) login 1002=2");
  ok("legacy B (history 100904 only, item 27 consumed) healed on login");

  const uidC = 885000005;
  makeLegacy(uidC, function (s) {
    s.recharge = { history: { "100904": 1, "100905": 1 }, daily: {}, weekly: {}, monthly: {}, activity: {}, firstRewards: {}, recentOrders: {}, lastUpdate: Date.now() };
    s.items["27"] = 1;
    s.items["48"] = 1;
    delete s.privilege;
  });
  r = login(uidC);
  pi = find(r, "SCPropInfo");
  assert(pi && Number(pi.obj.Props[1002]) === 3, "legacy C login 1002=3");
  ok("legacy C (both gifts) login 1002=3");

  const uidD = 885000006;
  makeLegacy(uidD, function (s) {
    s.items["27"] = 1;
    delete s.privilege;
  });
  r = login(uidD);
  pi = find(r, "SCPropInfo");
  assert(pi && Number(pi.obj.Props[1002]) === 2, "legacy D (item 27 only) login 1002=2");
  ok("legacy D (item 27 possession only) login 1002=2");

  const uidE = 885000007;
  makeLegacy(uidE, function (s) {
    s.items["96"] = 1;
    delete s.privilege;
  });
  r = login(uidE);
  pi = find(r, "SCPropInfo");
  assert(pi && Number(pi.obj.Props[1002]) === 2, "legacy E (item 96 auto_type=9) login 1002=2");
  const keyE = "u_" + uidE + "_s_1";
  store.runWithSave(keyE, function () {
    const s = store.get();
    assert(!s.items["96"], "item 96 auto consumed");
    assert(s.privilege.cards["101"] && s.privilege.cards["101"].permanent === true, "item 96 activated privilege 101");
  });
  ok("legacy E (item 96 auto_type=9) auto converted and activates queue 2");
})();

// ---------- 4. CSUseItemReq 使用 item 27 兜底 ----------
(function useItemFallback() {
  const uid = 885000008;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "道具测试" });
    s.items["27"] = 1;
    delete s.privilege;
    const r = call(ctx, "CSUseItemReq", { ItemId: 27, Count: 1 });
    assert(find(r, "SCUseItemResp").obj.Count === 1, "use item 27 ok");
    const pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 2, "using item 27 pushes building_queue=2");
    assert(!s.items["27"], "item 27 consumed");
    assert(s.privilege.cards["101"], "item 27 activated privilege 101");
    ok("CSUseItemReq item 27 fallback activates queue 2 and pushes SCPropUpdate");
  });
})();

// ---------- 5. 新号无购买：1002=1 ----------
(function freshBase() {
  const uid = 885000009;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "新号" });
    const r = call(ctx, "CSBuildingChangeFairyV2", { Id: 1001, NewFairyId: 0 });
    const pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 1, "fresh user building_queue=1");
    ok("fresh user building_queue=1");
  });
})();

// ---------- 6. 免费试用后再购买（代金券路径）：数值 2->2 也必须推送更新 ----------
(function freeTryThenVoucherBuy() {
  const uid = 885000010;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "试用购买甲" });
    s.items["1"] = 100;
    let r = call(ctx, "CSPrivilegeCardFreeTry", { ProdId: "100904" });
    assert(find(r, "SCPrivilegeCardInfoNotify").obj.State === 2, "free try notify State=2");
    let pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 2, "free try pushes building_queue=2 immediately");
    assert(s.privilege.cards["101"] && s.privilege.cards["101"].freeTryUsed === true, "trial recorded in save");
    assert(!s.privilege.cards["101"].permanent, "trial card not permanent yet");

    // 试用期已让服务端 beforeQueue=2，购买后 afterQueue 仍为 2；礼包奖励道具 27
    // 在 addItem 时已提前激活特权卡，这里验证仍会推送 SCPrivilegeCardInfoNotify(State=3)
    // 与 SCPropUpdate(1002=2)，客户端无需刷新页面即可看到永久解锁。
    r = call(ctx, "CSBuyGiftRewardReq", { GiftId: 100904 });
    assert(find(r, "SCBuyGiftRewardResp"), "voucher purchase during trial ok");
    const pn = find(r, "SCPrivilegeCardInfoNotify");
    assert(pn && Number(pn.obj.State) === 3, "purchase during trial pushes privilege State=3");
    const c101 = pn.obj.Cards.find(function (c) { return Number(c.PrivilegeId) === 101; });
    assert(c101 && Number(c101.State) === 3, "purchase during trial card 101 Unlock");
    pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 2, "purchase during trial pushes building_queue=2");
    assert(s.privilege.cards["101"].permanent === true, "trial promoted to permanent");
    assert(Number(s.recharge.history["100904"]) === 1, "history 100904=1");
    assert(Number(s.items["27"]) === 1, "item 27 granted");
    ok("free trial -> voucher purchase pushes privilege(State=3) + SCPropUpdate 1002=2 without refresh");

    r = call(ctx, "CSBuyGiftRewardReq", { GiftId: 100904 });
    assert(!find(r, "SCPrivilegeCardInfoNotify"), "duplicate purchase no privilege push");
    assert(!find(r, "SCPropUpdate"), "duplicate purchase no prop push");
  });
})();

// ---------- 7. 免费试用后再购买（直购 CSGMRecharge 路径） ----------
(function freeTryThenGMRecharge() {
  const uid = 885000011;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "试用购买乙" });
    let r = call(ctx, "CSPrivilegeCardFreeTry", { ProdId: "100904" });
    assert(find(r, "SCPropUpdate") && Number(find(r, "SCPropUpdate").obj.Props[1002]) === 2, "trial active 1002=2");
    r = call(ctx, "CSGMRecharge", { CommodityId: 100904, GoodsID: "SZTY206060012" });
    assert(find(r, "SCGMRecharge").obj.ErrCode === 0, "100904 recharge during trial ok");
    const pn = find(r, "SCPrivilegeCardInfoNotify");
    const c101 = pn && pn.obj.Cards.find(function (c) { return Number(c.PrivilegeId) === 101; });
    assert(c101 && Number(c101.State) === 3, "recharge during trial pushes privilege State=3");
    const pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 2, "recharge during trial pushes building_queue=2");
    assert(s.privilege.cards["101"].permanent === true, "recharge during trial promoted to permanent");
    ok("free trial -> CSGMRecharge pushes privilege(State=3) + SCPropUpdate 1002=2");
  });
})();

// ---------- 8. 试用后直接使用道具 27：试用 T -> 永久 P 推送 ----------
(function freeTryThenUseItem() {
  const uid = 885000012;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "试用使用道具" });
    let r = call(ctx, "CSPrivilegeCardFreeTry", { ProdId: "100904" });
    assert(find(r, "SCPropUpdate") && Number(find(r, "SCPropUpdate").obj.Props[1002]) === 2, "trial active 1002=2");
    s.items["27"] = 1;
    r = call(ctx, "CSUseItemReq", { ItemId: 27, Count: 1 });
    assert(find(r, "SCUseItemResp").obj.Count === 1, "use item 27 during trial ok");
    const pn = find(r, "SCPrivilegeCardInfoNotify");
    const c101 = pn && pn.obj.Cards.find(function (c) { return Number(c.PrivilegeId) === 101; });
    assert(c101 && Number(c101.State) === 3, "use item during trial pushes privilege State=3");
    const pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 2, "use item during trial pushes building_queue=2");
    assert(s.privilege.cards["101"].permanent === true, "item 27 promoted trial to permanent");
    ok("free trial -> CSUseItemReq item 27 pushes privilege(State=3) + SCPropUpdate 1002=2");
  });
})();

// ---------- 9. 免费试用到期：tick 主动回收队列属性（只推一次） ----------
(function freeTryExpires() {
  const uid = 885000013;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "试用到期" });
    let r = call(ctx, "CSPrivilegeCardFreeTry", { ProdId: "100904" });
    assert(find(r, "SCPropUpdate") && Number(find(r, "SCPropUpdate").obj.Props[1002]) === 2, "trial starts 1002=2");
    s.privilege.cards["101"].freeTryExpiredTime = Date.now() - 1000;
    store.save();
    const frames1 = handlers.tick();
    assert(Array.isArray(frames1) && frames1.length > 0, "tick returns expiry frames");
    const pu = find(frames1, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 1, "expiry tick pushes building_queue=1");
    const pn = find(frames1, "SCPrivilegeCardInfoNotify");
    assert(pn && Number(pn.obj.State) === 0, "expiry tick pushes privilege State=0");
    assert(s.privilege.cards["101"].queueExpiryNotified === true, "expiry marker persisted");
    frames1.forEach(function (f) {
      const buf = proto.encodeMessage(f.name, f.obj || {});
      proto.decodeMessage(f.name, buf);
    });
    const frames2 = handlers.tick();
    assert(!find(frames2, "SCPropUpdate"), "expiry push only once");
    ok("free trial expiry tick pushes SCPropUpdate 1002=1 once");
  });
})();

// ---------- 10. 已购第二队列后，第三队列免费试用/购买（2 -> 3） ----------
(function thirdQueueTrialAndBuy() {
  const uid = 885000014;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "第三队列" });
    s.items["1"] = 200;
    let r = call(ctx, "CSBuyGiftRewardReq", { GiftId: 100904 });
    assert(find(r, "SCPropUpdate") && Number(find(r, "SCPropUpdate").obj.Props[1002]) === 2, "second queue 1002=2");
    r = call(ctx, "CSPrivilegeCardFreeTry", { ProdId: "100905" });
    assert(find(r, "SCPropUpdate") && Number(find(r, "SCPropUpdate").obj.Props[1002]) === 3, "third queue trial pushes 1002=3");
    r = call(ctx, "CSBuyGiftRewardReq", { GiftId: 100905 });
    const pn = find(r, "SCPrivilegeCardInfoNotify");
    const c104 = pn && pn.obj.Cards.find(function (c) { return Number(c.PrivilegeId) === 104; });
    assert(c104 && Number(c104.State) === 3, "third queue purchase pushes card 104 Unlock");
    const pu = find(r, "SCPropUpdate");
    assert(pu && Number(pu.obj.Props[1002]) === 3, "third queue purchase pushes 1002=3");
    assert(s.privilege.cards["104"].permanent === true, "card 104 permanent");
    ok("second queue purchased -> third queue trial/buy pushes 1002=3 and privilege State=3");
  });
})();

console.log("ALL BUILD QUEUE CHECKS PASSED");
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
