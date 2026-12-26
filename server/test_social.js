"use strict";
/*
 * Social / couple (道侣) regression test:
 * registers two accounts, verifies invite -> agree -> gift -> title -> fairy boat
 * -> mutual aid -> divorce across both saves.
 *
 * Usage: node test_social.js   (server must be running on 127.0.0.1:5300)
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
  return { msgId, cSerialId, sSerialId, name: proto.nameById(msgId), body };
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

class Client {
  constructor(label) {
    this.label = label;
    this.received = [];
    this.waiters = [];
    this.serial = 0;
    this.sendMarks = new Map();
  }
  async registerAndLogin(namePrefix) {
    const username = namePrefix + "_" + Date.now().toString(36) + Math.floor(Math.random() * 1000);
    const password = "test1234";
    const reg = await api("/api/auth/register", { method: "POST", body: { username, password, nickname: namePrefix } });
    assert(reg.status === 200 && reg.data.ok && reg.data.token, "register failed " + this.label);
    this.token = reg.data.token;
    this.userId = Number(reg.data.userId);
    this.socket = await new Promise(function (resolve, reject) {
      const s = new WebSocket(URL);
      const timer = setTimeout(function () { reject(new Error("connect timeout")); }, 5000);
      s.on("open", function () { clearTimeout(timer); resolve(s); });
      s.on("error", function (e) { clearTimeout(timer); reject(e); });
    });
    const self = this;
    this.socket.on("message", function (data) {
      const f = decodeServerFrame(data);
      f.obj = null;
      try { f.obj = proto.decodeMessage(f.name, f.body); } catch (e) { f.decodeError = e.message; }
      self.received.push(f);
      const pending = self.waiters;
      self.waiters = [];
      pending.forEach(function (w) { w(); });
    });
    await this.call("CSServerListLS", { UserId: this.userId, UserName: username, Token: this.token, ClientTS: Date.now() }, "SCServerListResp");
    const cid = this.send("CSLogin", { ServerId: 1, UserId: this.userId, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows" });
    const resp = await this.waitFor(function (f) { return f.cSerialId === cid && f.name === "SCLoginResp"; }, 8000, "SCLoginResp");
    await this.waitFor(function (f) { return f.cSerialId === 0 && f.name === "SCLoginComplete"; }, 8000, "SCLoginComplete");
    this.roleId = Number(resp.obj.RoleId);
    this.name = (resp.obj.Role && resp.obj.Role.Name) || namePrefix;
    return this.roleId;
  }
  send(name, obj) {
    const id = proto.idByName(name);
    if (id === null || id === undefined) throw new Error("unknown req " + name);
    this.serial += 1;
    const cid = this.serial;
    this.sendMarks.set(cid, this.received.length);
    this.socket.send(encodeClientFrame(id, cid, proto.encodeMessage(name, obj || {})), { binary: true });
    return cid;
  }
  waitFor(predicate, timeoutMs, label) {
    const self = this;
    return new Promise(function (resolve, reject) {
      const start = Date.now();
      function check() {
        const hit = self.received.find(predicate);
        if (hit) return resolve(hit);
        if (Date.now() - start > (timeoutMs || 5000)) {
          return reject(new Error(self.label + " timeout waiting for " + (label || "frame")));
        }
        self.waiters.push(check);
        setTimeout(check, 40);
      }
      check();
    });
  }
  async call(reqName, body, respName, timeoutMs) {
    const cid = this.send(reqName, body || {});
    const frame = await this.waitFor(function (f) { return f.cSerialId === cid && f.name === respName; }, timeoutMs || 5000, respName);
    if (frame.decodeError) throw new Error(respName + " decode error: " + frame.decodeError);
    frame.cid = cid;
    return frame;
  }
  async pushed(cid, name, timeoutMs) {
    const self = this;
    const mark = this.sendMarks.has(cid) ? this.sendMarks.get(cid) : 0;
    return this.waitFor(function (f) {
      return self.received.indexOf(f) >= mark && f.cSerialId === 0 && f.name === name;
    }, timeoutMs || 5000, name);
  }
  close() { try { this.socket.close(); } catch (e) {} }
}

async function main() {
  const a = new Client("A");
  const b = new Client("B");
  const roleA = await a.registerAndLogin("coupleA");
  const roleB = await b.registerAndLogin("coupleB");
  log("logged in A=" + roleA + " (" + a.name + "), B=" + roleB + " (" + b.name + ")");

  // 1) Fresh query.
  const q0 = await a.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert(!q0.obj.CoupleRoleSimple || !q0.obj.CoupleRoleSimple.RoleId, "fresh account already partnered");
  assert((q0.obj.InviteList || []).length === 0 && (q0.obj.IntivedList || []).length === 0, "fresh invite lists not empty");

  // 2) A invites B.
  await a.call("CSInviteToBeCoupleReq", { RoleId: roleB, Content: "与君结缘" }, "SCInviteToBeCoupleResp");
  const qb = await b.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert((qb.obj.IntivedList || []).some(function (r) { return Number(r.roleSimple.RoleId) === roleA; }), "B did not receive invite");
  const qa = await a.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert((qa.obj.InviteList || []).some(function (r) { return Number(r.roleSimple.RoleId) === roleB; }), "A outgoing invite missing");
  log("invite ok");

  // 3) B agrees.
  const agr = await b.call("CSAgreeToBeCoupleReq", { RoleId: roleA }, "SCAgreeToBeCoupleResp");
  const agrInfo = await b.pushed(agr.cid, "SCQueryCoupleInfoResp");
  assert(agrInfo && agrInfo.obj.CoupleRoleSimple && Number(agrInfo.obj.CoupleRoleSimple.RoleId) === roleA, "B couple info missing A");
  const qa2 = await a.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert(qa2.obj.CoupleRoleSimple && Number(qa2.obj.CoupleRoleSimple.RoleId) === roleB, "A couple info missing B");
  assert(Number(qa2.obj.StartTimeMs) > 0, "couple start time not set");
  log("agree ok (A<->B partnered)");

  // 4) A sends gift (item 1 x 1) -> progress increases on both.
  const before = await a.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  const gift = await a.call("CSSendGiftToCoupleReq", { Items: { "1": 1 } }, "SCSendGiftToCoupleResp");
  assert(Number(gift.obj.AddProgress) > 0 && Number(gift.obj.Progress) > Number(before.obj.Progress || 0), "gift progress not added");
  const qb2 = await b.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert(Number(qb2.obj.Progress) === Number(gift.obj.Progress), "partner progress not synced");
  assert((qb2.obj.GiftRecords || []).length >= 1, "gift record missing");
  log("send gift ok (progress=" + gift.obj.Progress + ")");

  // 5) Title achievement 1000 (married).
  const title = await a.call("CSChooseCoupleTitleReq", { RewardId: 1000, GroupId: 1 }, "SCChooseCoupleTitleResp");
  assert((title.obj.Items || []).length >= 1, "title reward 1000 not granted");
  const titleAgain = await a.call("CSChooseCoupleTitleReq", { RewardId: 1000, GroupId: 1 }, "SCChooseCoupleTitleResp");
  assert((titleAgain.obj.Items || []).length === 0, "title reward granted twice");
  log("couple title ok (reward=590001)");

  // 6) Fairy boat start + join.
  const boatStart = await a.call("CSStartCoupleFairyBoatReq", {}, "SCStartCoupleFairyBoatResp");
  assert(boatStart.obj !== undefined, "fairy boat start failed");
  const join = await b.call("CSJoinCoupleFairyBoatReq", { CoupleRoleId: roleA }, "SCJoinCoupleFairyBoatResp");
  assert(join.obj.Boat && Number(join.obj.Boat.EndTimeMs) > Date.now(), "couple fairy boat not visible to partner");
  assert(Number(join.obj.Boat.OwnerRoleId) === roleA, "fairy boat owner mismatch");
  const changed = await b.call("CSChangeCoupleFairyBoatReq", { CoupleRoleId: roleA }, "SCChangeCoupleFairyBoatResp");
  assert(changed.obj.Boat && Number(changed.obj.Boat.RefreshCount) >= 1, "fairy boat change failed");
  log("couple fairy boat ok");

  // 7) Mutual aid + help reduce time.
  const aid = await a.call("CSCoupleAddMutualAidReq", { AidType: 1, BuildingId: 3001, NodeId: 0 }, "SCCoupleAddMutualAidResp");
  const aidInfo = await a.pushed(aid.cid, "SCQueryCoupleInfoResp");
  assert(Number(aidInfo.obj.MutualAidCount) >= 1, "mutual aid count not incremented");
  const help = await a.call("CSHelpCoupleReduceTimeReq", {}, "SCHelpCoupleReduceTimeResp");
  const helpInfo = await a.pushed(help.cid, "SCQueryCoupleInfoResp");
  assert(helpInfo && helpInfo.obj !== undefined, "help reduce time failed");
  log("mutual aid ok");

  // 8) Divorce flow.
  await a.call("CSStartToDivorceReq", {}, "SCStartToDivorceResp");
  const qb3 = await b.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert(Number(qb3.obj.DivorceStatus) === 1, "divorce status not propagated to partner");
  const dAgree = await b.call("CSAgreeToDivorceReq", {}, "SCAgreeToDivorceResp");
  await b.pushed(dAgree.cid, "SCQueryCoupleInfoResp");
  const qa3 = await a.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert(!qa3.obj.CoupleRoleSimple || !Number(qa3.obj.CoupleRoleSimple.RoleId), "A still partnered after divorce");
  assert(Number(qa3.obj.DivorceCount) === 1, "A divorce count not incremented");
  const qb4 = await b.call("CSQueryCoupleInfoReq", {}, "SCQueryCoupleInfoResp");
  assert(Number(qb4.obj.DivorceCount) === 1, "B divorce count not incremented");
  log("divorce ok (both unpaired, divorceCount=1)");

  // 9) Social click-like across accounts.
  const like = await a.call("CSSocialClickLikeReq", { RoleId: roleB, ClickCount: 2, Type: 1 }, "SCSocialClickLikeInfoResp");
  assert(Number(like.obj.SuccessClickCount) === 2, "social click like not counted");
  const bLikes = await b.call("CSQueryNewSocialClickLikeReq", {}, "SCQueryNewSocialClickLikeResp");
  assert(Number(bLikes.obj.NewLikeCount) >= 2, "target new like count not synced");
  const detail = await b.call("CSQueryRoleSocialLikeResourceDetailReq", { RoleId: roleB, Type: 1 }, "SCQueryRoleSocialLikeResourceDetailResp");
  assert(Number(detail.obj.TotalCount) >= 2, "like resource detail total missing");
  const records = await b.call("CSQuerySocialClickLikeRecordsReq", { PageNum: 1, PageSize: 10 }, "SCQuerySocialClickLikeRecordsResp");
  assert((records.obj.Records || []).some(function (r) { return Number(r.RoleSimple.RoleId) === roleA; }), "like record from A missing");
  log("social click like ok");

  console.log("\nALL SOCIAL / COUPLE REGRESSION CHECKS PASSED");
  a.close();
  b.close();
  setTimeout(function () { process.exit(0); }, 150);
}

main().catch(function (e) {
  console.error("\nTEST FAILED: " + (e && e.stack || e));
  process.exit(1);
});
