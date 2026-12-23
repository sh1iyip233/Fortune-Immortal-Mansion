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

  // ================= 红包 =================
  (function redPacketSection() {
    const now = Date.now();
    const w = world.data();
    w.redPackets = w.redPackets || { nextId: 100001, packets: {} };
    w.redPackets.packets["777001"] = {
      redPacketId: 777001,
      cfgId: 1,
      sendRoleId: userIdB,
      sendName: "交易测试乙",
      sendHeadUrl: "",
      sendProfessionId: 1,
      sendRealm: 1,
      createTime: now,
      expireTime: now + 3600 * 1000,
      hideTimeTs: 0,
      likeRoleIds: [],
      skinList: [],
      receivers: []
    };
    w.redPackets.packets["777002"] = {
      redPacketId: 777002,
      cfgId: 2,
      sendRoleId: userId,
      sendName: "交易测试甲",
      sendHeadUrl: "",
      sendProfessionId: 1,
      sendRealm: 1,
      createTime: now,
      expireTime: now + 3600 * 1000,
      hideTimeTs: 0,
      likeRoleIds: [],
      skinList: [],
      receivers: []
    };

    // 简易列表
    let r = call("CSRedPacketSimpleListReq", { RoleId: userId, RedPacketIds: [777001] });
    let list = first(r).RedPackets || [];
    assert(list.length === 1 && Number(list[0].RedPacketId) === 777001 && Number(list[0].RedPacketCfgId) === 1, "red packet simple list");
    assert(Array.isArray(list[0].RecvRoleIds) && list[0].RecvRoleIds.length === 0, "red packet simple receivers empty");

    // 详情
    r = call("CSRedPacketInfoReq", { RoleId: userId, RedPacketIds: [777001] });
    let packets = first(r).RedPackets || [];
    assert(packets.length === 1 && Number(packets[0].SendRoleId) === userIdB && packets[0].SendName === "交易测试乙", "red packet info header");
    assert(Array.isArray(packets[0].Receivers) && packets[0].Receivers.length === 0, "red packet info receivers empty");

    // 甲领取
    const before101 = Number(s.items["101"]) || 0;
    const before201 = Number(s.items["201"]) || 0;
    r = call("CSRecvRedPacketReq", { RoleId: userId, RedPacketId: 777001 });
    let rp = first(r).RedPacket;
    assert(rp && Number(rp.RedPacketId) === 777001 && rp.Receivers.length === 1, "red packet recv adds receiver");
    const recv = rp.Receivers[0];
    assert(Number(recv.RoleId) === userId && recv.IsRecv === true && Number(recv.ItemNum) === 1, "red packet receiver fields");
    assert(Number(recv.ContentId) === 101 || Number(recv.ContentId) === 201, "red packet content id");
    assert(Number(recv.ItemId) === Number(recv.ContentId), "red packet item matches content");
    const gained = Number(recv.ItemId) === 201 ? (Number(s.items["201"]) - before201) : (Number(s.items["101"]) - before101);
    assert(gained === 1, "red packet grants item");
    assert(Number(s.redPacket.count) === 1 && Number(s.redPacket.last) > 0, "red packet daily counter");

    // 重复领取不重复发奖
    const countBefore = Number(s.redPacket.count);
    const qtyBefore = Number(s.items[String(recv.ItemId)]);
    r = call("CSRecvRedPacketReq", { RoleId: userId, RedPacketId: 777001 });
    assert(first(r).RedPacket.Receivers.length === 1 && Number(s.redPacket.count) === countBefore, "red packet duplicate claim rejected");
    assert(Number(s.items[String(recv.ItemId)]) === qtyBefore, "red packet duplicate no double reward");

    // RecvUpdate 回传当前计数（不增加）
    r = call("CSRedPacketRecvUpdateReq", { RoleId: userId });
    assert(Number(first(r).TodayRecvCnt) === countBefore && Number(first(r).LastRecvTime) > 0, "red packet recv update reports count");

    // 每日上限 10 次
    s.redPacket.count = 10;
    r = call("CSRecvRedPacketReq", { RoleId: userId, RedPacketId: 777002 });
    assert(first(r).RedPacket.Receivers.length === 0, "red packet daily cap enforced");
    s.redPacket.count = countBefore;

    // 乙领取同一红包
    let br2 = asB(function () {
      sb.redPacket = { day: "", count: 0, last: 0 };
      return call("CSRecvRedPacketReq", { RoleId: userIdB, RedPacketId: 777001 });
    });
    assert(first(br2).RedPacket.Receivers.length === 2 && Number(sb.redPacket.count) === 1, "second role can claim packet");

    // 不存在的红包返回空结构
    r = call("CSRecvRedPacketReq", { RoleId: userId, RedPacketId: 999999 });
    assert(!first(r).RedPacket || !Number(first(r).RedPacket.RedPacketId), "unknown red packet returns empty");
    log("红包：简易列表/详情/领取发奖/重复与上限校验/多账号领取");
  })();

  // 清理本次测试生成的共享订单，避免污染后续会话
  try {
    const w = world.data();
    if (w.bid && w.bid.orders) {
      createdOrderIds.forEach(function (id) { delete w.bid.orders[String(id)]; });
    }
    if (w.redPackets && w.redPackets.packets) {
      delete w.redPackets.packets["777001"];
      delete w.redPackets.packets["777002"];
    }
    world.saveNow();
  } catch (e) {}

  // ================= 覆盖审计 =================
  const kw = ["Bid", "ItemExchange", "RedPacket", "RecvRedPacket"];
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
