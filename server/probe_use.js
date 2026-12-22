"use strict";
/* Reproduction: login -> mail claim -> building fairy change, no delays. */
const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");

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

const ws = new WebSocket("ws://127.0.0.1:5300/ws");
ws.binaryType = "arraybuffer";
let seq = 1;
function send(name, obj) {
  const id = proto.idByName(name);
  const payload = proto.encodeMessage(name, obj || {});
  const cs = seq++;
  ws.send(encodeClientFrame(id, cs, payload), { binary: true });
  console.log("sent", name, "cs", cs);
  return cs;
}
ws.on("open", function () {
  send("CSLogin", { ServerId: 1, UserId: 1, RoleId: 1, ClientTS: Date.now() });
  setTimeout(function () {
    send("CSMail2TakeAttachReq", { IsOneKey: true, Mail2Type: 0 });
    send("CSBuildingChangeFairyV2", { Id: 1001, NewFairyId: 81000 });
  }, 800);
});
ws.on("message", function (data) {
  const b = Buffer.from(data);
  const id = (b[0] << 8) | b[1];
  const cs = ((b[2] << 24) | (b[3] << 16) | (b[4] << 8) | b[5]) >>> 0;
  console.log("raw", b.length + "B", proto.nameById(id) + "#" + cs);
});
ws.on("error", function (e) { console.log("ERR", e.message); });
ws.on("close", function (c) { console.log("closed", c); });
setTimeout(function () { console.log("state", ws.readyState); ws.close(); process.exit(0); }, 5000);
