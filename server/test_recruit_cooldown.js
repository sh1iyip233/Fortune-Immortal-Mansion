"use strict";
/*
 * 灵根试炼（8001）冷却防绕刷 + 候选弟子去重/随机词条/LingGen 语义回归测试。
 *
 * 覆盖：
 * 1. 8001 首次建成首批 2 人 + 未来毫秒 deadline；候补放置超过冷却后招募/拒绝/批量拒绝清空池子，
 *    服务端必须无条件重置为 now + cycle*1000，立即查询不得无冷却刷出新弟子。
 * 2. 冷却边界客户端时钟略超前导致提前查询（added=[]）时仍必须回 SCApprenticeUpdate（带最新 deadline）。
 * 3. 灵根碑升级/刷新/tick 不得无视冷却补人；候补池仅剩 1 人时永不即时回填。
 * 4. 离线期间 8001 升级完成：CSLogin / CSReLogin 结算后生成首批。
 * 5. 旧存档迁移：legacy 时间戳（past ms / 秒级）、discipleRefreshDay 为空、lingGen 1..7 枚举；
 *    已落盘重复候补对（10008+10015 双百灵）登录保新 ID 自愈，不保留旧 Id。
 * 6. 2000+ 批次压力校验：同批 ConfigID / 姓名 / LingGen+Realm+Attrs 签名互不重复，
 *    绝不出现双百灵(10008+10015)或同词条对(10009+10013)；type=2 按权重选池+按权重抽词条。
 * 7. 重复/重放/并发查询幂等、SCApprenticeUpdate 增量不重发池中已有 ID、无 8001 时下发 -1 sentinel。
 *
 * Usage: node test_recruit_cooldown.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-recruit-test-"));
process.env.ZH_DATA_DIR = tmpDir;
process.env.ZH_LOG = "0";

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const config = require("./lib/config");
const accounts = require("./lib/accounts");

let passCount = 0;
function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAILED: " + msg); }
function ok(msg) { passCount++; console.log("  [ok] " + msg); }
function find(r, name) { return (r || []).find(function (x) { return x.name === name; }); }
function findAll(r, name) { return (r || []).filter(function (x) { return x.name === name; }); }
function indexOf(r, name) { return (r || []).findIndex(function (x) { return x.name === name; }); }

const realDateNow = Date.now;
function setNow(ms) {
  const frozen = Number(ms);
  Date.now = function () { return frozen; };
}
function restoreNow() { Date.now = realDateNow; }

const ctx = { log: function () {}, journal: function () {} };
function call(ctxObj, name, body) {
  const responses = handlers.handle(ctxObj || ctx, { name: name, body: body || {} });
  assert(Array.isArray(responses) && responses.length > 0, name + " returned no responses");
  responses.forEach(function (r) {
    assert(!!r.name, name + " response missing name");
    const buf = proto.encodeMessage(r.name, r.obj || {});
    const back = proto.decodeMessage(r.name, buf);
    assert(back && typeof back === "object", name + " -> " + r.name + " decode failed");
  });
  return responses;
}

const attrPoolIds = new Set((config.table("disciple_tbdiscipleattrpool") || []).map(function (p) { return Number(p.attr_pool_id); }));
const attrIds = new Set((config.table("disciple_tbdiscipleattr") || []).map(function (a) { return Number(a.id); }));
const imageRows = config.rawTable("disciple_tbdiscipleimage") || [];
const imageById = new Map(imageRows.map(function (r) { return [Number(r.id), r]; }));
const fullNameMap = new Map((config.rawTable("name_tbnamedisciplefull") || []).map(function (r) { return [Number(r.id), String(r.name || "")]; }));
const constantRow = (function () { const t = config.table("constant_tbconstant"); return Array.isArray(t) ? t[0] : t; })() || {};
const cycles = Array.isArray(constantRow.disciple_refresh_cycle) && constantRow.disciple_refresh_cycle.length
  ? constantRow.disciple_refresh_cycle.map(Number)
  : [800, 500, 700, 1000, 1200, 2400, 3600, 7200, 86400];

function cycleMs(index) {
  const idx = Math.max(0, Math.min(cycles.length - 1, Math.floor(Number(index) || 0)));
  return cycles[idx] * 1000;
}

function grantSteleUpgradeCost(s) {
  const sys = config.buildingSystem(8001);
  const type = sys ? Number(sys.type) || 0 : 0;
  const row = type ? config.buildingLevelUp(type, 0) : null;
  const cost = row ? config.pairsToItems(row.consume || []) : [{ ItemId: 3, ItemNum: 99999 }];
  cost.forEach(function (it) {
    s.items[String(it.ItemId)] = Math.max(Number(s.items[String(it.ItemId)]) || 0, Number(it.ItemNum) * 4 + 1000);
  });
  s.items["2"] = Math.max(Number(s.items["2"]) || 0, 1000000);
}

function candidateVisibleName(cand, row) {
  const cfg = row || handlers.discipleConfigById(cand.ConfigID);
  if (!cfg) return "";
  if (Number(cfg.type) === 2) {
    const nid = Number(cand.NameID) || 0;
    return fullNameMap.get(nid) || ("nid:" + nid);
  }
  const loc = config.table("localization_Chinese") || {};
  return loc[cfg.name] || String(cfg.name || "");
}

function candidateSig(cand) {
  const attrs = (cand.Attrs || []).map(Number).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
  return (Number(cand.LingGen) || 0) + "|" + (Number(cand.Realm) || 0) + "|" + attrs.join(",");
}

function assertValidCandidate(cand, label) {
  const row = handlers.discipleConfigById(cand.ConfigID);
  assert(!!row, label + " unknown ConfigID=" + cand.ConfigID);
  assert(Number(cand.Id) > 0, label + " invalid Id");
  assert(Array.isArray(cand.Attrs) && cand.Attrs.length > 0, label + " empty Attrs");
  const seenAttrs = new Set();
  cand.Attrs.forEach(function (id) {
    const n = Number(id);
    assert(attrIds.has(n), label + " unknown attr id " + n);
    assert(!seenAttrs.has(n), label + " duplicate attr " + n + " inside candidate");
    seenAttrs.add(n);
  });
  const lg = Number(cand.LingGen) || 0;
  assert(attrPoolIds.has(lg), label + " LingGen must be valid attr_pool_id, got " + lg);
  if (Number(row.type) === 2) {
    const page = String(row.page || "").trim();
    const outId = Number(cand.Outward) || 0;
    if (page) {
      assert(outId === 0, label + " type=2 with page should keep Outward=0, got " + outId);
    } else {
      assert(outId > 0 && imageById.has(outId), label + " type=2 invalid Outward " + outId);
      assert(Number(imageById.get(outId).gender) === Number(row.gender), label + " Outward gender mismatch");
    }
    assert(fullNameMap.has(Number(cand.NameID) || 0), label + " type=2 invalid NameID " + cand.NameID);
  } else if (Number(row.type) === 1) {
    assert(String(row.page || "").trim() !== "", label + " type=1 empty page");
    assert(Number(cand.Outward || 0) === 0 && Number(cand.NameID || 0) === 0, label + " type=1 should keep Outward/NameID=0");
  }
}

function assertBatchDiverse(cands, label) {
  assert(Array.isArray(cands) && cands.length === 2, label + " expected 2 candidates, got " + (cands && cands.length));
  const ids = new Set(), cfgs = new Set(), names = new Set(), sigs = new Set();
  cands.forEach(function (c, idx) {
    assertValidCandidate(c, label + " cand[" + idx + "]");
    const row = handlers.discipleConfigById(c.ConfigID);
    const name = candidateVisibleName(c, row);
    const sig = candidateSig(c);
    assert(!ids.has(Number(c.Id)), label + " duplicate Id " + c.Id);
    assert(!cfgs.has(Number(c.ConfigID)), label + " duplicate ConfigID " + c.ConfigID);
    assert(!names.has(name), label + " duplicate visible name " + name);
    assert(!sigs.has(sig), label + " duplicate attr signature " + sig);
    ids.add(Number(c.Id)); cfgs.add(Number(c.ConfigID)); names.add(name); sigs.add(sig);
    assert(c.Attrs !== cands[1 - idx].Attrs, label + " Attrs arrays must not share reference");
  });
}

// ---------------------------------------------------------------------------
// 1. 冷却修复：放置超时后招募/拒绝/批量拒绝清空候补池必须重置完整冷却
// ---------------------------------------------------------------------------
(function cooldownAfterStalePool() {
  const uid = 885500001;
  const key = "u_" + uid + "_s_1";
  const T0 = 1800000000000;
  setNow(T0);
  try {
    store.runWithSave(key, function () {
      const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "冷却测试" });
      grantSteleUpgradeCost(s);
      store.save();

      // 建成 8001 -> 立即给首批 2 名候补，deadline = T0 + cycle[0]
      const rBuild = call(ctx, "CSBuildingLevelUpV2", { Id: 8001, Instant: true });
      const updBuild = find(rBuild, "SCApprenticeUpdate");
      const infoBuild = find(rBuild, "SCApprenticeInfo");
      assert(updBuild && updBuild.obj.BuildingApprentices.length === 2, "initial batch update has 2 candidates");
      assert(Number(updBuild.obj.BuildingLastCreateTime) === T0 + cycleMs(0), "initial deadline ms");
      assert(infoBuild && infoBuild.obj.BuildingApprentices.length === 2, "SCApprenticeInfo has 2 candidates");
      assert(Number(infoBuild.obj.BuildingLastCreateTime) === T0 + cycleMs(0), "info initial deadline ms");
      assertBatchDiverse(infoBuild.obj.BuildingApprentices, "initial batch");
      let poolIds = infoBuild.obj.BuildingApprentices.map(function (c) { return Number(c.Id); });

      // 关键回归：候补一直放在池中超过 800s 冷却时长（用户实际复现路径）
      const T1 = T0 + cycleMs(0) + 100000;
      setNow(T1);
      // 即使此时查询也不得回填/补人
      const rQ0 = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const updQ0 = find(rQ0, "SCApprenticeUpdate");
      assert(updQ0 && updQ0.obj.BuildingApprentices.length === 0, "non-empty pool query must not add");
      assert(Number(updQ0.obj.BuildingLastCreateTime) > T1, "deadline extended while pool waits");
      assert(store.get().buildingApprentices.length === 2, "pool still 2");

      // T2 招募第 1 人（池剩 1 人），T3 招募第 2 人（池空）—— 旧代码会保留过期 deadline，导致 77ms 后立即刷新
      const T2 = T1 + 5000;
      setNow(T2);
      const rRec1 = call(ctx, "CSApprenticeRecruitReq", { ApprenticeId: poolIds[0] });
      const updRec1 = find(rRec1, "SCApprenticeUpdate");
      assert(store.get().buildingApprentices.length === 1, "1 candidate left after first recruit");
      assert(Number(updRec1.obj.BuildingLastCreateTime) > T2, "deadline future while 1 left");

      const T3 = T2 + 3000;
      setNow(T3);
      const rRec2 = call(ctx, "CSApprenticeRecruitReq", { ApprenticeId: poolIds[1] });
      const updRec2 = find(rRec2, "SCApprenticeUpdate");
      assert(store.get().buildingApprentices.length === 0, "pool empty after second recruit");
      assert(Number(updRec2.obj.BuildingLastCreateTime) === T3 + cycleMs(0), "pool empty must reset full cooldown from now");
      assert(Number(find(rRec2, "SCApprenticeRecruitResp").obj.ApprenticeId) === poolIds[1], "recruit resp ok");

      // 模拟客户端 77ms 后自动发 CSQueryBuildingApprenticeReq：不得生成新弟子
      setNow(T3 + 77);
      const rAuto = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const updAuto = find(rAuto, "SCApprenticeUpdate");
      assert(updAuto && updAuto.obj.BuildingApprentices.length === 0, "no-cooldown auto query must NOT spawn");
      assert(store.get().buildingApprentices.length === 0, "pool still empty after auto query");
      assert(Number(store.get().discipleRefreshCount) === 0, "refresh count unchanged before cooldown");
      assert(Number(updAuto.obj.BuildingLastCreateTime) === T3 + cycleMs(0), "deadline unchanged");

      // 冷却差 1ms 仍不得刷新；到点刷新 2 名新候选，count=1, 下一档 cycle[1]
      setNow(T3 + cycleMs(0) - 1);
      const rBefore = call(ctx, "CSQueryBuildingApprenticeReq", {});
      assert(find(rBefore, "SCApprenticeUpdate").obj.BuildingApprentices.length === 0, "1ms before deadline no spawn");
      const T4 = T3 + cycleMs(0);
      setNow(T4);
      const rOnTime = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const updOnTime = find(rOnTime, "SCApprenticeUpdate");
      const infoOnTime = find(rOnTime, "SCApprenticeInfo");
      assert(updOnTime.obj.BuildingApprentices.length === 2, "at deadline spawns new batch");
      assertBatchDiverse(updOnTime.obj.BuildingApprentices, "refresh batch 1");
      assertBatchDiverse(infoOnTime.obj.BuildingApprentices, "refresh info 1");
      assert(Number(store.get().discipleRefreshCount) === 1, "refresh count incremented to 1");
      assert(Number(updOnTime.obj.BuildingLastCreateTime) === T4 + cycleMs(1), "next deadline uses cycle[1]");
      // 协议增量只含本次新增，不重发池外/已有 ID
      const newIdsA = updOnTime.obj.BuildingApprentices.map(function (c) { return Number(c.Id); });
      assert(newIdsA.every(function (id) { return poolIds.indexOf(id) < 0 && id > 50002; }), "new candidate IDs monotonic");
      poolIds = newIdsA;

      // 单人拒绝清空池（放置超时后再拒最后一人）
      const T5 = T4 + cycleMs(1) + 60000;
      setNow(T5);
      call(ctx, "CSApprenticeRecruitReq", { ApprenticeId: poolIds[0] });
      const T6 = T5 + 2000;
      setNow(T6);
      const rDismiss = call(ctx, "CSApprenticeDismissReq", { ApprenticeId: poolIds[1], BuildingId: 0 });
      const updDis = find(rDismiss, "SCApprenticeUpdate");
      assert(store.get().buildingApprentices.length === 0, "pool empty after dismiss");
      assert(Number(updDis.obj.BuildingLastCreateTime) === T6 + cycleMs(1), "dismiss clearing pool resets full cooldown");
      setNow(T6 + 50);
      const rAuto2 = call(ctx, "CSQueryBuildingApprenticeReq", {});
      assert(find(rAuto2, "SCApprenticeUpdate").obj.BuildingApprentices.length === 0, "no spawn right after dismiss");

      // 推进到 T6 + cycle[1] 刷新出第二批（count=2, cycle[2]）
      const T7 = T6 + cycleMs(1);
      setNow(T7);
      const rB2 = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const b2 = find(rB2, "SCApprenticeUpdate").obj.BuildingApprentices;
      assert(b2.length === 2, "second refresh spawns 2");
      assertBatchDiverse(b2, "refresh batch 2");
      assert(Number(store.get().discipleRefreshCount) === 2, "refresh count 2");
      assert(Number(store.get().buildingLastCreateTime) === T7 + cycleMs(2), "deadline cycle[2]");

      // 批量拒绝清空（同样在超时后）
      const T8 = T7 + cycleMs(2) + 120000;
      setNow(T8);
      const rBatch = call(ctx, "CSApprenticeBatchDismissReq", { ApprenticeIds: b2.map(function (c) { return Number(c.Id); }) });
      const updBatch = find(rBatch, "SCApprenticeUpdate");
      assert(store.get().buildingApprentices.length === 0, "pool empty after batch dismiss");
      assert(Number(updBatch.obj.BuildingLastCreateTime) === T8 + cycleMs(2), "batch dismiss resets full cooldown");
      assert(Number(updBatch.obj.RemovedBuildingApprentice.length) === 2, "batch dismiss reports both removed");
      setNow(T8 + 10);
      const rBatchQ = call(ctx, "CSQueryBuildingApprenticeReq", {});
      assert(find(rBatchQ, "SCApprenticeUpdate").obj.BuildingApprentices.length === 0, "batch dismiss auto query no spawn");

      // 部分池（剩 1 人）绝不即时回填，也不随升级/刷新/tick 补回
      const T9 = T8 + cycleMs(2);
      setNow(T9);
      const rB3 = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const b3 = find(rB3, "SCApprenticeUpdate").obj.BuildingApprentices;
      assert(b3.length === 2, "third refresh spawns 2");
      setNow(T9 + 1000);
      call(ctx, "CSApprenticeRecruitReq", { ApprenticeId: b3[0].Id });
      assert(store.get().buildingApprentices.length === 1, "1 candidate remains");
      setNow(T9 + cycleMs(3) + 5000);
      const rPartQ = call(ctx, "CSQueryBuildingApprenticeReq", {});
      assert(find(rPartQ, "SCApprenticeUpdate").obj.BuildingApprentices.length === 0, "partial pool query never tops up");
      assert(store.get().buildingApprentices.length === 1, "partial pool still 1 after query");
      grantSteleUpgradeCost(store.get());
      const rUp8001 = call(ctx, "CSBuildingLevelUpV2", { Id: 8001, Instant: true });
      assert(store.get().buildingApprentices.length === 1, "8001 level up never tops up partial pool");
      assert(find(rUp8001, "SCApprenticeInfo").obj.BuildingApprentices.length === 1, "info still 1");
      call(ctx, "CSBuildingRefreshV2", { Id: 8001, Reason: 1 });
      handlers.tick();
      assert(store.get().buildingApprentices.length === 1, "tick/refresh never tops up partial pool");
      ok("pool-empty full cooldown reset across recruit/dismiss/batchDismiss + no top-up on partial pool");
    });
  } finally { restoreNow(); }
})();

// ---------------------------------------------------------------------------
// 2. 冷却边界时钟略超前：查询无新增也必须无条件返回 SCApprenticeUpdate（带最新 deadline）
// ---------------------------------------------------------------------------
(function boundaryQueryAlwaysUpdates() {
  const uid = 885500002;
  const key = "u_" + uid + "_s_1";
  const T0 = 1800001000000;
  setNow(T0);
  try {
    store.runWithSave(key, function () {
      const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "边界测试" });
      grantSteleUpgradeCost(s);
      store.save();
      const rBuild = call(ctx, "CSBuildingLevelUpV2", { Id: 8001, Instant: true });
      const cands = find(rBuild, "SCApprenticeInfo").obj.BuildingApprentices;
      const T1 = T0 + 5000;
      setNow(T1);
      call(ctx, "CSApprenticeBatchDismissReq", { ApprenticeIds: cands.map(function (c) { return Number(c.Id); }) });
      const deadline = T1 + cycleMs(0);
      assert(Number(store.get().buildingLastCreateTime) === deadline, "deadline set");

      // 服务端时间仍在 deadline 前 250ms（客户端 ServerTime 超前触发提前查询）
      setNow(deadline - 250);
      const rEarly = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const updEarly = find(rEarly, "SCApprenticeUpdate");
      const infoEarly = find(rEarly, "SCApprenticeInfo");
      assert(!!updEarly, "boundary query MUST return SCApprenticeUpdate even when nothing added");
      assert(updEarly.obj.BuildingApprentices.length === 0, "boundary added empty");
      assert(Number(updEarly.obj.BuildingLastCreateTime) === deadline, "boundary update carries latest deadline");
      assert(infoEarly && Number(infoEarly.obj.BuildingLastCreateTime) === deadline, "boundary info carries latest deadline");
      // 帧顺序：Update 在 Info 之前，避免 Info 先初始化后被 Update 重复 append
      assert(indexOf(rEarly, "SCApprenticeUpdate") < indexOf(rEarly, "SCApprenticeInfo"), "SCApprenticeUpdate before SCApprenticeInfo");

      // 到点后正常刷出新批次
      setNow(deadline);
      const rDue = call(ctx, "CSQueryBuildingApprenticeReq", {});
      assert(find(rDue, "SCApprenticeUpdate").obj.BuildingApprentices.length === 2, "due query spawns 2");
      ok("boundary early query returns unconditional SCApprenticeUpdate with latest deadline");
    });
  } finally { restoreNow(); }
})();

// ---------------------------------------------------------------------------
// 3. 灵根碑升级/刷新/tick 不得绕过冷却刷新新弟子
// ---------------------------------------------------------------------------
(function upgradeRefreshAndTickRespectCooldown() {
  const uid = 885500003;
  const key = "u_" + uid + "_s_1";
  const T0 = 1800002000000;
  setNow(T0);
  try {
    store.runWithSave(key, function () {
      const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "防绕过测试" });
      grantSteleUpgradeCost(s);
      store.save();
      const rBuild = call(ctx, "CSBuildingLevelUpV2", { Id: 8001, Instant: true });
      const cands = find(rBuild, "SCApprenticeInfo").obj.BuildingApprentices;
      setNow(T0 + 1000);
      call(ctx, "CSApprenticeBatchDismissReq", { ApprenticeIds: cands.map(function (c) { return Number(c.Id); }) });
      const deadline = T0 + 1000 + cycleMs(0);
      assert(store.get().buildingApprentices.length === 0, "pool empty");

      setNow(deadline - 60000);
      grantSteleUpgradeCost(store.get());
      const rUp = call(ctx, "CSBuildingLevelUpV2", { Id: 8001, Instant: true });
      assert(store.get().buildingApprentices.length === 0, "8001 upgrade during cooldown must not spawn");
      assert(find(rUp, "SCApprenticeUpdate") === undefined, "no added update on 8001 upgrade during cooldown");
      const upInfo = find(rUp, "SCApprenticeInfo");
      assert(upInfo && Number(upInfo.obj.BuildingLastCreateTime) === deadline && deadline > Date.now(), "8001 upgrade info carries future deadline");
      call(ctx, "CSBuildingRefreshV2", { Id: 8001, Reason: 1 });
      handlers.tick();
      assert(store.get().buildingApprentices.length === 0, "refresh/tick during cooldown must not spawn");
      ok("8001 upgrade / building refresh / tick respect active cooldown");
    });
  } finally { restoreNow(); }
})();

// ---------------------------------------------------------------------------
// 4. 无 8001 时 sentinel=-1；离线 8001 升级完成在 CSLogin / CSReLogin 后补发首批
// ---------------------------------------------------------------------------
(function noSteleSentinelAndOfflineCompletion() {
  const uid = 885500004;
  const key = "u_" + uid + "_s_1";
  const T0 = 1800003000000;
  setNow(T0);
  try {
    // 4a. 无 8001：deador = -1，且查询无条件回 SCApprenticeUpdate(-1)
    store.runWithSave(key, function () {
      const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "无碑测试" });
      store.save();
      const rQ = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const upd = find(rQ, "SCApprenticeUpdate");
      const info = find(rQ, "SCApprenticeInfo");
      assert(upd && Number(upd.obj.BuildingLastCreateTime) === -1, "no stele SCApprenticeUpdate deadline = -1");
      assert(info && Number(info.obj.BuildingLastCreateTime) === -1, "no stele SCApprenticeInfo deadline = -1");
      assert(info.obj.BuildingApprentices.length === 0, "no stele no candidates");
    });

    // 4b. 离线 8001 升级完成：登录 CSLogin 结算后立即生成首批（不能因 withSideEffects=false 漏发）
    const reg = accounts.register({ username: "rec_off_" + String(T0).slice(-6), password: "pass1234", nickname: "离线完成测试" });
    assert(reg.status === 200 && reg.body && reg.body.ok, "register test user for CSLogin/CSReLogin");
    const uid2 = Number(reg.body.userId);
    const token2 = String(reg.body.token);
    const key2 = "u_" + uid2 + "_s_1";
    store.runWithSave(key2, function () {
      const s = store.loadSave(key2, { userId: uid2, serverId: 1, roleId: uid2, name: "离线完成测试" });
      s.buildings.push({ id: 8001, level: 0, lastCollect: T0 - 100000, upgradeEnd: T0 - 5000, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
      s.buildingApprentices = [];
      s.buildingLastCreateTime = 0;
      s.discipleRefreshDay = "";
      s.discipleRefreshCount = 0;
      store.save();
    });
    const loginCtx = { session: { authed: true, userId: uid2, serverId: 1, token: token2 }, log: function () {}, journal: function () {}, ws: null };
    const rLogin = call(loginCtx, "CSLogin", { UserId: uid2, ServerId: 1 });
    const loginInfo = find(rLogin, "SCApprenticeInfo");
    assert(loginInfo && loginInfo.obj.BuildingApprentices.length === 2, "CSLogin offline 8001 completion spawns initial batch");
    assert(Number(loginInfo.obj.BuildingLastCreateTime) === T0 + cycleMs(0), "CSLogin initial deadline cycle[0]");
    const loggedSave = store.peekSave(key2);
    assert(Number(loggedSave.discipleRefreshCount) === 0, "CSLogin first batch does not count as refresh");
    assertBatchDiverse(loginInfo.obj.BuildingApprentices, "CSLogin offline batch");
    const loginResp = find(rLogin, "SCLoginResp").obj;
    const roleId = Number(loginResp.RoleId);

    // 4c. CSReLogin 离线完成：先淘汰 8001 并清空池，重连结算后自动给首批
    store.runWithSave(key2, function () {
      const s = store.get();
      const b8001 = s.buildings.find(function (b) { return Number(b.id) === 8001; });
      b8001.level = 0;
      b8001.upgradeEnd = T0 - 1000;
      s.buildingApprentices = [];
      s.buildingLastCreateTime = 0;
      s.discipleRefreshDay = "";
      s.discipleRefreshCount = 0;
      store.save();
    });
    const reCtx = { session: { authed: false, userId: 0, serverId: 0, token: "" }, log: function () {}, journal: function () {}, ws: null };
    const rRe = call(reCtx, "CSReLogin", { RoleId: roleId, ReLoginToken: loginResp.ReLoginToken });
    const reInfo = find(rRe, "SCApprenticeInfo");
    assert(reInfo && reInfo.obj.BuildingApprentices.length === 2, "CSReLogin offline 8001 completion spawns initial batch");
    assert(Number(reInfo.obj.BuildingLastCreateTime) === T0 + cycleMs(0), "CSReLogin initial deadline cycle[0]");
    assertBatchDiverse(reInfo.obj.BuildingApprentices, "CSReLogin offline batch");
    ok("no-stele -1 sentinel + offline 8001 completion on CSLogin/CSReLogin");
  } finally { restoreNow(); }
})();

// ---------------------------------------------------------------------------
// 5. 旧存档迁移 + 重复候补对登录自愈（新单调 ID + LingGen attr_pool_id）
// ---------------------------------------------------------------------------
(function legacyMigrationAndDuplicateRepair() {
  const T0 = 1800004000000;
  setNow(T0);
  try {
    // 5a. 旧存档：已设过 discipleRefreshDay 但 buildingLastCreateTime 是秒级时间戳且池空
    {
      const uid = 885500006;
      const key = "u_" + uid + "_s_1";
      store.runWithSave(key, function () {
        const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "秒级迁移测试" });
        s.buildings.push({ id: 8001, level: 1, lastCollect: T0 - 1000, upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
        s.buildingApprentices = [];
        s.discipleRefreshDay = new Date(T0).toISOString().slice(0, 10);
        s.discipleRefreshCount = 3;
        s.buildingLastCreateTime = Math.floor(T0 / 1000); // 秒级
        store.save();
      });
      const lctx = { session: { authed: true, userId: uid, serverId: 1, token: "t2" }, log: function () {}, journal: function () {}, ws: null };
      const r = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const info = find(r, "SCApprenticeInfo").obj;
      assert(info.BuildingApprentices.length === 2, "legacy seconds stamp empty pool gets initial batch");
      assert(Number(info.BuildingLastCreateTime) === T0 + cycleMs(0), "legacy seconds stamp resets to cycle[0]");
      assert(Number(store.peekSave(key).discipleRefreshCount) === 0, "legacy seconds stamp resets count to 0");
      assertBatchDiverse(info.BuildingApprentices, "legacy seconds batch");
    }

    // 5b. 旧存档：discipleRefreshDay="" + 池非空 + buildingLastCreateTime=过去创建时间；登录后给未来 deadline；
    //     清空池后重置完整冷却；同时 lingGen 枚举 6/7 迁移为合法 attr_pool_id
    {
      const uid = 885500007;
      const key = "u_" + uid + "_s_1";
      store.runWithSave(key, function () {
        const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "旧池迁移" });
        s.buildings.push({ id: 8001, level: 1, lastCollect: T0 - 2000, upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
        s.discipleRefreshDay = "";
        s.discipleRefreshCount = 0;
        s.buildingLastCreateTime = T0 - 3600000; // 1 小时前的旧创建时间
        s.counters.candidateSeq = 50001;
        s.buildingApprentices = [
          { id: 50001, configId: 10003, name: "张铁", realm: 1001, exp: 0, age: 19, lifetime: 72,
            deathTime: T0 + 1e9, buildingId: 0, createTime: T0 - 3600000, potential: 0, produce: 0,
            manage: 0, outdoor: 0, ability: 10, species: 1, lingGen: 7, attrs: [23, 11, 12, 13] }
        ];
        store.save();
      });
      const lctx = { session: { authed: true, userId: uid, serverId: 1, token: "t3" }, log: function () {}, journal: function () {}, ws: null };
      const r = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const info = find(r, "SCApprenticeInfo").obj;
      assert(info.BuildingApprentices.length === 1, "legacy pool kept 1 candidate");
      assert(Number(info.BuildingLastCreateTime) === T0 + cycleMs(0), "legacy non-empty pool gets future deadline");
      const cand0 = info.BuildingApprentices[0];
      assertValidCandidate(cand0, "legacy migrated candidate");
      assert(Number(cand0.LingGen) === 507, "legacy enum 7 migrated to attr_pool_id 507 for 张铁, got " + cand0.LingGen);
      assert(Number(cand0.Outward || 0) === 0 && Number(cand0.NameID || 0) === 0, "type1 legacy keeps page profile");
      // 清空后重置完整冷却
      const T1 = T0 + 10000;
      setNow(T1);
      store.runWithSave(key, function () {
        const rDis = call(ctx, "CSApprenticeDismissReq", { ApprenticeId: 50001, BuildingId: 0 });
        assert(Number(find(rDis, "SCApprenticeUpdate").obj.BuildingLastCreateTime) === T1 + cycleMs(0), "legacy clear resets full cooldown");
        setNow(T1 + 100);
        const rQ = call(ctx, "CSQueryBuildingApprenticeReq", {});
        assert(find(rQ, "SCApprenticeUpdate").obj.BuildingApprentices.length === 0, "legacy clear immediate query no spawn");
      });
    }

    // 5c. 已落盘重复候补对（10008 百灵 + 10015 百灵，同词条/同 lingGen=6 枚举）：
    //     登录自愈 -> 保留首位、替换重复项并分配新单调 ID（不沿用旧 Id），lingGen 迁移为 pool_id
    {
      const uid = 885500008;
      const key = "u_" + uid + "_s_1";
      setNow(T0);
      store.runWithSave(key, function () {
        const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "重复修复测试" });
        s.buildings.push({ id: 8001, level: 1, lastCollect: T0 - 2000, upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
        s.discipleRefreshDay = new Date(T0).toISOString().slice(0, 10);
        s.discipleRefreshCount = 0;
        s.buildingLastCreateTime = T0 + 600000;
        s.counters.candidateSeq = 50010;
        s.buildingApprentices = [
          { id: 50009, configId: 10008, name: "百灵", realm: 1001, exp: 0, age: 18, lifetime: 60,
            deathTime: T0 + 1e9, buildingId: 0, createTime: T0, potential: 0, produce: 0, manage: 0,
            outdoor: 0, ability: 10, species: 1, lingGen: 6, attrs: [99002] },
          { id: 50010, configId: 10015, name: "百灵", realm: 1001, exp: 0, age: 18, lifetime: 60,
            deathTime: T0 + 1e9, buildingId: 0, createTime: T0, potential: 0, produce: 0, manage: 0,
            outdoor: 0, ability: 10, species: 1, lingGen: 6, attrs: [99002] }
        ];
        store.save();
      });
      const lctx = { session: { authed: true, userId: uid, serverId: 1, token: "t4" }, log: function () {}, journal: function () {}, ws: null };
      const r = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const info = find(r, "SCApprenticeInfo").obj;
      assertBatchDiverse(info.BuildingApprentices, "repaired duplicate pair");
      const ids = info.BuildingApprentices.map(function (c) { return Number(c.Id); });
      assert(ids[0] === 50009, "first candidate kept id 50009");
      assert(ids[1] !== 50010 && ids[1] > 50010, "duplicate replacement must get new monotonic ID, got " + ids[1]);
      assert(Number(store.peekSave(key).counters.candidateSeq) === ids[1], "candidateSeq updated to new ID");
      assert(Number(info.BuildingApprentices[0].LingGen) === 522, "百灵 lingGen 6 enum migrated to attr_pool_id 522");
      // 持久化 & 再次登录稳定不重复替换
      const persisted = store.peekSave(key);
      assert(Array.isArray(persisted.buildingApprentices) && persisted.buildingApprentices.length === 2, "repaired pool persisted");
      assert(Number(persisted.buildingApprentices[1].id) === ids[1], "new ID persisted");
      const r2 = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const info2 = find(r2, "SCApprenticeInfo").obj;
      assertBatchDiverse(info2.BuildingApprentices, "relogin repaired pair stable");
      assert(Number(info2.BuildingApprentices[1].Id) === ids[1], "relogin keeps repaired ID stable");
    }

    // 5d. 老存档候补 Id 重复（如两条候选不同 cfg/姓名/词条但 id 均为 2003）：
    //     后出现者必须换新单调 Id（保留 ConfigID/词条），所有候补 Id 唯一且持久化稳定
    {
      const uid = 885500012;
      const key = "u_" + uid + "_s_1";
      setNow(T0);
      store.runWithSave(key, function () {
        const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "重复Id测试" });
        s.buildings.push({ id: 8001, level: 1, lastCollect: T0 - 2000, upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
        s.discipleRefreshDay = new Date(T0).toISOString().slice(0, 10);
        s.discipleRefreshCount = 0;
        s.buildingLastCreateTime = T0 + 600000;
        s.counters.candidateSeq = 0;
        s.buildingApprentices = [
          { id: 2003, configId: 10003, name: "张铁", realm: 1001, exp: 0, age: 19, lifetime: 72,
            deathTime: T0 + 1e9, buildingId: 0, createTime: T0, potential: 0, produce: 0, manage: 0,
            outdoor: 0, ability: 10, species: 1, lingGen: 7, attrs: [23, 11, 12, 13] },
          { id: 2003, configId: 10004, name: "张三丰", realm: 1001, exp: 0, age: 18, lifetime: 76,
            deathTime: T0 + 1e9, buildingId: 0, createTime: T0, potential: 0, produce: 0, manage: 0,
            outdoor: 0, ability: 10, species: 1, lingGen: 7, attrs: [31, 11, 12, 13] }
        ];
        store.save();
      });
      const lctx = { session: { authed: true, userId: uid, serverId: 1, token: "t5" }, log: function () {}, journal: function () {}, ws: null };
      const r = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const info = find(r, "SCApprenticeInfo").obj;
      assert(info.BuildingApprentices.length === 2, "dup-id pool keeps 2 candidates");
      const ids = info.BuildingApprentices.map(function (c) { return Number(c.Id); });
      assert(new Set(ids).size === 2, "candidate IDs must be unique after login, got " + JSON.stringify(ids));
      assert(ids[0] === 2003, "first candidate keeps id 2003");
      assert(ids[1] !== 2003 && ids[1] >= 50001, "second dup-id candidate gets new monotonic id, got " + ids[1]);
      // 保留原 ConfigID/姓名/词条数据
      assert(Number(info.BuildingApprentices[1].ConfigID) === 10004 && candidateVisibleName(info.BuildingApprentices[1]) === "张三丰", "dup-id replacement preserves candidate data");
      assert(Number(store.peekSave(key).counters.candidateSeq) === ids[1], "candidateSeq updated after dup-id repair");
      // 再次登录稳定不重复换 Id
      const r2 = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const ids2 = find(r2, "SCApprenticeInfo").obj.BuildingApprentices.map(function (c) { return Number(c.Id); });
      assert(JSON.stringify(ids2) === JSON.stringify(ids), "dup-id repair stable across relogin");
    }

    // 5e. 老存档单条候补 Id 与已拥有弟子 Id 冲突：登录必须为候补换新单调 Id，不与 owned 冲突
    {
      const uid = 885500013;
      const key = "u_" + uid + "_s_1";
      setNow(T0);
      store.runWithSave(key, function () {
        const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "Id冲突测试" });
        s.buildings.push({ id: 8001, level: 1, lastCollect: T0 - 2000, upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
        s.discipleRefreshDay = new Date(T0).toISOString().slice(0, 10);
        s.discipleRefreshCount = 0;
        s.buildingLastCreateTime = T0 + 600000;
        s.counters.candidateSeq = 50010;
        s.apprentices = [
          { id: 2003, configId: 54001, name: "林铁玄", realm: 1001, exp: 0, age: 18, lifetime: 60,
            deathTime: T0 + 1e9, buildingId: 0, createTime: T0, potential: 0, produce: 0, manage: 0,
            outdoor: 0, ability: 10, species: 1, lingGen: 1, attrs: [300006] }
        ];
        s.buildingApprentices = [
          { id: 2003, configId: 10003, name: "张铁", realm: 1001, exp: 0, age: 19, lifetime: 72,
            deathTime: T0 + 1e9, buildingId: 0, createTime: T0, potential: 0, produce: 0, manage: 0,
            outdoor: 0, ability: 10, species: 1, lingGen: 7, attrs: [23, 11, 12, 13] }
        ];
        store.save();
      });
      const lctx = { session: { authed: true, userId: uid, serverId: 1, token: "t6" }, log: function () {}, journal: function () {}, ws: null };
      const r = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const info = find(r, "SCApprenticeInfo").obj;
      const ownedIds = new Set(info.Apprentices.map(function (a) { return Number(a.Id); }));
      assert(ownedIds.has(2003), "owned disciple stays 2003");
      assert(info.BuildingApprentices.length === 1, "single candidate kept");
      const cand = info.BuildingApprentices[0];
      const cid = Number(cand.Id);
      assert(cid !== 2003 && !ownedIds.has(cid) && cid >= 50011, "candidate id colliding with owned gets new monotonic id, got " + cid);
      assert(Number(cand.ConfigID) === 10003 && candidateVisibleName(cand) === "张铁", "colliding candidate preserves data");
      assert(Number(store.peekSave(key).counters.candidateSeq) === cid, "candidateSeq updated for owned-collision repair");
      // 等待队列一对一映射：owned 与 buildingApprentices 的 id 集合不相交
      const r2 = call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
      const info2 = find(r2, "SCApprenticeInfo").obj;
      assert(Number(info2.BuildingApprentices[0].Id) === cid, "owned-collision repair stable across relogin");
    }
    ok("legacy schedule/lingGen migration + persisted duplicate candidate pair repaired with new monotonic ID");
    ok("legacy duplicate candidate Id (2003/2003) & candidate-owned Id collision repaired with new monotonic IDs");
  } finally { restoreNow(); }
})();

// ---------------------------------------------------------------------------
// 6. 候选生成压力测试：2000 批无重复姓名/ConfigID/词条签名；type=2 随机池/词条
// ---------------------------------------------------------------------------
(function candidateGenerationStressAndRandomness() {
  const uid = 885500009;
  const key = "u_" + uid + "_s_1";
  const T0 = 1800010000000;
  setNow(T0);
  try {
    store.runWithSave(key, function () {
      const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "候选压测" });
      s.buildings.push({ id: 8001, level: 1, lastCollect: T0, upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
      store.save();

      const seenConfigs = new Set();
      const seenSigPairs = new Set();
      let batchCount = 2000;
      let fakeNow = T0 + 1000;
      for (let b = 0; b < batchCount; b++) {
        s.buildingApprentices = [];
        s.discipleRefreshDay = new Date(fakeNow).toISOString().slice(0, 10);
        s.discipleRefreshCount = 0;
        s.buildingLastCreateTime = fakeNow - 1; // 允许刷新
        fakeNow += 1000;
        setNow(fakeNow);
        const r = call(ctx, "CSQueryBuildingApprenticeReq", {});
        const upd = find(r, "SCApprenticeUpdate");
        const info = find(r, "SCApprenticeInfo");
        assert(upd.obj.BuildingApprentices.length === 2, "batch " + b + " spawns 2");
        assertBatchDiverse(upd.obj.BuildingApprentices, "stress batch " + b);
        assertBatchDiverse(info.obj.BuildingApprentices, "stress info batch " + b);
        upd.obj.BuildingApprentices.forEach(function (c) { seenConfigs.add(Number(c.ConfigID)); });
        const pairKey = upd.obj.BuildingApprentices.map(function (c) { return Number(c.ConfigID); }).sort(function (a, b2) { return a - b2; }).join("+");
        seenSigPairs.add(pairKey);
        assert(pairKey !== "10008+10015", "never paired duplicate 百灵 10008+10015");
        assert(pairKey !== "10009+10013", "never paired identical attr 10009+10013");
      }
      assert(seenConfigs.size >= 6, "candidate configs vary across batches (got " + seenConfigs.size + ")");
      assert(seenSigPairs.size >= 10, "candidate pairs vary across batches (got " + seenSigPairs.size + ")");

      // type=2 通用模板：按 attr_pool 权重选池（lingGen=attr_pool_id）并按 attr_weight 随机抽词条
      const cfg3011 = handlers.discipleConfigById(3011);
      const cfg4011 = handlers.discipleConfigById(4011);
      assert(!!cfg3011 && !!cfg4011, "generic configs exist");
      const lg3011 = new Set(), attrs3011 = new Set();
      const lg4011 = new Set(), attrs4011 = new Set();
      for (let i = 0; i < 200; i++) {
        const d3 = handlers.buildDiscipleFromConfig({ apprentices: [] }, 3011, T0 + i);
        assertValidCandidate(handlers.apprenticeObj(d3), "type2 3011 #" + i);
        lg3011.add(Number(d3.lingGen));
        d3.attrs.filter(function (id) { return id < 1000; }).forEach(function (id) { attrs3011.add(Number(id)); });
        const d4 = handlers.buildDiscipleFromConfig({ apprentices: [] }, 4011, T0 + i);
        assertValidCandidate(handlers.apprenticeObj(d4), "type2 4011 #" + i);
        lg4011.add(Number(d4.lingGen));
        d4.attrs.filter(function (id) { return id < 1000; }).forEach(function (id) { attrs4011.add(Number(id)); });
      }
      assert(lg3011.has(102) && lg3011.has(103) && lg3011.has(1), "3011 weighted attr_pool selects multiple pools: " + Array.from(lg3011).join(","));
      assert(attrs3011.size >= 3, "3011 draws varied attrs from pool attr_group");
      assert(lg4011.size >= 2, "4011 weighted attr_pool selects multiple pools: " + Array.from(lg4011).join(","));
      assert(attrs4011.size >= 4, "4011 draws varied attrs from pool attr_group");

      // 对象引用隔离：同一模板连续构建的 attrs 独立
      const x = handlers.buildDiscipleFromConfig({ apprentices: [] }, 10010, T0);
      const y = handlers.buildDiscipleFromConfig({ apprentices: [] }, 10010, T0 + 1);
      assert(x.attrs !== y.attrs, "built disciples must not share attrs array");
      const beforeY = y.attrs.slice();
      x.attrs.push(999999);
      assert(JSON.stringify(y.attrs) === JSON.stringify(beforeY), "mutating one candidate attrs must not affect another");
      const xObj = handlers.apprenticeObj(x);
      xObj.Attrs.push(888888);
      assert(x.attrs.indexOf(888888) < 0 && xObj.XisuiResult !== x.xisuiResult, "apprenticeObj output must be isolated copy");
      ok("2000 stress batches all diverse (no duplicate names/configs/attrs) + weighted random type2 pool/attrs");
    });
  } finally { restoreNow(); }
})();

// ---------------------------------------------------------------------------
// 7. 重放/并发幂等 + 查询响应不重发池中已有候选
// ---------------------------------------------------------------------------
(function idempotencyAndIncrementalUpdate() {
  const uid = 885500010;
  const key = "u_" + uid + "_s_1";
  const T0 = 1800020000000;
  setNow(T0);
  try {
    store.runWithSave(key, function () {
      const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "幂等测试" });
      grantSteleUpgradeCost(s);
      store.save();
      const rBuild = call(ctx, "CSBuildingLevelUpV2", { Id: 8001, Instant: true });
      const c0 = Number(find(rBuild, "SCApprenticeInfo").obj.BuildingApprentices[0].Id);
      const c1 = Number(find(rBuild, "SCApprenticeInfo").obj.BuildingApprentices[1].Id);

      // 重复招募同一 ID：第二次按已拥有处理，不重复入队、不刷新候补
      const T1 = T0 + 1000;
      setNow(T1);
      const r1 = call(ctx, "CSApprenticeRecruitReq", { ApprenticeId: c0 });
      assert(Number(find(r1, "SCApprenticeRecruitResp").obj.ApprenticeId) === c0, "first recruit ok");
      const ownedBefore = s.apprentices.length;
      const deadlineAfterFirst = Number(s.buildingLastCreateTime);
      const r2 = call(ctx, "CSApprenticeRecruitReq", { ApprenticeId: c0 });
      assert(Number(find(r2, "SCApprenticeRecruitResp").obj.ApprenticeId) === c0, "replay recruit returns owned id");
      assert(s.apprentices.length === ownedBefore, "replay recruit does not duplicate owned disciple");
      assert(s.buildingApprentices.length === 1, "pool still 1 after replay");
      assert(Number(s.buildingLastCreateTime) === deadlineAfterFirst, "replay recruit does not alter deadline");

      // 拒绝最后一人 -> 池空重置冷却；重复拒绝旧 ID 不得再次延后 deadline
      const T2 = T1 + 2000;
      setNow(T2);
      const rDis1 = call(ctx, "CSApprenticeDismissReq", { ApprenticeId: c1, BuildingId: 0 });
      const deadlineAfterClear = Number(find(rDis1, "SCApprenticeUpdate").obj.BuildingLastCreateTime);
      assert(deadlineAfterClear === T2 + cycleMs(0), "clear deadline = T2 + cycle0");
      const T3 = T2 + 3000;
      setNow(T3);
      const rDisReplay = call(ctx, "CSApprenticeDismissReq", { ApprenticeId: c1, BuildingId: 0 });
      assert(Number(find(rDisReplay, "SCApprenticeUpdate").obj.BuildingLastCreateTime) === deadlineAfterClear, "replay dismiss must not extend deadline");
      assert(store.get().buildingApprentices.length === 0, "replay dismiss no spawn");

      // 到点后 20 次并发查询：只生成 1 批 2 人，其余 19 次 added=[] 且不重发已有 ID
      setNow(deadlineAfterClear);
      const seqBefore = Number(s.counters.candidateSeq);
      const firstResponses = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const firstUpd = find(firstResponses, "SCApprenticeUpdate").obj;
      assert(firstUpd.BuildingApprentices.length === 2, "first concurrent query spawns 2");
      const newIds = firstUpd.BuildingApprentices.map(function (c) { return Number(c.Id); });
      for (let i = 0; i < 19; i++) {
        const r = call(ctx, "CSQueryBuildingApprenticeReq", {});
        const upd = find(r, "SCApprenticeUpdate").obj;
        assert(upd.BuildingApprentices.length === 0, "subsequent concurrent query added must be empty");
        assert(Number(upd.BuildingLastCreateTime) === Number(firstUpd.BuildingLastCreateTime), "subsequent deadline consistent");
        const info = find(r, "SCApprenticeInfo").obj;
        assert(info.BuildingApprentices.length === 2, "info still has 2");
      }
      assert(store.get().buildingApprentices.length === 2, "pool stays 2 after 20 queries");
      assert(Number(s.counters.candidateSeq) === seqBefore + 2, "candidateSeq incremented exactly by 2");
      assert(JSON.stringify(store.get().buildingApprentices.map(function (c) { return Number(c.id); })) === JSON.stringify(newIds), "pool IDs unchanged");

      // 候补池非空时查询：SCApprenticeUpdate.BuildingApprentices 必须为空（不能重发池中已有 ID）
      const rNonEmpty = call(ctx, "CSQueryBuildingApprenticeReq", {});
      const updNon = find(rNonEmpty, "SCApprenticeUpdate").obj;
      assert(updNon.BuildingApprentices.length === 0, "query on non-empty pool must not re-emit existing candidate IDs");
      assert(Number(updNon.BuildingLastCreateTime) > Date.now(), "non-empty pool deadline future");
      ok("recruit/dismiss replay idempotent + 20x concurrent query spawns once + incremental update never resends pool IDs");
    });
  } finally { restoreNow(); }
})();

// ---------------------------------------------------------------------------
// 8. CSApprenticeLotteryReq 唯一性/词条多样性 + CSApprenticeDismissSpecialReq deadline
// ---------------------------------------------------------------------------
(function lotteryAndDismissSpecial() {
  const uid = 885500011;
  const key = "u_" + uid + "_s_1";
  const T0 = 1800030000000;
  setNow(T0);
  try {
    store.runWithSave(key, function () {
      const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "抽卡约定测试" });
      s.buildings.push({ id: 8001, level: 1, lastCollect: T0, upgradeEnd: 0, clickCount: 0, order: s.buildings.length, fairys: [], apprentices: [], modules: {} });
      s.discipleRefreshDay = new Date(T0).toISOString().slice(0, 10);
      s.discipleRefreshCount = 0;
      s.buildingLastCreateTime = T0 + cycleMs(0);
      s.items["70"] = 10;
      store.save();

      for (let round = 0; round < 30; round++) {
        s.items["70"] = 10;
        s.buildingApprentices = [];
        const r = call(ctx, "CSApprenticeLotteryReq", { Cnt: 10 });
        const items = find(r, "SCApprenticeLotteryResp").obj.Items || [];
        assert(items.length === 10, "lottery round " + round + " returns 10 items, got " + items.length);
        const cfgs = new Set(), names = new Set(), sigs = new Set(), ids = new Set();
        items.forEach(function (c, idx) {
          assertValidCandidate(c, "lottery round " + round + " item " + idx);
          const row = handlers.discipleConfigById(c.ConfigID);
          const nm = candidateVisibleName(c, row);
          const sg = candidateSig(c);
          assert(!ids.has(Number(c.Id)), "lottery duplicate Id " + c.Id);
          assert(!cfgs.has(Number(c.ConfigID)), "lottery duplicate ConfigID " + c.ConfigID);
          assert(!names.has(nm), "lottery duplicate name " + nm);
          assert(!sigs.has(sg), "lottery duplicate attr signature " + sg);
          ids.add(Number(c.Id)); cfgs.add(Number(c.ConfigID)); names.add(nm); sigs.add(sg);
        });
        const info = find(r, "SCApprenticeInfo").obj;
        assert(Number(info.BuildingLastCreateTime) > T0, "lottery SCApprenticeInfo carries future deadline");
      }
      s.items["70"] = 1;
      s.buildingApprentices = [];
      const r = call(ctx, "CSApprenticeLotteryReq", { Cnt: 1 });
      const items = find(r, "SCApprenticeLotteryResp").obj.Items || [];
      assert(items.length === 1, "lottery final draw returns 1 item");
      assertValidCandidate(items[0], "lottery final item");

      // CSApprenticeDismissSpecialReq 的 SCApprenticeUpdate 必须带有效未来 ms deadline
      const dummy = { id: 2001, configId: 54001, name: "林铁玄", realm: 1001, exp: 0, age: 18, lifetime: 60,
        deathTime: T0 + 1e9, buildingId: 0, createTime: T0, attrs: [300006], lingGen: 1 };
      s.apprentices.push(dummy);
      const rDis = call(ctx, "CSApprenticeDismissSpecialReq", { ConfigID: [54001] });
      const upd = find(rDis, "SCApprenticeUpdate");
      assert(upd && Number(upd.obj.BuildingLastCreateTime) > T0, "DismissSpecial SCApprenticeUpdate carries future deadline");
      ok("CSApprenticeLotteryReq 10 unique candidates + DismissSpecial valid deadline");
    });
  } finally { restoreNow(); }
})();

console.log("ALL RECRUIT COOLDOWN & DUPLICATE CHECKS PASSED (" + passCount + " groups)");
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
