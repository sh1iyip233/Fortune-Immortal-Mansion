"use strict";
/*
 * 造化仙府管理后台 REST API
 *
 * Mounted on the main HTTP server at /api/admin/*.
 * Unified JSON envelope: { ok: true, data } / { ok: false, error }.
 * All endpoints except POST /api/admin/login require a bearer admin token.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const paths = require("./paths");
const config = require("./config");
const store = require("./store");
const accounts = require("./accounts");
const chat = require("./chat");
const world = require("./world_state");
const vip = require("./vip_common");
const handlers = require("./handlers");
const adminAuth = require("./admin_auth");

const MAX_BODY_BYTES = 1024 * 1024;
const MAIN_CURRENCY_IDS = ["1", "2", "3", "4", "6", "15", "57", "40"];
const ADMIN_STATE_PATH = path.join(paths.DATA_DIR, "admin_state.json");
const ADMIN_AUDIT_PATH = path.join(paths.LOG_DIR, "admin_audit.jsonl");
const MAX_LOG_TAIL_BYTES = Math.max(256 * 1024, Number(process.env.ZH_ADMIN_LOG_SCAN_MB || 6) * 1024 * 1024);

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, obj) {
  if (res.writableEnded || res.headersSent) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function ok(res, data) {
  sendJson(res, 200, { ok: true, data: data });
}

function fail(res, status, error) {
  sendJson(res, status || 400, { ok: false, error: String(error || "请求失败") });
}

function failThrow(status, message) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

function safeDecode(s) {
  try { return decodeURIComponent(String(s || "")); } catch (e) { return String(s || ""); }
}

// Lightweight admin audit trail. Callers must never pass passwords or other
// secrets in `entry`; failures are swallowed so auditing cannot break a request.
function appendAdminAudit(entry) {
  try {
    fs.mkdirSync(path.dirname(ADMIN_AUDIT_PATH), { recursive: true });
    const rec = Object.assign({ time: Date.now() }, entry);
    fs.appendFileSync(ADMIN_AUDIT_PATH, JSON.stringify(rec) + "\n", "utf8");
  } catch (e) { /* best effort */ }
}

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + "." + process.pid + "." + Date.now() + "." + Math.floor(Math.random() * 100000) + ".tmp";
  const payload = JSON.stringify(obj, null, 2);
  fs.writeFileSync(tmp, payload, "utf8");
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (e) {
      if (attempt === 4) {
        try {
          fs.writeFileSync(filePath, payload, "utf8");
          try { fs.unlinkSync(tmp); } catch (e2) {}
          return;
        } catch (e3) {
          try { fs.unlinkSync(tmp); } catch (e4) {}
          throw e3;
        }
      }
    }
  }
}

function readJsonFileSafe(filePath, fallback) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed === undefined || parsed === null ? fallback : parsed;
  } catch (e) {
    return fallback;
  }
}

function clampInt(v, min, max, fallback) {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.floor(n);
  return Math.max(min, Math.min(max, i));
}

function parsePaging(urlObj, defaultSize, maxSize) {
  const sp = urlObj.searchParams;
  const pageSize = clampInt(sp.get("pageSize") || sp.get("limit"), 1, maxSize || 100, defaultSize || 20);
  const page = clampInt(sp.get("page"), 1, 1000000, 1);
  return { page: page, pageSize: pageSize, offset: (page - 1) * pageSize };
}

function readBody(req, maxBytes, cb) {
  let chunks = [];
  let total = 0;
  let done = false;
  function finish(err, obj) {
    if (done) return;
    done = true;
    cb(err, obj);
  }
  const len = Number(req.headers["content-length"]);
  if (Number.isFinite(len) && len > maxBytes) {
    finish({ status: 413, error: "请求体过大" });
    return;
  }
  req.on("data", function (chunk) {
    if (done) return;
    total += chunk.length;
    if (total > maxBytes) {
      chunks = [];
      finish({ status: 413, error: "请求体过大" });
      try { req.resume(); } catch (e) {}
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", function () {
    if (done) return;
    if (!total) return finish(null, {});
    try {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return finish(null, {});
      const obj = JSON.parse(text);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        return finish({ status: 400, error: "请求体必须是 JSON 对象" });
      }
      finish(null, obj);
    } catch (e) {
      finish({ status: 400, error: "请求体 JSON 格式错误" });
    }
  });
  req.on("error", function () {
    finish({ status: 400, error: "请求读取失败" });
  });
}

// ---------------------------------------------------------------------------
// Config table helpers (items / buildings / realms / localization)
// ---------------------------------------------------------------------------

let itemCfgMap = null;
let buildingCfgMap = null;
let realmCfgMap = null;
let locMap = null;

function ensureLoc() {
  if (locMap) return locMap;
  locMap = readJsonFileSafe(path.join(paths.CONFIG_TABLES_DIR, "localization_Chinese.json"), {});
  if (!locMap || typeof locMap !== "object") locMap = {};
  return locMap;
}

function ensureItemMap() {
  if (itemCfgMap) return itemCfgMap;
  itemCfgMap = new Map();
  try {
    const rows = config.table("item_tbitems");
    if (Array.isArray(rows)) rows.forEach(function (r) { itemCfgMap.set(Number(r.id), r); });
  } catch (e) { /* ignore */ }
  return itemCfgMap;
}

function ensureBuildingMap() {
  if (buildingCfgMap) return buildingCfgMap;
  buildingCfgMap = new Map();
  try {
    const rows = config.table("buidingv2_tbbuildingv2system");
    if (Array.isArray(rows)) rows.forEach(function (r) { buildingCfgMap.set(Number(r.id), r); });
  } catch (e) { /* ignore */ }
  return buildingCfgMap;
}

function ensureRealmMap() {
  if (realmCfgMap) return realmCfgMap;
  realmCfgMap = new Map();
  try {
    const rows = config.table("newrolev2_tbrolerealm");
    const loc = ensureLoc();
    if (Array.isArray(rows)) {
      rows.forEach(function (r) {
        const id = Number(r.id);
        const nm = loc[r.name] || r.name || ("境界" + id);
        realmCfgMap.set(id, String(nm));
      });
    }
  } catch (e) { /* ignore */ }
  return realmCfgMap;
}

function getRealmName(level) {
  const map = ensureRealmMap();
  return map.get(Number(level)) || ("境界" + (Number(level) || 1));
}

function itemInfo(id) {
  const iid = Number(id) || 0;
  const map = ensureItemMap();
  const row = map.get(iid);
  let nm = "";
  if (row) {
    const loc = ensureLoc();
    nm = loc[row.name] || row.name || "";
  }
  return {
    id: iid,
    name: nm ? String(nm) : ("物品#" + iid),
    icon: row ? String(row.icon || "") : "",
    type: row ? (Number(row.type) || 0) : 0
  };
}

function buildingName(id) {
  const map = ensureBuildingMap();
  const row = map.get(Number(id));
  if (!row) return "建筑#" + id;
  const loc = ensureLoc();
  return String(loc[row.name] || row.appoint_name && loc[row.appoint_name] || row.name || ("建筑#" + id));
}

function mainCurrencies(items) {
  const src = items && typeof items === "object" ? items : {};
  const out = {};
  MAIN_CURRENCY_IDS.forEach(function (id) { out[id] = Number(src[id]) || 0; });
  return out;
}

function itemListArray(st) {
  const items = st && st.items && typeof st.items === "object" ? st.items : {};
  return Object.keys(items)
    .map(function (k) { return { id: Number(k), count: Number(items[k]) || 0 }; })
    .filter(function (x) { return x.id > 0 && x.count > 0; })
    .sort(function (a, b) { return a.id - b.id; })
    .map(function (x) {
      const info = itemInfo(x.id);
      return { id: x.id, count: x.count, name: info.name, icon: info.icon, type: info.type };
    });
}

function itemListRaw(st) {
  const items = st && st.items && typeof st.items === "object" ? st.items : {};
  return Object.keys(items)
    .map(function (k) { return { ItemId: Number(k), Count: Number(items[k]) || 0 }; })
    .filter(function (it) { return it.ItemId > 0 && it.Count > 0; });
}

// ---------------------------------------------------------------------------
// VIP helpers (match client / vip_common calculation)
// ---------------------------------------------------------------------------

let vipLevelExpMap = null;

function vipLevelFromExp(exp) {
  try {
    return Number(vip.vipLevelInfo({ items: { "40": Number(exp) || 0 } }).level) || 0;
  } catch (e) {
    return 0;
  }
}

function ensureVipLevelExpMap() {
  if (vipLevelExpMap) return vipLevelExpMap;
  vipLevelExpMap = new Map();
  const candidates = [0];
  try {
    const rows = config.rawTable("vip_tbsystemvip") || [];
    if (Array.isArray(rows)) {
      rows.forEach(function (r) {
        const n = Number(r.exp);
        if (Number.isFinite(n) && n > 0) candidates.push(n);
      });
    }
  } catch (e) { /* ignore */ }
  candidates.push(2000000, 3000000, 10000000, 999999999);
  candidates.sort(function (a, b) { return a - b; });
  candidates.forEach(function (exp) {
    const lv = vipLevelFromExp(exp);
    if (lv > 0 && !vipLevelExpMap.has(lv)) vipLevelExpMap.set(lv, exp);
  });
  if (!vipLevelExpMap.has(1)) vipLevelExpMap.set(1, 0);
  return vipLevelExpMap;
}

function vipExpForLevel(target) {
  const map = ensureVipLevelExpMap();
  let maxLv = 0;
  map.forEach(function (_exp, lv) { if (lv > maxLv) maxLv = lv; });
  const want = clampInt(target, 0, maxLv || 15, 0);
  if (want <= 1) return 0;
  if (map.has(want)) return map.get(want);
  return map.get(maxLv) || 0;
}

// ---------------------------------------------------------------------------
// Combat score (must match server/lib/handlers.js playerCombatScore)
// ---------------------------------------------------------------------------

function calcCombatScore(s) {
  if (!s || typeof s !== "object") return 0;
  if (handlers && typeof handlers.playerCombatScore === "function") {
    try { return Math.max(1, Number(handlers.playerCombatScore(s)) || 0); } catch (e) {}
  }
  const p = s.player || {};
  let score = 1500 + (Number(p.level) || 1) * 200 + Math.max(0, (Number(p.realm) || 1) - 1) * 150;
  (s.fairies || []).forEach(function (f) {
    score += (Number(f.level) || 1) * 150 + (Number(f.star) || 1) * 40;
    score += Math.max(0, (Number(f.realm) || 1) - 1) * 80;
    score += (Number(f.honorLvl) || 0) * 50;
    score += (Number(f.talentUsedTokens) || 0) * 30;
    if (Number(f.weaponCfgId) > 0) score += (Number(f.weaponEnhLevel) || 1) * 40;
  });
  (s.gears || []).forEach(function (g) {
    if (Number(g.fairyCfgId) > 0) {
      score += (Number(g.level) || 1) * 60 + (Number(g.star) || 0) * 80 + (Number(g.stage) || 0) * 20;
    }
  });
  (s.artifacts || []).forEach(function (a) {
    score += (Number(a.star) || 1) * 300;
  });
  (s.pets || []).forEach(function (pet) {
    score += (Number(pet.level) || 1) * 40;
  });
  return Math.round(score);
}

// ---------------------------------------------------------------------------
// Accounts file helpers (shared disk format with accounts.js; live cache sync)
// ---------------------------------------------------------------------------

function loadAccountsFile() {
  const parsed = readJsonFileSafe(paths.ACCOUNTS_PATH, null);
  if (!parsed || typeof parsed !== "object") {
    return { version: 1, nextUserId: 10001, users: {} };
  }
  if (!parsed.users || typeof parsed.users !== "object") parsed.users = {};
  return parsed;
}

function saveAccountsFile(data) {
  atomicWriteJson(paths.ACCOUNTS_PATH, data);
}

function findAccountDiskByUsername(username) {
  const low = String(username || "").trim().toLowerCase();
  if (!low) return null;
  const data = loadAccountsFile();
  const keys = Object.keys(data.users || {});
  for (let i = 0; i < keys.length; i++) {
    const u = data.users[keys[i]];
    if (!u) continue;
    if (String(u.usernameLower || u.username || "").toLowerCase() === low) return u;
  }
  return null;
}

function findAccountDiskByUserId(userId) {
  const id = Number(userId) || 0;
  if (id <= 0) return null;
  const data = loadAccountsFile();
  if (data.users[String(id)]) return data.users[String(id)];
  const keys = Object.keys(data.users || {});
  for (let i = 0; i < keys.length; i++) {
    const u = data.users[keys[i]];
    if (u && Number(u.userId) === id) return u;
  }
  return null;
}

function buildAccountDiskMap() {
  const data = loadAccountsFile();
  const map = new Map();
  Object.keys(data.users || {}).forEach(function (k) {
    const u = data.users[k];
    if (u) map.set(String(Number(u.userId) || k), u);
  });
  return map;
}

function applyAccountPatchToLiveAndDisk(diskUser, patch) {
  // Load accounts.js live state first so its cached object is updated too;
  // later saveAccounts() calls from login/register will then keep our fields.
  let live = null;
  try { live = accounts.findUserByUsername(diskUser.username); } catch (e) { live = null; }
  if (live) Object.assign(live, patch);
  const data = loadAccountsFile();
  const key = Object.keys(data.users || {}).find(function (k) {
    const u = data.users[k];
    return u && (Number(u.userId) === Number(diskUser.userId) ||
      String(u.usernameLower || u.username || "").toLowerCase() === String(diskUser.username || "").toLowerCase());
  });
  if (key && data.users[key]) {
    Object.assign(data.users[key], patch);
    saveAccountsFile(data);
  } else if (live) {
    // Account existed in live cache but not on disk (extremely unlikely). Persist full live state if possible.
    saveAccountsFile(data);
  }
  return Object.assign(diskUser, patch);
}

function revokeUserTokens(userId) {
  const uid = Number(userId) || 0;
  if (uid <= 0) return 0;
  let revoked = 0;
  try {
    const ss = readJsonFileSafe(paths.SESSIONS_PATH, null);
    if (ss && typeof ss === "object") {
      Object.keys(ss.tokens || {}).forEach(function (t) {
        const rec = ss.tokens[t];
        if (rec && Number(rec.userId) === uid) {
          try { accounts.revokeToken(t); } catch (e) {}
          revoked++;
        }
      });
      Object.keys(ss.reLogin || {}).forEach(function (rid) {
        const rec = ss.reLogin[rid];
        if (rec && Number(rec.userId) === uid) {
          try { accounts.revokeReLoginToken(rid); } catch (e) {}
        }
      });
    }
  } catch (e) { /* best effort */ }
  return revoked;
}

function setAccountPassword(diskUser, newPassword) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(newPassword), Buffer.from(salt, "hex"), 64).toString("hex");
  const now = Date.now();
  const patch = { salt: salt, passwordHash: hash, passwordUpdatedAt: now };
  applyAccountPatchToLiveAndDisk(diskUser, patch);
  return patch;
}

function formatAccountSummary(u, rolesList, onlineSet) {
  const roles = Array.isArray(rolesList) ? rolesList : [];
  return {
    userId: Number(u.userId) || 0,
    username: u.username || "",
    nickname: u.nickname || "",
    createdAt: Number(u.createdAt) || 0,
    lastLoginAt: Number(u.lastLoginAt) || 0,
    banned: !!u.banned,
    banReason: u.banReason || "",
    bannedAt: Number(u.bannedAt) || 0,
    roleCount: roles.length,
    roles: roles.map(function (r) {
      return {
        roleId: r.roleId,
        serverId: r.serverId,
        saveKey: r.saveKey,
        name: r.name,
        level: r.level,
        realm: r.realm,
        combatPower: r.combatPower,
        vipLevel: r.vipLevel,
        online: onlineSet.has(r.roleId),
        lastLogin: r.lastLogin
      };
    })
  };
}

// ---------------------------------------------------------------------------
// Save summaries (cached by mtime + size)
// ---------------------------------------------------------------------------

const summaryCache = new Map(); // saveKey -> { mtimeMs, size, summary }

function buildSaveSummary(saveKey, st, userId, serverId) {
  const p = (st && st.player) || {};
  const items = st && st.items && typeof st.items === "object" ? st.items : {};
  let vipInfo = { level: 0, exp: Number(items["40"]) || 0 };
  try { vipInfo = vip.vipLevelInfo(st); } catch (e) {}
  const g = st && st.guild && typeof st.guild === "object" ? st.guild : null;
  const createdAt = Number(st && st.createdAt) || 0;
  const lastLogin = Number(st && st.lastLogin) || 0;
  const lastOffline = Number(p.lastOffline) || 0;
  const roleId = Number(p.roleId) || 0;
  return {
    saveKey: saveKey,
    userId: Number(userId) || Number(p.userId) || 0,
    serverId: Number(serverId) || Number(p.serverId) || 1,
    roleId: roleId,
    name: p.name || ("道友" + roleId),
    level: Number(p.level) || 1,
    realm: Number(p.realm) || 1,
    combatPower: calcCombatScore(st),
    vipLevel: Number(vipInfo.level) || 0,
    vipExp: Number(items["40"]) || 0,
    currencies: mainCurrencies(items),
    guildId: g ? (Number(g.id) || 0) : 0,
    guildName: g ? String(g.name || "") : "",
    lastLogin: lastLogin,
    lastOffline: lastOffline,
    lastActiveAt: Math.max(lastLogin, lastOffline, createdAt),
    createdAt: createdAt,
    playerBanned: !!(st && (st.banned || (p && p.banned))),
    mailCount: Array.isArray(st && st.mails) ? st.mails.length : 0,
    buildingCount: Array.isArray(st && st.buildings) ? st.buildings.length : 0,
    fairyCount: Array.isArray(st && st.fairies) ? st.fairies.length : 0,
    petCount: Array.isArray(st && st.pets) ? st.pets.length : 0,
    apprenticeCount: Array.isArray(st && st.apprentices) ? st.apprentices.length : 0
  };
}

function invalidateSummary(saveKey) {
  if (saveKey) summaryCache.delete(String(saveKey));
}

function getAllSummaries() {
  const dir = paths.SAVES_DIR;
  let files = [];
  try {
    if (fs.existsSync(dir)) files = fs.readdirSync(dir);
  } catch (e) { files = []; }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < files.length; i++) {
    const fn = files[i];
    const m = /^u_(\d+)_s_(\d+)\.json$/.exec(fn);
    if (!m) continue;
    const saveKey = fn.slice(0, -5);
    seen.add(saveKey);
    const fp = path.join(dir, fn);
    let stat;
    try { stat = fs.statSync(fp); } catch (e) { continue; }
    const hit = summaryCache.get(saveKey);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      out.push(hit.summary);
      continue;
    }
    try {
      const st = JSON.parse(fs.readFileSync(fp, "utf8"));
      const summary = buildSaveSummary(saveKey, st, Number(m[1]), Number(m[2]));
      summaryCache.set(saveKey, { mtimeMs: stat.mtimeMs, size: stat.size, summary: summary });
      out.push(summary);
    } catch (e) { /* skip corrupt save */ }
  }
  summaryCache.forEach(function (_v, k) {
    if (!seen.has(k)) summaryCache.delete(k);
  });
  return out;
}

function buildRoleMap(summaries) {
  const map = new Map();
  (summaries || []).forEach(function (s) {
    if (s.roleId > 0 && !map.has(s.roleId)) map.set(s.roleId, s);
  });
  return map;
}

function findRoleSummary(roleId) {
  const rid = Number(roleId) || 0;
  if (rid <= 0) return null;
  const list = getAllSummaries();
  for (let i = 0; i < list.length; i++) {
    if (list[i].roleId === rid) return list[i];
  }
  return null;
}

function toPlayerListItem(summary, acc, onlineSet) {
  return {
    roleId: summary.roleId,
    userId: summary.userId,
    saveKey: summary.saveKey,
    serverId: summary.serverId,
    username: acc ? (acc.username || "") : "",
    account: acc ? { userId: Number(acc.userId) || 0, username: acc.username || "", nickname: acc.nickname || "" } : null,
    name: summary.name,
    level: summary.level,
    realm: summary.realm,
    realmName: getRealmName(summary.realm),
    combatPower: summary.combatPower,
    vipLevel: summary.vipLevel,
    vipExp: summary.vipExp,
    currencies: summary.currencies,
    online: onlineSet.has(summary.roleId),
    guildId: summary.guildId,
    guildName: summary.guildName,
    banned: !!(acc && acc.banned) || summary.playerBanned,
    banReason: (acc && acc.banReason) || "",
    lastLogin: summary.lastLogin,
    lastOffline: summary.lastOffline,
    lastActiveAt: summary.lastActiveAt,
    createdAt: summary.createdAt,
    mailCount: summary.mailCount,
    buildingCount: summary.buildingCount,
    fairyCount: summary.fairyCount,
    petCount: summary.petCount,
    apprenticeCount: summary.apprenticeCount
  };
}

// ---------------------------------------------------------------------------
// Push frame builders
// ---------------------------------------------------------------------------

function buildRoleInfoUpdateFrame(st) {
  const p = (st && st.player) || {};
  let vf = { VipSignCount: 0, VipSignTime: 0, VipEndTime: 0 };
  try { vf = vip.roleVipFields(st); } catch (e) {}
  return {
    name: "SCRoleInfoUpdate",
    obj: {
      Role: {
        Name: p.name || "",
        HeadUrl: "",
        RealmQuestMask: 0,
        PassStage: 0,
        ProfessionId: Number(p.professionId) || 0,
        Sex: Number.isFinite(Number(p.sex)) ? Number(p.sex) : -1,
        IsChangeNameForbid: false,
        SetSexCount: 0,
        UnlockedQueueFairyPos: [],
        OrgServerId: Number(p.serverId) || 1,
        VipSignCount: vf.VipSignCount,
        VipSignTime: vf.VipSignTime,
        VipEndTime: vf.VipEndTime
      }
    }
  };
}

function buildItemListFrame(st) {
  return {
    name: "SCItemListResp",
    obj: {
      RoleId: Number(st && st.player && st.player.roleId) || 0,
      ItemList: itemListRaw(st)
    }
  };
}

function mailAttachmentsMap(m) {
  const out = {};
  const att = m && m.attachments && typeof m.attachments === "object" ? m.attachments : {};
  Object.keys(att).forEach(function (k) {
    const id = Number(k);
    const cnt = Number(att[k]);
    if (id > 0 && cnt > 0) out[String(id)] = cnt;
  });
  return out;
}

function buildMailListFrame(st) {
  const list = (Array.isArray(st && st.mails) ? st.mails : []).filter(function (m) { return m && !m.delStatus; }).map(function (m) {
    return {
      MailId: Number(m.mailUid || m.mailId) || 0,
      MailType: Number(m.mailType) || 0,
      SenderId: Number(m.senderId) || 0,
      SenderName: m.senderName || "",
      Status: m.attachStatus ? 2 : 0,
      Title: m.title || "",
      Content: m.content || "",
      Attachments: mailAttachmentsMap(m),
      CreateTime: Number(m.createTime) || 0,
      ExpireTime: Number(m.expireTime) || 0
    };
  });
  return {
    name: "SCMailListResp",
    obj: { RoleId: Number(st && st.player && st.player.roleId) || 0, Mails: list }
  };
}

function buildMailNxNotifyFrame(st) {
  const notRead = {}, notTake = {}, total = {};
  [0, 1, 2, 3, 4].forEach(function (ch) { notRead[ch] = 0; notTake[ch] = 0; total[ch] = 0; });
  (Array.isArray(st && st.mails) ? st.mails : []).forEach(function (m) {
    if (!m || m.delStatus) return;
    const ch = Number(m.channel) || 1;
    total[ch] = (total[ch] || 0) + 1;
    if (!m.readStatus) notRead[ch] = (notRead[ch] || 0) + 1;
    if (!m.attachStatus && Object.keys(mailAttachmentsMap(m)).length > 0) notTake[ch] = (notTake[ch] || 0) + 1;
  });
  return {
    name: "SCMailNxNotify",
    obj: { NotReadMailCnt: notRead, NotTakeMailCnt: notTake, TotalMailCnt: total }
  };
}

// ---------------------------------------------------------------------------
// Guild helpers (data/guilds.json + live handlers registry when loaded)
// ---------------------------------------------------------------------------

function loadGuildsFile() {
  const raw = readJsonFileSafe(paths.GUILDS_PATH, null);
  if (!raw || typeof raw !== "object") return { nextId: 1, guilds: {} };
  if (!raw.guilds || typeof raw.guilds !== "object") raw.guilds = {};
  return raw;
}

function saveGuildsFile(obj) {
  atomicWriteJson(paths.GUILDS_PATH, obj);
}

function guildPositionName(pos) {
  const key = Number(pos) || 0;
  const fallback = { 1: "盟主", 5: "副盟主", 6: "长老", 7: "长老", 8: "贤者", 9: "护法", 10: "精英", 12: "成员", 13: "成员", 14: "成员" };
  try {
    const rows = config.guildPositions ? config.guildPositions() : [];
    const row = rows.find(function (r) { return Number(r.id) === key; });
    if (row) {
      const loc = ensureLoc();
      const nm = loc[row.name];
      if (nm) return String(nm);
    }
  } catch (e) { /* ignore */ }
  return fallback[key] || ("职位" + key);
}

function guildSummaryFrom(g) {
  const members = Array.isArray(g && g.members) ? g.members : [];
  const pres = members.find(function (m) { return Number(m.roleId) === Number(g.presidentRoleId); }) ||
    members.find(function (m) { return Number(m.position) === 1; }) || members[0] || null;
  let tier = 0;
  try { tier = Number(config.guildLevelByExp(Number(g && g.exp) || 0)) || 0; } catch (e) { tier = 0; }
  const level = Math.max(Number(g && g.level) || 1, tier + 1, Number(g && g.hall && g.hall.level) || 1);
  let maxMembers = 50;
  try {
    const row = config.guildLevelRow(Math.max(0, level - 1));
    maxMembers = Number(row && row.member) || 50;
  } catch (e) { maxMembers = 50; }
  return {
    id: Number(g && g.id) || 0,
    name: (g && g.name) || "",
    simpleName: (g && g.simpleName) || String((g && g.name) || "").slice(0, 2),
    level: level,
    exp: Number(g && g.exp) || 0,
    funds: Number(g && g.hall && g.hall.material) || 0,
    hallLevel: Number(g && g.hall && g.hall.level) || 1,
    memberCount: members.length,
    maxMembers: maxMembers,
    presidentRoleId: Number(g && g.presidentRoleId) || 0,
    presidentName: pres ? String(pres.name || "") : "",
    notice: (g && g.notice) || "",
    innerNotice: (g && g.innerNotice) || "",
    needApprove: !!(g && g.needApprove),
    createTime: Number(g && g.createTime) || 0,
    flag: Number(g && g.flag) || 1,
    flagColor: Number(g && g.flagColor) || 0,
    joinTime: Number(g && g.joinTime) || 0
  };
}

function applyGuildPatch(g, patch) {
  if (!g || typeof g !== "object") return;
  if (patch.notice !== undefined) {
    g.notice = String(patch.notice === null ? "" : patch.notice).slice(0, 300);
  }
  if (patch.innerNotice !== undefined) {
    g.innerNotice = String(patch.innerNotice === null ? "" : patch.innerNotice).slice(0, 300);
  }
  if (!g.hall || typeof g.hall !== "object") {
    g.hall = { level: 1, material: 0, moveTimes: 0, moveRefreshMs: 0, posX: 0, posY: 0, status: 3 };
  }
  let exp = Number(g.exp) || 0;
  if (patch.exp !== undefined) {
    const ev = Number(patch.exp);
    if (!Number.isFinite(ev) || ev < 0) failThrow(400, "仙盟经验必须为非负整数");
    exp = Math.floor(ev);
  }
  if (patch.level !== undefined) {
    const lvRaw = Number(patch.level);
    if (!Number.isFinite(lvRaw) || lvRaw < 1 || lvRaw > 100) failThrow(400, "仙盟等级需为 1-100 的整数");
    const lv = Math.floor(lvRaw);
    let need = 0;
    try {
      const rows = config.guildLevels ? config.guildLevels() : [];
      const row = rows.find(function (r) { return Number(r.id) === lv - 1; });
      need = row ? (Number(row.exp) || 0) : 0;
    } catch (e) { need = 0; }
    if (patch.exp === undefined) exp = need;
    else exp = Math.max(exp, need);
    g.hall.level = lv;
  }
  g.exp = exp;
  let tier = 0;
  try { tier = Number(config.guildLevelByExp(exp)) || 0; } catch (e) { tier = 0; }
  g.level = Math.max(tier + 1, Number(g.hall.level) || 1);
  if (patch.funds !== undefined || patch.material !== undefined) {
    const fv = Number(patch.funds !== undefined ? patch.funds : patch.material);
    if (!Number.isFinite(fv) || fv < 0) failThrow(400, "仙盟资金必须为非负整数");
    g.hall.material = Math.floor(fv);
  }
}

function runHandlerOnSave(saveKey, name, body) {
  return store.runWithSave(saveKey, function () {
    const ctx = {
      log: function () {},
      journal: function () {},
      session: { saveKey: saveKey },
      ws: null
    };
    return handlers.handle(ctx, { name: name, body: body || {}, msgId: 0, cSerialId: 0 });
  });
}

function clearGuildRefInSave(saveKey, guildId) {
  try {
    const st = store.peekSave(saveKey);
    if (!st) return false;
    let changed = false;
    store.runWithSave(saveKey, function () {
      const cur = store.get() || st;
      if (cur.guild && Number(cur.guild.id) === Number(guildId)) { cur.guild = null; changed = true; }
      if (cur.guildApply && Number(cur.guildApply.guildId) === Number(guildId)) { cur.guildApply = null; changed = true; }
      if (changed) store.save();
    });
    if (changed) invalidateSummary(saveKey);
    return changed;
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Chat helpers
// ---------------------------------------------------------------------------

function loadChatFile() {
  const raw = readJsonFileSafe(paths.CHAT_DATA_PATH, null);
  if (!raw || typeof raw !== "object") return { nextMessageId: 1, channels: {} };
  return {
    nextMessageId: Number(raw.nextMessageId) || 1,
    channels: raw.channels && typeof raw.channels === "object" ? raw.channels : {}
  };
}

function loadAdminState() {
  const raw = readJsonFileSafe(ADMIN_STATE_PATH, null);
  const out = raw && typeof raw === "object" ? raw : {};
  if (!Array.isArray(out.deletedChatIds)) out.deletedChatIds = [];
  out.deletedChatIds = out.deletedChatIds.map(Number).filter(function (n) { return Number.isFinite(n) && n > 0; });
  return out;
}

function saveAdminState(st) {
  const out = Object.assign({}, st, { updatedAt: Date.now() });
  atomicWriteJson(ADMIN_STATE_PATH, out);
}

function deletedChatIdSet() {
  return new Set(loadAdminState().deletedChatIds);
}

function chatChannelLabel(channelId, channelType) {
  const cid = String(channelId || "");
  if (/_announce$/i.test(cid)) return "仙盟公告";
  if (/_activity$/i.test(cid)) return "活动频道";
  if (/^P\d+_/i.test(cid)) return "私聊";
  if (/guildId_/i.test(cid)) return "仙盟";
  if (/serverId_/i.test(cid)) return "世界";
  if (/fixed_bizName/i.test(cid)) return "系统频道";
  const map = { 1: "世界", 2: "仙盟", 3: "分组", 4: "私聊", 5: "系统", "-1": "私聊" };
  return map[String(Number(channelType))] || ("频道 " + (channelId || "未知"));
}

function chatMessageStats() {
  const cf = loadChatFile();
  const del = deletedChatIdSet();
  let total = 0;
  Object.keys(cf.channels).forEach(function (cid) {
    (cf.channels[cid] || []).forEach(function (m) {
      if (!del.has(Number(m && m.messageId))) total++;
    });
  });
  let sessions = 0;
  try { sessions = Number(chat.stats().sessions) || 0; } catch (e) { sessions = 0; }
  return { chatMessages: total, onlineChatSessions: sessions };
}

// ---------------------------------------------------------------------------
// Request log helpers
// ---------------------------------------------------------------------------

function readTailText(filePath, maxBytes) {
  const stat = fs.statSync(filePath);
  const size = Number(stat.size) || 0;
  if (!size) return { text: "", size: 0, truncated: false };
  const start = Math.max(0, size - maxBytes);
  const len = size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(filePath, "r");
  try {
    let read = 0;
    while (read < len) {
      const n = fs.readSync(fd, buf, read, len - read, start + read);
      if (!n) break;
      read += n;
    }
  } finally {
    try { fs.closeSync(fd); } catch (e) {}
  }
  let text = buf.toString("utf8");
  if (start > 0) {
    const idx = text.indexOf("\n");
    if (idx >= 0) text = text.slice(idx + 1);
  }
  return { text: text, size: size, truncated: start > 0 };
}

function requestLogPath() {
  return path.join(paths.LOG_DIR, "requests.jsonl");
}

function parseLogLines(text) {
  const out = [];
  if (!text) return out;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === "object") out.push(obj);
    } catch (e) { /* skip malformed line */ }
  }
  return out;
}

function logEntryRoleIds(entry) {
  const out = [];
  let budget = 400;
  function walk(v, depth) {
    if (!v || typeof v !== "object" || depth > 5 || budget <= 0) return;
    if (Array.isArray(v)) {
      const lim = Math.min(v.length, 40);
      for (let i = 0; i < lim && budget > 0; i++) walk(v[i], depth + 1);
      return;
    }
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length && budget > 0; i++) {
      budget--;
      const k = keys[i];
      const val = v[k];
      if (/^(roleid|role_id|senderid|sender_roleid|targetroleid|target_roleid|userid|ownerid)$/i.test(k)) {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0 && out.indexOf(n) < 0) out.push(n);
      }
      if (val && typeof val === "object") walk(val, depth + 1);
    }
  }
  if (entry && typeof entry === "object") {
    if (Number(entry.roleId) > 0) out.push(Number(entry.roleId));
    walk(entry.body, 0);
  }
  return out;
}

function logEntryActiveRoleId(entry) {
  const b = entry && entry.body;
  if (!b || typeof b !== "object") return 0;
  const candidates = [
    b.RoleId, b.RoleID, b.roleId, b.UserId, b.SenderId,
    b.RoleSimple && b.RoleSimple.RoleId,
    b.SelfRole && b.SelfRole.RoleSimple && b.SelfRole.RoleSimple.RoleId,
    b.RoleInfo && b.RoleInfo.RoleId,
    b.Self && b.Self.RoleId,
    b.player && b.player.roleId
  ];
  for (let i = 0; i < candidates.length; i++) {
    const n = Number(candidates[i]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const ids = logEntryRoleIds(entry);
  return ids.length ? ids[0] : 0;
}

// ---------------------------------------------------------------------------
// Log overview stats (cached briefly)
// ---------------------------------------------------------------------------

let overviewLogCache = { stamp: "", at: 0, data: null };

function buildOverviewLogStats() {
  const fp = requestLogPath();
  let stat = null;
  try { stat = fs.statSync(fp); } catch (e) { stat = null; }
  const stamp = stat ? (stat.size + ":" + stat.mtimeMs) : "none";
  const now = Date.now();
  if (overviewLogCache.data && overviewLogCache.stamp === stamp && (now - overviewLogCache.at) < 5000) {
    return overviewLogCache.data;
  }
  let entries = [];
  let fileSize = stat ? Number(stat.size) || 0 : 0;
  if (stat && fileSize > 0) {
    try {
      const tail = readTailText(fp, MAX_LOG_TAIL_BYTES);
      entries = parseLogLines(tail.text);
    } catch (e) { entries = []; }
  }
  const intervalMs = 5 * 60 * 1000;
  const bucketCount = 12;
  const endBucketStart = Math.floor(now / intervalMs) * intervalMs;
  const winStart = endBucketStart - (bucketCount - 1) * intervalMs;
  const buckets = [];
  for (let i = 0; i < bucketCount; i++) {
    buckets.push({ ts: winStart + i * intervalMs, requests: 0, roles: new Set() });
  }
  let c2s = 0, s2c = 0;
  const msgCounts = new Map();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const dir = String(e.dir || "").toLowerCase();
    if (dir === "c2s") c2s++;
    else if (dir === "s2c") s2c++;
    const msgName = e.req || e.res || (e.push ? "push" : "unknown");
    msgCounts.set(msgName, (msgCounts.get(msgName) || 0) + 1);
    const t = Number(e.t) || 0;
    if (t >= winStart && t <= now + 60000) {
      const idx = Math.floor((t - winStart) / intervalMs);
      if (idx >= 0 && idx < bucketCount) {
        buckets[idx].requests++;
        const rid = logEntryActiveRoleId(e);
        if (rid > 0) buckets[idx].roles.add(rid);
      }
    }
  }
  const topMessages = Array.from(msgCounts.entries())
    .map(function (kv) { return { name: kv[0], count: kv[1] }; })
    .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name); })
    .slice(0, 12);
  function fmtTime(ts) {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
  }
  const data = {
    totalRequests: entries.length,
    c2s: c2s,
    s2c: s2c,
    topMessages: topMessages,
    scannedLines: entries.length,
    activityTrend: {
      intervalMinutes: 5,
      windowMinutes: 60,
      points: buckets.map(function (b) {
        return {
          time: fmtTime(b.ts),
          ts: b.ts,
          requests: b.requests,
          activePlayers: b.roles.size
        };
      })
    }
  };
  overviewLogCache = { stamp: stamp, at: now, data: data };
  return data;
}

// ---------------------------------------------------------------------------
// Item / currency body parsers
// ---------------------------------------------------------------------------

function parsePositiveItemMap(body, aliases) {
  const map = new Map();
  let touched = false;
  function addEntry(idRaw, countRaw) {
    const id = Number(idRaw);
    const count = Number(countRaw);
    if (!Number.isFinite(id) || !Number.isInteger(id) || id <= 0 || id > 1000000000) {
      failThrow(400, "无效的物品/货币 ID: " + idRaw);
    }
    if (!Number.isFinite(count) || !Number.isInteger(count) || count <= 0 || count > 1e12) {
      failThrow(400, "物品/货币数量必须为正整数");
    }
    map.set(id, (map.get(id) || 0) + count);
  }
  function collect(source) {
    if (source === undefined || source === null) return;
    if (Array.isArray(source)) {
      source.forEach(function (it) {
        if (Array.isArray(it)) {
          addEntry(it[0], it[1]);
        } else if (it && typeof it === "object") {
          const id = it.id !== undefined ? it.id : (it.itemId !== undefined ? it.itemId : it.currencyId);
          const count = it.count !== undefined ? it.count : (it.num !== undefined ? it.num : (it.amount !== undefined ? it.amount : it.value));
          addEntry(id, count);
        } else {
          failThrow(400, "物品/货币条目格式错误");
        }
      });
    } else if (typeof source === "object") {
      Object.keys(source).forEach(function (k) { addEntry(k, source[k]); });
    } else {
      failThrow(400, "物品/货币格式错误");
    }
  }
  (aliases || []).forEach(function (k) {
    if (body && body[k] !== undefined && body[k] !== null) {
      touched = true;
      collect(body[k]);
    }
  });
  return { map: map, touched: touched };
}

function normalizeMailAttachments(body) {
  const parsed = parsePositiveItemMap(body, ["attachments", "attachmentList", "items", "currencies"]);
  const out = {};
  parsed.map.forEach(function (count, id) { out[String(id)] = count; });
  return out;
}

function parsePositiveItemIdList(raw) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === "string") list = raw.split(/[,\s]+/);
  else if (raw !== undefined && raw !== null) list = [raw];
  const out = [];
  const seen = new Set();
  list.forEach(function (x) {
    const id = Number(x);
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// Router factory
// ---------------------------------------------------------------------------

module.exports = function createAdminApi(api) {
  const apiCtx = api || {};

  function pushFramesToRole(roleId, frames) {
    if (typeof apiCtx.pushToRole !== "function") return 0;
    try { return apiCtx.pushToRole(Number(roleId) || 0, frames); } catch (e) { return 0; }
  }

  function pushFramesToAll(frames) {
    if (typeof apiCtx.pushToAll !== "function") return 0;
    try { return apiCtx.pushToAll(frames); } catch (e) { return 0; }
  }

  function getOnlineSet() {
    const set = new Set();
    try {
      const arr = typeof apiCtx.getOnlinePlayers === "function" ? apiCtx.getOnlinePlayers() : [];
      arr.forEach(function (p) {
        const rid = Number(p && p.roleId) || 0;
        if (rid > 0) set.add(rid);
      });
    } catch (e) { /* ignore */ }
    return set;
  }

  function checkLoginBan(username) {
    const uname = String(username || "").trim();
    if (!uname) return null;
    let u = null;
    try { u = accounts.findUserByUsername(uname); } catch (e) { u = null; }
    if (!u) return null;
    return { banned: !!u.banned, reason: u.banReason || "" };
  }

  // ---- handlers ----

  function sendLogin(res, body) {
    const r = adminAuth.login(body);
    if (!r.ok) return fail(res, r.status, r.error);
    return ok(res, r.data);
  }

  function sendOverview(res) {
    const summaries = getAllSummaries();
    const roleMap = buildRoleMap(summaries);
    const accountMap = buildAccountDiskMap();
    const onlineEntries = apiCtx && typeof apiCtx.getOnlinePlayers === "function" ? apiCtx.getOnlinePlayers() : [];
    const onlineDedup = new Map();
    onlineEntries.forEach(function (e) {
      const key = e.saveKey || ("role:" + (Number(e.roleId) || 0));
      const sum = roleMap.get(Number(e.roleId)) || summaries.find(function (s) { return s.saveKey === e.saveKey; });
      const rid = Number(e.roleId) || (sum && sum.roleId) || 0;
      const acc = (sum && accountMap.get(String(sum.userId))) || accountMap.get(String(Number(e.userId) || 0));
      const entry = {
        roleId: rid,
        userId: Number(e.userId) || (sum && sum.userId) || 0,
        username: (acc && acc.username) || e.username || "",
        name: (sum && sum.name) || e.nickname || e.username || ("道友" + rid),
        level: sum ? sum.level : 1,
        realm: sum ? sum.realm : 1,
        realmName: getRealmName(sum ? sum.realm : 1),
        combatPower: sum ? sum.combatPower : 0,
        vipLevel: sum ? sum.vipLevel : 0,
        serverId: Number(e.serverId) || (sum && sum.serverId) || 1,
        saveKey: e.saveKey || (sum && sum.saveKey) || ""
      };
      if (!onlineDedup.has(key)) onlineDedup.set(key, entry);
    });
    const onlinePlayers = Array.from(onlineDedup.values());
    const accountsData = loadAccountsFile();
    const guildsData = loadGuildsFile();
    const chatStats = chatMessageStats();
    const mem = process.memoryUsage();
    const logStats = buildOverviewLogStats();

    const realmCounts = new Map();
    const vipCounts = new Map();
    summaries.forEach(function (s) {
      realmCounts.set(s.realm, (realmCounts.get(s.realm) || 0) + 1);
      const vl = Number(s.vipLevel) || 0;
      vipCounts.set(vl, (vipCounts.get(vl) || 0) + 1);
    });
    const realms = Array.from(realmCounts.entries())
      .sort(function (a, b) { return Number(a[0]) - Number(b[0]); })
      .map(function (kv) { return { realm: Number(kv[0]), name: getRealmName(kv[0]), count: kv[1] }; });
    const vipLevels = Array.from(vipCounts.entries())
      .sort(function (a, b) { return Number(a[0]) - Number(b[0]); })
      .map(function (kv) { return { level: Number(kv[0]), count: kv[1] }; });

    const startedAt = Number(apiCtx.startedAt) || (Date.now() - Math.round(process.uptime() * 1000));
    const uptimeSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const round2 = function (n) { return Math.round(n * 100) / 100; };

    return ok(res, {
      server: {
        startedAt: startedAt,
        uptimeSec: uptimeSec,
        port: paths.PORT,
        host: paths.HOST,
        panelPort: paths.PANEL_PORT,
        nodeVersion: process.version,
        pid: process.pid
      },
      memory: {
        rss: mem.rss,
        heapTotal: mem.heapTotal,
        heapUsed: mem.heapUsed,
        external: mem.external,
        arrayBuffers: mem.arrayBuffers || 0,
        rssMB: round2(mem.rss / 1024 / 1024),
        heapTotalMB: round2(mem.heapTotal / 1024 / 1024),
        heapUsedMB: round2(mem.heapUsed / 1024 / 1024)
      },
      stats: {
        onlinePlayers: onlinePlayers.length,
        totalAccounts: Object.keys(accountsData.users || {}).length,
        totalPlayers: summaries.length,
        totalGuilds: Object.keys(guildsData.guilds || {}).length,
        chatMessages: chatStats.chatMessages,
        onlineChatSessions: chatStats.onlineChatSessions
      },
      onlinePlayers: onlinePlayers,
      requestStats: {
        totalRequests: logStats.totalRequests,
        c2s: logStats.c2s,
        s2c: logStats.s2c,
        topMessages: logStats.topMessages,
        scannedLines: logStats.scannedLines
      },
      activityTrend: logStats.activityTrend,
      distribution: {
        realms: realms,
        vipLevels: vipLevels
      }
    });
  }

  function sendAccountsList(res, urlObj) {
    const sp = urlObj.searchParams;
    const q = String(sp.get("q") || sp.get("search") || "").trim().toLowerCase();
    const bannedFilter = sp.get("banned");
    const sort = String(sp.get("sort") || "userId").toLowerCase();
    const order = String(sp.get("order") || "desc").toLowerCase() === "asc" ? 1 : -1;
    const paging = parsePaging(urlObj, 20, 100);
    const summaries = getAllSummaries();
    const rolesByUser = new Map();
    summaries.forEach(function (s) {
      const k = String(s.userId);
      if (!rolesByUser.has(k)) rolesByUser.set(k, []);
      rolesByUser.get(k).push(s);
    });
    const onlineSet = getOnlineSet();
    const data = loadAccountsFile();
    let users = Object.keys(data.users || {}).map(function (k) { return data.users[k]; }).filter(Boolean);
    if (q) {
      users = users.filter(function (u) {
        return String(u.userId || "").toLowerCase().indexOf(q) >= 0 ||
          String(u.username || "").toLowerCase().indexOf(q) >= 0 ||
          String(u.nickname || "").toLowerCase().indexOf(q) >= 0;
      });
    }
    if (bannedFilter === "true" || bannedFilter === "1") {
      users = users.filter(function (u) { return !!u.banned; });
    } else if (bannedFilter === "false" || bannedFilter === "0") {
      users = users.filter(function (u) { return !u.banned; });
    }
    function sortVal(u) {
      if (sort === "username") return String(u.username || "").toLowerCase();
      if (sort === "createdat") return Number(u.createdAt) || 0;
      if (sort === "lastloginat") return Number(u.lastLoginAt) || 0;
      if (sort === "rolecount") return (rolesByUser.get(String(u.userId)) || []).length;
      return Number(u.userId) || 0;
    }
    users.sort(function (a, b) {
      const va = sortVal(a), vb = sortVal(b);
      if (va < vb) return -1 * order;
      if (va > vb) return 1 * order;
      return (Number(b.userId) || 0) - (Number(a.userId) || 0);
    });
    const total = users.length;
    const totalPages = Math.max(1, Math.ceil(total / paging.pageSize));
    const slice = users.slice(paging.offset, paging.offset + paging.pageSize);
    const items = slice.map(function (u) {
      const roles = rolesByUser.get(String(Number(u.userId))) || [];
      return formatAccountSummary(u, roles, onlineSet);
    });
    return ok(res, {
      items: items,
      total: total,
      page: paging.page,
      pageSize: paging.pageSize,
      totalPages: totalPages
    });
  }

  function sendPlayersList(res, urlObj) {
    const sp = urlObj.searchParams;
    const q = String(sp.get("q") || sp.get("search") || "").trim().toLowerCase();
    const onlineParam = String(sp.get("online") !== null ? sp.get("online") : (sp.get("status") || "")).toLowerCase();
    const sort = String(sp.get("sort") || "roleId").toLowerCase();
    const order = String(sp.get("order") || "asc").toLowerCase() === "desc" ? -1 : 1;
    const paging = parsePaging(urlObj, 20, 100);
    const summaries = getAllSummaries().filter(function (s) { return s.roleId > 0; });
    const accountMap = buildAccountDiskMap();
    const onlineSet = getOnlineSet();
    let rows = summaries.map(function (s) { return { summary: s, acc: accountMap.get(String(s.userId)) || null }; });
    if (onlineParam === "true" || onlineParam === "1" || onlineParam === "online") {
      rows = rows.filter(function (r) { return onlineSet.has(r.summary.roleId); });
    } else if (onlineParam === "false" || onlineParam === "0" || onlineParam === "offline") {
      rows = rows.filter(function (r) { return !onlineSet.has(r.summary.roleId); });
    }
    if (q) {
      rows = rows.filter(function (r) {
        const s = r.summary, a = r.acc;
        return String(s.roleId).indexOf(q) >= 0 ||
          String(s.name || "").toLowerCase().indexOf(q) >= 0 ||
          String(s.saveKey || "").toLowerCase().indexOf(q) >= 0 ||
          (a && String(a.username || "").toLowerCase().indexOf(q) >= 0) ||
          (a && String(a.nickname || "").toLowerCase().indexOf(q) >= 0) ||
          String(s.guildName || "").toLowerCase().indexOf(q) >= 0;
      });
    }
    function sortVal(s) {
      if (sort === "level") return s.level;
      if (sort === "realm") return s.realm;
      if (sort === "combatpower" || sort === "combat") return s.combatPower;
      if (sort === "viplevel" || sort === "vip") return s.vipLevel;
      if (sort === "lastactiveat" || sort === "lastactive") return s.lastActiveAt;
      if (sort === "name") return String(s.name || "").toLowerCase();
      return s.roleId;
    }
    rows.sort(function (a, b) {
      const va = sortVal(a.summary), vb = sortVal(b.summary);
      if (va < vb) return -1 * order;
      if (va > vb) return 1 * order;
      return a.summary.roleId - b.summary.roleId;
    });
    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / paging.pageSize));
    const items = rows.slice(paging.offset, paging.offset + paging.pageSize).map(function (r) {
      return toPlayerListItem(r.summary, r.acc, onlineSet);
    });
    return ok(res, {
      items: items,
      total: total,
      page: paging.page,
      pageSize: paging.pageSize,
      totalPages: totalPages
    });
  }

  function sendPlayerDetail(res, roleId) {
    const rid = Number(roleId);
    if (!Number.isFinite(rid) || rid <= 0) return fail(res, 400, "无效的角色 ID");
    const sum = findRoleSummary(rid);
    if (!sum) return fail(res, 404, "角色不存在");
    const st = store.peekSave(sum.saveKey);
    if (!st) return fail(res, 404, "角色存档读取失败");
    const p = st.player || {};
    const items = st.items && typeof st.items === "object" ? st.items : {};
    const acc = findAccountDiskByUserId(sum.userId);
    const online = getOnlineSet().has(rid);
    let vipLevel = sum.vipLevel;
    try { vipLevel = Number(vip.vipLevelInfo(st).level) || 0; } catch (e) {}
    const buildings = (Array.isArray(st.buildings) ? st.buildings : []).map(function (b) {
      return {
        id: Number(b.id) || 0,
        name: buildingName(b.id),
        level: Number(b.level) || 1,
        upgradeEnd: Number(b.upgradeEnd) || 0,
        lastCollect: Number(b.lastCollect) || 0,
        fairiesCount: Array.isArray(b.fairys) ? b.fairys.length : 0,
        apprenticesCount: Array.isArray(b.apprentices) ? b.apprentices.length : 0,
        modules: b.modules && typeof b.modules === "object" ? b.modules : {}
      };
    });
    const realmLevel = Number(p.realm) || 1;
    const g = st.guild && typeof st.guild === "object" ? st.guild : null;
    let guildInfo = null;
    if (g) {
      let level = Number(g.level) || 1;
      try { level = Math.max(level, Number(config.guildLevelByExp(Number(g.exp) || 0)) + 1, Number(g.hall && g.hall.level) || 1); } catch (e) {}
      guildInfo = { id: Number(g.id) || 0, name: g.name || "", level: level, notice: g.notice || "" };
    }
    const vipState = st.vip && typeof st.vip === "object" ? st.vip : {};
    const banned = !!(acc && acc.banned) || !!(st.banned || p.banned);
    return ok(res, {
      roleId: sum.roleId,
      userId: sum.userId,
      saveKey: sum.saveKey,
      serverId: sum.serverId,
      online: online,
      banned: banned,
      banReason: (acc && acc.banReason) || p.banReason || "",
      account: acc ? {
        userId: Number(acc.userId) || 0,
        username: acc.username || "",
        nickname: acc.nickname || "",
        createdAt: Number(acc.createdAt) || 0,
        lastLoginAt: Number(acc.lastLoginAt) || 0,
        banned: !!acc.banned,
        banReason: acc.banReason || ""
      } : null,
      profile: {
        roleId: sum.roleId,
        name: p.name || "",
        level: Number(p.level) || 1,
        realm: realmLevel,
        realmName: getRealmName(realmLevel),
        sex: Number.isFinite(Number(p.sex)) ? Number(p.sex) : -1,
        professionId: Number(p.professionId) || 0,
        combatPower: calcCombatScore(st),
        vipLevel: vipLevel,
        vipExp: Number(items["40"]) || 0,
        createTime: Number(p.createTime) || Number(st.createdAt) || 0,
        lastLogin: Number(st.lastLogin) || 0,
        lastOffline: Number(p.lastOffline) || 0,
        serverId: sum.serverId,
        guildId: g ? (Number(g.id) || 0) : 0,
        guildName: g ? String(g.name || "") : ""
      },
      currencies: mainCurrencies(items),
      items: itemListArray(st),
      buildings: buildings,
      realm: { level: realmLevel, name: getRealmName(realmLevel) },
      vip: {
        level: vipLevel,
        exp: Number(items["40"]) || 0,
        signCount: Number(vipState.signCount) || 0,
        endTimeMs: Number(vipState.endTimeMs) || 0
      },
      fairies: Array.isArray(st.fairies) ? st.fairies : [],
      gears: Array.isArray(st.gears) ? st.gears : [],
      artifacts: Array.isArray(st.artifacts) ? st.artifacts : [],
      pets: Array.isArray(st.pets) ? st.pets : [],
      apprentices: Array.isArray(st.apprentices) ? st.apprentices : [],
      guild: guildInfo,
      mailCount: Array.isArray(st.mails) ? st.mails.length : 0,
      rawSave: st
    });
  }

  function sendPatchPlayer(res, roleId, body) {
    const rid = Number(roleId);
    if (!Number.isFinite(rid) || rid <= 0) return fail(res, 400, "无效的角色 ID");
    const sum = findRoleSummary(rid);
    if (!sum) return fail(res, 404, "角色不存在");
    const saveKey = sum.saveKey;
    const userId = sum.userId;
    const serverId = sum.serverId;
    const st = store.peekSave(saveKey);
    if (!st) return fail(res, 404, "角色存档读取失败");
    const allowed = ["name", "nickname", "level", "realm", "vipLevel", "banned", "banReason", "reason", "currencyDeltas", "currencyDelta", "itemsDelta"];
    const hasField = allowed.some(function (k) { return Object.prototype.hasOwnProperty.call(body || {}, k); });
    if (!hasField) return fail(res, 400, "没有可更新的字段");

    const updated = [];
    let banChange = null;
    let accRec = findAccountDiskByUserId(userId);
    const reasonRaw = body.banReason !== undefined ? body.banReason : body.reason;

    // Validate every field up-front so a rejected request never leaves the
    // cached in-memory save partially mutated.
    const validated = {};
    if (body.name !== undefined || body.nickname !== undefined) {
      const nm = String(body.name !== undefined ? body.name : body.nickname).trim();
      if (!nm) return fail(res, 400, "角色昵称不能为空");
      if (nm.length > 16) return fail(res, 400, "角色昵称最长 16 个字符");
      validated.name = nm;
    }
    if (body.level !== undefined) {
      const lv = Number(body.level);
      if (!Number.isFinite(lv) || lv < 1 || lv > 9999) return fail(res, 400, "等级需为 1-9999 的整数");
      validated.level = Math.floor(lv);
    }
    if (body.realm !== undefined) {
      let maxRealm = 33;
      try { maxRealm = Math.max(1, Number(config.roleRealmMax && config.roleRealmMax()) || 33); } catch (e) {}
      const rv = Number(body.realm);
      if (!Number.isFinite(rv) || rv < 1 || rv > maxRealm) return fail(res, 400, "境界需为 1-" + maxRealm + " 的整数");
      validated.realm = Math.floor(rv);
    }
    if (body.vipLevel !== undefined) {
      const target = Number(body.vipLevel);
      if (!Number.isFinite(target) || target < 0) return fail(res, 400, "VIP 等级格式错误");
      validated.vipExp = vipExpForLevel(target);
    }
    const deltaRaw = body.currencyDeltas !== undefined ? body.currencyDeltas
      : (body.currencyDelta !== undefined ? body.currencyDelta : body.itemsDelta);
    if (deltaRaw !== undefined) {
      if (!deltaRaw || typeof deltaRaw !== "object" || Array.isArray(deltaRaw)) {
        return fail(res, 400, "货币增减格式错误");
      }
      const deltas = {};
      const keys = Object.keys(deltaRaw);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const id = Number(k);
        const delta = Number(deltaRaw[k]);
        if (!Number.isFinite(id) || !Number.isInteger(id) || id <= 0) return fail(res, 400, "无效的物品/货币 ID: " + k);
        if (!Number.isFinite(delta) || !Number.isInteger(delta)) return fail(res, 400, "货币增减必须为整数: " + k);
        deltas[String(id)] = (deltas[String(id)] || 0) + delta;
      }
      validated.currencyDeltas = deltas;
    }
    if (body.banned !== undefined) {
      validated.banned = !!body.banned;
    }

    let hudBefore = null;
    store.runWithSave(saveKey, function () {
      const cur = store.get() || st;
      try {
        hudBefore = {
          items: handlers.itemCountsSnapshot(cur),
          combatKey: handlers.combatMapKey(handlers.roleCombatMap(cur)),
          propsKey: JSON.stringify(handlers.rolePropsObj(cur))
        };
      } catch (e) { hudBefore = null; }
      if (!cur.player || typeof cur.player !== "object") cur.player = {};
      if (validated.name !== undefined) {
        const old = cur.player.name || "";
        if (validated.name !== old) {
          cur.player.name = validated.name;
          updated.push({ field: "name", from: old, to: validated.name });
        }
      }
      if (validated.level !== undefined) {
        const old = Number(cur.player.level) || 1;
        if (validated.level !== old) {
          cur.player.level = validated.level;
          updated.push({ field: "level", from: old, to: validated.level });
        }
      }
      if (validated.realm !== undefined) {
        const old = Number(cur.player.realm) || 1;
        if (validated.realm !== old) {
          cur.player.realm = validated.realm;
          updated.push({ field: "realm", from: old, to: validated.realm });
        }
      }
      if (validated.vipExp !== undefined) {
        if (!cur.items || typeof cur.items !== "object") cur.items = {};
        const oldExp = Number(cur.items["40"]) || 0;
        const oldLv = vipLevelFromExp(oldExp);
        const newLv = vipLevelFromExp(validated.vipExp);
        if (validated.vipExp > 0) cur.items["40"] = validated.vipExp;
        else delete cur.items["40"];
        updated.push({ field: "vipLevel", from: oldLv, to: newLv });
      }
      if (validated.currencyDeltas !== undefined) {
        if (!cur.items || typeof cur.items !== "object") cur.items = {};
        Object.keys(validated.currencyDeltas).forEach(function (idKey) {
          const delta = validated.currencyDeltas[idKey];
          const oldVal = Number(cur.items[idKey]) || 0;
          const newVal = Math.max(0, oldVal + delta);
          if (newVal > 0) cur.items[idKey] = newVal;
          else delete cur.items[idKey];
          updated.push({ field: "currency:" + idKey, from: oldVal, to: newVal });
        });
      }
      if (validated.banned !== undefined) {
        const banned = validated.banned;
        if (accRec) {
          banChange = { banned: banned, reason: reasonRaw !== undefined ? String(reasonRaw).slice(0, 200) : (accRec.banReason || "") };
        } else {
          const oldB = !!(cur.banned || cur.player.banned);
          cur.banned = banned;
          cur.player.banned = banned;
          if (banned) cur.player.banReason = String(reasonRaw || "").slice(0, 200);
          else delete cur.player.banReason;
          if (oldB !== banned) updated.push({ field: "banned", from: oldB, to: banned });
        }
      }
      if (updated.length) store.save();
    });

    if (banChange) {
      const oldBanned = !!accRec.banned;
      applyAccountPatchToLiveAndDisk(accRec, {
        banned: banChange.banned,
        banReason: banChange.banned ? banChange.reason : "",
        bannedAt: banChange.banned ? Date.now() : 0,
        banUpdatedAt: Date.now()
      });
      updated.push({ field: "banned", from: oldBanned, to: banChange.banned });
      if (banChange.banned) {
        revokeUserTokens(userId);
        if (apiCtx && typeof apiCtx.kickUser === "function") {
          try { apiCtx.kickUser(userId, 2); } catch (e) {}
        }
      }
      accRec = findAccountDiskByUserId(userId) || accRec;
    }

    if (updated.length) invalidateSummary(saveKey);
    const onlineSet = getOnlineSet();
    const online = onlineSet.has(rid);
    if (online && updated.length) {
      const after = store.peekSave(saveKey) || st;
      const frames = [buildRoleInfoUpdateFrame(after)];
      try {
        if (hudBefore) {
          const deltas = handlers.diffItemCounts(hudBefore.items, handlers.itemCountsSnapshot(after));
          if (deltas.length) frames.push({ name: "SCItemChangeResp", obj: { RoleId: rid, DeltaList: deltas } });
        }
      } catch (e) {}
      frames.push(buildItemListFrame(after));
      try {
        const afterCombat = handlers.roleCombatMap(after);
        if (hudBefore && handlers.combatMapKey(afterCombat) !== hudBefore.combatKey) {
          frames.push({ name: "SCRoleCombatResp", obj: { CombatDic: afterCombat } });
        }
        const afterProps = handlers.rolePropsObj(after);
        if (hudBefore && JSON.stringify(afterProps) !== hudBefore.propsKey) {
          frames.push({ name: "SCPropUpdate", obj: { Props: afterProps } });
        }
      } catch (e) {}
      pushFramesToRole(rid, frames);
    }
    const fresh = store.peekSave(saveKey) || st;
    const summary = buildSaveSummary(saveKey, fresh, userId, serverId);
    const acc = findAccountDiskByUserId(userId);
    return ok(res, {
      roleId: rid,
      saveKey: saveKey,
      player: toPlayerListItem(summary, acc, onlineSet),
      updated: updated,
      online: online
    });
  }

  function sendGrant(res, roleId, body) {
    const rid = Number(roleId);
    if (!Number.isFinite(rid) || rid <= 0) return fail(res, 400, "无效的角色 ID");
    const sum = findRoleSummary(rid);
    if (!sum) return fail(res, 404, "角色不存在");
    const parsed = parsePositiveItemMap(body, ["items", "currencies", "grants", "rewards"]);
    if (body && body.itemId !== undefined) {
      const id = Number(body.itemId);
      const count = Number(body.count !== undefined ? body.count : (body.amount !== undefined ? body.amount : body.num));
      if (!Number.isFinite(id) || !Number.isInteger(id) || id <= 0) failThrow(400, "无效的物品/货币 ID");
      if (!Number.isFinite(count) || !Number.isInteger(count) || count <= 0) failThrow(400, "发放数量必须为正整数");
      parsed.map.set(id, (parsed.map.get(id) || 0) + count);
      parsed.touched = true;
    }
    if (!parsed.touched || parsed.map.size === 0) return fail(res, 400, "请提供要发放的物品或货币");

    const saveKey = sum.saveKey;
    const st = store.peekSave(saveKey);
    if (!st) return fail(res, 404, "角色存档读取失败");
    const granted = [];
    let hudBefore = null;
    store.runWithSave(saveKey, function () {
      const cur = store.get() || st;
      try {
        hudBefore = {
          items: handlers.itemCountsSnapshot(cur),
          combatKey: handlers.combatMapKey(handlers.roleCombatMap(cur)),
          propsKey: JSON.stringify(handlers.rolePropsObj(cur))
        };
      } catch (e) { hudBefore = null; }
      if (!cur.items || typeof cur.items !== "object") cur.items = {};
      parsed.map.forEach(function (count, id) {
        const key = String(id);
        const old = Number(cur.items[key]) || 0;
        const freshVal = old + count;
        if (freshVal > 0) cur.items[key] = freshVal;
        granted.push({ id: id, count: count, name: itemInfo(id).name, balance: freshVal });
      });
      store.save();
    });
    invalidateSummary(saveKey);
    const onlineSet = getOnlineSet();
    const online = onlineSet.has(rid);
    if (online) {
      const after = store.peekSave(saveKey) || st;
      const frames = [];
      try {
        if (hudBefore) {
          const deltas = handlers.diffItemCounts(hudBefore.items, handlers.itemCountsSnapshot(after));
          if (deltas.length) frames.push({ name: "SCItemChangeResp", obj: { RoleId: rid, DeltaList: deltas } });
        }
      } catch (e) {}
      frames.push(buildItemListFrame(after));
      try {
        const afterCombat = handlers.roleCombatMap(after);
        if (hudBefore && handlers.combatMapKey(afterCombat) !== hudBefore.combatKey) {
          frames.push({ name: "SCRoleCombatResp", obj: { CombatDic: afterCombat } });
        }
        const afterProps = handlers.rolePropsObj(after);
        if (hudBefore && JSON.stringify(afterProps) !== hudBefore.propsKey) {
          frames.push({ name: "SCPropUpdate", obj: { Props: afterProps } });
        }
      } catch (e) {}
      pushFramesToRole(rid, frames);
    }
    const freshState = store.peekSave(saveKey) || st;
    return ok(res, {
      roleId: rid,
      saveKey: saveKey,
      granted: granted,
      currencies: mainCurrencies(freshState.items),
      items: itemListArray(freshState),
      online: online
    });
  }

  function sendKickPlayer(res, roleId, body) {
    const rid = Number(roleId);
    if (!Number.isFinite(rid) || rid <= 0) return fail(res, 400, "无效的角色 ID");
    const sum = findRoleSummary(rid);
    if (!sum) return fail(res, 404, "角色不存在");
    let kicked = 0;
    if (apiCtx && typeof apiCtx.kickRole === "function") {
      try { kicked = Number(apiCtx.kickRole(rid, 2)) || 0; } catch (e) { kicked = 0; }
    }
    return ok(res, {
      roleId: rid,
      kicked: kicked,
      online: false,
      reason: body && body.reason ? String(body.reason) : "管理员踢下线"
    });
  }

  function sendAccountBan(res, username, body) {
    const uname = safeDecode(username);
    const u = findAccountDiskByUsername(uname);
    if (!u) return fail(res, 404, "账号不存在");
    const banned = body && body.banned !== undefined ? !!body.banned : true;
    const reason = body && body.reason !== undefined ? String(body.reason).slice(0, 200) : (banned ? "" : "");
    const patch = {
      banned: banned,
      banReason: banned ? reason : "",
      bannedAt: banned ? Date.now() : 0,
      banUpdatedAt: Date.now()
    };
    applyAccountPatchToLiveAndDisk(u, patch);
    if (banned) {
      revokeUserTokens(u.userId);
      if (apiCtx && typeof apiCtx.kickUser === "function") {
        try { apiCtx.kickUser(Number(u.userId), 2); } catch (e) {}
      }
    }
    const summaries = getAllSummaries().filter(function (s) { return Number(s.userId) === Number(u.userId); });
    const fresh = findAccountDiskByUserId(u.userId) || u;
    return ok(res, {
      account: formatAccountSummary(fresh, summaries, getOnlineSet())
    });
  }

  function sendAccountResetPassword(res, username, body, actor) {
    const uname = safeDecode(username);
    const u = findAccountDiskByUsername(uname);
    if (!u) return fail(res, 404, "账号不存在");
    let pwd = body && body.password !== undefined ? body.password
      : (body && body.newPassword !== undefined ? body.newPassword : undefined);
    let generated = false;
    if (pwd === undefined || pwd === null || pwd === "") {
      pwd = crypto.randomBytes(9).toString("base64url").slice(0, 12);
      generated = true;
    }
    if (typeof pwd !== "string" || pwd.length < 6 || pwd.length > 128) {
      return fail(res, 400, "密码长度需为 6-128 位");
    }
    setAccountPassword(u, pwd);
    revokeUserTokens(u.userId);
    if (apiCtx && typeof apiCtx.kickUser === "function") {
      try { apiCtx.kickUser(Number(u.userId), 2); } catch (e) {}
    }
    appendAdminAudit({
      action: "account.reset-password",
      actor: actor || adminAuth.adminUsername(),
      target: u.username,
      userId: Number(u.userId) || 0,
      result: "success",
      generated: generated
    });
    return ok(res, {
      username: u.username,
      userId: Number(u.userId) || 0,
      password: pwd,
      generated: generated,
      message: generated ? "已生成随机新密码" : "密码重置成功"
    });
  }

  function sendMail(res, body) {
    const b = body || {};
    const title = typeof b.title === "string" ? b.title.trim() : "";
    const content = typeof b.content === "string" ? b.content : "";
    if (!title) return fail(res, 400, "邮件标题不能为空");
    if (title.length > 100) return fail(res, 400, "邮件标题最长 100 个字符");
    if (!content || !content.trim()) return fail(res, 400, "邮件正文不能为空");
    if (content.length > 4000) return fail(res, 400, "邮件正文最长 4000 个字符");
    const senderName = typeof b.senderName === "string" && b.senderName.trim() ? b.senderName.trim().slice(0, 32) : "系统";
    const expireDays = clampInt(b.expireDays, 1, 365, 30);
    const attachments = normalizeMailAttachments(b);
    const all = b.all === true || b.target === "all" || b.target === "all_players";
    let roleIds = [];
    if (all) {
      roleIds = getAllSummaries().map(function (s) { return s.roleId; }).filter(function (n) { return n > 0; });
    } else {
      roleIds = parsePositiveItemIdList(b.roleIds !== undefined ? b.roleIds : (b.targets !== undefined ? b.targets : b.roleId));
    }
    if (!roleIds.length) return fail(res, 400, "请指定接收邮件的角色 ID 列表，或选择全服发送");

    const summaries = getAllSummaries();
    const roleMap = buildRoleMap(summaries);
    const onlineSet = getOnlineSet();
    const now = Date.now();
    const expireTime = now + expireDays * 86400 * 1000;
    let sent = 0;
    const failed = [];
    roleIds.forEach(function (rid) {
      const sum = roleMap.get(rid);
      if (!sum) {
        failed.push({ roleId: rid, error: "角色不存在" });
        return;
      }
      try {
        const saveKey = sum.saveKey;
        const st = store.peekSave(saveKey);
        if (!st) {
          failed.push({ roleId: rid, error: "存档读取失败" });
          return;
        }
        let newMail = null;
        store.runWithSave(saveKey, function () {
          const cur = store.get() || st;
          if (!Array.isArray(cur.mails)) cur.mails = [];
          let maxUid = 0;
          cur.mails.forEach(function (m) {
            if (!m || typeof m !== "object") return;
            maxUid = Math.max(maxUid, Number(m.mailUid) || 0, Number(m.mailId) || 0);
          });
          newMail = {
            mailUid: maxUid + 1,
            channel: 1,
            mailType: 1,
            senderId: 0,
            senderName: senderName,
            readStatus: 0,
            attachStatus: 0,
            delStatus: 0,
            title: title,
            content: content,
            attachments: attachments,
            createTime: now,
            expireTime: expireTime,
            contentArgs: "{}",
            cfgId: 0
          };
          cur.mails.push(newMail);
          store.save();
        });
        invalidateSummary(saveKey);
        sent++;
        if (onlineSet.has(rid)) {
          const freshSt = store.peekSave(saveKey) || st;
          pushFramesToRole(rid, [buildMailListFrame(freshSt), buildMailNxNotifyFrame(freshSt)]);
        }
      } catch (e) {
        failed.push({ roleId: rid, error: e.message || "发送失败" });
      }
    });
    return ok(res, {
      sent: sent,
      totalTargets: roleIds.length,
      failed: failed
    });
  }

  function sendBroadcast(res, body) {
    const b = body || {};
    const content = typeof b.content === "string" ? b.content.trim() : "";
    if (!content) return fail(res, 400, "公告内容不能为空");
    if (content.length > 2000) return fail(res, 400, "公告内容最长 2000 个字符");
    const senderName = typeof b.senderName === "string" && b.senderName.trim() ? b.senderName.trim().slice(0, 32) : "系统公告";
    let type = String(b.type || "both").toLowerCase();
    if (["chat", "marquee", "both", "all"].indexOf(type) < 0) type = "both";
    const channelType = Number(b.channelType) > 0 ? Number(b.channelType) : 1;
    let channelId = b.channelId ? String(b.channelId) : "";
    if (!channelId) {
      try { channelId = chat.worldChannelId(1, 1); } catch (e) { channelId = "C1_serverId_1"; }
    }
    const now = Date.now();
    let rec = null;
    try {
      const fakeCtx = {
        log: function () {},
        journal: function () {},
        session: { roleId: 999999, userId: 0, serverId: 1 }
      };
      rec = chat.publishGameMessage(fakeCtx, { CommonPart: { channelType: channelType, channelId: channelId, content: content } }, {
        channelType: channelType,
        channelId: channelId,
        content: content,
        type: 1
      });
      if (rec && typeof rec === "object") {
        rec.senderUserId = 0;
        rec.senderName = senderName;
        rec.senderGuildId = "";
        rec.senderGuildName = "";
        rec.serverTime = rec.serverTime || now;
        try { chat.persistNow(); } catch (e) { /* ignore */ }
      }
    } catch (e) {
      rec = null;
    }
    if (!rec) {
      // Fallback: write directly into data/chat.json world channel.
      const cf = loadChatFile();
      if (!Array.isArray(cf.channels[channelId])) cf.channels[channelId] = [];
      const list = cf.channels[channelId];
      rec = {
        messageId: Number(cf.nextMessageId) || 1,
        channelType: channelType,
        channelId: channelId,
        content: content,
        type: 1,
        sendLocalTime: now,
        senderUserId: 0,
        gameType: 0,
        serverId: 1,
        receiverId: 0,
        anchorType: 0,
        extra: "",
        serverTime: now,
        messageIndex: list.length,
        senderName: senderName,
        senderGuildId: "",
        senderGuildName: ""
      };
      cf.nextMessageId = (Number(cf.nextMessageId) || 1) + 1;
      list.push(rec);
      if (list.length > 200) list.splice(0, list.length - 200);
      atomicWriteJson(paths.CHAT_DATA_PATH, cf);
    }
    let onlineNotified = 0;
    if (type !== "chat") {
      const frames = [{
        name: "SCNotifyMarqueeMsg",
        obj: {
          Infos: [{
            Id: now,
            CfgId: 0,
            Param: [content],
            StartTimeSec: Math.floor(now / 1000),
            EndTimeSec: Math.floor(now / 1000) + 600,
            ChannelType: 1,
            Limit: 1,
            Interval: 0,
            FromId: 0
          }]
        }
      }];
      onlineNotified = pushFramesToAll(frames);
    }
    return ok(res, {
      messageId: rec ? Number(rec.messageId) || 0 : 0,
      content: content,
      senderName: senderName,
      channelId: channelId,
      onlineNotified: onlineNotified,
      timestamp: now
    });
  }

  function sendGuildsList(res, urlObj) {
    const sp = urlObj.searchParams;
    const q = String(sp.get("q") || sp.get("search") || "").trim().toLowerCase();
    const paging = parsePaging(urlObj, 20, 100);
    const file = loadGuildsFile();
    let list = Object.keys(file.guilds || {}).map(function (k) { return file.guilds[k]; }).filter(Boolean);
    list = list.map(guildSummaryFrom);
    if (q) {
      list = list.filter(function (g) {
        return String(g.id).indexOf(q) >= 0 ||
          String(g.name || "").toLowerCase().indexOf(q) >= 0 ||
          String(g.presidentName || "").toLowerCase().indexOf(q) >= 0 ||
          String(g.notice || "").toLowerCase().indexOf(q) >= 0;
      });
    }
    list.sort(function (a, b) { return b.level - a.level || a.id - b.id; });
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / paging.pageSize));
    return ok(res, {
      items: list.slice(paging.offset, paging.offset + paging.pageSize),
      total: total,
      page: paging.page,
      pageSize: paging.pageSize,
      totalPages: totalPages
    });
  }

  function sendGuildDetail(res, guildId) {
    const gid = Number(guildId);
    if (!Number.isFinite(gid) || gid <= 0) return fail(res, 400, "无效的仙盟 ID");
    const file = loadGuildsFile();
    const g = file.guilds[String(gid)];
    if (!g) return fail(res, 404, "仙盟不存在");
    const summary = guildSummaryFrom(g);
    const onlineSet = getOnlineSet();
    const members = (Array.isArray(g.members) ? g.members : []).map(function (m) {
      const rid = Number(m.roleId) || 0;
      const pos = Number(m.position) || 12;
      return {
        roleId: rid,
        name: m.name || "",
        position: pos,
        positionName: guildPositionName(pos),
        joinTimestamp: Number(m.joinTimestamp) || 0,
        battleScore: Number(m.battleScore) || 0,
        realm: Number(m.realm) || 1,
        professionId: Number(m.professionId) || 0,
        sex: Number.isFinite(Number(m.sex)) ? Number(m.sex) : -1,
        online: onlineSet.has(rid)
      };
    });
    return ok(res, {
      guild: Object.assign({}, summary, {
        appliesCount: Array.isArray(g.applies) ? g.applies.length : 0
      }),
      members: members
    });
  }

  function sendGuildPatch(res, guildId, body) {
    const gid = Number(guildId);
    if (!Number.isFinite(gid) || gid <= 0) return fail(res, 400, "无效的仙盟 ID");
    const file = loadGuildsFile();
    const g0 = file.guilds[String(gid)];
    if (!g0) return fail(res, 404, "仙盟不存在");
    const allowed = ["notice", "innerNotice", "level", "exp", "funds", "material"];
    const hasField = allowed.some(function (k) { return Object.prototype.hasOwnProperty.call(body || {}, k); });
    if (!hasField) return fail(res, 400, "没有可更新的字段");
    // Validate patch against a clone first so bad input never partially mutates.
    const probe = JSON.parse(JSON.stringify(g0));
    applyGuildPatch(probe, body || {});

    const summaries = getAllSummaries();
    const roleMap = buildRoleMap(summaries);
    const memberIds = [];
    if (Number(g0.presidentRoleId) > 0) memberIds.push(Number(g0.presidentRoleId));
    (Array.isArray(g0.members) ? g0.members : []).forEach(function (m) {
      const rid = Number(m && m.roleId) || 0;
      if (rid > 0 && memberIds.indexOf(rid) < 0) memberIds.push(rid);
    });
    let leaderSummary = roleMap.get(Number(g0.presidentRoleId)) || null;
    if (!leaderSummary) {
      for (let i = 0; i < memberIds.length; i++) {
        if (roleMap.has(memberIds[i])) { leaderSummary = roleMap.get(memberIds[i]); break; }
      }
    }
    let mutated = false;
    if (leaderSummary) {
      const saveKey = leaderSummary.saveKey;
      const st = store.peekSave(saveKey);
      if (st) {
        // Bind the leader's cached save to the authoritative shared guild object
        // inside handlers.js, then mutate it in place + store.save() (whose
        // afterSaveHook persists the guild registry to data/guilds.json).
        try { runHandlerOnSave(saveKey, "CSPlayerSelfGuildInfosReq", {}); } catch (e) {}
        store.runWithSave(saveKey, function () {
          const cur = store.get() || st;
          const g = cur.guild && Number(cur.guild.id) === gid ? cur.guild : null;
          if (!g) return;
          applyGuildPatch(g, body || {});
          mutated = true;
          store.save();
        });
      }
    }
    if (!mutated) {
      const fallbackFile = loadGuildsFile();
      const g = fallbackFile.guilds[String(gid)];
      if (!g) return fail(res, 404, "仙盟不存在");
      applyGuildPatch(g, body || {});
      saveGuildsFile(fallbackFile);
    }
    // Refresh summary from disk (handlers persistGuildRegistry writes synchronously).
    const afterFile = loadGuildsFile();
    const freshG = afterFile.guilds[String(gid)] || probe;
    return ok(res, { guild: guildSummaryFrom(freshG) });
  }

  function sendGuildDelete(res, guildId) {
    const gid = Number(guildId);
    if (!Number.isFinite(gid) || gid <= 0) return fail(res, 400, "无效的仙盟 ID");
    const file = loadGuildsFile();
    const g0 = file.guilds[String(gid)];
    if (!g0) return fail(res, 404, "仙盟不存在");
    const guildName = g0.name || ("仙盟#" + gid);
    const memberIds = [];
    if (Number(g0.presidentRoleId) > 0) memberIds.push(Number(g0.presidentRoleId));
    (Array.isArray(g0.members) ? g0.members : []).forEach(function (m) {
      const rid = Number(m && m.roleId) || 0;
      if (rid > 0 && memberIds.indexOf(rid) < 0) memberIds.push(rid);
    });
    const summaries = getAllSummaries();
    const roleMap = buildRoleMap(summaries);
    let leaderSummary = roleMap.get(Number(g0.presidentRoleId)) || null;
    if (!leaderSummary) {
      for (let i = 0; i < memberIds.length; i++) {
        if (roleMap.has(memberIds[i])) { leaderSummary = roleMap.get(memberIds[i]); break; }
      }
    }
    let disbanded = false;
    if (leaderSummary) {
      const saveKey = leaderSummary.saveKey;
      if (store.peekSave(saveKey)) {
        try { runHandlerOnSave(saveKey, "CSPlayerSelfGuildInfosReq", {}); } catch (e) {}
        try {
          runHandlerOnSave(saveKey, "CSGuildDisbandReq", {});
        } catch (e) { /* fall through to verification / fallback */ }
        const after = loadGuildsFile();
        if (!after.guilds[String(gid)]) disbanded = true;
        invalidateSummary(saveKey);
      }
    }
    if (!disbanded) {
      const fallbackFile = loadGuildsFile();
      if (fallbackFile.guilds[String(gid)]) {
        delete fallbackFile.guilds[String(gid)];
        saveGuildsFile(fallbackFile);
      }
      memberIds.forEach(function (rid) {
        const sum = roleMap.get(rid);
        if (sum) clearGuildRefInSave(sum.saveKey, gid);
      });
      disbanded = true;
    }
    return ok(res, { guildId: gid, name: guildName, disbanded: true });
  }

  function sendChatList(res, urlObj) {
    const sp = urlObj.searchParams;
    const paging = parsePaging(urlObj, 20, 200);
    const q = String(sp.get("q") || sp.get("search") || sp.get("keyword") || "").trim().toLowerCase();
    const channelParam = sp.get("channel") !== null ? String(sp.get("channel") || "") : "";
    const channelTypeParam = sp.get("channelType");
    const channelIdParam = sp.get("channelId") || "";
    const senderParam = sp.get("senderUserId") || sp.get("roleId") || "";
    const cf = loadChatFile();
    const del = deletedChatIdSet();
    const channelCounts = new Map();
    const all = [];
    Object.keys(cf.channels).forEach(function (cid) {
      const arr = Array.isArray(cf.channels[cid]) ? cf.channels[cid] : [];
      arr.forEach(function (m) {
        if (!m || typeof m !== "object") return;
        const mid = Number(m.messageId) || 0;
        if (del.has(mid)) return;
        const cId = String(m.channelId || cid);
        const cType = Number(m.channelType) || 1;
        channelCounts.set(cId, { channelId: cId, channelType: cType, label: chatChannelLabel(cId, cType), count: (channelCounts.get(cId) ? channelCounts.get(cId).count : 0) + 1 });
        all.push({
          messageId: mid,
          channelId: cId,
          channelType: cType,
          channelLabel: chatChannelLabel(cId, cType),
          content: String(m.content || ""),
          type: Number(m.type) || 0,
          gameType: Number(m.gameType) || 0,
          sendLocalTime: Number(m.sendLocalTime) || 0,
          serverTime: Number(m.serverTime) || 0,
          senderUserId: Number(m.senderUserId) || 0,
          senderName: String(m.senderName || ""),
          senderGuildId: String(m.senderGuildId || ""),
          senderGuildName: String(m.senderGuildName || ""),
          receiverId: Number(m.receiverId) || 0,
          serverId: Number(m.serverId) || 1,
          messageIndex: Number(m.messageIndex) || 0
        });
      });
    });
    let filtered = all;
    if (channelIdParam) {
      filtered = filtered.filter(function (m) { return m.channelId === String(channelIdParam); });
    }
    if (channelTypeParam !== null && channelTypeParam !== "") {
      const ct = Number(channelTypeParam);
      if (Number.isFinite(ct)) filtered = filtered.filter(function (m) { return m.channelType === ct; });
    }
    if (channelParam) {
      const numeric = Number(channelParam);
      if (Number.isFinite(numeric) && String(channelParam).trim() !== "" && !/^C\d+_/.test(channelParam)) {
        filtered = filtered.filter(function (m) { return m.channelType === numeric || m.channelId === channelParam; });
      } else {
        filtered = filtered.filter(function (m) { return m.channelId === channelParam; });
      }
    }
    if (senderParam) {
      const sid = Number(senderParam);
      if (Number.isFinite(sid)) filtered = filtered.filter(function (m) { return m.senderUserId === sid; });
    }
    if (q) {
      filtered = filtered.filter(function (m) {
        return m.content.toLowerCase().indexOf(q) >= 0 ||
          m.senderName.toLowerCase().indexOf(q) >= 0 ||
          m.channelId.toLowerCase().indexOf(q) >= 0 ||
          m.channelLabel.toLowerCase().indexOf(q) >= 0;
      });
    }
    filtered.sort(function (a, b) {
      return (b.serverTime || b.sendLocalTime) - (a.serverTime || a.sendLocalTime) || b.messageId - a.messageId;
    });
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / paging.pageSize));
    const items = filtered.slice(paging.offset, paging.offset + paging.pageSize);
    return ok(res, {
      items: items,
      channels: Array.from(channelCounts.values()).sort(function (a, b) { return b.count - a.count; }),
      total: total,
      page: paging.page,
      pageSize: paging.pageSize,
      totalPages: totalPages
    });
  }

  function sendChatDelete(res, idRaw) {
    const id = Number(idRaw);
    if (!Number.isFinite(id) || id <= 0) return fail(res, 400, "无效的聊天消息 ID");
    const cf = loadChatFile();
    let found = false;
    Object.keys(cf.channels).forEach(function (cid) {
      const arr = Array.isArray(cf.channels[cid]) ? cf.channels[cid] : [];
      const next = arr.filter(function (m) {
        if (Number(m && m.messageId) === id) { found = true; return false; }
        return true;
      });
      if (next.length !== arr.length) cf.channels[cid] = next;
    });
    const state = loadAdminState();
    const already = state.deletedChatIds.indexOf(id) >= 0;
    if (!found && !already) return fail(res, 404, "聊天记录不存在");
    if (found) {
      try { atomicWriteJson(paths.CHAT_DATA_PATH, cf); } catch (e) { /* overlay still hides it */ }
    }
    if (!already) {
      state.deletedChatIds.push(id);
      if (state.deletedChatIds.length > 5000) state.deletedChatIds = state.deletedChatIds.slice(-5000);
      saveAdminState(state);
    }
    return ok(res, { messageId: id, deleted: true });
  }

  function sendLogsList(res, urlObj) {
    const sp = urlObj.searchParams;
    const limit = clampInt(sp.get("limit"), 1, 1000, 100);
    const offset = clampInt(sp.get("offset"), 0, 1000000, 0);
    const dirFilter = String(sp.get("dir") || sp.get("direction") || "").trim().toLowerCase();
    const reqFilter = String(sp.get("req") || sp.get("msg") || sp.get("message") || "").trim().toLowerCase();
    const resFilter = String(sp.get("res") || "").trim().toLowerCase();
    const roleIdFilter = Number(sp.get("roleId") || sp.get("roleid") || 0) || 0;
    const keyword = String(sp.get("keyword") || sp.get("q") || sp.get("search") || "").trim().toLowerCase();
    const fp = requestLogPath();
    if (!fs.existsSync(fp)) {
      return ok(res, { items: [], total: 0, scanned: 0, fileSize: 0, hasMore: false, offset: offset, limit: limit });
    }
    const tail = readTailText(fp, MAX_LOG_TAIL_BYTES);
    const entries = parseLogLines(tail.text);
    const matched = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      const dir = String(e.dir || "").toLowerCase();
      if (dirFilter && dir !== dirFilter) continue;
      if (reqFilter) {
        const reqName = String(e.req || "").toLowerCase();
        const resName = String(e.res || "").toLowerCase();
        if (reqName.indexOf(reqFilter) < 0 && resName.indexOf(reqFilter) < 0) continue;
      }
      if (resFilter) {
        const resName = String(e.res || "").toLowerCase();
        if (resName.indexOf(resFilter) < 0) continue;
      }
      if (roleIdFilter > 0) {
        const ids = logEntryRoleIds(e);
        if (ids.indexOf(roleIdFilter) < 0) continue;
      }
      if (keyword) {
        let str = "";
        try { str = JSON.stringify(e).toLowerCase(); } catch (err) { str = ""; }
        if (str.indexOf(keyword) < 0) continue;
      }
      matched.push(e);
    }
    const total = matched.length;
    const items = matched.slice(offset, offset + limit);
    return ok(res, {
      items: items,
      total: total,
      scanned: entries.length,
      fileSize: tail.size,
      truncated: tail.truncated,
      hasMore: offset + limit < total,
      offset: offset,
      limit: limit
    });
  }

  function sanitizeConfigValue(value, depth) {
    if (value === null || value === undefined) return value;
    if (depth > 8) return "[truncated]";
    if (Array.isArray(value)) return value.map(function (v) { return sanitizeConfigValue(v, depth + 1); });
    if (typeof value !== "object") return value;
    const out = {};
    Object.keys(value).forEach(function (k) {
      if (/pass|secret|token|credential|apikey|authkey/i.test(k)) out[k] = "[REDACTED]";
      else out[k] = sanitizeConfigValue(value[k], depth + 1);
    });
    return out;
  }

  function sendConfig(res) {
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(paths.CONFIG_PATH, "utf8")); } catch (e) { raw = {}; }
    let localExists = false;
    try { localExists = fs.existsSync(paths.CONFIG_LOCAL_PATH); } catch (e) { localExists = false; }
    const adminDistDir = apiCtx.adminDistDir || path.join(paths.PROJECT_ROOT, "admin", "dist");
    let adminDistExists = false;
    try { adminDistExists = fs.existsSync(path.join(adminDistDir, "index.html")); } catch (e) { adminDistExists = false; }
    return ok(res, {
      configFile: paths.CONFIG_PATH,
      configLocalFile: paths.CONFIG_LOCAL_PATH,
      configLocalExists: localExists,
      configSources: paths.CONFIG_SOURCES || [],
      rawConfig: sanitizeConfigValue(raw, 0),
      effective: {
        port: paths.PORT,
        host: paths.HOST,
        panelPort: paths.PANEL_PORT,
        protoDir: paths.PROTO_DIR,
        protoPath: paths.PROTO_PATH,
        registryPath: paths.REGISTRY_PATH,
        configTablesDir: paths.CONFIG_TABLES_DIR,
        dataDir: paths.DATA_DIR,
        savesDir: paths.SAVES_DIR,
        logDir: paths.LOG_DIR,
        accountsPath: paths.ACCOUNTS_PATH,
        sessionsPath: paths.SESSIONS_PATH,
        chatDataPath: paths.CHAT_DATA_PATH,
        worldStatePath: paths.WORLD_STATE_PATH,
        guildsPath: paths.GUILDS_PATH,
        adminDistDir: adminDistDir,
        adminDistExists: adminDistExists
      },
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        sandboxMode: process.env.ZH_SANDBOX_MODE === "1",
        logEnabled: process.env.ZH_LOG !== "0"
      }
    });
  }

  function sendWorld(res) {
    const st = world.data() || {};
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(world.FILE_PATH).mtimeMs || 0; } catch (e) { mtimeMs = 0; }
    return ok(res, {
      path: world.FILE_PATH,
      updatedAt: mtimeMs,
      summary: {
        version: Number(st.version) || 0,
        nextId: Number(st.nextId) || 0,
        rallies: Object.keys(st.rallies && typeof st.rallies === "object" ? st.rallies : {}).length,
        favorites: Object.keys(st.favorites && typeof st.favorites === "object" ? st.favorites : {}).length,
        assist: Object.keys(st.assist && typeof st.assist === "object" ? st.assist : {}).length,
        bidOrders: Object.keys(st.bid && st.bid.orders && typeof st.bid.orders === "object" ? st.bid.orders : {}).length,
        redPackets: Object.keys(st.redPackets && st.redPackets.packets && typeof st.redPackets.packets === "object" ? st.redPackets.packets : {}).length,
        shareActions: Array.isArray(st.shareActions) ? st.shareActions.length : 0
      },
      state: st
    });
  }

  function sendTablesList(res) {
    const dir = paths.CONFIG_TABLES_DIR;
    let files = [];
    try { files = fs.readdirSync(dir); } catch (e) { files = []; }
    const items = [];
    files.forEach(function (fn) {
      if (!/\.json$/i.test(fn)) return;
      const fp = path.join(dir, fn);
      let stat = null;
      try { stat = fs.statSync(fp); } catch (e) { return; }
      if (!stat.isFile()) return;
      items.push({
        name: fn.slice(0, -5),
        file: fn,
        bytes: Number(stat.size) || 0,
        modifiedAt: Number(stat.mtimeMs) || 0
      });
    });
    items.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return ok(res, { dir: dir, total: items.length, items: items });
  }

  const tableMemCache = new Map(); // name -> parsed rows
  const MAX_TABLE_CACHE = 6;

  function loadTableRows(name) {
    if (tableMemCache.has(name)) return tableMemCache.get(name);
    const fp = path.join(paths.CONFIG_TABLES_DIR, name + ".json");
    const raw = JSON.parse(fs.readFileSync(fp, "utf8"));
    let rows;
    if (Array.isArray(raw)) rows = raw;
    else if (raw && typeof raw === "object") {
      if (typeof raw.id !== "undefined" || typeof raw.ID !== "undefined") rows = [raw];
      else rows = Object.keys(raw).map(function (k) { return { key: k, value: raw[k] }; });
    } else rows = [];
    if (tableMemCache.size >= MAX_TABLE_CACHE) {
      const firstKey = tableMemCache.keys().next().value;
      tableMemCache.delete(firstKey);
    }
    tableMemCache.set(name, rows);
    return rows;
  }

  function sendTableDetail(res, nameRaw, urlObj) {
    let name = safeDecode(nameRaw).replace(/\.json$/i, "");
    if (!/^[A-Za-z0-9_\-]+$/.test(name)) return fail(res, 400, "配置表名称非法");
    const dirAbs = path.resolve(paths.CONFIG_TABLES_DIR);
    const fp = path.resolve(dirAbs, name + ".json");
    if (fp !== path.join(dirAbs, name + ".json") || !fs.existsSync(fp)) return fail(res, 404, "配置表不存在");
    let rows;
    try { rows = loadTableRows(name); } catch (e) { return fail(res, 500, "配置表读取失败: " + e.message); }
    const sp = urlObj.searchParams;
    const paging = parsePaging(urlObj, 20, 200);
    const q = String(sp.get("q") || sp.get("search") || sp.get("keyword") || "").trim().toLowerCase();
    const idParam = sp.get("id");
    const loc = ensureLoc();
    let filtered = rows;
    if (idParam !== null && String(idParam).trim() !== "") {
      const idNum = Number(idParam);
      const idStr = String(idParam).trim();
      filtered = rows.filter(function (r) {
        if (!r || typeof r !== "object") return false;
        const cand = [r.id, r.ID, r.Id, r.key, r.key_id];
        for (let i = 0; i < cand.length; i++) {
          if (cand[i] === undefined || cand[i] === null) continue;
          if (Number(cand[i]) === idNum || String(cand[i]) === idStr) return true;
        }
        return false;
      });
    }
    if (q) {
      filtered = filtered.filter(function (r) {
        let str = "";
        try { str = JSON.stringify(r).toLowerCase(); } catch (e) { str = ""; }
        if (str.indexOf(q) >= 0) return true;
        if (r && typeof r === "object") {
          const nm = typeof r.name === "string" ? loc[r.name] : "";
          if (nm && String(nm).toLowerCase().indexOf(q) >= 0) return true;
          const ds = typeof r.des === "string" ? loc[r.des] : "";
          if (ds && String(ds).toLowerCase().indexOf(q) >= 0) return true;
        }
        return false;
      });
    }
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / paging.pageSize));
    const rawSlice = filtered.slice(paging.offset, paging.offset + paging.pageSize);
    const outRows = rawSlice.map(function (r) {
      if (!r || typeof r !== "object") return r;
      const out = Object.assign({}, r);
      if (name !== "localization_Chinese" && typeof r.name === "string" && loc[r.name] !== undefined) {
        out._displayName = loc[r.name];
      }
      if (name !== "localization_Chinese" && typeof r.des === "string" && loc[r.des] !== undefined) {
        out._desc = loc[r.des];
      }
      return out;
    });
    const colSet = new Set();
    const probeRows = rows.slice(0, 30);
    probeRows.forEach(function (r) {
      if (r && typeof r === "object" && !Array.isArray(r)) {
        Object.keys(r).forEach(function (k) { if (colSet.size < 100) colSet.add(k); });
      }
    });
    return ok(res, {
      name: name,
      total: total,
      page: paging.page,
      pageSize: paging.pageSize,
      totalPages: totalPages,
      columns: Array.from(colSet),
      rows: outRows
    });
  }

  // ---- dispatch ----
  function dispatch(req, res, method, pathname, urlObj, body, token) {
    let sub = pathname.slice("/api/admin".length);
    if (!sub || sub === "/") sub = "/";
    if (sub.length > 1 && sub.endsWith("/")) sub = sub.slice(0, -1);

    if (sub === "/login") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      return sendLogin(res, body);
    }

    const rec = adminAuth.verify(token);
    if (!rec) return fail(res, 401, "未登录或登录已过期");

    if (sub === "/logout") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      const r = adminAuth.logout(token);
      return ok(res, r.data);
    }
    if (sub === "/me") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      const r = adminAuth.me(token);
      if (!r.ok) return fail(res, r.status, r.error);
      return ok(res, r.data);
    }
    if (sub === "/change-password") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      const r = adminAuth.changePassword(token, body);
      if (!r.ok) {
        if (r.reason) {
          appendAdminAudit({
            action: "admin.change-password",
            actor: rec.username,
            target: rec.username,
            result: "failed",
            reason: r.reason
          });
        }
        return fail(res, r.status, r.error);
      }
      appendAdminAudit({
        action: "admin.change-password",
        actor: r.data.username,
        target: r.data.username,
        result: "success",
        changedAt: r.data.changedAt
      });
      return ok(res, r.data);
    }
    if (sub === "/overview") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendOverview(res);
    }
    if (sub === "/accounts") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendAccountsList(res, urlObj);
    }

    const segs = sub.split("/").filter(Boolean).map(safeDecode);
    if (segs.length >= 1 && segs[0] === "accounts" && segs.length === 3 && segs[2] === "ban") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      return sendAccountBan(res, segs[1], body);
    }
    if (segs.length === 3 && segs[0] === "accounts" && segs[2] === "reset-password") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      return sendAccountResetPassword(res, segs[1], body, rec.username);
    }
    if (sub === "/players") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendPlayersList(res, urlObj);
    }
    if (segs.length === 2 && segs[0] === "players") {
      if (method === "GET") return sendPlayerDetail(res, segs[1]);
      if (method === "PATCH") return sendPatchPlayer(res, segs[1], body);
      return fail(res, 405, "Method Not Allowed");
    }
    if (segs.length === 3 && segs[0] === "players" && segs[2] === "grant") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      return sendGrant(res, segs[1], body);
    }
    if (segs.length === 3 && segs[0] === "players" && segs[2] === "kick") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      return sendKickPlayer(res, segs[1], body);
    }
    if (sub === "/mail/send") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      return sendMail(res, body);
    }
    if (sub === "/broadcast") {
      if (method !== "POST") return fail(res, 405, "Method Not Allowed");
      return sendBroadcast(res, body);
    }
    if (sub === "/guilds") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendGuildsList(res, urlObj);
    }
    if (segs.length === 2 && segs[0] === "guilds") {
      if (method === "GET") return sendGuildDetail(res, segs[1]);
      if (method === "PATCH") return sendGuildPatch(res, segs[1], body);
      if (method === "DELETE") return sendGuildDelete(res, segs[1]);
      return fail(res, 405, "Method Not Allowed");
    }
    if (sub === "/chat") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendChatList(res, urlObj);
    }
    if (segs.length === 2 && segs[0] === "chat") {
      if (method !== "DELETE") return fail(res, 405, "Method Not Allowed");
      return sendChatDelete(res, segs[1]);
    }
    if (sub === "/logs") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendLogsList(res, urlObj);
    }
    if (sub === "/config") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendConfig(res);
    }
    if (sub === "/world") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendWorld(res);
    }
    if (sub === "/tables") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendTablesList(res);
    }
    if (segs.length === 2 && segs[0] === "tables") {
      if (method !== "GET") return fail(res, 405, "Method Not Allowed");
      return sendTableDetail(res, segs[1], urlObj);
    }
    return fail(res, 404, "接口不存在");
  }

  function handle(req, res, urlObj) {
    const method = String(req.method || "GET").toUpperCase();
    const origin = String(req.headers.origin || "");
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
    if (origin) res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Admin-Token");
    res.setHeader("Access-Control-Max-Age", "600");
    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const pathname = urlObj.pathname || "/api/admin";
    const token = adminAuth.extractToken(req) || (urlObj.searchParams ? (urlObj.searchParams.get("token") || "") : "");

    function run(body) {
      try {
        dispatch(req, res, method, pathname, urlObj, body || {}, token);
      } catch (e) {
        const status = Number(e && e.status) || 500;
        if (status >= 500) {
          console.error("[admin_api] " + method + " " + pathname + " error:", e && e.stack ? e.stack : e);
        }
        fail(res, status, (e && e.message) || "服务器内部错误");
      }
    }

    if (method === "GET" || method === "HEAD") {
      run({});
      return;
    }
    readBody(req, MAX_BODY_BYTES, function (err, body) {
      if (err) return fail(res, err.status || 400, err.error || "请求体解析失败");
      run(body);
    });
  }

  return {
    handle: handle,
    checkLoginBan: checkLoginBan
  };
};
