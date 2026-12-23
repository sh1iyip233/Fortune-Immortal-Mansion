"use strict";
/*
 * In-process regression test for the limited-time mini-games and guild spirit
 * pool / blessing subsystems. Drives the real dispatch table with a real save
 * and validates every response through protobuf encode/decode.
 *
 * Usage: node test_activity_minigames.js
 */

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

const saveKey = "u_" + (940000000 + Math.floor(Math.random() * 5000000)) + "_s_1";
const userId = Number(saveKey.split("_")[1]);

const ctx = {
  log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
  journal: function () {}
};

store.runWithSave(saveKey, function () {
  const s = store.loadSave(saveKey, { userId: userId, serverId: 1, roleId: userId, name: "运营测试" });
  const called = new Set();

  function call(name, body) {
    called.add(name);
    const responses = handlers.handle(ctx, { name: name, body: body || {} });
    assert(Array.isArray(responses) && responses.length > 0, name + " returned no responses (explicit=" + handlers.isExplicit(name) + ")");
    assert(handlers.isExplicit(name), name + " is not explicitly dispatched");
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
  function pushInfo(r, activityId) {
    const push = find(r, "SCNotifyActivityInfo") || r.find(function (x) { return x.name === "SCNotifyActivityInfo"; });
    if (!push) return null;
    return (push.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === Number(activityId); }) || null;
  }

  // ================= 1) 元宝树（活动 360，act_type 80）=================
  s.items["1000020"] = 1000;
  let r = call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 1 });
  let resp = first(r);
  assert((resp.Items || []).length > 0, "money tree commit yielded no items");
  assert(!resp.IsJuBaoPenHit, "money tree unexpectedly hit pity on first commit");
  assert(Number(s.items["1000020"]) === 980, "money tree did not consume use_times*20 cost items: " + s.items["1000020"]);
  let info = pushInfo(r, 360);
  assert(info && info.MTreeActInfo, "money tree info missing MTreeActInfo");
  assert(Number(info.MTreeActInfo.MTreeList[0].CfgId) === 10001, "money tree initial CfgId mismatch");
  assert(Number(info.MTreeActInfo.MTreeList[0].Progress) === 1, "money tree progress not persisted");
  assert(Number(info.MTreeActInfo.DailyScore) === 20, "money tree daily score not accumulated");
  assert(info.MTreeActInfo.RewardHistoryUnRead && Object.keys(info.MTreeActInfo.RewardHistoryUnRead).length > 0, "money tree unread reward history missing");
  r = call("CSQeuryJuBaoPenReq", { ActivityId: 360 });
  assert(Number(first(r).Points) === 20, "JuBaoPen points mismatch: " + first(r).Points);
  for (let i = 0; i < 4; i++) call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 1 });
  r = call("CSActTakeMoneyTreeDailyRewardReq", { ActivityId: 360 });
  assert((first(r).Items || []).length > 0, "money tree daily reward not granted at 100 score");
  info = pushInfo(r, 360);
  assert(info && Number(info.MTreeActInfo.DailyScoreRewardTaken) === 100, "money tree daily reward tier not marked");
  r = call("CSActTakeMoneyTreeDailyRewardReq", { ActivityId: 360 });
  assert((first(r).Items || []).length === 0, "money tree daily reward granted twice");
  r = call("CSActMoneyTreeCheckRewardHistoryReq", { ActivityId: 360 });
  assert(r[0].name === "SCActMoneyTreeCheckRewardHistoryResp", "money tree history response name mismatch");
  info = pushInfo(r, 360);
  assert(info && Object.keys(info.MTreeActInfo.RewardHistoryUnRead).length === 0, "money tree history not marked read");
  assert(Object.keys(info.MTreeActInfo.RewardHistoryRead).length > 0, "money tree read history missing");
  // 再提交 15 次（累计 20 次 = use_times）后切换到珍稀树 10002。
  for (let i = 0; i < 15; i++) r = call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 1 });
  info = pushInfo(r, 360);
  assert(Number(info.MTreeActInfo.MTreeList[0].CfgId) === 10002 && Number(info.MTreeActInfo.MTreeList[0].LastTreeCfgId) === 10001, "money tree did not switch to type-2 tree after use_times commits");
  assert(Number(info.MTreeActInfo.MTreeList[0].Progress) === 0, "money tree progress did not reset after switch");
  log("元宝树：提交扣道具/聚宝盆积分/每日奖励/历史已读/树形态切换");

  // ================= 2) 赐福/福袋（活动 1080501，act_type 90）=================
  s.items["2"] = 5000;
  s.items["1001002"] = 10000;
  r = call("CSActivityCiFuLotteryReq", { ConfigId: 1080501, IsFree: true, LotteryCount: 1 });
  resp = first(r);
  assert(resp.ConfigId === 1080501 && (resp.Items || []).length > 0, "cifu free lottery gave no rewards");
  assert(Object.keys(resp.CiFuConfigIds || {}).length === 1, "cifu lottery did not fill a blessing slot");
  info = pushInfo(r, 1080501);
  assert(info && info.CiFuInfo && Number(info.CiFuInfo.UsedFreeCount) === 1 && Number(info.CiFuInfo.FreeCount) === 1, "cifu free count mismatch");
  assert(Number(info.ProgressDict.CiFuScore) === 5, "cifu free draw score mismatch: " + info.ProgressDict.CiFuScore);
  r = call("CSActivityCiFuLotteryReq", { ConfigId: 1080501, IsFree: false, LotteryCount: 1 });
  resp = first(r);
  assert((resp.Items || []).length > 0 && resp.LotteryCount === 1, "cifu paid lottery failed");
  info = pushInfo(r, 1080501);
  assert(info && Number(info.ProgressDict.CiFuScore) === 15, "cifu paid score not accumulated");
  // 再抽 10 次使 CiFuScore 达到 115，验证进度档位领奖。
  for (let i = 0; i < 10; i++) r = call("CSActivityCiFuLotteryReq", { ConfigId: 1080501, IsFree: false, LotteryCount: 1 });
  const cifuInfo = pushInfo(r, 1080501);
  assert(cifuInfo && Number(cifuInfo.ProgressDict.CiFuScore) >= 100, "cifu progress score below 100");
  r = call("CSGetActivityRewardReq", { ActivityId: 1080501, RewardId: 100 });
  assert((first(r).Items || []).length > 0, "cifu progress reward 100 not granted");
  r = call("CSGetActivityRewardReq", { ActivityId: 1080501, RewardId: 100 });
  assert((first(r).Items || []).length === 0, "cifu progress reward granted twice");
  // 购买槽内赐福并取消另一槽。
  const slots = (pushInfo(r, 1080501).CiFuInfo.CiFuConfigIds || []).map(Number);
  const buyIdx = slots.findIndex(function (v) { return v > 0; });
  assert(buyIdx >= 0, "cifu has no blessing slot to purchase");
  r = call("CSActivityCifuBuyCifuReq", { ConfigId: 1080501, CifuIndex: buyIdx });
  assert(Number(first(r).CiFuConfigID) > 0 && (first(r).Items || []).length > 0, "cifu buy blessing failed");
  const afterSlots = (pushInfo(r, 1080501).CiFuInfo.CiFuConfigIds || []).map(Number);
  assert(Number(afterSlots[buyIdx]) === 0, "cifu purchased blessing slot not cleared");
  const cancelIdx = afterSlots.findIndex(function (v) { return v > 0; });
  assert(cancelIdx >= 0, "cifu has no second slot to cancel");
  r = call("CSActivityCiFuCancelCiFuReq", { ConfigId: 1080501, CifuIndex: cancelIdx });
  assert(Number(first(r).CifuIndex) === cancelIdx, "cifu cancel blessing response mismatch");
  assert(Number((pushInfo(r, 1080501).CiFuInfo.CiFuConfigIds || [])[cancelIdx]) === 0, "cifu cancelled slot not cleared");
  // 福袋：抽奖掉落是概率事件，这里直接写入状态后验证购买/取消两个协议。
  s.activities["1080501"].data.ciFu.fuDaiConfigId = 2;
  r = call("CSActivityCifuBuyFuDaiReq", { ConfigId: 1080501 });
  assert(Number(first(r).FuDaiConfigID) === 2 && (first(r).Items || []).length > 0, "cifu buy lucky bag failed");
  assert(Number(pushInfo(r, 1080501).CiFuInfo.FuDaiConfigId) === 0, "cifu lucky bag not cleared after buy");
  s.activities["1080501"].data.ciFu.fuDaiConfigId = 1;
  r = call("CSActivityCiFuCancelFuDaiReq", { ConfigId: 1080501 });
  assert(Number(pushInfo(r, 1080501).CiFuInfo.FuDaiConfigId) === 0, "cifu lucky bag not cleared after cancel");
  log("赐福：免费/付费抽奖、赐福槽购买取消、福袋购买取消、进度档位奖励");

  // ================= 3) 活动开箱/造化莲台（活动 106031，act_type 61）=================
  s.items["122"] = 10;
  s.items["2"] = 1000;
  r = call("CSActivityOpenBoxRefreshReq", { ActivityId: 106031 });
  assert(Number(s.items["2"]) === 700, "openbox initial refresh should consume 300 refresh item (left=" + s.items["2"] + ")");
  info = pushInfo(r, 106031);
  assert(info && info.OpenBoxInfo && (info.OpenBoxInfo.Items || []).length === 9, "openbox info did not seed 9 lotus slots");
  assert(info.OpenBoxInfo.Items.every(function (it) { return Number(it.ItemId) === 0 && Number(it.RewardConfigId) > 0; }), "openbox slots should be unopened with configured box");
  let openCount = 0;
  for (let i = 0; i < 5; i++) {
    const idx = Number(info.OpenBoxInfo.Items[i].Index);
    r = call("CSActivityOpenBoxOpenReq", { ActivityId: 106031, Index: idx });
    assert((first(r).Items || []).length > 0, "openbox open slot " + idx + " gave no reward");
    info = pushInfo(r, 106031);
    assert(Number(info.OpenBoxInfo.Items[i].ItemId) > 0, "openbox slot not marked opened");
    openCount = Number(info.OpenBoxInfo.OpenBoxCount);
  }
  assert(openCount === 5, "openbox OpenBoxCount mismatch: " + openCount);
  // 重复打开同一格不加奖励。
  r = call("CSActivityOpenBoxOpenReq", { ActivityId: 106031, Index: Number(info.OpenBoxInfo.Items[0].Index) });
  assert((first(r).Items || []).length === 0, "openbox allowed reopening an opened slot");
  r = call("CSGetActivityRewardReq", { ActivityId: 106031, RewardId: 5 });
  assert((first(r).Items || []).length > 0, "openbox progress reward 5 not granted");
  r = call("CSGetActivityRewardReq", { ActivityId: 106031, RewardId: 5 });
  assert((first(r).Items || []).length === 0, "openbox progress reward granted twice");
  // 未开启满 9 格仍需消耗刷新道具；刷新后重置 9 格但保留累计进度。
  r = call("CSActivityOpenBoxRefreshReq", { ActivityId: 106031 });
  assert(Number(s.items["2"]) === 400, "openbox second refresh cost mismatch: " + s.items["2"]);
  info = pushInfo(r, 106031);
  assert(info.OpenBoxInfo.Items.every(function (it) { return Number(it.ItemId) === 0; }), "openbox refresh did not reset slots");
  assert(Number(info.OpenBoxInfo.OpenBoxCount) === 5, "openbox refresh lost cumulative open count");
  // 刷新道具不足时拒绝。
  s.items["2"] = 100;
  r = call("CSActivityOpenBoxRefreshReq", { ActivityId: 106031 });
  assert(Number(s.items["2"]) === 100, "openbox refresh consumed item without enough cost");
  log("活动开箱：9格初始化、开格发奖与累计进度、重复开格拒绝、刷新扣道具与重置、进度档位奖励");

  console.log("\nALL ACTIVITY MINIGAME CHECKS PASSED (" + called.size + " protocols called)");
  try { console.log("  covered: " + Array.from(called).sort().join(", ")); } catch (e) {}
});
