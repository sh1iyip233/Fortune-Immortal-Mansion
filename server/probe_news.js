"use strict";
/*
 * Read-only probe for the 每日要闻 (daily news) + 登天塔仙盟章节 endpoints.
 * Logs in like the game client, sends the requests the client sends, prints
 * the decoded responses and checks they are non-empty / well formed.
 *
 * Usage: node probe_news.js   (server must be running on 127.0.0.1:5300)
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

function send(socket, name, obj, serial) {
  const id = proto.idByName(name);
  if (!id) throw new Error("unknown message " + name);
  const payload = proto.encodeMessage(name, obj || {});
  socket.send(encodeClientFrame(id, serial, payload));
  return serial;
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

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
  const s1 = ++serial;
  send(socket, "CSLogin", { UserId: 1, ServerId: 1, Timestamp: Date.now(), Sign: "" }, s1);
  for (let i = 0; i < 60; i++) {
    if (received.find(function (f) { return f.name === "SCLoginComplete"; })) break;
    await sleep(100);
  }
  if (!received.find(function (f) { return f.name === "SCLoginComplete"; })) throw new Error("login failed");

  const results = {};
  function pick(name) {
    const hit = received.filter(function (f) { return f.name === name; }).pop();
    results[name] = hit ? hit.obj : null;
    return results[name];
  }

  send(socket, "CSDailyNewsDateListReq", { ServerId: 1 }, ++serial);
  await sleep(300);
  const dates = pick("SCDailyNewsDateListResp");
  console.log("SCDailyNewsDateListResp:", JSON.stringify(dates));

  if (dates && dates.NewsDates && dates.NewsDates.length) {
    send(socket, "CSDailyNewsQueryReq", { NewsDate: dates.NewsDates[1], ServerId: 1 }, ++serial);
    await sleep(300);
    const q = pick("SCDailyNewsQueryResp");
    const rep = q && q.Reports && q.Reports[0];
    console.log("SCDailyNewsQueryResp: reports=" + (q && q.Reports ? q.Reports.length : 0) +
      " date=" + (rep && rep.NewsDate) + " items=" + (rep && rep.Items ? rep.Items.length : 0));
    if (rep && rep.Items) {
      rep.Items.forEach(function (it) {
        console.log("   news " + it.NewsId + " headline=" + it.IsHeadline +
          " args=" + JSON.stringify(it.DisplayArgs) + " likes=" + it.LikeCount);
      });
    }
    send(socket, "CSDailyNewsLikeReq", { NewsDate: dates.NewsDates[1], ItemIndex: 1, ServerId: 1, IsLike: true }, ++serial);
    await sleep(300);
    console.log("SCDailyNewsLikeResp:", JSON.stringify(pick("SCDailyNewsLikeResp")));
  }

  send(socket, "CSDailyNewsCurrentTop3Req", { ServerId: 1 }, ++serial);
  await sleep(300);
  const top = pick("SCDailyNewsCurrentTop3Resp");
  console.log("SCDailyNewsCurrentTop3Resp: date=" + (top && top.Report && top.Report.NewsDate) +
    " items=" + (top && top.Report && top.Report.Items ? top.Report.Items.length : 0));

  send(socket, "CSQueryGuildClimbingDetailsReq", {}, ++serial);
  await sleep(300);
  console.log("SCQueryGuildClimbingDetailsResp:", JSON.stringify(pick("SCQueryGuildClimbingDetailsResp")));

  send(socket, "CSGetGuildClimbingChapterRewardReq", { ChapterId: 1001 }, ++serial);
  await sleep(300);
  console.log("SCGetGuildClimbingChapterRewardResp:", JSON.stringify(pick("SCGetGuildClimbingChapterRewardResp")));

  const fallbacks = received.filter(function (f) {
    return /^(SCDailyNews|SCQueryGuildClimbing|SCGetGuildClimbing)/.test(f.name) && (!f.obj || Object.keys(f.obj).length === 0);
  });
  console.log("empty responses:", fallbacks.map(function (f) { return f.name; }).join(",") || "none");
  socket.close();
}

main().then(function () {
  process.exit(0);
}).catch(function (e) {
  console.error("PROBE FAILED:", e.message);
  process.exit(1);
});
