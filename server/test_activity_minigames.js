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
  // 客户端实际发送的通用历史已读请求 CSActCheckRewardHistoryReq 也接入元宝树。
  r = call("CSActCheckRewardHistoryReq", { ActivityId: 360 });
  assert(r[0].name === "SCActCheckRewardHistoryResp", "generic check history response name mismatch");
  info = pushInfo(r, 360);
  assert(info && Object.keys(info.MTreeActInfo.RewardHistoryUnRead).length === 0, "generic history request did not clear unread");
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
  assert(info.OpenBoxInfo.Items.map(function (it) { return Number(it.Index); }).join(",") === "1,2,3,4,5,6,7,8,9", "openbox slot Index must be 1-based (client Lotus1..9)");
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
  // 一键全开（Index=-1）：开启全部未开宝莲，按未开数量扣费。
  s.items["122"] = 20;
  r = call("CSActivityOpenBoxOpenReq", { ActivityId: 106031, Index: -1 });
  info = pushInfo(r, 106031);
  assert((first(r).Items || []).length === 9, "openbox open-all reward count mismatch: " + (first(r).Items || []).length);
  assert(info.OpenBoxInfo.Items.every(function (it) { return Number(it.ItemId) !== 0; }), "openbox open-all did not open every slot");
  assert(Number(info.OpenBoxInfo.OpenBoxCount) === 14, "openbox open-all open count mismatch: " + info.OpenBoxInfo.OpenBoxCount);
  assert(Number(s.items["122"]) === 11, "openbox open-all cost mismatch: " + s.items["122"]);
  // 已全部开启时再一键全开不扣费不发奖。
  r = call("CSActivityOpenBoxOpenReq", { ActivityId: 106031, Index: -1 });
  assert((first(r).Items || []).length === 0 && Number(s.items["122"]) === 11, "openbox open-all allowed when all opened");
  log("活动开箱：9格初始化、开格发奖与累计进度、重复开格拒绝、刷新扣道具与重置、一键全开、进度档位奖励");

  // ================= 4) 炸弹寻宝（活动 1092301，act_type 100）=================
  s.items["1001006"] = 100;
  r = call("CSActBombBlockV2Req", { ActivityId: 1092301, Pos: 1, Quick: false });
  resp = first(r);
  assert(resp.RoundResult && resp.RoundResult.length >= 1 && resp.RoundResult[0].Grids.length >= 1, "bomb block yielded no round result");
  assert(Number(resp.RoundResult[0].Grids[0].Pos) === 1, "bomb block first grid pos mismatch");
  assert(resp.BombInfo && resp.BombInfo.BlockItems.length >= 1, "bomb board did not record revealed tile");
  assert(Number(resp.BombInfo.ConsumedItemCount) === 1, "bomb consumed count mismatch");
  assert(Number(s.items["1001006"]) === 99, "bomb did not consume cost item");
  assert(Number(pushInfo(r, 1092301).ProgressDict.Score) >= 1, "bomb progress score not incremented");
  // 重复点击同一格不扣道具。
  r = call("CSActBombBlockV2Req", { ActivityId: 1092301, Pos: 1, Quick: false });
  assert(first(r).RoundResult.length === 0 && Number(s.items["1001006"]) === 99, "bomb allowed clicking a revealed tile");
  // 逐格点完整个 36 格棋盘（炸弹连锁会提前揭开额外格子）。
  let bombGuard = 0;
  let reachedEnd = false;
  let lastBlock = r;
  while (bombGuard++ < 80) {
    const cur = pushInfo(lastBlock, 1092301);
    if (!cur || !cur.BombInfo) break;
    if (cur.BombInfo.BlockItems.length >= 36) { reachedEnd = true; break; }
    const revealed = {};
    cur.BombInfo.BlockItems.forEach(function (b) { revealed[Number(b.Pos)] = true; });
    let pos = 0;
    for (let p = 1; p <= 36; p++) { if (!revealed[p]) { pos = p; break; } }
    if (!pos) { reachedEnd = true; break; }
    lastBlock = call("CSActBombBlockV2Req", { ActivityId: 1092301, Pos: pos, Quick: false });
    if (first(lastBlock).IsEnd) { reachedEnd = true; break; }
  }
  assert(reachedEnd, "bomb board did not complete after clicking all tiles");
  const bombDoneResp = first(lastBlock);
  assert(bombDoneResp.IsEnd === true, "bomb final response IsEnd not set");
  assert(bombDoneResp.BombInfo && bombDoneResp.BombInfo.BlockItems.length === 36, "bomb final response should carry completed 36-tile board");
  assert(Number(bombDoneResp.BombInfo.FinishedCount) >= 1, "bomb response FinishedCount not incremented");
  const bombDone = pushInfo(lastBlock, 1092301);
  assert(bombDone && bombDone.BombInfo.BlockItems.length === 0, "bomb activity info should reset board after finished round");
  assert(Number(bombDone.BombInfo.FinishedCount) >= 1, "bomb FinishedCount not incremented");
  assert(Number(bombDone.ProgressDict.Score) >= 10, "bomb progress score lower than 10 after full board");
  // 新的一盘在下次点击时自动重置。
  const beforeNew = Number(s.items["1001006"]);
  r = call("CSActBombBlockV2Req", { ActivityId: 1092301, Pos: 2, Quick: false });
  assert(first(r).IsEnd === false && Number(first(r).BombInfo.BlockItems.length) < 36, "bomb board did not reset for next round");
  assert(Number(s.items["1001006"]) === beforeNew - 1, "bomb new round cost not consumed");
  // 进度档位奖励（score >= 10 档：item 60 x10）。
  r = call("CSGetActivityRewardReq", { ActivityId: 1092301, RewardId: 10 });
  assert((first(r).Items || []).length > 0, "bomb progress reward 10 not granted");
  r = call("CSGetActivityRewardReq", { ActivityId: 1092301, RewardId: 10 });
  assert((first(r).Items || []).length === 0, "bomb progress reward granted twice");
  // 宝箱合成：每 3 个低级宝箱合成 1 个高级宝箱（1001007 -> 1001008；1001008 -> 1001009/1001010）。
  s.items["1001007"] = 10;
  const before1008 = Number(s.items["1001008"]) || 0;
  r = call("CSActBombCombineChestReq", { ActivityId: 1092301, ItemId: 1001007, ItemCount: 3 });
  const comb3 = first(r).Items || [];
  assert(comb3.length > 0 && comb3.reduce(function (a, it) { return a + Number(it.ItemNum || 0); }, 0) === 1 && Number(s.items["1001007"]) === 7, "bomb combine 3->1 failed");
  assert(comb3.every(function (it) { return Number(it.ItemId) === 1001008; }), "bomb combine 1001007 wrong output");
  assert(Number(s.items["1001008"]) === before1008 + 1, "bomb combine output not added to inventory");
  // 非 3 倍数不合成且不消耗。
  r = call("CSActBombCombineChestReq", { ActivityId: 1092301, ItemId: 1001007, ItemCount: 2 });
  assert((first(r).Items || []).length === 0 && Number(s.items["1001007"]) === 7, "bomb combine accepted non-multiple input");
  s.items["1001008"] = Math.max(6, Number(s.items["1001008"]) || 0);
  const before1008b = Number(s.items["1001008"]);
  r = call("CSActBombCombineChestReq", { ActivityId: 1092301, ItemId: 1001008, ItemCount: 6 });
  const comb2 = first(r).Items || [];
  assert(comb2.reduce(function (a, it) { return a + Number(it.ItemNum || 0); }, 0) === 2, "bomb combine 1001008 6->2 failed");
  assert((Number(s.items["1001008"]) || 0) === before1008b - 6, "bomb combine 1001008 input not consumed: got " + s.items["1001008"] + " expected " + (before1008b - 6));
  assert(comb2.every(function (it) { return Number(it.ItemId) === 1001009 || Number(it.ItemId) === 1001010; }), "bomb combine 1001008 wrong output");
  // 无效合成输入不消耗道具。
  s.items["123456"] = 3;
  r = call("CSActBombCombineChestReq", { ActivityId: 1092301, ItemId: 123456, ItemCount: 3 });
  assert((first(r).Items || []).length === 0 && Number(s.items["123456"]) === 3, "bomb combine unknown item consumed inventory");
  // 开启魂匣（func_type=9）：按 item_tblevelgift 发放该档位全部奖励。
  s.items["1001007"] = 2;
  r = call("CSUseItemReq", { ItemId: 1001007, Count: 1 });
  const openResp = first(r);
  const openMap = {};
  (openResp.RewardItems || []).forEach(function (it) { openMap[Number(it.ItemId)] = (openMap[Number(it.ItemId)] || 0) + Number(it.ItemNum); });
  assert(Number(s.items["1001007"]) === 1, "bomb treasure use did not consume item");
  assert(openMap[80007] === 1 && openMap[2102] === 1 && openMap[1000229] === 3, "bomb treasure 1001007 reward mismatch: " + JSON.stringify(openResp.RewardItems));
  log("炸弹：点击扣道具/重复点击拒绝/连锁揭格/36格结算/自动开新盘/进度奖励/宝箱合成/魂匣开启");

  // ================= 5) 大富翁（活动 107011，act_type 63）=================
  s.items["990033"] = 100;
  s.items["990034"] = 100;
  r = call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 0 });
  resp = first(r);
  assert((resp.Logs || []).length === 1, "monopoly roll returned no logs");
  let log0 = resp.Logs[0];
  assert(Number(log0.FromPos) === 1 && Number(log0.FinalPos) >= 2 && Number(log0.FinalPos) <= 7, "monopoly first roll position mismatch");
  assert(Number(log0.DicePoint) >= 1 && Number(log0.DicePoint) <= 6, "monopoly dice out of range");
  assert(Number(log0.TotalMoved) === Number(log0.DicePoint), "monopoly TotalMoved mismatch");
  assert(Number(s.items["990033"]) === 99, "monopoly did not consume cost1 dice item");
  info = pushInfo(r, 107011);
  assert(info && info.MonopolyInfo && Number(info.MonopolyInfo.CurrentPos) === Number(log0.FinalPos), "monopoly info CurrentPos mismatch");
  assert((info.MonopolyInfo.BlockExp || []).length === 27, "monopoly BlockExp array length should be 27");
  assert(Number(info.MonopolyInfo.TotalDiceCount) === 1 && Number(info.MonopolyInfo.TotalMoved) === Number(log0.TotalMoved), "monopoly total dice/moved mismatch");
  // 使用固定点数骰子（cost2）走 6 点。
  const posBeforeFixed = Number(info.MonopolyInfo.CurrentPos);
  r = call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 6 });
  log0 = first(r).Logs[0];
  assert(Number(log0.DicePoint) === 6, "monopoly fixed dice point not honored");
  assert(Number(log0.FinalPos) === ((posBeforeFixed - 1 + 6) % 26) + 1, "monopoly fixed roll position mismatch");
  assert(Number(s.items["990034"]) === 99, "monopoly did not consume cost2 fixed dice item");
  // 越过起点（从 25 掷 5 点 -> 过起点回到 4 并触发 PassingGo）。
  s.activities["107011"].data.monopoly.currentPos = 25;
  const beforeEndReward = Number(s.items["2"]) || 0;
  r = call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 5 });
  log0 = first(r).Logs[0];
  assert(Number(log0.FinalPos) === 4, "monopoly wrap final pos mismatch: " + log0.FinalPos);
  assert((log0.Rewards || []).some(function (rw) { return rw.PassingGo === true && (rw.Items || []).length > 0; }), "monopoly passing-go reward missing");
  assert(Number(s.items["2"]) > beforeEndReward, "monopoly passing-go end_reward not granted");
  // 多次掷骰累积 TotalMoved 并领取进度档位奖励（100 步 -> 80007 x10）。
  for (let i = 0; i < 20; i++) r = call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 6 });
  info = pushInfo(r, 107011);
  assert(info && Number(info.MonopolyInfo.TotalMoved) >= 100, "monopoly TotalMoved below 100: " + (info && info.MonopolyInfo.TotalMoved));
  r = call("CSGetActivityRewardReq", { ActivityId: 107011, RewardId: 100 });
  assert((first(r).Items || []).length > 0, "monopoly progress reward 100 not granted");
  r = call("CSGetActivityRewardReq", { ActivityId: 107011, RewardId: 100 });
  assert((first(r).Items || []).length === 0, "monopoly progress reward granted twice");
  log("大富翁：随机/固定骰子扣道具、环形前进与过起点奖励、格子经验/抽奖/事件落档、进度档位奖励");

  // ================= 6) 宾果（活动 389，act_type 81）=================
  // group 35 -> task 8310005 (task_type 9900001 [1]，新号直接满足)。
  r = call("CSActGetBingoTaskReawrdReq", { ActivityId: 389, GroupIds: [35] });
  resp = first(r);
  assert((resp.Items || []).length > 0 && (resp.GroupIds || []).map(Number).indexOf(35) >= 0, "bingo task 35 reward not granted");
  const bingoTask = (s.tasks || []).find(function (t) { return Number(t.taskId) === 8310005; });
  assert(bingoTask && Number(bingoTask.status) === 2, "bingo task not marked Received in task list");
  r = call("CSActGetBingoTaskReawrdReq", { ActivityId: 389, GroupIds: [35] });
  assert((first(r).Items || []).length === 0 && (first(r).GroupIds || []).length === 0, "bingo task reward granted twice");
  // 未完成任务（group 31 -> task 8310001 竞技场战斗 20 场）不可领取。
  r = call("CSActGetBingoTaskReawrdReq", { ActivityId: 389, GroupIds: [31] });
  assert((first(r).Items || []).length === 0, "bingo incomplete task was granted");
  // 连线/灯笼奖励：reward_id 19 需要 group 31/32/33 任务都已是 Received。
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 19 });
  assert((first(r).Items || []).length === 0, "bingo lantern reward granted before line complete");
  [8310001, 8310002, 8310003].forEach(function (tid) {
    const t = (s.tasks || []).find(function (x) { return Number(x.taskId) === tid; });
    if (t) t.status = 2; else s.tasks.push({ taskId: tid, progress: 1, status: 2, createTime: Date.now(), expiredTime: 0, order: 500 });
  });
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 19 });
  assert((first(r).Items || []).length > 0, "bingo lantern reward 19 not granted after line complete");
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 19 });
  assert((first(r).Items || []).length === 0, "bingo lantern reward granted twice");
  log("宾果：格子任务领奖写入 Received、重复/未完成拒绝、连线灯笼奖励前置校验与一次性领奖");

  // ================= 7) 方块探宝（活动 91001，act_type 51）=================
  s.items["990016"] = 100;
  const blockBefore63 = Number(s.items["63"]) || 0;
  const blockBefore64 = Number(s.items["64"]) || 0;
  r = call("CSActivityBlockSetBigRewardReq", { ActivityId: 91001, LevelReward: 63, DefaultLevelReward: true });
  info = pushInfo(r, 91001);
  assert(info && info.BlockInfo && Number(info.BlockInfo.LevelReward) === 63 && info.BlockInfo.DefaultLevelReward === true, "block big reward not stored");
  assert(Number(info.BlockInfo.CurrentLevel) === 1 && info.BlockInfo.Start === false, "block initial level/start mismatch");
  r = call("CSActivityBlockSetBigRewardReq", { ActivityId: 91001, LevelReward: 99999, DefaultLevelReward: false });
  info = pushInfo(r, 91001);
  assert(Number(info.BlockInfo.LevelReward) === 63, "block accepted invalid big reward id");
  // 未 Start 时点击方块应被拒绝且不扣道具。
  r = call("CSActivityBlockBlockReq", { ActivityId: 91001, Pos: 1 });
  assert(Number(first(r).Item.ItemId) === 0 && Number(s.items["990016"]) === 100, "block allowed click before start");
  r = call("CSActivityBlockStartReq", { ActivityId: 91001 });
  assert(pushInfo(r, 91001).BlockInfo.Start === true, "block start not persisted");
  // 未揭出大奖前不能进入下一层。
  r = call("CSActivityBlockNextLevelReq", { ActivityId: 91001 });
  assert(Number(pushInfo(r, 91001).BlockInfo.CurrentLevel) === 1, "block advanced level before big reward revealed");
  r = call("CSActivityBlockBlockReq", { ActivityId: 91001, Pos: 1 });
  resp = first(r);
  assert(resp.IsBigReward === true && Number(resp.Item.ItemId) === 63 && Number(resp.Item.ItemNum) === 80, "block big reward tile payout mismatch");
  assert(Number(s.items["990016"]) === 99, "block click did not consume cost item");
  assert(Number(s.items["63"]) === blockBefore63, "block reward granted before store claim");
  info = pushInfo(r, 91001);
  assert(info.BlockInfo.BlockItems.length === 1 && info.BlockInfo.StoreItems.length === 1 && Number(info.BlockInfo.ConsumedItemCount) === 1, "block state after big tile mismatch");
  r = call("CSActivityBlockBlockReq", { ActivityId: 91001, Pos: 2 });
  resp = first(r);
  assert(resp.IsBigReward === false && Number(resp.Item.ItemId) === 64 && Number(resp.Item.ItemNum) === 2, "block normal tile reward mismatch");
  r = call("CSActivityBlockBlockReq", { ActivityId: 91001, Pos: 2 });
  assert(Number(first(r).Item.ItemId) === 0 && Number(s.items["990016"]) === 98, "block allowed clicking same tile twice");
  // 领取 StoreItems 并清空。
  r = call("CSActivityBlockGetStoreReward1Req", { ActivityId: 91001 });
  assert((first(r).Items || []).length === 2, "block store claim items mismatch");
  assert(Number(s.items["63"]) === blockBefore63 + 80 && Number(s.items["64"]) === blockBefore64 + 2, "block store rewards not added to inventory");
  info = pushInfo(r, 91001);
  assert(info.BlockInfo.StoreItems.length === 0 && info.BlockInfo.RewardedItems.length === 2, "block store not cleared after claim");
  r = call("CSActivityBlockGetStoreReward1Req", { ActivityId: 91001 });
  assert((first(r).Items || []).length === 0, "block store claimed twice");
  // 进入下一层并推进到第 5 层领取进度奖励。
  r = call("CSActivityBlockNextLevelReq", { ActivityId: 91001 });
  info = pushInfo(r, 91001);
  assert(Number(info.BlockInfo.CurrentLevel) === 2 && info.BlockInfo.Start === false && info.BlockInfo.BlockItems.length === 0, "block next level failed");
  for (let lvl = 3; lvl <= 5; lvl++) {
    call("CSActivityBlockStartReq", { ActivityId: 91001 });
    call("CSActivityBlockBlockReq", { ActivityId: 91001, Pos: 1 });
    r = call("CSActivityBlockNextLevelReq", { ActivityId: 91001 });
  }
  info = pushInfo(r, 91001);
  assert(Number(info.BlockInfo.CurrentLevel) === 5, "block did not advance to level 5: " + info.BlockInfo.CurrentLevel);
  r = call("CSGetActivityRewardReq", { ActivityId: 91001, RewardId: 5 });
  assert((first(r).Items || []).length > 0, "block goal progress reward 5 not granted");
  r = call("CSGetActivityRewardReq", { ActivityId: 91001, RewardId: 5 });
  assert((first(r).Items || []).length === 0, "block goal progress reward granted twice");
  log("方块：自选大奖、开始/点格扣道具/重复拒绝、商店奖励领取、下一层推进、进度档位奖励");

  // ================= 8) 云游（CSActivityYunYouFinishReq）=================
  r = call("CSActivityYunYouFinishReq", { payload: JSON.stringify({ step: 1, from: "test" }) });
  assert(r[0].name === "SCActivityYunYouInfoNotify", "yunyou response name mismatch");
  assert(s.yunyou && Number(s.yunyou.finishCount) === 1, "yunyou finish count not persisted");
  assert(String(s.yunyou.lastPayload).indexOf("step") >= 0, "yunyou payload not recorded");
  assert(s.yunyou.lastParsed && Number(s.yunyou.lastParsed.step) === 1, "yunyou json payload not parsed");
  r = call("CSActivityYunYouFinishReq", { payload: "plain" });
  assert(Number(s.yunyou.finishCount) === 2, "yunyou second finish not counted");
  log("云游：完成请求显式派发与响应、payload 落档解析");

  // ================= 9) 仙门灵池 / 赐福 / 莲花 =================
  s.items["2"] = Math.max(Number(s.items["2"]) || 0, 100000);
  s.items["3"] = Math.max(Number(s.items["3"]) || 0, 100000);
  r = call("CSCreateGuildReq", { GuildName: "灵池" + String(userId).slice(-4) });
  assert(Number(first(r).Result) === 0 && s.guild, "spirit pool test guild creation failed: " + JSON.stringify(first(r)));
  r = call("CSSpiritPoolInfoNewReq", { RoleId: userId });
  resp = first(r);
  assert(resp.Exp === 0 && (resp.BlessingStructList || []).length === 0 && resp.Anonymous === false, "spirit pool initial info mismatch");
  assert(Number(resp.RewardCfg) === 1, "spirit pool initial reward config should be level 1");
  // 发送三类赐福（pay/normal），每次增加灵池经验。
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 6 });
  const uid6 = Number(first(r).BlessingUniqueId);
  assert(uid6 > 0, "send bless cfg 6 failed");
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 98 });
  const uid98 = Number(first(r).BlessingUniqueId);
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 10001 });
  const uidNormal = Number(first(r).BlessingUniqueId);
  assert(uid98 > uid6 && uidNormal > uid98, "blessing unique ids not increasing");
  r = call("CSSpiritPoolGetExpNewReq", { RoleId: userId });
  assert(Number(first(r).Exp) === 260, "spirit pool exp mismatch (expected 50+200+10): " + first(r).Exp);
  r = call("CSSpiritPoolGetExpReq", { RoleId: userId });
  assert(Number(first(r).Exp) === 260, "old spirit pool exp request mismatch");
  r = call("CSSpiritPoolGetBlessingNewReq", { RoleId: userId });
  assert((first(r).BlessingStructList || []).length === 3 && (first(r).RecordBlessingStructList || []).length === 0, "spirit pool blessing lists mismatch");
  assert(Number(first(r).BlessingStructList[0].UniqueId) === uid6 && Number(first(r).BlessingStructList[0].CfgId) === 6, "blessing struct fields mismatch");
  r = call("CSSpiritPoolGetBlessingReq", { RoleId: userId });
  assert((first(r).BlessingStructList || []).length === 3, "old spirit pool blessing request mismatch");
  // 匿名开关（新旧协议）。
  r = call("CSSpiritPoolAnonymousNewReq", { RoleId: userId, Anonymous: true });
  assert(first(r).Anonymous === true, "spirit pool anonymous new not set");
  r = call("CSSpiritPoolInfoReq", { RoleId: userId });
  assert(first(r).Anonymous === true && Number(first(r).Exp) === 260, "spirit pool info not reflecting anonymous/exp");
  r = call("CSSpiritPoolAnonymousReq", { RoleId: userId, Anonymous: false });
  assert(first(r).Anonymous === false, "spirit pool old anonymous not cleared");
  // 单个领取（uid6 为 pay 类型），领取后进入付费记录。
  r = call("CSBlessingTakeNewReq", { RoleId: userId, BlessingUniqueId: uid6 });
  resp = first(r);
  assert(Number(resp.BlessingUniqueId) === uid6 && Object.keys(resp.Rewards || {}).length > 0, "blessing take new gave no rewards");
  r = call("CSBlessingTakeNewReq", { RoleId: userId, BlessingUniqueId: uid6 });
  assert(Object.keys(first(r).Rewards || {}).length === 0, "blessing taken twice");
  r = call("CSSpiritPoolGetPayRecordReq", { RoleId: userId, Cnt: 10 });
  assert((first(r).PayRecordList || []).length === 1 && Number(first(r).PayRecordList[0].CfgId) === 6, "spirit pool pay record mismatch");
  // 批量领取：先取 pay（只剩 cfg98），再取 normal（cfg10001）。
  r = call("CSBlessingTakeBatchNewReq", { ChestType: 1 });
  resp = first(r);
  assert(Number(resp.GiftCount) === 1 && Object.keys(resp.Rewards || {}).length > 0, "blessing batch take pay failed");
  r = call("CSBlessingTakeBatchNewReq", { ChestType: 0 });
  resp = first(r);
  assert(Number(resp.GiftCount) === 1 && Object.keys(resp.Rewards || {}).length > 0, "blessing batch take normal failed");
  r = call("CSSpiritPoolGetBlessingNewReq", { RoleId: userId });
  assert((first(r).BlessingStructList || []).length === 0 && (first(r).RecordBlessingStructList || []).length === 3, "spirit pool active/record counts after batch take mismatch");
  // 单个赐福转莲花。
  r = call("CSSendBlessReq", { RoleId: userId, CfgId: 10001 });
  const uidLotus = Number(first(r).BlessingUniqueId);
  r = call("CSBlessingToLotusReq", { RoleId: userId, BlessingUniqueId: uidLotus });
  resp = first(r);
  const deltaLotus = resp.DeltaLotus || {};
  const lotusKeys = Object.keys(deltaLotus);
  assert(lotusKeys.length > 0 && Number(deltaLotus[lotusKeys[0]]) > 0, "blessing to lotus gave no delta lotus");
  assert(Number((resp.Lotus || {})[lotusKeys[0]]) > 0, "blessing to lotus did not update lotus map");
  // 批量赐福转莲花（pay 类型两枚）。
  call("CSSendBlessReq", { RoleId: userId, CfgId: 6 });
  call("CSSendBlessReq", { RoleId: userId, CfgId: 98 });
  r = call("CSBlessingToLotusBatchReq", { BlessingUniqueIds: [], ChestType: 1 });
  resp = first(r);
  assert((resp.ReqInfo || []).length === 2, "blessing to lotus batch ReqInfo mismatch");
  assert(Object.keys(resp.DeltaLotus || {}).length > 0, "blessing to lotus batch delta empty");
  // 莲花提取：用此前第一个 delta key 提取 1 个，再超额提取应失败。
  const lotusId = Number(lotusKeys[0]);
  const lotusBefore = Number(s.items[String(lotusId)]) || 0;
  r = call("CSGetLotusReq", { RoleId: userId, ItemId: lotusId, Count: 1, Lotus: {} });
  assert(Number((first(r).DeltaLotus || {})[String(lotusId)]) === -1, "get lotus delta mismatch");
  assert(Number(s.items[String(lotusId)]) === lotusBefore + 1, "get lotus did not grant item");
  r = call("CSGetLotusReq", { RoleId: userId, ItemId: lotusId, Count: 99999, Lotus: {} });
  assert(Object.keys(first(r).DeltaLotus || {}).length === 0, "get lotus allowed overdraw");
  r = call("CSGetBlessRecordsReq", { RoleId: userId, BlessType: 1, Cnt: 10 });
  assert((first(r).BlessingStructList || []).length > 0, "bless records query empty");
  log("灵池/赐福/莲花：经验与匿名、赐福列表发送/单取/批取、付费记录、转莲花与莲花提取、祝福记录");

  // 目标协议覆盖率审计：所有本次补齐的协议 + 已实现的世界树/天南/精卫入口
  // 必须显式派发，且本次测试实际调用了所有新增协议。
  const REQUIRED = [
    "CSActMoneyTreeCommitReq", "CSActMoneyTreeCheckRewardHistoryReq", "CSActCheckRewardHistoryReq",
    "CSActTakeMoneyTreeDailyRewardReq", "CSQeuryJuBaoPenReq",
    "CSActivityCiFuLotteryReq", "CSActivityCifuBuyCifuReq", "CSActivityCifuBuyFuDaiReq",
    "CSActivityCiFuCancelCiFuReq", "CSActivityCiFuCancelFuDaiReq",
    "CSActivityOpenBoxOpenReq", "CSActivityOpenBoxRefreshReq",
    "CSActBombBlockV2Req", "CSActBombCombineChestReq",
    "CSActivityMonopolyRollDiceReq", "CSActGetBingoTaskReawrdReq",
    "CSActivityBlockSetBigRewardReq", "CSActivityBlockStartReq", "CSActivityBlockBlockReq",
    "CSActivityBlockNextLevelReq", "CSActivityBlockGetStoreReward1Req",
    "CSActivityYunYouFinishReq",
    "CSSpiritPoolInfoReq", "CSSpiritPoolInfoNewReq", "CSSpiritPoolGetExpReq", "CSSpiritPoolGetExpNewReq",
    "CSSpiritPoolAnonymousReq", "CSSpiritPoolAnonymousNewReq",
    "CSSpiritPoolGetBlessingReq", "CSSpiritPoolGetBlessingNewReq", "CSSpiritPoolGetPayRecordReq",
    "CSSendBlessReq", "CSBlessingTakeNewReq", "CSBlessingTakeBatchNewReq",
    "CSBlessingToLotusReq", "CSBlessingToLotusBatchReq", "CSGetLotusReq", "CSGetBlessRecordsReq"
  ];
  const ALREADY_IMPLEMENTED = [
    "CSQueryCurrentWorldTreeInfoReq", "CSWorldTreeDonateReq", "CSQueryWorldTreeDonateRankReq",
    "CSTiannanInfoReq", "CSTiannanStartReq", "CSTiannanOpenCellReq", "CSTiannanFinishReq",
    "CSTiannanCatchUpReq", "CSTiannanClaimTasksReq", "CSTiannanHistoryReq",
    "CSQueryJingweiActInfoReq", "CSGenJingweiNodeReq", "CSGetJingweiProcessRewardReq"
  ];
  const missingExplicit = REQUIRED.concat(ALREADY_IMPLEMENTED).filter(function (n) { return !handlers.isExplicit(n); });
  assert(missingExplicit.length === 0, "protocols missing explicit handlers: " + missingExplicit.join(", "));
  const missingCalled = REQUIRED.filter(function (n) { return !called.has(n); });
  assert(missingCalled.length === 0, "required protocols not exercised by test: " + missingCalled.join(", "));
  log("目标协议 " + REQUIRED.length + " 条均显式派发且已覆盖（另有 " + ALREADY_IMPLEMENTED.length + " 条世界树/天南/精卫入口）");

  console.log("\nALL ACTIVITY MINIGAME CHECKS PASSED (" + called.size + " protocols called)");
  try { console.log("  covered: " + Array.from(called).sort().join(", ")); } catch (e) {}
});
