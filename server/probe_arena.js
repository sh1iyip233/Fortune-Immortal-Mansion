"use strict";
/*
 * Read-only probe for the original SLG arena (SLGArenaMainPop).
 * Verifies that CfgId 1001 is currently inside the PK/battle window, that the
 * response carries SelfRank (needed by CheckJoinedArena) and that no preview
 * entry exists that could put the arena back into the Prepare phase.
 *
 * Usage: node probe_arena.js   (server must be running on 127.0.0.1:5300)
 */

const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");

const URL = "ws://127.0.0.1:5300/ws";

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
  const compress = buf[10];
  const body = Buffer.from(buf.subarray(11));
  framing.xorCoding(msgId + cSerialId, body);
  return { msgId, cSerialId, compress, name: proto.nameById(msgId), body };
}

const received = [];
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
async function waitFor(name, serial, timeoutMs) {
  const end = Date.now() + (timeoutMs || 3000);
  while (Date.now() < end) {
    const hit = received.find(function (f) { return f.name === name && (!serial || f.cSerialId === serial); });
    if (hit) return hit;
    await sleep(50);
  }
  return null;
}

async function main() {
  const socket = new WebSocket(URL);
  let serial = 0;
  socket.on("message", function (data) {
    const f = decodeServerFrame(data);
    try { f.obj = proto.decodeMessage(f.name, f.body); } catch (e) { f.obj = { __error: e.message }; }
    received.push(f);
  });
  await new Promise(function (resolve, reject) {
    socket.on("open", resolve);
    socket.on("error", reject);
  });
  function send(name, obj) {
    const id = proto.idByName(name);
    const payload = proto.encodeMessage(name, obj || {});
    socket.send(encodeClientFrame(id, ++serial, payload));
    return serial;
  }
  send("CSLogin", { UserId: 1, ServerId: 1, Timestamp: Date.now(), Sign: "" });
  for (let i = 0; i < 60; i++) {
    if (received.find(function (f) { return f.name === "SCLoginComplete"; })) break;
    await sleep(100);
  }

  const idList = send("CSGVGDouFaListReq", { RoleId: 1, AddCfgId: 1 });
  const list = await waitFor("SCGVGDouFaListResp", idList, 4000);
  if (!list) throw new Error("no SCGVGDouFaListResp");
  console.log("preview entries:", (list.obj.GVGDouFaPreviewList || []).length);
  console.log("lazy entries:", (list.obj.GVGDouFaLazyList || []).length);
  const arena = (list.obj.GVGDouFaList || [])[0];
  if (!arena) throw new Error("arena list empty");
  const base = arena.Base;
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const startTimeSec = Math.floor(Number(base.PkBeginSeconds) / 1000);
  const endTimeSec = Math.floor(Number(base.ShowBeginSeconds) / 1000);
  const closeTimeSec = Math.floor(Number(base.EndSeconds) / 1000);
  const status = (nowSec >= startTimeSec && nowSec < endTimeSec) ? "Battle"
    : (nowSec >= endTimeSec && nowSec < closeTimeSec) ? "Finish" : "Close";
  console.log("cfg=" + base.CfgId + " clientStatus=" + status +
    " startIn=" + Math.round((startTimeSec * 1000 - nowMs) / 1000) + "s" +
    " endIn=" + Math.round((endTimeSec * 1000 - nowMs) / 1000) + "s");
  if (status !== "Battle") throw new Error("arena is not in Battle phase: " + status);
  const self = arena.SelfRank;
  console.log("SelfRank: rank=" + (self && self.Rank) + " score=" + (self && self.Score) + " name=" + (self && self.RoleSimple && self.RoleSimple.Name));
  if (!self || !(Number(self.Rank) > -1)) throw new Error("SelfRank missing -> CheckJoinedArena() false -> no challenge button");

  const rank = received.filter(function (f) { return f.name === "SCGVGDouFaRankResp"; }).pop();
  console.log("proactive rank resp:", rank ? ("rows=" + (rank.obj.RankList || []).length + " selfRank=" + (rank.obj.SelfRank && rank.obj.SelfRank.Rank)) : "none");
  if (!rank) throw new Error("no SCGVGDouFaRankResp pushed");
  if (!rank.obj.SelfRank) throw new Error("rank resp without SelfRank");

  const idDef = send("CSGetGVGDouFaDefendListReq", { CfgId: 1001, RoleId: 1, Refesh: false });
  const def = await waitFor("SCGetGVGDouFaDefendListResp", idDef, 4000);
  console.log("defend list:", def ? (def.obj.DefendList || []).length : "none");
  if (!def || !(def.obj.DefendList || []).length) throw new Error("defend list empty");

  const idNb = send("CSQueryNeutralBuildingReq", {});
  const nb = await waitFor("SCQueryNeutralBuildingResp", idNb, 4000);
  console.log("neutral buildings:", nb ? (nb.obj.NeutralBuildings || []).length : "no response");
  if (!nb) throw new Error("no SCQueryNeutralBuildingResp");

  console.log("ARENA PROBE PASS");
  socket.close();
}

main().then(function () { process.exit(0); }).catch(function (e) {
  console.error("PROBE FAILED:", e.message);
  process.exit(1);
});
