"use strict";
/*
 * Admin panel session authentication.
 *
 * Credentials default to admin / admin123 and can be overridden with
 * ZH_ADMIN_USER / ZH_ADMIN_PASS. Sessions are kept in memory (tokens are
 * invalidated when the server restarts) and have a configurable TTL.
 */

const crypto = require("crypto");

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const sessions = new Map(); // token -> { username, createdAt, expiresAt }

function tokenTtlMs() {
  const n = Number(process.env.ZH_ADMIN_TOKEN_TTL_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_MS;
}

function adminUsername() {
  return process.env.ZH_ADMIN_USER || "admin";
}

function adminPassword() {
  return process.env.ZH_ADMIN_PASS || "admin123";
}

function digest(value) {
  return crypto.createHash("sha256").update(String(value === undefined || value === null ? "" : value), "utf8").digest();
}

function safeEqual(a, b) {
  try {
    return crypto.timingSafeEqual(digest(a), digest(b));
  } catch (e) {
    return false;
  }
}

function cleanupExpired() {
  const now = Date.now();
  sessions.forEach(function (rec, token) {
    if (!rec || !Number.isFinite(Number(rec.expiresAt)) || Number(rec.expiresAt) <= now) {
      sessions.delete(token);
    }
  });
}

function login(body) {
  cleanupExpired();
  const username = body && typeof body.username === "string" ? body.username.trim() : "";
  const password = body && typeof body.password === "string" ? body.password : "";
  if (!username || !password) {
    return { ok: false, status: 401, error: "用户名或密码错误" };
  }
  // Evaluate both comparisons so a missing username cannot short-circuit timing.
  const userOk = safeEqual(username, adminUsername());
  const passOk = safeEqual(password, adminPassword());
  if (!userOk || !passOk) {
    return { ok: false, status: 401, error: "用户名或密码错误" };
  }
  const now = Date.now();
  const token = crypto.randomBytes(32).toString("hex");
  const rec = {
    username: adminUsername(),
    createdAt: now,
    expiresAt: now + tokenTtlMs()
  };
  sessions.set(token, rec);
  return {
    ok: true,
    status: 200,
    data: {
      token: token,
      username: rec.username,
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt
    }
  };
}

function verify(token) {
  const t = String(token || "").trim();
  if (!t) return null;
  const rec = sessions.get(t);
  if (!rec) return null;
  if (!Number.isFinite(Number(rec.expiresAt)) || Number(rec.expiresAt) <= Date.now()) {
    sessions.delete(t);
    return null;
  }
  return rec;
}

function me(token) {
  const rec = verify(token);
  if (!rec) return { ok: false, status: 401, error: "未登录或登录已过期" };
  return {
    ok: true,
    status: 200,
    data: {
      username: rec.username,
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt
    }
  };
}

function logout(token) {
  const t = String(token || "").trim();
  if (t) sessions.delete(t);
  return { ok: true, status: 200, data: { loggedOut: true } };
}

function extractToken(req) {
  if (!req || !req.headers) return "";
  const auth = String(req.headers["authorization"] || "").trim();
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (m && m[1]) return m[1].trim();
  const xToken = String(req.headers["x-admin-token"] || "").trim();
  if (xToken) return xToken;
  return "";
}

module.exports = {
  login,
  logout,
  me,
  verify,
  extractToken,
  adminUsername,
  adminPassword,
  tokenTtlMs
};
