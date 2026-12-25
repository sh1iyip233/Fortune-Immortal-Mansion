"use strict";
/*
 * Account & session persistence for 造化仙府.
 * - accounts.json: registered users (scrypt password hashes)
 * - sessions.json: opaque bearer tokens + reLogin tokens (keyed by roleId)
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const paths = require("./paths");

const DATA_DIR = paths.DATA_DIR;
const ACCOUNTS_PATH = paths.ACCOUNTS_PATH;
const SESSIONS_PATH = paths.SESSIONS_PATH;
const SAVES_DIR = paths.SAVES_DIR;
const WS_PORT = paths.PORT;

const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5]{3,24}$/;
const SCRYPT_KEYLEN = 64;
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RELOGIN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let accountsState = null;
let sessionsState = null;

function atomicWriteJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

// Highest userId that already owns a save file on disk. accounts.json can be
// rolled back by a crash/concurrent write; without this guard newly registered
// users would silently inherit an orphaned save that happens to share their id.
function maxSaveUserId() {
  let max = 0;
  try {
    if (!fs.existsSync(SAVES_DIR)) return 0;
    fs.readdirSync(SAVES_DIR).forEach(function (fn) {
      const m = /^u_(\d+)_s_\d+\.json$/.exec(fn);
      if (m) max = Math.max(max, Number(m[1]) || 0);
    });
  } catch (e) { /* ignore */ }
  return max;
}

function saveExistsForUser(userId) {
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return false;
  try {
    if (!fs.existsSync(SAVES_DIR)) return false;
    return fs.readdirSync(SAVES_DIR).some(function (fn) {
      return fn === "u_" + id + "_s_1.json" || fn.indexOf("u_" + id + "_s_") === 0;
    });
  } catch (e) {
    return false;
  }
}

function loadAccounts() {
  if (accountsState) return accountsState;
  try {
    const raw = fs.readFileSync(ACCOUNTS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      if (!parsed.users || typeof parsed.users !== "object") parsed.users = {};
      if (!Number.isFinite(Number(parsed.nextUserId)) || Number(parsed.nextUserId) < 10001) {
        parsed.nextUserId = 10001;
      }
      Object.keys(parsed.users).forEach(function (k) {
        const u = parsed.users[k];
        const id = Number(u && u.userId);
        if (Number.isFinite(id) && id >= Number(parsed.nextUserId)) {
          parsed.nextUserId = id + 1;
        }
      });
      const maxSave = maxSaveUserId();
      if (maxSave >= Number(parsed.nextUserId)) parsed.nextUserId = maxSave + 1;
      accountsState = parsed;
      return accountsState;
    }
  } catch (e) { /* missing or corrupt -> start fresh */ }
  accountsState = { version: 1, nextUserId: Math.max(10001, maxSaveUserId() + 1), users: {} };
  return accountsState;
}

function saveAccounts() {
  atomicWriteJson(ACCOUNTS_PATH, loadAccounts());
}

function loadSessions() {
  if (sessionsState) return sessionsState;
  try {
    const raw = fs.readFileSync(SESSIONS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      if (!parsed.tokens || typeof parsed.tokens !== "object") parsed.tokens = {};
      if (!parsed.reLogin || typeof parsed.reLogin !== "object") parsed.reLogin = {};
      const now = Date.now();
      Object.keys(parsed.tokens).forEach(function (t) {
        const rec = parsed.tokens[t];
        if (!rec || typeof rec !== "object") { delete parsed.tokens[t]; return; }
        if (!Number.isFinite(Number(rec.expiresAt))) rec.expiresAt = Number(rec.createdAt || now) + TOKEN_TTL_MS;
        if (Number(rec.expiresAt) <= now) delete parsed.tokens[t];
      });
      Object.keys(parsed.reLogin).forEach(function (rid) {
        const rec = parsed.reLogin[rid];
        if (!rec || typeof rec !== "object") { delete parsed.reLogin[rid]; return; }
        if (!Number.isFinite(Number(rec.expiresAt))) rec.expiresAt = Number(rec.updatedAt || now) + RELOGIN_TTL_MS;
        if (Number(rec.expiresAt) <= now) delete parsed.reLogin[rid];
      });
      sessionsState = parsed;
      return sessionsState;
    }
  } catch (e) { /* missing or corrupt -> start fresh */ }
  sessionsState = { version: 1, tokens: {}, reLogin: {} };
  return sessionsState;
}

function saveSessions() {
  atomicWriteJson(SESSIONS_PATH, loadSessions());
}

function findUserByUsername(username) {
  const acc = loadAccounts();
  const low = String(username || "").trim().toLowerCase();
  if (!low) return null;
  const keys = Object.keys(acc.users || {});
  for (let i = 0; i < keys.length; i++) {
    const u = acc.users[keys[i]];
    if (!u) continue;
    const ul = String(u.usernameLower || u.username || "").toLowerCase();
    if (ul === low) return u;
  }
  return null;
}

function getUserById(userId) {
  const acc = loadAccounts();
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const u = acc.users[String(id)] || acc.users[id];
  if (!u) return null;
  return {
    userId: u.userId,
    username: u.username,
    nickname: u.nickname,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt || 0
  };
}

function hashPassword(password, saltHex) {
  const salt = Buffer.from(saltHex, "hex");
  return crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString("hex");
}

function verifyPassword(password, saltHex, hashHex) {
  try {
    const expected = Buffer.from(String(hashHex || ""), "hex");
    if (!expected.length) return false;
    const actual = crypto.scryptSync(String(password), Buffer.from(String(saltHex || ""), "hex"), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (e) {
    return false;
  }
}

function issueToken(user) {
  const ss = loadSessions();
  const token = crypto.randomBytes(32).toString("hex");
  const now = Date.now();
  ss.tokens[token] = {
    userId: user.userId,
    username: user.username,
    nickname: user.nickname,
    createdAt: now,
    expiresAt: now + TOKEN_TTL_MS
  };
  saveSessions();
  return token;
}

function register(body) {
  const b = body || {};
  if (typeof b.username !== "string" || typeof b.password !== "string") {
    return { status: 400, body: { ok: false, error: "用户名或密码格式错误" } };
  }
  const username = b.username.trim();
  const password = b.password;
  if (username.length < 3 || username.length > 24 || !USERNAME_RE.test(username)) {
    return { status: 400, body: { ok: false, error: "用户名需为3-24位字母、数字、下划线或中文" } };
  }
  if (password.length < 6 || password.length > 128) {
    return { status: 400, body: { ok: false, error: "密码长度需为6-128位" } };
  }
  let nickname;
  if (b.nickname === undefined || b.nickname === null) {
    nickname = username.slice(0, 16);
  } else {
    if (typeof b.nickname !== "string") {
      return { status: 400, body: { ok: false, error: "角色昵称格式错误" } };
    }
    nickname = b.nickname.trim();
    if (!nickname) nickname = username.slice(0, 16);
    if (nickname.length > 16) {
      return { status: 400, body: { ok: false, error: "角色昵称最长16个字符" } };
    }
  }
  const acc = loadAccounts();
  if (findUserByUsername(username)) {
    return { status: 409, body: { ok: false, error: "该用户名已被注册" } };
  }
  let userId = Number(acc.nextUserId) || 10001;
  if (userId < 10001) userId = 10001;
  while (acc.users[String(userId)] || saveExistsForUser(userId)) userId += 1;
  acc.nextUserId = userId + 1;

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPassword(password, salt);
  const user = {
    userId: userId,
    username: username,
    usernameLower: username.toLowerCase(),
    nickname: nickname,
    salt: salt,
    passwordHash: passwordHash,
    createdAt: Date.now(),
    lastLoginAt: 0
  };
  acc.users[String(userId)] = user;
  saveAccounts();

  const token = issueToken(user);
  return {
    status: 200,
    body: {
      ok: true,
      userId: user.userId,
      username: user.username,
      nickname: user.nickname,
      token: token,
      wsPort: WS_PORT
    }
  };
}

function login(body) {
  const b = body || {};
  const username = typeof b.username === "string" ? b.username.trim() : "";
  const password = typeof b.password === "string" ? b.password : "";
  if (!username || !password) {
    return { status: 401, body: { ok: false, error: "用户名或密码错误" } };
  }
  const user = findUserByUsername(username);
  if (!user || !verifyPassword(password, user.salt, user.passwordHash)) {
    return { status: 401, body: { ok: false, error: "用户名或密码错误" } };
  }
  user.lastLoginAt = Date.now();
  saveAccounts();
  // A fresh HTTP login supersedes earlier tokens issued to this account
  // (including the token returned by register), so retired tokens stop working.
  const ss = loadSessions();
  let revoked = false;
  Object.keys(ss.tokens || {}).forEach(function (t) {
    const rec = ss.tokens[t];
    if (rec && Number(rec.userId) === Number(user.userId)) {
      delete ss.tokens[t];
      revoked = true;
    }
  });
  Object.keys(ss.reLogin || {}).forEach(function (rid) {
    const rec = ss.reLogin[rid];
    if (rec && Number(rec.userId) === Number(user.userId)) {
      delete ss.reLogin[rid];
      revoked = true;
    }
  });
  if (revoked) saveSessions();
  const token = issueToken(user);
  return {
    status: 200,
    body: {
      ok: true,
      userId: user.userId,
      username: user.username,
      nickname: user.nickname,
      token: token,
      wsPort: WS_PORT
    }
  };
}

function verifyToken(token) {
  const t = String(token || "");
  if (!t) return null;
  const ss = loadSessions();
  const sess = ss.tokens[t];
  if (!sess) return null;
  if (Number(sess.expiresAt) <= Date.now()) {
    delete ss.tokens[t];
    Object.keys(ss.reLogin || {}).forEach(function (rid) {
      const r = ss.reLogin[rid];
      if (r && r.token === t) delete ss.reLogin[rid];
    });
    saveSessions();
    return null;
  }
  const user = getUserById(sess.userId);
  if (!user) return null;
  return {
    userId: user.userId,
    username: user.username,
    nickname: user.nickname,
    token: t
  };
}

function me(token) {
  const v = verifyToken(token);
  if (!v) {
    return { status: 401, body: { ok: false, error: "未登录或登录已过期" } };
  }
  return {
    status: 200,
    body: {
      ok: true,
      userId: v.userId,
      username: v.username,
      nickname: v.nickname,
      wsPort: WS_PORT
    }
  };
}

function revokeToken(token) {
  const t = String(token || "");
  if (!t) return null;
  const ss = loadSessions();
  const removed = ss.tokens[t] || null;
  let changed = false;
  if (removed) {
    delete ss.tokens[t];
    changed = true;
  }
  Object.keys(ss.reLogin || {}).forEach(function (rid) {
    const r = ss.reLogin[rid];
    if (r && r.token && r.token === t) {
      delete ss.reLogin[rid];
      changed = true;
    }
  });
  if (changed) saveSessions();
  return removed;
}

function logout(token) {
  revokeToken(token);
  return { status: 200, body: { ok: true } };
}

function setReLoginToken(roleId, data) {
  const rid = String(roleId);
  const ss = loadSessions();
  if (!ss.reLogin || typeof ss.reLogin !== "object") ss.reLogin = {};
  const now = Date.now();
  ss.reLogin[rid] = {
    userId: Number(data && data.userId) || 0,
    serverId: Number(data && data.serverId) || 1,
    saveKey: String((data && data.saveKey) || ""),
    reLoginToken: String((data && data.reLoginToken) || ""),
    token: String((data && data.token) || ""),
    updatedAt: now,
    expiresAt: now + RELOGIN_TTL_MS
  };
  saveSessions();
}

function verifyReLoginToken(roleId, token) {
  const rid = String(roleId || "");
  const t = String(token || "");
  if (!rid || !t) return null;
  const ss = loadSessions();
  const rec = ss.reLogin && ss.reLogin[rid];
  if (!rec || !rec.reLoginToken) return null;
  const a = Buffer.from(String(rec.reLoginToken), "utf8");
  const b = Buffer.from(t, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Number(rec.expiresAt) <= Date.now()) {
    delete ss.reLogin[rid];
    saveSessions();
    return null;
  }
  // The bearer token that created this reLogin record must still be valid;
  // logout/expiry must not be bypassable via a lingering reLoginToken.
  if (!rec.token || !verifyToken(rec.token)) {
    delete ss.reLogin[rid];
    saveSessions();
    return null;
  }
  return rec;
}

function revokeReLoginToken(roleId, token) {
  const rid = String(roleId || "");
  if (!rid) return;
  const ss = loadSessions();
  const rec = ss.reLogin && ss.reLogin[rid];
  if (!rec) return;
  // Compare-and-delete when the caller knows which bearer token it revoked,
  // so a stale socket cannot wipe a newer login's reLogin record.
  if (token !== undefined && token !== null && token !== "") {
    if (rec.token && rec.token !== String(token)) return;
  }
  delete ss.reLogin[rid];
  saveSessions();
}

module.exports = {
  register,
  login,
  me,
  logout,
  verifyToken,
  revokeToken,
  getUserById,
  findUserByUsername,
  setReLoginToken,
  verifyReLoginToken,
  revokeReLoginToken,
  WS_PORT,
  ACCOUNTS_PATH,
  SESSIONS_PATH
};
