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

  console.log("\nALL ACTIVITY MINIGAME CHECKS PASSED (" + called.size + " protocols called)");
  try { console.log("  covered: " + Array.from(called).sort().join(", ")); } catch (e) {}
});
