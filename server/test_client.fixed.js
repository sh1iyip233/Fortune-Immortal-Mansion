"use strict";
/*
 * Protocol-level smoke test: acts like the game client, performs the login
 * handshake against the local server and checks the responses decode.
 *
 * Usage: node test_client.js   (server must be running on 127.0.0.1:5300)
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
  const sSerialId = (((buf[6] << 24) | (buf[7] << 16) | (buf[8] << 8) | buf[9]) >>> 0);
  const compress = buf[10];
  const body = Buffer.from(buf.subarray(11));
  framing.xorCoding(msgId + cSerialId, body);
  const name = proto.nameById(msgId);
  return { msgId, cSerialId, sSerialId, compress, name, body };
}

const received = [];
let waiters = [];

function onFrame(socket, data) {
  const f = decodeServerFrame(data);
  f.obj = null;
  if (f.name) {
    try {
      f.obj = proto.decodeMessage(f.name, f.body);
    } catch (e) {
      f.decodeError = e.message;
    }
  }
  received.push(f);
  if (process.env.TRACE_FRAMES) console.log("  recv " + f.name + "#" + f.cSerialId);
  const pending = waiters;
  waiters = [];
  for (const w of pending) w();
}

function waitFor(predicate, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const start = Date.now();
    const timer = setTimeout(function () {
      reject(new Error("timeout waiting for frame"));
    }, timeoutMs);
    function tick() {
      const hit = received.find(predicate);
      if (hit) {
        clearTimeout(timer);
        return resolve(hit);
      }
      if (Date.now() - start > timeoutMs) {
        clearTimeout(timer);
        return reject(new Error("timeout"));
      }
      waiters.push(tick);
    }
    tick();
  });
}

let cseq = 1;

// Latest item state the server pushed (SCItemListResp is the only item channel).
function lastItemList() {
  const lists = received.filter(function (f) { return f.name === "SCItemListResp" && f.obj; });
  const last = lists[lists.length - 1];
  return last ? (last.obj.ItemList || []) : [];
}

function itemCount(itemId) {
  const hit = lastItemList().find(function (it) { return Number(it.ItemId) === Number(itemId); });
  return hit ? Number(hit.Count) : 0;
}

function itemTotal(excludeId) {
  return lastItemList().reduce(function (sum, it) {
    return Number(it.ItemId) === Number(excludeId) ? sum : sum + Number(it.Count);
  }, 0);
}

// Army progress/delete are delivered inside SCNotifySceneMessages (the map
// dispatcher only reads them from the scene bundle).
function sceneMessages() {
  const out = [];
  received.forEach(function (f) {
    if (f.name === "SCNotifySceneMessages" && f.obj && Array.isArray(f.obj.messages)) {
      f.obj.messages.forEach(function (m) { out.push(m); });
    }
  });
  return out;
}

function findArmyProgress(armyId, workType) {
  const msgs = sceneMessages();
  for (let i = msgs.length - 1; i >= 0; i--) {
    const p = msgs[i].SCArmyProgressUpdate && msgs[i].SCArmyProgressUpdate.Progress;
    if (p && Number(p.Id) === Number(armyId) && Number(p.WorkType) === Number(workType)) return p;
  }
  return null;
}

function findArmyDelete(armyId) {
  return sceneMessages().some(function (m) {
    return m.SCArmyProgressDelete && Number(m.SCArmyProgressDelete.Id) === Number(armyId);
  });
}

// waitFor resolves with the matching *frame*; these resolve with the value.
function waitForProgress(armyId, workType, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const start = Date.now();
    function tick() {
      const p = findArmyProgress(armyId, workType);
      if (p) return resolve(p);
      if (Date.now() - start > timeoutMs) return reject(new Error("timeout progress " + armyId + "/" + workType));
      waiters.push(tick);
    }
    tick();
  });
}

function waitForDelete(armyId, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const start = Date.now();
    function tick() {
      if (findArmyDelete(armyId)) return resolve(true);
      if (Date.now() - start > timeoutMs) return reject(new Error("timeout delete " + armyId));
      waiters.push(tick);
    }
    tick();
  });
}

async function main() {
  // Warm-up: the very first Node ws connection after a cold server start can
  // miss part of the login push burst; a throwaway login avoids that.
  await new Promise(function (resolve) {
    const warm = new WebSocket(URL);
    let done = false;
    function finish() { if (!done) { done = true; resolve(); } }
    warm.on("open", function () {
      const payload = proto.encodeMessage("CSLogin", { ServerId: 1, UserId: 1, RoleId: 1, ClientTS: Date.now() });
      warm.send(encodeClientFrame(proto.idByName("CSLogin"), 1, payload), { binary: true });
      setTimeout(function () { try { warm.close(); } catch (e) {} finish(); }, 600);
    });
    warm.on("error", finish);
    setTimeout(finish, 2500);
  });

  const socket = new WebSocket(URL);
  socket.binaryType = "nodebuffer";

  await new Promise(function (resolve, reject) {
    socket.on("open", resolve);
    socket.on("error", reject);
    setTimeout(function () { reject(new Error("connect timeout")); }, 5000);
  });
  console.log("connected");

  socket.on("message", function (data) {
    if (process.env.TRACE_FRAMES) console.log("  raw " + (data.length || (data.byteLength || 0)) + "B");
    onFrame(socket, Buffer.isBuffer(data) ? data : Buffer.from(data));
  });
  socket.on("error", function (e) { console.log("  ws error " + e.message); });

  function send(name, obj) {
    const id = proto.idByName(name);
    if (id === null) throw new Error("unknown req " + name);
    const payload = proto.encodeMessage(name, obj || {});
    const id2 = cseq++;
    const frame = encodeClientFrame(id, id2, payload);
    return new Promise(function (resolve) {
      // Send from a timer, never from inside the socket's read callback.
      setTimeout(function () {
        if (socket.readyState === WebSocket.OPEN) socket.send(frame, { binary: true });
        resolve(id2);
      }, 5);
    });
  }

  // 1) CSServerListLS -> SCServerListResp
  const id1 = await send("CSServerListLS", { UserId: 1, UserName: "local", ClientTS: Date.now() });
  const slr = await waitFor(function (f) { return f.cSerialId === id1 && f.name === "SCServerListResp"; }, 5000);
  console.log("SCServerListResp: servers=" + (slr.obj.Servers || []).length +
    " roles=" + (slr.obj.RoleList || []).length + " nonce=" + JSON.stringify(slr.obj.Nonce));
  if (!slr.obj.Servers || slr.obj.Servers.length !== 1) throw new Error("bad server list");
  if (!slr.obj.RoleList || slr.obj.RoleList.length !== 1) throw new Error("bad role list");

  // 2) CSLogin -> SCLoginResp + SCLoginComplete
  const id2 = await send("CSLogin", { ServerId: 1, UserId: 1, RoleId: 1, ClientTS: Date.now(), ClientPlatform: "windows" });
  const lr = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCLoginResp"; }, 5000);
  await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCLoginComplete"; }, 5000);
  console.log("SCLoginResp: roleId=" + lr.obj.RoleId + " serverId=" + lr.obj.ServerId +
    " roleName=" + (lr.obj.Role ? lr.obj.Role.Name : "?") + " token=" + lr.obj.ReLoginToken);
  if (Number(lr.obj.RoleId) !== 1) throw new Error("bad role id");
  if (!lr.obj.Role || lr.obj.Role.Name !== "道友") throw new Error("bad role info");

  // 2b) post-login data push: items / buildings / mails / tasks
  const items = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCItemListResp"; }, 5000);
  const itemMap = {};
  (items.obj.ItemList || []).forEach(function (it) { itemMap[it.ItemId] = Number(it.Count); });
  console.log("SCItemListResp: items=" + (items.obj.ItemList || []).length + " lingshi=" + itemMap[3]);
  if (!(itemMap[3] > 0)) throw new Error("bad item list");
  const binfo = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCBuildingInfoV2"; }, 5000);
  console.log("SCBuildingInfoV2: buildings=" + (binfo.obj.Buildings || []).length);
  if ((binfo.obj.Buildings || []).length < 3) throw new Error("bad building info");
  const mails = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCMailListResp"; }, 5000);
  console.log("SCMailListResp: mails=" + (mails.obj.Mails || []).length);
  if ((mails.obj.Mails || []).length < 1) throw new Error("bad mail list");
  const world = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCNtfWorldInfo"; }, 5000);
  console.log("SCNtfWorldInfo: world=" + (world.obj.WorldInfo ? world.obj.WorldInfo.VirtualWorldId : "?") + " view=" + world.obj.ViewVwid);
  if (!world.obj.WorldInfo) throw new Error("bad world info");
  const acts = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCNotifyAllActivityInfo"; }, 5000);
  console.log("SCNotifyAllActivityInfo: activities=" + (acts.obj.Infos || []).length);
  if (!(acts.obj.Infos || []).length) throw new Error("bad activity push");

  // 2b2) fangshi shop push + buy + refresh
  const shop = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCShopInfo"; }, 5000);
  console.log("SCShopInfo: shops=" + (shop.obj.Infos || []).length);
  if (!(shop.obj.Infos || []).length) throw new Error("bad shop info");
  const cfg = require("./lib/config").fangshi();
  const ware = cfg.waresByShop.get(cfg.shops[0].id)[0];
  const idBuy = await send("CSShopBuyItemReq", { ShopItemId: ware.id, BuyCount: 1 });
  const buy = await waitFor(function (f) { return f.cSerialId === idBuy && f.name === "SCShopBuyItemResp"; }, 5000);
  console.log("CSShopBuyItemReq: ware=" + ware.id + " bought=" + buy.obj.BuyCount + " got=" + ((buy.obj.Items || [])[0] || {}).ItemId);
  if (!(buy.obj.BuyCount > 0)) throw new Error("bad shop buy");
  const idRf = await send("CSShopRefreshReq", { ShopId: ware.shop_id });
  await waitFor(function (f) { return f.cSerialId === idRf && f.name === "SCShopRefreshResp"; }, 5000);
  console.log("CSShopRefreshReq ok");

  // 2c) building collect -> rewards and persisted currency
  const idCol = await send("CSBuildingCollectV2", { Id: 1001 });
  const col = await waitFor(function (f) { return f.cSerialId === idCol && f.name === "SCBuildingCollectV2"; }, 5000);
  const colItems = (col.obj.BuildingResults && col.obj.BuildingResults[0] && col.obj.BuildingResults[0].Items) || [];
  console.log("SCBuildingCollectV2: rewards=" + colItems.length + " first=" + (colItems[0] ? colItems[0].ItemId + "x" + colItems[0].ItemNum : "-"));
  if (!colItems.length) throw new Error("bad collect reward");

  // 2d) building level up
  const idLv = await send("CSBuildingLevelUpV2", { Id: 1001, Instant: true });
  await waitFor(function (f) { return f.cSerialId === idLv && f.name === "SCBuildingLevelUpV2"; }, 5000);
  const binfo2 = await waitFor(function (f) { return f.cSerialId === idLv && f.name === "SCBuildingInfoV2"; }, 5000);
  const b1001 = (binfo2.obj.Buildings || []).find(function (b) { return b.Id === 1001; });
  console.log("SCBuildingLevelUpV2: level=" + (b1001 ? b1001.Level : "?"));
  if (!b1001 || Number(b1001.Level) < 2) throw new Error("bad building level");

  // 2e) fairy query -> starter fairy
  const idFq = await send("CSFairyQuery", {});
  const fq = await waitFor(function (f) { return f.cSerialId === idFq && f.name === "SCFairyQuery"; }, 5000);
  console.log("SCFairyQuery: fairies=" + (fq.obj.Fairies || []).length + " cfg=" + (fq.obj.Fairies && fq.obj.Fairies[0] ? fq.obj.Fairies[0].CfgId : "-"));
  if (!(fq.obj.Fairies || []).length) throw new Error("bad fairy query");

  // 2f) mail list on demand
  const idMl = await send("CSMailListReq", {});
  const ml = await waitFor(function (f) { return f.cSerialId === idMl && f.name === "SCMailListResp"; }, 5000);
  console.log("SCMailListReq -> mails=" + (ml.obj.Mails || []).length);
  if (!(ml.obj.Mails || []).length) throw new Error("bad mail list req");

  // 2f2) fairy gear list -> equip -> take off
  const idGl = await send("CSFairyGearListReq", {});
  const gl = await waitFor(function (f) { return f.cSerialId === idGl && f.name === "SCFairyGearListResp"; }, 5000);
  console.log("SCFairyGearListResp: gears=" + (gl.obj.Gears || []).length);
  if ((gl.obj.Gears || []).length < 4) throw new Error("bad gear list");
  const gearUid = gl.obj.Gears[0].Uid;
  const idEq = await send("CSFairyPutOnGear", { FairyCfgId: 81000, GearUid: gearUid });
  await waitFor(function (f) { return f.cSerialId === idEq && f.name === "SCFairyPutOnGear"; }, 5000);
  const idUq = await send("CSFairyTakeOffGear", { GearUid: gearUid });
  await waitFor(function (f) { return f.cSerialId === idUq && f.name === "SCFairyTakeOffGear"; }, 5000);
  console.log("gear equip/unequip ok");

  // 2f3) gear craft 700301 -> enhance 0->1 (configured cost 71x50 + 6x1250) -> forge
  if (Number((gl.obj.Gears[0] || {}).Level) !== 0) throw new Error("starter gear must be 0-based level 0");
  const idCr = await send("CSFairyGearCraftReq", { CfgId: 700301 });
  const cr = await waitFor(function (f) { return f.cSerialId === idCr && f.name === "SCFairyGearCraftResp"; }, 5000);
  const crList = await waitFor(function (f) { return f.cSerialId === idCr && f.name === "SCFairyGearListResp"; }, 5000);
  await waitFor(function (f) { return f.cSerialId === idCr && f.name === "SCItemListResp"; }, 5000);
  const craftedGear = (crList.obj.Gears || []).find(function (g) { return Number(g.CfgId) === 700301 && Number(g.Level) === 0; });
  if (!craftedGear) throw new Error("bad gear craft 700301");
  const before71 = itemCount(71);
  const before6 = itemCount(6);
  const idEnh = await send("CSFairyGearEnhReq", { GearUid: craftedGear.Uid, AddLv: 1 });
  const enh = await waitFor(function (f) { return f.cSerialId === idEnh && f.name === "SCFairyGearEnhResp"; }, 5000);
  console.log("SCFairyGearEnhResp: level=" + (enh.obj.Gear ? enh.obj.Gear.Level : "?") + " cfg=" + (enh.obj.Gear ? enh.obj.Gear.CfgId : "?"));
  if (!enh.obj.Gear || Number(enh.obj.Gear.Level) !== 1) throw new Error("bad gear enhance 0->1");
  await waitFor(function (f) { return f.cSerialId === idEnh && f.name === "SCItemListResp"; }, 5000);
  if (itemCount(71) !== before71 - 50 || itemCount(6) !== before6 - 1250) throw new Error("bad gear enhance cost: 71 " + before71 + "->" + itemCount(71) + ", 6 " + before6 + "->" + itemCount(6));
  const idFg = await send("CSFairyGearForgeReq", { GearUid: craftedGear.Uid });
  await waitFor(function (f) { return f.cSerialId === idFg && f.name === "SCFairyGearForgeResp"; }, 5000);
  console.log("gear craft/enhance/forge ok, gears=" + (crList.obj.Gears || []).length);

  // 2f4) artifact push + star up
  const art = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCArtifactQuery"; }, 5000);
  console.log("SCArtifactQuery: artifacts=" + (art.obj.Artifacts || []).length);
  if (!(art.obj.Artifacts || []).length) throw new Error("bad artifact query");
  const artCfg = art.obj.Artifacts[0].CfgId;
  const idAs = await send("CSArtifactStarUpReq", { CfgId: artCfg });
  await waitFor(function (f) { return f.cSerialId === idAs && f.name === "SCArtifactStarUpResp"; }, 5000);
  console.log("artifact star up ok");

  // 2f5) pets: info -> level up -> breakthrough -> refine -> contract
  const idPi = await send("CSGetPetInfoReq", {});
  const pi = await waitFor(function (f) { return f.cSerialId === idPi && f.name === "SCPetResp"; }, 5000);
  console.log("SCPetResp: pets=" + (pi.obj.Pets || []).length);
  if (!(pi.obj.Pets || []).length) throw new Error("bad pet info");
  const petId = pi.obj.Pets[0].PetId;
  const petLv = Number(pi.obj.Pets[0].Level) || 1;
  const idPl = await send("CSPetLevelUpReq", { PetId: petId });
  await waitFor(function (f) { return f.cSerialId === idPl && f.name === "SCPetLevelUpResp"; }, 5000);
  const pi2 = await waitFor(function (f) { return f.cSerialId === idPl && f.name === "SCPetResp"; }, 5000);
  const petLv2 = Number((pi2.obj.Pets[0] || {}).Level) || 0;
  if (!(petLv2 >= petLv + 1)) throw new Error("bad pet level");
  const idPb = await send("CSPetBreakthroughReq", { PetId: petId });
  await waitFor(function (f) { return f.cSerialId === idPb && f.name === "SCPetBreakthroughResp"; }, 5000);
  const idPr = await send("CSPetRefineReq", { PetId: petId, Advanced: true });
  await waitFor(function (f) { return f.cSerialId === idPr && f.name === "SCPetRefineResp"; }, 5000);
  const idPc = await send("CSUpdatePetContractReq", { PetId: petId, FavorabilityGain: 10 });
  const pc = await waitFor(function (f) { return f.cSerialId === idPc && f.name === "SCUpdatePetContractResp"; }, 5000);
  console.log("pet level/breakthrough/refine/contract ok, favor=" + pc.obj.Favorability);

  // 2f6) chat handshake + send
  const idChr = await send("CSChatReadyReq", {});
  await waitFor(function (f) { return f.cSerialId === idChr && f.name === "SCChatReadyResp"; }, 5000);
  const idChs = await send("CSSendChatMessageReq", { MsgType: 1 });
  const chs = await waitFor(function (f) { return f.cSerialId === idChs && f.name === "SCSendChatMessageResp"; }, 5000);
  console.log("chat ready/send ok, err=" + chs.obj.ErrCode);

  // 2f7) apprentices: pushed info -> exp -> realm up -> recruit
  const api = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCApprenticeInfo"; }, 5000);
  const appList = (api.obj.Apprentices || []).concat(api.obj.BuildingApprentices || []);
  console.log("SCApprenticeInfo: apprentices=" + appList.length);
  if (!appList.length) throw new Error("bad apprentice info");
  const appId = appList[0].Id;
  const idAe = await send("CSApprenticeAddExpReq", { ApprenticeId: appId });
  await waitFor(function (f) { return f.cSerialId === idAe && f.name === "SCApprenticeAddExpResp"; }, 5000);
  const idAr = await send("CSApprenticeRealmUpReq", { ApprenticeId: appId });
  const ar = await waitFor(function (f) { return f.cSerialId === idAr && f.name === "SCApprenticeRealmUpResp"; }, 5000);
  console.log("apprentice exp/realm ok, succeed=" + ar.obj.Succeed);
  if (!ar.obj.Succeed) throw new Error("bad apprentice realm up");
  const idAc = await send("CSApprenticeRecruitReq", { ApprenticeId: 0 });
  const ac = await waitFor(function (f) { return f.cSerialId === idAc && f.name === "SCApprenticeRecruitResp"; }, 5000);
  console.log("apprentice recruit ok, id=" + ac.obj.ApprenticeId);

  // 2g) task list push
  const tl = await waitFor(function (f) { return f.cSerialId === id2 && f.name === "SCTaskListResp"; }, 5000);
  console.log("SCTaskListResp: tasks=" + (tl.obj.Tasks || []).length + " chapter=" + tl.obj.CurChapterId);
  if (!(tl.obj.Tasks || []).length) throw new Error("bad task list");

  // 2h) fairy level up -> refreshed fairy list
  const idFl = await send("CSFairyLevelUp", { CfgId: 81000, AddLv: 1 });
  await waitFor(function (f) { return f.cSerialId === idFl && f.name === "SCFairyLevelUp"; }, 5000);
  const fl = await waitFor(function (f) { return f.cSerialId === idFl && f.name === "SCFairyQuery"; }, 5000);
  const flv = fl.obj.Fairies && fl.obj.Fairies[0] ? fl.obj.Fairies[0].Level : 0;
  console.log("CSFairyLevelUp: level=" + flv);
  if (!(flv >= 1)) throw new Error("bad fairy level up");

  // 2h2) guild: create -> main info -> members -> list
  const idGs = await send("CSPlayerSelfGuildInfosReq", {});
  await waitFor(function (f) { return f.cSerialId === idGs && f.name === "SCPlayerSelfGuildInfosResp"; }, 5000);
  const idGc = await send("CSCreateGuildReq", { GuildName: "测试仙盟", FlagId: 1, FlagColor: 0 });
  const gc = await waitFor(function (f) { return f.cSerialId === idGc && f.name === "SCCreateGuildResp"; }, 5000);
  console.log("SCCreateGuildResp: result=" + gc.obj.Result + " id=" + gc.obj.NewGuildId);
  if (gc.obj.Result !== 0 && gc.obj.Result !== 1) throw new Error("bad create guild");
  const idGm = await send("CSGuildMainInfoReq", {});
  const gm = await waitFor(function (f) { return f.cSerialId === idGm && f.name === "SCGuildMainInfoResp"; }, 5000);
  console.log("SCGuildMainInfoResp: guild=" + (gm.obj.GuildInfo ? gm.obj.GuildInfo.GuildName : "-") + " members=" + (gm.obj.MemberInfos || []).length);
  if (!gm.obj.GuildInfo || !(gm.obj.GuildInfo.GuildID > 0)) throw new Error("bad guild main info");
  const idGmem = await send("CSGuildMemberInfosReq", { GuildId: gm.obj.GuildInfo.GuildID });
  await waitFor(function (f) { return f.cSerialId === idGmem && f.name === "SCGuildMemberInfosResp"; }, 5000);
  const idGall = await send("CSGetAllGuildListReq", { CurPageIndex: 1 });
  const gall = await waitFor(function (f) { return f.cSerialId === idGall && f.name === "SCGetAllGuildListResp"; }, 5000);
  console.log("SCGetAllGuildListResp: guilds=" + (gall.obj.Guilds || []).length);

  // 2h3) 仙门大厅 / 科技 / 每日宝箱：以前这三类请求要么没响应映射（回调挂死），
  // 要么返回空。现在必须是真实、可持久化的数据�?
  const idHall = await send("CSGuildHallInfoReq", {});
  const hall = await waitFor(function (f) { return f.cSerialId === idHall && f.name === "SCGuildHallInfoResp"; }, 5000);
  const hb = hall.obj.GuildHallBasicInfo || {};
  console.log("SCGuildHallInfoResp: level=" + hb.Level + " material=" + hb.MaterialCurCnt + "/" + hb.MaterialMaxCnt);
  if (!(Number(hb.MaterialMaxCnt) > 0)) throw new Error("bad guild hall material max");
  const idDon = await send("CSGuildDonateMaterialReq", { DonateType: 1, DonateCount: 1 });
  const don = await waitFor(function (f) { return f.cSerialId === idDon && f.name === "SCGuildDonateMaterialResp"; }, 5000);
  console.log("SCGuildDonateMaterialResp: after=" + don.obj.AfterMaterialCurCnt + " free=" + (don.obj.DonateTimes ? don.obj.DonateTimes.GuildMaterialFreeDonateTime : "?"));
  if (!(Number(don.obj.AfterMaterialCurCnt) > 0)) throw new Error("guild material donation did not apply");
  const idTech = await send("CSGuildTechInfoQueryReq", {});
  const tech = await waitFor(function (f) { return f.cSerialId === idTech && f.name === "SCGuildTechInfosNtf"; }, 5000);
  console.log("SCGuildTechInfosNtf: nodes=" + (tech.obj.TechInfos || []).length + " tabs=" + (tech.obj.TabProps || []).length);
  if ((tech.obj.TechInfos || []).length < 20) throw new Error("bad guild tech tree");
  const idGTd = await send("CSGuildTechDonateReq", { DonateType: 1, DonateCount: 1, DonateNodeId: 1011 });
  const tdTech = await waitFor(function (f) { return f.cSerialId === idGTd && f.name === "SCGuildTechDonateResp"; }, 5000);
  const node1011 = tdTech.obj.NodeLatestInfo || {};
  console.log("SCGuildTechDonateResp: node=" + node1011.TechNodeId + " progress=" + node1011.TechProgress + " level=" + node1011.TechLevel);
  if (Number(node1011.TechNodeId) !== 1011 || !(Number(node1011.TechProgress) > 0)) throw new Error("guild tech donate did not apply");
  const idChest = await send("CSGuildGetDaidyChestReq2", {});
  const chest = await waitFor(function (f) { return f.cSerialId === idChest && f.name === "SCGuildDaidyChestResp2"; }, 5000);
  console.log("SCGuildDaidyChestResp2: result=" + chest.obj.Result);
  if (chest.obj.Result === undefined) throw new Error("bad guild daily chest");
  const idGLog = await send("CSGuildLogInfosReq", {});
  const glog = await waitFor(function (f) { return f.cSerialId === idGLog && f.name === "SCGuildLogInfosResp"; }, 5000);
  console.log("SCGuildLogInfosResp: types=" + Object.keys(glog.obj.LogInfos || {}).length);

  // 2h5) 仙门管理：公�?/ 申请审批 / 任命 / 新活�?/ 周星�?/ 灵池
  const idOuter = await send("CSGuildSetOuterNoticeReq", { OuterNotice: "同证大道" });
  const outer = await waitFor(function (f) { return f.cSerialId === idOuter && f.name === "SCGuildSetOuterNoticeResp"; }, 5000);
  const outerInfo = await waitFor(function (f) { return f.cSerialId === idOuter && f.name === "SCGuildMainInfoResp"; }, 5000);
  console.log("SCGuildSetOuterNoticeResp: result=" + outer.obj.Result + " notice=" + (outerInfo.obj.GuildInfo ? outerInfo.obj.GuildInfo.OuterNotice : "?"));
  if (outer.obj.Result !== 0) throw new Error("set outer notice failed");
  if (!outerInfo.obj.GuildInfo || outerInfo.obj.GuildInfo.OuterNotice !== "同证大道") throw new Error("outer notice not persisted");
  const idInner = await send("CSGuildSetInnerNoticeReq", { InnerNotice: "今晚集会" });
  const inner = await waitFor(function (f) { return f.cSerialId === idInner && f.name === "SCGuildSetInnerNoticeResp"; }, 5000);
  if (inner.obj.Result !== 0) throw new Error("set inner notice failed");
  const idApplies = await send("CSGuildFetchApplyInfosReq", { GuildId: 1 });
  const applies = await waitFor(function (f) { return f.cSerialId === idApplies && f.name === "SCGuildFetchApplyInfosResp"; }, 5000);
  console.log("SCGuildFetchApplyInfosResp: applies=" + (applies.obj.ApplyInfos || []).length);
  if (!(applies.obj.ApplyInfos || []).length) throw new Error("no guild applies");
  const applyTarget = applies.obj.ApplyInfos[0].RoleId;
  const idAccept = await send("CSGuildHandleApplyPlayerReq", { Target: applyTarget, IsAccept: true });
  const accept = await waitFor(function (f) { return f.cSerialId === idAccept && f.name === "SCGuildHandleApplyPlayerResp"; }, 5000);
  const membersAfter = await waitFor(function (f) { return f.cSerialId === idAccept && f.name === "SCGuildMemberInfosResp"; }, 5000);
  console.log("SCGuildHandleApplyPlayerResp: result=" + accept.obj.Result + " members=" + (membersAfter.obj.MemberInfos || []).length);
  if (accept.obj.Result === 2) {
    console.log("SKIP guild position/kick checks: guild is full");
  } else {
    if (accept.obj.Result !== 0) throw new Error("approve apply failed");
    if ((membersAfter.obj.MemberInfos || []).length < 2) throw new Error("approved member not added");
    const idPos = await send("CSGuildChangePositionReq", { TargetPlayerId: applyTarget, NewPosition: 6 });
    const pos = await waitFor(function (f) { return f.cSerialId === idPos && f.name === "SCGuildChangePositionResp"; }, 5000);
    console.log("SCGuildChangePositionResp: result=" + pos.obj.Result + " new=" + pos.obj.NewPosition);
    if (pos.obj.Result !== 0 || Number(pos.obj.NewPosition) !== 6) throw new Error("change position failed");
    const idKick = await send("CSGuildMemberKickReq", { KickTarget: applyTarget });
    const kick = await waitFor(function (f) { return f.cSerialId === idKick && f.name === "SCGuildMemberKickResp"; }, 5000);
    console.log("SCGuildMemberKickResp: result=" + kick.obj.Result);
    if (kick.obj.Result !== 0) throw new Error("kick member failed");
  }
  const idNa = await send("CSGuildNewActiveQueryReq", {});
  const na = await waitFor(function (f) { return f.cSerialId === idNa && f.name === "SCGuildNewActiveQueryResp"; }, 5000);
  console.log("SCGuildNewActiveQueryResp: err=" + na.obj.Error + " daily=" + na.obj.PersonalDailyScore + " weekly=" + na.obj.PersonalWeeklyScore);
  if (Number(na.obj.Error) !== 0) throw new Error("guild new active query failed");
  const idStar = await send("CSGuildWeeklyStarInfoReq", { WeekStartMs: 0 });
  const star = await waitFor(function (f) { return f.cSerialId === idStar && f.name === "SCGuildWeeklyStarInfoResp"; }, 5000);
  console.log("SCGuildWeeklyStarInfoResp: hasData=" + star.obj.HasValidData + " weekStart=" + star.obj.WeekStartMs);
  if (star.obj.HasValidData === undefined) throw new Error("bad weekly star resp");
  const idPool = await send("CSSpiritPoolInfoReq", { RoleId: 1 });
  const pool = await waitFor(function (f) { return f.cSerialId === idPool && f.name === "SCSpiritPoolInfoResp"; }, 5000);
  console.log("SCSpiritPoolInfoResp: exp=" + pool.obj.Exp + " cfg=" + pool.obj.RewardCfg);
  if (!(Number(pool.obj.RewardCfg) >= 1)) throw new Error("bad spirit pool cfg");

  // 2h4) 邮件删除 / 已读：之前根本没有响应映射，客户端回调会挂死�?
  const idMlRead = await send("CSMail2ReadReq", { OpMailIds: [2] });
  const mlRead = await waitFor(function (f) { return f.cSerialId === idMlRead && f.name === "SCMail2OperateResp"; }, 5000);
  console.log("CSMail2ReadReq: op=" + (mlRead.obj.OpRespMailIds || []).length);
  if (!(mlRead.obj.OpRespMailIds || []).length) throw new Error("mail read has no response payload");
  const idMlDel = await send("CSMail2DeleteReq", { OpMailIds: [4] });
  const mlDel = await waitFor(function (f) { return f.cSerialId === idMlDel && f.name === "SCMail2OperateResp"; }, 5000);
  console.log("CSMail2DeleteReq: op=" + (mlDel.obj.OpRespMailIds || []).length);

  // 2h6) 章节领奖：客户端 TaskChapterEffectView 依赖 ChapterId/Tasks/CurChapterId
  const idAllTasks = await send("CSTaskGetRewardReq", { TaskIds: [] });
  await waitFor(function (f) { return f.cSerialId === idAllTasks && f.name === "SCTaskGetRewardResp"; }, 5000);
  const idChapter = await send("CSTaskGetChapterRewardReq", { RoleId: 1, ChapterId: 101 });
  const chapter = await waitFor(function (f) { return f.cSerialId === idChapter && f.name === "SCTaskGetChapterRewardResp"; }, 5000);
  console.log("SCTaskGetChapterRewardResp: chapter=" + chapter.obj.ChapterId + " cur=" + chapter.obj.CurChapterId +
    " received=" + chapter.obj.CurChapterReceived + " tasks=" + (chapter.obj.Tasks || []).length);
  if (Number(chapter.obj.ChapterId) !== 101) throw new Error("chapter reward returned wrong chapter");
  if (!(chapter.obj.Tasks || []).length) throw new Error("chapter reward tasks empty");
  if (!(Number(chapter.obj.CurChapterId) >= 101)) throw new Error("chapter reward did not advance");

  // 2h7) 礼包：免费礼包真实发�?
  const idGift = await send("CSBuyGiftRewardReq", { GiftId: 990048 });
  const gift = await waitFor(function (f) { return f.cSerialId === idGift && f.name === "SCBuyGiftRewardResp"; }, 5000);
  console.log("SCBuyGiftRewardResp: gift=" + gift.obj.GiftId + " items=" + (gift.obj.Items || []).length);
  if (!(gift.obj.Items || []).length) throw new Error("free gift paid nothing");

  // 2i) mail claim (one key) and item use
  const idMc = await send("CSMail2TakeAttachReq", { IsOneKey: true, Mail2Type: 0 });
  const mc = await waitFor(function (f) { return f.cSerialId === idMc && f.name === "SCMail2OperateResp"; }, 5000);
  console.log("CSMail2TakeAttachReq: taken=" + (mc.obj.OpRespMailIds || []).length);

  // 2j) building fairy assignment + speed up
  const idBf = await send("CSBuildingChangeFairyV2", { Id: 1001, NewFairyId: 81000 });
  await waitFor(function (f) { return f.cSerialId === idBf && f.name === "SCBuildingChangeFairyV2"; }, 5000);
  const idSp = await send("CSBuildingSpeedUpV2", { Id: 1001, Lingyu: false });
  await waitFor(function (f) { return f.cSerialId === idSp && f.name === "SCBuildingSpeedUpV2"; }, 5000);
  console.log("building fairy/speedup ok");

  // 2k) task reward claim
  const taskId = tl.obj.Tasks[0].TaskId;
  const idTr = await send("CSTaskGetRewardReq", { TaskIds: [taskId] });
  const tr = await waitFor(function (f) { return f.cSerialId === idTr && f.name === "SCTaskGetRewardResp"; }, 5000);
  console.log("CSTaskGetRewardReq: tasks=" + (tr.obj.Tasks || []).length);
  const idTd = await send("CSTaskGetDailyRewardReq", { TaskIds: [60201] });
  const td = await waitFor(function (f) { return f.cSerialId === idTd && f.name === "SCTaskGetDailyRewardResp"; }, 5000);
  console.log("CSTaskGetDailyRewardReq: claimed=" + (td.obj.DailyRewardIds || []).length + " rewards=" + (td.obj.Rewards || []).length);
  await new Promise(function (r) { setTimeout(r, 100); });
  console.log("ws state=" + socket.readyState);
  const idUi = await send("CSUseItemReq", { ItemId: 3, Count: 1 });
  const ui = await waitFor(function (f) { return f.cSerialId === idUi && f.name === "SCUseItemResp"; }, 5000);
  console.log("CSUseItemResp: item=" + ui.obj.ItemId + " count=" + ui.obj.Count);

  // let the burst of frames drain before the next section
  await new Promise(function (r) { setTimeout(r, 100); });

  // 2l) rename round trip (keeps the fixture name stable)
  const idRn = await send("CSChangeRoleNameReq", { NewName: "道友�? });
  const rn = await waitFor(function (f) { return f.cSerialId === idRn && f.name === "SCChangeRoleNameResp"; }, 5000);
  console.log("CSChangeRoleNameReq: err=" + rn.obj.ErrCode);
  const idRn2 = await send("CSChangeRoleNameReq", { NewName: "道友" });
  await waitFor(function (f) { return f.cSerialId === idRn2 && f.name === "SCChangeRoleNameResp"; }, 5000);

  // 2m) gacha draw
  const idLt = await send("CSFairyLotteryV3", { LotteryCnt: 1 });
  const lt = await waitFor(function (f) { return f.cSerialId === idLt && f.name === "SCFairyLotteryV3"; }, 5000);
  console.log("CSFairyLotteryV3: rewards=" + (lt.obj.Items || []).length);

  // 2n) batch item use
  const idUb = await send("CSUseItemBatchReq", { Items: [{ ItemId: 3, Count: 1 }] });
  await waitFor(function (f) { return f.cSerialId === idUb && f.name === "SCUseItemBatchResp"; }, 5000);
  console.log("CSUseItemBatchReq ok");

  // 3) CSPing -> SCPong
  const id3 = await send("CSPing", { ClientTS: Date.now() });
  const pong = await waitFor(function (f) { return f.cSerialId === id3 && f.name === "SCPong"; }, 5000);
  console.log("SCPong: serverTS=" + pong.obj.ServerTS);

  // 4) CSReLogin -> SCReLoginResp
  const id4 = await send("CSReLogin", { RoleId: 1, ReLoginToken: "local_token", ClientTS: Date.now() });
  const rel = await waitFor(function (f) { return f.cSerialId === id4 && f.name === "SCReLoginResp"; }, 5000);
  console.log("SCReLoginResp: roleId=" + rel.obj.RoleId + " nonce=" + JSON.stringify(rel.obj.Nonce));

  // 5) CSRoleInfoCR -> SCRoleInfoResp (real identity)
  const idR = await send("CSRoleInfoCR", { RoleId: 1 });
  const ri = await waitFor(function (f) { return f.cSerialId === idR && f.name === "SCRoleInfoResp"; }, 5000);
  console.log("SCRoleInfoResp: roleId=" + ri.obj.RoleId + " serverId=" + ri.obj.ServerId + " name=" + ri.obj.Name);
  if (Number(ri.obj.RoleId) !== 1 || ri.obj.Name !== "道友" || Number(ri.obj.ServerId) !== 1) throw new Error("bad SCRoleInfoResp");

  // 6) CSQueryRadarInfo -> SCQueryRadarInfo (real RadarData)
  const idRad = await send("CSQueryRadarInfo", {});
  const rad = await waitFor(function (f) { return f.cSerialId === idRad && f.name === "SCQueryRadarInfo"; }, 5000);
  const rd = rad.obj.RadarData || {};
  console.log("SCQueryRadarInfo: level=" + rd.RadarLevel + " finished=" + rd.FinishedTaskCnt + " tasks=" + (rd.RadarTasks || []).length);
  if (!rd || Number(rd.RadarLevel) < 1) throw new Error("bad RadarData");

  // 7) CSQuerySlgRoleInfo -> SCQuerySlgRoleInfo (real SLG role info)
  const idSlg = await send("CSQuerySlgRoleInfo", {});
  const slg = await waitFor(function (f) { return f.cSerialId === idSlg && f.name === "SCQuerySlgRoleInfo"; }, 5000);
  const sri = slg.obj.SlgRoleInfo || {};
  console.log("SCQuerySlgRoleInfo: vwid=" + sri.Vwid + " hp=" + sri.RoleCityHPLeft + " pos=(" + sri.RoleCityX + "," + sri.RoleCityY + ")");
  if (Number(sri.Vwid) !== 1) throw new Error("bad SlgRoleInfo");

  // 8) CSBattleStageInfoReq -> SCBattleStageInfoResp
  const idBs = await send("CSBattleStageInfoReq", {});
  const bs = await waitFor(function (f) { return f.cSerialId === idBs && f.name === "SCBattleStageInfoResp"; }, 5000);
  console.log("SCBattleStageInfoResp: roleId=" + bs.obj.RoleId + " stage=" + (bs.obj.BattleStageInfo ? bs.obj.BattleStageInfo.CurBattleStageId : "?"));
  if (Number(bs.obj.RoleId) !== 1) throw new Error("bad BattleStageInfo");

  // 9) CSGetPetPatrolInfoReq -> SCPetPatrolResp
  const idPet = await send("CSGetPetPatrolInfoReq", {});
  const pet = await waitFor(function (f) { return f.cSerialId === idPet && f.name === "SCPetPatrolResp"; }, 5000);
  console.log("SCPetPatrolResp: tasks=" + (pet.obj.Tasks || []).length + " dispatch=" + pet.obj.DispatchCount);

  // 10) battle stage: open -> pass
  const idOpen = await send("CSOpenBattleStageReq", { RoleId: 1 });
  const bo = await waitFor(function (f) { return f.cSerialId === idOpen && f.name === "SCOpenBattleStageResp"; }, 5000);
  console.log("SCOpenBattleStageResp: stage=" + (bo.obj.BattleStageInfo ? bo.obj.BattleStageInfo.CurBattleStageId : "?"));
  const idPass = await send("CSBattleStagePassReq", { RoleId: 1, PassBattleStageId: 1 });
  const bp = await waitFor(function (f) { return f.cSerialId === idPass && f.name === "SCBattleStagePassResp"; }, 5000);
  const nextStage = bp.obj.BattleStageInfo ? bp.obj.BattleStageInfo.CurBattleStageId : 0;
  console.log("SCBattleStagePassResp: passed=" + bp.obj.PassBattleStageId + " next=" + nextStage + " rewards=" + (bp.obj.RewardItems || []).length);
  if (!(nextStage >= 2)) throw new Error("bad battle pass");

  // 10b) offline battle rewards (time-based)
  const idOff = await send("CSGetBattleStageOfflineRewardsReq", { RoleId: 1 });
  const off = await waitFor(function (f) { return f.cSerialId === idOff && f.name === "SCGetBattleStageOfflineRewardsResp"; }, 5000);
  console.log("SCGetBattleStageOfflineRewardsResp: duration=" + off.obj.OfflineDuration + "s rewards=" + (off.obj.OfflineRewards || []).length);

  // 11) arena: opponents -> attack -> rank info
  const idAo = await send("CSArenaOpponents", {});
  const ao = await waitFor(function (f) { return f.cSerialId === idAo && f.name === "SCArenaOpponentsResp"; }, 5000);
  console.log("SCArenaOpponentsResp: opponents=" + (ao.obj.Members || []).length);
  if ((ao.obj.Members || []).length < 3) throw new Error("bad arena opponents");
  const targetId = ao.obj.Members[0].RoleId;
  const idAa = await send("CSArenaAttack", { RoleId: targetId });
  const aa = await waitFor(function (f) { return f.cSerialId === idAa && f.name === "SCArenaAttackResp"; }, 5000);
  console.log("SCArenaAttackResp: scoreChange=" + aa.obj.AttackerScoreChange + " defender=" + (aa.obj.Defender ? aa.obj.Defender.Name : "-"));
  if (!(aa.obj.AttackerScoreChange > 0)) throw new Error("bad arena attack");
  const idAri = await send("CSArenaRankInfo", {});
  const ari = await waitFor(function (f) { return f.cSerialId === idAri && f.name === "SCArenaRankInfoResp"; }, 5000);
  console.log("SCArenaRankInfoResp: members=" + (ari.obj.Members || []).length + " selfScore=" + (ari.obj.Self ? ari.obj.Self.Score : "?"));

  // 11b) 原版 SLG 竞技场（斗法台）：SCGVGDouFaListResp 的时间必须是毫秒�?
  // �?now 必须落在 [PrepareSeconds, EndSeconds)，否则客户端会秒关面板�?
  const idDf = await send("CSGVGDouFaListReq", {});
  const df = await waitFor(function (f) { return f.cSerialId === idDf && f.name === "SCGVGDouFaListResp"; }, 5000);
  const dfList = df.obj.GVGDouFaList || [];
  if (!dfList.length) throw new Error("bad SLG arena list");
  const dfBase = dfList[0].Base || {};
  const nowMs = Date.now();
  console.log("SCGVGDouFaListResp: arenas=" + dfList.length +
    " base=" + dfBase.PrepareSeconds + "/" + dfBase.PkBeginSeconds + "/" + dfBase.ShowBeginSeconds + "/" + dfBase.EndSeconds);
  if (!(dfBase.PrepareSeconds > 1e12)) throw new Error("SLG arena times must be milliseconds");
  if (!(nowMs >= dfBase.PrepareSeconds && nowMs < dfBase.EndSeconds)) throw new Error("SLG arena window does not contain now");
  if (!(dfBase.PkBeginSeconds < dfBase.ShowBeginSeconds && dfBase.ShowBeginSeconds < dfBase.EndSeconds)) {
    throw new Error("SLG arena phase order is wrong");
  }
  // Reproduce the client's own status computation (SLGArenaData.ArenaData).
  const cliStart = Math.floor(dfBase.PkBeginSeconds / 1000);
  const cliEnd = Math.floor(dfBase.ShowBeginSeconds / 1000);
  const cliNow = Math.floor(nowMs / 1000);
  if (!(cliNow >= cliStart && cliNow < cliEnd)) throw new Error("client would compute Close instead of Battle");
  const dfInfo = dfList[0].Info || {};
  if (!(Number(dfInfo.MaxRank) > 0)) throw new Error("SLG arena Info.MaxRank is missing");
  if (!dfList[0].SelfRank || !dfList[0].SelfRank.RoleSimple) throw new Error("SLG arena SelfRank is missing");
  if (!(df.obj.GVGDouFaPreviewList || []).length) throw new Error("SLG arena preview list is missing");
  const idDfr = await send("CSGVGDouFaRankReq", { CfgId: dfBase.CfgId, TopCnt: 100 });
  const dfr = await waitFor(function (f) { return f.cSerialId === idDfr && f.name === "SCGVGDouFaRankResp"; }, 5000);
  console.log("SCGVGDouFaRankResp: cfg=" + dfr.obj.CfgId + " rows=" + (dfr.obj.RankList || []).length);
  if ((dfr.obj.RankList || []).length !== 100) throw new Error("bad SLG arena rank page");
  if (!dfr.obj.SelfRank || !dfr.obj.SelfRank.RoleSimple) throw new Error("bad SLG arena self rank");

  // 11c) 矿洞：必须返回真�?TieGaoMax，否则主界面红点会每帧重�?CSMineOpenReq�?
  const idMine = await send("CSMineOpenReq", {});
  const mine = await waitFor(function (f) { return f.cSerialId === idMine && f.name === "SCMineOpenResp"; }, 5000);
  console.log("SCMineOpenResp: tieGaoMax=" + mine.obj.TieGaoMax + " cd=" + mine.obj.CdLeft + "/" + mine.obj.Cd +
    " deep=" + mine.obj.Deep + "/" + mine.obj.DeepEnd + " cells=" + (mine.obj.Items || []).length);
  if (!(Number(mine.obj.TieGaoMax) > 0)) throw new Error("mine TieGaoMax must be non-zero");
  if (!(Number(mine.obj.Cd) > 0)) throw new Error("mine Cd must be non-zero");
  if ((mine.obj.Items || []).length < 400) throw new Error("mine grid is empty");
  const mineCell = (mine.obj.Items || []).find(function (c) { return c.HP > 0; }) || mine.obj.Items[0];
  const idDig = await send("CSMineDigReq", { ItemId: 90001, X: mineCell.X, Y: mineCell.Y });
  const dig = await waitFor(function (f) { return f.cSerialId === idDig && f.name === "SCMineDigResp"; }, 5000);
  console.log("SCMineDigResp: changed=" + (dig.obj.ChangedItems || []).length + " rewards=" + (dig.obj.Rewards || []).length);
  if (!(dig.obj.ChangedItems || []).length) throw new Error("mine dig changed nothing");
  const idTg = await send("CSMineCheckTieGaoReq", {});
  const tg = await waitFor(function (f) { return f.cSerialId === idTg && f.name === "SCMineCheckTieGaoResp"; }, 5000);
  if (!(Number(tg.obj.TieGaoMax) > 0)) throw new Error("bad mine tiegao check");

  // 11b2) 原版竞技场完整挑战链路（B4�?
  const idDefend = await send("CSGetGVGDouFaDefendListReq", { CfgId: dfBase.CfgId });
  const defendList = await waitFor(function (f) { return f.cSerialId === idDefend && f.name === "SCGetGVGDouFaDefendListResp"; }, 5000);
  const defenders = defendList.obj.DefendList || [];
  console.log("SCGetGVGDouFaDefendListResp: defenders=" + defenders.length);
  if (defenders.length < 1) throw new Error("defend list empty");
  if (!defenders[0].RoleSimple || !(Number(defenders[0].RoleSimple.CombatScore) > 0)) throw new Error("defender has no combat");
  const defendRole = defenders[0].RoleSimple.RoleId;
  const idArenaPrev = await send("CSGVGDouFaGetBattlePreviewReq", { CfgId: dfBase.CfgId, RoleId: 1, DefendRoleId: defendRole });
  const prev = await waitFor(function (f) { return f.cSerialId === idArenaPrev && f.name === "SCGVGDouFaGetBattlePreviewResp"; }, 5000);
  console.log("SCGVGDouFaGetBattlePreviewResp: atk=" + (prev.obj.Attacker ? prev.obj.Attacker.Combat : "?") + " def=" + (prev.obj.Defender ? prev.obj.Defender.Combat : "?"));
  if (!prev.obj.Attacker || !prev.obj.Defender) throw new Error("battle preview missing side");
  const idAtk = await send("CSGVGDouFaAttackReq", { CfgId: dfBase.CfgId, RoleId: 1, DefendRoleId: defendRole, Done: false, Query: false });
  const atkResp = await waitFor(function (f) { return f.cSerialId === idAtk && f.name === "SCGVGDouFaAttackResp"; }, 5000);
  const atkEnd = await waitFor(function (f) { return f.cSerialId === idAtk && f.name === "SCGVGDouFaAttackEndResp"; }, 5000);
  console.log("SCGVGDouFaAttackEndResp: win=" + atkEnd.obj.Win + " base=" + atkEnd.obj.BaseScore + " rank=" + (atkEnd.obj.SelfRank ? atkEnd.obj.SelfRank.Rank : "?") +
    " oldRank=" + atkEnd.obj.AttackOldRank + " respV2=" + (atkEnd.obj.RespV2 ? "ok" : "missing"));
  if (!atkResp.obj.Info) throw new Error("attack resp has no info");
  if (!atkEnd.obj.SelfRank || !atkEnd.obj.DefendRank) throw new Error("attack end missing ranks");
  if (!atkEnd.obj.RespV2) throw new Error("attack end missing fight result");
  if (Number(atkEnd.obj.Info.TodayBattleCnt) < 1) throw new Error("today battle count not persisted");
  const idRec = await send("CSGetGVGDouFaBattleRecordReq", { RoleId: 1, CfgId: dfBase.CfgId });
  const rec = await waitFor(function (f) { return f.cSerialId === idRec && f.name === "SCGetGVGDouFaBattleRecordResp"; }, 5000);
  console.log("SCGetGVGDouFaBattleRecordResp: records=" + (rec.obj.BattleRecordList || []).length);
  if (!(rec.obj.BattleRecordList || []).length) throw new Error("battle record not written");
  const idStage = await send("CSGVGDouFaGetStageRewardReq", { CfgId: dfBase.CfgId, RewardTodayBattleCnt: 1 });
  const stage = await waitFor(function (f) { return f.cSerialId === idStage && f.name === "SCGVGDouFaGetStageRewardResp"; }, 5000);
  console.log("SCGVGDouFaGetStageRewardResp: items=" + (stage.obj.RewardList || []).length + " cnt=" + stage.obj.RewardTodayBattleCnt);


  // 11d) 建筑派驻：SCBuildingInfoV2 必须回带 Fairys / Apprentice，否则刷新即丢�?
  const idBF2 = await send("CSBuildingChangeFairyV2", { Id: 1001, NewFairyId: 81000 });
  await waitFor(function (f) { return f.cSerialId === idBF2 && f.name === "SCBuildingInfoV2"; }, 5000);
  const idBA2 = await send("CSQueryBuildingApprenticeReq", {});
  await waitFor(function (f) { return f.cSerialId === idBA2 && f.name === "SCBuildingInfoV2"; }, 5000);
  const idBC2 = await send("CSBuildingChangeApprenticeV2", { BuildingId: 1001, Apprentices: [1001] });
  const bc2 = await waitFor(function (f) { return f.cSerialId === idBC2 && f.name === "SCBuildingInfoV2"; }, 5000);
  const bRow1001 = (bc2.obj.Buildings || []).find(function (b) { return Number(b.Id) === 1001; }) || {};
  console.log("SCBuildingInfoV2: 1001 fairys=" + JSON.stringify(bRow1001.Fairys) + " apprentices=" + JSON.stringify(bRow1001.Apprentice));
  if (!(bRow1001.Fairys || []).length) throw new Error("building fairy assignment is not returned");
  if (!(bRow1001.Apprentice || []).length) throw new Error("building apprentice assignment is not returned");

  // 12) tower defence: passed ids + dispatch query
  // 塔防通关结算（B3）：客户端胜利后必须拿到 Pass=true 才能解除延迟胜利面板�?
  const idTpQ = await send("CSQueryTDPassedBattleIdReq", {});
  const tpQ = await waitFor(function (f) { return f.cSerialId === idTpQ && f.name === "SCQueryTDPassedBattleIdResp"; }, 5000);
  const passedSet = {};
  (tpQ.obj.BattleId || []).forEach(function (id) { passedSet[Number(id)] = true; });
  const stageToPass = [20001, 20002, 20003, 20004, 20005, 20006, 20007, 20008, 20009, 20010, 20011, 20012, 20013, 20014, 20015, 20016, 20017]
    .filter(function (id) { return !passedSet[id]; })[0] || 0;
  if (stageToPass) {
    const idTowerPass = await send("CSCommonEventUpdateBattlePassTimeReq", { EventId: stageToPass, Pass: true, Sweep: false });
    const towerPass = await waitFor(function (f) { return f.cSerialId === idTowerPass && f.name === "SCCommonEventUpdateBattlePassTimeResp"; }, 5000);
    console.log("SCCommonEventUpdateBattlePassTimeResp: event=" + towerPass.obj.EventId + " pass=" + towerPass.obj.Pass + " items=" + (towerPass.obj.Items || []).length);
    if (!towerPass.obj.Pass) throw new Error("tower settlement did not confirm pass");
    if (!(towerPass.obj.Items || []).length) throw new Error("tower settlement paid nothing");
    const passedNotify = await waitFor(function (f) { return f.cSerialId === idTowerPass && f.name === "SCQueryTDPassedBattleIdResp"; }, 5000);
    console.log("tower passed after settlement: " + JSON.stringify(passedNotify.obj.BattleId || []));
    if ((passedNotify.obj.BattleId || []).indexOf(stageToPass) < 0) throw new Error("tower pass was not persisted");
  } else {
    console.log("SKIP tower settlement: all 17 stages already passed in this save");
  }
  const idTdStatus = await send("CSTDChangeApprenticeStatusReq", { DiziMap: { 1: 1 } });
  const tdStatus = await waitFor(function (f) { return f.cSerialId === idTdStatus && f.name === "SCTDChangeApprenticeStatusResp"; }, 5000);
  console.log("SCTDChangeApprenticeStatusResp: infos=" + (tdStatus.obj.ApprenticeInfos || []).length);

  const idTp = await send("CSQueryTDPassedBattleIdReq", {});
  const tdRes = await waitFor(function (f) { return f.cSerialId === idTp && f.name === "SCQueryTDPassedBattleIdResp"; }, 5000);
  const tdPassed = tdRes.obj.BattleId || [];
  console.log("SCQueryTDPassedBattleIdResp: passed=" + tdPassed.length);
  // 塔防关卡 id �?20001~20017；存档里不会再出现假�?id=1�?
  tdPassed.forEach(function (id) {
    if (Number(id) < 20001) throw new Error("bad td stage id " + id);
  });
  const idTq = await send("CSTowerDefenceDispatchApprenticeReq", { IsQuery: true });
  const tq = await waitFor(function (f) { return f.cSerialId === idTq && f.name === "SCTowerDefenceDispatchApprenticeResp"; }, 5000);
  console.log("SCTowerDefenceDispatchApprenticeResp: entries=" + Object.keys(tq.obj.DispatchMap || {}).length);

  // 13) NX mail channel API (used by the mail panel)
  const idMail = await send("CSMailNxQueryChannel", { MailChannel: 1 });
  const nx = await waitFor(function (f) { return f.cSerialId === idMail && f.name === "SCMailNxResp"; }, 5000);
  const nxIds = nx.obj.MailIds || [];
  const nxMails = nx.obj.Mails || {};
  console.log("SCMailNxResp: channel=" + nx.obj.MailChannel + " mails=" + nxIds.length + " notTaken=" + (nx.obj.NotTakenMailIds || []).length);
  if (nxIds.length < 1 || Object.keys(nxMails).length < 1) throw new Error("bad NX mail channel");
  const firstUid = nxIds[0];
  const idRead = await send("CSMailNxChangeStatus", { MailChannel: 1, IsOneKey: false, OpMailIds: [firstUid], MailNxChange: 1 });
  const chg = await waitFor(function (f) { return f.cSerialId === idRead && f.name === "SCMailNxChangeRespV2"; }, 5000);
  const readObj = (chg.obj.QueryMails || {})[String(firstUid)];
  console.log("SCMailNxChangeRespV2: changed=" + (chg.obj.MailIds || []).length + " read=" + (readObj ? readObj.ReadStatus : "?"));
  if (!readObj || Number(readObj.ReadStatus) !== 1) throw new Error("bad NX mail read");

  // 14) world map: enter -> scene nodes -> search -> move
  const idEnter = await send("CSEnterMapReq", { X: 15, Y: 15 });
  const em = await waitFor(function (f) { return f.cSerialId === idEnter && f.name === "SCEnterMapResp"; }, 5000);
  const scene = await waitFor(function (f) { return f.cSerialId === idEnter && f.name === "SCNotifySceneMessages"; }, 5000);
  const msgs = scene.obj.messages || [];
  const resNodes = msgs.filter(function (m) { return m.SCMapNodeUpdate && m.SCMapNodeUpdate.MapNodeType === 3; });
  const npcNodes = msgs.filter(function (m) { return m.SCMapNodeUpdate && m.SCMapNodeUpdate.MapNodeType === 2; });
  console.log("SCEnterMapResp: pos=(" + em.obj.X + "," + em.obj.Y + ") world=" + (em.obj.WorldInfo ? em.obj.WorldInfo.VirtualWorldId : "?") + " nodes=" + msgs.length + " res=" + resNodes.length + " npc=" + npcNodes.length);
  if (!em.obj.WorldInfo || msgs.length < 10 || resNodes.length < 5 || npcNodes.length < 5) throw new Error("bad world map scene");
  const idSearch = await send("CSMapSearch", { Type: 1 });
  const ms = await waitFor(function (f) { return f.cSerialId === idSearch && f.name === "SCMapSearch"; }, 5000);
  console.log("SCMapSearch: node=" + ms.obj.NodeId + " pos=(" + ms.obj.X + "," + ms.obj.Y + ") points=" + (ms.obj.Points || []).length);
  if (!(Number(ms.obj.NodeId) > 0)) throw new Error("bad map search");
  const idMove = await send("CSMapPlayerMove", { X: 16, Y: 16 });
  const mv = await waitFor(function (f) { return f.cSerialId === idMove && f.name === "SCMapPlayerMove"; }, 5000);
  console.log("SCMapPlayerMove: pos=(" + mv.obj.X + "," + mv.obj.Y + ")");
  if (Number(mv.obj.X) !== 16) throw new Error("bad map move");

  // 14b) march preview: server-authoritative travel time and energy cost
  const idCost = await send("CSSlgGetArmyTimeCostReq", {
    TargetX: ms.obj.X, TargetY: ms.obj.Y, ArmyType: 35, TargetNodeId: ms.obj.NodeId
  });
  const cost = await waitFor(function (f) { return f.cSerialId === idCost && f.name === "SCSlgGetArmyTimeCostResp"; }, 5000);
  console.log("SCSlgGetArmyTimeCostResp: totalTime=" + cost.obj.TotalTime + " costEnergy=" + cost.obj.CostEnergy);
  if (!(Number(cost.obj.TotalTime) >= 3000)) throw new Error("bad march time cost");
  if (Number(cost.obj.CostEnergy) !== 20) throw new Error("bad march energy cost");

  const idPrev = await send("CSArmyGoToBattlePreviewReq", {
    ArmyType: 35, FormationType: 0, ResNodeX: ms.obj.X, ResNodeY: ms.obj.Y, ResNodePersistId: ms.obj.NodeId
  });
  const prev = await waitFor(function (f) { return f.cSerialId === idPrev && f.name === "SCArmyGoToBattlePreviewResp"; }, 5000);
  console.log("SCArmyGoToBattlePreviewResp: cp=" + prev.obj.CombatScore + " speed=" + prev.obj.FinalMoveSpeed + " gather=" + prev.obj.GatherSpeed);
  if (!(Number(prev.obj.CombatScore) > 0) || !(Number(prev.obj.FinalMoveSpeed) > 0) || !(Number(prev.obj.GatherSpeed) > 0)) {
    throw new Error("bad army preview");
  }

  // 14c) gather march: SETOUT -> EXPLOITING -> RETURN -> delete, with real loot
  const energyBefore = itemCount(15);
  const totalBefore = itemTotal(15);
  const idGather = await send("CSArmyGoToBattleReq", {
    TargetX: ms.obj.X, TargetY: ms.obj.Y, TargetPersistId: ms.obj.NodeId, ArmyType: 35
  });
  const gresp = await waitFor(function (f) { return f.cSerialId === idGather && f.name === "SCArmyGoToBattleResp"; }, 5000);
  const gArmy = (gresp.obj.ArmyInfoList || [])[0] || {};
  if (!gArmy.SlgArmyId) throw new Error("bad gather march response");
  await waitFor(function (f) {
    if (f.name !== "SCItemListResp" || !f.obj) return false;
    const hit = (f.obj.ItemList || []).find(function (it) { return Number(it.ItemId) === 15; });
    return (hit ? Number(hit.Count) : 0) === energyBefore - 20;
  }, 5000);
  console.log("gather march: armyId=" + gArmy.SlgArmyId + " energy=" + energyBefore + "->" + itemCount(15));

  const setout = await waitForProgress(gArmy.SlgArmyId, 1, 5000);
  console.log("SETOUT progress: endTs=" + setout.EndTsMillis + " total=" + setout.OriginalTotalTime);
  if (!(Number(setout.EndTsMillis) > Date.now() - 1000)) throw new Error("bad setout progress");

  const exploit = await waitForProgress(gArmy.SlgArmyId, 11, 15000);
  console.log("EXPLOITING progress: carry=" + exploit.MaxExploitAmount + " speed=" + exploit.CurrExploitSpeed);
  if (!(Number(exploit.MaxExploitAmount) > 0)) throw new Error("bad gather progress");

  const returning = await waitForProgress(gArmy.SlgArmyId, 2, 20000);
  console.log("RETURN progress: amount=" + returning.CurrExploitAmount + " endTs=" + returning.EndTsMillis);
  if (!(Number(returning.CurrExploitAmount) > 0)) throw new Error("gather produced nothing");

  await waitForDelete(gArmy.SlgArmyId, 25000);
  const totalAfter = itemTotal(15);
  console.log("gather settled: itemTotal " + totalBefore + "->" + totalAfter);
  if (!(totalAfter > totalBefore)) throw new Error("gather loot not delivered");

  // 14d) monster battle: real fight result, monster removed, loot delivered
  const npcNode = (npcNodes[0] || {}).SCMapNodeUpdate;
  const idAtk = await send("CSArmyGoToBattleReq", {
    TargetX: npcNode.X, TargetY: npcNode.Y, TargetPersistId: npcNode.Id, ArmyType: 1
  });
  const aresp = await waitFor(function (f) { return f.cSerialId === idAtk && f.name === "SCArmyGoToBattleResp"; }, 5000);
  const atkArmyId = ((aresp.obj.ArmyInfoList || [])[0] || {}).SlgArmyId;
  console.log("battle march: armyId=" + atkArmyId + " node=" + npcNode.Id);
  if (!atkArmyId) throw new Error("bad battle march response");
  const battle = await waitFor(function (f) {
    if (f.name !== "SCNotifySceneMessages") return false;
    return (f.obj.messages || []).some(function (m) {
      return m.SCMapArmyBattleResultNtf && Number(m.SCMapArmyBattleResultNtf.ArmyId) === Number(atkArmyId);
    });
  }, 15000);
  const result = (battle.obj.messages || []).find(function (m) {
    return m.SCMapArmyBattleResultNtf && Number(m.SCMapArmyBattleResultNtf.ArmyId) === Number(atkArmyId);
  }).SCMapArmyBattleResultNtf;
  console.log("battle result: win=" + result.IsWin + " node=" + result.NodeId + " pos=(" + result.PosX + "," + result.PosY + ")");
  if (!result.IsWin) throw new Error("battle lost");
  const atkReturn = await waitForProgress(atkArmyId, 2, 10000);
  console.log("battle return: endTs=" + atkReturn.EndTsMillis);
  await waitForDelete(atkArmyId, 25000);

  // 14e) recall: an army can be called back mid-march and still comes home
  const aliveRes = resNodes
    .map(function (n) { return n.SCMapNodeUpdate; })
    .filter(function (n) {
      if (!n || Number(n.Id) === Number(ms.obj.NodeId)) return false;
      const info = n.MapResInfo || {};
      return !(Number(info.NextRefreshTime) > Date.now());
    });
  const resNode2 = aliveRes[0] || (resNodes[1] || {}).SCMapNodeUpdate;
  const idRecallMarch = await send("CSArmyGoToBattleReq", {
    TargetX: resNode2.X, TargetY: resNode2.Y, TargetPersistId: resNode2.Id, ArmyType: 35
  });
  const rresp = await waitFor(function (f) { return f.cSerialId === idRecallMarch && f.name === "SCArmyGoToBattleResp"; }, 5000);
  const rArmyId = ((rresp.obj.ArmyInfoList || [])[0] || {}).SlgArmyId;
  if (!rArmyId) {
    // 所有资源点都还在重�?CD 里时跳过召回检查（不把环境状态当成回归）�?
    console.log("SKIP recall check: no alive resource node");
  } else {
    const idRecall = await send("CSArmyRecallReq", { FormationType: 0 });
    const recall = await waitFor(function (f) { return f.cSerialId === idRecall && f.name === "SCArmyRecallResp"; }, 5000);
    console.log("SCArmyRecallResp: armies=" + (recall.obj.ArmyInfoList || []).length);
    await waitForProgress(rArmyId, 2, 5000);
  }
  await waitForDelete(rArmyId, 20000);
  console.log("recall settled: army " + rArmyId + " returned");

  // 14f) free energy claim reports the next slot
  const idFree = await send("CSClaimSlgFreeEnergyReq", {});
  const free = await waitFor(function (f) { return f.cSerialId === idFree && f.name === "SCClaimSlgFreeEnergyResp"; }, 5000);
  console.log("SCClaimSlgFreeEnergyResp: next=" + free.obj.NextFreeEnergyClaimTime);
  if (!(Number(free.obj.NextFreeEnergyClaimTime) > Date.now())) throw new Error("bad free energy slot");

  // 15) auxiliary client state: KV storage, map watch, personal info
  const idKv = await send("CSUpdateKVStorageReq", { RoleId: 1, KVs: { test_key: "test_value" } });
  const kv = await waitFor(function (f) { return f.cSerialId === idKv && f.name === "SCUpdateKVStorageResp"; }, 5000);
  console.log("SCUpdateKVStorageResp: kvs=" + (kv.obj.KVs || []).length + " value=" + ((kv.obj.KVs || [])[0] || {}).Value);
  if (!(kv.obj.KVs || []).length) throw new Error("bad kv storage");
  const idWatch = await send("CSWatchMapReq", { X: 16, Y: 16, Vwid: 1 });
  const watch = await waitFor(function (f) { return f.cSerialId === idWatch && f.name === "SCWatchMapResp"; }, 5000);
  console.log("SCWatchMapResp: pos=(" + watch.obj.X + "," + watch.obj.Y + ") vwid=" + watch.obj.Vwid);
  if (Number(watch.obj.Vwid) < 1) throw new Error("bad watch map");
  const idPinfo = await send("CSPersonalInfoReq", { RoleId: 1 });
  const pinfo = await waitFor(function (f) { return f.cSerialId === idPinfo && f.name === "SCPersonalInfoResp"; }, 5000);
  console.log("SCPersonalInfoResp: infos=" + (pinfo.obj.PersonalInfos || []).length + " name=" + ((pinfo.obj.PersonalInfos || [])[0] || {}).Name);
  if (!(pinfo.obj.PersonalInfos || []).length) throw new Error("bad personal info");
  const idBo = await send("CSUpdateBattleObjectReq", { battleTypeId: 1, battleStageId: 2 });
  const uresp = await waitFor(function (f) { return f.cSerialId === idBo && f.name === "SCUpdateBattleObjectResp"; }, 5000);
  console.log("SCUpdateBattleObjectResp: type=" + uresp.obj.battleTypeId);

  // ---- 宗门悬赏：接�?/ 完成 / 领奖结算 ----
  const idDRefresh = await send("CSRefreshDelegationReq", {});
  const drefresh = await waitFor(function (f) { return f.cSerialId === idDRefresh && f.name === "SCRefreshDelegationResp"; }, 5000);
  const dlist = drefresh.obj.DelegationInfos || [];
  console.log("SCRefreshDelegationResp: tasks=" + dlist.length);
  if (dlist.length < 1) throw new Error("delegation board empty");
  const d0 = dlist.filter(function (t) { return t.Status === 0; })[0] || dlist[0];
  const idDStart = await send("CSStartDelegationReq", { Id: d0.Id, TaskId: d0.TaskId, Fairys: [], Apperentices: [] });
  const dstartResp = await waitFor(function (f) { return f.cSerialId === idDStart && f.name === "SCDelegationPersonalInfoResp"; }, 5000);
  const dStarted = (dstartResp.obj.DelegationInfos || []).filter(function (t) { return t.Id === d0.Id; })[0];
  console.log("delegation start: task=" + d0.TaskId + " status=" + (dStarted && dStarted.Status) + " end=" + (dStarted && dStarted.EndTsMs));
  if (!dStarted || dStarted.Status !== 1 || !dStarted.EndTsMs) throw new Error("delegation start failed");
  const idDComp = await send("CSCompleteDelegationReq", { Id: [d0.Id] });
  const dcomp = await waitFor(function (f) { return f.cSerialId === idDComp && f.name === "SCCompleteDelegationResp"; }, 5000);
  console.log("SCCompleteDelegationResp: items=" + (dcomp.obj.Items || []).length + " logs=" + (dcomp.obj.Logs || []).length);
  if (!(dcomp.obj.Items || []).length) throw new Error("delegation complete gave no rewards");
  const dg = await waitFor(function (f) { return f.cSerialId === idDComp && f.name === "SCDelegationPersonalInfoResp"; }, 5000);
  const dRemaining = dg.obj.DelegationInfos || [];
  console.log("delegation after complete: tasks=" + dRemaining.length);
  if (dRemaining.some(function (t) { return t.Id === d0.Id; })) throw new Error("delegation task not removed after complete");

  // ---- 域外天魔：活动信�?/ 挑战 / 排行 / 奖励 / 捐献 ----
  const idBossAct = await send("CSQueryGvGBossActInfoReq", {});
  const bossAct = await waitFor(function (f) { return f.cSerialId === idBossAct && f.name === "SCQueryGvGBossActInfoResp"; }, 5000);
  console.log("SCQueryGvGBossActInfoResp: status=" + bossAct.obj.Status + " remain=" + bossAct.obj.RemainAttackCount + " boss=" + bossAct.obj.BossId);
  if (!(Number(bossAct.obj.BossId) > 0)) throw new Error("bad gvg boss act info");
  const idBossInfo = await send("CSGvgGuildBossQueryInfoReq", { Vmid: 0 });
  const bossInfo = await waitFor(function (f) { return f.cSerialId === idBossInfo && f.name === "SCGvgGuildBossQueryInfoResp"; }, 5000);
  console.log("SCGvgGuildBossQueryInfoResp: hard=" + bossInfo.obj.HardLevel + " damage=" + bossInfo.obj.GuildTotalDamage + " conf=" + bossInfo.obj.HardConfId);
  if (!(Number(bossInfo.obj.HardConfId) > 0)) throw new Error("bad gvg boss info");
  const idBossFight = await send("CSGvgGuildBossLaunchBattleReq", { Vmid: 0 });
  const bossDmg = await waitFor(function (f) { return f.cSerialId === idBossFight && f.name === "SCNotifyGvGBossMaxRecordUpdate"; }, 5000);
  console.log("SCNotifyGvGBossMaxRecordUpdate: damage=" + bossDmg.obj.Damage + " boss=" + bossDmg.obj.BossId);
  if (!(Number(bossDmg.obj.Damage) > 0)) throw new Error("boss attack produced no damage");
  const bossAfter = await waitFor(function (f) { return f.cSerialId === idBossFight && f.name === "SCQueryGvGBossActInfoResp"; }, 5000);
  if (!(Number(bossAfter.obj.TodayAttackCount) >= 1)) throw new Error("boss attack count not persisted");
  const idBossRank = await send("CSQueryGvGBossRankListReq", { cnt: 10, startIdx: 0 });
  const bossRank = await waitFor(function (f) { return f.cSerialId === idBossRank && f.name === "SCQueryGvGBossRankListResp"; }, 5000);
  console.log("SCQueryGvGBossRankListResp: rows=" + (bossRank.obj.RankList || []).length + " self=" + (bossRank.obj.SelfRank ? bossRank.obj.SelfRank.CurDamage : "?"));
  if (!(bossRank.obj.RankList || []).length) throw new Error("boss rank empty");
  const idBossRewardInfo = await send("CSQueryGvGBossRewardInfoReq", {});
  const bossRewardInfo = await waitFor(function (f) { return f.cSerialId === idBossRewardInfo && f.name === "SCQueryGvGBossRewardInfoResp"; }, 5000);
  console.log("SCQueryGvGBossRewardInfoResp: bosses=" + Object.keys(bossRewardInfo.obj.RewardMap || {}).length);
  if (!Object.keys(bossRewardInfo.obj.RewardMap || {}).length) throw new Error("boss reward map empty");
  const idBossReward = await send("CSGetGvGBossRewardReq", { RewardIdList: [10001], BossId: bossAct.obj.BossId });
  const bossReward = await waitFor(function (f) { return f.cSerialId === idBossReward && f.name === "SCGetGvGBossRewardResp"; }, 5000);
  console.log("SCGetGvGBossRewardResp: items=" + (bossReward.obj.Items || []).length);

  // ---- 仙门杂项：红�?/ 开服活�?/ 入盟推荐 ----
  const idRp = await send("CSRedPacketRecvUpdateReq", { RoleId: 1 });
  const rp = await waitFor(function (f) { return f.cSerialId === idRp && f.name === "SCRedPacketRecvUpdateResp"; }, 5000);
  console.log("SCRedPacketRecvUpdateResp: today=" + rp.obj.TodayRecvCnt);
  if (!(Number(rp.obj.TodayRecvCnt) >= 1)) throw new Error("red packet count not persisted");
  const idOsa = await send("CSGuildOpenServerActivityQueryReq", { GuildId: 1 });
  const osa = await waitFor(function (f) { return f.cSerialId === idOsa && f.name === "SCGuildOpenServerActivityQueryResp"; }, 5000);
  console.log("SCGuildOpenServerActivityQueryResp: total=" + osa.obj.TotalScore + " rank=" + osa.obj.SelfGuildCombatRank);
  const idJc = await send("CSGuildJoinCandidateQueryReq", {});
  const jc = await waitFor(function (f) { return f.cSerialId === idJc && f.name === "SCGuildJoinCandidateQueryResp"; }, 5000);
  console.log("SCGuildJoinCandidateQueryResp: weekly=" + jc.obj.WeeklyIncentiveScore);

  console.log("ALL PASS");
  socket.close();
  setTimeout(function () { process.exit(0); }, 300);
}

main().catch(function (e) {
  console.error("FAIL:", e.message);
  try {
    console.error("received:", received.map(function (f) {
      return f.name + "#" + f.cSerialId + (f.decodeError ? "(" + f.decodeError + ")" : "");
    }).join(", "));
  } catch (x) {}
  process.exit(1);
});

