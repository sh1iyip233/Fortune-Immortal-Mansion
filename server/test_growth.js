"use strict";
/*
 * In-process regression test for the growth / progression subsystems.
 *
 * It drives the real dispatch table (handlers.handle) with a real save and
 * validates every response through the protobuf encoder/decoder, so a broken
 * field name or a missing explicit handler fails immediately.
 *
 * Usage: node test_growth.js
 */

// Batch D: 未显式传入 ZH_DATA_DIR 时自动隔离到系统临时目录，避免污染 server/data/。
if (!process.env.ZH_DATA_DIR) {
  const __isoFs = require("fs");
  const __isoOs = require("os");
  const __isoPath = require("path");
  const __isoDir = __isoPath.join(__isoOs.tmpdir(), "zh-growth-test-" + process.pid + "-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36));
  process.env.ZH_DATA_DIR = __isoDir;
  process.on("exit", function () {
    try { __isoFs.rmSync(__isoDir, { recursive: true, force: true }); } catch (e) {}
  });
}

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const config = require("./lib/config");
const fs = require("fs");
const path = require("path");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

const saveKey = "u_" + (910000000 + Math.floor(Math.random() * 9000000)) + "_s_1";
const userId = Number(saveKey.split("_")[1]);

const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {}
};

store.runWithSave(saveKey, function () {
  const s = store.loadSave(saveKey, { userId: userId, serverId: 1, roleId: userId, name: "成长测试" });
  const now = Date.now();
  // 测试用资源与弟子（真实游戏里通过主线/任务获得）。
  s.items = Object.assign({}, s.items, {
    2: 100000, 3: 100000, 14: 100, 41: 10000, 39: 1000, 70: 1000,
    1403: 20, 1203: 20, 1424: 20, 1301: 100000, 1501: 100000, 1901: 1000, 80001: 100000, 85: 1000, 952001: 100,
    63: 1000, 64: 1000, 65: 1000, 66: 1000, 67: 1000, 71: 500000, 6: 50000000, 84: 10,
    101: 2, 128: 2, 720001: 2, 610001: 10, 610002: 10,
    90000: 2000, 841001: 500,
    980001: 100, 980002: 20, 980003: 100, 980004: 10,
    84091: 20, 62: 20000, 951001: 500,
    80010: 2, 80011: 2, 85011: 20
  });
  // 创建两个真实的收丹目标存档，供送丹测试验证真实投递。
  const target1Key = "u_91012345_s_1";
  const target2Key = "u_91012346_s_1";
  store.runWithSave(target1Key, function () {
    store.loadSave(target1Key, { userId: 91012345, serverId: 1, roleId: 12345, name: "收丹甲" });
    store.save();
  });
  store.runWithSave(target2Key, function () {
    store.loadSave(target2Key, { userId: 91012346, serverId: 1, roleId: 12346, name: "收丹乙" });
    store.save();
  });
  s.apprentices = [
    { id: 2001, configId: 1, name: "弟子甲", realm: 1001, exp: 0, age: 18, lifetime: 100, deathTime: now + 1000000000, buildingId: 0, createTime: now, potential: 0, produce: 0, manage: 0, outdoor: 0, ability: 0, species: 1, attrs: [11] },
    { id: 2002, configId: 2, name: "弟子乙", realm: 1001, exp: 0, age: 18, lifetime: 100, deathTime: now + 1000000000, buildingId: 0, createTime: now, potential: 0, produce: 0, manage: 0, outdoor: 0, ability: 0, species: 1, attrs: [21] }
  ];

  function call(name, body) {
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
  function first(responses) { return responses[0].obj || {}; }
  function find(responses, name) {
    return responses.find(function (r) { return r.name === name; });
  }
  function sumItems(list, itemId) {
    return (Array.isArray(list) ? list : []).reduce(function (a, it) {
      return a + (Number(it && it.ItemId) === Number(itemId) ? (Number(it.ItemNum) || 0) : 0);
    }, 0);
  }

  // ================= 主角成长 =================
  let r = call("CSMainRoleEatPillReq", { CostItems: [{ ItemId: 1403, Count: 1 }], ActionType: 0 });
  assert(Number(s.player.exp) === 5000, "main role pill exp");
  r = call("CSRoleLevelUp", {});
  assert(Number(s.player.level) === 2, "role level up");
  // 负向：境界经验不足不可突破
  s.player.realmExp = 0;
  s.player.pillBonus = 0;
  r = call("CSRoleRealmUpReq", {});
  assert(Number(s.player.realm) === 1, "role realm up must reject when realmExp insufficient");
  s.player.realmExp = 1000000;
  r = call("CSRoleRealmUpReq", {});
  assert(Number(s.player.realm) === 2, "role realm up");
  // 宗门境界升级：境界上限校验、发奖与去重
  s.player.realm = 1;
  s.player.zongMenRealm = 1;
  s.player.zongMenRealmRewarded = [];
  r = call("CSRoleZongMenRealmLevelUpReq", {});
  assert(Number(first(r).ZongMenRealm) === 1, "zongmen realm at realm 1 must stay capped at 1");
  s.player.realm = 2;
  s.player.zongMenRealm = 1;
  r = call("CSRoleZongMenRealmLevelUpReq", {});
  assert(Number(first(r).ZongMenRealm) === 2 && Number(s.player.zongMenRealm) === 2, "zongmen realm 1->2");
  s.player.realm = 2;
  s.player.zongMenRealm = 2;
  r = call("CSRoleZongMenRealmLevelUpReq", {});
  assert(Number(first(r).ZongMenRealm) === 2 && (first(r).Rewards || []).length === 0, "zongmen realm over cap must reject");
  s.player.realm = 11;
  s.player.zongMenRealm = 10;
  s.player.zongMenRealmRewarded = [];
  const i70Before = Number(s.items["70"]) || 0;
  r = call("CSRoleZongMenRealmLevelUpReq", {});
  assert(Number(first(r).ZongMenRealm) === 11 && (first(r).Rewards || []).length === 1 && sumItems(first(r).Rewards, 70) === 10 && Number(s.items["70"]) === i70Before + 10, "zongmen realm 11 reward granted");
  assert(find(r, "SCItemListResp"), "zongmen realm reward must push SCItemListResp");
  s.player.zongMenRealm = 10;
  s.player.zongMenRealmRewarded = [11];
  r = call("CSRoleZongMenRealmLevelUpReq", {});
  assert(Number(first(r).ZongMenRealm) === 11 && (first(r).Rewards || []).length === 0 && Number(s.items["70"]) === i70Before + 10, "zongmen realm reward deduped");
  s.player.realm = 2;
  s.player.realmExp = 1000000;
  r = call("CSRoleCombat", {});
  {
    const cd = first(r).CombatDic || {};
    const displayKeys = [3, 5, 6, 7, 12, 14, 15, 16, 17, 18, 19, 20, 21, 28, 29, 30, 31, 32, 33, 36, 40, 42, 45, 46, 47, 48, 50, 200];
    const sum = Object.keys(cd).reduce(function (n, k) { return n + Number(cd[k] || 0); }, 0);
    assert(sum > 0, "role combat sum > 0");
    assert(Object.keys(cd).every(function (k) { return displayKeys.indexOf(Number(k)) >= 0; }), "role combat keys must be in DisplayCombatSet: " + Object.keys(cd).join(","));
  }
  r = call("CSMainRoleEatPillReq", { CostItems: [{ ItemId: 1203, Count: 2 }], ActionType: 1 });
  log("主角吃丹/升级/境界/宗门境界/战力");

  // ================= 弟子成长 =================
  r = call("CSApprenticeEatPillReq", { ApprenticeId: 2001, CostItems: [{ ItemId: 1203, Count: 1 }], ActionType: 0 });
  assert(Number(s.apprentices[0].exp) >= 1000, "apprentice eat pill exp");
  r = call("CSApprenticeRealmUpReq", { ApprenticeId: 2001 });
  assert(s.apprentices[0].realm !== 1001, "apprentice realm up changed");
  r = call("CSApprenticeBatchRealmUpReq", { Reqs: [{ ApprenticeId: 2002 }] });
  assert(first(r).Resps.length === 1, "batch realm up response");
  r = call("CSApprenticeEatPillOneKeyReq", { ActionType: 0 });
  assert(Array.isArray(first(r).ApprenticeIds), "one key apprentice ids");
  r = call("CSApprenticeExtendLifeReq", { ExtendLifeInfos: [{ ApprenticeId: 2001, ItemId: 1901, Amount: 2 }] });
  r = call("CSApprenticeGetLvUpItemReq", { ApprenticeId: 2001 });
  assert(Array.isArray(first(r).Items) && first(r).Items.length > 0, "lv up item reward");
  // 负向：同一境界重复领取升级道具应被去重
  r = call("CSApprenticeGetLvUpItemReq", { ApprenticeId: 2001 });
  assert((first(r).Items || []).length === 0, "lv up item reward duplicate must be deduped");
  s.apprentices[0].nextTryRealmUpTime = Date.now() + 3600000;
  r = call("CSAppRealmCdSpeedUpReq", { ApprenticeId: 2001, Lingyu: true });
  assert(Number(s.apprentices[0].nextTryRealmUpTime) === 0, "apprentice realm cd cleared");
  // 负向：抽弟子资源不足拒绝
  const saved70 = s.items["70"], saved2 = s.items["2"];
  s.items["70"] = 0; s.items["2"] = 0;
  r = call("CSApprenticeLotteryReq", { Cnt: 2 });
  assert((first(r).Items || []).length === 0, "apprentice lottery insufficient must reject");
  s.items["70"] = saved70; s.items["2"] = saved2;
  const i70BeforeLot = Number(s.items["70"]);
  r = call("CSApprenticeLotteryReq", { Cnt: 2 });
  assert(first(r).Items.length === 2 && Number(s.items["70"]) === i70BeforeLot - 2, "apprentice lottery");
  log("弟子吃丹/批量突破/延寿/升级道具/加速/招募扣费");

  // ================= 仙途天赋 =================
  r = call("CSPlayerPathInfoReq", {});
  assert(Number(first(r).PathInfo.CurPathId) === 1, "path info");
  r = call("CSPlayerPathTalentTreeReq", { TargetPathId: 1 });
  r = call("CSPlayerPathTalentAddPointReq", { NodeId: 1011 });
  assert(first(r).Nodes.some(function (n) { return Number(n.NodeId) === 1011 && Number(n.NodeLevel) >= 1; }), "talent node added");
  // 负向：无重置道具 1200010 不可重置天赋
  s.items["1200010"] = 0;
  r = call("CSPlayerPathTalentResetReq", {});
  assert(first(r).Nodes.length === 1, "talent reset must reject without item 1200010");
  s.items["1200010"] = 2;
  r = call("CSPlayerPathTalentResetReq", {});
  assert(first(r).Nodes.length === 0 && Number(s.items["1200010"]) === 1, "talent reset");
  // 冷却期内拒绝再次重置
  r = call("CSPlayerPathTalentAddPointReq", { NodeId: 1011 });
  assert(first(r).Nodes.length === 1, "talent node re-added after reset");
  s.playerPath.talentResetCdEndTimeSec = Math.floor(Date.now() / 1000) + 3600;
  r = call("CSPlayerPathTalentResetReq", {});
  assert(first(r).Nodes.length === 1 && Number(s.items["1200010"]) === 1, "talent reset must reject during cooldown");
  s.playerPath.talentResetCdEndTimeSec = 0;
  r = call("CSPlayerPathTalentResetReq", {});
  assert(first(r).Nodes.length === 0, "talent reset after cd cleared");
  r = call("CSPlayerPathRechooseReq", { NewPathId: 2 });
  assert(Number(find(r, "SCPlayerPathInfoResp").obj.PathInfo.CurPathId) === 2, "path rechoose");
  r = call("CSPlayerPathStartElixirFairReq", { ThemeId: 1 });
  const fairNodeId = first(r).NodeId;
  assert(fairNodeId > 0, "elixir fair started");
  r = call("CSPlayerPathQueryElixirFairRewardInfoReq", { NodeId: fairNodeId });
  assert(first(r).IsExist === true, "elixir fair exists");
  r = call("CSPlayerPathClaimElixirFairReq", { NodeId: fairNodeId });
  assert(first(r).Rewards.length > 0, "elixir fair claim rewards");
  // 负向：目标角色不存在时送丹不得扣除物品、不得计入次数
  const i2BeforeSend = Number(s.items["2"]);
  r = call("CSPlayerPathSendPillReq", { TargetRoleId: 999999, PillId2Count: { 2: 1 } });
  assert(Number(first(r).SendPillCount) === 0 && Number(s.items["2"]) === i2BeforeSend, "send pill to nonexistent target must not deduct");
  const t1Before = Number((store.peekSave(target1Key) && store.peekSave(target1Key).items["2"]) || 0);
  const t2Before = Number((store.peekSave(target2Key) && store.peekSave(target2Key).items["2"]) || 0);
  r = call("CSPlayerPathSendPillReq", { TargetRoleId: 12345, PillId2Count: { 2: 1 } });
  assert(Number(first(r).SendPillCount) === 1 && Number(s.items["2"]) === i2BeforeSend - 1, "path send pill");
  const t1After = store.peekSave(target1Key);
  assert(t1After && Number(t1After.items["2"]) === t1Before + 1, "send pill must really deliver item 2 to target save");
  r = call("CSPlayerPathSendPillBySkillReq", { PillItemId: 2, TargetRoleId: [12345, 12346, 999999] });
  assert(Number(first(r).SendPillCount) === 2 && Number(s.items["2"]) === i2BeforeSend - 3, "path send pill by skill delivers only existing targets");
  const t2After = store.peekSave(target2Key);
  assert(t2After && Number(t2After.items["2"]) === t2Before + 1, "send pill by skill must deliver item 2 to target2 save");
  log("仙途天赋/灵药宴/送丹");

  // ================= 神通 / 天书 / 羁绊 =================
  r = call("CSRoleShenTongInit", { ShenTongId: 1001 });
  assert(s.shentong.list.some(function (x) { return Number(x.shenTongId) === 1001; }), "shentong init");
  r = call("CSRoleShenTongLvUp", { ShenTongId: 1001 });
  const stItem = s.shentong.list.find(function (x) { return Number(x.shenTongId) === 1001; });
  assert(Number(stItem.level) >= 2, "shentong lv up");
  // 负向：神通升级材料不足拒绝
  const saved952001 = s.items["952001"];
  s.items["952001"] = 0;
  r = call("CSRoleShenTongLvUp", { ShenTongId: 1001 });
  assert(Number(stItem.level) === 2, "shentong lv up must reject without debris");
  s.items["952001"] = saved952001;
  r = call("CSRoleShenTongEquip", { SlotIndex: 1, ShenTongId: 1001 });
  assert(Number(s.shentong.equipped[0]) === 1001, "shentong equip");
  r = call("CSRoleShenTongUnequip", { SlotIndex: 1 });
  assert(Number(s.shentong.equipped[0]) === 0, "shentong unequip");

  r = call("CSRoleSutraUnlockReq", { RoleId: s.player.roleId, SlotId: 1 });
  // 伪造 Nextlvl 必须被忽略：书 201 初始 1 星仅可升到 lvl 1（num_min=1），不可跳到 99
  r = call("CSSutraBookUpgradeReq", { RoleId: s.player.roleId, BookId: 201, CurLvl: 0, Nextlvl: 99 });
  const bookAfterForge = s.sutra.books.find(function (b) { return Number(b.bookId) === 201; });
  assert(bookAfterForge && Number(bookAfterForge.lvl) === 1, "sutra book must ignore forged Nextlvl and cap at 1");
  // lvl 2 需要 num_min=3，当前仅 1 星，拒绝升级
  r = call("CSSutraBookUpgradeReq", { RoleId: s.player.roleId, BookId: 201, CurLvl: 1, Nextlvl: 2 });
  assert(Number(bookAfterForge.lvl) === 1, "sutra book lvl2 must reject when star sum < num_min");
  // 负向：法器升级碎片 841001 不足拒绝
  const saved841001 = s.items["841001"];
  s.items["841001"] = 0;
  r = call("CSRoleSutraUpgradeReq", { RoleId: s.player.roleId, SutraId: 821001 });
  assert(Number(s.sutra.list.find(function (x) { return Number(x.id) === 821001; }).starLvl) === 1, "sutra upgrade must reject without debris");
  s.items["841001"] = saved841001;
  r = call("CSRoleSutraUpgradeReq", { RoleId: s.player.roleId, SutraId: 821001 });
  r = call("CSRoleSutraUpgradeAllReq", {});
  r = call("CSSutraBookUpgradeReq", { RoleId: s.player.roleId, BookId: 201, CurLvl: 1, Nextlvl: 2 });
  assert(Number(bookAfterForge.lvl) === 2, "sutra book lvl2 after star sum >= 3");
  // 负向：天书抽奖材料不足拒绝
  const saved90000 = s.items["90000"];
  s.items["90000"] = 0; s.items["70"] = 0; s.items["2"] = 0;
  r = call("CSSutraLotteryReq", { RoleId: s.player.roleId, LotteryId: 1, Multi: false });
  assert((first(r).RewardIds || []).length === 0 && (first(r).Items || []).length === 0, "sutra lottery must reject without cost");
  s.items["90000"] = saved90000; s.items["70"] = 1000; s.items["2"] = 100000;
  r = call("CSSutraLotteryReq", { RoleId: s.player.roleId, LotteryId: 1, Multi: false });
  assert(Number(s.items["90000"]) === saved90000 - 100, "sutra lottery consumes configured cost");
  r = call("CSSetSutraSlotReq", { RoleId: s.player.roleId, SutraId: 821001, SlotId: 1 });
  r = call("CSSetupSutraReq", {});
  r = call("CSDebrisMergeSutraReq", { RoleId: s.player.roleId, SutraId: 821001 });
  r = call("CSDebrisMergeSutraAllReq", {});
  r = call("CSResetSutraSlotReq", { RoleId: s.player.roleId });
  assert(s.sutra.wears.length === 0 || Number(s.sutra.wears[0].sutraId) === 0 || Number(s.sutra.wears[0].pos) === 0, "reset sutra slot");
  s.sutra.wears = [];
  r = call("CSGMAddSutraReq", { RoleId: s.player.roleId, Sutras: [{ Id: 821002, StarLvl: 1 }] });
  r = call("CSGMRemoveSutraReq", { RoleId: s.player.roleId, SutraIds: [821002] });

  r = call("CSVinculoActive", { VinculoId: 1 });
  assert(s.vinculo.map["1"].active === true, "vinculo active");
  r = call("CSVinculoAddExp", { VinculoId: 1, CostItemMap: { 2: 2 } });
  assert(Number(s.vinculo.map["1"].exp) > 0 || Number(s.vinculo.map["1"].lv) > 1, "vinculo add exp");
  log("神通/天书/羁绊");

  // ================= 丹房 / 炼丹 =================
  r = call("CSQueryAlchimiaInfoReq", {});
  assert(first(r).Level >= 1, "alchimia info");
  r = call("CSQueryAlchimiaInfoReqV2", {});
  assert(first(r).AlchimiaFormulationGroupStructs.length > 0, "alchimia info v2");
  r = call("CSAlchimiaPreviewReq", { FormulationGroupId: 101 });
  assert(first(r).formPreviews.length === 1, "alchimia preview");
  // 负向：未拥有丹方道具 109 不可解锁
  const had109 = s.items["109"];
  delete s.items["109"];
  r = call("CSUseFormulationItemReq", { ItemId: 109 });
  assert(first(r).IsSuccess === false, "use formulation item without owning must reject");
  if (had109 !== undefined) s.items["109"] = had109;
  r = call("CSUseFormulationItemReq", { ItemId: 101 });
  assert(first(r).IsSuccess === true && Number(s.items["101"]) === 1, "use formulation item");
  r = call("CSAlchimiaExecReq", { FormulationGroupId: 101, Count: 2 });
  assert(first(r).FormulationGroupId === 101, "alchimia exec");
  r = call("CSStartAlchimiaReq", { FormulationGroupId: 101, Count: 2, LineType: 1 });
  assert(Number(first(r).Data.Count) === 2, "alchimia start line");
  // 负向：加速扣灵玉失败时不得硬减 60s
  const savedAlch2 = s.items["2"];
  s.items["2"] = 0;
  const endMsBeforeFailSpeed = Number(s.alchimia.lines["1"].endMs);
  r = call("CSAlchimiaSpeedUpReq", { Lingyu: true, LineType: 1 });
  assert(Number(s.alchimia.lines["1"].endMs) === endMsBeforeFailSpeed, "alchimia speedup without lingyu must not reduce endMs");
  s.items["2"] = savedAlch2;
  r = call("CSAlchimiaSpeedUpReq", { Lingyu: true, LineType: 1 });
  assert(Number(s.alchimia.lines["1"].endMs) <= Date.now(), "alchimia speedup paid clears timer");
  r = call("CSRecieveAlchimiaRewardReq", { LineType: 1 });
  assert(first(r).TotalCount === 2, "alchimia receive");
  // 负向：未到期不可领取，可取消
  r = call("CSStartAlchimiaReq", { FormulationGroupId: 101, Count: 1, LineType: 1 });
  r = call("CSRecieveAlchimiaRewardReq", { LineType: 1 });
  assert(Number(first(r).TotalCount) === 0 && (first(r).Rewards || []).length === 0, "alchimia early receive must reject");
  r = call("CSCancelAlchimiaReq", { LineType: 1 });
  assert(first(r).LineType === 1, "alchimia cancel");
  // CSFixAlchimiaReq：未到期拒绝，补齐推送 SCItemListResp
  r = call("CSStartAlchimiaReq", { FormulationGroupId: 101, Count: 1, LineType: 1 });
  r = call("CSFixAlchimiaReq", {});
  assert(Number(first(r).resp.FailTimes) === 1 && (first(r).resp.Rewards || []).length === 0 && s.alchimia.lines["1"], "alchimia fix before end must reject");
  s.alchimia.lines["1"].endMs = Date.now() - 1000;
  r = call("CSFixAlchimiaReq", {});
  assert(Number(first(r).resp.FormulationGroupId) === 101 && Number(first(r).resp.FailTimes) === 0 && !s.alchimia.lines["1"], "alchimia fix");
  assert(find(r, "SCItemListResp"), "alchimia fix must push SCItemListResp");
  r = call("CSSetAutoAlchRecoverPill", { IsOpen: true });
  r = call("CSNewbieFormulationGroupUnlockReq", { FormulationGroupId: 101 });
  log("丹房/炼丹整条链路");

  // ================= 渡劫 =================
  // 负向：境界不足（<14）不可开启 DuJieId=2；失败路径不得下发会触发客户端弹窗的 SCQuerySingleBuildingDuJieResp
  const savedRealmForDujie = s.player.realm;
  s.player.realm = 10;
  s.dujie = { active: null, completedIds: [], claimedRewardIds: {}, cooldownEnd: 0 };
  r = call("CSDuJieWorldStartReq", { DuJieId: 2 });
  assert(!s.dujie.active, "dujie start must reject when realm/building < requirement");
  assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie start failure must not push SCQuerySingleBuildingDuJieResp");
  assert(!!find(r, "SCQueryBuildingDuJieReward"), "dujie start failure must push SCQueryBuildingDuJieReward state");
  // 负向：未开启直接 Finished 不可完成
  r = call("CSDuJieFinishedReq", { DuJieType: 1 });
  assert(Number(s.dujie.duJieStatus) === 0, "dujie finish without start must reject");
  assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie finish reject must not push SCQuerySingleBuildingDuJieResp");
  s.player.realm = 14;
  r = call("CSDuJieWorldStartReq", { DuJieId: 2 });
  assert(Number(first(r).DuJieId) === 2 && s.dujie.active && Number(s.dujie.active.duJieId) === 2, "dujie start");
  assert(Number(s.dujie.duJieStatus) === 2, "dujie start must set duJieStatus=InDuJie(2)");
  assert(!!find(r, "SCQueryBuildingDuJieReward") && Number(find(r, "SCQueryBuildingDuJieReward").obj.DuJieStatus) === 2, "dujie start must push InDuJie state");
  assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie start success must not push SCQuerySingleBuildingDuJieResp");
  r = call("CSQuerySelfBuildingDuJieReq", {});
  assert(first(r).SelfInfo.DuJieRoleInfo.RoleId > 0, "dujie self info");
  assert(Number(first(r).SelfInfo.DuJieRoleInfo.JuLingZhenLevel) === 14, "dujie self info must use active row dujie_time=14");
  assert(Number(first(r).SelfInfo.DuJieRoleType) === 1, "dujie self info role type should default to 1");
  assert(String(first(r).SelfInfo.BuildingDuJieCode).indexOf("DJ") === 0 && first(r).SelfInfo.BuildingDuJieCode.indexOf("-2") > 0, "dujie self info must carry real active code");
  r = call("CSHelpBuidlingDuJieReq", { DuJieRole: 555, Code: "ABC", DuJieRoleMainCityLv: 5 });
  assert(first(r).TargetRoleDuJieInfo.BuildingDuJieCode === "ABC", "dujie help");
  assert(Number(first(r).TargetRoleDuJieInfo.DuJieRoleInfo.JuLingZhenLevel) === 5, "dujie help target JuLingZhenLevel must come from DuJieRoleMainCityLv");
  r = call("CSGuildBuildingDuJieListReq", {});
  assert(first(r).Infos.length === 1, "dujie guild list should include active dujie");
  // 负向：CD 未结束不可完成
  r = call("CSDuJieFinishedReq", { DuJieType: 1 });
  assert(Number(s.dujie.duJieStatus) === 2 && !s.dujie.active.finished, "dujie finish before endAt must reject");
  const item70BeforeFinish = Number(s.items["70"]) || 0;
  s.dujie.active.endAt = Date.now() - 1000;
  r = call("CSDuJieFinishedReq", { DuJieType: 1 });
  assert(Number(s.dujie.duJieStatus) === 3 && s.dujie.completedIds.indexOf(2) >= 0, "dujie finished with DuJieSuccess(3)");
  assert(!!find(r, "SCDuJieFinishedResp") && !!find(r, "SCQueryBuildingDuJieReward") && Number(find(r, "SCQueryBuildingDuJieReward").obj.DuJieStatus) === 3, "dujie finished must push DuJieSuccess(3) state");
  assert(!s.dujie.claimedRewardIds["2"] && (Number(s.items["70"]) || 0) === item70BeforeFinish, "dujie finish must not grant reward before claim");
  // 负向：重复完成/重复开启刷奖励拒绝
  const histLenAfterFinish = (s.dujie.history || []).length;
  r = call("CSDuJieFinishedReq", { DuJieType: 1 });
  assert((s.dujie.history || []).length === histLenAfterFinish, "dujie repeat finish must reject");
  r = call("CSDuJieWorldStartReq", { DuJieId: 2 });
  assert(Number(s.dujie.active.duJieId) === 2 && s.dujie.active.finished === true, "dujie repeat start after completion must reject");
  assert(!find(r, "SCQuerySingleBuildingDuJieResp"), "dujie repeat start failure must not push SCQuerySingleBuildingDuJieResp");
  // 领奖：DuJieSuccess(3) -> DuJieRewardRecieved(4)，发奖一次并推状态同步帧
  const item70BeforeClaim = Number(s.items["70"]) || 0;
  r = call("CSGetBuildingDuJieReward", {});
  assert((first(r).Rewards || []).length > 0 && sumItems(first(r).Rewards, 70) === 10, "dujie reward granted once on claim");
  assert(Number(s.dujie.duJieStatus) === 4 && s.dujie.claimedRewardIds["2"] === true, "dujie claim moves status to DuJieRewardRecieved(4)");
  assert(!!find(r, "SCQueryBuildingDuJieReward") && Number(find(r, "SCQueryBuildingDuJieReward").obj.DuJieStatus) === 4, "dujie claim must push reward state 4");
  assert((Number(s.items["70"]) || 0) === item70BeforeClaim + 10, "dujie claim adds reward item");
  r = call("CSGetBuildingDuJieReward", {});
  assert((first(r).Rewards || []).length === 0 && Number(s.dujie.duJieStatus) === 4, "dujie reward duplicate claim must dedupe");
  r = call("CSGuildBuildingDuJieListReq", {});
  assert(first(r).Infos.length === 0, "dujie guild list should exclude finished dujie");
  // 无 active 渡劫时 selfInfo 不伪造分享码，类型回落到 1
  s.dujie.active = null;
  r = call("CSQuerySelfBuildingDuJieReq", {});
  assert(first(r).SelfInfo.BuildingDuJieCode === "" && Number(first(r).SelfInfo.DuJieRoleType) === 1 && first(r).SelfInfo.DuJieRoleInfo.RoleId > 0, "dujie self info without active must not fake code and must default role type 1");
  // 旧存档枚举懒迁移（仅当存在 active 时；status=0/active=null 保持不动）
  s.dujie = {
    rewardCntUsed: 0, duJieStatus: 1, helpers: [], helped: {},
    active: { duJieId: 2, code: "DJOLD-1", startAt: Date.now(), endAt: Date.now() + 10000, duJieType: 1, finished: false },
    startTime: Date.now(), history: [], completedIds: [], claimedRewardIds: {}, cooldownEnd: 0
  };
  r = call("CSQuerySelfBuildingDuJieReq", {});
  assert(Number(s.dujie.duJieStatus) === 2, "legacy active unfinished status=1 should migrate to InDuJie(2)");
  s.dujie = {
    rewardCntUsed: 1, duJieStatus: 2, helpers: [], helped: {},
    active: { duJieId: 2, code: "DJOLD-2", startAt: Date.now() - 100000, endAt: Date.now() - 5000, duJieType: 1, finished: true },
    startTime: Date.now() - 100000, history: [], completedIds: [2], claimedRewardIds: { "2": true }, cooldownEnd: 0
  };
  r = call("CSQuerySelfBuildingDuJieReq", {});
  assert(Number(s.dujie.duJieStatus) === 4, "legacy finished claimed status=2 should migrate to DuJieRewardRecieved(4)");
  s.dujie = {
    rewardCntUsed: 0, duJieStatus: 2, helpers: [], helped: {},
    active: { duJieId: 2, code: "DJOLD-3", startAt: Date.now() - 100000, endAt: Date.now() - 5000, duJieType: 1, finished: true },
    startTime: Date.now() - 100000, history: [], completedIds: [2], claimedRewardIds: {}, cooldownEnd: 0
  };
  r = call("CSQuerySelfBuildingDuJieReq", {});
  assert(Number(s.dujie.duJieStatus) === 3, "legacy finished unclaimed status=2 should migrate to DuJieSuccess(3)");
  s.dujie = { rewardCntUsed: 0, duJieStatus: 0, helpers: [], helped: {}, active: null, startTime: 0, history: [] };
  r = call("CSQuerySelfBuildingDuJieReq", {});
  assert(Number(s.dujie.duJieStatus) === 0, "legacy/test2566 status=0 active=null must stay unchanged");
  s.player.realm = savedRealmForDujie;
  log("渡劫起劫/求助/完成/领奖");

  // ================= 编队 / 战斗队列 =================
  r = call("CSBattleFormationQuery", { BattleFormationType: 1 });
  assert(find(r, "SCBattleFormation").obj.Formation.BattleFormationType === 1, "formation query");
  r = call("CSBattleFormationMovePos", { BattleFormationType: 1, ToPos: { 1: 3 } });
  r = call("CSBattleFormationMoveFbPos", { BattleFormationType: 1, SkinId: 1 });
  r = call("CSBattleFormationMoveAfPos", { BattleFormationType: 1, ToPos: { 1: 1 } });
  r = call("CSBattleFormationSlgQuery1", { BattleFormationTypies: [1, 2], BattleFieldType: 1 });
  assert(first(r).Formations.length === 2, "slg query1");
  r = call("CSBattleFormationSlgQueryDefence", { BattleFieldType: 1 });
  assert(first(r).DefenseOrder.length === 5, "slg defence query");
  r = call("CSBattleFormationSlgChangeDefence", { DefenseOrder: [1, 2, 3, 4, 5], IsInDefense: { 1: true }, BattleFieldType: 1 });
  r = call("CSBattleFormationSetJoinOfflineReq", { IsForbidOffline: { 1: true }, DisableAutoJoinNormalRallyNpc: true });
  r = call("CSBattleFormationSlgMovePos", { BattleFormationType: 1, ToPos: { 1: 2 }, BattleFieldType: 1 });
  r = call("CSBattleFormationSlgMoveFbPos", { BattleFormationType: 1, SkinId: 2, BattleFieldType: 1 });
  r = call("CSBattleFormationSlgMoveAfPos", { BattleFormationType: 1, ToPos: { 1: 1 }, BattleFieldType: 1 });
  r = call("CSBattleFormationSlgMovePosMulti", { CSBattleFormationSlgMovePos: [{ BattleFormationType: 1, ToPos: { 1: 2 }, BattleFieldType: 1 }] });
  r = call("CSBattleFormationSlgMoveFbPosMulti", { Reqs: [{ BattleFormationType: 1, SkinId: 1, BattleFieldType: 1 }] });
  r = call("CSBattleFormationSlgMoveAfPosMulti", { CSBattleFormationSlgMoveAfPos: [{ BattleFormationType: 1, ToPos: { 1: 1 }, BattleFieldType: 1 }] });
  r = call("CSSyncBattleFormationReq", { FromBattleFormation: 1, ToBattleFormation: 2 });
  assert(first(r).Formations.length === 5, "sync formation");

  r = call("CSFightQueueQueryReq", { RoleId: s.player.roleId });
  r = call("CSFightQueueRoleInfoReq", { RoleId: s.player.roleId });
  assert(first(r).EditorInfos.length === 1, "fight queue role info");
  r = call("CSSetFightQueueEditorReq", { FairyIds: [81000], SutraIds: [821001], Soldiers: {} });
  r = call("CSFightQueueGoToBattleReq", { RoleId: s.player.roleId, QueueId: 1, FairyIds: [81000], SutraIds: [821001], TargetX: 10, TargetY: 10, ArmyType: 1 });
  assert(first(r).RoleInfo.QueueId === 1, "fight queue go battle");
  r = call("CSFightQueueQueryReq", { RoleId: s.player.roleId, QueueIds: [1] });
  assert(first(r).QueueInfos.length === 1, "fight queue query by id");
  r = call("CSFightQueueAddSutraIdsReq", { RoleId: s.player.roleId, QueueId: 1, SutraIds: [821001] });
  assert(first(r).RoleInfo.QueueId === 1, "fight queue add sutra");
  r = call("CSFightQueueRecalculateCombatReq", { RoleId: s.player.roleId, QueueId: 1, FairyIds: [81000], Soldiers: {} });
  assert(first(r).RoleInfo.QueueId === 1, "fight queue recalc");
  r = call("CSFightQueueSpeedUpReq", { QueueId: 1, UseItemId: 14 });
  r = call("CSFightQueueRecallReq", { QueueId: 1, UseItemId: 14 });
  r = call("CSFightQueueGMStartReq", { RoleId: s.player.roleId, QueueId: 2, SlgMosnsterId: 1, PosX: 5, PosY: 5, ReqIndex: 1 });
  assert(first(r).ReqIndex === 1, "fight queue gm start");
  r = call("CSFightQueueGMGoToBattleReq", { RoleId: s.player.roleId, QueueId: 2, FairyIds: [81000], SutraIds: [], ReqIndex: 2 });
  assert(first(r).ReqIndex === 2, "fight queue gm go battle");

  r = call("CSBattlePVPStartReq", { RoleId: s.player.roleId, BattleTypeId: 1, EnemyId: 12345, ReqIndex: 1, Query: true });
  assert(first(r).BattleV2.Attacker.RoleID > 0, "pvp start");
  r = call("CSBattleStageSimulateBattleReq", { RoleId: s.player.roleId, BattleStageId: 1001, BattleTypeId: 1, ReqIndex: 1 });
  assert(first(r).resp.Details.FightTime > 0, "simulate battle details");

  // 讨伐/主线结算：FightDetailsStructV2（MVP/输出/承伤/战报/重打/失败/模拟战）
  const origBattle = s.battle ? JSON.parse(JSON.stringify(s.battle)) : null;
  s.battle = { open: true, stage: 1001, pass: 0 };
  r = call("CSBattleStageStartReq", { BattleStageId: 1001, BattleTypeId: 1, ReqIndex: 2, Query: false });
  const stFrame = find(r, "SCBattleStartResp");
  assert(stFrame, "battle start mapping");
  const bf0 = ((stFrame.obj.BattleV2.Attacker.BattleFairyList || [])[0] || {}).Fairy || {};
  assert(typeof bf0.CurrentSkinId === "number" && bf0.CurrentSkinId >= 0, "battle fairy CurrentSkinId numeric");
  assert(Number(stFrame.obj.BattleV2.Attacker.Sex) === 0 || Number(stFrame.obj.BattleV2.Attacker.Sex) === 1, "battle attacker sex normalized");
  const defMainLv = Number(stFrame.obj.BattleV2.Defender.MainCityLv);
  assert(defMainLv >= 1 && defMainLv <= 50, "battle defender MainCityLv must be within assist buff 1..50");
  assert((stFrame.obj.BattleV2.Defender.BattleFairyList || []).length === 0, "PVE defender BattleFairyList must stay empty for battle sim");
  const winReportId = String(stFrame.obj.BattleV2.ReportUniqueId || "");
  r = call("CSFightCheckReq", { BattleType: 1, BattleId: 1001, IsPass: true, Result: 1, ReportUniqueId: winReportId });
  const fightFrame = find(r, "SCFightResultRespV2");
  const passFrame = find(r, "SCBattleStagePassResp");
  assert(fightFrame && passFrame, "fight check win frames");
  assert(passFrame.obj.BattleStageInfo && passFrame.obj.BattleStageInfo.PassedIds && Object.keys(passFrame.obj.BattleStageInfo.PassedIds).length === 0, "manual pass 1-1 keeps PassedIds empty");
  assert(s.battle.passedRewarded && s.battle.passedRewarded["1:1001"] === true, "manual pass 1-1 sets passedRewarded");
  r = call("CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  assert((first(r).PassedStageIds.BattleStageId || []).length === 0 && (first(r).Rewards || []).length === 0 && Object.keys(first(r).BattleStageInfo.PassedIds || {}).length === 0, "hook settlement after manual pass returns empty and does not double-grant");
  assert(Number(fightFrame.obj.Battle.Defender.MainCityLv) >= 1 && Number(fightFrame.obj.Battle.Defender.MainCityLv) <= 50, "fight result defender MainCityLv must be valid");
  assert(Number(passFrame.obj.BattleResult) === 1 && Number(passFrame.obj.BattleTypeId) === 1, "fight check win result/type");
  function assertSettlementDetails(det, label) {
    assert(det && det.Attacker && det.Defender, label + " attacker/defender missing");
    assert(Number(det.FightTime) > 0, label + " FightTime must be >0");
    ["Attacker", "Defender"].forEach(function (side) {
      const pd = det[side];
      assert(Array.isArray(pd.FairysDetail) && pd.FairysDetail.length >= 1, label + " " + side + " FairysDetail empty");
      assert(Array.isArray(pd.FaBaosDetail) && Array.isArray(pd.SutraDetail), label + " " + side + " extra detail arrays missing");
      assert(Number(pd.totalDamage) > 0, label + " " + side + " totalDamage must be >0");
      const seen = new Set();
      pd.FairysDetail.forEach(function (fd) {
        assert(Number(fd.Id) > 0, label + " " + side + " fighter Id invalid");
        assert(Number(fd.FighterId) > 0 && !seen.has(Number(fd.FighterId)), label + " " + side + " FighterId must be unique non-zero");
        seen.add(Number(fd.FighterId));
        assert(Number(fd.SkinId) === 0 || Number(fd.SkinId) > 0, label + " " + side + " SkinId numeric");
        assert(Number(fd.Details && fd.Details["8"]) > 0, label + " " + side + " Details[8] damage must be >0");
        assert(Number(fd.Details && fd.Details["21000"]) > 0, label + " " + side + " Details[21000] hurt must be >0");
      });
    });
  }
  assertSettlementDetails(fightFrame.obj.Details, "win SCFightResultRespV2");
  assertSettlementDetails(passFrame.obj.BattleDetailsV2, "win SCBattleStagePassResp");
  const atkBattleFairies = stFrame.obj.BattleV2.Attacker.BattleFairyList || [];
  assert(passFrame.obj.BattleDetailsV2.Attacker.FairysDetail.length === atkBattleFairies.length, "FairysDetail covers all attacker fairies");
  atkBattleFairies.forEach(function (entry, idx) {
    const fd = passFrame.obj.BattleDetailsV2.Attacker.FairysDetail[idx];
    assert(Number(fd.Id) === Number(entry.Fairy.CfgId) && Number(fd.PosIndex) === Number(entry.PosId), "FairysDetail Id/PosIndex align with BattleFairyList");
  });
  r = call("CSGetBattleRecordReq", { RoleId: s.player.roleId, RecordId: winReportId });
  const recData = first(r).RecordData;
  assert(recData && recData.length > 0, "fight check battle record bytes missing");
  const recDecoded = proto.decodeMessage("SCFightResultRespV2", recData);
  assert(recDecoded.Details && recDecoded.Details.Attacker && recDecoded.Details.Attacker.FairysDetail.length === atkBattleFairies.length, "fight check battle record proto decodes with Details");
  // 重打已通关卡：不发奖但仍应胜利且带 Details
  r = call("CSBattleStageStartReq", { BattleStageId: 1001, BattleTypeId: 1, ReqIndex: 3, Query: false });
  const replayReport = String(first(r).BattleV2.ReportUniqueId || "");
  r = call("CSFightCheckReq", { BattleType: 1, BattleId: 1001, IsPass: true, Result: 1, ReportUniqueId: replayReport });
  const replayPass = find(r, "SCBattleStagePassResp");
  assert(replayPass && Number(replayPass.obj.BattleResult) === 1 && (replayPass.obj.RewardItems || []).length === 0, "replay cleared stage stays Win without rewards");
  assertSettlementDetails(replayPass.obj.BattleDetailsV2, "replay SCBattleStagePassResp");
  // 旧 CSBattleStagePassReq：重打已通关卡不得误报失败，且补齐字段
  r = call("CSBattleStagePassReq", { PassBattleStageId: 1001 });
  const legacyPass = find(r, "SCBattleStagePassResp");
  assert(legacyPass && Number(legacyPass.obj.BattleResult) === 1, "CSBattleStagePassReq replay must report Win");
  assert(legacyPass.obj.BattleTypeId !== undefined && legacyPass.obj.BattleDetailsV2 && legacyPass.obj.BattleReportUrl !== undefined, "CSBattleStagePassReq missing fields");
  // 失败结算：两侧 Details 仍非空
  s.battle = { open: true, stage: 1002, pass: 1001 };
  r = call("CSBattleStageStartReq", { BattleStageId: 1002, BattleTypeId: 1, ReqIndex: 4, Query: false });
  const loseReport = String(first(r).BattleV2.ReportUniqueId || "");
  r = call("CSFightCheckReq", { BattleType: 1, BattleId: 1002, IsPass: false, Result: 2, ReportUniqueId: loseReport });
  const loseFight = find(r, "SCFightResultRespV2");
  const losePass = find(r, "SCBattleStagePassResp");
  assert(loseFight && Number(loseFight.obj.WinTeamId) === 2 && losePass && Number(losePass.obj.BattleResult) === 2, "lose settlement result mismatch");
  assertSettlementDetails(loseFight.obj.Details, "lose SCFightResultRespV2");
  assertSettlementDetails(losePass.obj.BattleDetailsV2, "lose SCBattleStagePassResp");
  // 模拟战 Details 复用同一构建器
  if (origBattle) s.battle = origBattle; else s.battle = { open: true, stage: 1001, pass: 0 };
  r = call("CSBattleStageSimulateBattleReq", { RoleId: s.player.roleId, BattleStageId: 1001, BattleTypeId: 1, ReqIndex: 1 });
  assertSettlementDetails(first(r).resp.Details, "simulate battle details");
  // 托管后台战斗：战败不推进，胜利推进并写入 hookPassedIds/PassedIds
  s.battle = { open: true, stage: 1001, pass: 0, lastOfflineUpdate: 0, offlineList: [], hookPassedIds: {}, hookStartTime: {} };
  r = call("CSBattleStageBattleBackgroundReq", { RoleId: s.player.roleId, BattleTypeId: 1, BattleStageId: 1001, ReqIndex: 1 });
  const bgDefeat = first(r);
  assert(bgDefeat.ErrorCode === 0 && bgDefeat.resp && Number(bgDefeat.resp.WinTeamId) === 2, "background battle defeat returns WinTeamId=2");
  assert(Number(bgDefeat.BattleStageInfo.PassBattleStageId) === 0 && Object.keys(bgDefeat.BattleStageInfo.PassedIds || {}).length === 0, "background battle defeat does not advance or queue PassedIds");
  // 提升战力使后台战斗胜利
  const savedFairies = JSON.parse(JSON.stringify(s.fairies || []));
  s.fairies = [0, 1, 2, 3, 4].map(function () { return { cfgId: 81000, level: 33, star: 10, starStage: 10, realm: 33, honorLvl: 10, talentUsedTokens: 5000 }; });
  r = call("CSBattleStageBattleBackgroundReq", { RoleId: s.player.roleId, BattleTypeId: 1, BattleStageId: 1001, ReqIndex: 2 });
  const bgWin = first(r);
  assert(bgWin.ErrorCode === 0 && bgWin.resp && Number(bgWin.resp.WinTeamId) === 1, "background battle win returns WinTeamId=1");
  assert(Number(bgWin.BattleStageInfo.CurBattleStageId) === 1002 && Number(bgWin.BattleStageInfo.PassBattleStageId) === 1001, "background battle win advances 1001 -> 1002");
  assert((bgWin.BattleStageInfo.PassedIds["1"] || bgWin.BattleStageInfo.PassedIds[1] || {}).BattleStageId.indexOf(1001) >= 0, "background battle win records PassedIds[1]");
  s.fairies = savedFairies;
  log("讨伐结算 Details（胜/负/MVP字段/重打/战报/模拟战/托管后台战斗）");
  s.battle.pass = 1010;
  s.battle.hookPassedIds = { "1": [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010] };
  s.battle.hookStartTime = { "1": Date.now() - 15000 };
  r = call("CSGetBattleStageChapterRewardReq", { ChapterId: 1 });
  assert(first(r).Rewards.length > 0, "chapter reward");
  r = call("CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  const passedClaim = first(r);
  assert(passedClaim.PassedStageIds.BattleStageId.length >= 10, "passed battle reward");
  assert(passedClaim.Rewards.length > 0 && passedClaim.TotalFightTime > 0, "passed battle reward grants items and TotalFightTime");
  assert(Object.keys(passedClaim.BattleStageInfo.PassedIds || {}).length === 0, "passed battle claim clears PassedIds in response");
  r = call("CSBattleStageGetPassedBattleRewardReq", { BattleTypeId: 1 });
  assert((first(r).PassedStageIds.BattleStageId || []).length === 0 && (first(r).Rewards || []).length === 0 && first(r).TotalFightTime === 0, "second passed battle claim is empty");
  log("布阵/战斗队列/PVP/模拟战/章节与通关奖励");

  // ================= 装备 / 法宝 / 至宝 =================
  const gUid = s.gears[0].uid;
  // ---- 仙友装备 0 基等级与配置驱动强化 ----
  const starterGear = s.gears.find(function (g) { return g.uid === gUid; });
  assert(starterGear && Number(starterGear.level) === 0, "starter gear level should start at 0");
  const before201 = { i71: Number(s.items["71"]) || 0, i6: Number(s.items["6"]) || 0 };
  r = call("CSFairyGearEnhReq", { GearUid: gUid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 0, "700201 (group 201 maxLevel=0) must not be enhanceable");
  assert((Number(s.items["71"]) || 0) === before201.i71 && (Number(s.items["6"]) || 0) === before201.i6, "700201 enhance must not consume items");
  // 负向：700201 无强化组，CSGearEnhanceReq 不得免材料强化
  r = call("CSGearEnhanceReq", { GearUid: gUid, Materials: [], Items: { 3: 10 } });
  assert(Number(first(r).Gear.ForgeLevel) === 0, "700201 CSGearEnhanceReq must reject");
  // 新增 700501 装备验证强化/锻造/重铸配置材料扣费与不足拒绝
  const old71 = Number(s.items["71"]); const old6 = Number(s.items["6"]); const old63 = Number(s.items["63"]); const old2 = Number(s.items["2"]);
  s.gears.push({ uid: 9001, cfgId: 700501, level: 0, star: 0, stage: 0, fairyCfgId: 0 });
  const gear501 = s.gears.find(function (g) { return g.uid === 9001; });
  s.items["71"] = 100; s.items["6"] = 100;
  r = call("CSGearEnhanceReq", { GearUid: 9001, Materials: [], Items: {} });
  assert(Number(first(r).Gear.ForgeLevel) === 0 && Number(s.items["71"]) === 100 && Number(s.items["6"]) === 100, "gear enhance insufficient must reject without consume");
  s.items["71"] = 50000; s.items["6"] = 30000000;
  r = call("CSGearEnhanceReq", { GearUid: 9001, Materials: [], Items: {} });
  assert(Number(first(r).Gear.ForgeLevel) === 1 && Number(s.items["71"]) === 50000 - 1500 && Number(s.items["6"]) === 30000000 - 225000, "gear enhance 700501 0->1 consume configured materials");
  s.items["63"] = 149;
  r = call("CSGearForgeReq", { GearUid: 9001, Materials: [] });
  assert(Number(gear501.stage) === 0 && Number(s.items["63"]) === 149, "gear forge insufficient 63 must reject");
  s.items["63"] = 500;
  r = call("CSGearForgeReq", { GearUid: 9001, Materials: [] });
  assert(Number(gear501.stage) === 1 && Number(s.items["63"]) === 350 && Number(s.items["71"]) === 50000 - 1500 - 12500, "gear forge 700501 consumes configured materials");
  r = call("CSGearLockReq", { GearUid: 9001, Lock: true });
  s.items["2"] = 150;
  r = call("CSGearReforgeReq", { GearUid: 9001, Enhance: true, Forge: true });
  assert(Number(first(r).Gear.ForgeLevel) === 1 && Number(gear501.stage) === 1 && Number(s.items["2"]) === 150, "gear reforge insufficient merged 2x200 must reject");
  s.items["2"] = old2;
  r = call("CSGearReforgeReq", { GearUid: 9001, Enhance: true, Forge: true });
  assert(Number(first(r).Gear.ForgeLevel) === 0 && Number(gear501.stage) === 0 && Number(s.items["2"]) === old2 - 200, "gear reforge should reset to 0 and consume 2x200");
  s.items["71"] = old71; s.items["6"] = old6; s.items["63"] = old63;

  // 打造 700301（enhanceGroup=301）后验证 0→1→2→3 配置扣费、上限 15 与属性行。
  const beforeCraftCount = (s.gears || []).length;
  const before65 = Number(s.items["65"]) || 0;
  r = call("CSFairyGearCraftReq", { CfgId: 700301 });
  const craftList = find(r, "SCFairyGearListResp");
  assert(craftList && craftList.obj.Gears.length === beforeCraftCount + 1, "craft 700301 failed");
  assert((Number(s.items["65"]) || 0) === before65 - 40, "craft 700301 should consume 65x40");
  const crafted = s.gears[s.gears.length - 1];
  assert(Number(crafted.cfgId) === 700301 && Number(crafted.level) === 0, "crafted 700301 must start at level 0");
  assert(Number((craftList.obj.Gears.find(function (g) { return Number(g.Uid) === Number(crafted.uid); }) || {}).Level) === 0, "crafted gear response Level must be 0");
  s.items["71"] = 5000;
  s.items["6"] = 20000;
  const before3Enh = Number(s.items["3"]) || 0;
  const spent71Before = Number((s.counters.itemSpent || {})["71"]) || 0;
  const spent6Before = Number((s.counters.itemSpent || {})["6"]) || 0;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 1, "700301 enhance should go 0 -> 1");
  assert(Number(s.items["71"]) === 4950 && Number(s.items["6"]) === 18750, "700301 enhance 0->1 cost should be 71x50 + 6x1250, items=" + s.items["71"] + "/" + s.items["6"]);
  assert(Number(s.items["3"]) === before3Enh, "700301 enhance must not consume item 3");
  assert((Number((s.counters.itemSpent || {})["71"]) || 0) === spent71Before + 50 && (Number((s.counters.itemSpent || {})["6"]) || 0) === spent6Before + 1250, "700301 enhance itemSpent counters mismatch");
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 2 && Number(s.items["71"]) === 4900 && Number(s.items["6"]) === 17500, "700301 enhance 1->2 cost should be 71x50 + 6x1250");
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 3 && Number(s.items["71"]) === 4850 && Number(s.items["6"]) === 16250, "700301 enhance 2->3 cost should be row2 71x50 + 6x1250");
  const enhAt3 = first(r).Gear;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 4 && Number(s.items["71"]) === 4750 && Number(s.items["6"]) === 13750, "700301 enhance 3->4 cost should be row3 71x100 + 6x2500");
  s.items["71"] = 49;
  s.items["6"] = 10000;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 4 && Number(s.items["71"]) === 49 && Number(s.items["6"]) === 10000, "700301 enhance insufficient must not level or consume");
  crafted.level = 14;
  s.items["71"] = 1000;
  s.items["6"] = 10000;
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 5 });
  assert(Number(first(r).Gear.Level) === 15 && Number(s.items["71"]) === 850 && Number(s.items["6"]) === 6250, "700301 enhance 14->15 should consume row14 71x150 + 6x3750 and cap at 15");
  r = call("CSFairyGearEnhReq", { GearUid: crafted.uid, AddLv: 1 });
  assert(Number(first(r).Gear.Level) === 15 && Number(s.items["71"]) === 850 && Number(s.items["6"]) === 6250, "700301 at max level 15 must not consume or level");
  const enh301 = config.table("fairygear_tbfairygearenhance").filter(function (r2) { return Number(r2.groupid) === 301; });
  const row3c = enh301.find(function (r2) { return Number(r2.level) === 3; });
  const expProps3 = {};
  (row3c.attr || []).forEach(function (p) { expProps3[Number(p[0])] = Number(p[1]); });
  assert(enhAt3 && enhAt3.Attrs && Number(enhAt3.Attrs.Props["22002"]) === Number(expProps3["22002"]) && Number(enhAt3.Attrs.Props["23002"]) === Number(expProps3["23002"]), "gear level 3 attrs must read enhance row level=3: " + JSON.stringify(enhAt3 && enhAt3.Attrs));
  const before3Dis = Number(s.items["3"]) || 0;
  r = call("CSFairyGearDisassembleReq", { GearUid: [crafted.uid] });
  assert((Number(s.items["3"]) || 0) === before3Dis + Math.max(50, 15 * 30), "gear disassemble level15 should refund 450 lingshi");

  // ---- 百炼坊定时打造加速与领取（700501：create_time>0）----
  s.fairyGearCraft = null;
  s.items["63"] = 2000; s.items["6"] = 50000000; s.items["2"] = 100000;
  const gearsBeforeTimed = s.gears.length;
  const i63BeforeCraft = Number(s.items["63"]); const i6BeforeCraft = Number(s.items["6"]);
  r = call("CSFairyGearCraftReq", { CfgId: 700501 });
  const craftNtf = find(r, "SCFairyGearCraftNotify");
  assert(craftNtf && Number(craftNtf.obj.CraftInfo.CfgId) === 700501, "timed craft 700501 starts queue");
  assert(s.fairyGearCraft && Number(s.fairyGearCraft.cfgId) === 700501 && Number(s.fairyGearCraft.endTime) > Date.now(), "timed craft state saved");
  assert(Number(s.items["63"]) === i63BeforeCraft - 750 && Number(s.items["6"]) === i6BeforeCraft - 500000, "timed craft consumes configured 63x750 + 6x500000");
  const endBeforeDouble = Number(s.fairyGearCraft.endTime);
  r = call("CSFairyGearCraftReq", { CfgId: 700501 });
  assert(Number(s.fairyGearCraft.endTime) === endBeforeDouble, "second timed craft while busy must reject");
  r = call("CSFairyGearCraftGetReq", {});
  assert((first(r).Items || []).length === 0 && s.fairyGearCraft, "timed craft get before end must reject");
  const savedLyTimed = s.items["2"];
  s.items["2"] = 0;
  r = call("CSFairyGearCraftSpeedUpReq", { CostItems: [], Lingyu: true });
  assert(Number(s.fairyGearCraft.endTime) === endBeforeDouble, "timed craft speedup without lingyu must reject without changing endTime");
  s.items["2"] = savedLyTimed;
  r = call("CSFairyGearCraftSpeedUpReq", { CostItems: [], Lingyu: true });
  assert(Number(s.fairyGearCraft.endTime) <= Date.now() && Number(s.items["2"]) < savedLyTimed, "timed craft speedup finishes and consumes lingyu");
  r = call("CSFairyGearCraftGetReq", {});
  assert(find(r, "SCFairyGearCraftGetResp") && sumItems(first(r).Items, 700501) === 1, "timed craft get rewards 700501");
  assert(s.gears.length === gearsBeforeTimed + 1 && Number(s.gears[s.gears.length - 1].cfgId) === 700501 && !s.fairyGearCraft, "timed craft get adds gear and clears queue");
  r = call("CSFairyGearCraftGetReq", {});
  assert((first(r).Items || []).length === 0 && s.gears.length === gearsBeforeTimed + 1, "duplicate timed craft get must reject");

  // ---- 百炼坊材料转化（fairygear_tbfairygearmaterial 63..67）----
  s.items["63"] = 20; s.items["64"] = 20; s.items["65"] = 20; s.items["66"] = 20; s.items["67"] = 20;
  const before67Spent = Number((s.counters.itemSpent || {})["67"]) || 0;
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 4 });
  let matResp = find(r, "SCFairyMatAssembleResp");
  assert(matResp && matResp.obj.Items.length === 1 && Number(matResp.obj.Items[0].ItemId) === 66 && Number(matResp.obj.Items[0].ItemNum) === 1, "mat assemble 67x4 -> 66x1 items mismatch");
  assert(Number(s.items["67"]) === 16 && Number(s.items["66"]) === 21, "mat assemble 67x4 inventory mismatch");
  assert(find(r, "SCItemListResp"), "mat assemble must push SCItemListResp");
  assert(!find(r, "SCFairyQuery"), "mat assemble must not push SCFairyQuery");
  assert((Number((s.counters.itemSpent || {})["67"]) || 0) === before67Spent + 4, "mat assemble must track itemSpent 67");
  // 非 4 倍数向下取整：Num=6 只消耗 4 产 1。
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 6 });
  matResp = find(r, "SCFairyMatAssembleResp");
  assert(matResp.obj.Items.length === 1 && Number(matResp.obj.Items[0].ItemNum) === 1 && Number(s.items["67"]) === 12, "mat assemble Num=6 should floor to 4 consumed");
  // 数量不足 / 品质 5 不可合成，拒绝且不扣。
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 16 });
  assert(find(r, "SCFairyMatAssembleResp").obj.Items.length === 0 && Number(s.items["67"]) === 12, "mat assemble insufficient must reject");
  r = call("CSFairyMatAssembleReq", { CfgId: 63, Num: 4 });
  assert(find(r, "SCFairyMatAssembleResp").obj.Items.length === 0 && Number(s.items["63"]) === 20, "mat assemble quality 5 must reject");
  // 4:1 正向链 67->66->65->64->63。
  s.items["63"] = 20; s.items["64"] = 20; s.items["65"] = 20; s.items["66"] = 20; s.items["67"] = 20;
  r = call("CSFairyMatAssembleReq", { CfgId: 67, Num: 8 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 2 && Number(s.items["67"]) === 12 && Number(s.items["66"]) === 22, "chain 67x8 -> 66x2");
  r = call("CSFairyMatAssembleReq", { CfgId: 66, Num: 16 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 4 && Number(s.items["66"]) === 6 && Number(s.items["65"]) === 24, "chain 66x16 -> 65x4");
  r = call("CSFairyMatAssembleReq", { CfgId: 65, Num: 20 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 5 && Number(s.items["65"]) === 4 && Number(s.items["64"]) === 25, "chain 65x20 -> 64x5");
  r = call("CSFairyMatAssembleReq", { CfgId: 64, Num: 24 });
  assert(Number(find(r, "SCFairyMatAssembleResp").obj.Items[0].ItemNum) === 6 && Number(s.items["64"]) === 1 && Number(s.items["63"]) === 26, "chain 64x24 -> 63x6");
  // 反向 1:4 分解链 63->64->65->66->67。
  s.items["63"] = 2; s.items["64"] = 1; s.items["65"] = 1; s.items["66"] = 1; s.items["67"] = 0;
  r = call("CSFairyMatDisassembleReq", { CfgId: 63, Num: 1 });
  let disResp = find(r, "SCFairyMatDisassembleResp");
  assert(disResp && disResp.obj.Items.length === 1 && Number(disResp.obj.Items[0].ItemId) === 64 && Number(disResp.obj.Items[0].ItemNum) === 4, "mat disassemble 63x1 -> 64x4 items mismatch");
  assert(Number(s.items["63"]) === 1 && Number(s.items["64"]) === 5, "mat disassemble 63x1 inventory mismatch");
  assert(find(r, "SCItemListResp") && !find(r, "SCFairyQuery"), "mat disassemble must push item list only");
  r = call("CSFairyMatDisassembleReq", { CfgId: 64, Num: 1 });
  assert(Number(find(r, "SCFairyMatDisassembleResp").obj.Items[0].ItemNum) === 4 && Number(s.items["64"]) === 4 && Number(s.items["65"]) === 5, "chain disassemble 64x1 -> 65x4");
  r = call("CSFairyMatDisassembleReq", { CfgId: 65, Num: 1 });
  assert(Number(s.items["65"]) === 4 && Number(s.items["66"]) === 5, "chain disassemble 65x1 -> 66x4");
  r = call("CSFairyMatDisassembleReq", { CfgId: 66, Num: 1 });
  assert(Number(s.items["66"]) === 4 && Number(s.items["67"]) === 4, "chain disassemble 66x1 -> 67x4");
  r = call("CSFairyMatDisassembleReq", { CfgId: 67, Num: 1 });
  assert(find(r, "SCFairyMatDisassembleResp").obj.Items.length === 0 && Number(s.items["67"]) === 4, "mat disassemble quality 1 must reject");
  r = call("CSFairyMatDisassembleReq", { CfgId: 63, Num: 5 });
  assert(find(r, "SCFairyMatDisassembleResp").obj.Items.length === 0 && Number(s.items["63"]) === 1, "mat disassemble insufficient must reject");
  // 保留仙友碎片 fallback（传仙友 CfgId 时仍走原逻辑并推 SCFairyQuery）。
  const fbFairy = config.table("character_tbfairy").find(function (x) {
    return Number(x.id) > 0 && Number(x.debris_id) > 0 && Number(x.debris_num) > 0;
  });
  if (fbFairy) {
    s.items[String(fbFairy.debris_id)] = Math.max(Number(s.items[String(fbFairy.debris_id)]) || 0, Number(fbFairy.debris_num));
    r = call("CSFairyMatAssembleReq", { CfgId: Number(fbFairy.id), Num: 1 });
    assert(find(r, "SCFairyMatAssembleResp") && find(r, "SCFairyQuery"), "legacy fairy debris assemble fallback must stay intact");
  }

  // ---- 本命法宝登录/请求契约 ----
  r = call("CSFaBaoInfoReq", { RoleId: s.player.roleId });
  let fb = first(r);
  assert(Number(fb.FaBao.CfgId) === 100001 && Number(fb.FaBao.Schedule) === 0, "fabao info default cfg/schedule mismatch: " + JSON.stringify(fb.FaBao));
  assert(Array.isArray(fb.FaBaoDiamondList), "fabao info FaBaoDiamondList must be array");
  assert(Number(fb.Attrs.Props["21002"]) === 216 && Number(fb.Attrs.Props["22002"]) === 25 && Number(fb.Attrs.Props["23002"]) === 1, "fabao info attrs mismatch: " + JSON.stringify(fb.Attrs));
  assert(fb.AttrDetails && fb.AttrDetails["1"] && Number(fb.AttrDetails["1"].Props["21002"]) === 216, "fabao info AttrDetails[1] mismatch");
  assert(fb.AttrToFairyRate && Number(fb.AttrToFairyRate["21002"]) === 1000 && Number(fb.AttrToFairyRate["22002"]) === 1000 && Number(fb.AttrToFairyRate["23002"]) === 1000, "fabao AttrToFairyRate must be object map: " + JSON.stringify(fb.AttrToFairyRate));
  assert(Object.keys(fb.Skins || {}).length === 7 && fb.Skins["1"] && fb.Skins["1"].IsOwned === true && fb.Skins["2"] && fb.Skins["2"].IsOwned === false, "fabao skin ownership mismatch");
  r = call("CSFaBaoSwitchSkinReq", { SkinId: 2 });
  assert(Number(first(r).FaBao.SkinInUse) === 0, "fabao switch to unowned skin 2 must be rejected");
  r = call("CSFaBaoSwitchSkinReq", { SkinId: 1 });
  assert(Number(first(r).FaBao.SkinInUse) === 1, "fabao default skin 1 should be owned and switchable");
  let fbInfo = find(r, "SCFaBaoInfoResp");
  assert(fbInfo && fbInfo.obj.Skins["1"].IsOwned === true && fbInfo.obj.AttrDetails["1"] && fbInfo.obj.AttrToFairyRate["21002"] !== undefined, "fabao switch must push full SCFaBaoInfoResp");
  // 升级 100001 -> 100002 需 85x100；不足不升级不扣费。
  s.items["85"] = 99;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100001 && Number(s.items["85"]) === 99, "fabao upgrade must reject when 85 insufficient");
  s.items["85"] = 1000;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100002 && Number(s.items["85"]) === 900, "fabao upgrade 100001->100002 should consume 85x100");
  fbInfo = find(r, "SCFaBaoInfoResp");
  assert(fbInfo && Number(fbInfo.obj.Attrs.Props["21002"]) === 657 && fbInfo.obj.AttrDetails["1"] && Number(fbInfo.obj.AttrDetails["1"].Props["21002"]) === 657 && Number(fbInfo.obj.AttrToFairyRate["21002"]) === 1000, "fabao upgrade SCFaBaoInfoResp full fields mismatch");
  // 法宝满阶（100002 schedule=2）时主角突破应推进到下一 stage 首行（100003, schedule=0）并推 SCFaBaoInfoResp。
  s.fabao.cfgId = 100002;
  s.fabao.schedule = 2;
  s.player.realmExp = 1000000;
  const realmBeforeBreak = Number(s.player.realm);
  r = call("CSRoleRealmUpReq", {});
  assert(Number(s.player.realm) === realmBeforeBreak + 1, "role realm up for fabao breakthrough failed");
  const fbBreakInfo = find(r, "SCFaBaoInfoResp");
  assert(fbBreakInfo && Number(fbBreakInfo.obj.FaBao.CfgId) === 100003 && Number(fbBreakInfo.obj.FaBao.Schedule) === 0, "fabao breakthrough should advance 100002 -> 100003 schedule 0, got " + JSON.stringify(fbBreakInfo && fbBreakInfo.obj.FaBao));
  // 未满阶时普通境界突破不得推进法宝。
  s.fabao.cfgId = 100001;
  s.fabao.schedule = 0;
  s.player.realmExp = 1000000;
  const realmBeforeBreak2 = Number(s.player.realm);
  r = call("CSRoleRealmUpReq", {});
  assert(Number(s.player.realm) === realmBeforeBreak2 + 1 && Number(s.fabao.cfgId) === 100001 && Number(s.fabao.schedule) === 0, "fabao must not advance when current stage is not max");
  // stage_cost：100010 cost=85x100 + stage_cost=84x2；任一不足都不升级不扣费。
  s.fabao.cfgId = 100010;
  s.fabao.schedule = 5;
  s.items["85"] = 100;
  s.items["84"] = 1;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100010 && Number(s.items["85"]) === 100 && Number(s.items["84"]) === 1, "fabao upgrade must reject when stage_cost 84 insufficient");
  s.items["84"] = 2;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100011 && (Number(s.items["85"]) || 0) === 0 && (Number(s.items["84"]) || 0) === 0, "fabao upgrade 100010->100011 should consume cost+stage_cost");
  // 已满阶（100250 next_id=0）不再升级也不扣费。
  s.fabao.cfgId = 100250;
  s.fabao.schedule = 5;
  s.items["85"] = 100;
  r = call("CSFaBaoUpgradeReq", { RoleId: s.player.roleId });
  assert(Number(first(r).FaBao.CfgId) === 100250 && Number(s.items["85"]) === 100, "max fabao must not upgrade or consume");

  // ---- 旧存档一次性 0 基迁移（1 基 level4 -> 0 基 level3，属性行不变）----
  const oldKey = "u_" + (930000000 + Math.floor(Math.random() * 9000000)) + "_s_1";
  const oldPath = store.savePathFor(oldKey);
  fs.mkdirSync(path.dirname(oldPath), { recursive: true });
  const row201 = config.table("fairygear_tbfairygearenhance").find(function (r2) { return Number(r2.groupid) === 201 && Number(r2.level) === 0; });
  fs.writeFileSync(oldPath, JSON.stringify({
    version: 2,
    player: { userId: Number(oldKey.split("_")[1]), roleId: 10001, serverId: 1, name: "旧档迁移", realm: 1, level: 1 },
    items: {},
    gears: [
      { uid: 1, cfgId: 700301, level: 4, star: 0, stage: 0, fairyCfgId: 0 },
      { uid: 2, cfgId: 700201, level: 1, star: 0, stage: 0, fairyCfgId: 0 }
    ]
  }), "utf8");
  const oldState = store.loadSave(oldKey, { userId: Number(oldKey.split("_")[1]), serverId: 1, roleId: 10001, name: "旧档迁移" });
  assert(oldState.gearLevelZeroBased === true, "old save migration flag gearLevelZeroBased missing");
  assert(Number(oldState.gears[0].level) === 3 && Number(oldState.gears[1].level) === 0, "old save gear levels should migrate 4->3 and 1->0: " + JSON.stringify(oldState.gears.map(function (g) { return g.level; })));
  const migResps = store.runWithSave(oldKey, function () {
    return handlers.handle(ctx, { name: "CSFairyGearListReq", body: {} });
  });
  const migList = migResps.find(function (x) { return x.name === "SCFairyGearListResp"; });
  const migG301 = migList && migList.obj.Gears.find(function (g) { return Number(g.Uid) === 1; });
  const migG201 = migList && migList.obj.Gears.find(function (g) { return Number(g.Uid) === 2; });
  assert(migG301 && Number(migG301.Level) === 3 && Number(migG301.Attrs.Props["22002"]) === Number(expProps3["22002"]) && Number(migG301.Attrs.Props["23002"]) === Number(expProps3["23002"]), "migrated 700301 level3 attrs should remain row3: " + JSON.stringify(migG301));
  const exp201 = {};
  (row201.attr || []).forEach(function (p) { exp201[Number(p[0])] = Number(p[1]); });
  assert(migG201 && Number(migG201.Level) === 0 && Number(migG201.Attrs.Props["22002"]) === Number(exp201["22002"]) && Number(migG201.Attrs.Props["23002"]) === Number(exp201["23002"]), "migrated 700201 level0 should use row0 attrs: " + JSON.stringify(migG201));
  try { fs.unlinkSync(oldPath); } catch (e) {}

  // 法宝钻石升级/进阶/自动合成：必须校验并扣除配置材料，材料不足拒绝
  s.items["610001"] = 2;
  r = call("CSFaBaoDiamondUpgradeReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(s.fabao.diamonds.length === 0 && Number(s.items["610001"]) === 2, "diamond upgrade insufficient 610001 must reject");
  s.items["610001"] = 10;
  r = call("CSFaBaoDiamondUpgradeReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(s.fabao.diamonds.length === 1 && Number(s.fabao.diamonds[0].cfgId) === 610002 && Number(s.items["610001"]) === 7, "diamond upgrade consumes 610001x3");
  s.items["610002"] = 2;
  r = call("CSFaBaoDiamondPromoteReq", { DiamondType: 1, CostDiamonds: {} });
  assert(Number(s.fabao.diamonds[0].cfgId) === 610002 && Number(s.items["610002"]) === 2, "diamond promote insufficient 610002 must reject");
  s.items["610002"] = 10;
  r = call("CSFaBaoDiamondPromoteReq", { DiamondType: 1, CostDiamonds: {} });
  assert(Number(s.fabao.diamonds[0].cfgId) === 610003 && Number(s.items["610002"]) === 7, "diamond promote consumes 610002x3");
  r = call("CSFaBaoSelectedDiamondReq", { RoleId: s.player.roleId, CfgIds: [1] });
  r = call("CSFaBaoUnSelectedDiamondReq", { RoleId: s.player.roleId, CfgIds: [1] });
  s.items["610003"] = 0;
  r = call("CSFaBaoDiamondAutoComposeReq", { DiamondType: 1, PreviewDiamonds: {} });
  assert(Number(s.fabao.diamonds[0].cfgId) === 610003 && Number(s.fabao.diamonds[0].exp) === 0, "diamond auto compose without materials must not grant free exp");
  s.items["610003"] = 5;
  r = call("CSFaBaoDiamondAutoComposeReq", { DiamondType: 1, PreviewDiamonds: {} });
  assert(Number(s.fabao.diamonds[0].cfgId) === 610004 && Number(s.items["610003"]) === 2, "diamond auto compose consumes 610003x3");
  // 炼化皮肤：取消 || true 恒成功白送漏洞，默认皮肤/未开始/未到期均不可炼化成功
  r = call("CSFaBaoStartRefineSkinReq", { SkinId: 1 });
  r = call("CSFaBaoSpeedRefineSkinReq", { SkinId: 1, CostItems: [], Lingyu: true });
  r = call("CSFaBaoRefineSkinReq", { SkinId: 1 });
  assert(first(r).IsSucceed === false, "default owned skin 1 refine must not succeed for free");
  // 真实炼化皮肤 2：校验解锁境界、材料、加速扣费与到期领取
  s.fabao.cfgId = 100081;
  s.fabao.skins["2"] = { owned: false, refineEndTS: 0, refineTimes: 0, successRate: 0 };
  r = call("CSFaBaoSpeedRefineSkinReq", { SkinId: 2, CostItems: [], Lingyu: true });
  r = call("CSFaBaoRefineSkinReq", { SkinId: 2 });
  assert(first(r).IsSucceed === false && s.fabao.skins["2"].owned === false, "refine skin 2 unstarted must fail");
  const saved980004 = s.items["980004"];
  s.items["980004"] = 0;
  r = call("CSFaBaoStartRefineSkinReq", { SkinId: 2 });
  assert(Number(s.fabao.skins["2"].refineEndTS) === 0, "refine skin 2 without main material 980004 must reject");
  s.items["980004"] = saved980004;
  s.items["980001"] = 100; s.items["980002"] = 20; s.items["980003"] = 100;
  r = call("CSFaBaoStartRefineSkinReq", { SkinId: 2 });
  assert(Number(s.fabao.skins["2"].refineEndTS) > Date.now() && Number(s.items["980004"]) === saved980004 - 1, "refine skin 2 start consumes materials");
  assert(find(r, "SCItemListResp"), "refine skin 2 start must push SCItemListResp");
  r = call("CSFaBaoRefineSkinReq", { SkinId: 2 });
  assert(first(r).IsSucceed === false && s.fabao.skins["2"].owned === false, "refine skin 2 before end must fail");
  const endTs2 = Number(s.fabao.skins["2"].refineEndTS);
  const savedLyRefine = s.items["2"];
  s.items["2"] = 0;
  r = call("CSFaBaoSpeedRefineSkinReq", { SkinId: 2, CostItems: [], Lingyu: true });
  assert(Number(s.fabao.skins["2"].refineEndTS) === endTs2, "speed refine skin without lingyu/items must not finish free");
  s.items["2"] = 100000;
  r = call("CSFaBaoSpeedRefineSkinReq", { SkinId: 2, CostItems: [], Lingyu: true });
  assert(Number(s.fabao.skins["2"].refineEndTS) <= Date.now() && Number(s.items["2"]) < 100000, "speed refine skin consumes lingyu and finishes timer");
  r = call("CSFaBaoRefineSkinReq", { SkinId: 2 });
  assert(first(r).IsSucceed === true && s.fabao.skins["2"].owned === true, "fabao refine skin 2 succeeds after finish");
  s.items["2"] = savedLyRefine;
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "玄天" });
  assert(first(r).SkinData.SkinNickName === "玄天", "fabao skin name");
  // 二次改名消耗 TbConstant.fabao_rename_cost（灵玉 2×200）；不足或超长拒绝且不改名不扣费。
  const lyBeforeRename2 = Number(s.items["2"]) || 0;
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "玄天剑" });
  assert(first(r).ErrCode === 0 && first(r).SkinData.SkinNickName === "玄天剑" && Number(first(r).SkinData.NameChangeCnt) === 2, "second fabao rename failed");
  assert(Number(s.items["2"]) === lyBeforeRename2 - 200, "second fabao rename should consume 2x200 lingyu, got " + s.items["2"] + " from " + lyBeforeRename2);
  s.items["2"] = 199;
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "玄天剑二" });
  assert(first(r).ErrCode !== 0 && first(r).SkinData.SkinNickName === "玄天剑" && Number(s.items["2"]) === 199, "rename insufficient lingyu must reject without change/charge");
  s.items["2"] = lyBeforeRename2 - 200;
  r = call("CSFaBaoChangeNameReq", { SkinId: 1, NickName: "七个字的法宝名" });
  assert(first(r).ErrCode !== 0 && first(r).SkinData.SkinNickName === "玄天剑", "rename over max length should reject");
  r = call("CSFaBaoSwitchSkinReq", { SkinId: 1 });
  assert(Number(first(r).FaBao.SkinInUse) === 1, "fabao switch skin");
  s.fabao.skins["2"].owned = false;
  s.fabao.cfgId = 100081;
  r = call("CSFaBaoStartRefineSkinReq", { SkinId: 2 });
  assert(Number(s.fabao.skins["2"].refineEndTS) > Date.now(), "cancel-test start refine skin 2");
  r = call("CSFaBaoCancelRefineSkinReq", { SkinId: 2 });
  assert(Number(s.fabao.skins["2"].refineEndTS) === 0 && s.fabao.skins["2"].owned === false, "cancel refine clears timer without granting skin");

  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  let zBase = first(r);
  assert(zBase.Lottery && Number(zBase.Lottery.CfgId) >= 1 && Number(zBase.Lottery.CfgId) <= 4, "zhibao base info returns legal lottery cfgId");
  assert(Number(s.zhibaoLottery.cfgId) === Number(zBase.Lottery.CfgId) && Number(s.zhibaoLottery.startTime) > 0, "zhibao lottery cfgId/startTime persisted");
  assert(Array.isArray(zBase.ZhiBaoList) && zBase.ZhiBaoList.some(function (z) { return Number(z.CfgId) === 1; }), "zhibao base info starter zhibao");
  // 至宝升级必须校验并扣 41x10
  const saved41Zb = s.items["41"];
  s.items["41"] = 0;
  r = call("CSZhiBaoUpgradeReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(Number(first(r).ZhiBao.Lvl) === 0, "zhibao upgrade insufficient must reject");
  s.items["41"] = 10000;
  r = call("CSZhiBaoUpgradeReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(Number(first(r).ZhiBao.Lvl) === 1 && Number(s.items["41"]) === 10000 - 10, "zhibao upgrade consumes 41x10");
  s.items["41"] = saved41Zb;
  // 负向：不存在/未拥有的至宝不得自动创建或使用
  r = call("CSZhiBaoUseReq", { RoleId: s.player.roleId, CfgId: 999, GiftId: 1 });
  assert((first(r).Items || []).length === 0 && !(s.zhibaos || []).some(function (z) { return Number(z.cfgId) === 999; }), "zhibao use unknown cfgId must reject without auto-create");
  // 先使用消耗能量，再测试充能扣费与上限/每日次数
  r = call("CSZhiBaoUseReq", { RoleId: s.player.roleId, CfgId: 1, GiftId: 1 });
  assert(first(r).Items.length > 0, "zhibao use rewards");
  const zb1 = s.zhibaos.find(function (z) { return Number(z.cfgId) === 1; });
  const energyAfterUse = Number(zb1.energy);
  const savedLyZb = s.items["2"];
  s.items["2"] = 0;
  r = call("CSZhiBaoChargeEnergyReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(Number(zb1.energy) === energyAfterUse, "zhibao charge without lingyu must reject");
  s.items["2"] = 100000;
  r = call("CSZhiBaoChargeEnergyReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(Number(zb1.energy) > energyAfterUse && zb1.energy <= 300 && Number(s.items["2"]) === 100000 - 300, "zhibao charge consumes 2x300 and recovers energy");
  const energyAfterCharge = Number(zb1.energy);
  r = call("CSZhiBaoChargeEnergyReq", { RoleId: s.player.roleId, CfgId: 1 });
  assert(Number(zb1.energy) === energyAfterCharge && Number(s.items["2"]) === 100000 - 300, "zhibao charge over daily limit or cap must reject");
  // 能量不足禁止透支或灵玉兜底
  zb1.energy = 50;
  s.items["2"] = 100000;
  r = call("CSZhiBaoUseReq", { RoleId: s.player.roleId, CfgId: 1, GiftId: 1 });
  assert((first(r).Items || []).length === 0 && Number(s.items["2"]) === 100000 && Number(zb1.energy) === 50, "zhibao use insufficient energy must reject without overdraft/lingyu fallback");
  zb1.energy = 200;
  s.items["2"] = savedLyZb;

  // 旧存档 cfgId=0 兼容：BaseInfo 必须修正为合法档位并落盘。
  s.zhibaoLottery = { cfgId: 0, startTime: 0, freeCnt: 0 };
  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  zBase = first(r);
  assert(Number(zBase.Lottery.CfgId) === 1 && Number(zBase.Lottery.StartTime) > 0, "legacy cfgId=0 normalized to tier 1");
  assert(Number(s.zhibaoLottery.cfgId) === 1 && Number(s.zhibaoLottery.startTime) > 0, "normalized legacy lottery persisted");

  function setLottery(cfgId, freeCnt) {
    s.zhibaoLottery = { cfgId: cfgId, startTime: Date.now(), freeCnt: freeCnt || 0 };
  }
  function withRandom(value, fn) {
    const old = Math.random;
    Math.random = function () { return value; };
    try { return fn(); } finally { Math.random = old; }
  }

  // 单抽（不中至宝）：0.999 权重命中 gifts 末尾 [14,1,500]，并附带固定 gift。
  setLottery(1, 0);
  s.items["40"] = 0;
  const b39Single = Number(s.items["39"]) || 0;
  const b14Single = Number(s.items["14"]) || 0;
  r = withRandom(0.999, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  });
  let lotResp = first(r);
  assert(Number(lotResp.Lottery.CfgId) === 1 && Number(lotResp.Lottery.FreeCnt) === 0, "zhibao single paid draw keeps tier1 and FreeCnt 0");
  assert(Number(s.items["39"]) === b39Single - 1, "zhibao single draw consumes 1 item39");
  assert(Number(s.items["14"]) === b14Single + 501, "zhibao single draw grants gift(500) + weighted outcome(1) of item14");
  assert(sumItems(lotResp.Items, 80007) === 175 && sumItems(lotResp.Items, 2) === 3000 &&
    sumItems(lotResp.Items, 80001) === 6300 && sumItems(lotResp.Items, 14) === 501,
  "zhibao single draw response items match fixed gift + weighted outcome");
  assert(!find(r, "SCZhiBaoAddResp"), "weighted zhibao draw does not add zhibao");

  // 连抽：客户端 LOTTERY_COUNT_5=5，固定扣 5 个道具 39。
  setLottery(1, 0);
  s.items["40"] = 0;
  const b39Multi = Number(s.items["39"]) || 0;
  r = withRandom(0.999, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: true });
  });
  lotResp = first(r);
  assert(Number(lotResp.Lottery.CfgId) === 1, "zhibao multi draw keeps tier1");
  assert(Number(s.items["39"]) === b39Multi - 5, "zhibao multi draw consumes 5 item39");
  assert(lotResp.Items.length === 25 && sumItems(lotResp.Items, 14) === 2505, "zhibao multi draw returns 5 outcomes with gifts");
  assert(find(r, "SCZhiBaoBaseInfoResp") && Array.isArray(find(r, "SCZhiBaoBaseInfoResp").obj.ZhiBaoList), "zhibao multi draw returns base info list");

  // 道具不足：拒绝且不回退消耗道具 2，也不发奖；旧档/非法 cfgId 在失败分支也应归一化并落盘。
  s.zhibaoLottery = { cfgId: 0, startTime: 0, freeCnt: 0 };
  s.items["40"] = 0;
  const b14Fail = Number(s.items["14"]) || 0;
  const b2Fail = Number(s.items["2"]) || 0;
  s.items["39"] = 0;
  r = call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  lotResp = first(r);
  assert((lotResp.Items || []).length === 0, "zhibao draw rejected without cost item39");
  assert(Number(s.items["39"]) === 0 && Number(s.items["2"]) === b2Fail && Number(s.items["14"]) === b14Fail, "rejected zhibao draw keeps currencies/items untouched");
  assert(Number(lotResp.Lottery.CfgId) === 1 && Number(lotResp.Lottery.FreeCnt) === 0, "rejected zhibao draw still returns legal normalized lottery cfgId");
  const failDisk = JSON.parse(fs.readFileSync(store.savePathFor(saveKey), "utf8"));
  assert(Number(failDisk.zhibaoLottery && failDisk.zhibaoLottery.cfgId) === 1 && Number(failDisk.zhibaoLottery.startTime) > 0, "failed draw persisted normalized zhibao lottery cfgId/startTime");

  // 免费抽：VIP 经验(道具40) >= 当前档位 exp 且未拥有对应至宝时，每档 1 次。
  setLottery(1, 0);
  s.items["40"] = 3000;
  s.items["39"] = 0;
  r = withRandom(0.999, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  });
  lotResp = first(r);
  assert((lotResp.Items || []).length === 5 && Number(s.items["39"]) === 0, "zhibao free draw succeeds without cost item39");
  assert(Number(lotResp.Lottery.CfgId) === 1 && Number(lotResp.Lottery.FreeCnt) === 1, "zhibao free draw increments FreeCnt");
  assert(Number(s.zhibaoLottery.freeCnt) === 1, "zhibao free draw FreeCnt persisted");
  r = call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  lotResp = first(r);
  assert((lotResp.Items || []).length === 0 && Number(s.zhibaoLottery.freeCnt) === 1, "zhibao free draw only once per tier");

  // 命中至宝：返回激活道具 124（用于客户端新道具标识），自动转 125 并激活 cfgId4，随后档位推进到 tier2。
  setLottery(1, 0);
  s.items["40"] = 0;
  s.items["39"] = 10;
  const b125Rare = Number(s.items["125"]) || 0;
  assert(!(s.zhibaos || []).some(function (z) { return Number(z.cfgId) === 4; }), "zhibao4 unowned before rare hit");
  r = withRandom(0, function () {
    return call("CSZhiBaoLotteryReq", { RoleId: s.player.roleId, IsMulti: false });
  });
  lotResp = first(r);
  assert(sumItems(lotResp.Items, 124) === 1 && sumItems(lotResp.Items, 14) === 500, "rare zhibao hit returns item124 + fixed gift");
  assert(!s.items["124"], "rare activation item auto-converted and not left in bag");
  assert((s.zhibaos || []).some(function (z) { return Number(z.cfgId) === 4; }), "rare hit activates zhibao cfgId4");
  assert((Number(s.items["125"]) || 0) === b125Rare, "activating zhibao4 consumes converted owning item 125");
  const zAdd = find(r, "SCZhiBaoAddResp");
  assert(zAdd && Number(zAdd.obj.ZhiBao.CfgId) === 4, "rare hit pushes SCZhiBaoAddResp for cfgId4");
  assert(Number(s.items["39"]) === 9, "rare hit consumes 1 item39");
  assert(Number(lotResp.Lottery.CfgId) === 2 && Number(lotResp.Lottery.FreeCnt) === 0, "after acquiring tier1 target lottery advances to tier2");
  assert(Number(s.zhibaoLottery.cfgId) === 2, "advanced zhibao lottery tier persisted");
  const rareDisk = JSON.parse(fs.readFileSync(store.savePathFor(saveKey), "utf8"));
  assert(Number(rareDisk.zhibaoLottery && rareDisk.zhibaoLottery.cfgId) === 2 && Number(rareDisk.zhibaoLottery.freeCnt) === 0, "advanced zhibao lottery tier(2) and freeCnt persisted on disk");
  assert(Array.isArray(rareDisk.zhibaos) && rareDisk.zhibaos.some(function (z) { return Number(z.cfgId) === 4; }), "acquired zhibao4 persisted on disk");
  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  zBase = first(r);
  assert(Number(zBase.Lottery.CfgId) === 2, "base info returns advanced lottery tier2");
  assert((zBase.ZhiBaoList || []).some(function (z) { return Number(z.CfgId) === 4; }), "base info list includes acquired zhibao4");

  // 已拥有档位自动跳过：tier2(zhibao2) 与 tier3(zhibao1 初始赠送) 均已拥有时推进到 tier4。
  s.zhibaos.push({ cfgId: 2, lvl: 0, energy: 200, lastRecoveryEnergyTime: Date.now(), lastChargeEnergyTime: 0, chargeEnergyCnt: 0, createdAt: Date.now() });
  s.zhibaoLottery = { cfgId: 2, startTime: Date.now(), freeCnt: 1 };
  r = call("CSZhiBaoBaseInfoReq", { RoleId: s.player.roleId });
  zBase = first(r);
  assert(Number(zBase.Lottery.CfgId) === 4 && Number(zBase.Lottery.FreeCnt) === 0, "owned lottery tiers skipped to tier4 with FreeCnt reset");
  assert(Number(s.zhibaoLottery.cfgId) === 4, "skipped tier persisted");

  r = call("CSShowZhiBaoReq", { isShow: true });
  log("装备强化/锻造/重铸、本命法宝、至宝");

  // ================= 仙友后续养成 =================
  const fairyId = 81000;
  r = call("CSFairyQuery", {});
  // 负向：无天赋点时不得免费加点
  s.fairies.find(function (f) { return Number(f.cfgId) === fairyId; }).talentLeftTokens = 0;
  r = call("CSFairyTalentUpgradeReq", { FairyId: fairyId, TreeType: 1, NodeId: 1011, SkillId: 10111 });
  assert(Object.keys(s.fairies[0].talentNodes).length === 0, "fairy talent upgrade without tokens must reject");
  r = call("CSGMAddTalentTokensReq", { Tokens: 5 });
  r = call("CSFairyTalentUpgradeReq", { FairyId: fairyId, TreeType: 1, NodeId: 1011, SkillId: 10111 });
  assert(Object.keys(s.fairies[0].talentNodes).length > 0, "fairy talent node");
  r = call("CSFairyTalentItemUseReq", { FairyId: fairyId, ItemId: 2, ItemCnt: 1 });
  r = call("CSFairyTalentFreeNodeChangeReq", { FairyId: fairyId, NodeId: 1011, FromSkillId: 10111, ToSkillId: 10112 });
  // 负向：重置天赋无道具 128 拒绝，有道具才扣除重置
  const saved128 = s.items["128"];
  s.items["128"] = 0;
  r = call("CSFairyTalentNodeResetReq", { FairyId: fairyId, NodeId: 1011, ResetNodes: [], ItemCnt: 1 });
  assert(Object.keys(s.fairies[0].talentNodes).length === 1, "fairy talent reset without item 128 must reject");
  s.items["128"] = 2;
  r = call("CSFairyTalentNodeResetReq", { FairyId: fairyId, NodeId: 1011, ResetNodes: [], ItemCnt: 1 });
  assert(Object.keys(s.fairies[0].talentNodes).length === 0 && Number(s.items["128"]) === 1, "fairy talent reset consumes item 128");
  s.items["128"] = saved128;

  // 负向：喂修为材料不足不增加经验
  const expBeforeBadFeed = Number(s.fairies[0].realmExp);
  r = call("CSFairyRealmXiuWeiFeedReq", { FairyId: fairyId, Pills: [{ ItemId: 1403, Count: 999999 }] });
  assert(Number(first(r).ExpRise) === 0 && Number(s.fairies[0].realmExp) === expBeforeBadFeed, "fairy xiuwei feed insufficient must reject");
  r = call("CSFairyRealmXiuWeiFeedReq", { FairyId: fairyId, Pills: [{ ItemId: 1403, Count: 1 }] });
  assert(Number(s.fairies[0].realmExp) > 0, "fairy realm exp feed");
  r = call("CSFairyRealmTuPoFeedReq", { FairyId: fairyId, Pills: [{ ItemId: 1424, Count: 1 }] });
  assert(Number(s.fairies[0].pillBonusRate) > 0, "fairy tu po feed");
  // 负向：修为不足境界升级拒绝；补足后成功
  const savedFRExp = Number(s.fairies[0].realmExp);
  s.fairies[0].realmExp = 0;
  r = call("CSFairyRealmUpgradeReq", { FairyId: fairyId });
  assert(first(r).IsSuccess === false && Number(s.fairies[0].realm) === 1, "fairy realm upgrade insufficient exp must reject");
  s.fairies[0].realmExp = Math.max(savedFRExp, 10000);
  r = call("CSFairyRealmUpgradeReq", { FairyId: fairyId });
  assert(first(r).IsSuccess === true, "fairy realm upgrade");
  // 负向：技能升级材料不足拒绝
  const saved62 = s.items["62"];
  s.items["62"] = 0;
  r = call("CSFairySkillUp", { CfgId: fairyId, SkillType: 2 });
  assert(!(Number(s.fairies[0].skillLv["2"]) > 1), "fairy skill up insufficient 62 must reject");
  s.items["62"] = 20000;
  r = call("CSFairySkillUp", { CfgId: fairyId, SkillType: 2 });
  assert(Number(s.fairies[0].skillLv["2"]) >= 2 && Number(s.items["62"]) === 20000 - 9000, "fairy skill up consumes 62x9000");
  s.items["62"] = saved62;
  // 负向：荣誉升级道具不足拒绝
  const savedHonor = { i1901: Number(s.items["1901"]) || 0, i2301: Number(s.items["2301"]) || 0, i80005: Number(s.items["80005"]) || 0 };
  s.items["1901"] = 0; s.items["2301"] = 0; s.items["80005"] = 0;
  r = call("CSFairyHonorLvlUpgradeReq", { RoleId: s.player.roleId, FairyId: fairyId });
  assert(Number(s.fairies[0].honorLvl) === 0, "fairy honor upgrade without item must reject");
  s.items["1901"] = savedHonor.i1901; s.items["2301"] = savedHonor.i2301; s.items["80005"] = savedHonor.i80005;
  r = call("CSFairyHonorLvlUpgradeReq", { RoleId: s.player.roleId, FairyId: fairyId });
  assert(Number(s.fairies[0].honorLvl) >= 1, "fairy honor lvl up");
  r = call("CSFairyChangeCampReq", { FairyId: fairyId, Camp: 2, SkinId: 3 });
  assert(Number(s.fairies[0].camp) === 2, "fairy change camp");
  r = call("CSFairyActiveCampReq", { FairyId: fairyId, Camp: 3 });
  // 负向：阵营解锁道具不足拒绝（杨戬 85010 解锁阵营 1 需 80010）
  r = call("CSFairyInit", { CfgId: 85010 });
  assert(s.fairies.some(function (f) { return Number(f.cfgId) === 85010; }), "fairy 85010 init");
  const saved80010 = s.items["80010"];
  s.items["80010"] = 0;
  r = call("CSFairyActiveCampReq", { FairyId: 85010, Camp: 1 });
  assert(!(s.fairyUnlockedCamps && s.fairyUnlockedCamps["1"]), "fairy camp unlock without 80010 must reject");
  s.items["80010"] = saved80010;
  r = call("CSFairyActiveCampReq", { FairyId: 85010, Camp: 1 });
  assert(s.fairyUnlockedCamps && s.fairyUnlockedCamps["1"] && Number(s.items["80010"]) === saved80010 - 1, "fairy camp unlock consumes 80010");

  r = call("CSFairySleepwalkGroupReq", {});
  assert(first(r).SleepwalkGroup.length > 0, "fairy sleepwalk groups");
  // 负向：梦游免费仅限单次且每日 1 次，不盲信客户端 isFreeSleepwalk
  const savedSW = { i70: s.items["70"], i2: s.items["2"] };
  s.items["70"] = 0; s.items["2"] = 0;
  s.fairySleepwalk = { spiritValue: 0, freeDay: "", freeUsed: 0, lotteries: {}, lastFreeAt: 0 };
  r = call("CSFairySleepwalkReq", { LotteryGroupId: 1, SleepwalkCnt: 2, isFreeSleepwalk: true });
  assert(Number(first(r).SleepwalkCnt) === 0, "free sleepwalk must reject cnt>1");
  r = call("CSFairySleepwalkReq", { LotteryGroupId: 1, SleepwalkCnt: 1, isFreeSleepwalk: true });
  assert(first(r).SleepwalkCnt === 1, "fairy sleepwalk first free");
  r = call("CSFairySleepwalkReq", { LotteryGroupId: 1, SleepwalkCnt: 1, isFreeSleepwalk: true });
  assert(Number(first(r).SleepwalkCnt) === 0, "second free sleepwalk same day with 0 items must reject");
  // 负向：龙梦游无材料拒绝
  r = call("CSFairyDragonSleepwalkReq", { LotteryGroupId: 1, LotteryId: 1 });
  assert((first(r).Items || []).length === 0, "fairy dragon sleepwalk insufficient must reject");
  s.items["70"] = savedSW.i70; s.items["2"] = savedSW.i2;
  r = call("CSFairyDragonSleepwalkReq", { LotteryGroupId: 1, LotteryId: 1 });
  assert(first(r).Items.length > 0, "fairy dragon sleepwalk");

  // 仙友抽卡与抽卡宝箱（保底/积分校验与去重）
  const savedLyLot = { i70: s.items["70"], i2: s.items["2"] };
  s.items["70"] = 0; s.items["2"] = 0;
  r = call("CSFairyLotteryReq", { LotteryId: 1, Multi: false });
  assert((first(r).RewardIds || []).length === 0 && (first(r).Lotterys || []).length === 0, "fairy lottery insufficient must reject");
  s.items["70"] = savedLyLot.i70; s.items["2"] = savedLyLot.i2;
  s.fairyLotterySum = 0;
  s.fairyLotteryChest = { opened: 0 };
  r = call("CSFairyLotteryChestOpenReq", {});
  assert(Number(first(r).OpenCount) === 0 && (first(r).FixedItems || []).length === 0, "fairy chest open without score must reject");
  const i70BeforeFairyLot = Number(s.items["70"]);
  r = call("CSFairyLotteryReq", { LotteryId: 1, Multi: true });
  assert((first(r).RewardIds || []).length === 10 && Number(s.fairyLotterySum) === 10 && Number(s.items["70"]) === i70BeforeFairyLot - 10, "fairy lottery consumes 70x10 and adds score");
  s.fairyLotterySum = 105;
  s.fairyLotteryChest = { opened: 0 };
  r = call("CSFairyLotteryChestOpenReq", {});
  assert(Number(first(r).OpenCount) === 1 && first(r).FixedItems.length > 0 && first(r).RandomItems.length > 0, "fairy chest open grants fixed+random rewards");
  assert(Number(first(r).ChestInfo.Score) === 105 && Number(first(r).ChestInfo.OpenableCount) === 0 && Number(first(r).ChestInfo.Progress) === 5, "fairy chest info updates after open");
  assert(find(r, "SCItemListResp"), "fairy chest open must push SCItemListResp");
  r = call("CSFairyLotteryChestOpenReq", {});
  assert(Number(first(r).OpenCount) === 0 && first(r).FixedItems.length === 0 && first(r).RandomItems.length === 0, "duplicate fairy chest open must reject");

  // 负向：仙友激活碎片不足拒绝
  s.fairies = s.fairies.filter(function (f) { return Number(f.cfgId) !== 84090; });
  const saved84091 = s.items["84091"];
  s.items["84091"] = 0;
  r = call("CSFairyInit", { CfgId: 84090 });
  assert(!s.fairies.some(function (f) { return Number(f.cfgId) === 84090; }), "fairy init without debris must reject");
  const have84091 = Math.max(Number(saved84091) || 0, 20);
  s.items["84091"] = have84091;
  r = call("CSFairyInit", { CfgId: 84090 });
  assert(s.fairies.some(function (f) { return Number(f.cfgId) === 84090; }) && (Number(s.items["84091"]) || 0) === have84091 - 10, "fairy init consumes debris");
  r = call("CSInitFairyWeapon", { CfgId: 80101 });
  // 负向：武器强化材料不足拒绝
  const f84090 = s.fairies.find(function (f) { return Number(f.cfgId) === 84090; });
  const saved951001 = s.items["951001"];
  s.items["951001"] = 0;
  const wCfgId = Number(f84090.weaponCfgId);
  const lvBeforeBadWeapon = Number(f84090.weaponEnhLevel);
  r = call("CSEnhFairyWeapon", { CfgId: wCfgId });
  assert(Number(f84090.weaponEnhLevel) === lvBeforeBadWeapon, "fairy weapon enhance without material must reject");
  s.items["951001"] = 500;
  r = call("CSEnhFairyWeapon", { CfgId: wCfgId });
  assert(Number(f84090.weaponEnhLevel) === lvBeforeBadWeapon + 1 && Number(s.items["951001"]) === 500 - 150, "fairy weapon enhance consumes configured material");
  s.items["951001"] = saved951001;
  r = call("CSFairyWeaponQuery", {});
  assert(first(r).FairyWeapons.length >= 1, "fairy weapon query");
  // 负向：皮肤激活缺道具拒绝；使用未拥有皮肤拒绝
  const saved720001 = s.items["720001"];
  s.items["720001"] = 0;
  r = call("CSFairyActiveSkin", { CfgId: fairyId, SkinId: 2 });
  assert(!(s.fairies.find(function (f) { return Number(f.cfgId) === fairyId; }).skinIds || []).includes(2), "fairy active skin without 720001 must reject");
  s.items["720001"] = saved720001;
  r = call("CSFairyActiveSkin", { CfgId: fairyId, SkinId: 2 });
  assert(s.fairies.find(function (f) { return Number(f.cfgId) === fairyId; }).skinIds.includes(2) && Number(s.items["720001"]) === saved720001 - 1, "fairy active skin consumes 720001");
  r = call("CSFairyUseSkin", { CfgId: fairyId, SkinId: 2 });
  assert(Number(s.fairies.find(function (f) { return Number(f.cfgId) === fairyId; }).currentSkinId) === 2, "fairy use owned skin");
  r = call("CSFairyUseSkin", { CfgId: fairyId, SkinId: 3 });
  assert(Number(s.fairies.find(function (f) { return Number(f.cfgId) === fairyId; }).currentSkinId) === 2, "fairy use unowned skin must reject");
  r = call("CSFairyLikeSkin", { SkinId: 2 });
  r = call("CSFairyMyLikeSkin", {});
  r = call("CSResetFairyReq", { RoleId: s.player.roleId, FairyId: fairyId });
  assert(Number(s.fairies.find(function (f) { return Number(f.cfgId) === fairyId; }).level) === 1, "fairy reset");
  log("仙友天赋/武器/技能/境界/荣誉/阵营/梦游/抽卡宝箱/重置");

  // ================= 宠物扩展 =================
  r = call("CSPetSkillUseReq", { PetIds: [1] });
  assert(Number(first(r).Pets[0].SkillCooldownEndAt) > Date.now(), "pet skill cooldown");
  r = call("CSPetPatrolDispatchReq", { TaskId: 0, PetId: 1 });
  r = call("CSGetPetPatrolInfoReq", {});
  assert(first(r).Tasks.length === 1, "pet patrol task exists");
  const patrolTaskId = first(r).Tasks[0].TaskId;
  // 负向：巡逻未到期不可领取
  r = call("CSPetPatrolClaimReq", { TaskId: patrolTaskId });
  assert((first(r).Rewards || []).length === 0, "pet patrol early claim must reject");
  s.petExtra.patrolTasks.find(function (t) { return Number(t.taskId) === Number(patrolTaskId); }).endAt = Date.now() - 1000;
  r = call("CSPetPatrolClaimReq", { TaskId: patrolTaskId });
  assert(first(r).Rewards.length > 0, "pet patrol claim rewards");
  r = call("CSGetPetGuildTreasureInfoReq", {});
  const sharedList = first(r).Shared || [];
  assert(sharedList.length >= 1, "pet guild treasure shared");
  const treasureId = sharedList[0].TreasureId;
  r = call("CSPetGuildTreasureDetailReq", { TreasureId: treasureId });
  r = call("CSSharePetGuildTreasureReq", { TreasureId: treasureId });
  r = call("CSClaimPetGuildTreasureReq", { TreasureId: treasureId });
  assert(first(r).Rewards.length > 0, "pet guild treasure claim");
  r = call("CSPetReplaceRefineReq", { PetId: 1 });
  log("宠物技能/巡逻/帮派宝藏/洗练替换");

  // ================= 弟子社交 / 信件 =================
  r = call("CSDiscipleLettersReq", {});
  assert(first(r).Letters.length > 0, "letters list");
  const letterId = first(r).Letters[0].Id;
  r = call("CSDiscipleReadLetterReq", { LetterId: letterId });
  r = call("CSDiscipleComplaintLetterReq", { ApprenticeId: 2001, Trigger: 1 });
  assert(first(r).Generated === true, "complaint letter");
  r = call("CSDiscipleHelpsReq", {});
  assert(first(r).Helps.length > 0, "disciple helps");
  const helpId = first(r).Helps[0].Id;
  r = call("CSDiscipleAnswerHelpReq", { HelpId: helpId, Choice: 1 });
  r = call("CSDiscipleReadHelpFollowupReq", { HelpId: helpId });
  r = call("CSDiscipleFriendPossessReq", { FriendUserId: 777, ApprenticeId: 2001 });
  assert(first(r).Friend.FriendUserId === 777, "friend possess");
  r = call("CSDiscipleFriendInteractReq", { InteractType: 1, ApprenticeId: 2001 });
  assert(first(r).AffinityDelta > 0, "friend interact");
  r = call("CSDiscipleCollectionInfoReq", {});
  assert(first(r).AttrIds.length > 0, "collection info");
  const collectId = first(r).AttrIds[0];
  // 负向：非法图鉴 ID / 未解锁图鉴 ID 均不可领奖
  r = call("CSDiscipleCollectionRewardReq", { Id: 999999 });
  assert((first(r).Items || []).length === 0, "collection reward invalid id must reject");
  r = call("CSDiscipleCollectionRewardReq", { Id: 31 });
  assert((first(r).Items || []).length === 0, "collection reward unowned attr id must reject");
  r = call("CSDiscipleCollectionRewardReq", { Id: collectId });
  assert(first(r).Items.length > 0, "collection reward");
  // 负向：重复领奖拒绝
  r = call("CSDiscipleCollectionRewardReq", { Id: collectId });
  assert((first(r).Items || []).length === 0, "collection reward duplicate must reject");
  r = call("CSDiscipleLoyaltyInfoReq", {});
  assert(first(r).Loyalty.LoyaltyMilli > 0, "loyalty info");
  log("弟子信件/求助/好友/图鉴/忠诚度");

  // ================= Batch B: 皮肤与博物馆 / 古宝图鉴 / 传承 / loginPushes =================
  // ---- 皮肤与皮肤博物馆 ----
  s.items["510002"] = 0;
  s.items["510003"] = 1;
  s.items["520001"] = 1;
  r = call("CSSkinInfoReq", { RoleId: s.player.roleId });
  assert(first(r).SkinStructList.length >= 1, "skin info includes default skins");
  assert((first(r).SkinStructList || []).some(function (x) { return Number(x.CfgId) === 10001 && Number(x.Status) === 2; }), "default skin 10001 selected by default");
  // 负向：无道具激活 10002 拒绝
  r = call("CSSkinActiveReq", { RoleId: s.player.roleId, CfgId: 10002 });
  assert(!(first(r).Delta && Number(first(r).Delta.CfgId) === 10002), "skin active without item must reject");
  // 正向：消耗 510002 激活 10002
  s.items["510002"] = 1;
  r = call("CSSkinActiveReq", { RoleId: s.player.roleId, CfgId: 10002 });
  assert(Number(first(r).Delta.CfgId) === 10002 && Number(first(r).Delta.Status) === 1 && (Number(s.items["510002"]) || 0) === 0, "skin active consumes item and sets actived");
  assert(find(r, "SCItemListResp"), "skin active consumes item pushes SCItemListResp");
  // 重复激活幂等不再扣道具
  s.items["510002"] = 1;
  r = call("CSSkinActiveReq", { RoleId: s.player.roleId, CfgId: 10002 });
  assert(Number((s.items["510002"]) || 0) === 1, "already-owned skin active must not consume again");
  // 非法 CfgId 拒绝
  r = call("CSSkinActiveReq", { RoleId: s.player.roleId, CfgId: 999999 });
  assert((first(r).Delta || {}).CfgId === undefined, "invalid skin cfg active must reject");
  // 佩戴 10002：同类型默认 10001 退回 Actived
  r = call("CSSkinSelectReq", { RoleId: s.player.roleId, CfgId: 10002 });
  const selDeltas = first(r).DeltaList || [];
  assert(selDeltas.some(function (d) { return Number(d.CfgId) === 10002 && Number(d.Status) === 2; }), "skin select sets selected delta");
  assert(selDeltas.some(function (d) { return Number(d.CfgId) === 10001 && Number(d.Status) === 1; }), "skin select unselects default same-type skin");
  // 未拥有佩戴拒绝
  r = call("CSSkinSelectReq", { RoleId: s.player.roleId, CfgId: 10003 });
  assert((first(r).DeltaList || []).length === 0, "skin select unowned must reject");
  // 卸下与重复卸下
  r = call("CSSkinUnSelectReq", { RoleId: s.player.roleId, CfgId: 10002 });
  assert((first(r).DeltaList || []).some(function (d) { return Number(d.CfgId) === 10002 && Number(d.Status) === 1; }), "skin unselect works");
  r = call("CSSkinUnSelectReq", { RoleId: s.player.roleId, CfgId: 10002 });
  assert((first(r).DeltaList || []).length === 0, "skin unselect non-selected rejects");
  // 特效外观选择：需拥有且配置 effect_wear 非空，可切换
  r = call("CSSkinEffectSelectReq", { CfgId: 10003 });
  assert(!(first(r).EffectSkinIds || []).includes(10003), "effect select unowned must reject");
  r = call("CSSkinActiveReq", { RoleId: s.player.roleId, CfgId: 10003 });
  assert(Number(first(r).Delta.CfgId) === 10003 && (Number(s.items["510003"]) || 0) === 0, "activate 10003 with 510003");
  r = call("CSSkinEffectSelectReq", { CfgId: 10003 });
  assert((first(r).EffectSkinIds || []).includes(10003), "effect select adds owned effect skin");
  r = call("CSSkinEffectSelectReq", { CfgId: 10003 });
  assert(!(first(r).EffectSkinIds || []).includes(10003), "effect select toggles off");
  r = call("CSSkinEffectSelectReq", { CfgId: 10001 });
  assert(!(first(r).EffectSkinIds || []).includes(10001), "effect select without effect_wear ignored");
  // 点赞信息与去重
  r = call("CSSkinLikeInfoReq", { CfgId: 20001 });
  assert(Number(first(r).Info.CfgId) === 20001 && Number(first(r).Info.LikeCount) === 0 && first(r).Info.IsLiked === false, "skin like info initial");
  r = call("CSSkinLikeReq", { CfgId: 20001 });
  assert(Number(first(r).Info.LikeCount) === 1 && first(r).Info.IsLiked === true, "skin like increments once");
  r = call("CSSkinLikeReq", { CfgId: 20001 });
  assert(Number(first(r).Info.LikeCount) === 1, "skin like duplicate must not increment");
  r = call("CSSkinLikeInfoReq", { CfgId: 20001 });
  assert(Number(first(r).Info.LikeCount) === 1 && first(r).Info.IsLiked === true, "skin like info after like");
  r = call("CSSkinLikeReq", { CfgId: 999999 });
  assert(first(r).Info.IsLiked === false && Number(first(r).Info.LikeCount) === 0, "invalid skin like rejects");
  // 博物馆与等级奖励/隐藏状态
  r = call("CSSkinMuseumInfoReq", { RoleId: s.player.roleId });
  let museum = first(r).Info;
  assert(Number(museum.RoleId) === Number(s.player.roleId) && Array.isArray(museum.SkinIds), "museum info basic");
  const scoreBefore = Number(museum.Score);
  s.items["520001"] = 1;
  r = call("CSSkinActiveReq", { RoleId: s.player.roleId, CfgId: 20001 });
  assert(Number(first(r).Delta.CfgId) === 20001 && (Number(s.items["520001"]) || 0) === 0, "activate 20001 with 520001");
  r = call("CSSkinMuseumInfoReq", { RoleId: s.player.roleId });
  museum = first(r).Info;
  assert(Number(museum.Score) >= scoreBefore + 1000 && museum.SkinIds.includes(20001), "museum score increases on badge hall skin");
  // 负向：未达成等级奖励不可领
  r = call("CSSkinMuseumLevelRewardClaimReq", { Level: 2 });
  assert((first(r).Rewards || []).length === 0 && !(first(r).ClaimedRewardLevels || []).includes(2), "museum level 2 claim before score must reject");
  // 注入高分配置皮肤、仙友皮肤与表情，推满 20000 分测试博物馆 2 级奖励
  const skinSt = s.skinData || (s.skinData = {});
  skinSt.owned = skinSt.owned || {};
  [140002, 120002, 130002].forEach(function (sid) { skinSt.owned[String(sid)] = { status: 1, expireTime: -1 }; });
  const f810 = s.fairies.find(function (f) { return Number(f.cfgId) === 81000; });
  if (f810) { f810.skinIds = f810.skinIds || []; if (!f810.skinIds.includes(840902)) f810.skinIds.push(840902); }
  s.items["1010001"] = 1;
  r = call("CSSkinMuseumInfoReq", { RoleId: s.player.roleId });
  museum = first(r).Info;
  assert(Number(museum.Score) >= 21000 && Number(museum.Level) >= 2 && museum.FairySkinIds.includes(840902) && museum.EmojiIds.includes(201), "museum score/level/fairy/emoji computed");
  assert(museum.Attrs && Number(museum.Attrs["32002"]) >= 300, "museum tier attrs computed");
  const before41 = Number(s.items["41"]) || 0;
  const before2Museum = Number(s.items["2"]) || 0;
  r = call("CSSkinMuseumLevelRewardClaimReq", { Level: 2 });
  assert((first(r).Rewards || []).length > 0 && (first(r).ClaimedRewardLevels || []).includes(2), "museum level 2 claim succeeds");
  assert(Number(s.items["41"]) === before41 + 2 && Number(s.items["2"]) === before2Museum + 1000, "museum level 2 reward granted");
  assert(find(r, "SCItemListResp"), "museum reward claim pushes SCItemListResp");
  // 去重与非法等级
  r = call("CSSkinMuseumLevelRewardClaimReq", { Level: 2 });
  assert((first(r).Rewards || []).length === 0 && Number(s.items["41"]) === before41 + 2, "museum level 2 duplicate claim must reject");
  r = call("CSSkinMuseumLevelRewardClaimReq", { Level: 999 });
  assert((first(r).Rewards || []).length === 0, "museum invalid level claim must reject");
  // 隐藏状态
  r = call("CSSkinMuseumHideStatusQueryReq", {});
  assert(Number(first(r).HideStatus) === 0, "museum hide status initial 0");
  r = call("CSSkinMuseumHideStatusSetReq", { HideStatus: 1 });
  assert(Number(first(r).HideStatus) === 1, "museum hide status set 1");
  r = call("CSSkinMuseumHideStatusQueryReq", {});
  assert(Number(first(r).HideStatus) === 1, "museum hide status persisted");
  r = call("CSSkinMuseumHideStatusSetReq", { HideStatus: -5 });
  assert(Number(first(r).HideStatus) === 1, "museum hide status invalid rejected");
  r = call("CSSkinMuseumHideStatusSetReq", { HideStatus: 0 });
  assert(Number(first(r).HideStatus) === 0, "museum hide status reset 0");
  log("皮肤/激活/佩戴/特效/点赞/博物馆");

  // ---- 古宝与古宝图鉴 ----
  // 前置仙友梦游/抽卡随机奖池可能抽到 8210xx 古宝并通过 auto_type=3 自动激活，先重置古宝状态避免偶发 OldStarLv=1。
  s.treasureData = { list: {}, books: {} };
  s.items["841001"] = 1000; s.items["841002"] = 1000; s.items["841003"] = 0;
  s.items["842001"] = 0; s.items["800000"] = 10;
  // 负向：碎片不足不可激活
  s.items["841001"] = 0;
  r = call("CSTreasureInitReq", { TreasureId: 821001 });
  assert((first(r).Change || {}).Id === undefined, "treasure init insufficient debris must reject");
  s.items["841001"] = 1000;
  r = call("CSTreasureInitReq", { TreasureId: 821001 });
  assert(Number(first(r).Change.Id) === 821001 && Number(first(r).Change.OldStarLv) === 0 && Number(first(r).Change.NewStarLv) === 1, "treasure init 821001 succeeds");
  assert(Number(s.items["841001"]) === 970 && find(r, "SCItemListResp"), "treasure init consumes 841001x30");
  // 重复激活拒绝
  r = call("CSTreasureInitReq", { TreasureId: 821001 });
  assert((first(r).Change || {}).Id === undefined && Number(s.items["841001"]) === 970, "duplicate treasure init must reject");
  // 升星不足以拒绝，足够升星扣费
  s.items["841001"] = 0;
  r = call("CSTreasureUpgrade", { TreasureId: 821001, CurStarLvl: 1 });
  assert((first(r).Change || {}).Id === undefined, "treasure star up insufficient must reject");
  s.items["841001"] = 1000;
  r = call("CSTreasureUpgrade", { TreasureId: 821001, CurStarLvl: 1 });
  assert(Number(first(r).Change.Id) === 821001 && Number(first(r).Change.OldStarLv) === 1 && Number(first(r).Change.NewStarLv) === 2, "treasure upgrade 1->2");
  assert(Number(s.items["841001"]) === 970, "treasure upgrade 1->2 consumes 841001x30");
  // 打造路径：CurStarLvl = -1 初始化 821002
  r = call("CSTreasureUpgrade", { TreasureId: 821002, CurStarLvl: -1 });
  assert(Number(first(r).Change.Id) === 821002 && Number(first(r).Change.NewStarLv) === 1 && Number(s.items["841002"]) === 970, "treasure upgrade CurStarLvl=-1 crafts 821002");
  // 一键升级：821003 激活并一键升至 5 星（消耗 30+30+60+120+180=420），并激活图鉴 201 到 lvl 1
  s.items["841003"] = 500;
  r = call("CSTreasureOneKeyUpgradeReq", { TreasureIds: [821003], BookIds: [201] });
  const oneKeyTre = (first(r).TreasureChanges || []).find(function (c) { return Number(c.Id) === 821003; });
  const oneKeyBook = (first(r).BookChanges || []).find(function (c) { return Number(c.BookId) === 201; });
  assert(oneKeyTre && Number(oneKeyTre.OldStarLv) === 0 && Number(oneKeyTre.NewStarLv) === 5, "treasure one-key crafts & stars 821003 to 5");
  assert(oneKeyBook && Number(oneKeyBook.OldBookLv) === 0 && Number(oneKeyBook.NewBookLv) === 1, "treasure one-key activates book 201 lvl 1");
  assert(Number(s.items["841003"]) === 80, "treasure one-key consumes 420 debris for 5 stars, left=" + s.items["841003"]);
  // 负向：图鉴 201 lvl 2 需每件 >=3 星，当前 821001=2、821002=1 不满足 -> 拒绝
  r = call("CSTreasureBookLvUpReq", { BookId: 201 });
  assert(Number((s.treasureData.books || {})["201"]) === 1, "treasure book 201 lvl2 must reject when stars < 3");
  // 未达标的 book 202 初始化拒绝（无 821004..821006）
  r = call("CSTreasureBookInitReq", { BookId: 202 });
  assert(!(s.treasureData.books || {})["202"], "treasure book 202 init unmet must reject");
  // 一键升星 821001/821002 到 5
  s.items["841001"] = 1000; s.items["841002"] = 1000;
  r = call("CSTreasureStarUpOneKey", { TreasureIds: [821001, 821002] });
  const upChanges = first(r).Changes || [];
  assert(upChanges.some(function (c) { return Number(c.Id) === 821001 && Number(c.NewStarLv) === 5; }) && upChanges.some(function (c) { return Number(c.Id) === 821002 && Number(c.NewStarLv) === 5; }), "treasure star-up one-key reaches 5 for 821001/821002");
  // 图鉴 201 单步升到 lvl 2 再升到 lvl 3
  r = call("CSTreasureBookLvUpReq", { BookId: 201 });
  assert(Number(s.treasureData.books["201"]) === 2 && Number(first(r).BookId) === 201, "treasure book 201 lvl 1->2");
  r = call("CSTreasureBookLvUpReq", { BookId: 201 });
  assert(Number(s.treasureData.books["201"]) === 3, "treasure book 201 lvl 2->3");
  // 已满级（book 201 仅 3 级）一键升级不变
  r = call("CSTreasureBookLvUpOneKeyReq", { BookIds: [201] });
  assert(find(r, "SCTreasureBookLvUpOneKeyResp") && Number(s.treasureData.books["201"]) === 3, "treasure book 201 max level unchanged");
  // 万能古宝碎片兑换（822001 debris_convert=2 -> 2 万能换 1 碎片）
  s.items["800000"] = 3;
  r = call("CSTreasureRedeemDebrisReq", { TreasureId: 822001, DebrisNum: 2 });
  assert(Number(s.items["800000"]) === 3 && !(Number(s.items["842001"]) > 0), "redeem debris insufficient universal must reject");
  s.items["800000"] = 10;
  r = call("CSTreasureRedeemDebrisReq", { TreasureId: 822001, DebrisNum: 2 });
  assert(Number(s.items["800000"]) === 6 && Number(s.items["842001"]) === 2 && find(r, "SCItemListResp"), "redeem debris consumes 4 universal and grants 2x842001");
  r = call("CSTreasureRedeemDebrisReq", { TreasureId: 822001, DebrisNum: 0 });
  assert(Number(s.items["800000"]) === 6 && Number(s.items["842001"]) === 2, "redeem debris non-positive must reject");
  log("古宝激活/升星/一键/兑换/图鉴");

  // ---- 传承系统 ----
  r = call("CSShowChuanChengReq", { IsShow: true });
  assert(first(r).IsShow === true && s.chuanChengData && s.chuanChengData.isShow === true, "chuan cheng show true");
  r = call("CSShowChuanChengReq", { IsShow: false });
  assert(first(r).IsShow === false && s.chuanChengData.isShow === false, "chuan cheng show false");
  // 非法 ID
  r = call("CSChuanChengUpgradeReq", { ChuanChengId: 999999 });
  assert(Number(first(r).ChuanChengId) === 0 && Number(first(r).CombatPower) === 0, "chuan cheng invalid id rejects");
  // 越级/初始行不可升级
  r = call("CSChuanChengUpgradeReq", { ChuanChengId: 1401 });
  assert(Number(first(r).ChuanChengId) !== 1401, "chuan cheng out-of-order target rejects");
  // 材料不足拒绝
  s.items["78"] = 0; s.items["79"] = 0; s.items["80"] = 0; s.items["110"] = 0;
  r = call("CSChuanChengUpgradeReq", { ChuanChengId: 1302 });
  assert(Number(first(r).ChuanChengId) === 1301 && Number(first(r).CombatPower) >= 40000, "chuan cheng insufficient cost rejects keeping 1301");
  // 充足材料升级 1301->1302
  s.items["78"] = 100000; s.items["79"] = 1000; s.items["80"] = 100; s.items["110"] = 50;
  const cpBefore1302 = Number(first(r).CombatPower);
  r = call("CSChuanChengUpgradeReq", { ChuanChengId: 1302 });
  assert(Number(first(r).ChuanChengId) === 1302 && Number(first(r).CombatPower) > cpBefore1302 && Number(s.items["78"]) === 100000 - 3800 && Number(s.items["79"]) === 1000 - 40, "chuan cheng upgrade 1301->1302 consumes cost and boosts cp");
  assert(find(r, "SCItemListResp"), "chuan cheng upgrade pushes SCItemListResp");
  // 连续升级 1302->1303
  r = call("CSChuanChengUpgradeReq", { ChuanChengId: 1303 });
  assert(Number(first(r).ChuanChengId) === 1303 && Number(s.items["78"]) === 100000 - 3800 - 7000, "chuan cheng upgrade 1302->1303");
  // 跳级到 1401 仍拒绝
  r = call("CSChuanChengUpgradeReq", { ChuanChengId: 1401 });
  assert(Number(first(r).ChuanChengId) === 1303, "chuan cheng skip-level 1401 must reject");
  log("传承展示/升级/越级拒绝/扣材料");

  // ---- Batch D: 仙友装备穿脱/锻造/升星、宠物 5 协议、宗门威望/峰主 ----
  // 1) 仙友装备穿脱与同部位替换
  const equipFairyCfg = Number(fairyId);
  s.gears = (s.gears || []).filter(function (g) { return Number(g.uid) !== 9301 && Number(g.uid) !== 9302; });
  s.gears.push({ uid: 9301, cfgId: 700501, level: 0, star: 0, stage: 0, fairyCfgId: 0 });
  s.gears.push({ uid: 9302, cfgId: 700501, level: 0, star: 0, stage: 0, fairyCfgId: 0 });
  const eqGear1 = s.gears.find(function (g) { return Number(g.uid) === 9301; });
  const eqGear2 = s.gears.find(function (g) { return Number(g.uid) === 9302; });
  // 非法仙友/装备不生效
  r = call("CSFairyPutOnGear", { FairyCfgId: 999999, GearUid: 9301 });
  assert(Number(eqGear1.fairyCfgId) === 0, "put on gear with unknown fairy must not equip");
  r = call("CSFairyPutOnGear", { FairyCfgId: equipFairyCfg, GearUid: 9301 });
  assert(find(r, "SCFairyPutOnGear") && Number(eqGear1.fairyCfgId) === equipFairyCfg, "fairy put on gear equips");
  const putOnQuery = find(r, "SCFairyQuery");
  assert(putOnQuery && (putOnQuery.obj.Fairies || []).some(function (f) {
    return Number(f.CfgId) === equipFairyCfg && (f.Gears || []).some(function (g) { return Number(g.Uid) === 9301; });
  }), "fairy query reflects equipped gear after put on");
  // 同部位替换：穿戴 9302 后 9301 自动卸下
  r = call("CSFairyPutOnGear", { FairyCfgId: equipFairyCfg, GearUid: 9302 });
  assert(Number(eqGear2.fairyCfgId) === equipFairyCfg && Number(eqGear1.fairyCfgId) === 0, "same-slot gear replaces previous and unequips old");
  // 卸下
  r = call("CSFairyTakeOffGear", { GearUid: 9302 });
  assert(find(r, "SCFairyTakeOffGear") && Number(eqGear2.fairyCfgId) === 0, "fairy take off gear unequips");
  call("CSFairyPutOnGear", { FairyCfgId: equipFairyCfg, GearUid: 9301 });
  // 2) 装备锻造（700501 -> forgeGroup 1501：star0 stage0 -> stage1）扣材料与不足拒绝
  s.items["71"] = 20000; s.items["6"] = 30000000; s.items["63"] = 500; s.items["69"] = 10;
  r = call("CSFairyGearForgeReq", { GearUid: 9301 });
  assert(find(r, "SCFairyGearForgeResp") && Number(first(r).Gear.ForgeStar) === 0 && Number(first(r).Gear.ForgeStage) === 1, "fairy gear forge 0/0 -> 0/1");
  assert(Number(eqGear1.stage) === 1 && Number(s.items["71"]) === 20000 - 12500 && Number(s.items["6"]) === 30000000 - 23437500 && Number(s.items["63"]) === 500 - 150, "fairy gear forge consumes configured materials");
  s.items["6"] = 0;
  r = call("CSFairyGearForgeReq", { GearUid: 9301 });
  assert(Number(eqGear1.stage) === 1 && Number(s.items["71"]) === 7500 && Number(s.items["63"]) === 350 && Number(s.items["6"] || 0) === 0, "fairy gear forge insufficient must reject without consume");
  // 3) 仙友升星（CSFairyStarUp）：消耗碎片、不足拒绝、推送最新仙友列表
  const starFairy = s.fairies.find(function (f) { return Number(f.cfgId) === equipFairyCfg; });
  assert(!!starFairy, "starter fairy present for star up");
  const starCfg = config.table("character_tbfairy").find(function (x) { return Number(x.id) === equipFairyCfg; });
  const starDebrisId = String(Number(starCfg.debris_id));
  const starBefore = { star: Number(starFairy.star) || 0, stage: Number(starFairy.starStage) || 0 };
  const starRowCur = config.table("character_tbfairystar").find(function (x) {
    return Number(x.group_id) === Number(starCfg.star_group) && Number(x.star_num) === starBefore.star && Number(x.star_stage) === starBefore.stage;
  });
  assert(!!starRowCur && Number(starRowCur.cost) > 0, "fairy star config row present");
  const starCost = Number(starRowCur.cost);
  s.items[starDebrisId] = 0;
  r = call("CSFairyStarUp", { CfgId: equipFairyCfg });
  assert(Number(starFairy.star) === starBefore.star && Number(starFairy.starStage) === starBefore.stage && !find(r, "SCFairyQuery"), "fairy star up insufficient debris rejected");
  s.items[starDebrisId] = starCost;
  r = call("CSFairyStarUp", { CfgId: equipFairyCfg });
  const expectStar = starBefore.stage >= 4 ? starBefore.star + 1 : starBefore.star;
  const expectStage = starBefore.stage >= 4 ? 0 : starBefore.stage + 1;
  assert((Number(s.items[starDebrisId]) || 0) === 0 && Number(starFairy.star) === expectStar && Number(starFairy.starStage) === expectStage, "fairy star up consumes debris and advances star/stage");
  const starQueryResp = find(r, "SCFairyQuery");
  assert(starQueryResp && (starQueryResp.obj.Fairies || []).some(function (f) {
    return Number(f.CfgId) === equipFairyCfg && Number(f.StarNum) === expectStar && Number(f.StarStage) === expectStage;
  }), "fairy star up pushes updated SCFairyQuery");
  log("仙友装备：穿脱/同部位替换/锻造扣费与不足拒绝/升星扣碎片");

  // 4) 宠物 5 协议：查询/升级/突破/洗炼/契约
  s.pets = s.pets || [];
  const pet1 = s.pets.find(function (p) { return Number(p.petId) === 1; });
  assert(!!pet1, "default pet 1 present");
  r = call("CSGetPetInfoReq", {});
  let petResp = find(r, "SCPetResp");
  assert(petResp && (petResp.obj.Pets || []).some(function (p) { return Number(p.PetId) === 1 && Number(p.Level) >= 1; }), "pet info returns persisted pet list");
  // 升级：材料不足拒绝，足够扣材料升级
  const lvRowPet = config.table("pet_tbpetlevel").filter(function (x) { return Number(x.group_id) === 101 && Number(x.level) === 2; })[0];
  const lvCostItem = String(lvRowPet.cost[0][0]);
  const lvCostNum = Number(lvRowPet.cost[0][1]);
  s.items[lvCostItem] = lvCostNum - 1;
  r = call("CSPetLevelUpReq", { PetId: 1 });
  assert(Number(pet1.level) === 1 && Number(s.items[lvCostItem]) === lvCostNum - 1, "pet level up insufficient cost must reject");
  s.items[lvCostItem] = lvCostNum;
  r = call("CSPetLevelUpReq", { PetId: 1 });
  assert(Number(pet1.level) === 2 && (Number(s.items[lvCostItem]) || 0) === 0 && Number(pet1.power) === Number(lvRowPet.power), "pet level up consumes cost and updates level/power");
  assert(find(r, "SCPetResp") && (find(r, "SCPetResp").obj.Pets || []).some(function (p) { return Number(p.PetId) === 1 && Number(p.Level) === 2; }), "pet level up response reflects level 2");
  // 突破：等级不足或材料不足拒绝，满足后扣材料提升境界
  pet1.level = 19;
  r = call("CSPetBreakthroughReq", { PetId: 1 });
  assert(Number(pet1.realm) === 1, "pet breakthrough below required level rejected");
  pet1.level = 20;
  const realmRowPet = config.table("pet_tbpetrealm").filter(function (x) { return Number(x.group_id) === 101 && Number(x.realm_lv) === 2; })[0];
  const realmCostItem = String(realmRowPet.cost[0][0]);
  const realmCostNum = Number(realmRowPet.cost[0][1]);
  const petPowerBefore = Number(pet1.power) || 0;
  s.items[realmCostItem] = 0;
  r = call("CSPetBreakthroughReq", { PetId: 1 });
  assert(Number(pet1.realm) === 1 && Number(s.items[realmCostItem] || 0) === 0, "pet breakthrough insufficient cost rejected");
  s.items[realmCostItem] = realmCostNum;
  r = call("CSPetBreakthroughReq", { PetId: 1 });
  assert(Number(pet1.realm) === 2 && (Number(s.items[realmCostItem]) || 0) === 0 && Number(pet1.power) === petPowerBefore + Number(realmRowPet.power), "pet breakthrough consumes cost and raises realm/power");
  // 洗炼：材料不足不改变属性，足够消耗并刷新洗炼属性
  const refineCostItem = "1905";
  s.items[refineCostItem] = 0;
  const refineBeforePet = JSON.stringify(pet1.refine || {});
  r = call("CSPetRefineReq", { PetId: 1, Advanced: false });
  assert(JSON.stringify(pet1.refine || {}) === refineBeforePet && Number(s.items[refineCostItem] || 0) === 0, "pet refine insufficient cost rejected");
  s.items[refineCostItem] = 1;
  r = call("CSPetRefineReq", { PetId: 1, Advanced: false });
  petResp = find(r, "SCPetResp");
  assert((Number(s.items[refineCostItem]) || 0) === 0 && Object.keys(pet1.refine || {}).length > 0, "pet refine consumes cost and writes refine attrs");
  assert(petResp && Object.keys((petResp.obj.Pets.find(function (p) { return Number(p.PetId) === 1; }) || {}).RefineAttrs || {}).length > 0, "pet refine response exposes RefineAttrs");
  // 契约：一次性，好感动增益按配置上限截断且重放不叠加
  pet1.contracted = false;
  pet1.favorability = 0;
  pet1.contractCount = 0;
  r = call("CSUpdatePetContractReq", { PetId: 1, FavorabilityGain: 9999 });
  assert(Number(first(r).Favorability) === 100 && first(r).Contracted === true && Number(pet1.favorability) === 100 && pet1.contracted === true, "pet contract clamps favorability to configured cap");
  r = call("CSUpdatePetContractReq", { PetId: 1, FavorabilityGain: 50 });
  assert(Number(first(r).Favorability) === 100 && Number(pet1.favorability) === 100, "pet contract replay must not add favorability");
  log("宠物：查询/升级/突破/洗炼/契约（扣费、门槛与幂等）");

  // 5) 宗门威望（CSPrestige*）：查询/峰主/任务奖励/宝箱/事件激活
  s.prestige = { value: 100000, maxValue: 100000, taskGroupId: 1001, boxRewardTime: Date.now() - 1000, events: {}, boxClaimCount: 0, peaks: {} };
  r = call("CSPrestigeQueryInfoReq", {});
  const prestigeResp = first(r);
  assert(Number(prestigeResp.CurValue) >= 100000 && Number(prestigeResp.CurTaskGroupId) === 1001, "prestige query returns current value/group");
  assert((prestigeResp.Peaks || []).length >= 5 && prestigeResp.Peaks.some(function (pk) { return Number(pk.PeakId) === 1001; }), "prestige query exposes 5 peaks");
  assert([8500, 8501, 8502, 8503, 8504].every(function (bid) {
    return (s.buildings || []).some(function (b) { return Number(b.id) === bid && Number(b.level) >= 1; });
  }), "peak buildings 8500-8504 initialized");
  // 峰主设置：合法仙友生效，一仙友仅占一峰，非法峰/未拥有仙友拒绝
  r = call("CSPrestigeSetPeakFairyReq", { PeakId: 1001, FairyId: equipFairyCfg });
  assert(find(r, "SCPrestigeSetPeakFairyResp") && Number(s.prestige.peaks["1001"]) === equipFairyCfg, "prestige set peak fairy persists");
  r = call("CSPrestigeSetPeakFairyReq", { PeakId: 1002, FairyId: equipFairyCfg });
  assert(Number(s.prestige.peaks["1002"]) === equipFairyCfg && Number(s.prestige.peaks["1001"]) === 0, "prestige fairy moves between peaks exclusively");
  r = call("CSPrestigeSetPeakFairyReq", { PeakId: 9999, FairyId: equipFairyCfg });
  assert(Number(s.prestige.peaks["1002"]) === equipFairyCfg && !s.prestige.peaks["9999"], "prestige invalid peak rejected");
  r = call("CSPrestigeSetPeakFairyReq", { PeakId: 1003, FairyId: 999999 });
  assert(Number(s.prestige.peaks["1003"] || 0) === 0, "prestige set peak unowned fairy rejected");
  // 任务奖励：未完成任务不可领，完成可领一次并推进任务组
  const grp1001 = config.table("task_tbtaskprestigegroup").find(function (g) { return Number(g.id) === 1001; });
  const prestigeTaskId = Number(grp1001.task_id[0]);
  const prestigeTask = (s.tasks || []).find(function (t) { return Number(t.taskId) === prestigeTaskId; });
  assert(!!prestigeTask, "prestige task seeded into task list");
  prestigeTask.status = 0; prestigeTask.progress = 0;
  r = call("CSPrestigeClaimTaskRewardReq", { TaskIds: [prestigeTaskId] });
  assert((first(r).TaskIds || []).length === 0 && Number(s.prestige.taskGroupId) === 1001, "prestige unfinished task reward rejected");
  prestigeTask.status = 1; prestigeTask.progress = 1;
  r = call("CSPrestigeClaimTaskRewardReq", { TaskIds: [prestigeTaskId] });
  assert((first(r).TaskIds || []).indexOf(prestigeTaskId) >= 0 && Number(prestigeTask.status) === 2, "prestige completed task reward claimed");
  assert(Number(first(r).CurTaskGroupId) === Number(grp1001.next_id || 1002) && Number(s.prestige.taskGroupId) === Number(grp1001.next_id || 1002), "prestige group advances after all tasks claimed");
  r = call("CSPrestigeClaimTaskRewardReq", { TaskIds: [prestigeTaskId] });
  assert((first(r).TaskIds || []).length === 0, "prestige duplicate task reward rejected");
  // 周游宝箱：冷却到期可领一次，冷却期内拒绝
  s.prestige.boxRewardTime = Date.now() - 1000;
  r = call("CSPrestigeClaimBoxRewardReq", {});
  assert((first(r).Reward || []).length > 0 && Number(first(r).NextBoxRewardTime) > Date.now(), "prestige box reward granted when due");
  r = call("CSPrestigeClaimBoxRewardReq", {});
  assert((first(r).Reward || []).length === 0 && Number(first(r).NextBoxRewardTime) > Date.now(), "prestige box reward rejected during cooldown");
  // 法则事件激活：扣材料并写持续/冷却时间，激活中与非法事件拒绝
  const hallB = (s.buildings || []).find(function (b) { return Number(b.id) === 1001; });
  if (hallB) hallB.level = Math.max(Number(hallB.level) || 1, 3);
  s.items["3"] = 100000;
  const i3BeforeEvent = Number(s.items["3"]);
  r = call("CSPrestigeActivateEventReq", { EventId: 1001 });
  const evResp = first(r);
  assert(evResp.Events && Number(evResp.Events.EventId) === 1001 && Number(evResp.Events.EndTime) > Date.now(), "prestige event activated");
  assert(Number(s.items["3"]) === i3BeforeEvent - 10, "prestige event consumes configured cost item");
  const evEnd = Number(evResp.Events.EndTime);
  r = call("CSPrestigeActivateEventReq", { EventId: 1001 });
  assert(Number(first(r).Events.EndTime) === evEnd && Number(s.items["3"]) === i3BeforeEvent - 10, "prestige active event cannot be re-activated");
  r = call("CSPrestigeActivateEventReq", { EventId: 999999 });
  assert(Number(first(r).Events.EventId) === 999999 && Number(first(r).Events.EndTime) === 0, "prestige invalid event rejected");
  log("威望：查询/聚灵峰初始化/峰主设置与互斥/任务奖励推进/宝箱冷却/法则事件扣费激活");

  // ---- growth_handlers.loginPushes ----
  const createGrowthHandlers = require("./lib/growth_handlers");
  const probeGrowth = createGrowthHandlers({
    store: store,
    config: config,
    proto: proto,
    fairyListObj: function(s) { return (s.fairies || []).map(function(f) { return { CfgId: Number(f.cfgId) || 0, Level: Number(f.level) || 1, Star: Number(f.star) || 0 }; }); },
    playerCombatScore: function() { return 10000; },
    fairyCfgById: function(id) { return config.table("character_tbfairy").find(function(x) { return Number(x.id) === Number(id); }) || null; },
    itemListObj: function() { return []; },
    itemListPush: function(s) { return { name: "SCItemListResp", obj: { RoleId: s && s.player ? s.player.roleId : 0, ItemList: [] } }; }
  });
  const pushes = probeGrowth.loginPushes(s, ctx);
  assert(pushes.length >= 18, "loginPushes should push full growth state frames, got " + pushes.length);
  const pushNames = pushes.map(function (x) { return x.name; });
  ["SCFairyQuery","SCPetResp","SCPetPatrolResp","SCQueryBuildingDuJieReward","SCBattleFormation","SCFightQueueQueryResp","SCSkinInfoResp","SCSkinMuseumInfoResp","SCSkinMuseumHideStatusQueryResp","SCTreasureListResp","SCShowChuanChengResp","SCZhiBaoBaseInfoResp"].forEach(function (nm) {
    assert(pushNames.indexOf(nm) >= 0, "loginPushes missing " + nm);
  });
  assert(pushNames.indexOf("SCQuerySingleBuildingDuJieResp") < 0, "loginPushes must never push SCQuerySingleBuildingDuJieResp (unconditional share popup)");
  pushes.forEach(function (frame) {
    assert(!!proto.idByName(frame.name), "loginPushes invalid proto frame " + frame.name);
    const buf = proto.encodeMessage(frame.name, frame.obj || {});
    const back = proto.decodeMessage(frame.name, buf);
    assert(back && typeof back === "object", "loginPushes frame encode/decode failed: " + frame.name);
  });
  // safePush catches errors with console.warn instead of throwing
  const origWarn = console.warn;
  let warnCount = 0;
  console.warn = function () { warnCount += 1; };
  let badPushes = null;
  try { badPushes = probeGrowth.loginPushes(null, ctx); } finally { console.warn = origWarn; }
  assert(Array.isArray(badPushes) && badPushes.length === 0 && warnCount > 0, "loginPushes should catch errors and console.warn");
  log("loginPushes 全量登录帧与容错日志");

  // 所有目标子系统至少保存过一次
  try { store.save(); } catch (e) { console.log("  [warn] save failed: " + e.message); }
  console.log("\nALL GROWTH / PROGRESSION CHECKS PASSED (" + saveKey + ")");
});
