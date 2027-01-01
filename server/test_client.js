"use strict";
/*
 * Protocol-level regression test for the multi-account clean server.
 *
 * Registers a brand-new account through the HTTP auth API, connects over the
 * game WebSocket using the auth token, and walks the original new-player
 * flow: clean starter state -> task/build/dispatch -> spirit-root stele
 * recruit/reject -> fairy draw -> PVE campaign fight & settlement -> fairy
 * level-up -> mail -> guild -> arena.
 *
 * Usage: node test_client.js   (server must be running on 127.0.0.1:5300)
 */

const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");
const config = require("./lib/config");

const HOST = process.env.ZH_HOST || "127.0.0.1";
const PORT = Number(process.env.ZH_PORT || 5300);
const URL = process.env.ZH_WS_URL || ("ws://" + HOST + ":" + PORT + "/ws");
const API_BASE = process.env.ZH_API_BASE || ("http://" + HOST + ":" + PORT);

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
  out[0] = (msgId >>> 8) & 255;
  out[1] = msgId & 255;
  out[2] = (cSerialId >>> 24) & 255;
  out[3] = (cSerialId >>> 16) & 255;
  out[4] = (cSerialId >>> 8) & 255;
  out[5] = cSerialId & 255;
  const h = secretHash(msgId, cSerialId);
  out[6] = (h >>> 24) & 255;
  out[7] = (h >>> 16) & 255;
  out[8] = (h >>> 8) & 255;
  out[9] = h & 255;
  body.copy(out, 10);
  return out;
}

function decodeServerFrame(buf) {
  const msgId = ((buf[0] << 8) | buf[1]) >>> 0;
  const cSerialId = (((buf[2] << 24) | (buf[3] << 16) | (buf[4] << 8) | buf[5]) >>> 0);
  const sSerialId = (((buf[6] << 24) | (buf[7] << 16) | (buf[8] << 8) | buf[9]) >>> 0);
  const compress = buf[10];
  const body = Buffer.from(buf.subarray(11));
  framing.xorCoding(msgId + cSerialId, body);
  const name = proto.nameById(msgId);
  return { msgId, cSerialId, sSerialId, compress, name, body };
}

const received = [];
let waiters = [];

function onFrame(data) {
  const f = decodeServerFrame(data);
  f.obj = null;
  if (f.name) {
    try { f.obj = proto.decodeMessage(f.name, f.body); } catch (e) { f.decodeError = e.message; }
  }
  received.push(f);
  if (process.env.TRACE_FRAMES) console.log("  recv " + f.name + "#" + f.cSerialId);
  const pending = waiters;
  waiters = [];
  for (const w of pending) w();
}

function waitFor(predicate, timeoutMs, label) {
  return new Promise(function (resolve, reject) {
    const start = Date.now();
    function check() {
      const hit = received.find(predicate);
      if (hit) return resolve(hit);
      if (Date.now() - start > (timeoutMs || 5000)) {
        return reject(new Error("timeout waiting for " + (label || predicate.toString())));
      }
      waiters.push(check);
      setTimeout(check, 50);
    }
    check();
  });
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

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function log(msg) { console.log("  [ok] " + msg); }

async function main() {
  const username = "auto_" + Date.now().toString(36);
  const password = "test1234";

  // 1) Register a fresh account over the HTTP auth API.
  const reg = await api("/api/auth/register", { method: "POST", body: { username, password, nickname: "测试道友" } });
  assert(reg.status === 200 && reg.data.ok && reg.data.token && reg.data.userId, "register failed: " + JSON.stringify(reg));
  const token = reg.data.token;
  const userId = Number(reg.data.userId);
  log("registered " + username + " userId=" + userId);

  // 2) Connect and authenticate the WebSocket session.
  const socket = await new Promise(function (resolve, reject) {
    const s = new WebSocket(URL);
    const timer = setTimeout(function () { reject(new Error("connect timeout")); }, 5000);
    s.on("open", function () { clearTimeout(timer); resolve(s); });
    s.on("error", function (e) { clearTimeout(timer); reject(e); });
  });
  socket.on("message", onFrame);
  socket.on("error", function (e) { console.log("  ws error " + e.message); });

  let serial = 0;
  const sendMarks = new Map();
  function send(name, obj) {
    const id = proto.idByName(name);
    if (id === null || id === undefined) throw new Error("unknown req " + name);
    serial += 1;
    const cSerial = serial;
    sendMarks.set(cSerial, received.length);
    const payload = proto.encodeMessage(name, obj || {});
    socket.send(encodeClientFrame(id, cSerial, payload), { binary: true });
    return cSerial;
  }
  async function call(reqName, body, respName, timeoutMs) {
    const cid = send(reqName, body || {});
    const frame = await waitFor(function (f) { return f.cSerialId === cid && f.name === respName; }, timeoutMs || 5000, respName);
    if (frame.decodeError) throw new Error(respName + " decode error: " + frame.decodeError);
    frame.cid = cid;
    return frame;
  }
  async function pushed(cid, name, timeoutMs) {
    // 非主响应帧统一以 cserial=0 下发，用请求发出时的 received 水位关联到本请求。
    const mark = sendMarks.has(cid) ? sendMarks.get(cid) : 0;
    return waitFor(function (f) {
      return received.indexOf(f) >= mark && f.cSerialId === 0 && f.name === name;
    }, timeoutMs || 5000, name + "#" + cid);
  }

  // 3) CSServerListLS validates the token and binds the account.
  const slr = await call("CSServerListLS", { UserId: userId, UserName: username, Token: token, ClientTS: Date.now() }, "SCServerListResp");
  assert(Number(slr.obj.UserId) === userId, "server list userId mismatch");
  log("server list ok (token accepted)");

  // 4) Login into server 1 (fresh clean save).
  const cidLogin = send("CSLogin", { ServerId: 1, UserId: userId, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows" });
  const loginMark = sendMarks.get(cidLogin) || 0;
  const loginResp = await waitFor(function (f) { return f.cSerialId === cidLogin && f.name === "SCLoginResp"; }, 8000, "SCLoginResp");
  await waitFor(function (f) { return f.cSerialId === 0 && f.name === "SCLoginComplete"; }, 8000, "SCLoginComplete");
  const roleId = Number(loginResp.obj.RoleId);
  assert(roleId > 0, "login did not assign roleId");
  log("logged in roleId=" + roleId);

  const loginPush = function (name) {
    return received.find(function (f, idx) {
      return idx >= loginMark && f.cSerialId === 0 && f.name === name;
    });
  };
  assert(loginPush("SCBuildingInfoV2"), "missing SCBuildingInfoV2 on login");
  assert(loginPush("SCTaskListResp"), "missing SCTaskListResp on login");
  assert(loginPush("SCMailNxNotify"), "missing SCMailNxNotify on login");
  assert(loginPush("SCNotifyAllActivityInfo"), "missing SCNotifyAllActivityInfo on login");
  assert(loginPush("SCNotifyCommonEventResp"), "missing SCNotifyCommonEventResp on login");
  assert(loginPush("SCApprenticeInfo"), "missing SCApprenticeInfo on login");
  // Phase 4: login must sync counter state and open 破界迁域 (ServerTransferMainData.IsOpen()).
  const loginCounter = loginPush("SCCounterInfo");
  assert(loginCounter && loginCounter.obj && loginCounter.obj.DailyCounter && Number(loginCounter.obj.DailyCounter["59"]) === 0, "missing SCCounterInfo daily_free_vip_exp(59)=0 on login");
  assert(Number(loginCounter.obj.Counter["183"]) === 0, "login SCCounterInfo VipSignCount(183) should start 0");
  const loginTransfer = loginPush("SCSeasonServerTransferMainInfoResp");
  assert(loginTransfer && loginTransfer.obj && loginTransfer.obj.TimeLine, "missing SCSeasonServerTransferMainInfoResp on login");
  const loginTl = loginTransfer.obj.TimeLine;
  const loginNow = Date.now();
  assert(Number(loginTl.ActStartTimeMs) < loginNow && loginNow < Number(loginTl.ActEndTimeMs), "login transfer timeline is not open: " + JSON.stringify(loginTl));
  assert(loginNow >= Number(loginTl.ActTransferStartTimeMs), "login transfer should be in Transfer stage: " + JSON.stringify(loginTl));
  assert(Array.isArray(loginTransfer.obj.ServerInfoList) && loginTransfer.obj.ServerInfoList.length >= 2, "login transfer ServerInfoList missing");
  assert(!!loginTransfer.obj.GroupId, "login transfer GroupId missing");
  assert(Number(loginResp.obj.Role.VipSignCount) === 0 && Number(loginResp.obj.Role.VipSignTime) === 0 && Number(loginResp.obj.Role.VipEndTime) === 0, "login RoleInfo VIP fields should default 0");
  const fbPush = loginPush("SCFaBaoInfoResp");
  assert(fbPush && fbPush.obj, "missing SCFaBaoInfoResp on login");
  const fb0 = fbPush.obj;
  assert(Number(fb0.FaBao.CfgId) === 100001 && Number(fb0.FaBao.Schedule) === 0, "login SCFaBaoInfoResp default cfg/schedule mismatch: " + JSON.stringify(fb0.FaBao));
  assert(Array.isArray(fb0.FaBaoDiamondList), "login SCFaBaoInfoResp FaBaoDiamondList must be array");
  assert(fb0.Attrs && Number(fb0.Attrs.Props["21002"]) === 216 && Number(fb0.Attrs.Props["22002"]) === 25 && Number(fb0.Attrs.Props["23002"]) === 1, "login SCFaBaoInfoResp Attrs mismatch: " + JSON.stringify(fb0.Attrs));
  assert(fb0.AttrDetails && fb0.AttrDetails["1"] && Number(fb0.AttrDetails["1"].Props["21002"]) === 216, "login SCFaBaoInfoResp AttrDetails[1] mismatch");
  assert(fb0.AttrToFairyRate && Number(fb0.AttrToFairyRate["21002"]) === 1000 && Number(fb0.AttrToFairyRate["22002"]) === 1000 && Number(fb0.AttrToFairyRate["23002"]) === 1000, "login SCFaBaoInfoResp AttrToFairyRate map mismatch: " + JSON.stringify(fb0.AttrToFairyRate));
  assert(Object.keys(fb0.Skins || {}).length === 7 && fb0.Skins["1"] && fb0.Skins["1"].IsOwned === true && fb0.Skins["2"] && fb0.Skins["2"].IsOwned === false, "login SCFaBaoInfoResp skins ownership mismatch");

  const buildings0 = loginPush("SCBuildingInfoV2").obj.Buildings || [];
  const bIds0 = buildings0.map(function (b) { return Number(b.Id); });
  assert(bIds0.indexOf(1001) >= 0 && bIds0.indexOf(2001) >= 0 && bIds0.indexOf(75001) >= 0, "clean starter buildings missing: " + bIds0);
  const tasks0 = loginPush("SCTaskListResp").obj.Tasks || [];
  const t101 = tasks0.filter(function (t) { return Number(t.TaskId) >= 32101 && Number(t.TaskId) <= 32108; });
  assert(t101.length >= 6, "chapter 101 tasks not seeded: " + t101.length);
  // 新号 clean 基线（21 条基础任务）不被宾果同步污染；登录另行下发 15 个宾果格子任务。
  const baselineTaskIds = [32101, 32102, 32103, 32105, 32107, 32108, 1201, 1204, 1216, 1206, 1219, 20501, 20502, 20503, 20504, 20505, 300001, 303001, 303002, 2300001, 40001];
  const nonBingo0 = tasks0.filter(function (t) { return !(Number(t.TaskId) >= 8310001 && Number(t.TaskId) <= 8310015); });
  assert(nonBingo0.length === baselineTaskIds.length, "clean starter task baseline changed: " + nonBingo0.length);
  assert(baselineTaskIds.every(function (id) { return nonBingo0.some(function (t) { return Number(t.TaskId) === id; }); }), "clean starter task ids missing");
  const bingo0 = tasks0.filter(function (t) { return Number(t.TaskId) >= 8310001 && Number(t.TaskId) <= 8310015; });
  assert(bingo0.length === 15, "login did not push bingo tasks 8310001..8310015: " + bingo0.length);
  const bingo8310005 = bingo0.find(function (t) { return Number(t.TaskId) === 8310005; });
  const bingo8310001 = bingo0.find(function (t) { return Number(t.TaskId) === 8310001; });
  assert(bingo8310005 && Number(bingo8310005.Status) === 1 && Number(bingo8310005.Progress) === 1, "bingo 8310005 should auto Finish on login: " + JSON.stringify(bingo8310005));
  assert(bingo8310001 && Number(bingo8310001.Status) === 0, "bingo 8310001 should stay Unfinished on clean login");
  const loginTaskChanged = loginPush("SCTaskChangedNotifyResp");
  assert(loginTaskChanged && (loginTaskChanged.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310005 && Number(t.Status) === 1; }), "login SCTaskChangedNotifyResp missing bingo 8310005 Finished");
  log("clean starter state ok: buildings=" + bIds0.join(",") + ", tasks=" + tasks0.length + " (baseline " + nonBingo0.length + " + bingo " + bingo0.length + ")");

  // 5a) Bingo tile claim: group 35 -> task 8310005 (Finished) -> Received + reward 2x50 + 2513x1.
  const bingoClaim = await call("CSActGetBingoTaskReawrdReq", { ActivityId: 389, GroupIds: [35] }, "SCActGetBingoTaskReawrdResp");
  const bingoItems = bingoClaim.obj.Items || [];
  assert(bingoItems.length === 2 && bingoItems.some(function (it) { return Number(it.ItemId) === 2 && Number(it.ItemNum) === 50; }) && bingoItems.some(function (it) { return Number(it.ItemId) === 2513 && Number(it.ItemNum) === 1; }), "bingo tile 35 reward mismatch: " + JSON.stringify(bingoItems));
  assert(Number(bingoClaim.obj.ActivityId) === 389 && (bingoClaim.obj.GroupIds || []).map(Number).join(",") === "35", "bingo claim response ids mismatch");
  const bingoChanged = await pushed(bingoClaim.cid, "SCTaskChangedNotifyResp");
  assert((bingoChanged.obj.Tasks || []).some(function (t) { return Number(t.TaskId) === 8310005 && Number(t.Status) === 2; }), "bingo claim did not push status=2 for 8310005");
  await pushed(bingoClaim.cid, "SCItemListResp");
  const bingoInfo = await pushed(bingoClaim.cid, "SCNotifyActivityInfo");
  assert(bingoInfo && Array.isArray(bingoInfo.obj.Infos), "bingo claim missing SCNotifyActivityInfo");
  log("bingo claim ok (group 35 -> task 8310005 Received, 2x50 + 2513x1)");

  // 5b) FaBao info/switch/upgrade-insufficient + gear 0-based + material convert contract over real WS.
  const fbInfoReq = await call("CSFaBaoInfoReq", { RoleId: roleId }, "SCFaBaoInfoResp");
  assert(Number(fbInfoReq.obj.FaBao.CfgId) === 100001 && Number(fbInfoReq.obj.FaBao.Schedule) === 0, "CSFaBaoInfoReq default cfg/schedule mismatch");
  assert(fbInfoReq.obj.AttrDetails && fbInfoReq.obj.AttrDetails["1"] && Number(fbInfoReq.obj.AttrDetails["1"].Props["21002"]) === 216, "CSFaBaoInfoReq AttrDetails missing");
  assert(fbInfoReq.obj.AttrToFairyRate && Number(fbInfoReq.obj.AttrToFairyRate["21002"]) === 1000, "CSFaBaoInfoReq AttrToFairyRate map missing");
  const fbSw = await call("CSFaBaoSwitchSkinReq", { SkinId: 1 }, "SCFabaoSwitchSkinResp");
  assert(Number(fbSw.obj.FaBao.SkinInUse) === 1, "default skin 1 should be switchable");
  const fbUpReq = await call("CSFaBaoUpgradeReq", { RoleId: roleId }, "SCFaBaoUpgradeResp");
  assert(Number(fbUpReq.obj.FaBao.CfgId) === 100001, "clean account without item 85 must not upgrade fabao");
  const fbUpInfo = await pushed(fbUpReq.cid, "SCFaBaoInfoResp");
  assert(fbUpInfo && fbUpInfo.obj.AttrDetails["1"] && Number(fbUpInfo.obj.AttrToFairyRate["21002"]) === 1000, "CSFaBaoUpgradeReq should push full SCFaBaoInfoResp");
  const glWs = await call("CSFairyGearListReq", {}, "SCFairyGearListResp");
  const gearsWs = glWs.obj.Gears || [];
  assert(gearsWs.length >= 4 && Number(gearsWs[0].CfgId) === 700201 && Number(gearsWs[0].Level) === 0, "starter gear must report 0-based level 0: " + JSON.stringify(gearsWs[0]));
  const loginItem3 = ((loginPush("SCItemListResp").obj.ItemList || []).find(function (it) { return Number(it.ItemId) === 3; }) || {}).Count || 0;
  const enhWs = await call("CSFairyGearEnhReq", { GearUid: gearsWs[0].Uid, AddLv: 1 }, "SCFairyGearEnhResp");
  assert(Number(enhWs.obj.Gear.Level) === 0, "starter 700201 (maxLevel 0) must not enhance");
  const enhItemsWs = await pushed(enhWs.cid, "SCItemListResp");
  const item3Ws = ((enhItemsWs.obj.ItemList || []).find(function (it) { return Number(it.ItemId) === 3; }) || {}).Count || 0;
  assert(Number(item3Ws) === Number(loginItem3), "unenhanceable starter gear must not consume item 3");
  const matWs = await call("CSFairyMatAssembleReq", { CfgId: 67, Num: 4 }, "SCFairyMatAssembleResp");
  assert((matWs.obj.Items || []).length === 0, "clean account without material 67 must get empty Items");
  log("fabao push/contract + 0-based gear + material convert ok");

  // 5) Claim first finished task (1001 Lv1 -> 32101).
  const claim = await call("CSTaskGetRewardReq", { TaskIds: [32101] }, "SCTaskGetRewardResp");
  const t32101 = (claim.obj.Tasks || []).find(function (t) { return Number(t.TaskId) === 32101; });
  assert(t32101 && Number(t32101.Status) === 2, "task 32101 not received after claim");
  log("task claim ok (32101 -> Received)");

  // 6a) Timed upgrade: building 3001 stays Lv0 with future UpgradeEndTime, then
  // CSSpiritBuildingExpand (sent by the client when the countdown ends) finishes it.
  const cidBuild = send("CSBuildingLevelUpV2", { Id: 3001, Instant: false });
  await waitFor(function (f) { return f.cSerialId === cidBuild && f.name === "SCBuildingLevelUpV2"; }, 3000, "SCBuildingLevelUpV2(3001)");
  const buildInfo = await pushed(cidBuild, "SCBuildingInfoV2");
  const b3001Start = (buildInfo.obj.Buildings || []).find(function (b) { return Number(b.Id) === 3001; });
  assert(b3001Start && Number(b3001Start.Level) === 0, "timed build 3001 should stay Lv0 while building: " + (b3001Start && b3001Start.Level));
  assert(Number(b3001Start.UpgradeEndTime) > Date.now(), "timed build 3001 has no future UpgradeEndTime");
  await sleep(Math.max(0, Number(b3001Start.UpgradeEndTime) - Date.now()) + 300);
  const cidExpand = send("CSSpiritBuildingExpand", { BuildingId: 3001 });
  await waitFor(function (f) { return f.cSerialId === cidExpand && f.name === "SCSpiritBuildingExpand"; }, 3000, "SCSpiritBuildingExpand(3001)");
  const buildDone = await pushed(cidExpand, "SCBuildingInfoV2");
  const b3001 = (buildDone.obj.Buildings || []).find(function (b) { return Number(b.Id) === 3001; });
  assert(b3001 && Number(b3001.Level) === 1 && Number(b3001.UpgradeEndTime) === 0, "3001 timed completion failed");
  log("timed upgrade ok (3001 built after countdown + CSSpiritBuildingExpand)");

  // 6b) Instant upgrade: 1001 -> Lv2 immediately, paying lingyu (quick_cost/quick_time).
  const preExpandItems = await pushed(cidExpand, "SCItemListResp");
  const beforeLingyu = (preExpandItems.obj.ItemList || []).find(function (it) { return Number(it.ItemId) === 2; });
  const beforeLingyuCount = beforeLingyu ? Number(beforeLingyu.Count) : 0;
  const cidUp = send("CSBuildingLevelUpV2", { Id: 1001, Instant: true });
  await waitFor(function (f) { return f.cSerialId === cidUp && f.name === "SCBuildingLevelUpV2"; }, 3000, "SCBuildingLevelUpV2(1001)");
  const upInfo = await pushed(cidUp, "SCBuildingInfoV2");
  const b1001 = (upInfo.obj.Buildings || []).find(function (b) { return Number(b.Id) === 1001; });
  assert(b1001 && Number(b1001.Level) === 2 && Number(b1001.UpgradeEndTime) === 0, "1001 instant upgrade did not reach Lv2");
  const upItems = await pushed(cidUp, "SCItemListResp");
  const lingyuAfter = (upItems.obj.ItemList || []).find(function (it) { return Number(it.ItemId) === 2; });
  const afterLingyuCount = lingyuAfter ? Number(lingyuAfter.Count) : 0;
  const constRows = config.table("constant_tbconstant");
  const constRow = Array.isArray(constRows) ? constRows[0] : constRows;
  const quickCost = Number(constRow && constRow.quick_cost) || 1;
  const quickTime = Number(constRow && constRow.quick_time) || 30000;
  const upRow = config.buildingLevelUp(1, 1) || {};
  const upDuration = Number(upRow.time) || 0;
  const expectedPrice = upDuration > 0 ? Math.max(0, Math.floor((upDuration + quickTime) / quickTime * quickCost)) : 0;
  const rewardLingyu = config.pairsToItems(upRow.level_up_reward || [])
    .filter(function (it) { return Number(it.ItemId) === 2; })
    .reduce(function (a, it) { return a + Number(it.ItemNum); }, 0);
  assert(afterLingyuCount === beforeLingyuCount - expectedPrice + rewardLingyu, "instant upgrade lingyu mismatch (" + beforeLingyuCount + " - " + expectedPrice + " + " + rewardLingyu + " != " + afterLingyuCount + ")");
  const cidExp1001 = send("CSSpiritBuildingExpand", { BuildingId: 1001 });
  await waitFor(function (f) { return f.cSerialId === cidExp1001 && f.name === "SCSpiritBuildingExpand"; }, 3000, "SCSpiritBuildingExpand(1001)");
  const upInfo2 = await pushed(cidExp1001, "SCBuildingInfoV2");
  const b1001b = (upInfo2.obj.Buildings || []).find(function (b) { return Number(b.Id) === 1001; });
  assert(b1001b && Number(b1001b.Level) === 2, "1001 expand changed level unexpectedly");
  log("instant upgrade ok (1001 Lv2, lingyu deducted)");

  const apprQuery = await call("CSQueryBuildingApprenticeReq", {}, "SCQueryBuildingApprenticeResp");
  const apprInfo0 = await pushed(apprQuery.cid, "SCApprenticeInfo");
  const owned = apprInfo0.obj.Apprentices || [];
  assert(owned.length >= 1, "clean account has no storyline disciples");
  assert(owned.every(function (a) { return Number(a.Realm) >= 1000 && Array.isArray(a.Attrs) && a.Attrs.length > 0 && Number(a.DeathTime) > 0; }), "disciple realm/attrs/deathTime invalid");
  log("buildings ok (1001 Lv2, 3001 Lv1), disciples=" + owned.length);

  // 7) Assign a disciple to the spirit mine (task 32107 chain).
  const firstId = Number(owned[0].Id);
  const cidDisp = send("CSApprenticeBatchDispatchReq", { DispatchedApprentices: [{ BuildingId: 3001, ApprenticeIds: [firstId] }] });
  await waitFor(function (f) { return f.cSerialId === cidDisp && f.name === "SCApprenticeBatchDispatchResp"; }, 3000, "SCApprenticeBatchDispatchResp");
  const dispInfo = await pushed(cidDisp, "SCApprenticeInfo");
  const dispAppr = (dispInfo.obj.Apprentices || []).find(function (a) { return Number(a.Id) === firstId; });
  assert(dispAppr, "dispatched disciple vanished");
  assert(Number(dispAppr.WorkingBuildingID) === 3001, "dispatched disciple WorkingBuildingID not reported: " + dispAppr.WorkingBuildingID);
  assert(Number.isFinite(Number(dispAppr.WorkingPosIndex)), "dispatched disciple WorkingPosIndex invalid");
  const dispBuild = await pushed(cidDisp, "SCBuildingInfoV2");
  const b3001After = (dispBuild.obj.Buildings || []).find(function (b) { return Number(b.Id) === 3001; });
  const assigned = b3001After && (b3001After.Apprentice || []).map(Number);
  assert(assigned && assigned.indexOf(firstId) >= 0, "disciple not assigned to 3001");
  log("dispatch ok (disciple " + firstId + " -> 3001)");

  // 8) Spirit-root stele (8001): waiting candidates, recruit one, reject one.
  const cidStele = send("CSBuildingLevelUpV2", { Id: 8001 });
  await waitFor(function (f) { return f.cSerialId === cidStele && f.name === "SCBuildingLevelUpV2"; }, 3000, "SCBuildingLevelUpV2(8001)");
  const steleInfo = await pushed(cidStele, "SCApprenticeInfo");
  let cands = steleInfo.obj.BuildingApprentices || [];
  if (!cands.length) {
    const q = await call("CSQueryBuildingApprenticeReq", {}, "SCQueryBuildingApprenticeResp");
    const qInfo = await pushed(q.cid, "SCApprenticeInfo");
    cands = qInfo.obj.BuildingApprentices || [];
  }
  assert(cands.length >= 2, "spirit-root stele has no waiting candidates: " + cands.length);
  const c0 = Number(cands[0].Id);
  const c1 = Number(cands[1].Id);
  const rec = await call("CSApprenticeRecruitReq", { ApprenticeId: c0 }, "SCApprenticeRecruitResp");
  assert(Number(rec.obj.ApprenticeId) === c0, "recruit candidate failed");
  await pushed(rec.cid, "SCApprenticeUpdate");
  const rej = await call("CSApprenticeDismissReq", { ApprenticeId: c1, BuildingId: 0 }, "SCApprenticeDismissResp");
  assert(Number(rej.obj.ApprenticeId) === c1, "reject candidate failed");
  await pushed(rej.cid, "SCApprenticeUpdate");
  log("spirit-root stele ok (candidates=" + cands.length + ", recruited " + c0 + ", rejected " + c1 + ")");

  // 9) Fairy draw & query.
  const draw = await call("CSFairyLotteryV2", { LotteryGroupId: 1, LotteryCnt: 1, isFreeLottery: true }, "SCFairyLotteryV2");
  assert((draw.obj.RewardIds || []).length >= 1, "fairy draw returned nothing");
  const fq0 = await pushed(draw.cid, "SCFairyQuery");
  const fairies0 = fq0.obj.Fairies || [];
  assert(fairies0.length >= 1, "fairy draw did not add an owned fairy");
  const fairyCfg = Number(fairies0[0].CfgId);
  log("fairy draw ok (cfgId=" + fairyCfg + ", total=" + fairies0.length + ")");

  // 10) PVE campaign fight 1-1: start -> check -> pass result/rewards.
  const start = await call("CSBattleStageStartReq", { BattleStageId: 1001, BattleTypeId: 1, ReqIndex: 1, Query: false }, "SCBattleStartResp");
  const bv2 = start.obj.BattleV2 || {};
  assert(Number(bv2.MonsterGroupId) === 30001 && Number(bv2.SceneId) > 0, "battle start missing monster/scene");
  assert(((bv2.Attacker || {}).BattleFairyList || []).length >= 1, "battle start has no attacker fairy");
  const bf = ((bv2.Attacker || {}).BattleFairyList || [])[0].Fairy || {};
  assert(Object.keys(bf.BattleSkillIds || {}).length >= 1, "battle fairy has no BattleSkillIds");
  assert(Number(bf.Attrs && bf.Attrs.Props && bf.Attrs.Props[1]) > 0, "battle fairy has 0 hp");
  assert(Number(bv2.Defender && bv2.Defender.MainCityLv) >= 1 && Number(bv2.Defender.MainCityLv) <= 50, "battle start defender MainCityLv invalid");
  assert(Array.isArray((bv2.Defender || {}).BattleFairyList) && bv2.Defender.BattleFairyList.length === 0, "PVE defender BattleFairyList must stay empty");
  const reportId = String(bv2.ReportUniqueId || "");
  assert(reportId.length > 0, "battle start missing ReportUniqueId");
  const check = await call("CSFightCheckReq", { BattleType: 1, BattleId: 1001, IsPass: true, Result: 1, ReportUniqueId: reportId }, "SCFightResultRespV2");
  const det = check.obj.Details || {};
  const fdAtk = (det.Attacker && det.Attacker.FairysDetail) || [];
  const fdDef = (det.Defender && det.Defender.FairysDetail) || [];
  assert(Number(det.FightTime) > 0 && fdAtk.length >= 1 && fdDef.length >= 1, "settlement Details missing FightTime/FairysDetail");
  assert(fdAtk.every(function (fd) { return Number(fd.Id) > 0 && Number(fd.FighterId) > 0 && Number(fd.Details && fd.Details["8"]) > 0 && Number(fd.Details && fd.Details["21000"]) > 0; }), "settlement Details damage/hurt fields invalid");
  assert(fdDef.every(function (fd) { return Number(fd.Details && fd.Details["8"]) > 0 && Number(fd.Details && fd.Details["21000"]) > 0; }), "settlement Defender Details invalid");
  const pass = await pushed(check.cid, "SCBattleStagePassResp");
  assert(Number(pass.obj.BattleResult) === 1, "battle result not Win");
  assert(pass.obj.BattleDetailsV2 && ((pass.obj.BattleDetailsV2.Attacker || {}).FairysDetail || []).length === fdAtk.length, "SCBattleStagePassResp BattleDetailsV2 missing");
  const recordResp = await call("CSGetBattleRecordReq", { RoleId: roleId, RecordId: reportId }, "SCGetBattleRecordResp");
  const recBytes = recordResp.obj.RecordData;
  assert(recBytes && recBytes.length > 0, "settlement battle record bytes missing");
  const recObj = proto.decodeMessage("SCFightResultRespV2", recBytes);
  assert(recObj.Details && recObj.Details.Attacker && recObj.Details.Attacker.FairysDetail.length === fdAtk.length, "settlement battle record proto decode mismatch");
  const rewardIds = (pass.obj.RewardItems || []).map(function (it) { return Number(it.ItemId); });
  assert(rewardIds.indexOf(80001) >= 0, "barrier 1001 rewards missing cultivation (80001): " + rewardIds);
  const info = await call("CSBattleStageInfoReq", { RoleId: roleId }, "SCBattleStageInfoResp");
  assert(Number(info.obj.BattleStageInfo.PassBattleStageId) === 1001 && Number(info.obj.BattleStageInfo.CurBattleStageId) === 1002, "battle stage did not advance");
  log("campaign battle ok (1-1 win, rewards=" + rewardIds.join(",") + ", next=1-2)");

  // 11) Fairy level-up consumes cultivation (修为 80001) and raises level.
  const lvl = await call("CSFairyLevelUp", { CfgId: fairyCfg, AddLv: 2 }, "SCFairyLevelUp");
  const fq1 = await pushed(lvl.cid, "SCFairyQuery");
  const lvFairy = (fq1.obj.Fairies || []).find(function (f) { return Number(f.CfgId) === fairyCfg; });
  assert(lvFairy && Number(lvFairy.Level) >= 3, "fairy level-up failed");
  const itemFrame = await pushed(lvl.cid, "SCItemListResp");
  const itemAfter = (itemFrame.obj.ItemList || []).find(function (it) { return Number(it.ItemId) === 80001; });
  assert(itemAfter !== undefined && Number(itemAfter.Count) <= 2500 - 300, "cultivation cost not deducted");
  log("fairy level-up ok (lv=" + lvFairy.Level + ")");

  // 12) Mail NX query + one-key take attachments (with notify push).
  const mail = await call("CSMailNxQueryChannel", { MailChannel: 1 }, "SCMailNxResp");
  assert(mail.obj && Number(mail.obj.MailChannel) === 1 && Array.isArray(mail.obj.MailIds) &&
    mail.obj.MailIds.length === Object.keys(mail.obj.Mails || {}).length &&
    mail.obj.MailIds.every(function (id) { return !!mail.obj.Mails[String(id)]; }),
    "mail nx resp channel/MailIds/Mails malformed: " + JSON.stringify(mail.obj).slice(0, 200));
  const take = await call("CSMail2TakeAttachReq", { IsOneKey: true, Mail2Type: 0 }, "SCMail2OperateResp");
  assert(take.obj && Array.isArray(take.obj.OpRespMailIds), "mail take malformed");
  await pushed(take.cid, "SCMailNxNotify");
  log("mail ok (claimed " + (take.obj.OpRespMailIds || []).length + " mails)");

  // 13) Guild: create (costs 1000 灵玉 per guildconstant create_guild_cost), main info, hall, suggest/search.
  const freeGift = await call("CSBuyGiftRewardReq", { GiftId: 990313 }, "SCBuyGiftRewardResp");
  assert((freeGift.obj.Items || []).length > 0, "free starter gift 990313 failed");
  const g0 = await call("CSPlayerSelfGuildInfosReq", {}, "SCPlayerSelfGuildInfosResp");
  assert(g0.obj !== undefined, "self guild info missing");
  const gName = "仙门" + (Date.now() % 10000);
  const gc = await call("CSCreateGuildReq", { GuildName: gName, FlagId: 1, FlagColor: 0 }, "SCCreateGuildResp");
  assert(Number(gc.obj.Result) === 0, "create guild failed: " + JSON.stringify(gc.obj).slice(0, 120));
  const gm = await call("CSGuildMainInfoReq", {}, "SCGuildMainInfoResp");
  assert(gm.obj && gm.obj.GuildInfo && Number(gm.obj.GuildInfo.GuildID) > 0, "guild main info missing after create");
  const hall = await call("CSGuildHallInfoReq", {}, "SCGuildHallInfoResp");
  const hb = (hall.obj && hall.obj.GuildHallBasicInfo) || {};
  assert(Number(hb.MaterialMaxCnt) > 0, "guild hall info malformed");
  const sg = await call("CSGetSuggestGuildListReq", {}, "SCGetSuggestGuildListResp");
  assert(sg.obj !== undefined, "suggest guild resp missing");
  log("guild ok (id=" + gm.obj.GuildInfo.GuildID + ", " + gName + ")");

  // 14) Arena basic endpoints.
  const opp = await call("CSArenaOpponents", {}, "SCArenaOpponentsResp");
  assert((opp.obj.Members || []).length > 0, "arena opponents empty");
  const rank = await call("CSArenaRankInfo", {}, "SCArenaRankInfoResp");
  assert(rank.obj !== undefined, "arena rank info missing");
  log("arena ok (opponents=" + opp.obj.Members.length + ")");

  // 15) Recharge / payment / first-charge extra rewards.
  const rc0 = await call("CSGetRechargeCounter", {}, "SCRechargeCounter");
  assert(rc0.obj && rc0.obj.History && !Number(rc0.obj.History["100801"]), "fresh recharge counter should be empty");
  const fs0 = await call("CSGetFirstRechargeStatus", {}, "SCGetFirstRechargeStatus");
  assert((fs0.obj.FirstRecharge || []).length >= 16, "first recharge status rows missing");
  const f100801 = (fs0.obj.FirstRecharge || []).find(function (x) { return String(x.ProdId) === "100801"; });
  assert(f100801 && Number(f100801.CommonGiftRewardStatus) === 0, "first charge 100801 should start unclaimed");
  const pay = await call("CSGMRecharge", { GoodsID: "SZTY206060006", CommodityId: 100801 }, "SCGMRecharge");
  assert(Number(pay.obj.ErrCode) === 0, "CSGMRecharge failed: " + JSON.stringify(pay.obj));
  const rechargePush = await pushed(pay.cid, "SCRechargeResp");
  assert(Number(rechargePush.obj.CommodityId) === 100801 && (rechargePush.obj.Items || []).length >= 4, "SCRechargeResp missing items");
  const rc1 = await pushed(pay.cid, "SCRechargeCounter");
  assert(Number(rc1.obj.History["100801"]) === 1 && Number(rc1.obj.Daily["100801"]) === 1, "recharge counters not incremented");
  const fs1 = await pushed(pay.cid, "SCGetFirstRechargeStatus");
  const f100801b = (fs1.obj.FirstRecharge || []).find(function (x) { return String(x.ProdId) === "100801"; });
  assert(f100801b && Number(f100801b.CommonGiftRewardStatus) === 1, "first charge base gift status not marked");
  const ex1 = await call("CSGetFirstRechargeReward", { ProdId: "100801", RewardId: 2, RewardType: 0 }, "SCGetFirstRechargeReward");
  assert((ex1.obj.Items || []).length >= 1, "first charge extra reward 2 not granted");
  const f100801c = (ex1.obj.FirstRecharge || []).find(function (x) { return String(x.ProdId) === "100801"; });
  assert(f100801c && Number((f100801c.Status || [])[1]) === 1, "first charge extra status not persisted");
  const ex1again = await call("CSGetFirstRechargeReward", { ProdId: "100801", RewardId: 2, RewardType: 0 }, "SCGetFirstRechargeReward");
  assert((ex1again.obj.Items || []).length === 0, "first charge extra reward granted twice");
  const payAgain = await call("CSGMRecharge", { GoodsID: "SZTY206060006", CommodityId: 100801 }, "SCGMRecharge");
  assert(Number(payAgain.obj.ErrCode) !== 0, "buy_limit=1 paid gift allowed twice");
  log("recharge ok (100801 counted, extra reward claimed once, buy_limit enforced)");

  // Voucher purchase path (buy_type=0, is_voucher=1, price 6 -> 6 vouchers).
  const exItemsFrame = await pushed(ex1.cid, "SCItemListResp");
  const vBeforeRow = ((exItemsFrame && exItemsFrame.obj.ItemList) || []).find(function (it) { return Number(it.ItemId) === 1; });
  const vBeforeCnt = vBeforeRow ? Number(vBeforeRow.Count) : 0;
  const vg = await call("CSBuyGiftRewardReq", { GiftId: 44001 }, "SCBuyGiftRewardResp");
  assert((vg.obj.Items || []).length >= 1, "voucher gift 44001 not delivered");
  const vAfter = await pushed(vg.cid, "SCItemListResp");
  const vAfterRow = ((vAfter && vAfter.obj.ItemList) || []).find(function (it) { return Number(it.ItemId) === 1; });
  const vAfterCnt = vAfterRow ? Number(vAfterRow.Count) : 0;
  assert(vAfterCnt === vBeforeCnt - 6 + 6, "voucher purchase delta unexpected: " + vBeforeCnt + " -> " + vAfterCnt);
  const rc2 = await call("CSGetRechargeCounter", {}, "SCRechargeCounter");
  assert(Number(rc2.obj.History["44001"]) === 1, "voucher gift not counted as recharge");
  log("voucher gift ok (44001 purchased for 6 vouchers, counter=1)");

  // 9) Phase 4 contract checks over real WS: VIP hidden shop (A), ZhiBao lottery CfgId (B),
  //    daily free VIP exp (C), ShiTu can-baishi notify (D), NewRbPointLimitInfo (E), login transfer (F above).
  function itemCountInList(itemList, itemId) {
    const row = (itemList || []).find(function (it) { return Number(it.ItemId) === Number(itemId); });
    return row ? (Number(row.Count) || 0) : 0;
  }
  let latestItemList = (vAfter && vAfter.obj && vAfter.obj.ItemList) || (exItemsFrame && exItemsFrame.obj && exItemsFrame.obj.ItemList) || [];

  // 9a) A: VIP hidden ware (show_judge=false) 201009: 20 lingyu -> item 2727 -> auto converts to 10 vip exp (item 40).
  const preBuy2 = itemCountInList(latestItemList, 2);
  const preBuy40 = itemCountInList(latestItemList, 40);
  const vipBuy = await call("CSShopBuyItemReq", { ShopItemId: 201009, BuyCount: 1 }, "SCShopBuyItemResp");
  assert(Number(vipBuy.obj.BuyCount) === 1 && (vipBuy.obj.Items || []).length === 1 && Number(vipBuy.obj.Items[0].ItemId) === 40 && Number(vipBuy.obj.Items[0].ItemNum) === 10, "hidden VIP exp ware 201009 buy failed: " + JSON.stringify(vipBuy.obj).slice(0, 200));
  const vipBuyItems = await pushed(vipBuy.cid, "SCItemListResp");
  const vipBuyList = (vipBuyItems && vipBuyItems.obj.ItemList) || [];
  assert(itemCountInList(vipBuyList, 2) === preBuy2 - 20, "VIP ware 201009 should deduct 20 lingyu: " + preBuy2 + " -> " + itemCountInList(vipBuyList, 2));
  assert(itemCountInList(vipBuyList, 40) === preBuy40 + 10, "VIP ware 201009 should add 10 item40: " + preBuy40 + " -> " + itemCountInList(vipBuyList, 40));
  assert(!vipBuyList.some(function (it) { return Number(it.ItemId) === 2727; }), "VIP exp item 2727 must auto-convert and not remain in bag");
  const vipRolePush = await pushed(vipBuy.cid, "SCRoleInfoUpdate");
  assert(vipRolePush && vipRolePush.obj && vipRolePush.obj.Role, "VIP purchase should push SCRoleInfoUpdate");
  latestItemList = vipBuyList;
  log("vip hidden ware ok (201009 -> item40 +10, lingyu -20)");

  // 9b) B: ZhiBao BaseInfo must return a legal vip_tbzhibaodivine CfgId (1..4), never 0.
  const zbBase = await call("CSZhiBaoBaseInfoReq", { RoleId: roleId }, "SCZhiBaoBaseInfoResp");
  assert(zbBase.obj.Lottery && Number(zbBase.obj.Lottery.CfgId) >= 1 && Number(zbBase.obj.Lottery.CfgId) <= 4, "ZhiBaoBaseInfo Lottery.CfgId must be 1..4: " + JSON.stringify(zbBase.obj.Lottery));
  assert(Number(zbBase.obj.Lottery.StartTime) > 0, "ZhiBaoBaseInfo Lottery.StartTime must be initialized");
  assert(Array.isArray(zbBase.obj.ZhiBaoList) && zbBase.obj.ZhiBaoList.length >= 1, "ZhiBaoBaseInfo ZhiBaoList should include starter zhibao");
  const zbDraw = await call("CSZhiBaoLotteryReq", { RoleId: roleId, IsMulti: false }, "SCZhiBaoLotteryResp");
  assert(zbDraw.obj.Lottery && Number(zbDraw.obj.Lottery.CfgId) >= 1 && Number(zbDraw.obj.Lottery.CfgId) <= 4, "ZhiBaoLottery reject response must keep legal CfgId: " + JSON.stringify(zbDraw.obj.Lottery));
  assert((zbDraw.obj.Items || []).length === 0, "ZhiBao draw without item39 should return empty Items");
  log("zhibao lottery ok (legal CfgId=" + zbBase.obj.Lottery.CfgId + ", insufficient cost rejected cleanly)");

  // 9c) C: CSGetDailyFreeVipExp day1 -> 200 item40 + RoleInfo sign count 1 + counters 59/183.
  const preFree40 = itemCountInList(latestItemList, 40);
  const freeReq = await call("CSGetDailyFreeVipExp", {}, "SCGetDailyFreeVipExp");
  assert((freeReq.obj.Items || []).length === 1 && Number(freeReq.obj.Items[0].ItemId) === 40 && Number(freeReq.obj.Items[0].ItemNum) === 200, "CSGetDailyFreeVipExp day1 reward mismatch: " + JSON.stringify(freeReq.obj));
  const freeRolePush = await pushed(freeReq.cid, "SCRoleInfoUpdate");
  assert(freeRolePush && Number(freeRolePush.obj.Role.VipSignCount) === 1 && Number(freeRolePush.obj.Role.VipSignTime) > 0, "daily free vip exp should push RoleInfo VipSignCount=1");
  const freeItemsFrame = await pushed(freeReq.cid, "SCItemListResp");
  const freeItemList = (freeItemsFrame && freeItemsFrame.obj.ItemList) || [];
  assert(itemCountInList(freeItemList, 40) === preFree40 + 200, "daily free vip exp should add 200 item40 to inventory");
  const freeCounterPush = await pushed(freeReq.cid, "SCNotifyCounterChanged");
  assert(freeCounterPush && freeCounterPush.obj.info && Number(freeCounterPush.obj.info.DailyCounter["59"]) === 1 && Number(freeCounterPush.obj.info.Counter["183"]) === 1, "daily free vip exp should push counters 59=1/183=1: " + JSON.stringify(freeCounterPush && freeCounterPush.obj));
  // P0 cserial 根因契约：签到通知/物品/计数帧为 cserial=0，主响应携请求 cid，且保持 RoleInfo 先行顺序。
  const freeWindow = received.slice(sendMarks.get(freeReq.cid) || 0);
  const freeRespIdx = freeWindow.indexOf(freeReq);
  const freeRoleIdx = freeWindow.indexOf(freeRolePush);
  const freeItemsIdx = freeWindow.indexOf(freeItemsFrame);
  const freeCounterIdx = freeWindow.indexOf(freeCounterPush);
  assert(freeReq.cSerialId === freeReq.cid, "daily free vip exp response must carry request cserial=" + freeReq.cid + " got " + freeReq.cSerialId);
  assert(freeRolePush.cSerialId === 0 && freeItemsFrame.cSerialId === 0 && freeCounterPush.cSerialId === 0, "daily free vip exp pushes must use cserial=0: " + [freeRolePush.cSerialId, freeItemsFrame.cSerialId, freeCounterPush.cSerialId].join(","));
  assert(freeRoleIdx >= 0 && freeRoleIdx < freeRespIdx && freeRespIdx < freeItemsIdx && freeItemsIdx < freeCounterIdx, "daily free vip exp frame order must stay RoleInfo, Resp, ItemList, Counter: " + [freeRoleIdx, freeRespIdx, freeItemsIdx, freeCounterIdx].join(","));
  const freeDup = await call("CSGetDailyFreeVipExp", {}, "SCGetDailyFreeVipExp");
  assert((freeDup.obj.Items || []).length === 0, "daily free vip exp duplicate same day must return empty Items");
  latestItemList = freeItemList;
  log("daily free vip exp ok (day1 +200, counters 59=1/183=1, duplicate rejected)");

  // 9d) D: CSChangeCanBaiShiReq must push SCShiTuInfoUpdateNotify{BaiShiStatus} for immediate UI refresh.
  const bs1 = await call("CSChangeCanBaiShiReq", { BaiShiStatus: 1, CanBaiShi: true }, "SCChangeCanBaiShiResp");
  assert(bs1.obj.CanBaiShi === true, "CSChangeCanBaiShiReq status1 response mismatch");
  const bsNotify1 = await pushed(bs1.cid, "SCShiTuInfoUpdateNotify");
  assert(bsNotify1 && Number(bsNotify1.obj.BaiShiStatus) === 1, "CSChangeCanBaiShiReq must push SCShiTuInfoUpdateNotify BaiShiStatus=1");
  const bs2 = await call("CSChangeCanBaiShiReq", { BaiShiStatus: 2, CanBaiShi: false }, "SCChangeCanBaiShiResp");
  assert(bs2.obj.CanBaiShi === false, "CSChangeCanBaiShiReq status2 response mismatch");
  const bsNotify2 = await pushed(bs2.cid, "SCShiTuInfoUpdateNotify");
  assert(bsNotify2 && Number(bsNotify2.obj.BaiShiStatus) === 2, "CSChangeCanBaiShiReq must push SCShiTuInfoUpdateNotify BaiShiStatus=2");
  log("shitu can-baishi notify ok (BaiShiStatus 1/2 pushed)");

  // 9e) E: CSNewRbPointLimitInfoReq explicit response with numeric CurrentVal.
  const rbLimit = await call("CSNewRbPointLimitInfoReq", {}, "SCNewRbPointLimitInfoResp");
  assert(rbLimit.obj && Number.isFinite(Number(rbLimit.obj.CurrentVal)) && Number(rbLimit.obj.CurrentVal) >= 0, "SCNewRbPointLimitInfoResp.CurrentVal invalid: " + JSON.stringify(rbLimit.obj));
  log("new rb point limit info ok (CurrentVal=" + rbLimit.obj.CurrentVal + ")");

  // 9f) P0 root fix: MoneyTree commit returns [SCNotifyActivityInfo(push), SCActMoneyTreeCommitResp(primary)].
  // Notify must be cserial=0 (so SendWithHandle isn't hijacked and protocol dispatch updates tree state),
  // primary response carries the request cserial, wire order stays notify-before-response.
  const mtMark = received.length;
  const mtCid = send("CSActMoneyTreeCommitReq", { ActivityId: 360, Type: 1 });
  const mtResp = await waitFor(function (f) { return f.cSerialId === mtCid && f.name === "SCActMoneyTreeCommitResp"; }, 5000, "SCActMoneyTreeCommitResp");
  const mtWindow = received.slice(mtMark);
  const mtRespIdx = mtWindow.indexOf(mtResp);
  const mtNotifyIdx = mtWindow.findIndex(function (f) { return f.name === "SCNotifyActivityInfo" && f.cSerialId === 0; });
  assert(mtCid > 0 && mtResp.cSerialId === mtCid, "MoneyTree main response must carry request cserial: " + mtResp.cSerialId + " vs " + mtCid);
  assert(mtNotifyIdx >= 0 && mtNotifyIdx < mtRespIdx, "MoneyTree notify must arrive before main response with cserial=0: notifyIdx=" + mtNotifyIdx + " respIdx=" + mtRespIdx);
  assert(mtWindow[mtNotifyIdx].obj && Array.isArray(mtWindow[mtNotifyIdx].obj.Infos) && mtWindow[mtNotifyIdx].obj.Infos.length > 0, "MoneyTree notify missing activity infos");
  assert(mtWindow.slice(mtRespIdx + 1).every(function (f) { return f.cSerialId === 0; }), "MoneyTree trailing pushes must use cserial=0");
  log("money tree cserial order ok (notify cserial=0 before resp cid=" + mtCid + ")");

  // 10) Batch B/D: 一键全收、士兵医院、CSUseItemReq 新道具类型、CSPing/CSReLogin 在线回归。
  function latestFrameObj(name) {
    for (let i = received.length - 1; i >= 0; i--) {
      if (received[i].name === name && received[i].obj) return received[i].obj;
    }
    return null;
  }

  // 10a) CSBuildingCollectV2(Id=0) 一键全收（<5 分钟周期时为空结果，仍须返回完整协议帧与建筑推送），Id>0 返回对应建筑行。
  const collectAll = await call("CSBuildingCollectV2", { Id: 0 }, "SCBuildingCollectV2");
  assert(collectAll.obj && Array.isArray(collectAll.obj.BuildingResults) && collectAll.obj.IsAutoCollect === false, "collect all (Id=0) response malformed: " + JSON.stringify(collectAll.obj).slice(0, 200));
  assert(collectAll.obj.BuildingResults.every(function (row) { return Number(row.BuildingId) > 0 && Array.isArray(row.Items); }), "collect all results must carry real building ids and item arrays");
  await pushed(collectAll.cid, "SCBuildingInfoV2");
  const collectOne = await call("CSBuildingCollectV2", { Id: 1001 }, "SCBuildingCollectV2");
  const collectOneRow = (collectOne.obj.BuildingResults || []).find(function (row) { return Number(row.BuildingId) === 1001; });
  assert(!!collectOneRow && Array.isArray(collectOneRow.Items), "collect single building 1001 must return its result row: " + JSON.stringify(collectOne.obj).slice(0, 200));
  log("building collect all/single ok (allRows=" + collectAll.obj.BuildingResults.length + ", Id=1001 row present)");

  // 10b) 士兵医院：CSRefreshHospitalInfoReq 返回并推送医院状态；CSUpgradeSolidersReqV3 无训练士兵时拒绝开局且不产生升级队列。
  const hosp = await call("CSRefreshHospitalInfoReq", { Reson: 1, BattleFieldType: 0 }, "SCRefreshHospitalInfoResp");
  assert(Number(hosp.obj.Reson) === 1 && Number(hosp.obj.BattleFieldType) === 0, "refresh hospital response mismatch: " + JSON.stringify(hosp.obj));
  const hospPush = await pushed(hosp.cid, "SCNotifyPlayerHospitalInfo");
  assert(hospPush && hospPush.obj && hospPush.obj.HospitalInfo && typeof hospPush.obj.HospitalInfo === "object", "refresh hospital must push SCNotifyPlayerHospitalInfo");
  const upgV3 = await call("CSUpgradeSolidersReqV3", { BuildingId: 1001, ItemID: 20001, ItemCount: 1 }, "SCUpgradeSolidersRespV3");
  assert(Number(upgV3.obj.BuildingId) === 1001, "upgrade soldiers v3 response buildingId mismatch: " + JSON.stringify(upgV3.obj));
  const upgPush = await pushed(upgV3.cid, "SCNotifyUpgradeSolidersInfo");
  assert(upgPush && upgPush.obj && upgPush.obj.UpgradeSoliderInfo && Number(upgPush.obj.UpgradeSoliderInfo.ItemID) === 0 && Number(upgPush.obj.UpgradeSoliderInfo.ItemCount) === 0, "upgrade soldiers v3 without trained soldiers must not start queue: " + JSON.stringify(upgPush && upgPush.obj));
  log("soldier hospital ok (refresh push + upgrade v3 rejects without trained soldiers)");

  // 10c) CSUseItemReq 新道具类型：等级礼包(701 -> item_tblevelgift 按主城等级)、加速道具(13)、修为丹(1402)。
  const bInfo = latestFrameObj("SCBuildingInfoV2");
  const hallRow = ((bInfo && bInfo.Buildings) || []).find(function (b) { return Number(b.Id) === 1001; });
  const hallLv = Number(hallRow && hallRow.Level) || 2;
  const lvGiftRows = (config.rawTable("item_tblevelgift") || []).filter(function (r) {
    return Number(r.item_id) === 701 && Number(r.condition_type || 1) === 1 && Number(r.parameter) <= hallLv;
  }).sort(function (a, b) { return Number(b.parameter) - Number(a.parameter); });
  const lvRow = lvGiftRows[0];
  assert(!!lvRow, "item_tblevelgift missing 701 row for hall level " + hallLv);
  const lvReward = config.pairsToItems(lvRow.reward || [])[0];
  const useLvGift = await call("CSUseItemReq", { ItemId: 701, Count: 1 }, "SCUseItemResp");
  assert(Number(useLvGift.obj.ItemId) === 701 && Number(useLvGift.obj.Count) === 1, "use level-gift item 701 consumes one: " + JSON.stringify(useLvGift.obj));
  assert((useLvGift.obj.RewardItems || []).length === 1 && Number(useLvGift.obj.RewardItems[0].ItemId) === Number(lvReward.ItemId) && Number(useLvGift.obj.RewardItems[0].ItemNum) === Number(lvReward.ItemNum), "use level-gift item 701 reward mismatch: " + JSON.stringify(useLvGift.obj.RewardItems));
  await pushed(useLvGift.cid, "SCItemListResp");
  const buy13 = await call("CSShopBuyItemReq", { ShopItemId: 2012, BuyCount: 1 }, "SCShopBuyItemResp");
  assert(Number(buy13.obj.BuyCount) === 1 && (buy13.obj.Items || []).some(function (it) { return Number(it.ItemId) === 13; }), "shop buy ware 2012 yields speedup item 13: " + JSON.stringify(buy13.obj).slice(0, 180));
  const buy13Items = await pushed(buy13.cid, "SCItemListResp");
  const before13 = itemCountInList(buy13Items.obj.ItemList, 13);
  assert(before13 >= 1, "speedup item 13 missing after purchase");
  const use13 = await call("CSUseItemReq", { ItemId: 13, Count: 1 }, "SCUseItemResp");
  assert(Number(use13.obj.ItemId) === 13 && Number(use13.obj.Count) === 1, "use speedup item 13 consumes one: " + JSON.stringify(use13.obj));
  const use13Items = await pushed(use13.cid, "SCItemListResp");
  assert(itemCountInList(use13Items.obj.ItemList, 13) === before13 - 1, "use speedup item 13 deducts inventory by one: " + before13 + " -> " + itemCountInList(use13Items.obj.ItemList, 13));
  const buy1402 = await call("CSShopBuyItemReq", { ShopItemId: 2022, BuyCount: 1 }, "SCShopBuyItemResp");
  assert(Number(buy1402.obj.BuyCount) === 1 && (buy1402.obj.Items || []).some(function (it) { return Number(it.ItemId) === 1402; }), "shop buy ware 2022 yields pill 1402: " + JSON.stringify(buy1402.obj).slice(0, 180));
  const buy1402Items = await pushed(buy1402.cid, "SCItemListResp");
  const before1402 = itemCountInList(buy1402Items.obj.ItemList, 1402);
  const use1402 = await call("CSUseItemReq", { ItemId: 1402, Count: 1 }, "SCUseItemResp");
  assert(Number(use1402.obj.ItemId) === 1402 && Number(use1402.obj.Count) === 1, "use pill item 1402 consumes one: " + JSON.stringify(use1402.obj));
  const use1402Items = await pushed(use1402.cid, "SCItemListResp");
  assert(itemCountInList(use1402Items.obj.ItemList, 1402) === before1402 - 1, "use pill item 1402 deducts inventory by one");
  log("use item new types ok (level gift 701 -> " + lvReward.ItemId + "x" + lvReward.ItemNum + ", speedup 13, pill 1402)");

  // 10d) CSPing 心跳与 CSReLogin 重连：token 轮换 + 业务登录帧回推 + 重连后会话仍可用。
  const pong = await call("CSPing", { ClientTS: Date.now() }, "SCPong");
  assert(pong.obj && Number(pong.obj.ServerTS) > 0, "ping pong server timestamp missing");
  const oldReToken = String(loginResp.obj.ReLoginToken || "");
  assert(oldReToken.length > 0, "login must issue ReLoginToken");
  const reloginMark = received.length;
  const relogin = await call("CSReLogin", { RoleId: roleId, ReLoginToken: oldReToken, ServerSerial: 1, ClientTS: Date.now(), Nonce: "" }, "SCReLoginResp", 8000);
  assert(relogin.obj && Number(relogin.obj.RoleId) === roleId && Number(relogin.obj.ServerId) === 1, "relogin response role/server mismatch: " + JSON.stringify(relogin.obj));
  assert(typeof relogin.obj.ReLoginToken === "string" && relogin.obj.ReLoginToken.length > 0 && relogin.obj.ReLoginToken !== oldReToken, "relogin must rotate ReLoginToken");
  assert(relogin.cSerialId === relogin.cid, "relogin main response must carry request cserial: " + relogin.cSerialId + " vs " + relogin.cid);
  await pushed(relogin.cid, "SCPrestigeQueryInfoResp", 8000);
  await pushed(relogin.cid, "SCNotifyPlayerHospitalInfo", 8000);
  // 等到模块登录帧（成长模块 SCFairyQuery）到达后再核对同一重连窗口内的所有推送。
  await pushed(relogin.cid, "SCFairyQuery", 8000);
  const reloginWindow = received.slice(reloginMark);
  assert(reloginWindow.some(function (f) { return f.cSerialId === 0 && f.name === "SCPrestigeQueryInfoResp"; }) &&
    reloginWindow.some(function (f) { return f.cSerialId === 0 && f.name === "SCFairyQuery"; }) &&
    reloginWindow.some(function (f) { return f.cSerialId === 0 && f.name === "SCNotifyPlayerHospitalInfo"; }), "relogin must push module login frames (SCFairyQuery) and extra frames");
  const pongAfter = await call("CSPing", { ClientTS: Date.now() }, "SCPong");
  assert(pongAfter.obj && Number(pongAfter.obj.ServerTS) > 0, "session must remain usable after relogin");
  log("ping/relogin ok (ReLoginToken rotated, login frames pushed, session usable)");

  console.log("\nALL PROTOCOL REGRESSION CHECKS PASSED (fresh account " + username + ")");
  try { socket.close(); } catch (e) {}
  setTimeout(function () { process.exit(0); }, 150);
}

main().catch(function (e) {
  console.error("\nTEST FAILED: " + (e && e.stack || e));
  process.exit(1);
});
