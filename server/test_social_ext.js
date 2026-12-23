"use strict";
/*
 * In-process regression test for the 交易 / 社交扩展 subsystems.
 * Drives handlers.handle with real saves (multiple local accounts for
 * cross-account flows) and validates every response through protobuf.
 *
 * Usage: node test_social_ext.js
 */

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const world = require("./lib/world_state");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

const saveKey = "u_" + (970000000 + Math.floor(Math.random() * 2000000)) + "_s_1";
const userId = Number(saveKey.split("_")[1]);
const saveKeyB = "u_" + (userId + 1) + "_s_1";
const userIdB = userId + 1;

const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {}
};

store.runWithSave(saveKey, function () {
  const s = store.loadSave(saveKey, { userId: userId, serverId: 1, roleId: userId, name: "交易测试甲" });
  s.items = Object.assign({}, s.items, { 2: 100000, 3: 100000, 4: 10000, 13: 500, 70: 500 });
  let sb = null;
  store.runWithSave(saveKeyB, function () {
    sb = store.loadSave(saveKeyB, { userId: userIdB, serverId: 1, roleId: userIdB, name: "交易测试乙" });
    sb.items = Object.assign({}, sb.items, { 2: 100000, 3: 100000, 4: 10000, 13: 500, 70: 500 });
  });
  function asB(fn) {
    return store.runWithSave(saveKeyB, function () { return fn(sb); });
  }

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
  function callEmpty(name, body) {
    called.add(name);
    assert(handlers.isExplicit(name), name + " not explicitly dispatched");
    const responses = handlers.handle(ctx, { name: name, body: body || {} });
    assert(Array.isArray(responses), name + " returned non-array");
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

  const createdOrderIds = [];

  // ================= 拍卖行 =================
  (function auctionSection() {
    // 甲挂单
    let r = call("CSBidPlaceOrder", {
      Price: { "2": 200, "3": 100 },
      GvgTreasureEntity: { UniqueId: 9001, CfgId: 101, Score: 88, Cp: 1234, GvgTreasureSlots: [{ No: 1, SlotCfgId: 11, AttrCfgId: 22, Attrs: { "1": 10 } }] }
    });
    let placed = first(r).PlacedBidItem;
    assert(placed && Number(placed.orderId) > 0, "bid place returns orderId");
    createdOrderIds.push(Number(placed.orderId));
    assert(Number(placed.SellerRoleId) === userId && Number(placed.BidShopItemStatus) === 3, "bid place seller/status");
    assert(Number(placed.Price["2"]) === 200 && Number(placed.Price["3"]) === 100, "bid place price map");
    assert(placed.GvgTreasureEntity && Number(placed.GvgTreasureEntity.CfgId) === 101 && Number(placed.GvgTreasureEntity.BidEnityStatus) === 1, "bid place entity");
    const orderId = Number(placed.orderId);

    // 乙查询可见
    let br = asB(function () { return call("CSBidQueryOrder", {}); });
    let list = first(br).BidItems || [];
    assert(list.some(function (o) { return Number(o.orderId) === orderId; }), "bid query other role sees order");

    // 乙余额不足时无法购买
    const savedB2 = Number(sb.items["2"]);
    sb.items["2"] = 100;
    br = asB(function () { return call("CSBidBuyOrder", { OrderId: orderId }); });
    assert(!first(br).BuyedBidItem || !Number(first(br).BuyedBidItem.orderId), "bid buy rejects insufficient currency");
    assert(Number(sb.items["2"]) === 100, "bid buy insufficient leaves balance");
    sb.items["2"] = savedB2;

    // 乙购买
    const beforeA2 = Number(s.items["2"]);
    const beforeA3 = Number(s.items["3"]);
    const beforeB2 = Number(sb.items["2"]);
    const beforeB3 = Number(sb.items["3"]);
    const beforeB101 = Number(sb.items["101"]) || 0;
    br = asB(function () { return call("CSBidBuyOrder", { OrderId: orderId }); });
    const buyed = first(br).BuyedBidItem;
    assert(buyed && Number(buyed.orderId) === orderId && Number(buyed.BuyerRoleId) === userIdB && Number(buyed.BidShopItemStatus) === 2, "bid buy marks buyer/sold");
    assert(Number(sb.items["2"]) === beforeB2 - 200 && Number(sb.items["3"]) === beforeB3 - 100, "bid buy deducts buyer price");
    assert(Number(sb.items["101"]) === beforeB101 + 1, "bid buy delivers treasure item");
    assert(Number(s.items["2"]) === beforeA2 + 200 && Number(s.items["3"]) === beforeA3 + 100, "bid buy credits seller price");
    log("拍卖行：挂单/查询/余额校验/购买结算");

    // 甲再挂一单后取消
    r = call("CSBidPlaceOrder", { Price: { "2": 50 }, GvgTreasureEntity: { UniqueId: 9002, CfgId: 101 } });
    const placed2 = first(r).PlacedBidItem;
    const orderId2 = Number(placed2.orderId);
    assert(orderId2 > 0, "second bid place");
    createdOrderIds.push(orderId2);
    r = call("CSBidQueryOrder", {});
    assert((first(r).BidItems || []).some(function (o) { return Number(o.orderId) === orderId2; }), "own active order visible");
    r = call("CSBidCancelOrder", { OrderId: orderId2 });
    assert(Number(first(r).CanceledBidItem.orderId) === orderId2 && Number(first(r).CanceledBidItem.BidShopItemStatus) === 0, "bid cancel returns canceled item");
    r = call("CSBidQueryOrder", {});
    assert(!(first(r).BidItems || []).some(function (o) { return Number(o.orderId) === orderId2; }), "canceled order hidden from query");

    // 不能购买自己挂的单
    r = call("CSBidPlaceOrder", { Price: { "2": 1 }, GvgTreasureEntity: { UniqueId: 9003, CfgId: 101 } });
    const placed3 = first(r).PlacedBidItem;
    const orderId3 = Number(placed3.orderId);
    createdOrderIds.push(orderId3);
    r = call("CSBidBuyOrder", { OrderId: orderId3 });
    assert(!first(r).BuyedBidItem || !Number(first(r).BuyedBidItem.orderId), "cannot buy own order");
    // 非卖家不能取消
    br = asB(function () { return call("CSBidCancelOrder", { OrderId: orderId3 }); });
    assert(!first(br).CanceledBidItem || !Number(first(br).CanceledBidItem.orderId), "non-seller cannot cancel");
    // 清理最后一单
    r = call("CSBidCancelOrder", { OrderId: orderId3 });
    assert(Number(first(r).CanceledBidItem.orderId) === orderId3, "seller cleanup cancel");
  })();

  // ================= 物品交换 =================
  (function itemExchangeSection() {
    // 配方 1: old_item [[3,10]] -> transform_item [[3,1]]
    const before3 = Number(s.items["3"]);
    let r = call("CSItemExchangeReq", { RoleId: userId, ItemExchangeId: 1, Cnt: 2 });
    let resp = first(r);
    assert(Number(resp.Cnt) === 2 && Number(resp.ItemExchangeId) === 1, "item exchange count/id");
    assert(Number(resp.ItemExchange.Num) === 2 && Number(resp.ItemExchange.CreateUpdateTime) > 0, "item exchange record");
    assert(Number(s.items["3"]) === before3 - 10 * 2 + 1 * 2, "item exchange consumes and grants");
    // 查询自己的兑换记录
    r = call("CSItemExchangeListReq", { RoleId: userId });
    assert(first(r).RoleId === userId && (first(r).ItemExchanges || []).some(function (e) {
      return Number(e.ItemExchangeId) === 1 && Number(e.Num) === 2;
    }), "item exchange list contains record");
    // 再次兑换同配方累加
    r = call("CSItemExchangeReq", { RoleId: userId, ItemExchangeId: 1, Cnt: 3 });
    resp = first(r);
    assert(Number(resp.Cnt) === 3 && Number(resp.ItemExchange.Num) === 5, "item exchange accumulates Num");
    // 不存在的配方 / 非法次数被拒绝
    const before3b = Number(s.items["3"]);
    r = call("CSItemExchangeReq", { RoleId: userId, ItemExchangeId: 999999, Cnt: 1 });
    assert(Number(first(r).Cnt) === 0, "unknown exchange recipe rejected");
    r = call("CSItemExchangeReq", { RoleId: userId, ItemExchangeId: 1, Cnt: 0 });
    assert(Number(first(r).Cnt) === 0, "zero count exchange rejected");
    assert(Number(s.items["3"]) === before3b, "failed exchange leaves items");
    // 查询其他角色的列表（乙尚未兑换 -> 空）
    r = call("CSItemExchangeListReq", { RoleId: userIdB });
    assert(first(r).RoleId === userIdB && (first(r).ItemExchanges || []).length === 0, "other role exchange list empty");
    log("物品交换：配方兑换/扣材料/累加记录/列表查询/非法拒绝");
  })();

  // 清理本次测试生成的共享订单，避免污染后续会话
  try {
    const w = world.data();
    if (w.bid && w.bid.orders) {
      createdOrderIds.forEach(function (id) { delete w.bid.orders[String(id)]; });
      world.saveNow();
    }
  } catch (e) {}

  // ================= 覆盖审计 =================
  const kw = ["Bid", "ItemExchange"];
  const targets = Object.keys(proto.byName).filter(function (n) {
    if (!n.startsWith("CS")) return false;
    // CSItemExchangeListResp 是服务端回包（协议名以 CS 开头），不是请求。
    if (n === "CSItemExchangeListResp") return false;
    return kw.some(function (k) { return n.indexOf(k) >= 0; });
  });
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL TRADE / SOCIAL EXT CHECKS PASSED (" + saveKey + ")");
});
