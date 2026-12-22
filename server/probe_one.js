"use strict";
/*
 * Generic read-only probe: logs in, sends one CS request and prints the first
 * matching SC response. Usage:
 *   node probe_one.js <CSName> [jsonBody]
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
  const body = Buffer.from(buf.subarray(11));
  framing.xorCoding(msgId + cSerialId, body);
  return { msgId, cSerialId, name: proto.nameById(msgId), body };
}

const received = [];
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function main() {
  const name = process.argv[2];
  const body = process.argv[3] ? JSON.parse(process.argv[3]) : {};
  if (!name) throw new Error("usage: node probe_one.js <CSName> [jsonBody]");
  const socket = new WebSocket(URL);
  let serial = 0;
  socket.on("message", function (data) {
    const f = decodeServerFrame(data);
    try { f.obj = proto.decodeMessage(f.name, f.body); } catch (e) { f.obj = { __error: e.message }; }
    received.push(f);
  });
  await new Promise(function (resolve, reject) { socket.on("open", resolve); socket.on("error", reject); });
  function send(n, o) {
    const id = proto.idByName(n);
    if (!id) throw new Error("unknown message " + n);
    socket.send(encodeClientFrame(id, ++serial, proto.encodeMessage(n, o || {})));
    return serial;
  }
  send("CSLogin", { UserId: 1, ServerId: 1, Timestamp: Date.now(), Sign: "" });
  for (let i = 0; i < 60; i++) {
    if (received.find(function (f) { return f.name === "SCLoginComplete"; })) break;
    await sleep(100);
  }
  const serialId = send(name, body);
  let hit = null;
  for (let i = 0; i < 60; i++) {
    hit = received.find(function (f) { return f.cSerialId === serialId && /^SC/.test(f.name); });
    if (hit) break;
    await sleep(100);
  }
  if (!hit) throw new Error("no response for " + name);
  console.log(hit.name + ": " + JSON.stringify(hit.obj));
  socket.close();
}

main().then(function () { process.exit(0); }).catch(function (e) {
  console.error("PROBE FAILED:", e.message);
  process.exit(1);
});
