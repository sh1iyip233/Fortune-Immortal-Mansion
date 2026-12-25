"use strict";
/*
 * Local chat (IM) server.
 *
 * The game's chat UI talks to an IM WebSocket endpoint (ChatBaseUrl) using a
 * NetMsg protobuf envelope (msgId / msgData / reqId). This module speaks that
 * protocol locally so world / guild channels work with real connected players:
 *   connect (authorization token) -> LoginResultPush -> InitPush
 *   ConfigReq / JoinChannelReq / HistoryMsgIdReq / HistoryMsgReq
 *   SendMessageReq -> SendMessageRet + NewMessagePush broadcast
 *   WSPingReq -> WSPingRet, SetChannelReadMarkReq, UserInfoReq, TextCheckReq ...
 * Messages are persisted in data/chat.json (capped per channel).
 */

const fs = require("fs");
const path = require("path");
const paths = require("./paths");
const crypto = require("crypto");
const store = require("./store");
const imProto = require("./im_proto");

const CHAT_DATA_PATH = paths.CHAT_DATA_PATH;
const MAX_CHANNEL_MESSAGES = 200;
const DEFAULT_WORLD_TYPE = 1;       // IMChannelType.WorldChat
const ALLIANCE_TYPE = 2;            // IMChannelType.AllianceChat
const GROUP_JOIN_TYPE = 3;          // IMChannelType.ManuallyJoinGroupChat

const chatTokens = new Map();       // token -> { userId, roleId, serverId, appId }
const sessions = new Set();         // active chat socket sessions

let storeState = null;
let saveTimer = null;

function loadStoreState() {
  if (storeState) return storeState;
  try {
    if (fs.existsSync(CHAT_DATA_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CHAT_DATA_PATH, "utf8"));
      storeState = {
        nextMessageId: Number(raw.nextMessageId) || 1,
        channels: raw.channels && typeof raw.channels === "object" ? raw.channels : {}
      };
    }
  } catch (e) {
    console.error("[chat] load failed:", e.message);
  }
  if (!storeState) storeState = { nextMessageId: 1, channels: {} };
  if (!storeState.channels || typeof storeState.channels !== "object") storeState.channels = {};
  return storeState;
}

function persistSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(function () {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(CHAT_DATA_PATH), { recursive: true });
      const tmp = CHAT_DATA_PATH + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(loadStoreState()), "utf8");
      fs.renameSync(tmp, CHAT_DATA_PATH);
    } catch (e) {
      console.error("[chat] persist failed:", e.message);
    }
  }, 400);
}

function persistNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try {
    fs.mkdirSync(path.dirname(CHAT_DATA_PATH), { recursive: true });
    const tmp = CHAT_DATA_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(loadStoreState()), "utf8");
    fs.renameSync(tmp, CHAT_DATA_PATH);
  } catch (e) {
    console.error("[chat] persist failed:", e.message);
  }
}

function num(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "object" && typeof v.toNumber === "function") {
    try { return v.toNumber(); } catch (e) { /* fallthrough */ }
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function str(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && typeof v.toString === "function") return v.toString();
  return String(v);
}

function worldChannelId(appId, serverId) {
  return "C" + Number(appId) + "_serverId_" + Number(serverId);
}
function allianceChannelId(appId, guildId) {
  return "C" + Number(appId) + "_guildId_" + String(guildId);
}
function channelKey(type, id) {
  return Number(type) + ":" + String(id);
}

function registerChatToken(token, info) {
  if (!token) return;
  chatTokens.set(String(token), {
    userId: Number(info.userId) || 0,
    roleId: Number(info.roleId) || 0,
    serverId: Number(info.serverId) || 1,
    appId: Number(info.appId) || 1
  });
}

function saveKeyFor(info) {
  return "u_" + info.userId + "_s_" + info.serverId;
}

function buildUserInfo(sess) {
  const st = store.peekSave(sess.saveKey) || {};
  const p = st.player || {};
  const guild = st.guild || null;
  const guildId = guild ? (guild.id || guild.guildId || 0) : 0;
  return {
    userId: Number(sess.roleId),
    userName: p.name || ("道友" + sess.roleId),
    serverId: Number(sess.serverId),
    language: "zh",
    level: Number(p.level) || 1,
    allianceId: guildId ? String(guildId) : "",
    allianceName: guild ? String(guild.name || "") : "",
    allianceRank: guild ? 1 : 0,
    headPic: "",
    lastOnline: Date.now(),
    position: "",
    VipLevel: 0
  };
}

function buildServerUserInfo(sess) {
  return {
    userId: Number(sess.roleId),
    userTitle: { expireToTime: 0, itemList: [] },
    userStatus: 0
  };
}

function buildSenderInfo(sess) {
  return {
    userId: Number(sess.roleId),
    userInfo: sess.userInfo,
    serverUserInfo: sess.serverUserInfo
  };
}

function getChannelMessages(channelId) {
  const st = loadStoreState();
  if (!st.channels[String(channelId)]) st.channels[String(channelId)] = [];
  return st.channels[String(channelId)];
}

function makeMessageRecord(sess, channelType, channelId, content, opts) {
  const o = opts || {};
  const st = loadStoreState();
  const messageId = st.nextMessageId++;
  const now = Date.now();
  const rec = {
    messageId: messageId,
    channelType: Number(channelType) || DEFAULT_WORLD_TYPE,
    channelId: String(channelId || ""),
    content: String(content === undefined || content === null ? "" : content),
    type: Number(o.type) > 0 ? Number(o.type) : (Number(o.gameType) ? 6 : 1),
    sendLocalTime: Number(o.sendLocalTime) || now,
    senderUserId: Number(sess.roleId),
    gameType: Number(o.gameType) || 0,
    serverId: Number(sess.serverId),
    receiverId: Number(o.receiverId) || 0,
    anchorType: Number(o.anchorType) || 0,
    extra: o.extra ? Buffer.from(o.extra).toString("base64") : "",
    serverTime: now,
    messageIndex: 0,
    senderName: (sess.userInfo && sess.userInfo.userName) || "",
    senderGuildId: (sess.userInfo && sess.userInfo.allianceId) || "",
    senderGuildName: (sess.userInfo && sess.userInfo.allianceName) || ""
  };
  const list = getChannelMessages(rec.channelId);
  rec.messageIndex = list.length;
  list.push(rec);
  if (list.length > MAX_CHANNEL_MESSAGES) list.splice(0, list.length - MAX_CHANNEL_MESSAGES);
  persistSoon();
  return rec;
}

function recordCommonPart(rec) {
  const cp = {
    channelType: Number(rec.channelType) || 1,
    channelId: rec.channelId,
    content: rec.content,
    type: Number(rec.type) > 0 ? Number(rec.type) : (Number(rec.gameType) ? 6 : 1),
    sendLocalTime: Number(rec.sendLocalTime) || Number(rec.serverTime) || Date.now(),
    senderUserId: Number(rec.senderUserId),
    gameType: Number(rec.gameType) || 0,
    serverId: Number(rec.serverId) || 1,
    receiverId: Number(rec.receiverId) || 0,
    anchorType: Number(rec.anchorType) || 0
  };
  if (rec.extra) cp.extra = Buffer.from(rec.extra, "base64");
  return cp;
}

function recordServerPart(rec) {
  return {
    messageId: Number(rec.messageId),
    serverTime: Number(rec.serverTime) || Date.now(),
    messageIndex: Number(rec.messageIndex) || 0
  };
}

function senderInfoFromRecord(rec) {
  return {
    userId: Number(rec.senderUserId),
    userInfo: {
      userId: Number(rec.senderUserId),
      userName: rec.senderName || ("道友" + rec.senderUserId),
      serverId: Number(rec.serverId) || 1,
      language: "zh",
      level: 1,
      allianceId: rec.senderGuildId || "",
      allianceName: rec.senderGuildName || "",
      allianceRank: rec.senderGuildId ? 1 : 0,
      headPic: "",
      lastOnline: 0,
      position: "",
      VipLevel: 0
    },
    serverUserInfo: {
      userId: Number(rec.senderUserId),
      userTitle: { expireToTime: 0, itemList: [] },
      userStatus: 0
    }
  };
}

function sendNet(socket, msgId, data, reqId) {
  if (!socket || socket.readyState !== 1) return;
  // NetMsg push frames must carry reqId=-1 (GlobalConst.PushMsgReqId); the
  // client treats reqId 0 as a request id and drops unmatched callbacks.
  if (/Push$/.test(msgId) && (!reqId || reqId > 0)) reqId = -1;
  let buf;
  try {
    buf = imProto.encodeNet(msgId, data || {}, reqId === undefined || reqId === null ? 0 : reqId);
  } catch (e) {
    console.log("[chat] encode failed " + msgId + ": " + e.message);
    return;
  }
  try {
    socket.send(buf, { binary: true });
  } catch (e) {
    console.log("[chat] send failed " + msgId + ": " + e.message);
  }
}

function sessionJoinedChannel(sess, channelType, channelId) {
  return sess.joined.has(channelKey(channelType, channelId));
}

function privateChannelRoles(channelId) {
  const m = /^P\d+_(\d+)_(\d+)$/.exec(String(channelId || ""));
  if (!m) return [];
  return [Number(m[1]), Number(m[2])];
}

function broadcastMessage(senderSess, senderSocket, rec) {
  const push = {
    messageInfo: {
      commonPart: recordCommonPart(rec),
      serverPart: recordServerPart(rec)
    },
    senderInfo: senderSess ? buildSenderInfo(senderSess) : senderInfoFromRecord(rec)
  };
  const privRoles = Number(rec.channelType) === -1 ? privateChannelRoles(rec.channelId) : [];
  sessions.forEach(function (other) {
    if (!other || other.socket === senderSocket) return;
    const isPrivTarget = privRoles.length > 0 && privRoles.indexOf(Number(other.roleId)) >= 0;
    if (!isPrivTarget && !sessionJoinedChannel(other, rec.channelType, rec.channelId)) return;
    sendNet(other.socket, "NewMessagePush", push, -1);
  });
}

// Called from the game-server handler CSSendChatMessageReq so server-side
// game channel messages also reach chat clients.
function publishGameMessage(ctx, body, commonPart) {
  const cp = commonPart || {};
  const session = ctx && ctx.session;
  let roleId = Number(cp.senderUserId) || Number(session && session.roleId) || 0;
  if (!roleId) return null;
  const serverId = Number(cp.serverId) || Number(session && session.serverId) || 1;
  let chatSess = null;
  sessions.forEach(function (s) { if (s.roleId === roleId && s.serverId === serverId) chatSess = s; });
  const pseudo = chatSess || {
    roleId: roleId,
    userId: Number(session && session.userId) || 0,
    serverId: serverId,
    appId: 1,
    saveKey: "u_" + (Number(session && session.userId) || 0) + "_s_" + serverId,
    userInfo: null,
    serverUserInfo: null
  };
  if (!pseudo.userInfo) pseudo.userInfo = buildUserInfo(pseudo);
  if (!pseudo.serverUserInfo) pseudo.serverUserInfo = buildServerUserInfo(pseudo);
  const channelType = Number(cp.channelType) || DEFAULT_WORLD_TYPE;
  const channelId = String(cp.channelId || (channelType === DEFAULT_WORLD_TYPE ? worldChannelId(1, serverId) : ""));
  if (!channelId) return null;
  const rec = makeMessageRecord(pseudo, channelType, channelId, cp.content, {
    type: cp.type,
    sendLocalTime: cp.sendLocalTime,
    gameType: cp.gameType,
    receiverId: cp.receiverId,
    anchorType: cp.anchorType,
    extra: cp.extra
  });
  broadcastMessage(pseudo, chatSess ? chatSess.socket : null, rec);
  return rec;
}

function handleConnection(socket, request) {
  let urlObj;
  try {
    urlObj = new URL(request && request.url ? request.url : "/chat", "http://localhost");
  } catch (e) {
    try { socket.close(1008, "bad url"); } catch (e2) {}
    return;
  }
  const q = urlObj.searchParams;
  // The client passes the login ChatToken as `Authorization=...` (capital A);
  // URLSearchParams lookups are case-sensitive, so accept any casing/alias.
  let token = "";
  q.forEach(function (value, key) {
    if (!token && /^(authorization|token)$/i.test(key)) token = value;
  });
  const info = chatTokens.get(String(token));
  const roleId = Number(q.get("roleId")) || 0;
  const appId = Number(q.get("appId")) || 1;
  if (!info || !roleId || Number(info.roleId) !== roleId) {
    console.log("[chat] unauthorized connection roleId=" + roleId + " token=" + (token ? "***" : "empty"));
    try { socket.close(4001, "unauthorized"); } catch (e) {}
    return;
  }
  const serverId = Number(q.get("serverId")) || info.serverId || 1;
  const sess = {
    socket: socket,
    token: token,
    userId: info.userId,
    roleId: roleId,
    serverId: serverId,
    appId: appId,
    saveKey: saveKeyFor({ userId: info.userId, serverId: serverId }),
    joined: new Set(),
    userInfo: null,
    serverUserInfo: null,
    connSid: crypto.randomBytes(8).toString("hex")
  };
  sess.userInfo = buildUserInfo(sess);
  sess.serverUserInfo = buildServerUserInfo(sess);
  sessions.add(sess);

  const worldId = worldChannelId(appId, serverId);
  const guildId = sess.userInfo.allianceId;
  const guildCh = guildId ? allianceChannelId(appId, guildId) : "";
  const announceCh = guildCh ? guildCh + "_announce" : "";
  sess.joined.add(channelKey(DEFAULT_WORLD_TYPE, worldId));
  if (guildCh) sess.joined.add(channelKey(ALLIANCE_TYPE, guildCh));
  if (announceCh) sess.joined.add(channelKey(GROUP_JOIN_TYPE, announceCh));

  // LoginResultPush
  sendNet(socket, "LoginResultPush", {
    result: { success: true, opCode: 0, extraMsg: "" },
    appId: appId,
    uid: roleId,
    clientId: "local-" + roleId,
    connSid: sess.connSid
  }, -1);

  // InitPush: world channel (+ guild channels when in a guild)
  const channelList = [{ channelType: DEFAULT_WORLD_TYPE, channelId: worldId }];
  const channelDataList = [{
    channelBase: { channelType: DEFAULT_WORLD_TYPE, channelId: worldId },
    name: "世界",
    pic: "",
    slogan: ""
  }];
  if (guildCh) {
    channelList.push({ channelType: ALLIANCE_TYPE, channelId: guildCh });
    channelList.push({ channelType: GROUP_JOIN_TYPE, channelId: announceCh });
    channelDataList.push({
      channelBase: { channelType: ALLIANCE_TYPE, channelId: guildCh },
      name: sess.userInfo.allianceName || "仙门",
      pic: "",
      slogan: ""
    });
    channelDataList.push({
      channelBase: { channelType: GROUP_JOIN_TYPE, channelId: announceCh },
      name: (sess.userInfo.allianceName || "仙门") + "·公告",
      pic: "",
      slogan: "",
      group: { owner: 0, status: 0, admins: [], nicknames: {}, allowMemberInvite: false }
    });
  }
  const channelConfigList = [
    { channelType: DEFAULT_WORLD_TYPE, joinByType: false, exclusiveGroup: 0, maxUserNum: 10000, name: "世界", imageName: "", userSelectGroup: 0, selectName: "" },
    { channelType: ALLIANCE_TYPE, joinByType: false, exclusiveGroup: 0, maxUserNum: 10000, name: "仙门", imageName: "", userSelectGroup: 0, selectName: "" },
    { channelType: GROUP_JOIN_TYPE, joinByType: true, exclusiveGroup: 0, maxUserNum: 10000, name: "仙门", imageName: "", userSelectGroup: 0, selectName: "" }
  ];
  const userMap = {};
  const sendUserMap = {};
  userMap[String(roleId)] = sess.userInfo;
  sendUserMap[String(roleId)] = buildSenderInfo(sess);
  sendNet(socket, "InitPush", {
    channelList: channelList,
    channelConfigList: channelConfigList,
    userMap: userMap,
    channelDataList: channelDataList,
    sendUserMap: sendUserMap,
    selfServerUser: sess.serverUserInfo,
    channelSettingMap: {}
  }, -1);

  console.log("[chat] connected roleId=" + roleId + " server=" + serverId + " world=" + worldId);

  socket.on("message", function (raw) {
    let decoded;
    try {
      decoded = imProto.decodeNet(Buffer.isBuffer(raw) ? raw : Buffer.from(raw));
    } catch (e) {
      console.log("[chat] decode failed: " + e.message);
      return;
    }
    if (!decoded.msgId) return;
    handleRequest(sess, decoded);
  });

  socket.on("close", function () {
    sessions.delete(sess);
    console.log("[chat] disconnected roleId=" + roleId);
  });
  socket.on("error", function () {
    sessions.delete(sess);
  });
}

function handleRequest(sess, req) {
  const socket = sess.socket;
  const msgId = req.msgId;
  const data = req.data || {};
  const reqId = req.reqId || 0;
  const ok = { success: true, opCode: 0, extraMsg: "" };

  if (msgId === "WSPingReq") {
    return sendNet(socket, "WSPingRet", {
      appId: num(data.appId) || sess.appId,
      userId: num(data.userId) || sess.roleId,
      pongTime: num(data.pingTime) || Date.now()
    }, reqId);
  }

  if (msgId === "ConfigReq") {
    return sendNet(socket, "ConfigRet", {
      result: ok,
      config: JSON.stringify({ globalConfig: { chatLimit: {} } })
    }, reqId);
  }

  if (msgId === "JoinChannelReq") {
    const list = Array.isArray(data.joinReqList) ? data.joinReqList : [];
    const results = [];
    list.forEach(function (item) {
      const ctype = num(item.channelType);
      const cid = str(item.channelId);
      if (!cid) return;
      sess.joined.add(channelKey(ctype, cid));
      results.push({ result: ok, channelType: ctype, channelId: cid });
    });
    return sendNet(socket, "JoinChannelRet", { joinResultList: results, exitList: [] }, reqId);
  }

  if (msgId === "ExitChannelReq") {
    const list = Array.isArray(data.channelList) ? data.channelList : [];
    const results = [];
    list.forEach(function (item) {
      const ctype = num(item.channelType);
      const cid = str(item.channelId);
      sess.joined.delete(channelKey(ctype, cid));
      results.push({ result: ok, channelType: ctype, channelId: cid });
    });
    return sendNet(socket, "ExitChannelRet", { channelList: results }, reqId);
  }

  if (msgId === "HistoryMsgIdReq") {
    const map = data.channelMsgIdMap || {};
    const channelMsgList = Object.keys(map).map(function (cid) {
      const list = getChannelMessages(cid);
      const max = Math.max(0, num(map[cid]) || 0);
      const ids = list.filter(function (m) { return num(m.messageId) > max || max === 0; })
        .slice(-50).map(function (m) { return Number(m.messageId); });
      return {
        result: ok,
        channelId: String(cid),
        msgIdList: ids,
        readMark: ids.length ? ids[ids.length - 1] : 0
      };
    });
    return sendNet(socket, "HistoryMsgIdRet", { channelMsgList: channelMsgList }, reqId);
  }

  if (msgId === "HistoryMsgReq") {
    const wanted = (Array.isArray(data.msgIdList) ? data.msgIdList : []).map(num);
    const wantedSet = new Set(wanted);
    const st = loadStoreState();
    const found = [];
    Object.keys(st.channels).forEach(function (cid) {
      (st.channels[cid] || []).forEach(function (m) {
        if (wantedSet.has(Number(m.messageId))) found.push(m);
      });
    });
    found.sort(function (a, b) { return Number(a.messageId) - Number(b.messageId); });
    const msgList = found.map(function (m) {
      return { commonPart: recordCommonPart(m), serverPart: recordServerPart(m) };
    });
    const userMap = {};
    const sendUserMap = {};
    found.forEach(function (m) {
      const info = senderInfoFromRecord(m);
      userMap[String(info.userId)] = info.userInfo;
      sendUserMap[String(info.userId)] = info;
    });
    return sendNet(socket, "HistoryMsgRet", {
      result: ok,
      msgList: msgList,
      userMap: userMap,
      sendUserMap: sendUserMap
    }, reqId);
  }

  if (msgId === "HistoryCacheMsgIdReq") {
    const params = Array.isArray(data.channelParamsList) ? data.channelParamsList : [];
    return sendNet(socket, "HistoryCacheMsgIdRet", {
      result: ok,
      channelMsgIdInfoList: params.map(function (p) {
        return { channelId: str(p.channelId), msgIdList: [], readMark: 0 };
      })
    }, reqId);
  }

  if (msgId === "HistoryCacheMsgReq") {
    return sendNet(socket, "HistoryCacheMsgRet", { result: ok, channelMsgList: [], sendUserList: [] }, reqId);
  }

  if (msgId === "SendMessageReq") {
    const cp = data.commonPart || {};
    const channelType = num(cp.channelType) || DEFAULT_WORLD_TYPE;
    let channelId = str(cp.channelId);
    if (!channelId && channelType === DEFAULT_WORLD_TYPE) {
      channelId = worldChannelId(sess.appId, sess.serverId);
    }
    const content = str(cp.content);
    if (!channelId || content.length === 0 || content.length > 2000) {
      return sendNet(socket, "SendMessageRet", { result: { success: false, opCode: 1, extraMsg: "invalid message" } }, reqId);
    }
    sess.joined.add(channelKey(channelType, channelId));
    const rec = makeMessageRecord(sess, channelType, channelId, content, cp);
    sendNet(socket, "SendMessageRet", {
      result: ok,
      serverPart: recordServerPart(rec),
      cdConfigVersion: 0
    }, reqId);
    broadcastMessage(sess, socket, rec);
    return;
  }

  if (msgId === "BatchSendMessageReq") {
    const channelType = num(data.channelType);
    const content = str(data.content);
    const receivers = Array.isArray(data.receiveList) ? data.receiveList : [];
    const serverParts = [];
    const successList = [];
    receivers.forEach(function (r) {
      const cid = str(r.channelId);
      if (!cid) return;
      const rec = makeMessageRecord(sess, channelType, cid, content, {
        type: data.type,
        sendLocalTime: data.sendLocalTime,
        gameType: data.gameType,
        receiverId: num(r.receiverId)
      });
      const sp = recordServerPart(rec);
      serverParts.push(sp);
      successList.push(Number(r.receiverId) || 0);
      broadcastMessage(sess, socket, rec);
    });
    return sendNet(socket, "BatchSendMessageRet", {
      result: ok,
      successList: successList,
      serverPart: serverParts
    }, reqId);
  }

  if (msgId === "SetChannelReadMarkReq") {
    return sendNet(socket, "SetChannelReadMarkRet", {}, reqId);
  }
  if (msgId === "SetChannelReadableStartReq") {
    return sendNet(socket, "SetChannelReadableStartRet", { result: ok }, reqId);
  }
  if (msgId === "TextCheckReq") {
    return sendNet(socket, "TextCheckRet", { result: ok, isSpam: false }, reqId);
  }
  if (msgId === "UserInfoReq") {
    const ids = (Array.isArray(data.userIdList) ? data.userIdList : []).map(num);
    const resultList = ids.map(function (uid) {
      if (uid === sess.roleId) {
        return { result: ok, userId: uid, userInfo: sess.userInfo, serverUserInfo: sess.serverUserInfo };
      }
      let found = null;
      sessions.forEach(function (s) { if (s.roleId === uid) found = s; });
      if (found) {
        return { result: ok, userId: uid, userInfo: found.userInfo, serverUserInfo: found.serverUserInfo };
      }
      // Search persisted chat records for a sender snapshot.
      const st = loadStoreState();
      let snap = null;
      Object.keys(st.channels).some(function (cid) {
        return (st.channels[cid] || []).some(function (m) {
          if (num(m.senderUserId) === uid) { snap = senderInfoFromRecord(m); return true; }
          return false;
        });
      });
      if (snap) {
        return { result: ok, userId: uid, userInfo: snap.userInfo, serverUserInfo: snap.serverUserInfo };
      }
      return {
        result: { success: false, opCode: 404, extraMsg: "user not found" },
        userId: uid,
        userInfo: { userId: uid, userName: "道友" + uid, serverId: 1 },
        serverUserInfo: { userId: uid, userTitle: { expireToTime: 0, itemList: [] }, userStatus: 0 }
      };
    });
    return sendNet(socket, "UserInfoRet", { resultList: resultList }, reqId);
  }
  if (msgId === "UserChannelSettingReq") {
    return sendNet(socket, "UserChannelSettingRet", { result: ok, channelBase: data.channelBase || {} }, reqId);
  }
  if (msgId === "EmojiConfigReq") {
    return sendNet(socket, "EmojiConfigRet", { result: ok, emojiGroups: [] }, reqId);
  }
  if (msgId === "GetUserChatSettingsReq") {
    return sendNet(socket, "GetUserChatSettingsRet", { result: ok, settings: {} }, reqId);
  }
  if (msgId === "BatchGetUserChatSettingsReq") {
    return sendNet(socket, "BatchGetUserChatSettingsRet", { result: ok, itemList: [] }, reqId);
  }
  if (msgId === "UpdateUserInfoReq") {
    return sendNet(socket, "UpdateUserInfoRet", { result: ok }, reqId);
  }
  if (msgId === "GetAnchorMsgIdReq") {
    return sendNet(socket, "GetAnchorMsgIdRet", { result: ok, typeGroupMap: {} }, reqId);
  }
  if (msgId === "CheckLastChatTimeReq") {
    return sendNet(socket, "CheckLastChatTimeRet", { result: ok, canChat: true }, reqId);
  }
  if (msgId === "DeleteMsgReq") {
    return sendNet(socket, "DeleteMsgRet", { result: ok }, reqId);
  }

  // Generic fallback: if a matching Ret type exists, reply with a success
  // result so the client promise settles instead of hanging.
  const P = imProto.pb();
  const retName = msgId.endsWith("Req") ? msgId.slice(0, -3) + "Ret" : null;
  if (retName && P[retName]) {
    let retData = {};
    try {
      const inst = P[retName].create();
      if (Object.prototype.hasOwnProperty.call(inst, "result") || retName.indexOf("Ret") >= 0) retData.result = ok;
    } catch (e) { retData = {}; }
    return sendNet(socket, retName, retData, reqId);
  }
  console.log("[chat] unhandled request " + msgId);
}

function stats() {
  const st = loadStoreState();
  return {
    sessions: sessions.size,
    nextMessageId: st.nextMessageId,
    channels: Object.keys(st.channels).reduce(function (a, k) { return a + st.channels[k].length; }, 0)
  };
}

module.exports = {
  registerChatToken: registerChatToken,
  handleConnection: handleConnection,
  publishGameMessage: publishGameMessage,
  worldChannelId: worldChannelId,
  allianceChannelId: allianceChannelId,
  stats: stats,
  persistNow: persistNow,
  CHAT_DATA_PATH: CHAT_DATA_PATH
};
