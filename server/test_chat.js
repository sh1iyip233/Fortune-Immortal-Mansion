"use strict";
/*
 * Chat (IM) server regression test:
 *  - game login hands out ChatAppId / ChatBaseUrl / ChatToken
 *  - two accounts connect to the local IM websocket, finish LoginResultPush + InitPush
 *  - ConfigReq / JoinChannelReq / SendMessageReq / NewMessagePush / history / WSPing
 *  - CSSendChatMessageReq also broadcasts into the chat channel
 *  - bad chat token is rejected
 *
 * Usage: node test_chat.js   (server must be running on 127.0.0.1:5300)
 */

const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");
const imProto = require("./lib/im_proto");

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
function log(msg) { console.log("  [ok] " + msg); }
function num(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "object" && typeof v.toNumber === "function") return v.toNumber();
  return Number(v);
}

class Account {
  constructor(label) { this.label = label; this.received = []; this.waiters = []; this.serial = 0; }
  async registerAndLogin(prefix) {
    const username = prefix + "_" + Date.now().toString(36) + Math.floor(Math.random() * 1000);
    const reg = await api("/api/auth/register", { method: "POST", body: { username, password: "test1234", nickname: prefix } });
    assert(reg.status === 200 && reg.data.ok && reg.data.token, "register failed " + this.label);
    this.token = reg.data.token;
    this.userId = Number(reg.data.userId);
    this.gs = await new Promise(function (resolve, reject) {
      const s = new WebSocket(URL);
      const timer = setTimeout(function () { reject(new Error("game ws timeout")); }, 5000);
      s.on("open", function () { clearTimeout(timer); resolve(s); });
      s.on("error", function (e) { clearTimeout(timer); reject(e); });
    });
    const self = this;
    this.gs.on("message", function (data) {
      const f = decodeServerFrame(data);
      f.obj = null;
      try { f.obj = proto.decodeMessage(f.name, f.body); } catch (e) { f.decodeError = e.message; }
      self.received.push(f);
      const pending = self.waiters; self.waiters = [];
      pending.forEach(function (w) { w(); });
    });
    const sl = await this.gcall("CSServerListLS", { UserId: this.userId, UserName: username, Token: this.token, ClientTS: Date.now() }, "SCServerListResp");
    this.chatAppId = Number(sl.obj.ChatAppId);
    this.chatBaseUrl = String(sl.obj.ChatBaseUrl);
    const cid = this.gsend("CSLogin", { ServerId: 1, UserId: this.userId, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows" });
    const lr = await this.waitFor(this.received, function (f) { return f.cSerialId === cid && f.name === "SCLoginResp"; }, 8000, "SCLoginResp");
    await this.waitFor(this.received, function (f) { return f.cSerialId === cid && f.name === "SCLoginComplete"; }, 8000, "SCLoginComplete");
    this.roleId = Number(lr.obj.RoleId);
    this.chatToken = String(lr.obj.ChatToken);
    return this;
  }
  gsend(name, obj) {
    const id = proto.idByName(name);
    if (id === null || id === undefined) throw new Error("unknown req " + name);
    this.serial += 1;
    const cid = this.serial;
    this.gs.send(encodeClientFrame(id, cid, proto.encodeMessage(name, obj || {})), { binary: true });
    return cid;
  }
  waitFor(list, predicate, timeoutMs, label) {
    return new Promise(function (resolve, reject) {
      const start = Date.now();
      function check() {
        const hit = list.find(predicate);
        if (hit) return resolve(hit);
        if (Date.now() - start > (timeoutMs || 5000)) return reject(new Error("timeout waiting for " + label));
        setTimeout(check, 40);
      }
      check();
    });
  }
  async gcall(reqName, body, respName, timeoutMs) {
    const cid = this.gsend(reqName, body || {});
    const f = await this.waitFor(this.received, function (x) { return x.cSerialId === cid && x.name === respName; }, timeoutMs || 5000, respName);
    f.cid = cid;
    return f;
  }
  async connectChat(tokenOverride) {
    const url = this.chatBaseUrl + "/?appId=" + this.chatAppId + "&roleId=" + this.roleId + "&serverId=1&appVersion=4.6.3.0&sdkVersion=1&pf=web&requestId=1&signTime=0&sign=x&authorization=" + encodeURIComponent(tokenOverride || this.chatToken) + "&platform=web";
    this.chat = await new Promise(function (resolve, reject) {
      const s = new WebSocket(url);
      const timer = setTimeout(function () { reject(new Error("chat ws timeout")); }, 5000);
      s.on("open", function () { clearTimeout(timer); resolve(s); });
      s.on("error", function (e) { clearTimeout(timer); reject(e); });
    });
    this.chatReceived = [];
    this.chatWaiters = [];
    this.chatSerial = 0;
    this.chatClosed = null;
    const self = this;
    this.chat.on("message", function (raw) {
      const f = imProto.decodeNet(Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
      f.raw = raw;
      self.chatReceived.push(f);
      const pending = self.chatWaiters; self.chatWaiters = [];
      pending.forEach(function (w) { w(); });
    });
    this.chat.on("close", function (code) { self.chatClosed = code; });
    this.chat.on("error", function () {});
    return this;
  }
  chatSend(msgId, data) {
    this.chatSerial += 1;
    const reqId = this.chatSerial;
    this.chat.send(imProto.encodeNet(msgId, data || {}, reqId), { binary: true });
    return reqId;
  }
  chatWait(predicate, timeoutMs, label) {
    return this.waitFor(this.chatReceived, predicate, timeoutMs || 5000, label);
  }
  async chatCall(msgId, data, retName, timeoutMs) {
    const reqId = this.chatSend(msgId, data || {});
    const f = await this.chatWait(function (x) { return x.reqId === reqId && x.msgId === retName; }, timeoutMs || 5000, retName);
    return f;
  }
  close() { try { this.gs.close(); } catch (e) {} try { this.chat && this.chat.close(); } catch (e) {} }
}

async function main() {
  const A = await new Account("A").registerAndLogin("chatA");
  const B = await new Account("B").registerAndLogin("chatB");
  assert(A.chatAppId > 0, "ChatAppId not set");
  assert(A.chatBaseUrl.startsWith("ws://"), "ChatBaseUrl not set: " + A.chatBaseUrl);
  assert(A.chatToken.length > 0, "ChatToken not set");
  log("game login ok (ChatAppId=" + A.chatAppId + ", ChatBaseUrl=" + A.chatBaseUrl + ")");

  await A.connectChat();
  const loginPush = await A.chatWait(function (f) { return f.msgId === "LoginResultPush"; }, 5000, "LoginResultPush");
  assert(loginPush.data.result && loginPush.data.result.success === true, "LoginResultPush not success");
  const initPush = await A.chatWait(function (f) { return f.msgId === "InitPush"; }, 5000, "InitPush");
  const worldId = "C" + A.chatAppId + "_serverId_1";
  const worldData = (initPush.data.channelDataList || []).find(function (c) { return c.channelBase && c.channelBase.channelId === worldId; });
  assert(worldData && num(worldData.channelBase.channelType) === 1, "InitPush missing world channel " + worldId);
  log("chat handshake ok (LoginResultPush + InitPush, world=" + worldId + ")");

  const cfg = await A.chatCall("ConfigReq", {}, "ConfigRet");
  assert(cfg.data.result && cfg.data.result.success === true, "ConfigRet failed");
  const parsedCfg = JSON.parse(cfg.data.config);
  assert(parsedCfg && parsedCfg.globalConfig, "ConfigRet.config not valid JSON");
  const join = await A.chatCall("JoinChannelReq", { joinReqList: [{ channelType: 1, channelId: worldId }] }, "JoinChannelRet");
  assert((join.data.joinResultList || []).length === 1 && join.data.joinResultList[0].result.success === true, "JoinChannelRet failed");
  const ping = await A.chatCall("WSPingReq", { appId: A.chatAppId, userId: A.roleId, pingTime: Date.now() }, "WSPingRet");
  assert(num(ping.data.pongTime) > 0, "WSPingRet missing pongTime");
  const check = await A.chatCall("TextCheckReq", { text: "你好" }, "TextCheckRet");
  assert(check.data.result && check.data.result.success === true && check.data.isSpam === false, "TextCheckRet failed");
  log("config/join/ping/textcheck ok");

  // A sends a world message.
  const send1 = await A.chatCall("SendMessageReq", {
    commonPart: { channelType: 1, channelId: worldId, content: "道友你好，第一次世界聊天", type: 0, sendLocalTime: Date.now(), senderUserId: A.roleId, serverId: 1 }
  }, "SendMessageRet");
  assert(send1.data.result && send1.data.result.success === true, "SendMessageRet failed");
  const msgId1 = num(send1.data.serverPart && send1.data.serverPart.messageId);
  assert(msgId1 > 0, "SendMessageRet missing messageId");
  log("send message ok (messageId=" + msgId1 + ")");

  // B connects later and loads history.
  await B.connectChat();
  await B.chatWait(function (f) { return f.msgId === "InitPush"; }, 5000, "B InitPush");
  const bWorld = "C" + B.chatAppId + "_serverId_1";
  const hid = await B.chatCall("HistoryMsgIdReq", { channelMsgIdMap: { [bWorld]: 0 }, needReadMark: true }, "HistoryMsgIdRet");
  const hEntry = (hid.data.channelMsgList || []).find(function (x) { return x.channelId === bWorld; });
  assert(hEntry && (hEntry.msgIdList || []).map(num).indexOf(msgId1) >= 0, "history ids missing message " + msgId1);
  const hmsg = await B.chatCall("HistoryMsgReq", { msgIdList: [msgId1] }, "HistoryMsgRet");
  assert(hmsg.data.result && hmsg.data.result.success === true, "HistoryMsgRet failed");
  const got = (hmsg.data.msgList || []).find(function (m) { return num(m.serverPart.messageId) === msgId1; });
  assert(got && got.commonPart.content === "道友你好，第一次世界聊天", "history message content mismatch");
  assert(got.commonPart.senderUserId && num(got.commonPart.senderUserId) === A.roleId, "history senderUserId mismatch");
  assert(hmsg.data.sendUserMap && Object.keys(hmsg.data.sendUserMap).length >= 1, "HistoryMsgRet sendUserMap empty");
  log("history ok (B loaded A's message)");

  // B sends -> A receives NewMessagePush in realtime.
  const send2 = await B.chatCall("SendMessageReq", {
    commonPart: { channelType: 1, channelId: bWorld, content: "同赴仙途！", type: 0, sendLocalTime: Date.now(), senderUserId: B.roleId, serverId: 1 }
  }, "SendMessageRet");
  assert(send2.data.result.success === true, "B send failed");
  const push = await A.chatWait(function (f) { return f.msgId === "NewMessagePush" && f.data.messageInfo && f.data.messageInfo.commonPart && f.data.messageInfo.commonPart.content === "同赴仙途！"; }, 5000, "A NewMessagePush");
  assert(num(push.data.senderInfo.userId) === B.roleId, "NewMessagePush sender mismatch");
  assert(push.data.senderInfo.userInfo && push.data.senderInfo.userInfo.userName === "chatB", "NewMessagePush sender name mismatch: " + (push.data.senderInfo.userInfo && push.data.senderInfo.userInfo.userName));
  // Sender should not receive its own NewMessagePush echo.
  assert(!B.chatReceived.some(function (f) { return f.msgId === "NewMessagePush" && f.data.messageInfo && f.data.messageInfo.commonPart && f.data.messageInfo.commonPart.content === "同赴仙途！"; }), "sender received own echo");
  log("realtime broadcast ok (A received B's message, no self echo)");

  // Game-server chat request also lands in the IM channel.
  const gsend = await B.gcall("CSSendChatMessageReq", {
    MsgType: 0,
    CommonPart: { channelType: 1, channelId: bWorld, content: "游戏服公告：宗门大比开启", type: 0, sendLocalTime: Date.now(), senderUserId: B.roleId, serverId: 1 }
  }, "SCSendChatMessageResp");
  assert(Number(gsend.obj.ErrCode) === 0, "CSSendChatMessageReq failed");
  const push2 = await A.chatWait(function (f) { return f.msgId === "NewMessagePush" && f.data.messageInfo && f.data.messageInfo.commonPart && f.data.messageInfo.commonPart.content === "游戏服公告：宗门大比开启"; }, 5000, "game chat broadcast");
  assert(num(push2.data.senderInfo.userId) === B.roleId, "game chat broadcast sender mismatch");
  log("game-server chat bridge ok (CSSendChatMessageReq -> NewMessagePush)");

  // Bad token must be rejected.
  const bad = new Account("bad");
  bad.chatBaseUrl = A.chatBaseUrl;
  bad.chatAppId = A.chatAppId;
  bad.roleId = A.roleId;
  await bad.connectChat("deadbeef");
  await new Promise(function (r) { setTimeout(r, 400); });
  assert(bad.chatClosed !== null, "bad chat token was not closed");
  log("unauthorized chat token rejected (code=" + bad.chatClosed + ")");

  console.log("\nALL CHAT REGRESSION CHECKS PASSED");
  A.close(); B.close(); bad.close();
  setTimeout(function () { process.exit(0); }, 150);
}

main().catch(function (e) {
  console.error("\nTEST FAILED: " + (e && e.stack || e));
  process.exit(1);
});
