"use strict";
/*
 * In-process regression test for the 交易 / 社交扩展 subsystems.
 * Drives handlers.handle with real saves (multiple local accounts for
 * cross-account flows) and validates every response through protobuf.
 *
 * Usage: node test_social_ext.js
 */

// Batch D: 未显式传入 ZH_DATA_DIR 时自动隔离到系统临时目录，避免污染 server/data/。
if (!process.env.ZH_DATA_DIR) {
  const __isoFs = require("fs");
  const __isoOs = require("os");
  const __isoPath = require("path");
  const __isoDir = __isoPath.join(__isoOs.tmpdir(), "zh-social-test-" + process.pid + "-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36));
  process.env.ZH_DATA_DIR = __isoDir;
  process.on("exit", function () {
    try { __isoFs.rmSync(__isoDir, { recursive: true, force: true }); } catch (e) {}
  });
}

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

const pushes = [];
const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {},
  pushToRole: function (rid, frames) {
    pushes.push({ rid: Number(rid), frames: frames || [] });
  }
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
    assert(handlers.isExplicit(name), name + " is not explicitly dispatched");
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
  function dayKeyOf(ts) {
    const d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function yesterdayKeyOf(ts) {
    const d = new Date(ts || Date.now());
    d.setDate(d.getDate() - 1);
    return dayKeyOf(d.getTime());
  }

  const createdOrderIds = [];

  // ================= 拍卖行 =================
  (function auctionSection() {
    // 挂单需真实扣除/托管卖家物品（UniqueId 唯一实体）。
    s.items["101"] = 3;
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
    assert(Number(s.items["101"]) === 2, "bid place escrows seller item");
    const orderId = Number(placed.orderId);

    // UniqueId=0 禁止挂单；重复 UniqueId 禁止挂单；库存不足禁止挂单。
    r = call("CSBidPlaceOrder", { Price: { "2": 10 }, GvgTreasureEntity: { UniqueId: 0, CfgId: 101 } });
    assert(!first(r).PlacedBidItem || !Number(first(r).PlacedBidItem.orderId), "bid place rejects UniqueId=0");
    assert(Number(s.items["101"]) === 2, "rejected UniqueId=0 leaves inventory");
    r = call("CSBidPlaceOrder", { Price: { "2": 10 }, GvgTreasureEntity: { UniqueId: 9001, CfgId: 101 } });
    assert(!first(r).PlacedBidItem || !Number(first(r).PlacedBidItem.orderId), "bid place rejects duplicate active UniqueId");
    assert(Number(s.items["101"]) === 2, "duplicate UniqueId leaves inventory");
    s.items["101"] = 0;
    r = call("CSBidPlaceOrder", { Price: { "2": 10 }, GvgTreasureEntity: { UniqueId: 9901, CfgId: 101 } });
    assert(!first(r).PlacedBidItem || !Number(first(r).PlacedBidItem.orderId), "bid place rejects unowned item");
    s.items["101"] = 2;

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
    const boughtEntity = sb.gvgTreasureEntities && sb.gvgTreasureEntities["9001"];
    assert(boughtEntity && Number(boughtEntity.UniqueId) === 9001 && Number(boughtEntity.Cp) === 1234 &&
      Array.isArray(boughtEntity.GvgTreasureSlots) && boughtEntity.GvgTreasureSlots.length === 1 &&
      Number(boughtEntity.GvgTreasureSlots[0].Attrs["1"]) === 10, "bid buy preserves unique entity attributes");
    assert(Number(s.items["2"]) === beforeA2 + 200 && Number(s.items["3"]) === beforeA3 + 100, "bid buy credits seller price");
    log("拍卖行：挂单/查询/余额校验/购买结算");

    // 甲再挂一单后取消（取消退还原物品）
    const beforeCancel101 = Number(s.items["101"]) || 0;
    r = call("CSBidPlaceOrder", { Price: { "2": 50 }, GvgTreasureEntity: { UniqueId: 9002, CfgId: 101 } });
    const placed2 = first(r).PlacedBidItem;
    const orderId2 = Number(placed2.orderId);
    assert(orderId2 > 0, "second bid place");
    assert(Number(s.items["101"]) === beforeCancel101 - 1, "second bid place escrows item");
    createdOrderIds.push(orderId2);
    r = call("CSBidQueryOrder", {});
    assert((first(r).BidItems || []).some(function (o) { return Number(o.orderId) === orderId2; }), "own active order visible");
    r = call("CSBidCancelOrder", { OrderId: orderId2 });
    assert(Number(first(r).CanceledBidItem.orderId) === orderId2 && Number(first(r).CanceledBidItem.BidShopItemStatus) === 0, "bid cancel returns canceled item");
    assert(Number(s.items["101"]) === beforeCancel101, "bid cancel returns escrowed item");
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

    // 双端交换（RoleId!=自己）：配方 10 old=[[82041,27]] -> transform=[[80004,10]]
    s.items["82041"] = 54;
    sb.items["80004"] = 20;
    const beforeA80004 = Number(s.items["80004"]) || 0;
    const beforeB82041 = Number(sb.items["82041"]) || 0;
    r = call("CSItemExchangeReq", { RoleId: userIdB, ItemExchangeId: 10, Cnt: 2 });
    resp = first(r);
    assert(Number(resp.Cnt) === 2 && Number(resp.ItemExchangeId) === 10, "bilateral exchange succeeds");
    assert((Number(s.items["82041"]) || 0) === 0 && Number(s.items["80004"]) === beforeA80004 + 20, "bilateral exchange updates initiator stock");
    assert((Number(sb.items["80004"]) || 0) === 0 && Number(sb.items["82041"]) === beforeB82041 + 54, "bilateral exchange updates target stock");
    assert(sb.itemExchange && sb.itemExchange["10"] && Number(sb.itemExchange["10"].num) === 2, "bilateral exchange persists target record");
    // 对端库存不足 -> 原子拒绝，双方不变
    s.items["82041"] = 27;
    sb.items["80004"] = 5;
    const aBefore41 = Number(s.items["82041"]);
    const bBefore4 = Number(sb.items["80004"]);
    r = call("CSItemExchangeReq", { RoleId: userIdB, ItemExchangeId: 10, Cnt: 1 });
    assert(Number(first(r).Cnt) === 0, "bilateral exchange rejects when target short");
    assert(Number(s.items["82041"]) === aBefore41 && Number(sb.items["80004"]) === bBefore4, "rejected bilateral exchange leaves both sides unchanged");
    // 对端角色不存在 -> 拒绝
    r = call("CSItemExchangeReq", { RoleId: 99999999, ItemExchangeId: 1, Cnt: 1 });
    assert(Number(first(r).Cnt) === 0, "bilateral exchange rejects missing target role");
    log("物品交换：配方兑换/扣材料/累加记录/列表查询/双端原子交换/非法拒绝");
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

    // 自动触发世界红包：不传 ID 时列表不再恒空（按 hongbao_tbhongbao 配置补齐可抢红包）。
    r = call("CSRedPacketSimpleListReq", { RoleId: userId });
    list = first(r).RedPackets || [];
    assert(list.length >= 4, "red packet auto-trigger populates world packets");
    assert(list.some(function (p) { return Number(p.RedPacketId) >= 100001 && Number(p.RedPacketCfgId) > 0; }), "red packet auto packets have valid ids/cfg");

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

    // RecvUpdate 只读回传当前计数（不增加）
    r = call("CSRedPacketRecvUpdateReq", { RoleId: userId });
    assert(Number(first(r).TodayRecvCnt) === countBefore && Number(first(r).LastRecvTime) > 0, "red packet recv update reports count");
    r = call("CSRedPacketRecvUpdateReq", { RoleId: userId });
    assert(Number(first(r).TodayRecvCnt) === countBefore, "red packet recv update does not increment count");

    // 每日上限（读表：constant.chat_hongbao_limit = 20）
    s.redPacket.count = 20;
    r = call("CSRecvRedPacketReq", { RoleId: userId, RedPacketId: 777002 });
    assert(first(r).RedPacket.Receivers.length === 0, "red packet daily cap enforced");
    s.redPacket.count = countBefore;
    // 越权代领被拒绝
    r = call("CSRecvRedPacketReq", { RoleId: userIdB, RedPacketId: 777002 });
    assert(first(r).RedPacket.Receivers.length === 0 && Number(s.redPacket.count) === countBefore, "red packet cannot claim for other role");

    // 乙领取同一红包
    let br2 = asB(function () {
      sb.redPacket = { day: "", count: 0, last: 0 };
      return call("CSRecvRedPacketReq", { RoleId: userIdB, RedPacketId: 777001 });
    });
    assert(first(br2).RedPacket.Receivers.length === 2 && Number(sb.redPacket.count) === 1, "second role can claim packet");

    // 真随机手气最佳：每个红包只产出一次 top_reward
    w.redPackets.packets["777003"] = {
      redPacketId: 777003,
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
    s.redPacket.count = 0;
    s.redPacket.last = 0;
    const origRandom = Math.random;
    Math.random = function () { return 0; };
    try {
      r = call("CSRecvRedPacketReq", { RoleId: userId, RedPacketId: 777003 });
      let topRec = first(r).RedPacket.Receivers[0];
      assert(Number(topRec.ContentId) === 201, "top reward granted on first lucky roll");
      br2 = asB(function () {
        sb.redPacket = { day: "", count: 0, last: 0 };
        return call("CSRecvRedPacketReq", { RoleId: userIdB, RedPacketId: 777003 });
      });
      const recs = first(br2).RedPacket.Receivers || [];
      assert(recs.length === 2, "second role claims after top");
      assert(Number(recs[1].ContentId) === 101, "top reward not duplicated after claimed");
    } finally {
      Math.random = origRandom;
    }

    // 不存在的红包返回空结构
    r = call("CSRecvRedPacketReq", { RoleId: userId, RedPacketId: 999999 });
    assert(!first(r).RedPacket || !Number(first(r).RedPacket.RedPacketId), "unknown red packet returns empty");
    log("红包：简易列表/详情/领取发奖/重复与上限校验/多账号领取/自动触发/手气最佳去重");
  })();

  // ================= 师徒 =================
  (function shiTuSection() {
    function setBuilding(st, id, level) {
      const b = (st.buildings || []).find(function (x) { return Number(x.id) === Number(id); });
      if (b) b.level = level;
    }
    setBuilding(s, 1001, 15);
    setBuilding(sb, 1001, 11);
    // 师徒境界门槛与师徒奖励、灌顶档位按角色境界（realm）而非主城等级判定。
    s.player.realm = 15;
    sb.player.realm = 11;
    s.slg.x = 3; s.slg.y = 4;
    sb.slg.x = 5; sb.slg.y = 6;
    // 第三名角色丙：用于验证师父达到收徒上限后无法重复收徒。
    const saveKeyC = "u_" + (userId + 2) + "_s_1";
    const userIdC = userId + 2;
    let sc = null;
    store.runWithSave(saveKeyC, function () {
      sc = store.loadSave(saveKeyC, { userId: userIdC, serverId: 1, roleId: userIdC, name: "交易测试丙" });
      sc.player.realm = 11;
      sc.slg.x = 7; sc.slg.y = 8;
      store.save();
    });
    function asC(fn) {
      return store.runWithSave(saveKeyC, function () { return fn(sc); });
    }
    s.gears = (s.gears || []).filter(function (g) { return Number(g.uid) !== 90001 && Number(g.uid) !== 90002; });
    s.gears.push({ uid: 90001, cfgId: 888001, level: 1, star: 0, stage: 0, fairyCfgId: 0 });
    s.gears.push({ uid: 90002, cfgId: 888002, level: 1, star: 0, stage: 0, fairyCfgId: 0 });

    // 徒弟境界不足（10 < tudi_con 11）时拜师申请被拒绝。
    sb.player.realm = 10;
    let brFail = asB(function () { return call("CSSendShiTuApplyReq", { InfoType: 1, RoleId: userId, Text: "境界不足" }); });
    assert(!first(brFail).Info.RoleId && !(sb.shitu.sent || []).length, "shitu apply rejected below realm gate");
    sb.player.realm = 11;

    // 甲尚未收徒时，丙向甲提交拜师申请（挂起，等待上限验证）
    let cr = asC(function () { return call("CSSendShiTuApplyReq", { InfoType: 1, RoleId: userId, Text: "丙求入门" }); });
    assert(Number(first(cr).Info.RoleId) === userId, "shitu third role apply accepted before master is full");
    assert(s.shitu.received.some(function (x) { return Number(x.roleId) === userIdC && Number(x.infoType) === 1; }), "shitu third role pending apply recorded on master");

    // 乙向甲拜师（同时向对端推送已收申请）
    pushes.length = 0;
    let br2 = asB(function () { return call("CSSendShiTuApplyReq", { InfoType: 1, RoleId: userId, Text: "求收留" }); });
    let applyResp = first(br2);
    assert(Number(applyResp.InfoType) === 1 && Number(applyResp.Info.RoleId) === userId, "shitu send apply returns target info");
    assert(sb.shitu.sent.some(function (r) { return Number(r.roleId) === userId && Number(r.infoType) === 1; }), "shitu sent apply recorded");
    assert(s.shitu.received.some(function (r) { return Number(r.roleId) === userIdB && Number(r.infoType) === 1; }), "shitu received apply recorded");
    assert(pushes.some(function (p) {
      return p.rid === userId && p.frames.some(function (f) {
        return f.name === "SCGetShiTuReceivedAppliesResp" && (f.obj.Infos || []).some(function (i) { return Number(i.RoleId) === userIdB; });
      });
    }), "shitu apply pushed to master");

    // 重复申请被拒绝
    br2 = asB(function () { return call("CSSendShiTuApplyReq", { InfoType: 1, RoleId: userId, Text: "再求" }); });
    assert(sb.shitu.sent.filter(function (r) { return Number(r.infoType) === 1; }).length === 1, "duplicate shitu apply rejected");

    // 查询已发/已收
    br2 = asB(function () { return call("CSGetShiTuSentAppliesReq", { InfoType: 1 }); });
    assert((first(br2).Infos || []).some(function (i) { return Number(i.RoleId) === userId; }), "shitu sent applies list");
    let r = call("CSGetShiTuReceivedAppliesReq", { InfoType: 1 });
    assert((first(r).Infos || []).some(function (i) { return Number(i.RoleId) === userIdB && i.Text === "求收留"; }), "shitu received applies list");

    // 撤销申请
    br2 = asB(function () { return call("CSRevokeShiTuApplyReq", { InfoType: 1, RoleId: userId }); });
    assert(Number(first(br2).InfoType) === 1 && Number(first(br2).RoleId) === userId, "shitu revoke apply response");
    assert(!sb.shitu.sent.some(function (x) { return Number(x.roleId) === userId; }), "shitu revoke clears sent");
    assert(!s.shitu.received.some(function (x) { return Number(x.roleId) === userIdB; }), "shitu revoke clears received");

    // 重新申请并审批通过
    br2 = asB(function () { return call("CSSendShiTuApplyReq", { InfoType: 1, RoleId: userId, Text: "愿入仙门" }); });
    assert(Number(first(br2).Info.RoleId) === userId, "shitu re-apply ok");
    pushes.length = 0;
    r = call("CSHandleShiTuReceivedApplyReq", { InfoType: 1, RoleId: userIdB, IsAccept: true });
    let handleResp = first(r);
    assert(handleResp.IsAccept === true && Number(handleResp.RoleId) === userIdB, "shitu handle accept response");
    assert(Number(s.shitu.tudiIds ? s.shitu.tudiIds[0] : s.shitu.tudiIds) === userIdB || s.shitu.tudiIds.indexOf(userIdB) >= 0, "shitu master gains tudi");
    assert(Number(sb.shitu.shifuId) === userId, "shitu disciple gains shifu");
    // notifyBoth 启用：接受申请后师徒双方都收到 SCShiTuInfoUpdateNotify。
    assert(pushes.some(function (p) { return p.rid === userId && p.frames.some(function (f) { return f.name === "SCShiTuInfoUpdateNotify"; }); }), "notifyBoth pushes master relation update");
    assert(pushes.some(function (p) { return p.rid === userIdB && p.frames.some(function (f) { return f.name === "SCShiTuInfoUpdateNotify"; }); }), "notifyBoth pushes disciple relation update");

    // 主页信息
    r = call("CSShiTuPageInfoReq", {});
    let pageA = first(r);
    assert(Array.isArray(pageA.TuDiInfo) && pageA.TuDiInfo.length === 1 && Number(pageA.TuDiInfo[0].RoleId) === userIdB, "shitu page master tudi info");
    assert(pageA.TuDiInfo[0].Name === "交易测试乙" && Number(pageA.TuDiInfo[0].MainCityLv) === 11, "shitu info role details");
    br2 = asB(function () { return call("CSShiTuPageInfoReq", {}); });
    let pageB = first(br2);
    assert(pageB.ShiFuInfo && Number(pageB.ShiFuInfo.RoleId) === userId && Number(pageB.ShiFuInfo.MainCityLv) === 15, "shitu page disciple shifu info");

    // 无法重复收徒（已达到上限）：tudi_maximum=1，甲已有乙，丙的挂起申请即使被接受也必须拒绝
    assert((s.shitu.tudiIds || []).length === 1 && Number(s.shitu.tudiIds[0]) === userIdB, "shitu master at tudi maximum");
    r = call("CSHandleShiTuReceivedApplyReq", { InfoType: 1, RoleId: userIdC, IsAccept: true });
    assert(first(r).IsAccept === false, "shitu accept third tudi rejected at limit");
    assert((s.shitu.tudiIds || []).length === 1 && Number(s.shitu.tudiIds[0]) === userIdB, "shitu master tudi list unchanged after over-limit accept");
    assert(Number(sc.shitu.shifuId || 0) === 0, "shitu rejected third disciple not bound to master");
    // 丙撤销后再申诉：达到上限时新申请也在发送入口被拒绝
    asC(function () { return call("CSRevokeShiTuApplyReq", { InfoType: 1, RoleId: userId }); });
    cr = asC(function () { return call("CSSendShiTuApplyReq", { InfoType: 1, RoleId: userId, Text: "满员再拜" }); });
    assert(!Number(first(cr).Info.RoleId) && !(sc.shitu.sent || []).some(function (x) { return Number(x.roleId) === userId; }), "shitu apply rejected when master tudi full");
    assert((s.shitu.tudiIds || []).length === 1 && Number(s.shitu.tudiIds[0]) === userIdB, "shitu over-limit apply leaves master unchanged");
    // 师父灌顶（每日一次）
    r = call("CSShiFuGiveBuffReq", { RoleId: userIdB });
    let buff = first(r);
    assert(Number(buff.InfoType) === 1 && Number(buff.CfgId) > 0 && Array.isArray(buff.Items), "shifu give buff response");
    assert(Number(s.shitu.giveBuffTime) > 0 && Number(sb.shitu.getBuffTime) > 0, "shifu give buff timestamps saved");
    // 灌顶 Buff 真实落盘到徒弟存档（activeBuff + buffs 列表，档位按师父境界 15 -> lv15）。
    assert(sb.shitu.activeBuff && Number(sb.shitu.activeBuff.cfgId) === Number(buff.CfgId) && Number(sb.shitu.activeBuff.lv) === 15 &&
      Array.isArray(sb.shitu.activeBuff.attrs) && sb.shitu.activeBuff.attrs.length > 0, "shifu give buff persists disciple activeBuff");
    assert(Array.isArray(sb.buffs) && sb.buffs.some(function (b) { return b && b.source === "shitu" && Number(b.cfgId) === Number(buff.CfgId); }), "shifu give buff persists disciple buffs list");
    const giveBuffAt = Number(s.shitu.giveBuffTime);
    r = call("CSShiFuGiveBuffReq", { RoleId: userIdB });
    assert(Number(first(r).CfgId) === 0 && Number(s.shitu.giveBuffTime) === giveBuffAt, "shifu give buff once per day");

    // 师父传承装备 -> 徒弟接受
    r = call("CSShiFuGiveGearReq", { UniqueId: 90001, RoleId: userIdB });
    assert(find(r, "SCShiFuGiveGearResp"), "shifu give gear response");
    assert(!(s.gears || []).some(function (g) { return Number(g.uid) === 90001; }), "give gear removes from master");
    assert(sb.shitu.pendingGear && Number(sb.shitu.pendingGear.cfgId) === 888001, "give gear pending on tudi");
    br2 = asB(function () { return call("CSTuDiAcceptGearReq", { IsAccept: true }); });
    assert(first(br2).IsAccept === true, "tudi accept gear");
    assert((sb.gears || []).some(function (g) { return Number(g.cfgId) === 888001; }), "tudi receives gear");
    assert(!sb.shitu.pendingGear, "tudi pending gear cleared");
    // 再传承一件但拒绝 -> 退回师父
    r = call("CSShiFuGiveGearReq", { UniqueId: 90002, RoleId: userIdB });
    br2 = asB(function () { return call("CSTuDiAcceptGearReq", { IsAccept: false }); });
    assert(first(br2).IsAccept === false, "tudi reject gear");
    assert((s.gears || []).some(function (g) { return Number(g.cfgId) === 888002; }), "rejected gear returned to master");
    assert(!(sb.gears || []).some(function (g) { return Number(g.cfgId) === 888002; }), "rejected gear not on tudi");

    // 师徒任务奖励按徒弟境界（realm）而非主城等级校验：
    // 临时把徒弟主城等级抬到 15（>= 100102 的 jingjie 12），但境界仍为 11 -> 100102 必须被拒绝。
    setBuilding(sb, 1001, 15);
    r = call("CSGetShiTuTaskRewardReq", { TaskId: 100102, RoleId: userIdB });
    assert((first(r).Items || []).length === 0 && (s.shitu.rewardedTasks || []).indexOf(100102) < 0, "shitu task reward checks realm not main city level");
    setBuilding(sb, 1001, 11);
    // 徒弟境界 11 >= 100101 的 jingjie 11
    const beforeReward = Number(s.items["84121"]) || 0;
    r = call("CSGetShiTuTaskRewardReq", { TaskId: 100101, RoleId: userIdB });
    let rewardItems = first(r).Items || [];
    assert(rewardItems.length > 0 && (s.shitu.rewardedTasks || []).indexOf(100101) >= 0, "shitu task reward granted");
    assert(Number(s.items["84121"]) === beforeReward + 10, "shitu task reward adds items");
    r = call("CSGetShiTuTaskRewardReq", { TaskId: 100101, RoleId: userIdB });
    assert((first(r).Items || []).length === 0, "shitu task reward only once");

    // 师门宣言 / 拜师设置 / 灌顶仙子 / 坐标 / 检查申请
    r = call("CSChangeShiMenTextReq", { Text: "勤修不辍" });
    assert(first(r).Text === "勤修不辍", "shitu change rule text");
    r = call("CSChangeCanBaiShiReq", { BaiShiStatus: 1, CanBaiShi: true });
    assert(first(r).CanBaiShi === true, "shitu change can baishi");
    let shNotify = find(r, "SCShiTuInfoUpdateNotify");
    assert(shNotify && Number(shNotify.obj.BaiShiStatus) === 1, "shitu change can baishi pushes notify status 1");
    // 切到状态 2：响应 + 推送同步，客户端才能即时刷新按钮状态（Bug D）。
    r = call("CSChangeCanBaiShiReq", { BaiShiStatus: 2, CanBaiShi: false });
    assert(first(r).CanBaiShi === false, "shitu change can baishi status 2 response");
    shNotify = find(r, "SCShiTuInfoUpdateNotify");
    assert(shNotify && Number(shNotify.obj.BaiShiStatus) === 2, "shitu change can baishi pushes notify status 2");
    // 切回 0：客户端通知分支忽略 0，服务端追加全量 PageInfo。
    r = call("CSChangeCanBaiShiReq", { BaiShiStatus: 0, CanBaiShi: false });
    assert(first(r).CanBaiShi === false, "shitu change can baishi status 0 response");
    shNotify = find(r, "SCShiTuInfoUpdateNotify");
    assert(shNotify && Number(shNotify.obj.BaiShiStatus) === 0, "shitu change can baishi pushes notify status 0");
    const shPagePush = find(r, "SCShiTuPageInfoResp");
    assert(shPagePush && Number(shPagePush.obj.BaiShiStatus) === 0, "shitu change can baishi status 0 pushes page info");
    r = call("CSChangeCanBaiShiReq", { BaiShiStatus: 1, CanBaiShi: true });
    assert(first(r).CanBaiShi === true && find(r, "SCShiTuInfoUpdateNotify"), "shitu change can baishi restore status 1");
    if (!(s.fairies || []).some(function (f) { return Number(f.cfgId) === 82000; })) {
      s.fairies.push({ cfgId: 82000, level: 1, star: 0, stage: 0 });
    }
    r = call("CSChangeGuanDingFairiesReq", { GuanDingFairyIds: [81000, 82000, 81000, 999999] });
    assert(find(r, "SCChangeGuanDingFairiesResp"), "shitu change guanding fairies");
    assert(JSON.stringify(s.shitu.guanDingFairyIds.map(Number)) === JSON.stringify([81000, 82000]), "guanding fairies validate ownership and dedupe");
    r = call("CSQueryShiTuCoordsReq", { ShiFuId: userId, TuDiId: userIdB });
    let coords = first(r).Coords || {};
    assert(coords[String(userId)] && Number(coords[String(userId)].X) === 3 && Number(coords[String(userId)].Y) === 4, "shitu master coords");
    assert(coords[String(userIdB)] && Number(coords[String(userIdB)].X) === 5 && Number(coords[String(userIdB)].Y) === 6, "shitu tudi coords");
    r = call("CSCheckShiTuApplyReq", { TuDiId: userIdB });
    assert(first(r).TuDiInfo && Number(first(r).TuDiInfo.RoleId) === userIdB, "shitu check apply target");
    r = call("CSShiTuPageInfoReq", {});
    pageA = first(r);
    assert(pageA.ShiTuRule === "勤修不辍" && Number(pageA.BaiShiStatus) === 1, "shitu page reflects rule/baiShi");
    assert((pageA.GuanDingFairyIds || []).length === 2, "shitu page guanding fairies deduped");

    // 解除关系（徒弟离开师父）
    br2 = asB(function () { return call("CSShiTuSeparateReq", { InfoType: 1, RoleId: userId }); });
    assert(Number(first(br2).InfoType) === 1, "shitu separate response");
    assert(!(s.shitu.tudiIds || []).some(function (id) { return Number(id) === userIdB; }), "separate removes master tudi");
    assert(Number(sb.shitu.shifuId) === 0, "separate clears disciple shifu");
    assert(Number(sb.shitu.lastLeaveShiFuTime) > 0 && Number(s.shitu.lastLeaveTuDiTime) > 0, "separate records leave times");

    // 拒绝申请
    br2 = asB(function () { return call("CSSendShiTuApplyReq", { InfoType: 1, RoleId: userId, Text: "再来" }); });
    r = call("CSHandleShiTuReceivedApplyReq", { InfoType: 1, RoleId: userIdB, IsAccept: false });
    assert(first(r).IsAccept === false, "shitu handle reject response");
    assert(!(s.shitu.tudiIds || []).some(function (id) { return Number(id) === userIdB; }), "reject keeps no relation");
    log("师徒：申请/撤回/审批/页信息/灌顶/传承装备/任务奖励/宣言设置/坐标/出师/拒绝");
  })();

  // ================= 通用排行榜 / 斗法排行 / 高光 =================
  (function rankHighlightSection() {
    s.player.realm = 31;
    sb.player.realm = 11;
    s.arena = s.arena || {};
    s.arena.score = 900000001;
    sb.arena = sb.arena || {};
    sb.arena.score = 900000002;

    // 排行榜主列表
    let r = call("CSLeaderboardListReq", {});
    let mainList = first(r).InfoList || [];
    assert(mainList.length >= 24, "leaderboard main list contains configured boards");
    assert(mainList.some(function (x) { return Number(x.Id) === 101; }), "leaderboard main list has board 101");

    // 境界榜详情（102: realm score）
    r = call("CSLeaderboardGetDetailReq", { Id: 102 });
    let detail = first(r);
    assert(Number(detail.Id) === 102 && (detail.InfoList || []).length >= 2, "leaderboard detail entries");
    assert(Array.isArray(detail.IdList) && detail.IdList.length === detail.InfoList.length, "leaderboard idList length");
    assert(detail.IdList.every(function (id, i) { return Number(detail.InfoList[i].RoleInfo.RoleId) === Number(id); }), "leaderboard idList order matches entries");
    let entryA = detail.InfoList.find(function (e) { return Number(e.RoleInfo && e.RoleInfo.RoleId) === userId; });
    let entryB = detail.InfoList.find(function (e) { return Number(e.RoleInfo && e.RoleInfo.RoleId) === userIdB; });
    assert(entryA && Number(entryA.Score) === 31 && entryB && Number(entryB.Score) === 11, "leaderboard realm scores");
    assert(Number(entryA.BeLikeCnt) >= 0 && Number(entryA.TimeStampSec) > 0, "leaderboard entry timestamps");
    const idxA = detail.InfoList.indexOf(entryA), idxB = detail.InfoList.indexOf(entryB);
    assert(idxA < idxB, "leaderboard sorted by score desc");

    // 指定玩家信息
    r = call("CSLeaderboardGetPlayerInfoReq", { Id: 102, IdList: [userId, userIdB] });
    let pinfo = first(r).InfoList || [];
    assert(Number(first(r).Id) === 102 && pinfo.length === 2, "leaderboard player info count");
    assert(pinfo.some(function (e) { return Number(e.RoleInfo.RoleId) === userId && Number(e.Score) === 31; }), "leaderboard player info self");

    // 点赞（每日 3 次上限 + 奖励）
    delete s.social.likeDay;
    s.social.likeCountToday = 0;
    const likeBefore = Number(sb.social && sb.social.likeCount) || 0;
    const item2Before = Number(s.items["2"]) || 0;
    for (let i = 0; i < 3; i++) {
      r = call("CSLeaderboardLike", { TargetRoleId: userIdB });
      assert((first(r).items || []).length > 0, "leaderboard like grants reward #" + i);
    }
    assert(Number(sb.social.likeCount) === likeBefore + 3, "leaderboard like increments target likeCount");
    assert(Number(s.items["2"]) === item2Before + 30, "leaderboard like reward items added");
    r = call("CSLeaderboardLike", { TargetRoleId: userIdB });
    assert((first(r).items || []).length === 0, "leaderboard like daily limit enforced");
    r = call("CSLeaderboardLike", { TargetRoleId: userId });
    assert((first(r).items || []).length === 0, "leaderboard cannot like self");

    // 斗法排行
    r = call("CSFightRankListReq", { RoleId: userId, Cnt: 10 });
    let fightList = first(r).RankList || [];
    assert(Number(first(r).RoleId) === userId && fightList.length >= 2, "fight rank list entries");
    const fA = fightList.find(function (e) { return Number(e.RoleSimple && e.RoleSimple.RoleId) === userId; });
    const fB = fightList.find(function (e) { return Number(e.RoleSimple && e.RoleSimple.RoleId) === userIdB; });
    assert(fA && fB && Number(fA.CurScore) === 900000001 && Number(fB.CurScore) === 900000002, "fight rank scores");
    assert(Number(fB.CurRank) < Number(fA.CurRank), "fight rank higher score ranks first");
    for (let i = 1; i < fightList.length; i++) {
      assert(Number(fightList[i].CurRank) === Number(fightList[i - 1].CurRank) + 1, "fight rank contiguous");
    }

    // 个人高光
    r = call("CSRoleHighLight", { RoleId: userId });
    let highlights = first(r).HighLightEntities || [];
    assert(highlights.length >= 6, "personal highlights generated for realm 31");
    const e106 = highlights.find(function (e) { return Number(e.CfgId) === 106; });
    assert(e106 && Number(e106.RoleId) === userId && Number(e106.Value1) === 31 && Number(e106.ServerId) === 1, "personal highlight entity fields");
    assert(Number(e106.AgeAtTheTime) > 0 && Number(e106.YearAtTheTime) > 0 && e106.IsRead === false, "personal highlight age/read defaults");

    // 标记已读
    r = call("CSHighLightMarkAsRead", { CfgId: [101, 102] });
    assert(find(r, "SCHighLightMarkAsRead"), "highlight mark read response");
    r = call("CSRoleHighLight", { RoleId: userId });
    let afterRead = first(r).HighLightEntities || [];
    assert(afterRead.filter(function (e) { return Number(e.CfgId) === 101 || Number(e.CfgId) === 102; }).every(function (e) { return e.IsRead === true; }), "highlight read flags persisted");
    assert(afterRead.filter(function (e) { return Number(e.CfgId) === 106; }).every(function (e) { return e.IsRead === false; }), "unread highlight stays unread");

    // 全服高光主页
    r = call("CSHighLightMainPageList", { QueryServerId: 1 });
    let mainHL = first(r);
    assert(Number(mainHL.RealmTopRoleId) > 0 && (mainHL.CfgIds || []).indexOf(1001) >= 0, "highlight main page configs/top");
    assert(mainHL.HighLightEntities && mainHL.HighLightEntities["1001"], "highlight main page global entity");
    assert(Number(mainHL.HighLightEntities["1001"].CfgId) === 1001, "highlight global entity cfg");

    // 全服高光领奖（1001 reward [[2,20]]）
    const before2 = Number(s.items["2"]) || 0;
    r = call("CSHighLightMainPageReward", { CfgId: 1001 });
    let rewardResp = first(r);
    assert((rewardResp.RewardedCfgIds || []).indexOf(1001) >= 0 && (rewardResp.Items || []).length > 0, "highlight global reward granted");
    assert(Number(s.items["2"]) === before2 + 20, "highlight global reward item added");
    r = call("CSHighLightMainPageReward", { CfgId: 1001 });
    assert((first(r).Items || []).length === 0 && (first(r).RewardedCfgIds || []).filter(function (x) { return Number(x) === 1001; }).length === 1, "highlight global reward only once");

    // 年度详情
    r = call("CSHighLightOneYearDetail", { QueryCfgId: 1001, QueryServerId: 1 });
    let yearly = first(r).HighLightEntities || [];
    assert(yearly.length >= 1 && yearly.some(function (e) { return Number(e.CfgId) === 1001; }), "highlight one-year detail");
    log("排行榜/高光：主列表/详情/玩家信息/点赞奖励/斗法排行/个人高光/已读/全服高光领奖/年度详情");
  })();

  // ================= 分享 / 阅读分享 / 礼包码 =================
  (function shareGiftCodeSection() {
    // 乙点击甲的分享
    let br2 = asB(function () {
      return call("CSShareActionReq", { ShareRoleId: userId, ClickRoleId: userIdB, ShareType: 1, Code: "invite123" });
    });
    assert(find(br2, "SCShareActionResp"), "share action response");
    assert(Number(sb.share.clickCount) === 1 && Number(sb.share.invitedBy) === userId, "share click recorded on clicker");
    assert(Number(s.share.invitedCount) === 1 && s.share.invitees[String(userIdB)], "share invite recorded on sharer");
    assert(world.data().shareActions.some(function (a) {
      return Number(a.shareRoleId) === userId && Number(a.clickRoleId) === userIdB && a.code === "invite123";
    }), "share action stored in world state");

    // 甲 V2 分享自己
    let r = call("CSShareActionReqV2", { ShareRoleId: userId, ClickRoleId: userId, ShareType: 2, Code: "selfshare", Params: { from: "test" } });
    assert(find(r, "SCShareActionRespV2"), "share action v2 response");
    assert(Number(s.share.shareCount) >= 1 && s.share.lastParams && s.share.lastParams.from === "test", "share v2 params recorded");

    // 阅读分享的荒原战争记录
    sb.pve = sb.pve || {};
    sb.pve.barrenZoneWar = {
      selectRegionId: 2,
      personalEvents: [{ RoundId: 1, EventType: 1, Result: 1, EventTimeMs: Date.now(), Score: 50 }]
    };
    const sbClickBefore = Number(sb.share.clickCount);
    r = call("CSReadShareContentReq", { ShareId: userIdB });
    let shared = first(r);
    assert(Number(shared.ShareId) === userIdB, "read share content share id");
    let bz = shared.BarrenZoneWarPersonalEventRecords || {};
    assert(Number(bz.RegionId) === 2 && Number(bz.Score) > 0 && (bz.EventInfos || []).length === 1, "read share content barren war record");
    assert(Number(bz.EventInfos[0].Score) === 50 && Number(bz.EventInfos[0].RoundId) === 1, "read share content event info");
    assert(Number(sb.share.clickCount) === sbClickBefore + 1, "read share content counts sharer click");
    // 无效分享 id 返回空结构不崩溃
    r = call("CSReadShareContentReq", { ShareId: 0 });
    assert(Number(first(r).ShareId) === 0 && !!first(r).BarrenZoneWarPersonalEventRecords, "read share content fallback");

    // 礼包码
    const before2 = Number(s.items["2"]) || 0;
    const before3 = Number(s.items["3"]) || 0;
    const before13 = Number(s.items["13"]) || 0;
    r = call("CSGetGiftCodeRewardsReq", { CodeList: ["ZAOHUA666", "bad_code", "fortune888", "ZAOHUA666"] });
    let codeResp = first(r);
    assert((codeResp.Items || []).length === 4, "gift code valid rewards returned");
    assert((codeResp.FailCodeList || []).length === 2, "gift code invalid/duplicate listed as fail");
    assert(Number(s.items["2"]) === before2 + 300, "gift code rewards item 2");
    assert(Number(s.items["3"]) === before3 + 1000, "gift code rewards item 3");
    assert(Number(s.items["13"]) === before13 + 10, "gift code rewards item 13");
    // 已兑换过的类型/码再次兑换失败
    r = call("CSGetGiftCodeRewardsReq", { CodeList: ["ZAOHUA666", "FORTUNE888"] });
    assert((first(r).Items || []).length === 0 && (first(r).FailCodeList || []).length === 2, "gift code type already redeemed rejected");
    log("分享/阅读分享/礼包码：分享点击统计/参数/荒原记录读取/礼包码类型限制与发奖");
  })();

  // ================= 订阅 / 问卷 / 特权卡 / 每日 VIP =================
  (function subscribeCardSection() {
    // 订阅信息默认值
    let r = call("CSGetSubscribeInfoReq", { RoleId: userId });
    let subInfo = first(r);
    assert(subInfo.Subscribes && subInfo.Subscribes["1"] === true && subInfo.Subscribes["7"] === false, "subscribe defaults from push config");
    assert(subInfo.LeftSubscribeCnt && Object.keys(subInfo.LeftSubscribeCnt).length > 0, "subscribe left count map");
    assert(Array.isArray(subInfo.RewardRecord), "subscribe reward record array");

    // 订阅请求：记录订阅、首次发放订阅奖励
    const beforeSub2 = Number(s.items["2"]) || 0;
    r = call("CSSubscribeReq", { RoleId: userId, PushId: 1, IsForever: true, OpenIds: [2, 3] });
    subInfo = first(r);
    assert(Array.isArray(r) && find(r, "SCSubscribeInfoResp"), "subscribe response");
    assert(subInfo.Subscribes["2"] === true && subInfo.Subscribes["3"] === true && subInfo.Subscribes["1"] === true, "subscribe ids marked");
    assert((subInfo.RewardRecord || []).length === 1, "subscribe reward record saved");
    const tmplId = subInfo.RewardRecord[0];
    assert(Number(s.items["2"]) === beforeSub2 + 200, "subscribe reward granted once");
    r = call("CSSubscribeReq", { RoleId: userId, PushId: 1, IsForever: true, OpenIds: [2, 3] });
    assert((first(r).RewardRecord || []).length === 1 && (first(r).RewardRecord[0] === tmplId), "subscribe reward not duplicated");
    assert(Number(s.items["2"]) === beforeSub2 + 200, "subscribe duplicate no extra item");

    // 订阅开关
    r = call("CSOpSubscribeSettingReq", { RoleId: userId, OpenIds: [4], CloseIds: [2] });
    assert(first(r).Subscribes["4"] === true && first(r).Subscribes["2"] === false, "subscribe setting open/close");

    // 抖音/信息流订阅
    r = call("CSFeedSubscribeInfoReq", {});
    assert(Array.isArray(first(r).PushIds) && first(r).PushIds.length === 0, "feed subscribe info empty initially");
    r = call("CSFeedSubscribeReq", { PushIds: [1, 2, 2] });
    assert((first(r).PushIds || []).length === 2 && first(r).PushIds.indexOf(1) >= 0 && first(r).PushIds.indexOf(2) >= 0, "feed subscribe ids stored");
    r = call("CSFeedSubscribeInfoReq", {});
    assert((first(r).PushIds || []).length === 2, "feed subscribe info returns saved ids");

    // 问卷奖励（id 1 奖励 [[2,100],[70,3],[13,12],[760,10]]）
    const beforeSurvey2 = Number(s.items["2"]) || 0;
    r = call("CSGetSurveyRewardReq", { Id: 1 });
    assert(Number(first(r).errCode) === 0, "survey reward success errCode");
    assert(Number(s.items["2"]) === beforeSurvey2 + 100, "survey reward item added");
    r = call("CSGetSurveyRewardReq", { Id: 1 });
    assert(Number(first(r).errCode) !== 0, "survey reward duplicate rejected");
    r = call("CSGetSurveyRewardReq", { Id: 999999 });
    assert(Number(first(r).errCode) !== 0, "survey unknown id rejected");

    // 特权卡免费试用 + 每日奖励
    r = call("CSPrivilegeCardFreeTry", { ProdId: "100701" });
    let cardNotify = first(r);
    assert(find(r, "SCPrivilegeCardInfoNotify") && Number(cardNotify.State) === 2, "privilege free try active state");
    assert(Number(cardNotify.FreeTryExpiredTime) > Math.floor(Date.now() / 1000) && Number(cardNotify.FreeTryExpiredTime) < 1e11, "privilege free try expiry (seconds)");
    assert((cardNotify.Cards || []).some(function (c) { return Number(c.PrivilegeId) === 1 && Number(c.State) === 2; }), "privilege cards list contains trial card");
    const before39 = Number(s.items["39"]) || 0;
    r = call("CSReceivePrivilegeCardRewardReq", { ProdId: "100701", ProdIds: ["100701"] });
    let cardReward = first(r);
    assert((cardReward.Items || []).length === 6 && (cardReward.ProdIds || []).indexOf("100701") >= 0, "privilege daily reward granted");
    assert(Number(s.items["39"]) === before39 + 1, "privilege daily reward item added");
    r = call("CSReceivePrivilegeCardRewardReq", { ProdId: "100701", ProdIds: ["100701"] });
    assert((first(r).Items || []).length === 0, "privilege daily reward once per day");
    // 第二张特权卡
    r = call("CSPrivilegeCardFreeTry", { ProdId: "100702" });
    assert(Number(first(r).State) === 2, "second privilege card trial");
    r = call("CSReceivePrivilegeCardRewardReq", { ProdId: "100702", ProdIds: ["100702"] });
    assert((first(r).Items || []).length === 1 && (first(r).ProdIds || []).indexOf("100702") >= 0, "second privilege card reward");
    // 未知商品
    r = call("CSPrivilegeCardFreeTry", { ProdId: "not-exist" });
    assert(find(r, "SCPrivilegeCardInfoNotify"), "unknown privilege prod still responds");

    // 每日 VIP：无 VIP（未激活）时不可领
    r = call("CSGetDailyVipReward", {});
    assert(Array.isArray(first(r).Items) && first(r).Items.length === 0, "daily vip reward empty without vip activation");
    // 通过 GM 充值 100701 获得 300 VIP 经验（道具40）与 30 天特权时间 -> 客户端口径 VIP2
    call("CSGMRecharge", { CommodityId: 100701 });
    assert(Number(s.recharge.history["100701"]) >= 1, "gm recharge recorded for vip exp");
    assert(Number(s.items["40"]) === 300, "gm recharge grants vip_exp as item 40");
    const before40 = Number(s.items["40"]) || 0;
    r = call("CSGetDailyVipReward", {});
    assert((first(r).Items || []).length === 5, "daily vip reward granted for vip2 (300 exp -> gift 300101)");
    assert(Number(s.items["40"]) === before40 + 20, "daily vip reward vip2 adds item40 x20");
    let rcDaily = find(r, "SCRechargeCounter");
    assert(rcDaily && Number(rcDaily.obj.Daily["300101"]) === 1, "daily vip reward pushes SCRechargeCounter daily 300101=1");
    assert(Number(s.recharge.daily["300101"]) === 1, "daily vip reward persists recharge daily counter 300101");
    r = call("CSGetDailyVipReward", {});
    assert((first(r).Items || []).length === 0, "daily vip reward once per day");
    // VIP1 档位（0..299 经验）且已激活：重置当日领取状态后应发 300100（4 件，item40 x15）并写每日计数。
    s.vip.dailyRewardDay = "";
    if (s.recharge && s.recharge.daily) {
      delete s.recharge.daily["300101"];
      delete s.recharge.daily["300100"];
    }
    s.items["40"] = 0;
    r = call("CSGetDailyVipReward", {});
    assert((first(r).Items || []).length === 4, "daily vip reward granted for vip1 (0 exp -> gift 300100)");
    assert(Number(s.items["40"]) === 15, "daily vip reward vip1 adds item40 x15");
    rcDaily = find(r, "SCRechargeCounter");
    assert(rcDaily && Number(rcDaily.obj.Daily["300100"]) === 1, "daily vip reward pushes SCRechargeCounter daily 300100=1");
    assert(Number(s.recharge.daily["300100"]) === 1, "daily vip1 reward persists recharge daily counter 300100");
    r = call("CSGetDailyVipReward", {});
    assert((first(r).Items || []).length === 0, "daily vip1 reward once per day");
    // 特权过期后即使有 300 经验也应拒绝每日礼包。
    const savedActiveVipEnd = Number(s.vip.endTimeMs) || 0;
    s.vip.dailyRewardDay = "";
    s.vip.endTimeMs = Date.now() - 1000;
    s.items["40"] = 300;
    if (s.recharge && s.recharge.daily) delete s.recharge.daily["300100"];
    r = call("CSGetDailyVipReward", {});
    assert((first(r).Items || []).length === 0, "expired VIP cannot claim daily reward despite exp");
    s.vip.endTimeMs = savedActiveVipEnd;

    // VIP 隐藏商品（show_judge:false）可直购：特权时间道具 191/192/193 与仙尊经验道具 2727..2730。
    const vipWares = [
      { id: 201006, item: 191, price: 1000, days: 1 },
      { id: 201007, item: 192, price: 3000, days: 7 },
      { id: 201008, item: 193, price: 10000, days: 30 },
      { id: 201009, item: 2727, price: 20, exp: 10 },
      { id: 201010, item: 2728, price: 200, exp: 100 },
      { id: 201011, item: 2729, price: 2000, exp: 1000 },
      { id: 201012, item: 2730, price: 20000, exp: 10000 }
    ];
    const vipEndBeforeAll = Number(s.vip && s.vip.endTimeMs) || 0;
    vipWares.forEach(function (w) {
      const before2 = Number(s.items["2"]) || 0;
      const before40 = Number(s.items["40"]) || 0;
      const beforeEnd = Number(s.vip && s.vip.endTimeMs) || 0;
      const at = Date.now();
      r = call("CSShopBuyItemReq", { ShopItemId: w.id, BuyCount: 1 });
      const buy = first(r);
      assert(Number(buy.BuyCount) === 1, "vip hidden ware " + w.id + " direct buy succeeds");
      assert((buy.Items || []).length === 1, "vip hidden ware " + w.id + " returns granted item");
      assert(Number(s.items["2"]) === before2 - w.price, "vip hidden ware " + w.id + " deducts lingyu");
      assert(!s.items[String(w.item)], "vip hidden ware " + w.id + " auto-converted (not left in bag)");
      let roleFrame = find(r, "SCRoleInfoUpdate");
      assert(roleFrame && roleFrame.obj.Role, "vip hidden ware " + w.id + " pushes role update");
      if (w.days) {
        assert(Number(buy.Items[0].ItemId) === w.item && Number(buy.Items[0].ItemNum) === 1, "vip time ware " + w.id + " response item");
        const expectedEnd = Math.max(at, beforeEnd) + w.days * 86400 * 1000;
        assert(Math.abs(Number(s.vip.endTimeMs) - expectedEnd) < 5000, "vip time ware " + w.id + " extends VipEndTime by days");
        assert(Number(roleFrame.obj.Role.VipEndTime) === Math.floor(Number(s.vip.endTimeMs) / 1000), "vip time ware " + w.id + " RoleInfo VipEndTime matches");
      } else {
        assert(Number(buy.Items[0].ItemId) === 40 && Number(buy.Items[0].ItemNum) === w.exp, "vip exp ware " + w.id + " response in item 40");
        assert(Number(s.items["40"]) === before40 + w.exp, "vip exp ware " + w.id + " grants vip exp item");
      }
      assert(find(r, "SCItemListResp"), "vip hidden ware " + w.id + " pushes item list");
    });
    assert(Number(s.vip.endTimeMs) > vipEndBeforeAll, "vip privilege time accumulated");
    // 货币不足仍严格拒绝，且不改变特权时间。
    const savedAs2 = Number(s.items["2"]) || 0;
    const savedVipEnd = Number(s.vip.endTimeMs) || 0;
    s.items["2"] = 50;
    r = call("CSShopBuyItemReq", { ShopItemId: 201006, BuyCount: 1 });
    assert(Number(first(r).BuyCount) === 0 && (first(r).Items || []).length === 0, "vip hidden ware rejected on insufficient lingyu");
    assert(Number(s.items["2"]) === 50 && Number(s.vip.endTimeMs) === savedVipEnd, "rejected buy leaves funds/vip unchanged");
    s.items["2"] = savedAs2;

    // 每日免费仙尊点数（CSGetDailyFreeVipExp）：首次连续 1 天 = 200 经验，同日防重，次日 +10 递增，封顶 500。
    let before40Free = Number(s.items["40"]) || 0;
    r = call("CSGetDailyFreeVipExp", {});
    let freeResp = find(r, "SCGetDailyFreeVipExp").obj;
    assert(r[0].name === "SCRoleInfoUpdate", "daily free vip exp updates RoleInfo before reward popup");
    assert(Number(r[0].obj.Role.VipSignCount) === 1 && Number(r[0].obj.Role.VipSignTime) > 0, "daily free vip exp RoleInfo sign count/time");
    assert((freeResp.Items || []).length === 1 && Number(freeResp.Items[0].ItemId) === 40 && Number(freeResp.Items[0].ItemNum) === 200, "daily free vip exp grants 200 item40 on first day");
    assert(Number(s.items["40"]) === before40Free + 200, "daily free vip exp adds item 40");
    assert(find(r, "SCItemListResp"), "daily free vip exp pushes item list");
    let counterNotify = find(r, "SCNotifyCounterChanged");
    assert(counterNotify && Number(counterNotify.obj.info.DailyCounter["59"]) === 1, "daily free vip exp counter 59 marks claimed");
    assert(Number(counterNotify.obj.info.Counter["183"]) === 1, "daily free vip exp counter 183 counts total sign days");
    assert(String(s.vip.freeExpDay) === dayKeyOf(Date.now()), "daily free vip exp persisted claim day");
    // 同日重领：返回空 Items，不重复发奖。
    let before40Dup = Number(s.items["40"]) || 0;
    r = call("CSGetDailyFreeVipExp", {});
    assert(r.length === 1 && r[0].name === "SCGetDailyFreeVipExp" && (r[0].obj.Items || []).length === 0, "daily free vip exp once per day");
    assert(Number(s.items["40"]) === before40Dup && Number(s.vip.signCount) === 1, "daily free vip exp duplicate leaves state");
    // 模拟昨日已签（连续第 2 天）：200 + 10*(2-1) = 210。
    const yKey = yesterdayKeyOf(Date.now());
    s.vip.freeExpDay = yKey;
    s.vip.signDayKey = yKey;
    s.vip.signCount = 1;
    s.vip.totalSignCount = 1;
    r = call("CSGetDailyFreeVipExp", {});
    freeResp = find(r, "SCGetDailyFreeVipExp").obj;
    counterNotify = find(r, "SCNotifyCounterChanged");
    assert((freeResp.Items || []).length === 1 && Number(freeResp.Items[0].ItemNum) === 210, "daily free vip exp second consecutive day grants 210");
    assert(Number(r[0].obj.Role.VipSignCount) === 2, "daily free vip exp consecutive day increments sign count");
    assert(counterNotify && Number(counterNotify.obj.info.Counter["183"]) === 2, "daily free vip exp total sign days increments");
    // 模拟连续第 50 天：200 + 10*49 = 690 封顶 500。
    s.vip.freeExpDay = yKey;
    s.vip.signDayKey = yKey;
    s.vip.signCount = 49;
    s.vip.totalSignCount = 2;
    r = call("CSGetDailyFreeVipExp", {});
    freeResp = find(r, "SCGetDailyFreeVipExp").obj;
    assert((freeResp.Items || []).length === 1 && Number(freeResp.Items[0].ItemNum) === 500, "daily free vip exp capped at 500");
    assert(Number(r[0].obj.Role.VipSignCount) === 50 && Number(s.vip.totalSignCount) === 3, "daily free vip exp cap day sign counts");
    // 断签后重回第 1 天。
    s.vip.freeExpDay = "2000-01-01";
    s.vip.signDayKey = "2000-01-01";
    s.vip.signCount = 50;
    r = call("CSGetDailyFreeVipExp", {});
    freeResp = find(r, "SCGetDailyFreeVipExp").obj;
    assert((freeResp.Items || []).length === 1 && Number(freeResp.Items[0].ItemNum) === 200, "daily free vip exp resets consecutive days after gap");
    assert(Number(r[0].obj.Role.VipSignCount) === 1, "daily free vip exp reset sign count");

    log("订阅/问卷/特权卡/每日VIP：订阅与奖励记录/开关/信息流订阅/问卷领奖/特权卡试用与每日奖励/VIP每日礼包/VIP隐藏商品直购/每日免费仙尊点数");
  })();

  // ================= 邮件扩展 =================
  (function mailExtensionSection() {
    const now = Date.now();
    function seedMail(uid, channel, mailType, cfgId, attachments, createOffset, readStatus, extra) {
      return Object.assign({
        mailUid: uid,
        mailId: uid,
        channel: channel,
        mailType: mailType,
        cfgId: cfgId,
        senderId: 0,
        senderName: channel === 1 ? "系统" : (channel === 2 ? "公告" : "战报"),
        readStatus: readStatus || 0,
        attachStatus: 0,
        delStatus: 0,
        title: "邮件" + uid,
        content: "内容" + uid,
        attachments: attachments || {},
        createTime: now + createOffset,
        expireTime: now + 86400 * 1000 + createOffset,
        contentArgs: "{}"
      }, extra || {});
    }
    s.mails = [
      seedMail(5001, 1, 1, 4001, { "3": 50 }, 1),
      seedMail(5002, 2, 2, 4001, {}, 2),
      seedMail(5003, 3, 3, 4001, { "4": 20 }, 3),
      seedMail(5004, 1, 1, 4001, {}, 4),
      seedMail(5006, 3, 3, 4001, {}, 5),
      seedMail(5007, 2, 2, 4001, {}, 6),
      seedMail(5008, 1, 1, 4001, { "3": 5 }, 7)
    ];

    // 空 MailIds 不得当作“全部已读/全部删除/全部领取”处理。
    let r = call("CSMailReadReq", { RoleId: userId, MailIds: [] });
    assert((first(r).MailIds || []).length === 0, "legacy mail read rejects empty ids");
    assert(Number(s.mails.find(function (m) { return m.mailUid === 5004; }).readStatus) === 0, "empty read leaves unread mail untouched");
    r = call("CSMailDeleteReq", { RoleId: userId, MailIds: [] });
    assert((first(r).MailIds || []).length === 0 && Number(s.mails.filter(function (m) { return !m.delStatus; }).length) === 7, "legacy mail delete rejects empty ids");
    const before3Empty = Number(s.items["3"]) || 0;
    r = call("CSReceiveMailAttachmentReq", { RoleId: userId, MailIds: [] });
    assert((first(r).Mails || []).length === 0 && Number(s.items["3"]) === before3Empty, "receive attachment rejects empty ids");
    r = call("CSMail2ReadReq", { Mail2Type: 1, IsOneKey: false, OpMailIds: [] });
    assert((first(r).OpRespMailIds || []).length === 0 && Number(s.mails.find(function (m) { return m.mailUid === 5004; }).readStatus) === 0, "mail2 read rejects empty ids without one-key");
    r = call("CSMail2DeleteReq", { Mail2Type: 1, IsOneKey: false, OpMailIds: [] });
    assert((first(r).OpRespMailIds || []).length === 0 && Number(s.mails.filter(function (m) { return !m.delStatus; }).length) === 7, "mail2 delete rejects empty ids without one-key");
    r = call("CSMail2TakeAttachReq", { Mail2Type: 1, IsOneKey: false, OpMailIds: [] });
    assert((first(r).OpRespMailIds || []).length === 0 && Number(s.items["3"]) === before3Empty, "mail2 take attach rejects empty ids without one-key");

    // Mail2 查询列表 / 内容
    r = call("CSMail2QueryMailIds", { Mail2Type: 1 });
    let ids = first(r).MailIds || [];
    assert(Number(first(r).Mail2Type) === 1 && ids.indexOf(5001) >= 0 && ids.indexOf(5004) >= 0 && ids.indexOf(5008) >= 0, "mail2 query ids type 1");
    assert(ids.indexOf(5002) < 0 && ids.indexOf(5003) < 0 && ids.indexOf(5006) < 0, "mail2 query ids filters channel/type");
    r = call("CSMail2QueryMailContent", { Mail2Type: 1, MailIds: [5001] });
    let contents = first(r).Mails || [];
    assert(Number(first(r).Mail2Type) === 1 && contents.length === 1, "mail2 query content count");
    assert(Number(contents[0].MailId) === 5001 && contents[0].Title === "邮件5001" && Number(contents[0].Attachments["3"]) === 50, "mail2 query content fields");
    assert(typeof contents[0].ContentArgs === "string" && !!JSON.parse(contents[0].ContentArgs), "mail2 content args valid json");

    // 旧版邮件已读 + Mail2 一键已读
    r = call("CSMailReadReq", { RoleId: userId, MailIds: [5001] });
    assert((first(r).MailIds || []).indexOf(5001) >= 0, "legacy mail read response");
    assert(Number(s.mails.find(function (m) { return m.mailUid === 5001; }).readStatus) === 1, "legacy mail marked read");
    r = call("CSMail2ReadReq", { Mail2Type: 1, IsOneKey: true });
    let readIds = first(r).OpRespMailIds || [];
    assert(readIds.indexOf(5004) >= 0 && readIds.indexOf(5001) < 0, "mail2 read reports changed ids");
    assert(Number(s.mails.find(function (m) { return m.mailUid === 5004; }).readStatus) === 1, "mail2 one-key read applied");

    // 旧版领取附件（不自动删除）
    const item3Before = Number(s.items["3"]) || 0;
    r = call("CSReceiveMailAttachmentReq", { RoleId: userId, MailIds: [5001], AutoDelete: false });
    let claimed = first(r).Mails || [];
    assert(claimed.some(function (m) { return Number(m.MailId) === 5001; }), "receive attachment returns updated mail");
    assert(Number(s.items["3"]) === item3Before + 50, "receive attachment grants items");
    let m5001 = s.mails.find(function (m) { return m.mailUid === 5001; });
    assert(Number(m5001.attachStatus) === 1 && Number(m5001.delStatus) === 0, "receive attachment marks claimed");
    r = call("CSReceiveMailAttachmentReq", { RoleId: userId, MailIds: [5001], AutoDelete: false });
    assert(Number(s.items["3"]) === item3Before + 50, "receive attachment duplicate grants nothing");

    // 旧版删除：有未领取附件的邮件不可删
    r = call("CSMailDeleteReq", { RoleId: userId, MailIds: [5002, 5003] });
    let delIds = first(r).MailIds || [];
    assert(delIds.indexOf(5002) >= 0 && delIds.indexOf(5003) < 0, "legacy mail delete skips unclaimed attachment");
    assert(Number(s.mails.find(function (m) { return m.mailUid === 5002; }).delStatus) === 1, "legacy mail delete applied");
    assert(Number(s.mails.find(function (m) { return m.mailUid === 5003; }).delStatus) === 0, "unclaimed mail kept");

    // Mail2 一键删除（跳过未领取附件） + 一键领取附件
    r = call("CSMail2DeleteReq", { Mail2Type: 1, IsOneKey: true });
    delIds = first(r).OpRespMailIds || [];
    assert(delIds.indexOf(5001) >= 0 && delIds.indexOf(5004) >= 0 && delIds.indexOf(5008) < 0, "mail2 delete skips unclaimed");
    r = call("CSMail2TakeAttachReq", { Mail2Type: 1, IsOneKey: true });
    let tookIds = first(r).OpRespMailIds || [];
    assert(tookIds.indexOf(5008) >= 0, "mail2 take attach claims remaining");
    assert(Number(s.items["3"]) === item3Before + 55, "mail2 take attach adds attachment items");
    // 全频道一键领取（含战报 5003 的附件）
    const item4Before = Number(s.items["4"]) || 0;
    r = call("CSMail2TakeAttachReq", { Mail2Type: 0, IsOneKey: true });
    assert((first(r).OpRespMailIds || []).indexOf(5003) >= 0, "mail2 take all channels");
    assert(Number(s.items["4"]) === item4Before + 20, "mail2 take attach battle items");

    // 客户端标记
    r = call("CSSetMailClientFlagReq", { RoleId: userId, MailFlags: { "4001": 7 } });
    let flagged = first(r).Mails || [];
    assert(flagged.some(function (m) { return Number(m.MailId) === 5006 && Number(m.ClientFlag) === 7; }), "mail client flag set");

    // NX 分享邮件 + 他人邮件查询（含荒原战争分享数据）
    s.pve = s.pve || {};
    s.pve.barrenZoneWar = {
      selectRegionId: 3,
      personalEvents: [{ RoundId: 2, EventType: 1, Result: 1, EventTimeMs: now, Score: 70 }]
    };
    call("CSMailNxShareMail", { ShareMailUids: [5006] });
    // 查询他人邮件必须是纯只读：不在对端存档上补写 complexLoadBase64。
    const otherMail5006 = s.mails.find(function (m) { return m.mailUid === 5006; });
    if (otherMail5006) otherMail5006.complexLoadBase64 = "";
    let br2 = asB(function () {
      return call("CSMailNxQueryOtherMail", { QueryRoleId: userId, QueryMailUids: [5006] });
    });
    let otherMails = first(br2).Mails || [];
    assert(otherMails.length === 1 && Number(otherMails[0].MailUId) === 5006 && otherMails[0].IsShared === true, "nx other mail share info");
    assert(!otherMail5006.complexLoadBase64, "nx other mail query stays read-only");
    let sharedBytes = otherMails[0].ComplextLoadBytes;
    assert(sharedBytes && sharedBytes.length > 0, "nx other mail complex bytes present");
    let decodedShare = proto.decodeMessage("SCBarrenZoneWarPersonalEventRecordResp", Buffer.from(sharedBytes));
    assert(Number(decodedShare.RegionId) === 3 && (decodedShare.EventInfos || []).length === 1 && Number(decodedShare.EventInfos[0].Score) === 70, "nx shared barren war record decodes");

    // NX 战报按标记查询
    r = call("CSMailNxQueryWarReportByFlags", { SubType: 1 });
    let wr = first(r);
    assert(Number(wr.SubType) === 1 && (wr.MailIds || []).indexOf(5006) >= 0 && wr.Mails["5006"], "nx war report subtype 1 includes mail");
    assert((wr.MailCfgIds || []).indexOf(4001) >= 0, "nx war report cfg ids");
    r = call("CSMailNxQueryWarReportByFlags", { SubType: 99 });
    assert((first(r).MailIds || []).length === 0, "nx war report unmatched subtype empty");

    // 公告邮件投票
    r = call("CSMailNoticeVoteReq", { MailId: 5007, VoteType: 1 });
    let vote = first(r);
    assert(Number(vote.MailId) === 5007 && Number(vote.UpvoteCount) === 1 && Number(vote.Voted) === 1, "notice mail upvote");
    r = call("CSMailNoticeVoteReq", { MailId: 5007, VoteType: 2 });
    assert(Number(first(r).UpvoteCount) === 1 && Number(first(r).DownvoteCount) === 0 && Number(first(r).Voted) === 1, "notice mail duplicate vote ignored");
    r = call("CSMailNoticeVoteReq", { MailId: 5007, VoteType: 0 });
    assert(Number(first(r).UpvoteCount) === 1 && Number(first(r).Voted) === 1, "notice mail vote query");
    log("邮件扩展：Mail2查询/已读/删除/领附件、旧邮件已读删除领附件、客户端标记、NX分享与战报查询、公告投票");
  })();

  // ================= 资料页 / 头像 / 个人宣言 =================
  (function profileSection() {
    let r = call("CSBatchQueryRoleInfoReq", { RoleIdList: [userId, userIdB, 99999999, userId] });
    let infos = first(r).RoleSimpleInfos || [];
    assert(infos.length === 2, "batch query role info dedupes and skips missing roles");
    assert(infos.some(function (x) { return Number(x.RoleId) === userId && x.Name === "交易测试甲"; }), "batch query includes self role");
    assert(infos.some(function (x) { return Number(x.RoleId) === userIdB && x.Name === "交易测试乙"; }), "batch query includes other role");

    r = call("CSAvatarSyncReq", { Url: "https://example.com/avatar_a.png" });
    let sync = first(r);
    assert(Number(sync.Status) === 1 && sync.Url === "https://example.com/avatar_a.png" && Number(sync.CooldownEndTime) > Date.now(), "avatar sync succeeds and returns cooldown");
    const cdEnd = Number(sync.CooldownEndTime);
    r = call("CSAvatarSyncReq", { Url: "https://example.com/avatar_b.png" });
    assert(Number(first(r).Status) === 0 && first(r).Url === "https://example.com/avatar_a.png" && Number(first(r).CooldownEndTime) === cdEnd, "avatar sync cooldown blocks rapid change");
    r = call("CSAvatarSyncReq", { Url: "javascript:alert(1)" });
    assert(Number(first(r).Status) === 0 && first(r).Url === "https://example.com/avatar_a.png", "avatar sync rejects invalid url");
    asB(function () { return call("CSAvatarSyncReq", { Url: "show_avatar_test" }); });
    r = call("CSSimplePlayerAvatarReq", { RoleIdList: [userId, userIdB] });
    let iconMap = first(r).RoleIconMap || {};
    assert(iconMap[String(userId)] === "https://example.com/avatar_a.png", "simple player avatar returns synced url");
    assert(Object.prototype.hasOwnProperty.call(iconMap, String(userIdB)) && iconMap[String(userIdB)] === "show_avatar_test", "simple player avatar returns other role url");

    r = call("CSChangePersonalManifestoReq", { Content: "道心通明" });
    assert(first(r).Content === "道心通明" && s.player.manifesto === "道心通明", "personal manifesto persisted");
    r = call("CSChangePersonalManifestoReq", { Content: new Array(201).join("长") });
    assert(first(r).Content.length === 120 && s.player.manifesto.length === 120, "personal manifesto capped at 120 chars");
    log("资料页/头像/宣言：批量查资料/头像同步冷却与非法 URL/简版头像查询/个人宣言持久化");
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
      delete w.redPackets.packets["777003"];
    }
    world.saveNow();
  } catch (e) {}

  // ================= 覆盖审计 =================
  const kw = ["Bid", "ItemExchange", "RedPacket", "RecvRedPacket",
    "ShiTu", "ShiFu", "TuDi", "BaiShi", "ShiMen", "GuanDing",
    "Leaderboard", "FightRankList", "HighLight",
    "ShareActionReq", "ReadShareContent", "GiftCode",
    "Subscribe", "Survey", "PrivilegeCard", "DailyVip", "DailyFreeVipExp"];
  const mailTargets = [
    "CSMail2QueryMailIds", "CSMail2QueryMailContent", "CSMail2ReadReq", "CSMail2DeleteReq", "CSMail2TakeAttachReq",
    "CSReceiveMailAttachmentReq", "CSMailDeleteReq", "CSMailReadReq", "CSSetMailClientFlagReq",
    "CSMailNxQueryOtherMail", "CSMailNxQueryWarReportByFlags", "CSMailNxShareMail", "CSMailNoticeVoteReq"
  ];
  const profileTargets = [
    "CSBatchQueryRoleInfoReq", "CSSimplePlayerAvatarReq", "CSAvatarSyncReq", "CSChangePersonalManifestoReq"
  ];
  const targets = Array.from(new Set(Object.keys(proto.byName).filter(function (n) {
    if (!n.startsWith("CS")) return false;
    // CSItemExchangeListResp 是服务端回包（协议名以 CS 开头），不是请求。
    if (n === "CSItemExchangeListResp") return false;
    return kw.some(function (k) { return n.indexOf(k) >= 0; });
  }).concat(mailTargets).concat(profileTargets)));
  const missing = targets.filter(function (n) { return !handlers.isExplicit(n); });
  assert(missing.length === 0, "unhandled target protocols: " + missing.join(","));
  const untested = targets.filter(function (n) { return !called.has(n); });
  assert(untested.length === 0, "untested target protocols: " + untested.join(","));
  console.log("  [ok] 目标协议 " + targets.length + " 条均显式派发且已覆盖");

  console.log("\nALL TRADE / SOCIAL EXT CHECKS PASSED (" + saveKey + ")");
});
