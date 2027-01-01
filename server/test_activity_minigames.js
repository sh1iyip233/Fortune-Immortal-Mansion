"use strict";
/*
 * In-process regression test for the limited-time mini-games and guild spirit
 * pool / blessing subsystems. Drives the real dispatch table with a real save
 * and validates every response through protobuf encode/decode.
 *
 * Usage: node test_activity_minigames.js
 */

// Batch D: 未显式传入 ZH_DATA_DIR 时自动隔离到系统临时目录，避免污染 server/data/。
if (!process.env.ZH_DATA_DIR) {
  const __isoFs = require("fs");
  const __isoOs = require("os");
  const __isoPath = require("path");
  const __isoDir = __isoPath.join(__isoOs.tmpdir(), "zh-activity-test-" + process.pid + "-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36));
  process.env.ZH_DATA_DIR = __isoDir;
  process.on("exit", function () {
    try { __isoFs.rmSync(__isoDir, { recursive: true, force: true }); } catch (e) {}
  });
}

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const fs = require("fs");
const world = require("./lib/world_state");
const cifuModule = require("./lib/activity_cifu");
const config = require("./lib/config");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

function withRandom(values, fn) {
  const orig = Math.random;
  const list = Array.isArray(values) ? values.slice() : [values];
  Math.random = function () { return list.length ? list.shift() : 0; };
  try { return fn(); } finally { Math.random = orig; }
}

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

  // ================= 0) 宾果格子任务同步 + clean 新号基线 =================
  // 保存创建时的基础任务（主线 6 + 每日 5 + 成长 8 + 隐藏 1 + 40001 = 21 条）。
  const baselineIds = [32101, 32102, 32103, 32105, 32107, 32108, 1201, 1204, 1216, 1206, 1219, 20501, 20502, 20503, 20504, 20505, 300001, 303001, 303002, 2300001, 40001];
  const nonBingoBefore = s.tasks.filter(function (t) {
    return !(Number(t.taskId) >= 8310001 && Number(t.taskId) <= 8310015);
  }).map(function (t) { return Number(t.taskId); }).sort(function (a, b) { return a - b; });
  assert(baselineIds.every(function (id) { return nonBingoBefore.indexOf(id) >= 0; }), "clean starter baseline tasks missing: " + nonBingoBefore.join(","));
  assert(!s.tasks.some(function (t) { return Number(t.taskId) >= 8310001 && Number(t.taskId) <= 8310015; }), "bingo tasks should not be seeded at save creation");
  let syncResp = call("CSBuildingRefreshV2", { Id: 1001, Reason: 0 });
  const syncChanged = find(syncResp, "SCTaskChangedNotifyResp");
  assert(syncChanged && (syncChanged.obj.Tasks || []).some(function (t) {
    return Number(t.TaskId) === 8310005 && Number(t.Status) === 1 && Number(t.Progress) === 1;
  }), "evaluateTasks sync did not push 8310005 Finished via SCTaskChangedNotifyResp");
  const bingoIds = [];
  for (let id = 8310001; id <= 8310015; id++) bingoIds.push(id);
  assert(bingoIds.every(function (id) {
    return s.tasks.some(function (t) { return Number(t.taskId) === id; });
  }), "bingo tasks 8310001..8310015 not synced into s.tasks");
  const syncedBingo = s.tasks.filter(function (t) { return Number(t.taskId) >= 8310001 && Number(t.taskId) <= 8310015; });
  assert(syncedBingo.length === 15, "expected 15 bingo tasks, got " + syncedBingo.length);
  const t8310005 = syncedBingo.find(function (t) { return Number(t.taskId) === 8310005; });
  const t8310001 = syncedBingo.find(function (t) { return Number(t.taskId) === 8310001; });
  const t8310010 = syncedBingo.find(function (t) { return Number(t.taskId) === 8310010; });
  assert(Number(t8310005.status) === 1 && Number(t8310005.progress) === 1, "8310005 (login day 1) should auto Finish on sync");
  assert(Number(t8310001.status) === 0 && Number(t8310001.progress) === 0, "8310001 should start Unfinished progress 0");
  assert(Number(t8310010.status) === 0 && Number(t8310010.progress) === 1, "8310010 (login day 3) should show progress 1/3 and remain Unfinished");
  const nonBingoAfter = s.tasks.filter(function (t) {
    return !(Number(t.taskId) >= 8310001 && Number(t.taskId) <= 8310015);
  }).map(function (t) { return Number(t.taskId); }).sort(function (a, b) { return a - b; });
  assert(nonBingoAfter.length === nonBingoBefore.length && nonBingoAfter.every(function (id, i) { return id === nonBingoBefore[i]; }), "bingo sync altered clean starter task baseline");
  log("宾果任务：evaluateTasks 同步 8310001..8310015（8310005 登录1天自动 Finished；8310010 进展 1/3）；clean 基线 " + nonBingoBefore.length + " 条不变");

  // ================= 1) 元宝树（活动 360，act_type 80）=================
  s.items["1000020"] = 1000;
  let r = call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 1 });
  assert(r[0].name === "SCNotifyActivityInfo", "money tree commit should push activity info before response callback");
  let resp = find(r, "SCActMoneyTreeCommitResp").obj;
  assert((resp.Items || []).length > 0, "money tree commit yielded no items");
  assert(!resp.IsJuBaoPenHit, "money tree unexpectedly hit pity on first commit");
  assert(Number(s.items["1000020"]) === 980, "money tree did not consume use_times*20 cost items: " + s.items["1000020"]);
  let info = pushInfo(r, 360);
  assert(info && info.MTreeActInfo, "money tree info missing MTreeActInfo");
  assert(Number(info.MTreeActInfo.MTreeList[0].CfgId) === 10001, "money tree initial CfgId mismatch");
  assert(Number(info.MTreeActInfo.MTreeList[0].Progress) === 1, "money tree progress not persisted");
  assert(Number(info.MTreeActInfo.MTreeList[0].LastTreeCfgId) === 0, "money tree initial LastTreeCfgId should be 0");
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
  // 再提交 5 次（累计 10 次，客户端进度条 Progress/10）后切换到珍稀树 10002（仍每次扣 20 道具）。
  for (let i = 0; i < 5; i++) r = call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 1 });
  info = pushInfo(r, 360);
  assert(Number(info.MTreeActInfo.MTreeList[0].CfgId) === 10002 && Number(info.MTreeActInfo.MTreeList[0].LastTreeCfgId) === 10001, "money tree did not switch to type-2 tree after 10 commits");
  assert(Number(info.MTreeActInfo.MTreeList[0].Progress) === 0, "money tree progress did not reset after switch");
  assert(Number(s.items["1000020"]) === 800, "money tree switch should keep consuming use_times*20 per commit: " + s.items["1000020"]);
  // 切树后的下一次非切树提交：lastCfgId 应清理对齐当前树（避免客户端重复播 Upgrade/Downgrade 动画）。
  r = call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 2 });
  info = pushInfo(r, 360);
  assert(Number(info.MTreeActInfo.MTreeList[0].CfgId) === 10002 && Number(info.MTreeActInfo.MTreeList[0].LastTreeCfgId) === 10002, "lastCfgId not cleared/aligned on non-switch commit");
  assert(Number(info.MTreeActInfo.MTreeList[0].Progress) === 1, "money tree progress should be 1 after post-switch commit");

  // 聚宝盆进度池：接入 tbtreeset.base_pool / base_reward / pool_reward_item / reward_increase。
  const mtState = s.activities["360"].data.moneyTree;
  mtState.poolProgress = 2960;
  mtState.poolClaimed = [];
  const mtItemBefore = Number(s.items["1000020"]) || 0;
  r = withRandom([0], function () { return call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 2 }); });
  resp = find(r, "SCActMoneyTreeCommitResp").obj;
  assert(mtState.poolProgress === 3000 && mtState.poolClaimed.indexOf(3000) >= 0, "money tree pool progress threshold reached");
  assert((resp.Items || []).some(function (it) { return Number(it.ItemId) === 1000020 && Number(it.ItemNum) === 500; }), "money tree pool base_reward granted");
  assert(Number(s.items["1000020"]) === mtItemBefore - 20 + 500, "money tree pool reward added to inventory: got " + s.items["1000020"]);

  // 累计天数：跨日后 cumulativeDay 递增，day1-7 每日奖励按累计天数行生效。
  mtState.moneyTreeDayKey = "2000-01-01";
  mtState.dayKey = "2000-01-01";
  mtState.cumulativeDay = 1;
  mtState.dailyScore = 0;
  mtState.dailyScoreRewardTaken = 0;
  r = withRandom([0], function () { return call("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 1 }); });
  assert(Number(mtState.cumulativeDay) === 2 && Number(mtState.dailyScore) === 20, "money tree cumulative day advances on new calendar day");
  mtState.dailyScore = 100;
  r = call("CSActTakeMoneyTreeDailyRewardReq", { ActivityId: 360 });
  assert((first(r).Items || []).length > 0 && Number(mtState.dailyScoreRewardTaken) === 100, "money tree day2 daily reward granted via cumulative day row");
  log("元宝树：提交扣道具/聚宝盆积分与进度池奖励/每日奖励/历史已读/10次切树与lastCfgId清理/累计天数day1-7");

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

  // 多连抽多个福袋：首个进入槽位，后续福袋自动折算奖励并汇总返回，不再覆盖丢失。
  s.items["2"] = 5000;
  s.activities["1080501"].data.ciFu.fuDaiConfigId = 0;
  // 1080501 luckydraw_weight=[1,10] 命中率 0.1；固定 Math.random=0 连续命中 lucky 1。
  r = withRandom([0, 0, 0, 0, 0, 0], function () {
    return call("CSActivityCiFuLotteryReq", { ConfigId: 1080501, IsFree: false, LotteryCount: 2 });
  });
  resp = first(r);
  const luckyCounts = {};
  (resp.Items || []).forEach(function (it) {
    luckyCounts[Number(it.ItemId)] = (luckyCounts[Number(it.ItemId)] || 0) + Number(it.ItemNum || 0);
  });
  assert(Number(s.activities["1080501"].data.ciFu.fuDaiConfigId) === 1, "cifu multi-draw keeps first lucky bag in slot");
  assert(Number(luckyCounts[1001001] || 0) === 1, "cifu multi-draw extra lucky bag reward aggregated, got " + JSON.stringify(luckyCounts));
  // 排行表基础查询：按活动 rank_id 返回 7 档区间奖励。
  const rankRows = cifuModule.rankRows(1080501);
  assert(Array.isArray(rankRows) && rankRows.length === 7, "cifu rank rows loaded from table");
  assert(Number(rankRows[0].interval[0]) === 1 && Number(rankRows[rankRows.length - 1].interval[1]) === 100, "cifu rank intervals sorted");
  assert(Array.isArray(cifuModule.rankRows(999999)) && cifuModule.rankRows(999999).length === 0, "cifu rank rows unknown activity empty");
  log("赐福：免费/付费抽奖、多连抽福袋汇总、排行表查询、赐福槽购买取消、福袋购买取消、进度档位奖励");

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
  // treasure_group 权重随机：命中宝藏时按 [1001007,10,1001008,1] 权重选取。
  s.items["1001006"] = 100;
  const bombBoardNow = (s.activities["1092301"] && s.activities["1092301"].data && s.activities["1092301"].data.bomb && s.activities["1092301"].data.bomb.board) || [];
  const revealedNow = new Set(bombBoardNow.map(function (b) { return Number(b && b.Pos); }));
  let bombTestPos = 1;
  while (bombTestPos <= 36 && revealedNow.has(bombTestPos)) bombTestPos++;
  r = withRandom([0, 0.95], function () {
    return call("CSActBombBlockV2Req", { ActivityId: 1092301, Pos: bombTestPos, Quick: false });
  });
  resp = first(r);
  const grpGrid = resp.RoundResult && resp.RoundResult[0] && resp.RoundResult[0].Grids && resp.RoundResult[0].Grids[0];
  assert(grpGrid && Number(grpGrid.Item.ItemId) === 1001008, "bomb treasure_group weighted pick selects 1001008: " + JSON.stringify(grpGrid));
  // 满盘棋盘不应被查询/推送静默清空。
  s.activities["1092301"].data.bomb.board = [];
  for (let p = 1; p <= 36; p++) {
    s.activities["1092301"].data.bomb.board.push({ Pos: p, Item: { ItemId: 60, ItemNum: 1 }, IsBigReward: false });
  }
  call("CSActBombCombineChestReq", { ActivityId: 1092301, ItemId: 123456, ItemCount: 3 });
  assert(s.activities["1092301"].data.bomb.board.length === 36, "bomb full board not cleared by query/push");
  log("炸弹：点击扣道具/重复点击拒绝/连锁揭格/36格结算/自动开新盘/进度奖励/宝箱合成/魂匣开启/treasure_group权重/满盘不误清");

  // ================= 5) 大富翁（活动 107011，act_type 63）=================
  s.items["990033"] = 100;
  s.items["990034"] = 100;
  // 固定随机值 0 -> 骰点 1（1→2 地产格，无随机事件），保证首轮日志确定。
  r = withRandom(0, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 0 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 1, "monopoly roll returned no logs");
  let log0 = resp.Logs[0];
  assert(Number(log0.FromPos) === 1 && Number(log0.FinalPos) === 2, "monopoly first roll position mismatch");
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

  // 5b) RollCount 上限放开为 num*10=50；固定骰子（DicePoint>0）强制只执行 1 次。
  const specialTiles = [4, 5, 10, 13, 17, 23, 25];
  function makeSafeDice(startPos, count) {
    const values = [];
    let pos = startPos;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      let d = 1;
      while (specialTiles.indexOf(((pos - 1 + d) % 26) + 1) >= 0) d++;
      pos = ((pos - 1 + d) % 26) + 1;
      sum += d;
      values.push((d - 0.5) / 6);
    }
    return { values: values, finalPos: pos, sum: sum };
  }
  const safe50 = makeSafeDice(1, 50);
  s.items["990033"] = 1000;
  s.activities["107011"].data.monopoly.currentPos = 1;
  const beforeDice50 = Number(s.activities["107011"].data.monopoly.totalDiceCount) || 0;
  const beforeMoved50 = Number(s.activities["107011"].data.monopoly.totalMoved) || 0;
  const before50Items = { "2": Number(s.items["2"]) || 0, "67": Number(s.items["67"]) || 0, "71": Number(s.items["71"]) || 0 };
  r = withRandom(safe50.values, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 50, DicePoint: 0 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 50, "monopoly 50-roll should return 50 logs, got " + (resp.Logs || []).length);
  assert(Number(s.items["990033"]) === 950, "monopoly 50-roll did not consume 50 cost1 dice: " + s.items["990033"]);
  const log50Sum = { "2": 0, "67": 0, "71": 0 };
  (resp.Logs || []).forEach(function (lg, li) {
    (lg.Rewards || []).forEach(function (rw) {
      const its = rw.Items || [];
      if (rw.PassingGo === true) {
        assert(its.length === 1 && Number(its[0].ItemId) === 2 && Number(its[0].ItemNum) === 1, "monopoly 50-roll passing-go reward items must be snapshot [2x1], log " + li + ": " + JSON.stringify(its));
      } else {
        assert(its.length === 2, "monopoly 50-roll per-roll reward items must be isolated snapshot of 2 entries, log " + li + ": " + JSON.stringify(its));
      }
      its.forEach(function (it) {
        const k = String(Number(it.ItemId));
        if (k in log50Sum) log50Sum[k] += Number(it.ItemNum) || 0;
      });
    });
  });
  Object.keys(log50Sum).forEach(function (k) {
    assert(log50Sum[k] === (Number(s.items[k]) || 0) - before50Items[k], "monopoly 50-roll log reward sum mismatch for item " + k + ": logs=" + log50Sum[k] + " delta=" + ((Number(s.items[k]) || 0) - before50Items[k]));
  });
  info = pushInfo(r, 107011);
  assert(Number(info.MonopolyInfo.TotalDiceCount) === beforeDice50 + 50, "monopoly 50-roll TotalDiceCount mismatch");
  assert(Number(info.MonopolyInfo.TotalMoved) === beforeMoved50 + safe50.sum, "monopoly 50-roll TotalMoved mismatch");
  assert(Number(info.MonopolyInfo.CurrentPos) === safe50.finalPos, "monopoly 50-roll final pos mismatch");
  assert(Number(resp.Logs[49].FinalPos) === safe50.finalPos, "monopoly 50-roll last log pos mismatch");
  const safe5 = makeSafeDice(1, 5);
  s.items["990033"] = 100;
  s.activities["107011"].data.monopoly.currentPos = 1;
  r = withRandom(safe5.values, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 5, DicePoint: 0 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 5 && Number(s.items["990033"]) === 95, "monopoly 5-roll mismatch: logs=" + (resp.Logs || []).length + " dice=" + s.items["990033"]);
  s.items["990033"] = 100;
  s.items["990034"] = 10;
  s.activities["107011"].data.monopoly.currentPos = 1;
  r = call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 50, DicePoint: 6 });
  resp = first(r);
  assert((resp.Logs || []).length === 1 && Number(resp.Logs[0].DicePoint) === 6, "monopoly fixed dice must force one roll");
  assert(Number(s.items["990034"]) === 9 && Number(s.items["990033"]) === 100, "monopoly fixed dice should consume only 1 cost2");

  // 5c) 随机事件 type1 前进 / type2 后退：追加移动 Log 并结算落点。
  s.activities["107011"].data.monopoly.currentPos = 1;
  s.activities["107011"].data.monopoly.blockExp = {};
  s.items["990034"] = 10;
  const beforeForwardMoved = Number(s.activities["107011"].data.monopoly.totalMoved) || 0;
  const beforeItem2101 = Number(s.items["2101"]) || 0;
  const beforeItem2 = Number(s.items["2"]) || 0;
  r = withRandom(11 / 65, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 4 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 2, "monopoly forward event should append move log, got " + (resp.Logs || []).length);
  const fwd0 = resp.Logs[0];
  const fwd1 = resp.Logs[1];
  assert(fwd0.IsRandomEvent === true && Number(fwd0.FromPos) === 1 && Number(fwd0.FinalPos) === 5 && Number(fwd0.DicePoint) === 4, "monopoly event tile log mismatch");
  assert((fwd0.Rewards || []).some(function (rw) { return Number(rw.RandomEvent) === 10002; }), "monopoly event 10002 not reported");
  assert(fwd1.IsRandomEvent === true && Number(fwd1.FromPos) === 5 && Number(fwd1.FinalPos) === 7 && Number(fwd1.DicePoint) === 2, "monopoly forward move log mismatch: " + JSON.stringify(fwd1));
  const fwdReward = (fwd1.Rewards || []).find(function (rw) { return Number(rw.RewardPos) === 7; });
  assert(fwdReward && Number(fwdReward.RewardPosOriginExp) === 0 && Number(fwdReward.RewardPosExp) === 1, "monopoly forward event landing exp not settled");
  assert((fwdReward.Items || []).some(function (it) { return Number(it.ItemId) === 2101 && Number(it.ItemNum) === 1; }), "monopoly forward event landing reward missing 2101x1");
  assert(Number(s.items["2101"]) === beforeItem2101 + 1 && Number(s.items["2"]) === beforeItem2 + 2, "monopoly forward event landing rewards not granted");
  info = pushInfo(r, 107011);
  assert(Number(info.MonopolyInfo.CurrentPos) === 7 && Number(info.MonopolyInfo.BlockExp[7]) === 1, "monopoly forward event state mismatch");
  assert(Number(info.MonopolyInfo.TotalMoved) === beforeForwardMoved + 4 + 2, "monopoly forward event TotalMoved mismatch");

  s.activities["107011"].data.monopoly.currentPos = 10;
  s.activities["107011"].data.monopoly.blockExp = {};
  s.items["990034"] = 10;
  r = withRandom(42 / 65, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 3 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 2, "monopoly backward event should append move log, got " + (resp.Logs || []).length);
  const back0 = resp.Logs[0];
  const back1 = resp.Logs[1];
  assert(Number(back0.FinalPos) === 13 && Number(back0.DicePoint) === 3, "monopoly backward event tile log mismatch");
  assert((back0.Rewards || []).some(function (rw) { return Number(rw.RandomEvent) === 10007; }), "monopoly event 10007 not reported");
  assert(back1.IsRandomEvent === true && Number(back1.FromPos) === 13 && Number(back1.FinalPos) === 12 && Number(back1.DicePoint) === -1, "monopoly backward move log mismatch: " + JSON.stringify(back1));
  assert(Number(back1.TotalMoved) === Number(back0.TotalMoved), "monopoly backward event should not advance TotalMoved");
  const backReward = (back1.Rewards || []).find(function (rw) { return Number(rw.RewardPos) === 12; });
  assert(backReward && (backReward.Items || []).some(function (it) { return Number(it.ItemId) === 67 && Number(it.ItemNum) === 5; }), "monopoly backward event landing tile reward missing");
  info = pushInfo(r, 107011);
  assert(Number(info.MonopolyInfo.CurrentPos) === 12 && Number(info.MonopolyInfo.BlockExp[12]) === 1, "monopoly backward event state mismatch");

  // 5d) 随机事件 type4/5 直接发奖：10017 普通骰子×3、10019 定制骰子×1。
  s.activities["107011"].data.monopoly.currentPos = 1;
  s.items["990033"] = 100;
  s.items["990034"] = 10;
  r = withRandom(64 / 65, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 4 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 1, "monopoly non-move event should not append move log");
  const ev4Reward = (resp.Logs[0].Rewards || []).find(function (rw) { return Number(rw.RandomEvent) === 10017; });
  assert(ev4Reward && (ev4Reward.Items || []).some(function (it) { return Number(it.ItemId) === 990033 && Number(it.ItemNum) === 3; }), "monopoly event 10017 reward mismatch");
  assert(Number(s.items["990033"]) === 103, "monopoly event 10017 did not grant 990033x3: " + s.items["990033"]);
  s.activities["107011"].data.monopoly.currentPos = 1;
  s.items["990033"] = 100;
  s.items["990034"] = 10;
  r = withRandom(61 / 65, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 4 });
  });
  resp = first(r);
  const ev5Reward = (resp.Logs[0].Rewards || []).find(function (rw) { return Number(rw.RandomEvent) === 10019; });
  assert(ev5Reward && (ev5Reward.Items || []).some(function (it) { return Number(it.ItemId) === 990034 && Number(it.ItemNum) === 1; }), "monopoly event 10019 reward mismatch");
  assert(Number(s.items["990034"]) === 10, "monopoly event 10019 should consume 1 cost2 and grant 990034x1: " + s.items["990034"]);

  // 5e) 每轮日志 Rewards[].Items 必须为当次独立快照（不共享 allItems 引用导致多连/过起点串奖）。
  s.activities["107011"].data.monopoly.currentPos = 1;
  s.activities["107011"].data.monopoly.blockExp = {};
  s.items["990033"] = 1000;
  s.items["990034"] = 1000;
  const before2e = Number(s.items["2"]) || 0;
  const before67e = Number(s.items["67"]) || 0;
  const before71e = Number(s.items["71"]) || 0;
  r = withRandom([0, 0], function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 2, DicePoint: 0 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 2, "monopoly 2-roll snapshot test logs mismatch");
  assert((resp.Logs[0].Rewards || []).length === 1 && (resp.Logs[0].Rewards[0].Items || []).length === 2, "monopoly 2-roll log0 items leaked: " + JSON.stringify(resp.Logs[0].Rewards));
  assert((resp.Logs[1].Rewards || []).length === 1 && (resp.Logs[1].Rewards[0].Items || []).length === 2, "monopoly 2-roll log1 items leaked: " + JSON.stringify(resp.Logs[1].Rewards));
  const l0Items = resp.Logs[0].Rewards[0].Items;
  assert(l0Items.some(function (it) { return Number(it.ItemId) === 67 && Number(it.ItemNum) === 5; }) && l0Items.some(function (it) { return Number(it.ItemId) === 2 && Number(it.ItemNum) === 5; }), "monopoly 2-roll log0 items mismatch: " + JSON.stringify(l0Items));
  const l1Items = resp.Logs[1].Rewards[0].Items;
  assert(l1Items.some(function (it) { return Number(it.ItemId) === 71 && Number(it.ItemNum) === 20; }) && l1Items.some(function (it) { return Number(it.ItemId) === 2 && Number(it.ItemNum) === 5; }), "monopoly 2-roll log1 items mismatch: " + JSON.stringify(l1Items));
  assert(Number(s.items["67"]) === before67e + 5 && Number(s.items["71"]) === before71e + 20 && Number(s.items["2"]) === before2e + 10,
    "monopoly 2-roll inventory delta mismatch: " + JSON.stringify({ i2: s.items["2"], i67: s.items["67"], i71: s.items["71"] }));
  // 过起点：落点地产项只含地产奖励(2 项)，PassingGo 项只含 end_reward(1 项 [2x1])。
  s.activities["107011"].data.monopoly.currentPos = 25;
  s.activities["107011"].data.monopoly.blockExp = {};
  s.items["990034"] = 1000;
  const before67g = Number(s.items["67"]) || 0;
  const before2g = Number(s.items["2"]) || 0;
  r = call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 3 });
  resp = first(r);
  assert((resp.Logs || []).length === 1 && Number(resp.Logs[0].FinalPos) === 2, "monopoly passing-go snapshot roll mismatch");
  const goRewards = resp.Logs[0].Rewards || [];
  const landReward = goRewards.find(function (rw) { return Number(rw.RewardPos) === 2 && rw.PassingGo !== true; });
  const goReward = goRewards.find(function (rw) { return rw.PassingGo === true; });
  assert(landReward && (landReward.Items || []).length === 2, "monopoly passing-go landing reward items leaked: " + JSON.stringify(landReward));
  assert((landReward.Items || []).some(function (it) { return Number(it.ItemId) === 67 && Number(it.ItemNum) === 5; }) && (landReward.Items || []).some(function (it) { return Number(it.ItemId) === 2 && Number(it.ItemNum) === 5; }), "monopoly passing-go landing reward content mismatch");
  assert(goReward && (goReward.Items || []).length === 1 && Number(goReward.Items[0].ItemId) === 2 && Number(goReward.Items[0].ItemNum) === 1, "monopoly passing-go end_reward items leaked: " + JSON.stringify(goReward));
  assert(Number(s.items["67"]) === before67g + 5 && Number(s.items["2"]) === before2g + 6,
    "monopoly passing-go inventory delta mismatch: " + JSON.stringify({ i2: s.items["2"], i67: s.items["67"] }));
  // type4 福签格 reward=[]（格 21）不发奖也不继承前面的 allItems。
  s.activities["107011"].data.monopoly.currentPos = 20;
  s.items["990034"] = 1000;
  const before2Type4 = Number(s.items["2"]) || 0;
  r = call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 1 });
  resp = first(r);
  assert((resp.Logs || []).length === 1 && Number(resp.Logs[0].FinalPos) === 21 && (resp.Logs[0].Rewards || []).length === 0,
    "monopoly type4 empty reward tile should emit no reward entry: " + JSON.stringify(resp.Logs && resp.Logs[0]));
  assert(Number(s.items["2"]) === before2Type4, "monopoly type4 empty reward tile should not grant items");
  // 随机事件前进跨起点（格 23 + 事件 10006 前进 6 -> 格 3）：移动日志内落点地产奖励与 PassingGo 奖励各自独立。
  s.activities["107011"].data.monopoly.currentPos = 20;
  s.activities["107011"].data.monopoly.blockExp = {};
  s.items["990034"] = 1000;
  const before71ev = Number(s.items["71"]) || 0;
  const before2ev = Number(s.items["2"]) || 0;
  const beforeMovedEv = Number(s.activities["107011"].data.monopoly.totalMoved) || 0;
  r = withRandom(39 / 65, function () {
    return call("CSActivityMonopolyRollDiceReq", { ActivityId: 107011, RollCount: 1, DicePoint: 3 });
  });
  resp = first(r);
  assert((resp.Logs || []).length === 2, "monopoly event passing-go should append 1 move log, got " + (resp.Logs || []).length);
  const evMain = resp.Logs[0];
  const evMove = resp.Logs[1];
  assert(evMain.IsRandomEvent === true && Number(evMain.FinalPos) === 23 && (evMain.Rewards || []).some(function (rw) { return Number(rw.RandomEvent) === 10006 && (rw.Items || []).length === 0; }),
    "monopoly event passing-go main log mismatch: " + JSON.stringify(evMain));
  assert(evMove.IsRandomEvent === true && Number(evMove.FromPos) === 23 && Number(evMove.FinalPos) === 3 && Number(evMove.DicePoint) === 6, "monopoly event passing-go move log mismatch: " + JSON.stringify(evMove));
  assert(Number(evMove.TotalMoved) === Number(evMain.TotalMoved) + 6 && Number(evMove.TotalMoved) === beforeMovedEv + 3 + 6, "monopoly event passing-go TotalMoved mismatch");
  const evLand = (evMove.Rewards || []).find(function (rw) { return Number(rw.RewardPos) === 3 && rw.PassingGo !== true; });
  const evGo = (evMove.Rewards || []).find(function (rw) { return rw.PassingGo === true; });
  assert(evLand && (evLand.Items || []).length === 2, "monopoly event passing-go landing reward items leaked: " + JSON.stringify(evLand));
  assert((evLand.Items || []).some(function (it) { return Number(it.ItemId) === 71 && Number(it.ItemNum) === 20; }) && (evLand.Items || []).some(function (it) { return Number(it.ItemId) === 2 && Number(it.ItemNum) === 5; }), "monopoly event passing-go landing reward mismatch");
  assert(evGo && (evGo.Items || []).length === 1 && Number(evGo.Items[0].ItemId) === 2 && Number(evGo.Items[0].ItemNum) === 1, "monopoly event passing-go end_reward items leaked: " + JSON.stringify(evGo));
  info = pushInfo(r, 107011);
  assert(Number(info.MonopolyInfo.CurrentPos) === 3 && Number(s.items["71"]) === before71ev + 20 && Number(s.items["2"]) === before2ev + 6,
    "monopoly event passing-go state/inventory mismatch: " + JSON.stringify({ pos: info.MonopolyInfo.CurrentPos, i71: s.items["71"], i2: s.items["2"] }));
  log("大富翁：随机/固定骰子扣道具、50连上限与日志、过起点奖励、随机事件前进/后退移动与积分/道具发奖、进度档位奖励、日志奖励独立快照");

  // ================= 6) 宾果（活动 389，act_type 81）=================
  function bingoT(id) { return (s.tasks || []).find(function (t) { return Number(t.taskId) === id; }); }
  function resetBingoT(id) {
    const t = bingoT(id);
    assert(!!t, "bingo task missing: " + id);
    t.status = 0;
    t.progress = 0;
  }
  function hasRewardItem(items, itemId, count) {
    return (items || []).some(function (it) {
      return Number(it.ItemId) === itemId && Number(it.ItemNum) === count;
    });
  }
  function refreshTasks() { return call("CSBuildingRefreshV2", { Id: 1001, Reason: 0 }); }

  // 6a) 格子领奖：group 35 -> task 8310005（已自动 Finished）-> Received，发 2×50 + 2513×1。
  const beforeLingyu = Number(s.items["2"]) || 0;
  const before2513 = Number(s.items["2513"]) || 0;
  r = call("CSActGetBingoTaskReawrdReq", { ActivityId: 389, GroupIds: [35] });
  resp = first(r);
  const claimItems = resp.Items || [];
  assert(claimItems.length === 2 && hasRewardItem(claimItems, 2, 50) && hasRewardItem(claimItems, 2513, 1), "bingo task 35 reward should be 2x50 + 2513x1, got " + JSON.stringify(claimItems));
  assert(Number(resp.ActivityId) === 389 && (resp.GroupIds || []).map(Number).join(",") === "35", "bingo claim response ids mismatch");
  assert(Number(s.items["2"]) === beforeLingyu + 50, "bingo task 35 灵玉 reward not added to inventory");
  assert(Number(s.items["2513"]) === before2513 + 1, "bingo task 35 item 2513 reward not added to inventory");
  const bingoTask = bingoT(8310005);
  assert(bingoTask && Number(bingoTask.status) === 2 && Number(bingoTask.progress) === 1, "bingo task not marked Received in task list");
  assert((s.activities["389"].data.bingo.claimedGroups || []).map(Number).indexOf(35) >= 0, "claimedGroups did not record group 35");
  assert(find(r, "SCTaskChangedNotifyResp") && (find(r, "SCTaskChangedNotifyResp").obj.Tasks || []).some(function (t) {
    return Number(t.TaskId) === 8310005 && Number(t.Status) === 2;
  }), "bingo claim did not push SCTaskChangedNotifyResp status=2");
  assert(find(r, "SCItemListResp"), "bingo claim did not push SCItemListResp");
  assert(pushInfo(r, 389), "bingo claim did not push SCNotifyActivityInfo");
  r = call("CSActGetBingoTaskReawrdReq", { ActivityId: 389, GroupIds: [35] });
  assert((first(r).Items || []).length === 0 && (first(r).GroupIds || []).length === 0, "bingo task reward granted twice");
  // 未完成任务（group 31 -> task 8310001 斗法台挑战 20 次）不可领取。
  r = call("CSActGetBingoTaskReawrdReq", { ActivityId: 389, GroupIds: [31] });
  assert((first(r).Items || []).length === 0, "bingo incomplete task was granted");
  // 普通任务领奖入口不得绕过宾果格子（即使人工置为 Finished）。
  const bingoTile1 = bingoT(8310001);
  bingoTile1.status = 1;
  r = call("CSTaskGetRewardReq", { TaskIds: [8310001] });
  assert((first(r).Tasks || []).length === 0 && Number(bingoT(8310001).status) === 1, "CSTaskGetRewardReq wrongly claimed bingo task 8310001");

  // 6b) 行/列灯笼与最终大奖：必须先 Received（仅 Finished 不算），3/5/15 格校验且只能领一次。
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 19 });
  assert((first(r).Items || []).length === 0, "row lantern 19 granted before any tile received");
  [8310001, 8310002, 8310003].forEach(function (tid) { bingoT(tid).status = 1; });
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 19 });
  assert((first(r).Items || []).length === 0, "row lantern 19 granted with Finished-but-not-Received tiles");
  [8310001, 8310002, 8310003].forEach(function (tid) { bingoT(tid).status = 2; });
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 19 });
  const rowItems = first(r).Items || [];
  assert(rowItems.length === 2 && hasRewardItem(rowItems, 1000220, 1) && hasRewardItem(rowItems, 2102, 1), "row lantern 19 reward mismatch: " + JSON.stringify(rowItems));
  const rowInfo = pushInfo(r, 389);
  assert(rowInfo && (rowInfo.Rewarded || []).map(Number).indexOf(19) >= 0, "row lantern 19 not persisted in Rewarded");
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 19 });
  assert((first(r).Items || []).length === 0, "row lantern reward granted twice");
  // 列灯笼 24 需 31/34/37/40/43（5 格 Received）。
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 24 });
  assert((first(r).Items || []).length === 0, "column lantern 24 granted before 5 tiles received");
  [8310004, 8310007, 8310010, 8310013].forEach(function (tid) { bingoT(tid).status = 2; });
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 24 });
  const colItems = first(r).Items || [];
  assert(colItems.length === 3 && hasRewardItem(colItems, 1000220, 1) && hasRewardItem(colItems, 2103, 1) && hasRewardItem(colItems, 84, 20), "column lantern 24 reward mismatch: " + JSON.stringify(colItems));
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 24 });
  assert((first(r).Items || []).length === 0, "column lantern 24 granted twice");
  // 最终大奖 27 需 15 格 Received。
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 27 });
  assert((first(r).Items || []).length === 0, "grand reward 27 granted before all 15 tiles received");
  for (let tid = 8310001; tid <= 8310015; tid++) bingoT(tid).status = 2;
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 27 });
  const grandItems = first(r).Items || [];
  assert(grandItems.length === 4 && hasRewardItem(grandItems, 2104, 1) && hasRewardItem(grandItems, 900002, 5) && hasRewardItem(grandItems, 84, 100) && hasRewardItem(grandItems, 1010024, 1), "grand reward 27 mismatch: " + JSON.stringify(grandItems));
  const grandInfo = pushInfo(r, 389);
  assert(grandInfo && (grandInfo.Rewarded || []).map(Number).indexOf(27) >= 0, "grand reward 27 not persisted in Rewarded");
  r = call("CSGetActivityRewardReq", { ActivityId: 389, RewardId: 27 });
  assert((first(r).Items || []).length === 0, "grand reward 27 granted twice");
  log("宾果：领格发奖 2×50+2513×1、status=2、claimedGroups=[35]、推送/重复拒绝、普通任务入口隔离、行/列/大奖 3/5/15 格校验与一次性领奖");

  // 6c) 全部 15 个 task_type 的真实进度/条件映射（阈值以下不完成，达到阈值自动 Finished）。
  const bc = s.counters || (s.counters = {});
  const savedCounters = JSON.parse(JSON.stringify(s.counters));
  const savedCreate = s.player.createTime;
  const savedRadar = JSON.parse(JSON.stringify(s.radar || { level: 1, finishedTaskCnt: 0 }));
  const savedSoldiers = JSON.parse(JSON.stringify(s.soldiersTrained || {}));
  const savedExtras = JSON.parse(JSON.stringify(s.extras || {}));
  const savedRecharge = JSON.parse(JSON.stringify(s.recharge || {}));
  const savedFairyLotterySum = s.fairyLotterySum;
  const dayMs = 86400000;
  const dayBase = Math.floor(Date.now() / dayMs) * dayMs;
  const mappingCases = [
    { tid: 8310001, name: "7001 斗法台20次", below: function () { bc.arenaBattles = 19; }, at: function () { bc.arenaBattles = 20; } },
    { tid: 8310002, name: "1025 训练战斗弟子1200", below: function () { s.soldiersTrained = { "20001": 1199 }; }, at: function () { s.soldiersTrained = { "20001": 1200 }; } },
    { tid: 8310003, name: "21113 仙门科技捐献60", below: function () { bc.guildTechDonate = 59; }, at: function () { bc.guildTechDonate = 60; } },
    { tid: 8310004, name: "2003 唤灵50", below: function () { bc.draws = 49; s.fairyLotterySum = 0; }, at: function () { bc.draws = 50; s.fairyLotterySum = 50; } },
    { tid: 8310006, name: "21109 堪舆50", below: function () { bc.radar = 49; s.radar = { level: 1, finishedTaskCnt: 49 }; }, at: function () { bc.radar = 50; s.radar = { level: 1, finishedTaskCnt: 50 }; } },
    { tid: 8310007, name: "9900004 消耗体力1000", below: function () { bc.staminaSpent = 999; }, at: function () { bc.staminaSpent = 1000; } },
    { tid: 8310008, name: "200001 使用灵玉5000", below: function () { bc.itemSpent = { "2": 4999 }; }, at: function () { bc.itemSpent = { "2": 5000 }; } },
    { tid: 8310009, name: "24018 古宝神游50", below: function () { s.extras = s.extras || {}; s.extras.newShenYou = { "1": { NormalCnt: 49 } }; }, at: function () { s.extras = s.extras || {}; s.extras.newShenYou = { "1": { NormalCnt: 50 } }; } },
    { tid: 8310010, name: "9900001 登录3天", below: function () { s.player.createTime = dayBase - dayMs; }, at: function () { s.player.createTime = dayBase - 2 * dayMs; } },
    { tid: 8310011, name: "21115 讨伐妖王15", below: function () { bc.bossBattleCount = 14; }, at: function () { bc.bossBattleCount = 15; } },
    { tid: 8310012, name: "200017 道具加速3000分钟", below: function () { bc.speedUpMs = 2999 * 60000; }, at: function () { bc.speedUpMs = 3000 * 60000; } },
    { tid: 8310013, name: "21005 仙门互助60", below: function () { bc.guildHelpCount = 59; }, at: function () { bc.guildHelpCount = 60; } },
    { tid: 8310014, name: "21110 集结击败妖兽10", below: function () { bc.rallyMonsterWins = 9; }, at: function () { bc.rallyMonsterWins = 10; } },
    { tid: 8310015, name: "9900002 任意付费1次", below: function () { s.recharge = { history: {} }; }, at: function () { s.recharge = { history: { "100801": 1 } }; } }
  ];
  mappingCases.forEach(function (c) {
    resetBingoT(c.tid);
    c.below();
    refreshTasks();
    assert(Number(bingoT(c.tid).status) === 0, "bingo task " + c.tid + " (" + c.name + ") completed below threshold");
    c.at();
    refreshTasks();
    const tt = bingoT(c.tid);
    assert(Number(tt.status) === 1 && Number(tt.progress) >= 1, "bingo task " + c.tid + " (" + c.name + ") not Finished at threshold: " + tt.status + "/" + tt.progress);
  });
  s.counters = savedCounters;
  s.player.createTime = savedCreate;
  s.radar = savedRadar;
  s.soldiersTrained = savedSoldiers;
  s.extras = savedExtras;
  s.recharge = savedRecharge;
  s.fairyLotterySum = savedFairyLotterySum;
  // 真实行为路径验证：唤灵扣 100 灵玉应计入 itemSpent[2]。
  const spentBeforeLottery = Number((s.counters.itemSpent || {})["2"]) || 0;
  s.items["2"] = Math.max(Number(s.items["2"]) || 0, 1000);
  r = call("CSFairyLotteryV3", { LotteryCnt: 1 });
  assert(Number((s.counters.itemSpent || {})["2"]) === spentBeforeLottery + 100, "CSUse/CQFairyLotteryV3 lingyu spend did not increment itemSpent[2]");
  log("宾果：15 个 task_type 阈值前后映射（含登录 3 天/付费/体力/加速分钟/灵玉消耗/神游/妖王/互助/集结）与灵玉消耗真实计数");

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
  // 按配置权重布格：生成 15 格权重洗牌布局，点格按布局发奖。
  const blkState = s.activities["91001"].data.block;
  const blkLayout = blkState.layout;
  assert(Array.isArray(blkLayout) && blkLayout.length === 15, "block layout generated with configured rewards");
  assert(blkLayout.every(function (x) { return Number(x.itemId) > 0 && Number(x.itemNum) > 0; }), "block layout cells valid");
  // 回合进行中禁止更换大奖。
  r = call("CSActivityBlockSetBigRewardReq", { ActivityId: 91001, LevelReward: 71, DefaultLevelReward: false });
  info = pushInfo(r, 91001);
  assert(Number(info.BlockInfo.LevelReward) === 63, "block rejects changing big reward mid-round");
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
  assert(resp.IsBigReward === false && Number(resp.Item.ItemId) === Number(blkLayout[0].itemId) && Number(resp.Item.ItemNum) === Number(blkLayout[0].itemNum), "block normal tile reward follows weighted layout");
  r = call("CSActivityBlockBlockReq", { ActivityId: 91001, Pos: 2 });
  assert(Number(first(r).Item.ItemId) === 0 && Number(s.items["990016"]) === 98, "block allowed clicking same tile twice");
  // 领取 StoreItems 并清空。
  const preStoreInv = JSON.parse(JSON.stringify(s.items));
  r = call("CSActivityBlockGetStoreReward1Req", { ActivityId: 91001 });
  const storeClaimed = first(r).Items || [];
  assert(storeClaimed.length >= 1 && storeClaimed.length <= 2, "block store claim items mismatch: " + JSON.stringify(storeClaimed));
  storeClaimed.forEach(function (it) {
    const id = String(Number(it.ItemId));
    assert((Number(s.items[id]) || 0) === (Number(preStoreInv[id]) || 0) + Number(it.ItemNum), "block store reward item not added: " + id);
  });
  info = pushInfo(r, 91001);
  assert(info.BlockInfo.StoreItems.length === 0 && info.BlockInfo.RewardedItems.length === storeClaimed.length, "block store not cleared after claim");
  r = call("CSActivityBlockGetStoreReward1Req", { ActivityId: 91001 });
  assert((first(r).Items || []).length === 0, "block store claimed twice");
  // 接入 act_block_tbact_block.activity_task：同步任务并推送/展示已领任务。
  const blkTaskIds = [910101, 910102, 910103, 910104, 910105, 910106];
  assert(blkTaskIds.every(function (tid) { return s.tasks.some(function (t) { return Number(t.taskId) === tid; }); }), "block activity_task synced into tasks");
  const blkTask101 = s.tasks.find(function (t) { return Number(t.taskId) === 910101; });
  assert(blkTask101 && Number(blkTask101.status) === 1, "block activity task 910101 progressed by condition");
  blkTask101.status = 2;
  r = call("CSActivityBlockGetStoreReward1Req", { ActivityId: 91001 });
  info = pushInfo(r, 91001);
  assert(Array.isArray(info.RewardedTaskIds) && info.RewardedTaskIds.map(Number).indexOf(910101) >= 0, "block activity RewardedTaskIds exposed in activity info");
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
  log("方块：自选大奖、权重洗牌布格、回合中禁换大奖、开始/点格扣道具/重复拒绝、商店奖励领取、activity_task同步、下一层推进、进度档位奖励");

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
  // 发送赐福需消耗配置的赐福道具（alliancegift/guild_lingchi_chest count_item_id）。
  s.items["642"] = 3;
  s.items["635"] = 3;
  s.items["634"] = 3;
  r = call("CSCreateGuildReq", { GuildName: "灵池" + String(userId).slice(-4) });
  assert(Number(first(r).Result) === 0 && s.guild, "spirit pool test guild creation failed: " + JSON.stringify(first(r)));
  // 准备第二成员用于领取赐福（不能领取自己发送的赐福）。
  const spiritMemberKey = "u_" + (userId + 1) + "_s_1";
  const spiritMemberId = userId + 1;
  let sm = null;
  store.runWithSave(spiritMemberKey, function () {
    sm = store.loadSave(spiritMemberKey, { userId: spiritMemberId, serverId: 1, roleId: spiritMemberId, name: "同门灵池" });
  });
  function asMember(fn) {
    return store.runWithSave(spiritMemberKey, function () { return fn(sm); });
  }
  asMember(function () { call("CSGuildApplyJoinReq", { GuildId: s.guild.id }); });
  call("CSGuildHandleApplyPlayerReq", { Target: spiritMemberId, IsAccept: true });
  assert((s.guild.members || []).some(function (m) { return Number(m.roleId) === spiritMemberId; }), "spirit pool test second member joined");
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
  // 单个领取（uid6 为 pay 类型），发送者本人不可领，由同门领取后进入付费记录。
  r = call("CSBlessingTakeNewReq", { RoleId: userId, BlessingUniqueId: uid6 });
  assert(Object.keys(first(r).Rewards || {}).length === 0, "sender cannot take own blessing");
  r = asMember(function () { return call("CSBlessingTakeNewReq", { RoleId: spiritMemberId, BlessingUniqueId: uid6 }); });
  resp = first(r);
  assert(Number(resp.BlessingUniqueId) === uid6 && Object.keys(resp.Rewards || {}).length > 0, "blessing take new gave no rewards");
  r = asMember(function () { return call("CSBlessingTakeNewReq", { RoleId: spiritMemberId, BlessingUniqueId: uid6 }); });
  assert(Object.keys(first(r).Rewards || {}).length === 0, "blessing taken twice");
  r = call("CSSpiritPoolGetPayRecordReq", { RoleId: userId, Cnt: 10 });
  assert((first(r).PayRecordList || []).length === 1 && Number(first(r).PayRecordList[0].CfgId) === 6, "spirit pool pay record mismatch");
  // 批量领取：先取 pay（只剩 cfg98），再取 normal（cfg10001）。
  r = asMember(function () { return call("CSBlessingTakeBatchNewReq", { ChestType: 1 }); });
  resp = first(r);
  assert(Number(resp.GiftCount) === 1 && Object.keys(resp.Rewards || {}).length > 0, "blessing batch take pay failed");
  r = asMember(function () { return call("CSBlessingTakeBatchNewReq", { ChestType: 0 }); });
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

  // ================= 10) 真实行为埋点路径（建筑/炼丹道具加速、创建仙门灵玉、互助持久化、妖王推送）=================
  const realKey = "u_" + (960000000 + Math.floor(Math.random() * 3000000)) + "_s_1";
  store.runWithSave(realKey, function () {
    const rUserId = Number(realKey.split("_")[1]);
    const rs = store.loadSave(realKey, { userId: rUserId, serverId: 1, roleId: rUserId, name: "埋点测试" });
    // 先同步宾果任务，后续真实行为应即时推进并推送 SCTaskChangedNotifyResp。
    call("CSBuildingRefreshV2", { Id: 1001, Reason: 0 });

    // 10a) 建筑升级中 CostItems(1015) 加速：扣道具、itemSpent[1015]、speedUpMs +60000、8310012 跨阈值。
    const b1001 = (rs.buildings || []).find(function (b) { return Number(b.id) === 1001; });
    assert(!!b1001, "real test building 1001 missing");
    const now0 = Date.now();
    b1001.upgradeEnd = now0 + 3600000;
    rs.items["1015"] = 3;
    rs.counters.speedUpMs = 2999 * 60000;
    rs.counters.itemSpent = {};
    const tSpeed = (rs.tasks || []).find(function (t) { return Number(t.taskId) === 8310012; });
    tSpeed.status = 0; tSpeed.progress = 0;
    let rr = call("CSBuildingSpeedUpV2", { Id: 1001, Lingyu: false, CostItems: [{ ItemId: 1015, Count: 1 }] });
    assert(Number(rs.items["1015"]) === 2, "building CostItems speedup did not consume 1015");
    assert(Number(rs.counters.speedUpMs) === 3000 * 60000, "building CostItems speedup did not add 60000ms to speedUpMs: " + rs.counters.speedUpMs);
    assert(Number((rs.counters.itemSpent || {})["1015"]) === 1, "building CostItems speedup did not track itemSpent[1015]");
    assert(Number(b1001.upgradeEnd) <= now0 + 3600000 - 55000 && Number(b1001.upgradeEnd) > now0, "building CostItems speedup did not reduce upgradeEnd by ~60000ms");
    assert(Number(tSpeed.status) === 1 && Number(tSpeed.progress) === 3000, "8310012 not Finished after building item speedup: " + tSpeed.status + "/" + tSpeed.progress);
    const pushSpeed = find(rr, "SCTaskChangedNotifyResp");
    assert(pushSpeed && (pushSpeed.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310012 && Number(t.Status) === 1; }), "building item speedup missing SCTaskChangedNotifyResp for 8310012");

    // 10b) 炼丹加速 1015：应按 constant.speedup_map_id_time 计 60000ms（非 1 秒），并即时推送 8310012。
    rs.items["1301"] = 100000;
    rs.items["1501"] = 100000;
    call("CSStartAlchimiaReq", { FormulationGroupId: 101, Count: 1, LineType: 1 });
    const line = ((rs.alchimia && rs.alchimia.lines) || {})["1"];
    assert(!!line, "alchimia line 1 not started for speedup test");
    line.endMs = Date.now() + 3600000;
    rs.items["1015"] = 3;
    rs.counters.speedUpMs = 2999 * 60000;
    rs.counters.itemSpent = {};
    const tSpeedAl = (rs.tasks || []).find(function (t) { return Number(t.taskId) === 8310012; });
    tSpeedAl.status = 0; tSpeedAl.progress = 0;
    const endBeforeAl = Number(line.endMs);
    rr = call("CSAlchimiaSpeedUpReq", { LineType: 1, CostItems: [{ ItemId: 1015, Count: 1 }] });
    assert(Number(rs.items["1015"]) === 2, "alchimia speedup did not consume 1015");
    assert(Number(rs.counters.speedUpMs) === 3000 * 60000, "alchimia 1015 speedup should add 60000ms (not 1000ms): " + rs.counters.speedUpMs);
    assert(Number((rs.counters.itemSpent || {})["1015"]) === 1, "alchimia speedup did not track itemSpent[1015]");
    assert(endBeforeAl - Number(line.endMs) >= 55000 && endBeforeAl - Number(line.endMs) <= 65000, "alchimia speedup endMs reduction not ~60000ms: " + (endBeforeAl - Number(line.endMs)));
    assert(Number(tSpeedAl.status) === 1, "8310012 not Finished after alchimia item speedup: " + tSpeedAl.status);
    const pushAl = find(rr, "SCTaskChangedNotifyResp");
    assert(pushAl && (pushAl.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310012 && Number(t.Status) === 1; }), "alchimia speedup missing SCTaskChangedNotifyResp for 8310012");

    // 10c) 创建仙门扣 1000 灵玉：追入 itemSpent[2] 并推进 8310008 到 Finished(5000/5000) 且即时推送。
    rs.items["2"] = 5000;
    rs.counters.itemSpent = { "2": 4000 };
    const tLingyu = (rs.tasks || []).find(function (t) { return Number(t.taskId) === 8310008; });
    tLingyu.status = 0; tLingyu.progress = 0;
    const lingyuBefore = Number(rs.items["2"]);
    rr = call("CSCreateGuildReq", { GuildName: "仙门" + String(rUserId).slice(-4), FlagId: 1, FlagColor: 0 });
    assert(Number(first(rr).Result) === 0 && rs.guild, "real test guild creation failed");
    assert(Number(rs.items["2"]) === lingyuBefore - 1000, "create guild did not consume 1000 lingyu");
    assert(Number((rs.counters.itemSpent || {})["2"]) === 5000, "create guild did not track 1000 lingyu spend: " + JSON.stringify(rs.counters.itemSpent));
    assert(Number(tLingyu.status) === 1 && Number(tLingyu.progress) === 5000, "8310008 not Finished after create guild lingyu spend");
    const pushLingyu = find(rr, "SCTaskChangedNotifyResp");
    assert(pushLingyu && (pushLingyu.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310008 && Number(t.Status) === 1; }), "create guild missing SCTaskChangedNotifyResp for 8310008");

    // 10d) 仙门互助：真实帮到他人后 guildHelpCount 持久化落盘，且 8310013 跨阈值 Finished 并推送。
    const ws = world.data();
    if (!ws.help || typeof ws.help !== "object") ws.help = { buildings: {}, daily: {} };
    if (!ws.help.buildings || typeof ws.help.buildings !== "object") ws.help.buildings = {};
    const helperKey = "999999999:1001";
    ws.help.buildings[helperKey] = { RoleID: 999999999, BuildingId: 1001, Level: 1, CreateTime: Date.now(), HelpCount: 0, MaxCount: 10 };
    try {
      rs.counters.guildHelpCount = 59;
      const tHelp = (rs.tasks || []).find(function (t) { return Number(t.taskId) === 8310013; });
      tHelp.status = 0; tHelp.progress = 0;
      rr = call("CSGuildHelpOtherReduceTimeReq", {});
      assert(Number(rs.counters.guildHelpCount) === 60, "guild help did not increment guildHelpCount");
      assert(Number(tHelp.status) === 1 && Number(tHelp.progress) === 60, "8310013 not Finished after guild help");
      const helpPush = find(rr, "SCTaskChangedNotifyResp");
      assert(helpPush && (helpPush.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310013 && Number(t.Status) === 1; }), "guild help missing SCTaskChangedNotifyResp for 8310013");
      const disk = JSON.parse(fs.readFileSync(store.savePathFor(realKey), "utf8"));
      assert(Number(disk.counters && disk.counters.guildHelpCount) === 60, "guildHelpCount not persisted to save file: " + (disk.counters && disk.counters.guildHelpCount));
      const diskTask = (disk.tasks || []).find(function (t) { return Number(t.taskId) === 8310013; });
      assert(diskTask && Number(diskTask.status) === 1, "task 8310013 status not persisted to save file");
    } finally {
      delete ws.help.buildings[helperKey];
      world.save();
    }

    // 10e) 讨伐妖王：真实发起一次 GvG Boss 战后 bossBattleCount 14→15，8310011 即时 Finished 并推送。
    rs.counters.bossBattleCount = 14;
    const tBoss = (rs.tasks || []).find(function (t) { return Number(t.taskId) === 8310011; });
    tBoss.status = 0; tBoss.progress = 0;
    rr = call("CSGvgGuildBossLaunchBattleReq", {});
    assert(Number(rs.counters.bossBattleCount) === 15, "boss battle did not increment bossBattleCount");
    assert(Number(tBoss.status) === 1 && Number(tBoss.progress) === 15, "8310011 not Finished after boss battle: " + tBoss.status + "/" + tBoss.progress);
    const bossPush = find(rr, "SCTaskChangedNotifyResp");
    assert(bossPush && (bossPush.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310011 && Number(t.Status) === 1; }), "boss battle missing SCTaskChangedNotifyResp for 8310011");

    // 10f) 弟子冷却道具加速按道具面值(1015=60000ms)计入而非整段 2h 冷却；灵玉加速不计入 8310012。
    if (!Array.isArray(rs.apprentices)) rs.apprentices = [];
    if (!rs.apprentices.length) {
      rs.apprentices.push({
        id: 70001, configId: 1, name: "测试弟子", realm: 1001, exp: 0, age: 18,
        lifetime: 100, deathTime: Date.now() + 1000000000, buildingId: 0,
        createTime: Date.now(), potential: 0, produce: 0, manage: 0, outdoor: 0,
        ability: 0, species: 1, attrs: [11]
      });
    }
    const appr = rs.apprentices[0];
    assert(!!appr, "real test apprentice missing");
    const apprId = Number(appr.id);
    rs.items["1015"] = 2;
    rs.counters.speedUpMs = 2999 * 60000;
    rs.counters.itemSpent = {};
    const tSpeedRole = (rs.tasks || []).find(function (t) { return Number(t.taskId) === 8310012; });
    tSpeedRole.status = 0; tSpeedRole.progress = 0;
    appr.nextTryRealmUpTime = Date.now() + 2 * 3600000;
    rr = call("CSAppRealmCdSpeedUpReq", { ApprenticeId: apprId, CostItems: [{ ItemId: 1015, Count: 1 }] });
    assert(Number(rs.items["1015"]) === 1, "apprentice cooldown item speedup did not consume 1015");
    assert(Number(rs.counters.speedUpMs) === 3000 * 60000, "apprentice cooldown 1015 should add 60000ms (not full 2h cooldown): " + rs.counters.speedUpMs);
    assert(Number((rs.counters.itemSpent || {})["1015"]) === 1, "apprentice cooldown speedup did not track itemSpent[1015]");
    assert(Number(appr.nextTryRealmUpTime) === 0, "apprentice cooldown not cleared after item speedup");
    assert(Number(tSpeedRole.status) === 1, "8310012 not Finished after apprentice 1015 speedup");
    const pushRole = find(rr, "SCTaskChangedNotifyResp");
    assert(pushRole && (pushRole.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310012 && Number(t.Status) === 1; }), "apprentice speedup missing SCTaskChangedNotifyResp for 8310012");
    // 冷却 <= 0 时不再扣道具。
    rs.items["1015"] = 2;
    appr.nextTryRealmUpTime = 0;
    call("CSAppRealmCdSpeedUpReq", { ApprenticeId: apprId, CostItems: [{ ItemId: 1015, Count: 1 }] });
    assert(Number(rs.items["1015"]) === 2, "apprentice speedup consumed item even with zero cooldown");
    // 灵玉加速（建筑/弟子）不计入 8310012，只计 itemSpent[2]。
    const bBuilding = (rs.buildings || []).find(function (b) { return Number(b.id) === 1001; });
    bBuilding.upgradeEnd = Date.now() + 3600000;
    rs.items["2"] = 100000;
    rs.counters.speedUpMs = 123456;
    rs.counters.itemSpent = {};
    tSpeedRole.status = 0; tSpeedRole.progress = 0;
    const lingyuBeforeSpeed = Number(rs.items["2"]);
    rr = call("CSBuildingSpeedUpV2", { Id: 1001, Lingyu: true });
    const spent2Before = Number((rs.counters.itemSpent || {})["2"]) || 0;
    assert(Number(rs.items["2"]) < lingyuBeforeSpeed, "building Lingyu speedup did not consume lingyu");
    assert(spent2Before > 0, "building Lingyu speedup did not track itemSpent[2]");
    assert(Number(rs.counters.speedUpMs) === 123456, "Lingyu speedup must not add to speedUpMs: " + rs.counters.speedUpMs);
    assert(Number(tSpeedRole.status) === 0, "Lingyu speedup wrongly progressed 8310012: " + tSpeedRole.status);
    appr.nextTryRealmUpTime = Date.now() + 2 * 3600000;
    rs.items["2"] = 100000;
    rs.counters.speedUpMs = 123456;
    const lingyuBeforeAppr = Number(rs.items["2"]);
    call("CSAppRealmCdSpeedUpReq", { ApprenticeId: apprId, Lingyu: true });
    assert(Number(rs.items["2"]) < lingyuBeforeAppr, "apprentice Lingyu speedup did not consume lingyu");
    assert(Number(rs.counters.speedUpMs) === 123456, "apprentice Lingyu speedup must not add to speedUpMs: " + rs.counters.speedUpMs);
    assert(Number(tSpeedRole.status) === 0, "apprentice Lingyu speedup wrongly progressed 8310012");
  });
  log("真实行为埋点路径：建筑/炼丹/弟子冷却加速(按道具面值 1015=60000ms)、灵玉加速不计入 8310012、创建仙门灵玉、互助存档持久化、妖王跨阈值推送 均通过");

  // ================= 12) 灵蛋（活动 416，act_type 91）：选蛋/孵化/蛋篮领奖 =================
  s.items["1000420"] = 100;
  delete s.activities["416"];
  let er = call("CSActEggsChooseEggReq", { ActivityId: 416, EggId: 10001 });
  assert(er[0].name === "SCActEggsChooseEggResp" && Number(first(er).EggId) === 10001, "eggs choose egg response");
  assert(Number(s.activities["416"].data.chosenBeastId) === 10001, "eggs chosen beast id persisted");
  const eggCostRow = config.rawTable("act_eggs_tbacteggs").find(function (x) { return Number(x.activity_id) === 416; });
  const eggCostNum = Math.max(1, Number(eggCostRow.cost_item[1]) || 10);
  const eggInvBefore = Number(s.items["1000420"]);
  er = withRandom([0, 0, 0, 0, 0], function () { return call("CSActEggsHatchOneReq", { ActivityId: 416 }); });
  assert(er[0].name === "SCActEggsHatchOneResp", "eggs hatch response name");
  const eggHatch = first(er);
  assert(eggHatch.Record && Array.isArray(eggHatch.Record.FilledEggs) && eggHatch.Record.FilledEggs.length === 1, "eggs hatch returns filled egg record");
  assert(Number(s.activities["416"].data.totalHatchCount) === 1 && Number(s.activities["416"].data.basketCount) === 1, "eggs first hatch increments hatch count and basket");
  assert(Number(s.activities["416"].data.points) >= 10 && Number(s.activities["416"].data.freeUsed) === 1, "eggs first hatch grants points and uses daily free quota");
  assert(Number(s.items["1000420"]) >= eggInvBefore, "eggs first daily free hatch must not consume paid cost");
  // 当日免费次数用尽后：付费材料不足时孵化被拒绝，不扣材料也不增加蛋篮
  const eggSpentBefore = Number((s.counters.itemSpent || {})["1000420"]) || 0;
  s.items["1000420"] = eggCostNum - 1;
  er = call("CSActEggsHatchOneReq", { ActivityId: 416 });
  assert(!(first(er).Record && Array.isArray(first(er).Record.FilledEggs) && first(er).Record.FilledEggs.length), "eggs paid hatch insufficient cost rejected");
  assert(Number(s.activities["416"].data.basketCount) === 1 && Number(s.activities["416"].data.totalHatchCount) === 1 && Number(s.items["1000420"]) === eggCostNum - 1, "eggs rejected paid hatch leaves state and cost untouched");
  assert((Number((s.counters.itemSpent || {})["1000420"]) || 0) === eggSpentBefore, "eggs rejected paid hatch does not record item spend");
  // 材料足够时第二次孵化扣除配置 cost_item（硬保底/档位奖励另行到账）
  s.items["1000420"] = eggCostNum;
  er = withRandom([0, 0, 0, 0, 0], function () { return call("CSActEggsHatchOneReq", { ActivityId: 416 }); });
  assert(Number(s.activities["416"].data.basketCount) === 2 && Number(s.activities["416"].data.totalHatchCount) === 2, "eggs second hatch increments basket to 2");
  assert((Number((s.counters.itemSpent || {})["1000420"]) || 0) === eggSpentBefore + eggCostNum, "eggs paid hatch consumes configured cost item");
  assert(Number(s.items["1000420"]) > 0, "eggs paid hatch grants configured reward items");
  // 蛋篮领奖：合并发放并在背包到账，清空 basketCount；重复领取拒绝
  const eggBeforeBasket = Number(s.items["1000420"]) || 0;
  er = call("CSActEggsCollectBasketReq", { ActivityId: 416 });
  let basketResp = er.find(function (x) { return x.name === "SCActEggsCollectBasketResp"; });
  assert(basketResp && (basketResp.obj.Rewards || []).length >= 1, "eggs collect basket grants rewards");
  assert(er.some(function (x) { return x.name === "SCItemListResp"; }), "eggs collect basket pushes item list");
  assert(Number(s.activities["416"].data.basketCount) === 0, "eggs collect basket clears basket count");
  const eggAfterBasket = Number(s.items["1000420"]) || 0;
  assert(eggAfterBasket > eggBeforeBasket, "eggs basket reward added to inventory: " + eggBeforeBasket + " -> " + eggAfterBasket);
  er = call("CSActEggsCollectBasketReq", { ActivityId: 416 });
  basketResp = er.find(function (x) { return x.name === "SCActEggsCollectBasketResp"; });
  assert(basketResp && (basketResp.obj.Rewards || []).length === 0 && Number(s.items["1000420"]) === eggAfterBasket, "eggs collect basket duplicate rejected");
  log("灵蛋：选蛋/每日免费与付费孵化扣费/蛋篮合并发奖并清空/重复领取拒绝");

  // ================= 13) 探宝（活动 346，act_type 74）：任务未达拒绝/达标领取/去重 =================
  s.items["1000011"] = 200;
  delete s.activities["346"];
  const tanbaoRows = config.rawTable("acttanbao_tbtanbaotask");
  const tanbaoTask1 = tanbaoRows.find(function (x) { return Number(x.act_id) === 346 && Number(x.id) === 1; });
  const tanbaoTask2 = tanbaoRows.find(function (x) { return Number(x.act_id) === 346 && Number(x.id) === 2; });
  const tanbaoNeed1 = Number(tanbaoTask1.cost_item[0][1]);
  const tanbaoNeed2 = Number(tanbaoTask2.cost_item[0][1]);
  // 未完成（进度 0）时领取任务 1 被拒绝
  const tbInv0 = Number(s.items["1000011"]);
  let tr = call("CSActTanBaoTakeTaskReward", { ActivityId: 346, CfgIds: [1] });
  assert(tr[0].name === "SCActTanBaoTakeTaskReward", "tanbao task reward response name");
  assert((s.activities["346"].rewarded || []).indexOf(1) < 0, "tanbao incomplete task 1 rejected");
  assert(!tr.some(function (x) { return x.name === "SCItemListResp"; }) && Number(s.items["1000011"]) === tbInv0, "tanbao incomplete task grants no items");
  // 开箱累积探宝进度（costItemCnt）直至达到任务 1 门槛
  let tbGuards = 0;
  while (Number(s.activities["346"].data.costItemCnt || 0) < tanbaoNeed1 && tbGuards++ < 30) {
    call("CSActTanBaoOpenBox1", { ActivityId: 346, BoxIdx: 1 });
  }
  assert(Number(s.activities["346"].data.costItemCnt) >= tanbaoNeed1, "tanbao open boxes accumulates progress to task 1 threshold: " + s.activities["346"].data.costItemCnt);
  assert(Number(s.activities["346"].data.totalOpenCnt) === tbGuards && Number(s.items["1000011"]) < tbInv0, "tanbao open consumes items and counts opens");
  // 未达到更高门槛的任务 2 仍被拒绝
  if (Number(s.activities["346"].data.costItemCnt) < tanbaoNeed2) {
    tr = call("CSActTanBaoTakeTaskReward", { ActivityId: 346, CfgIds: [2] });
    assert((s.activities["346"].rewarded || []).indexOf(2) < 0 && !tr.some(function (x) { return x.name === "SCItemListResp"; }), "tanbao higher-threshold task 2 still rejected");
  }
  // 达标后领取任务 1 成功，发奖并落盘；重复领取去重
  const tbInvBeforeClaim = Number(s.items["1000011"]);
  const tbItem1016Before = Number(s.items["1016"]) || 0;
  tr = call("CSActTanBaoTakeTaskReward", { ActivityId: 346, CfgIds: [1] });
  assert(tr.some(function (x) { return x.name === "SCItemListResp"; }), "tanbao completed task 1 claim pushes item list");
  assert((s.activities["346"].rewarded || []).indexOf(1) >= 0, "tanbao completed task 1 marked rewarded");
  assert(Number(s.items["1016"]) === tbItem1016Before + 1 && Number(s.items["1000011"]) === tbInvBeforeClaim + 5, "tanbao task 1 rewards granted per config");
  tr = call("CSActTanBaoTakeTaskReward", { ActivityId: 346, CfgIds: [1] });
  assert(!tr.some(function (x) { return x.name === "SCItemListResp"; }) && Number(s.items["1016"]) === tbItem1016Before + 1, "tanbao duplicate task claim deduped");
  // 非法任务 ID 拒绝
  tr = call("CSActTanBaoTakeTaskReward", { ActivityId: 346, CfgIds: [999999] });
  assert((s.activities["346"].rewarded || []).indexOf(999999) < 0 && !tr.some(function (x) { return x.name === "SCItemListResp"; }), "tanbao invalid task id rejected");
  log("探宝：未达门槛拒绝/开箱累积进度/达标领取发奖/重复与非法任务拒绝");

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
    "CSBlessingToLotusReq", "CSBlessingToLotusBatchReq", "CSGetLotusReq", "CSGetBlessRecordsReq",
    "CSActEggsChooseEggReq", "CSActEggsHatchOneReq", "CSActEggsCollectBasketReq",
    "CSActTanBaoOpenBox1", "CSActTanBaoTakeTaskReward"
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
