"use strict";
/*
 * 弟子派遣即时刷新 + 灵根试炼/通用弟子模型与姓名补全回归测试：
 * 1. 派遣回包顺序：状态快照(SCBuildingInfoV2/SCApprenticeInfo)先于主响应
 *    (SCApprenticeBatchDispatchResp / SCBuildingChangeApprenticeV2)，客户端
 *    BATCH_DISPATCH / APPRENTICE_UPDATE 事件刷新时可立即读到新 WorkingBuildingID。
 * 2. 单人派遣保留槽位下标，换人(Exchange*)跨建筑交换生效。
 * 3. type=2 通用模板弟子(page="")创建时分配合法 Outward（性别匹配 TbDiscipleImage）
 *    与 NameID（TbNameDiscipleFull），避免场景 spine 与界面头像/姓名空白。
 * 4. 旧存档缺失 Outward/NameID 的弟子与候补池登录自愈并持久化、重复登录稳定。
 *
 * Usage: node test_disciple_dispatch_model.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-disciple-test-"));
process.env.ZH_DATA_DIR = tmpDir;
process.env.ZH_LOG = "0";

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const config = require("./lib/config");

function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAILED: " + msg); }
function ok(msg) { console.log("  [ok] " + msg); }
function find(r, name) { return r.find(function (x) { return x.name === name; }); }
function indexOf(r, name) { return r.findIndex(function (x) { return x.name === name; }); }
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

const imageRows = config.rawTable("disciple_tbdiscipleimage") || [];
const imageById = new Map();
imageRows.forEach(function (r) { imageById.set(Number(r.id), r); });
const fullNameIds = new Set((config.rawTable("name_tbnamedisciplefull") || []).map(function (r) { return Number(r.id); }));

function assertValidProfile(a, label) {
  const row = handlers.discipleConfigById(a.configId);
  assert(!!row, label + " config row missing");
  const page = String(row.page || "").trim();
  const outId = Number(a.outward) || 0;
  if (Number(row.type) === 2) {
    if (outId > 0) {
      const img = imageById.get(outId);
      assert(!!img && String(img.headshot || "").trim() !== "", label + " invalid outward: " + outId);
      assert(Number(img.gender) === Number(row.gender), label + " outward gender mismatch: img=" + img.gender + " cfg=" + row.gender);
    } else {
      assert(page !== "", label + " outward=0 and config page empty");
    }
    const nid = Number(a.nameId) || 0;
    assert(fullNameIds.has(nid), label + " missing/invalid nameId: " + nid);
  } else if (Number(row.type) === 1) {
    assert(page !== "", label + " special config page empty");
    assert(Number(a.outward || 0) === 0 && Number(a.nameId || 0) === 0, label + " special disciple should keep outward/nameId=0");
  }
}

// ---------- 1. 全量模板：type=2 通用弟子必须有合法外观/姓名，type=1 保留配置 page ----------
(function allTemplateConfigs() {
  const rows = config.table("disciple_tbdisciple") || [];
  let t2 = 0, t1 = 0;
  rows.forEach(function (row) {
    const d = handlers.buildDiscipleFromConfig({ apprentices: [] }, row.id, 1700000000000);
    assert(!!d, "build failed for config " + row.id);
    assertValidProfile(d, "config " + row.id);
    if (Number(row.type) === 2) t2++; else if (Number(row.type) === 1) t1++;
  });
  assert(t2 > 0 && t1 > 0, "no template rows built");
  ok("all template configs valid (type2=" + t2 + " assigned Outward+NameID, type1=" + t1 + " keep page)");
})();

// ---------- 2. 道具自动收徒（灵根试炼/聚灵阵奖励）生成弟子带模型字段 ----------
(function autoConvertDiscipleProfile() {
  const uid = 886000001;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "收徒测试" });
    s.items["10029"] = 1;
    const r = call(ctx, "CSUseItemReq", { ItemId: 10029, Count: 1 });
    assert(find(r, "SCUseItemResp").obj.Count === 1, "use 10029 ok");
    assert(s.apprentices.length === 1, "10029 auto converted to disciple");
    const a = s.apprentices[0];
    assertValidProfile(a, "auto-converted disciple");
    const q = call(ctx, "CSQueryBuildingApprenticeReq", {});
    const info = find(q, "SCApprenticeInfo");
    const pa = info && info.obj.Apprentices.find(function (x) { return Number(x.Id) === Number(a.id); });
    assert(pa && Number(pa.Outward) === Number(a.outward) && Number(pa.NameID) === Number(a.nameId), "SCApprenticeInfo carries Outward/NameID");
    ok("auto-converted item 10029 disciple carries valid Outward=" + a.outward + " NameID=" + a.nameId);

    // 灵根试炼抽弟子：返回的 SCApprenticeLotteryResp.Items 同样带合法模型/姓名
    s.items["70"] = 1;
    const lr = call(ctx, "CSApprenticeLotteryReq", { Cnt: 1 });
    const litems = find(lr, "SCApprenticeLotteryResp").obj.Items || [];
    assert(litems.length === 1, "lottery returned 1 disciple");
    const lrow = handlers.discipleConfigById(Number(litems[0].ConfigID));
    const lpage = String(lrow.page || "").trim();
    assert(Number(litems[0].Outward) > 0 || lpage !== "", "lottery disciple Outward/page valid");
    if (Number(lrow.type) === 2) {
      assert(Number(litems[0].NameID) > 0, "lottery type2 disciple NameID valid");
    }
    ok("linggen lottery disciple carries valid Outward=" + litems[0].Outward + " NameID=" + litems[0].NameID);
  });
})();

// ---------- 3. 派遣回包顺序 / 单人槽位 / 换人交换 ----------
(function dispatchOrderAndExchange() {
  const uid = 886000002;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "派遣测试" });
    call(ctx, "CSBuildingInitV2", { BuildingId: 4001 });
    call(ctx, "CSBuildingInitV2", { BuildingId: 3001 });
    const a1 = handlers.buildDiscipleFromConfig(s, 52016, 1700000000001); a1.id = 1001;
    const a2 = handlers.buildDiscipleFromConfig(s, 52012, 1700000000002); a2.id = 1002;
    s.apprentices.push(a1, a2);
    store.save();

    // 一键派遣 / 批量派遣
    let r = call(ctx, "CSApprenticeBatchDispatchReq", {
      DispatchedApprentices: [{ BuildingId: 4001, ApprenticeIds: [a1.id] }]
    });
    let iBuild = indexOf(r, "SCBuildingInfoV2");
    let iInfo = indexOf(r, "SCApprenticeInfo");
    let iResp = indexOf(r, "SCApprenticeBatchDispatchResp");
    assert(iBuild >= 0 && iInfo >= 0 && iResp >= 0, "batch dispatch frames present");
    assert(iBuild < iInfo && iInfo < iResp, "batch dispatch snapshot frames must precede primary response");
    const info1 = find(r, "SCApprenticeInfo").obj;
    const pa1 = info1.Apprentices.find(function (x) { return Number(x.Id) === a1.id; });
    assert(pa1 && Number(pa1.WorkingBuildingID) === 4001 && Number(pa1.WorkingPosIndex) === 0, "batch dispatch WorkingBuildingID/PosIndex updated");
    const b4001a = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 4001; });
    assert(b4001a && (b4001a.Apprentice || []).map(Number).indexOf(a1.id) >= 0, "batch dispatch building Apprentice updated");
    ok("one-click batch dispatch: snapshot frames arrive before primary response, WorkingBuildingID=4001");

    // 单人派遣到槽位 1（数组 [a1, a2]），校验槽位下标保留
    r = call(ctx, "CSBuildingChangeApprenticeV2", { BuildingId: 4001, Apprentices: [a1.id, a2.id] });
    iBuild = indexOf(r, "SCBuildingInfoV2");
    iInfo = indexOf(r, "SCApprenticeInfo");
    iResp = indexOf(r, "SCBuildingChangeApprenticeV2");
    assert(iBuild >= 0 && iInfo >= 0 && iResp >= 0, "single dispatch frames present");
    assert(iBuild < iInfo && iInfo < iResp, "single dispatch snapshot frames must precede primary response");
    const b4001b = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 4001; });
    assert(JSON.stringify((b4001b.Apprentice || []).map(Number)) === JSON.stringify([a1.id, a2.id]), "single dispatch preserves slot indices: " + JSON.stringify(b4001b.Apprentice));
    const pa2 = find(r, "SCApprenticeInfo").obj.Apprentices.find(function (x) { return Number(x.Id) === a2.id; });
    assert(pa2 && Number(pa2.WorkingBuildingID) === 4001 && Number(pa2.WorkingPosIndex) === 1, "single dispatch slot 1 reports WorkingPosIndex=1");
    ok("single dispatch preserves slots and reports WorkingPosIndex=1 before primary response");

    // 撤回槽位 1 -> 只剩 a1
    r = call(ctx, "CSBuildingChangeApprenticeV2", { BuildingId: 4001, Apprentices: [a1.id, 0] });
    const b4001c = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 4001; });
    assert(JSON.stringify((b4001c.Apprentice || []).map(Number)) === JSON.stringify([a1.id]), "recall slot1 trims empty slot and keeps slot0");
    const pa2c = find(r, "SCApprenticeInfo").obj.Apprentices.find(function (x) { return Number(x.Id) === a2.id; });
    assert(pa2c && Number(pa2c.WorkingBuildingID) === 0, "recalled disciple WorkingBuildingID cleared");
    ok("recall slot1 clears WorkingBuildingID");

    // a2 派到 3001 槽位 1（槽位 0 留空），校验槽位空洞保留且 WorkingPosIndex=1
    r = call(ctx, "CSBuildingChangeApprenticeV2", { BuildingId: 3001, Apprentices: [0, a2.id] });
    const b3001gap = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 3001; });
    assert(JSON.stringify((b3001gap.Apprentice || []).map(Number)) === JSON.stringify([0, a2.id]), "single dispatch preserves leading empty slot: " + JSON.stringify(b3001gap.Apprentice));
    const pa2gap = find(r, "SCApprenticeInfo").obj.Apprentices.find(function (x) { return Number(x.Id) === a2.id; });
    assert(pa2gap && Number(pa2gap.WorkingBuildingID) === 3001 && Number(pa2gap.WorkingPosIndex) === 1, "a2 WorkingPosIndex=1 in 3001");
    // 从 4001 选中正在工作的 a2 发起换人交换（仅 Exchange* 字段）
    r = call(ctx, "CSBuildingChangeApprenticeV2", {
      ExchangeBuildingId1: 4001, ExchangeIndex1: 0,
      ExchangeBuildingId2: 3001, ExchangeIndex2: 1
    });
    iBuild = indexOf(r, "SCBuildingInfoV2");
    iInfo = indexOf(r, "SCApprenticeInfo");
    iResp = indexOf(r, "SCBuildingChangeApprenticeV2");
    assert(iBuild < iInfo && iInfo < iResp, "exchange snapshot frames precede primary response");
    const b4001d = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 4001; });
    const b3001d = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 3001; });
    assert(JSON.stringify((b4001d.Apprentice || []).map(Number)) === JSON.stringify([a2.id]), "exchange moved a2 into 4001 slot0: " + JSON.stringify(b4001d.Apprentice));
    assert(JSON.stringify((b3001d.Apprentice || []).map(Number)) === JSON.stringify([0, a1.id]), "exchange moved a1 into 3001 slot1 and kept slot0 empty: " + JSON.stringify(b3001d.Apprentice));
    const infoD = find(r, "SCApprenticeInfo").obj;
    assert(infoD.Apprentices.find(function (x) { return Number(x.Id) === a1.id; }).WorkingBuildingID === 3001, "a1 WorkingBuildingID=3001 after exchange");
    assert(infoD.Apprentices.find(function (x) { return Number(x.Id) === a1.id; }).WorkingPosIndex === 1, "a1 WorkingPosIndex=1 after exchange");
    assert(infoD.Apprentices.find(function (x) { return Number(x.Id) === a2.id; }).WorkingBuildingID === 4001, "a2 WorkingBuildingID=4001 after exchange");
    const bIds = find(r, "SCBuildingChangeApprenticeV2").obj.BuildingIds.map(Number);
    assert(bIds.indexOf(4001) >= 0 && bIds.indexOf(3001) >= 0, "exchange primary response lists both building ids");
    ok("exchange (ExchangeBuildingId1/2) swaps working disciples and pushes fresh snapshots first");

    // 一键派遣其它建筑时不压缩已有槽位下标（3001 仍为 [0, a1]）
    r = call(ctx, "CSApprenticeBatchDispatchReq", {
      DispatchedApprentices: [{ BuildingId: 4001, ApprenticeIds: [a2.id] }]
    });
    const b3001keep = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 3001; });
    assert(JSON.stringify((b3001keep.Apprentice || []).map(Number)) === JSON.stringify([0, a1.id]), "batch dispatch keeps other building padded slots: " + JSON.stringify(b3001keep.Apprentice));
    const pa1keep = find(r, "SCApprenticeInfo").obj.Apprentices.find(function (x) { return Number(x.Id) === a1.id; });
    assert(Number(pa1keep.WorkingPosIndex) === 1, "other building disciple keeps WorkingPosIndex=1 after batch dispatch");

    // 同建筑内交换两个槽位
    const a3 = handlers.buildDiscipleFromConfig(s, 52016, 1700000000003); a3.id = 1003;
    s.apprentices.push(a3);
    r = call(ctx, "CSBuildingChangeApprenticeV2", { BuildingId: 3001, Apprentices: [a3.id, a1.id] });
    r = call(ctx, "CSBuildingChangeApprenticeV2", {
      ExchangeBuildingId1: 3001, ExchangeIndex1: 0,
      ExchangeBuildingId2: 3001, ExchangeIndex2: 1
    });
    const b3001swap = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 3001; });
    assert(JSON.stringify((b3001swap.Apprentice || []).map(Number)) === JSON.stringify([a1.id, a3.id]), "same-building exchange swaps slots: " + JSON.stringify(b3001swap.Apprentice));

    // 一键派遣从其它建筑调走槽位 0 的弟子时，槽位 1 的弟子不得前移
    r = call(ctx, "CSApprenticeBatchDispatchReq", {
      DispatchedApprentices: [{ BuildingId: 4001, ApprenticeIds: [a1.id, a2.id] }]
    });
    const b3001afterMove = find(r, "SCBuildingInfoV2").obj.Buildings.find(function (b) { return Number(b.Id) === 3001; });
    assert(JSON.stringify((b3001afterMove.Apprentice || []).map(Number)) === JSON.stringify([0, a3.id]), "batch dispatch moving slot0 keeps remaining disciple at slot1: " + JSON.stringify(b3001afterMove.Apprentice));
    const pa3afterMove = find(r, "SCApprenticeInfo").obj.Apprentices.find(function (x) { return Number(x.Id) === a3.id; });
    assert(Number(pa3afterMove.WorkingBuildingID) === 3001 && Number(pa3afterMove.WorkingPosIndex) === 1, "a3 stays at 3001 slot1 after batch dispatch");
    ok("batch keeps padded slots (including moved slot0 leaving gap); same-building exchange swaps slot0/slot1");
  });
})();

// ---------- 4. 旧存档缺 Outward/NameID 的弟子/候补登录自愈并持久化 ----------
(function legacyRepairOnLogin() {
  const uid = 886000003;
  const key = "u_" + uid + "_s_1";
  store.runWithSave(key, function () {
    const s = store.loadSave(key, { userId: uid, serverId: 1, roleId: uid, name: "老存档弟子" });
    s.apprentices = [
      { id: 1001, configId: 54001, name: "林铁玄", realm: 2001, exp: 0, age: 18, lifetime: 60,
        deathTime: Date.now() + 1e9, buildingId: 3001, createTime: 1700000000001, attrs: [300006], lingGen: 1 },
      { id: 1006, configId: 52012, name: "弟子·1006", realm: 2001, exp: 0, age: 18, lifetime: 60,
        deathTime: Date.now() + 1e9, buildingId: 4001, createTime: 1700000000002, attrs: [300012], lingGen: 6 },
      { id: 50002, configId: 52016, name: "弟子·50002", realm: 2001, exp: 0, age: 18, lifetime: 60,
        deathTime: Date.now() + 1e9, buildingId: 0, createTime: 1700000000003, attrs: [300016], lingGen: 6 }
    ];
    s.buildingApprentices = [
      { id: 50001, configId: 52002, name: "弟子·50001", realm: 2001, exp: 0, age: 18, lifetime: 60,
        deathTime: Date.now() + 1e9, buildingId: 0, createTime: 1700000000004, attrs: [300011], lingGen: 6 }
    ];
    s.buildings.push(
      { id: 3001, level: 1, lastCollect: Date.now(), upgradeEnd: 0, fairys: [], apprentices: [1001], modules: {} },
      { id: 4001, level: 1, lastCollect: Date.now(), upgradeEnd: 0, fairys: [], apprentices: [1006], modules: {} }
    );
    store.save();
  });

  function login() {
    const session = { authed: true, userId: uid, serverId: 1, token: "test_token" };
    const lctx = { session: session, log: function () {}, journal: function () {}, ws: null };
    return call(lctx, "CSLogin", { UserId: uid, ServerId: 1 });
  }
  let r = login();
  let info = find(r, "SCApprenticeInfo").obj;
  const byId = new Map(info.Apprentices.map(function (a) { return [Number(a.Id), a]; }));
  const candById = new Map(info.BuildingApprentices.map(function (a) { return [Number(a.Id), a]; }));
  assert(Number(byId.get(1001).Outward) === 0 && Number(byId.get(1001).NameID) === 0, "special disciple 1001 unchanged");
  [1006, 50002].forEach(function (id) {
    const a = byId.get(id);
    assert(a && Number(a.Outward) > 0 && Number(a.NameID) > 0, "legacy disciple " + id + " repaired in login SCApprenticeInfo");
    const row = handlers.discipleConfigById(Number(a.ConfigID));
    const img = imageById.get(Number(a.Outward));
    assert(img && Number(img.gender) === Number(row.gender) && fullNameIds.has(Number(a.NameID)), "legacy disciple " + id + " profile valid");
  });
  const cand = candById.get(50001);
  assert(cand && Number(cand.Outward) > 0 && Number(cand.NameID) > 0 && Number(cand.WorkingBuildingID) === 0, "legacy waiting candidate repaired");
  const firstOut = Number(byId.get(1006).Outward), firstNid = Number(byId.get(1006).NameID);

  // 持久化验证 + 再次登录稳定不漂移
  let persisted = null;
  store.runWithSave(key, function () {
    persisted = JSON.parse(JSON.stringify(store.get()));
  });
  const saved1006 = persisted.apprentices.find(function (a) { return Number(a.id) === 1006; });
  assert(Number(saved1006.outward) === firstOut && Number(saved1006.nameId) === firstNid, "repaired fields persisted");
  const savedCand = persisted.buildingApprentices.find(function (a) { return Number(a.id) === 50001; });
  assert(Number(savedCand.outward) > 0 && Number(savedCand.nameId) > 0, "candidate repaired fields persisted");

  r = login();
  info = find(r, "SCApprenticeInfo").obj;
  const again = info.Apprentices.find(function (a) { return Number(a.Id) === 1006; });
  assert(Number(again.Outward) === firstOut && Number(again.NameID) === firstNid, "relogin keeps stable Outward/NameID");
  ok("legacy missing-model/blank-name disciples & candidates repaired on login and persist stably");
})();

console.log("ALL DISCIPLE DISPATCH & MODEL CHECKS PASSED");
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
