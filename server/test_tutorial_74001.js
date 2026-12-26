"use strict";
/*
 * Targeted regression tests for the tutorial 护宗法宝甲 (building 74001) flow:
 *   A) Concurrent CSBuildingRefreshV2 / CSSpiritBuildingExpand frames never
 *      interleave on the wire (one atomic FIFO batch per request), and
 *      CSBuildingRefreshV2 sends SCBuildingInfoV2 BEFORE SCBuildingRefreshV2.
 *   B) CSSpiritBuildingExpand arriving ~200ms before upgradeEnd still completes
 *      74001 (clock-skew grace) and pushes the task change (2300003 -> 2,
 *      adds 2300004).
 *   C) Normal timed build -> expand -> TD stage 20002 settlement -> task reward
 *      claim (CSTaskGetRewardReq) works end to end.
 *   D) CSBuildingLevelUpV2 Instant=true while a timed upgrade is pending
 *      completes it and charges lingyu instead of silently no-oping.
 *
 * The test spawns its own isolated server on random localhost ports with a
 * throwaway data directory under the OS temp folder, so it never touches
 * server/data or any existing saves.
 */
const { spawn } = require("child_process");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");

const SERVER_DIR = __dirname;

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
  const body = Buffer.from(buf.subarray(11));
  framing.xorCoding(msgId + cSerialId, body);
  const name = proto.nameById(msgId);
  let obj = null;
  if (name) {
    try { obj = proto.decodeMessage(name, body); } catch (e) {}
  }
  return { msgId, cSerialId, sSerialId, name, obj };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) {
  console.log("  [ok] " + msg);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function api(base, p, opts) {
  const resp = await fetch(base + p, {
    method: (opts && opts.method) || "GET",
    headers: Object.assign({ "Content-Type": "application/json" }, (opts && opts.headers) || {}),
    body: opts && opts.body ? JSON.stringify(opts.body) : undefined
  });
  const text = await resp.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { raw: text }; }
  return { status: resp.status, data };
}

let usernameSeq = 0;
async function newClient(base, wsUrl) {
  usernameSeq++;
  const username = ("t74001_" + Date.now().toString(36) + "_" + usernameSeq).slice(0, 22);
  const reg = await api(base, "/api/auth/register", {
    method: "POST",
    body: { username, password: "test1234", nickname: "T74001" }
  });
  assert(reg.status === 200 && reg.data.ok && reg.data.token && reg.data.userId,
    "register failed: " + JSON.stringify(reg));
  const token = reg.data.token;
  const userId = Number(reg.data.userId);

  const socket = new WebSocket(wsUrl);
  const frames = [];
  socket.on("message", (data) => {
    try { frames.push(decodeServerFrame(data)); } catch (e) {}
  });
  socket.on("error", () => {});
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  let serial = 0;
  const sendMarks = new Map();
  function send(name, obj) {
    const id = proto.idByName(name);
    assert(id !== null && id !== undefined, "unknown request " + name);
    serial += 1;
    const cid = serial;
    sendMarks.set(cid, frames.length);
    socket.send(encodeClientFrame(id, cid, proto.encodeMessage(name, obj || {})), { binary: true });
    return cid;
  }
  async function waitFor(pred, timeoutMs, label) {
    const start = Date.now();
    while (Date.now() - start < (timeoutMs || 5000)) {
      const hit = frames.find(pred);
      if (hit) return hit;
      await sleep(5);
    }
    throw new Error("timeout waiting for " + (label || "frame"));
  }
  // 根因修复后请求的推送帧以 cserial=0 下发，按请求发出时的 frames 水位收集整批帧。
  async function collectWindow(mark, idleMs, timeoutMs) {
    const start = Date.now();
    let lastCount = -1;
    let lastChange = Date.now();
    while (Date.now() - start < (timeoutMs || 4000)) {
      const list = frames.slice(mark);
      if (list.length !== lastCount) {
        lastCount = list.length;
        lastChange = Date.now();
      } else if (list.length > 0 && Date.now() - lastChange >= (idleMs || 120)) {
        return list;
      }
      await sleep(10);
    }
    return frames.slice(mark);
  }
  async function collect(cid, idleMs, timeoutMs) {
    return collectWindow(sendMarks.get(cid) || 0, idleMs, timeoutMs);
  }
  async function call(req, body, respName, timeoutMs) {
    const cid = send(req, body || {});
    const frame = await waitFor((f) => f.cSerialId === cid && f.name === respName, timeoutMs || 5000, respName);
    return { cid, frame };
  }

  // Handshake + login (same sequence as test_client.js)
  const sl = await call("CSServerListLS", { UserId: userId, UserName: username, Token: token, ClientTS: Date.now() }, "SCServerListResp");
  assert(Number(sl.frame.obj.UserId) === userId, "server list userId mismatch");
  const loginCid = send("CSLogin", { ServerId: 1, UserId: userId, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows" });
  await waitFor((f) => f.cSerialId === loginCid && f.name === "SCLoginResp", 8000, "SCLoginResp");
  await waitFor((f) => f.cSerialId === 0 && f.name === "SCLoginComplete", 8000, "SCLoginComplete");
  await sleep(120);

  return {
    socket, frames, marks: sendMarks, send, waitFor, collect, call,
    sendAndCollect: async (name, obj, idleMs) => {
      const cid = send(name, obj || {});
      const mark = sendMarks.get(cid) || 0;
      const waitStart = Date.now();
      while (Date.now() - waitStart < 5000) {
        if (frames.some((f, idx) => idx >= mark && f.cSerialId === cid)) break;
        await sleep(5);
      }
      const list = await collectWindow(mark, idleMs || 120, 5000);
      return { cid, frames: list };
    },
    close: () => new Promise((resolve) => { try { socket.close(); } catch (e) {} setTimeout(resolve, 80); })
  };
}

function building74001(frames) {
  for (const f of frames) {
    if (f.name === "SCBuildingInfoV2" && f.obj) {
      const list = f.obj.Buildings || [];
      const b = list.find((x) => Number(x.Id) === 74001);
      if (b) return b;
    }
  }
  return null;
}

function taskStatus(frames, taskId) {
  let found = null;
  for (const f of frames) {
    if ((f.name === "SCTaskChangedNotifyResp" || f.name === "SCTaskListResp" || f.name === "SCTaskGetRewardResp") && f.obj) {
      const t = (f.obj.Tasks || []).find((x) => Number(x.TaskId) === Number(taskId));
      if (t) found = t;
    }
  }
  return found;
}

// Advance the hidden tutorial chain (2300001 event 1 -> 2300002 build 76001)
// so 2300003 [74001,1] is the active hidden task and the 74001 completion
// produces the expected 2300003->2 / add 2300004 push.
async function advanceTutorialTo74001(c) {
  const ev1 = await c.sendAndCollect("CSCommonEventUpdateBattlePassTimeReq", { EventId: 1, Pass: true, Sweep: false }, 150);
  const t1 = taskStatus(ev1.frames, 2300001);
  const t2 = taskStatus(ev1.frames, 2300002);
  assert(t1 && Number(t1.Status) === 2, "hidden 2300001 not finished after event 1: " + JSON.stringify(t1));
  assert(t2 && Number(t2.Status) === 0, "hidden 2300002 not added after event 1: " + JSON.stringify(t2));
  const init = await c.sendAndCollect("CSBuildingInitV2", { BuildingId: 76001 }, 150);
  const t2b = taskStatus(init.frames, 2300002);
  const t3 = taskStatus(init.frames, 2300003);
  assert(t2b && Number(t2b.Status) === 2, "hidden 2300002 not finished after 76001: " + JSON.stringify(t2b));
  assert(t3 && Number(t3.Status) === 0, "hidden 2300003 not added after 76001: " + JSON.stringify(t3));
}

// A request list is atomic when all frames sharing its cSerialId arrive
// contiguously in the interleaved wire sequence (ignoring server-initiated
// pushes with cSerialId 0).
function assertAtomicBatches(wireFrames, cids, label) {
  const seq = wireFrames.filter((f) => cids.indexOf(f.cSerialId) >= 0);
  const seen = new Set();
  let prev = null;
  for (const f of seq) {
    if (prev !== null && f.cSerialId !== prev) {
      assert(!seen.has(f.cSerialId), label + ": frames of cserial " + f.cSerialId + " interleaved after cserial " + prev + " (" + seq.map((x) => x.cSerialId + ":" + x.name).join(", ") + ")");
      seen.add(prev);
    }
    if (prev === f.cSerialId) seen.add(prev);
    prev = f.cSerialId;
  }
}

async function testA_noInterleaving(base, wsUrl) {
  console.log("A) concurrent refresh/expand cserial contract + push/response ordering");
  const c = await newClient(base, wsUrl);
  try {
    const build = await c.call("CSBuildingLevelUpV2", { Id: 74001, Instant: false }, "SCBuildingLevelUpV2");
    const buildFrames = await c.collect(build.cid, 120, 3000);
    const b = building74001(buildFrames);
    assert(b && b.Level === 0 && b.UpgradeEndTime > Date.now(), "74001 timed build did not start: " + JSON.stringify(b));
    assert(buildFrames[0] && buildFrames[0].name === "SCBuildingInfoV2" && buildFrames[0].cSerialId === 0, "leading SCBuildingInfoV2 must be push cserial=0");
    assert(buildFrames.some((f) => f.name === "SCBuildingLevelUpV2" && f.cSerialId === build.cid), "primary SCBuildingLevelUpV2 must carry request cserial");
    await sleep(Math.max(0, b.UpgradeEndTime - Date.now() + 40));

    // Fire expand + two refreshes in the same tick. Only each request's primary
    // response frame may carry its request cSerialId; all other pushed frames
    // (SCBuildingInfoV2 / LevelUp / task notify / item list / prop update) must
    // use cserial=0, while server batches remain FIFO and keep Info-before-Resp.
    const mark = c.frames.length;
    const cidExpand = c.send("CSSpiritBuildingExpand", { BuildingId: 74001 });
    const cidRefresh1 = c.send("CSBuildingRefreshV2", { Id: 74001, Reason: 0 });
    const cidRefresh2 = c.send("CSBuildingRefreshV2", { Id: 74001, Reason: 0 });
    await sleep(500);
    const wire = c.frames.slice(mark);
    const expResp = wire.find((f) => f.name === "SCSpiritBuildingExpand" && f.cSerialId === cidExpand);
    const ref1 = wire.find((f) => f.name === "SCBuildingRefreshV2" && f.cSerialId === cidRefresh1);
    const ref2 = wire.find((f) => f.name === "SCBuildingRefreshV2" && f.cSerialId === cidRefresh2);
    assert(expResp && ref1 && ref2, "missing primary responses: " + wire.map((f) => f.cSerialId + ":" + f.name).join(","));
    const cidFrames = wire.filter((f) => f.cSerialId !== 0);
    assert(cidFrames.length === 3, "only 3 primary response frames may carry request cserial, got " + cidFrames.map((f) => f.cSerialId + ":" + f.name).join(","));
    [cidExpand, cidRefresh1, cidRefresh2].forEach(function (cid) {
      const list = cidFrames.filter((f) => f.cSerialId === cid);
      assert(list.length === 1, "request cid " + cid + " must have exactly one primary response frame, got " + list.length);
    });
    assert(wire.indexOf(expResp) < wire.indexOf(ref1) && wire.indexOf(ref1) < wire.indexOf(ref2), "primary responses out of request order");
    [[expResp, "expand"], [ref1, "refresh1"], [ref2, "refresh2"]].forEach(function (pair) {
      const idx = wire.indexOf(pair[0]);
      const prev = wire[idx - 1];
      assert(idx > 0 && prev.name === "SCBuildingInfoV2" && prev.cSerialId === 0,
        pair[1] + " primary must immediately follow its pushed SCBuildingInfoV2(cserial=0): " + (prev && (prev.cSerialId + ":" + prev.name)));
    });
    assert(wire.filter((f) => f.name === "SCBuildingInfoV2").length === 3, "expected 3 SCBuildingInfoV2 pushes (one per request)");
    assert(wire.slice(wire.indexOf(expResp) + 1).some((f) => f.name === "SCBuildingLevelUpV2" && f.cSerialId === 0), "expand completion push missing after primary");
    const infoFrames = wire.filter((f) => f.name === "SCBuildingInfoV2" && f.obj);
    const bFinal = building74001([infoFrames[infoFrames.length - 1]]);
    assert(bFinal && Number(bFinal.Level) === 1 && Number(bFinal.UpgradeEndTime) === 0,
      "74001 not completed: " + JSON.stringify(bFinal));
    log("expand/refresh primary cids: " + cidFrames.map((f) => f.cSerialId + ":" + f.name).join(" | ") + " (other pushes cserial=0)");

    // Reverse order too: refresh handled BEFORE expand.
    const c2 = await newClient(base, wsUrl);
    try {
      const b2 = await c2.call("CSBuildingLevelUpV2", { Id: 74001, Instant: false }, "SCBuildingLevelUpV2");
      const b2Frames = await c2.collect(b2.cid, 120, 3000);
      const b74001 = building74001(b2Frames);
      assert(b74001 && b74001.UpgradeEndTime > Date.now(), "74001 timed build did not start (reversed)");
      await sleep(Math.max(0, b74001.UpgradeEndTime - Date.now() + 40));
      const mark2 = c2.frames.length;
      const cidR = c2.send("CSBuildingRefreshV2", { Id: 74001, Reason: 0 });
      const cidE = c2.send("CSSpiritBuildingExpand", { BuildingId: 74001 });
      await sleep(450);
      const wire2 = c2.frames.slice(mark2);
      const rResp = wire2.find((f) => f.name === "SCBuildingRefreshV2" && f.cSerialId === cidR);
      const eResp = wire2.find((f) => f.name === "SCSpiritBuildingExpand" && f.cSerialId === cidE);
      assert(rResp && eResp, "reversed primary responses missing: " + wire2.map((f) => f.cSerialId + ":" + f.name).join(","));
      assert(wire2.filter((f) => f.cSerialId !== 0).length === 2, "reversed wire must have exactly 2 primary frames");
      assert(wire2.indexOf(rResp) < wire2.indexOf(eResp), "reversed primary responses out of order");
      [[rResp, "refresh"], [eResp, "expand"]].forEach(function (pair) {
        const idx = wire2.indexOf(pair[0]);
        const prev = wire2[idx - 1];
        assert(idx > 0 && prev.name === "SCBuildingInfoV2" && prev.cSerialId === 0,
          "reversed " + pair[1] + " primary must follow pushed SCBuildingInfoV2(cserial=0)");
      });
      let final74001 = null;
      for (const f of wire2) {
        if (f.name === "SCBuildingInfoV2" && f.obj) {
          const bb = (f.obj.Buildings || []).find((x) => Number(x.Id) === 74001);
          if (bb) final74001 = { Level: bb.Level, UpgradeEndTime: bb.UpgradeEndTime };
        }
      }
      assert(final74001 && final74001.Level === 1 && final74001.UpgradeEndTime === 0,
        "final building data after reversed order wrong: " + JSON.stringify(final74001));
      log("reversed order final 74001=" + JSON.stringify(final74001) + " order=" + wire2.map((f) => f.cSerialId + ":" + f.name).join(" | "));
    } finally {
      await c2.close();
    }
  } finally {
    await c.close();
  }
}

async function testB_earlyExpandGrace(base, wsUrl) {
  console.log("B) CSSpiritBuildingExpand ~200ms before upgradeEnd (clock-skew grace)");
  const c = await newClient(base, wsUrl);
  try {
    await advanceTutorialTo74001(c);
    const build = await c.call("CSBuildingLevelUpV2", { Id: 74001, Instant: false }, "SCBuildingLevelUpV2");
    const buildFrames = await c.collect(build.cid, 120, 3000);
    const b = building74001(buildFrames);
    assert(b && b.UpgradeEndTime > Date.now(), "no pending upgrade");
    // Sleep until ~200ms before upgradeEnd.
    const waitMs = b.UpgradeEndTime - Date.now() - 200;
    if (waitMs > 0) await sleep(waitMs);
    const msEarly = b.UpgradeEndTime - Date.now();
    const exp = await c.sendAndCollect("CSSpiritBuildingExpand", { BuildingId: 74001 }, 150);
    const names = exp.frames.map((f) => f.name);
    assert(names.indexOf("SCBuildingInfoV2") >= 0, "missing SCBuildingInfoV2: " + names.join(","));
    assert(names.indexOf("SCSpiritBuildingExpand") >= 0, "missing SCSpiritBuildingExpand: " + names.join(","));
    assert(names.indexOf("SCBuildingLevelUpV2") >= 0, "missing SCBuildingLevelUpV2 (grace failed, days early=" + msEarly + "ms): " + names.join(","));
    const bf = building74001(exp.frames);
    assert(bf && Number(bf.Level) === 1 && Number(bf.UpgradeEndTime) === 0, "74001 not completed: " + JSON.stringify(bf));
    const t3 = taskStatus(exp.frames, 2300003);
    const t4 = taskStatus(exp.frames, 2300004);
    assert(t3 && Number(t3.Status) === 2, "2300003 not finished: " + JSON.stringify(t3));
    assert(t4 && Number(t4.Status) === 0, "2300004 not added: " + JSON.stringify(t4));
    log("early by ~" + (-msEarly) + "ms still completed; frames=" + names.join(" -> "));
    log("tasks: 2300003 status=" + t3.Status + ", 2300004 added status=" + t4.Status);
  } finally {
    await c.close();
  }
}

async function testC_fullTutorialFlow(base, wsUrl) {
  console.log("C) timed build -> expand -> stage 20002 -> task reward claim");
  const c = await newClient(base, wsUrl);
  try {
    // Clean login must include claimable 32101 (1001 Lv1) and hidden 2300001.
    const loginFrames = c.frames;
    const t32101Login = taskStatus(loginFrames, 32101);
    assert(t32101Login && Number(t32101Login.Status) === 1, "32101 not status 1 at login: " + JSON.stringify(t32101Login));

    await advanceTutorialTo74001(c);
    const build = await c.call("CSBuildingLevelUpV2", { Id: 74001, Instant: false }, "SCBuildingLevelUpV2");
    const buildFrames = await c.collect(build.cid, 120, 3000);
    const b = building74001(buildFrames);
    assert(b && b.Level === 0 && b.UpgradeEndTime > Date.now(), "timed build did not start");
    await sleep(Math.max(0, b.UpgradeEndTime - Date.now() + 60));
    const exp = await c.sendAndCollect("CSSpiritBuildingExpand", { BuildingId: 74001 }, 150);
    const bf = building74001(exp.frames);
    assert(bf && Number(bf.Level) === 1 && Number(bf.UpgradeEndTime) === 0, "74001 not completed");
    assert(taskStatus(exp.frames, 2300003) && Number(taskStatus(exp.frames, 2300003).Status) === 2, "2300003 not finished");
    assert(taskStatus(exp.frames, 2300004), "2300004 not added");

    // Accept TD event 2 then settle stage 20002 (client sends EventId 2, then stage id 20002).
    const acc = await c.call("CSAcceptNewCommonEventV2Req", { EventId: 2 }, "SCAcceptNewCommonEventV2Resp");
    assert(acc.frame.obj && Number(acc.frame.obj.EventStatus.EventId) === 2, "accept event 2 failed");

    const settle = await c.sendAndCollect("CSCommonEventUpdateBattlePassTimeReq", { EventId: 2, Pass: true, Sweep: false }, 150);
    const settleResp = settle.frames.find((f) => f.name === "SCCommonEventUpdateBattlePassTimeResp");
    assert(settleResp && settleResp.obj.Pass === true, "stage 20002 settlement not accepted");
    const items = settleResp.obj.Items || [];
    assert(items.some((it) => Number(it.ItemId) === 2 && Number(it.ItemNum) === 10) &&
      items.some((it) => Number(it.ItemId) === 3 && Number(it.ItemNum) === 100) &&
      items.some((it) => Number(it.ItemId) === 4 && Number(it.ItemNum) === 50),
      "stage 20002 reward items wrong: " + JSON.stringify(items));
    const t4 = taskStatus(settle.frames, 2300004);
    const t5 = taskStatus(settle.frames, 2300005);
    assert(t4 && Number(t4.Status) === 2, "2300004 not finished after stage 20002: " + JSON.stringify(t4));
    // 2300005 is only added once 1001 reaches Lv4 (server guard for event 5);
    // a fresh tutorial account is Lv1, so it must not be active yet.
    assert(!t5 || Number(t5.Status) === 0, "2300005 should not be active before 1001 Lv4: " + JSON.stringify(t5));
    const passed = settle.frames.find((f) => f.name === "SCQueryTDPassedBattleIdResp");
    assert(passed && (passed.obj.BattleId || []).indexOf(20002) >= 0, "td passed missing 20002");
    // Duplicate settlement with stage id (client markBattlePassed) stays idempotent.
    const settle2 = await c.sendAndCollect("CSCommonEventUpdateBattlePassTimeReq", { EventId: 20002, Pass: true, Sweep: false }, 150);
    const settleResp2 = settle2.frames.find((f) => f.name === "SCCommonEventUpdateBattlePassTimeResp");
    assert(settleResp2 && settleResp2.obj.Pass === true && (settleResp2.obj.Items || []).length === 0,
      "duplicate stage id settlement should not double-grant items: " + JSON.stringify(settleResp2 && settleResp2.obj));

    // Reward claim right after stage 20002: claim 32101 (Finished at login).
    const beforeItemList = (() => {
      let last = null;
      for (const f of settle.frames) if (f.name === "SCItemListResp" && f.obj) last = f.obj.ItemList;
      return last || [];
    })();
    const countBefore = (id) => {
      const it = beforeItemList.find((x) => Number(x.ItemId) === id);
      return it ? Number(it.Count) : 0;
    };
    const claim = await c.sendAndCollect("CSTaskGetRewardReq", { TaskIds: [32101], RoleId: 0 }, 150);
    const rewardResp = claim.frames.find((f) => f.name === "SCTaskGetRewardResp");
    assert(rewardResp && rewardResp.obj, "missing SCTaskGetRewardResp");
    const t32101 = (rewardResp.obj.Tasks || []).find((t) => Number(t.TaskId) === 32101);
    assert(t32101 && Number(t32101.Status) === 2, "32101 not claimed (status != 2): " + JSON.stringify(t32101));
    const afterItems = (() => {
      const f = claim.frames.find((x) => x.name === "SCItemListResp");
      return f ? f.obj.ItemList : [];
    })();
    const countAfter = (id) => {
      const it = afterItems.find((x) => Number(x.ItemId) === id);
      return it ? Number(it.Count) : 0;
    };
    assert(countAfter(2) === countBefore(2) + 5, "32101 reward lingyu +5 missing: " + countBefore(2) + " -> " + countAfter(2));
    assert(countAfter(3) === countBefore(3) + 20, "32101 reward stone +20 missing: " + countBefore(3) + " -> " + countAfter(3));
    log("stage 20002 settled: items=" + JSON.stringify(items) + ", 2300004->2, 2300005 pending (1001 Lv1 < 4)");
    log("32101 reward claimed: status 2, item2 " + countBefore(2) + "->" + countAfter(2) + ", item3 " + countBefore(3) + "->" + countAfter(3));
  } finally {
    await c.close();
  }
}

async function testD_instantWhileUpgrading(base, wsUrl) {
  console.log("D) CSBuildingLevelUpV2 Instant=true while a timed upgrade is pending");
  const c = await newClient(base, wsUrl);
  try {
    await advanceTutorialTo74001(c);
    const build = await c.call("CSBuildingLevelUpV2", { Id: 74001, Instant: false }, "SCBuildingLevelUpV2");
    const buildFrames = await c.collect(build.cid, 120, 3000);
    const b = building74001(buildFrames);
    assert(b && b.UpgradeEndTime > Date.now(), "timed build did not start");
    const lingyuBefore = (() => {
      let last = null;
      for (const f of buildFrames) if (f.name === "SCItemListResp") last = f.obj.ItemList;
      return last ? Number((last.find((x) => Number(x.ItemId) === 2) || {}).Count || 0) : 0;
    })();
    const inst = await c.sendAndCollect("CSBuildingLevelUpV2", { Id: 74001, Instant: true }, 150);
    const bf = building74001(inst.frames);
    assert(bf && Number(bf.Level) === 1 && Number(bf.UpgradeEndTime) === 0,
      "Instant=true during pending upgrade did not complete: " + JSON.stringify(bf));
    assert(inst.frames.some((f) => f.name === "SCBuildingLevelUpV2" && Number(f.obj.Id) === 74001), "missing SCBuildingLevelUpV2");
    const t3 = taskStatus(inst.frames, 2300003);
    assert(t3 && Number(t3.Status) === 2, "2300003 not finished after instant completion: " + JSON.stringify(t3));
    const itemList = (() => {
      const f = inst.frames.find((x) => x.name === "SCItemListResp");
      return f ? f.obj.ItemList : [];
    })();
    const lingyuAfter = Number((itemList.find((x) => Number(x.ItemId) === 2) || {}).Count || 0);
    assert(lingyuAfter === lingyuBefore - 1, "instant finish lingyu price mismatch: " + lingyuBefore + " -> " + lingyuAfter);
    log("instant completed pending upgrade: 74001 lv=1 end=0, lingyu " + lingyuBefore + "->" + lingyuAfter + ", 2300003->2");
  } finally {
    await c.close();
  }
}

async function main() {
  const port = await freePort();
  const panelPort = await freePort();
  const base = "http://127.0.0.1:" + port;
  const wsUrl = "ws://127.0.0.1:" + port + "/ws";
  const tmpDir = path.join(os.tmpdir(), "zh_74001_test_" + process.pid + "_" + Date.now());
  const dataDir = path.join(tmpDir, "data");
  const logDir = path.join(tmpDir, "logs");
  const child = spawn(process.execPath, ["index.js"], {
    cwd: SERVER_DIR,
    env: Object.assign({}, process.env, {
      ZH_PORT: String(port),
      ZH_HOST: "127.0.0.1",
      ZH_PANEL_PORT: String(panelPort),
      ZH_DATA_DIR: dataDir,
      ZH_LOG_DIR: logDir,
      ZH_LOG: "0"
    }),
    stdio: ["ignore", "ignore", "pipe"]
  });
  let childErr = "";
  child.stderr.on("data", (d) => { childErr += String(d); });

  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try {
        await fetch(base + "/api/auth/me");
        ready = true;
        break;
      } catch (e) {
        if (child.exitCode !== null) break;
        await sleep(150);
      }
    }
    if (!ready) throw new Error("isolated server did not start. stderr: " + childErr);

    await testA_noInterleaving(base, wsUrl);
    await testB_earlyExpandGrace(base, wsUrl);
    await testC_fullTutorialFlow(base, wsUrl);
    await testD_instantWhileUpgrading(base, wsUrl);
    console.log("ALL TUTORIAL 74001 REGRESSION CHECKS PASSED");
  } finally {
    try { child.kill(); } catch (e) {}
    await sleep(250);
    for (let i = 0; i < 5; i++) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); break; } catch (e) { await sleep(150); }
    }
  }
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
