"use strict";
/*
 * Admin panel session authentication.
 *
 * Default credentials are admin / admin123 and can be overridden with
 * ZH_ADMIN_USER / ZH_ADMIN_PASS. Once an administrator changes the password
 * through the panel, the new password is stored as a salted scrypt hash in
 * DATA_DIR/admin_credentials.json and takes precedence over the env/default
 * password across restarts. Sessions are kept in memory (tokens are
 * invalidated when the server restarts) and have a configurable TTL.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const paths = require("./paths");

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const PASSWORD_MIN_LEN = 6;
const PASSWORD_MAX_LEN = 128;
const SCRYPT_KEYLEN = 64;
const CREDENTIALS_PATH = path.join(paths.DATA_DIR, "admin_credentials.json");
const sessions = new Map(); // token -> { username, createdAt, expiresAt }

function tokenTtlMs() {
  const n = Number(process.env.ZH_ADMIN_TOKEN_TTL_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_MS;
}

function adminUsername() {
  return process.env.ZH_ADMIN_USER || "admin";
}

// Fallback/initial password from env or built-in default. Once a persisted
// credential exists it is superseded by the hashed password on disk.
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

function isHexString(v) {
  return typeof v === "string" && v.length > 0 && v.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(v);
}

function hashPassword(password, saltHex) {
  const salt = Buffer.from(saltHex, "hex");
  return crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString("hex");
}

function verifyHashedPassword(password, saltHex, hashHex) {
  try {
    const expected = Buffer.from(String(hashHex || ""), "hex");
    if (expected.length !== SCRYPT_KEYLEN) return false;
    const actual = crypto.scryptSync(String(password), Buffer.from(String(saltHex || ""), "hex"), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (e) {
    return false;
  }
}

let credentialsWarned = false;

function warnCredentialsOnce(msg, err) {
  if (credentialsWarned) return;
  credentialsWarned = true;
  console.warn("[admin_auth] " + msg + (err ? " (" + (err.message || err) + ")" : ""));
}

// Returns { state: "ok", cred } | { state: "missing" } | { state: "corrupt" | "error" }.
// A missing file means the panel still uses the initial env/default password;
// an existing but unreadable/corrupt file fails closed (no password accepted)
// so a damaged file can never silently downgrade back to the default secret.
function readCredentialsState() {
  let raw;
  try {
    raw = fs.readFileSync(CREDENTIALS_PATH, "utf8");
  } catch (e) {
    if (e && e.code === "ENOENT") return { state: "missing" };
    warnCredentialsOnce("unable to read credentials file; admin login disabled until fixed: " + CREDENTIALS_PATH, e);
    return { state: "error" };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    warnCredentialsOnce("corrupt credentials file; admin login disabled until fixed: " + CREDENTIALS_PATH, e);
    return { state: "corrupt" };
  }
  if (!parsed || typeof parsed !== "object") return { state: "corrupt" };
  if (parsed.algo && parsed.algo !== "scrypt") return { state: "corrupt" };
  if (!isHexString(parsed.salt) || Buffer.from(parsed.salt, "hex").length < 8) return { state: "corrupt" };
  if (!isHexString(parsed.passwordHash) || Buffer.from(parsed.passwordHash, "hex").length !== SCRYPT_KEYLEN) return { state: "corrupt" };
  return { state: "ok", cred: parsed };
}

function atomicWriteCredentials(payload) {
  const dir = path.dirname(CREDENTIALS_PATH);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = CREDENTIALS_PATH + "." + process.pid + "." + Date.now() + "." + Math.floor(Math.random() * 100000) + ".tmp";
  const json = JSON.stringify(payload, null, 2);
  fs.writeFileSync(tmp, json, { encoding: "utf8", mode: 0o600 });
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmp, CREDENTIALS_PATH);
      try { fs.chmodSync(CREDENTIALS_PATH, 0o600); } catch (e) { /* best effort */ }
      return;
    } catch (e) {
      if (attempt === 4) {
        try {
          fs.writeFileSync(CREDENTIALS_PATH, json, { encoding: "utf8", mode: 0o600 });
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

function verifyAdminPassword(password) {
  const st = readCredentialsState();
  if (st.state === "ok") return verifyHashedPassword(password, st.cred.salt, st.cred.passwordHash);
  if (st.state === "missing") return safeEqual(password, adminPassword());
  return false;
}

function cleanupExpired() {
  const now = Date.now();
  sessions.forEach(function (rec, token) {
    if (!rec || !Number.isFinite(Number(rec.expiresAt)) || Number(rec.expiresAt) <= now) {
      sessions.delete(token);
    }
  });
}

function createSession(username) {
  const now = Date.now();
  const token = crypto.randomBytes(32).toString("hex");
  const rec = {
    username: username,
    createdAt: now,
    expiresAt: now + tokenTtlMs()
  };
  sessions.set(token, rec);
  return {
    token: token,
    username: rec.username,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt
  };
}

function login(body) {
  cleanupExpired();
  const username = body && typeof body.username === "string" ? body.username.trim() : "";
  const password = body && typeof body.password === "string" ? body.password : "";
  if (!username || !password) {
    return { ok: false, status: 401, error: "用户名或密码错误" };
  }
  // Evaluate both comparisons so a missing username/password cannot short-circuit timing.
  const userOk = safeEqual(username, adminUsername());
  const passOk = verifyAdminPassword(password);
  if (!userOk || !passOk) {
    return { ok: false, status: 401, error: "用户名或密码错误" };
  }
  return {
    ok: true,
    status: 200,
    data: createSession(adminUsername())
  };
}

function changePassword(token, body) {
  const rec = verify(token);
  if (!rec) return { ok: false, status: 401, error: "未登录或登录已过期" };
  const b = body && typeof body === "object" ? body : {};
  if (typeof b.currentPassword !== "string" || b.currentPassword.length === 0) {
    return { ok: false, status: 400, error: "请输入当前密码" };
  }
  if (typeof b.newPassword !== "string" || b.newPassword.length === 0) {
    return { ok: false, status: 400, error: "请输入新密码" };
  }
  const currentPassword = b.currentPassword;
  const newPassword = b.newPassword;
  if (newPassword.length < PASSWORD_MIN_LEN || newPassword.length > PASSWORD_MAX_LEN) {
    return { ok: false, status: 400, error: "新密码长度需为 6-128 位" };
  }
  if (b.confirmPassword !== undefined && b.confirmPassword !== null) {
    if (typeof b.confirmPassword !== "string" || b.confirmPassword !== newPassword) {
      return { ok: false, status: 400, error: "两次输入的新密码不一致" };
    }
  }
  if (!verifyAdminPassword(currentPassword)) {
    return { ok: false, status: 400, error: "当前密码错误", reason: "wrong_current_password" };
  }
  if (newPassword === currentPassword) {
    return { ok: false, status: 400, error: "新密码不能与当前密码相同" };
  }
  const now = Date.now();
  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashPassword(newPassword, salt);
  const username = adminUsername();
  const payload = {
    version: 1,
    username: username,
    algo: "scrypt",
    keylen: SCRYPT_KEYLEN,
    salt: salt,
    passwordHash: passwordHash,
    passwordUpdatedAt: now,
    updatedAt: now
  };
  try {
    atomicWriteCredentials(payload);
  } catch (e) {
    return { ok: false, status: 500, error: "密码保存失败，请稍后重试" };
  }
  // Revoke every existing admin session (including the caller's old token),
  // then issue a fresh token so the panel can stay signed in seamlessly.
  sessions.clear();
  const session = createSession(username);
  return {
    ok: true,
    status: 200,
    data: {
      username: session.username,
      token: session.token,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      changedAt: now,
      requireRelogin: false,
      message: "密码修改成功"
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
  changePassword,
  verifyAdminPassword,
  extractToken,
  adminUsername,
  adminPassword,
  tokenTtlMs,
  CREDENTIALS_PATH
};
