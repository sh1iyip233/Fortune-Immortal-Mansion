"use strict";
/*
 * Limited-time activity regression test (fund / gacha / rank / battlepass).
 * Usage: node test_activities.js   (server must be running on 127.0.0.1:5300)
 */

const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");

const HOST = process.env.ZH_HOST || "127.0.0.1";
const PORT = Number(process.env.ZH_PORT || 5300);
const URL = "ws://" + HOST + ":" + PORT + "/ws";
const API_BASE = "http://" + HOST + ":" + PORT;

function secretHash(e, t) {
  var i = 8e6,
    n = ((e << 12 >>> 0) - t >>> 0 << 6 >>> 0) - e >>> 0,
    a = ((t << 10 >>> 0) - e >>> 0 << 4 >>> 0) - t >>> 0;
  return ((n %= i) * (a %= i) & 4294967295) >>> 0;
}
function encodeClientFrame(msgId, cSerialId, payload) {
  const body = Buffer.from(payload);
  framing.xorCoding(msgId + cSerialId, body);
  const out = Buffer.alloc(10 + body.length);
  out[0] = (msgId >>> 8) & 255; out[1] = msgId & 255;
  out[2] = (cSerialId >>> 24) & 255; out[3] = (cSerialId >>> 16) & 255;
  out[4] = (cSerialId >>> 8) & 255; out[5] = cSerialId & 255;
  const h = secretHash(msgId, cSerialId);
  out[6] = (h >>> 24) & 255; out[7] = (h >>> 16) & 255; out[8] = (h >>> 8) & 255; out[9] = h & 255;
  body.copy(out, 10);
  return out;
}
function decodeServerFrame(buf) {
  const msgId = ((buf[0] << 8) | buf[1]) >>> 0;
  const cSerialId = (((buf[2] << 24) | (buf[3] << 16) | (buf[4] << 8) | buf[5]) >>> 0);
  const body = Buffer.from(buf.subarray(11));
  framing.xorCoding(msgId + cSerialId, body);
  return { msgId, cSerialId, name: proto.nameById(msgId), body };
}
async function api(path, opts) {
  const resp = await fetch(API_BASE + path, {
    method: (opts && opts.method) || "GET",
    headers: Object.assign({ "Content-Type": "application/json" }, (opts && opts.headers) || {}),
    body: opts && opts.body ? JSON.stringify(opts.body) : undefined
  });
  const text = await resp.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { raw: text }; }
  return { status: resp.status, data: data };
}
function assert(cond, msg) { if (!cond) throw new Error("ASSERT FAILED: " + msg); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function log(msg) { console.log("  [ok] " + msg); }

async function main() {
  const username = "act_" + Date.now().toString(36);
  const password = "test1234";
  const reg = await api("/api/auth/register", { method: "POST", body: { username, password, nickname: "活动测试" } });
  assert(reg.status === 200 && reg.data.ok && reg.data.token, "register failed");
  const token = reg.data.token;
  const userId = Number(reg.data.userId);
  const socket = await new Promise(function (resolve, reject) {
    const s = new WebSocket(URL);
    const timer = setTimeout(function () { reject(new Error("connect timeout")); }, 5000);
    s.on("open", function () { clearTimeout(timer); resolve(s); });
    s.on("error", function (e) { clearTimeout(timer); reject(e); });
  });
  const received = [];
  let waiters = [];
  const sendMarks = new Map();
  socket.on("message", function (data) {
    const f = decodeServerFrame(data);
    f.obj = null;
    try { f.obj = proto.decodeMessage(f.name, f.body); } catch (e) { f.decodeError = e.message; }
    received.push(f);
    const pending = waiters;
    waiters = [];
    pending.forEach(function (w) { w(); });
  });
  let serial = 0;
  function send(name, obj) {
    const id = proto.idByName(name);
    if (id === null || id === undefined) throw new Error("unknown req " + name);
    serial += 1;
    const cid = serial;
    sendMarks.set(cid, received.length);
    socket.send(encodeClientFrame(id, cid, proto.encodeMessage(name, obj || {})), { binary: true });
    return cid;
  }
  function waitFor(predicate, timeoutMs, label) {
    return new Promise(function (resolve, reject) {
      const start = Date.now();
      function check() {
        const hit = received.find(predicate);
        if (hit) return resolve(hit);
        if (Date.now() - start > (timeoutMs || 5000)) return reject(new Error("timeout waiting for " + (label || "frame")));
        waiters.push(check);
        setTimeout(check, 40);
      }
      check();
    });
  }
  async function settleReceived() {
    // 等本请求批次内的 cserial=0 推送帧全部到达后再发下一个请求，保证 sendMarks 边界准确。
    let last = received.length;
    for (let i = 0; i < 20; i++) {
      await sleep(10);
      if (received.length === last) return;
      last = received.length;
    }
  }
  async function call(reqName, body, respName, timeoutMs) {
    const cid = send(reqName, body || {});
    const f = await waitFor(function (x) { return x.cSerialId === cid && x.name === respName; }, timeoutMs || 5000, respName);
    if (f.decodeError) throw new Error(respName + " decode error: " + f.decodeError);
    f.cid = cid;
    await settleReceived();
    return f;
  }
  async function pushed(cid, name, timeoutMs) {
    // 非主响应帧以 cserial=0 下发，用请求发出水位关联到本次请求。
    const mark = sendMarks.has(cid) ? sendMarks.get(cid) : 0;
    return waitFor(function (f) {
      return received.indexOf(f) >= mark && f.cSerialId === 0 && f.name === name;
    }, timeoutMs || 5000, name);
  }

  await call("CSServerListLS", { UserId: userId, UserName: username, Token: token, ClientTS: Date.now() }, "SCServerListResp");
  const cidLogin = send("CSLogin", { ServerId: 1, UserId: userId, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows" });
  const loginMark = sendMarks.get(cidLogin) || 0;
  await waitFor(function (f) { return f.cSerialId === cidLogin && f.name === "SCLoginResp"; }, 8000, "SCLoginResp");
  await waitFor(function (f) { return f.cSerialId === 0 && f.name === "SCLoginComplete"; }, 8000, "SCLoginComplete");
  const loginActs = received.find(function (f, idx) {
    return idx >= loginMark && f.cSerialId === 0 && f.name === "SCNotifyAllActivityInfo";
  });
  assert(loginActs, "login activity frame missing");
  const infoOf = function (id) {
    const all = received.filter(function (f) { return f.name === "SCNotifyActivityInfo" || f.name === "SCNotifyAllActivityInfo"; });
    for (let i = all.length - 1; i >= 0; i--) {
      const hit = (all[i].obj.Infos || []).find(function (x) { return Number(x.ActivityId) === Number(id); });
      if (hit) return hit;
    }
    return null;
  };
  log("login ok (activity info gated by newbie guide as expected)");

  // ---- 1) Turntable spin (activity 9007, free gift 990021 grants draw item 990003) ----
  const buyFree = await call("CSBuyGiftRewardReq", { GiftId: 990021 }, "SCBuyGiftRewardResp");
  assert((buyFree.obj.Items || []).some(function (it) { return Number(it.ItemId) === 990003; }), "free turntable gift did not give draw item");
  const spin = await call("CSTurnTableSpinReq", { ActivityId: 9007, Cnt: 1 }, "SCTurnTableSpinResp");
  assert((spin.obj.Items || []).length > 0 && (spin.obj.RewardIds || []).length === 1, "turntable spin did not pay out");
  const tPush = await pushed(spin.cid, "SCNotifyActivityInfo");
  const tInfo1 = (tPush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 9007; });
  assert(tInfo1 && Number(tInfo1.ProgressDict.all) === 1, "turntable progress not persisted");
  const spin2 = await call("CSTurnTableSpinReq", { ActivityId: 9007, Cnt: 1 }, "SCTurnTableSpinResp");
  assert((spin2.obj.Items || []).length === 0, "turntable spin without draw item still paid out");
  const sw = await call("CSTurnTableSwitchReq", { ActivityId: 9007, GroupIndex: 1 }, "SCTurnTableSwitchResp");
  assert(Number(sw.obj.GroupIndex) === 1, "turntable switch failed");
  log("turntable spin ok (draw consumed, weighted reward, progress=1)");

  // ---- 2) Corona wheel (activity 1080801, wheel 10001) ----
  const payCorona = await call("CSGMRecharge", { GoodsID: "SZTY206060006", CommodityId: 980504 }, "SCGMRecharge");
  assert(Number(payCorona.obj.ErrCode) === 0, "corona gift recharge failed");
  const cDrawFree = await call("CSActCoronaDrawReq", { CfgId: 1080801, WheelId: 10001, IsFree: true, Count: 1 }, "SCActCoronaDrawResp");
  assert((cDrawFree.obj.Items || []).length > 0 && (cDrawFree.obj.SelectedPoolId || []).length === 1, "corona free draw failed");
  const leftSum = function (w) {
    return Object.keys((w && w.LeftItem) || {}).reduce(function (n, k) { return n + (Number(w.LeftItem[k]) || 0); }, 0);
  };
  assert(cDrawFree.obj.WheelInfo && Number(cDrawFree.obj.WheelInfo.WheelId) === 10001 && Number(cDrawFree.obj.WheelInfo.TotalDrawCount) === 1 && Object.keys(cDrawFree.obj.WheelInfo.LeftItem || {}).length === 9 && leftSum(cDrawFree.obj.WheelInfo) === 77, "corona wheel info after free draw should have TotalDrawCount=1 and 77 items left");
  const cDraw2 = await call("CSActCoronaDrawReq", { CfgId: 1080801, WheelId: 10001, IsFree: false, Count: 2 }, "SCActCoronaDrawResp");
  assert((cDraw2.obj.SelectedPoolId || []).length === 2, "corona paid 2x draw failed");
  assert(Number(cDraw2.obj.WheelInfo.TotalDrawCount) === 3 && leftSum(cDraw2.obj.WheelInfo) === 75, "corona paid 2x draw should advance TotalDrawCount to 3 and leave 75 items");
  const cInfoPush = await pushed(cDraw2.cid, "SCNotifyActivityInfo");
  const cInfo = (cInfoPush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 1080801; });
  assert(cInfo && cInfo.ActCoronaInfo && Number(cInfo.ActCoronaInfo.DailyScore) === 3, "corona daily score mismatch: " + (cInfo && cInfo.ActCoronaInfo && cInfo.ActCoronaInfo.DailyScore));
  const cSet = await call("CSActCoronaSetBigRewardReq", { CfgId: 1080801, WheelId: 10001, BigReward: { "1000101": 1 } }, "SCActCoronaSetBigRewardResp");
  assert(Number(cSet.obj.WheelInfo.BigReward["1000101"]) === 1, "corona big reward not stored");
  const cHist = await call("CSActCoronaGetHistoryInfoReq", { CfgId: 1080801 }, "SCActCoronaGetHistoryInfoResp");
  assert((cHist.obj.History || []).length >= 1, "corona history missing");
  log("corona wheel ok (free+paid draws, daily score=3, big reward, history)");

  // ---- 3) Pyramid draw (activity 387) ----
  const payPyr = await call("CSGMRecharge", { GoodsID: "SZTY206060030", CommodityId: 980104 }, "SCGMRecharge");
  assert(Number(payPyr.obj.ErrCode) === 0, "pyramid gift recharge failed");
  const pDraw = await call("CSActPyramidDraw", { ActivityId: 387, Count: 2 }, "SCActPyramidDraw");
  assert((pDraw.obj.Results || []).length === 2, "pyramid draw results missing");
  assert((pDraw.obj.Results || []).every(function (r) { return (r.Rewards || []).length > 0; }), "pyramid draw yielded no rewards");
  const pPush = await pushed(pDraw.cid, "SCNotifyActivityInfo");
  const pInfo = (pPush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 387; });
  assert(pInfo && pInfo.ActPyramidInfo && Number(pInfo.ActPyramidInfo.TotalDrawCount) === 2, "pyramid total draw count not persisted");
  const pSelect = await call("CSActPyramidSelectBigReward", { ActivityId: 387, BigRewardId: 1000225, DefaultBigRewardId: 1000225 }, "SCActPyramidSelectBigReward");
  const pSelectPush = await pushed(pSelect.cid, "SCNotifyActivityInfo");
  const pSelectInfo = (pSelectPush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 387; });
  assert(pSelectInfo && pSelectInfo.ActPyramidInfo && Number(pSelectInfo.ActPyramidInfo.SelectBigRewardId) === 1000225 && Number(pSelectInfo.ActPyramidInfo.DefaultSelectBigRewardId) === 1000225, "pyramid big reward selection persisted in activity info");
  log("pyramid draw ok (2 results, big reward selected)");

  // ---- 4) Eggs (activity 1090501) ----
  const payEgg = await call("CSGMRecharge", { GoodsID: "SZTY206060012", CommodityId: 980404 }, "SCGMRecharge");
  assert(Number(payEgg.obj.ErrCode) === 0, "eggs gift recharge failed");
  const choose = await call("CSActEggsChooseEggReq", { ActivityId: 1090501, EggId: 20001 }, "SCActEggsChooseEggResp");
  assert(Number(choose.obj.EggId) === 20001, "eggs choose failed");
  const hatch1 = await call("CSActEggsHatchOneReq", { ActivityId: 1090501 }, "SCActEggsHatchOneResp");
  assert(hatch1.obj.Record && (hatch1.obj.Record.TotalRewards || []).length > 0, "eggs hatch 1 gave no reward");
  const hatch2 = await call("CSActEggsHatchOneReq", { ActivityId: 1090501 }, "SCActEggsHatchOneResp");
  assert(hatch2.obj.Record && (hatch2.obj.Record.TotalRewards || []).length > 0, "eggs hatch 2 (paid) failed");
  const ePush = await pushed(hatch2.cid, "SCNotifyActivityInfo");
  const eInfo = (ePush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 1090501; });
  assert(eInfo && eInfo.ActEggsInfo && Number(eInfo.ActEggsInfo.TotalHatchCount) === 2 && Number(eInfo.ActEggsInfo.Points) === 20, "eggs state mismatch");
  log("eggs ok (choose, 2 hatches, points=20)");

  // ---- 5) TanBao (activity 346, free gift 991100 -> item 1000011) ----
  const buyTb = await call("CSBuyGiftRewardReq", { GiftId: 991100 }, "SCBuyGiftRewardResp");
  assert((buyTb.obj.Items || []).some(function (it) { return Number(it.ItemId) === 1000011; }), "tanbao free gift failed");
  await call("CSActTanBaoSelectBigReward", { ActivityId: 346, BigRewardIdx: 0 }, "SCActTanBaoSelectBigReward");
  const tbOpen = await call("CSActTanBaoOpenBox1", { ActivityId: 346, BoxIdx: 0 }, "SCActTanBaoOpenBox1");
  const tbPush = await pushed(tbOpen.cid, "SCNotifyActivityInfo");
  const tbInfo = (tbPush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 346; });
  assert(tbInfo && tbInfo.ActTanBao && Number(tbInfo.ActTanBao.TotalOpenCnt) === 1 && (tbInfo.ActTanBao.OpenedBoxRewards || []).length === 1, "tanbao open state mismatch");
  log("tanbao ok (big reward opened, TotalOpenCnt=1)");

  // ---- 6) Fund (activity 5005, fund gift 990005) ----
  const fundBefore = await call("CSGetActivityRewardReq", { ActivityId: 5005, RewardId: 500501 }, "SCGetActivityRewardResp");
  assert((fundBefore.obj.Items || []).length === 0, "fund reward granted before buying");
  const payFund = await call("CSGMRecharge", { GoodsID: "SZTY206060068", CommodityId: 990005 }, "SCGMRecharge");
  assert(Number(payFund.obj.ErrCode) === 0, "fund gift recharge failed");
  const fundPush = await pushed(payFund.cid, "SCNotifyActivityInfo");
  const fundInfo = (fundPush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 5005; });
  assert(fundInfo && (fundInfo.CommodityIdId || []).map(Number).indexOf(990005) >= 0, "fund purchase not reflected in CommodityIdId");
  const fundBlocked = await call("CSGetActivityRewardReq", { ActivityId: 5005, RewardId: 500501 }, "SCGetActivityRewardResp");
  assert((fundBlocked.obj.Items || []).length === 0, "fund reward granted below building-level progress");
  log("fund ok (purchase recorded, low progress blocked)");

  // ---- 7) Total charge (activity 9001, score item 81) ----
  const tcClaim = await call("CSGetActivityRewardReq", { ActivityId: 9001, RewardId: 0 }, "SCGetActivityRewardResp");
  assert((tcClaim.obj.Items || []).length > 0, "total-charge reward not granted (score item not accumulated?)");
  const tcPush = await pushed(tcClaim.cid, "SCNotifyActivityInfo");
  const tcInfo2 = (tcPush.obj.Infos || []).find(function (x) { return Number(x.ActivityId) === 9001; });
  assert(tcInfo2 && (tcInfo2.Rewarded || []).map(Number).indexOf(900101) >= 0, "total-charge reward not marked");
  assert(Number(tcInfo2.ProgressDict.Score) >= 600, "total-charge score not >= 600");
  const tcClaim2 = await call("CSGetActivityRewardReq", { ActivityId: 9001, RewardId: 0 }, "SCGetActivityRewardResp");
  assert((tcClaim2.obj.Items || []).length === 0, "total-charge reward granted twice");
  log("total charge ok (score=" + tcInfo2.ProgressDict.Score + ", reward 900101 claimed once)");

  // ---- 8) Rank + grand prize ----
  const rank = await call("CSQueryActivityRankList", { RankId: 100101 }, "SCQueryActivityRankList");
  assert((rank.obj.infos || []).length >= 2 && rank.obj.selfInfo && Number(rank.obj.selfInfo.Rank) > 0, "activity rank list missing");
  const selfRank = await call("CSQuerySelfActivityRankInfoReq", { RankId: 100101 }, "SCQuerySelfActivityRankInfoResp");
  assert(Number(selfRank.obj.Rank) > 0 && Number(selfRank.obj.Score) > 0, "self rank info missing");
  const gp = await call("CSQueryActivityGrandPrizeInfoReq", { ActivityId: 9007, BeginTime: 0 }, "SCQueryActivityGrandPrizeInfoResp");
  assert((gp.obj.Infos || []).length === 1, "grand prize info missing");
  log("rank ok (list=" + rank.obj.infos.length + ", selfRank=" + selfRank.obj.Rank + ")");

  // ---- 9) Battle pass (activity 7001; claim chapter task for 1 exp first) ----
  await call("CSTaskGetRewardReq", { TaskIds: [32101] }, "SCTaskGetRewardResp");
  const bpClaim = await call("CSGetBpActivityRewardReq", { BattlePassId: 7001 }, "SCGetBpActivityRewardResp");
  assert(Number(bpClaim.obj.RewardId) > 0 && (bpClaim.obj.Items || []).length > 0, "battle pass free reward not granted");
  const bpBuy = await call("CSActivityBattlePassBuyCounterReq", { ActivityId: 7001, Count: 1 }, "SCActivityBattlePassBuyCounterResp");
  assert(Number(bpBuy.obj.ActivityId) === 7001, "battle pass buy counter should echo activity 7001");
  const bpInfoPush = await pushed(bpBuy.cid, "SCNotifyActivityInfo");
  assert((bpInfoPush.obj.Infos || []).some(function (x) { return Number(x.ActivityId) === 7001; }), "battle pass buy counter should push refreshed activity info");
  log("battle pass ok (free reward claimed)");

  console.log("\nALL ACTIVITY REGRESSION CHECKS PASSED");
  try { socket.close(); } catch (e) {}
  setTimeout(function () { process.exit(0); }, 150);
}

main().catch(function (e) {
  console.error("\nTEST FAILED: " + (e && e.stack || e));
  process.exit(1);
});
