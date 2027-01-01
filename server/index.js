"use strict";
/*
 * 造化仙府 多账号服务端
 * - HTTP (auth API) + WebSocket on port 5300:
 *     POST /api/auth/register, POST /api/auth/login, GET /api/auth/me, POST /api/auth/logout
 *     ws://<host>:5300/ws  (protobuf + XOR framing)
 * - Local panel data HTTP on port 5301: GET /panels
 * - Per-account/per-role save isolation via store.runWithSave + AsyncLocalStorage
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const { WebSocketServer } = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");
const store = require("./lib/store");
const handlers = require("./lib/handlers");
const accounts = require("./lib/accounts");
const chat = require("./lib/chat");
const paths = require("./lib/paths");

const SERVER_STARTED_AT = Date.now();
const ADMIN_DIST_DIR = process.env.ZH_ADMIN_DIST
  ? path.resolve(process.env.ZH_ADMIN_DIST)
  : path.join(paths.PROJECT_ROOT, "admin", "dist");
let adminApi = null;

// Request journal: set ZH_LOG=0 to disable. Every decoded request and every
// emitted response is appended as one JSON line, so client UI coverage can be
// audited from the real game rather than guessed.
const LOG_ENABLED = process.env.ZH_LOG !== "0";
const LOG_DIR = paths.LOG_DIR;
const LOG_PATH = path.join(LOG_DIR, "requests.jsonl");
const LOG_MAX_BYTES = Number(process.env.ZH_LOG_MAX_MB || 32) * 1024 * 1024;
let logStream = null;

function archiveOversizedLog() {
  let size = 0;
  try { size = fs.statSync(LOG_PATH).size; } catch (e) { return; }
  if (size < LOG_MAX_BYTES) return;
  try {
    const dir = path.join(LOG_DIR, "archive");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = path.join(dir, "requests-" + stamp + ".jsonl");
    fs.renameSync(LOG_PATH, dest);
    console.log("请求日志已归档: " + dest + " (" + Math.round(size / 1024 / 1024) + " MB)");
  } catch (e) {
    console.error("日志归档失败:", e.message);
  }
}

function openLogStream() {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    logStream = fs.createWriteStream(LOG_PATH, { flags: "a" });
  } catch (e) {
    console.error("日志文件打开失败:", e.message);
    logStream = null;
  }
}

function rotateIfNeeded() {
  if (!logStream) return;
  let size = 0;
  try { size = fs.statSync(LOG_PATH).size; } catch (e) { return; }
  if (size < LOG_MAX_BYTES) return;
  try { logStream.end(); } catch (e) { /* ignore */ }
  try {
    const bak = LOG_PATH + ".1";
    if (fs.existsSync(bak)) fs.unlinkSync(bak);
    fs.renameSync(LOG_PATH, bak);
    console.log("请求日志已轮转: " + LOG_PATH + " -> " + bak);
  } catch (e) {
    console.error("日志轮转失败:", e.message);
  }
  openLogStream();
}

if (LOG_ENABLED) {
  archiveOversizedLog();
  openLogStream();
}

const reqCounters = new Map();
function shouldLogRequest(name) {
  const nowSec = Math.floor(Date.now() / 1000);
  let c = reqCounters.get(name);
  if (!c || c.sec !== nowSec) {
    c = { sec: nowSec, n: 0 };
    reqCounters.set(name, c);
  }
  c.n++;
  return c.n <= 20 || c.n % 100 === 0;
}

const SECRET_LOG_KEY_RE = /^(?:token|relogintoken|authorcode|password|passwd|secret|sessionkey|nonce)$/i;
function sanitizeForLog(value, depth) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return "[depth]";
  if (Array.isArray(value)) return value.map(function (item) { return sanitizeForLog(item, depth + 1); });
  if (typeof value !== "object") return value;
  const out = {};
  Object.keys(value).forEach(function (k) {
    if (SECRET_LOG_KEY_RE.test(k)) out[k] = "[redacted]";
    else out[k] = sanitizeForLog(value[k], depth + 1);
  });
  return out;
}

let journalLines = 0;
function journal(entry) {
  if (!logStream) return;
  const safe = Object.assign({}, entry, { t: Date.now() });
  if (safe.body !== undefined) safe.body = sanitizeForLog(safe.body, 0);
  try { logStream.write(JSON.stringify(safe) + "\n"); } catch (e) { /* ignore */ }
  if (++journalLines % 2000 === 0) rotateIfNeeded();
}

const PORT = paths.PORT;
const HOST = paths.HOST;
const MAX_PAYLOAD = 32 * 1024 * 1024;
const PANEL_PORT = paths.PANEL_PORT;
const MAX_HTTP_BODY = 64 * 1024;

function ts() {
  return new Date().toISOString().replace("T", " ").replace("Z", "");
}

// Connected sockets (session state lives on socket.session).
const clients = new Set();
let pushSerial = 1000000;

function makeContext(socket) {
  return {
    log: function (msg) {
      console.log("[" + ts() + "] " + msg);
    },
    journal: function (entry) {
      try { journal(entry); } catch (e) {}
    },
    ws: socket || null,
    session: socket && socket.session ? socket.session : null,
    isRoleOnline: function (roleId) {
      const rid = Number(roleId) || 0;
      if (rid <= 0) return false;
      let online = false;
      clients.forEach(function (other) {
        if (!other || other.readyState !== 1 || !other.session) return;
        if (other.session.saveKey && Number(other.session.roleId) === rid) online = true;
      });
      return online;
    },
    pushToRole: function (roleId, frames) {
      const rid = Number(roleId) || 0;
      if (rid <= 0 || !Array.isArray(frames) || !frames.length) return 0;
      let sent = 0;
      clients.forEach(function (other) {
        if (!other || other.readyState !== 1 || !other.session) return;
        if (other.session.saveKey && Number(other.session.roleId) === rid) {
          frames.forEach(function (f) { sendPushFrame(other, f); sent++; });
        }
      });
      return sent;
    },
    pushToAll: function (frames) {
      if (!Array.isArray(frames) || !frames.length) return 0;
      let sent = 0;
      clients.forEach(function (other) {
        if (!other || other.readyState !== 1 || !other.session || !other.session.saveKey) return;
        frames.forEach(function (f) { sendPushFrame(other, f); sent++; });
      });
      return sent;
    },
    kickUserSessions: function (userId, exceptSocket, reason) {
      const uid = Number(userId);
      clients.forEach(function (other) {
        if (!other || other === exceptSocket || other.readyState !== 1) return;
        const sess = other.session;
        // Only kick connections that already hold a bound game session. Two
        // connections doing CSLogin concurrently from the login screen must not
        // kick each other (that race left zero live connections).
        if (sess && sess.authed && sess.saveKey && Number(sess.userId) === uid) {
          sendControlLogoff(other, reason === undefined ? 2 : reason);
        }
      });
    }
  };
}

// ---- local panel data (port 5301) ----
// Some official UI prefabs live in remote bundles that the mini-game package
// does not contain (GuildBundle, arena/tower assets). The web harness renders
// local stand-in panels for those entries; this fixed read-only endpoint gives
// them real save data. No user-supplied host/path is used.
const ARENA_BOT_ROWS = [
  { name: "云中客", score: 1050 },
  { name: "青莲剑客", score: 1020 },
  { name: "无名散修", score: 990 }
];

function emptyPanelsPayload() {
  return {
    guild: null,
    arena: { score: 1000, rank: 1, attacks: 0, wins: 0, opponents: ARENA_BOT_ROWS },
    tower: {
      passed: [],
      dispatch: {},
      stages: [
        { id: 1, name: "第一关 · 妖潮来袭" },
        { id: 2, name: "第二关 · 双煞临门" },
        { id: 3, name: "第三关 · 万妖之主" }
      ]
    }
  };
}

function panelsPayload(s) {
  if (!s || typeof s !== "object") return emptyPanelsPayload();
  const p = s.player || {};
  const cfgArena = (s.arena && s.arena.cfgs && s.arena.cfgs["1001"]) || {};
  const a = {
    score: Number(cfgArena.score) || Number(s.arena && s.arena.score) || 1000,
    rank: Number(cfgArena.rank) || Number(s.arena && s.arena.rank) || 1,
    attacks: Number(s.arena && s.arena.attacks) || 5,
    wins: Number(s.arena && s.arena.wins) || 0
  };
  const td = s.td || { passed: [], dispatch: {} };
  const g = s.guild;
  return {
    guild: g ? {
      name: g.name,
      level: g.level,
      exp: g.exp || 0,
      notice: g.notice || "",
      members: 1,
      leader: p.name || "道友",
      createTime: g.createTime || 0
    } : null,
    arena: {
      score: Number(a.score) || 1000,
      rank: Number(a.rank) || 1,
      attacks: Number(a.attacks) || 0,
      wins: Number(a.wins) || 0,
      opponents: ARENA_BOT_ROWS
    },
    tower: {
      passed: td.passed || [],
      dispatch: td.dispatch || {},
      stages: [
        { id: 1, name: "第一关 · 妖潮来袭" },
        { id: 2, name: "第二关 · 双煞临门" },
        { id: 3, name: "第三关 · 万妖之主" }
      ]
    }
  };
}

const panelServer = http.createServer(function (req, res) {
  const url = String(req.url || "").split("?")[0];
  const origin = String(req.headers.origin || "");
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (url === "/panels") {
    let s = null;
    try {
      const q = new URL(req.url || "/", "http://localhost");
      const token = extractBearerToken(req, q);
      const verified = token ? accounts.verifyToken(token) : null;
      if (!verified) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const prefix = "u_" + Number(verified.userId) + "_s_";
      let qKey = q.searchParams.get("saveKey") || "";
      if (qKey && qKey.indexOf(prefix) !== 0) qKey = "";
      if (!qKey) {
        const roles = store.listUserRoles(verified.userId);
        if (roles.length) qKey = "u_" + Number(verified.userId) + "_s_" + (Number(roles[0].ServerId) || 1);
      }
      if (qKey) s = store.peekSave(qKey);
    } catch (e) { s = null; }
    res.statusCode = 200;
    res.end(JSON.stringify(panelsPayload(s)));
    return;
  }
  res.statusCode = 404;
  res.end('{"error":"not found"}');
});
panelServer.listen(PANEL_PORT, "127.0.0.1", function () {
  console.log(" 本地替代面板数据: http://127.0.0.1:" + PANEL_PORT + "/panels (Bearer 鉴权)");
});
// 未监听 error 时，面板端口被占用（EADDRINUSE）会抛未捕获异常直接崩掉整个进程。
panelServer.on("error", function (err) {
  console.error("[" + ts() + "] 面板服务错误 (port " + PANEL_PORT + "): " + err.message);
});

// ---- HTTP auth API + WebSocket server on port 5300 ----
function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function sendJson(res, status, obj) {
  if (res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function extractBearerToken(req, urlObj) {
  const auth = String((req && req.headers && req.headers["authorization"]) || "");
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (m && m[1]) return m[1].trim();
  if (urlObj && urlObj.searchParams) {
    const q = urlObj.searchParams.get("token");
    if (q) return q.trim();
  }
  return "";
}

function readJsonBody(req, cb) {
  let chunks = [];
  let total = 0;
  let done = false;
  function finish(err, obj) {
    if (done) return;
    done = true;
    cb(err, obj);
  }
  const len = Number(req.headers["content-length"]);
  if (Number.isFinite(len) && len > MAX_HTTP_BODY) {
    finish({ status: 413, error: "请求体过大" });
    return;
  }
  req.on("data", function (chunk) {
    if (done) return;
    total += chunk.length;
    if (total > MAX_HTTP_BODY) {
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
        return finish({ status: 400, error: "请求格式错误" });
      }
      finish(null, obj);
    } catch (e) {
      finish({ status: 400, error: "请求格式错误" });
    }
  });
  req.on("error", function () {
    finish({ status: 400, error: "请求读取失败" });
  });
}

function findSocketsByToken(token) {
  const out = [];
  if (!token) return out;
  clients.forEach(function (sock) {
    if (!sock || sock.readyState !== 1 || !sock.session) return;
    if (sock.session.authed && sock.session.token === token) out.push(sock);
  });
  return out;
}

function clearBoundSession(session) {
  if (!session) return;
  session.saveKey = null;
  session.serverId = 0;
  session.roleId = 0;
  session.reLoginToken = "";
}

function sendControlLogoff(sock, reason) {
  if (!sock) return;
  try {
    const respId = proto.idByName("SCLogoff");
    if (respId === null) return;
    const payload = proto.encodeMessage("SCLogoff", { Reason: reason });
    const out = framing.encodeServerFrame(respId, 0, pushSerial++, payload, 0);
    if (sock.readyState === 1) {
      sock.send(out, { binary: true }, function () {
        try { sock.close(1000, "logoff"); } catch (e) {}
      });
    } else {
      try { sock.close(); } catch (e) {}
    }
  } catch (e) {
    try { sock.close(); } catch (err) {}
  }
}

// ---- admin helpers: online list / kick / static hosting ----
function getOnlinePlayers() {
  const map = new Map();
  clients.forEach(function (sock) {
    if (!sock || sock.readyState !== 1 || !sock.session) return;
    const sess = sock.session;
    if (!sess.authed || !sess.saveKey) return;
    const key = sess.saveKey;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        roleId: Number(sess.roleId) || 0,
        userId: Number(sess.userId) || 0,
        username: sess.username || "",
        nickname: sess.nickname || "",
        saveKey: sess.saveKey,
        serverId: Number(sess.serverId) || 0,
        sockets: 0
      };
      map.set(key, entry);
    }
    entry.sockets++;
  });
  return Array.from(map.values());
}

function kickRole(roleId, reason) {
  const rid = Number(roleId) || 0;
  let kicked = 0;
  if (rid <= 0) return 0;
  clients.forEach(function (sock) {
    if (!sock || sock.readyState !== 1 || !sock.session) return;
    const sess = sock.session;
    if (sess.saveKey && Number(sess.roleId) === rid) {
      kicked++;
      sess.authed = false;
      sess.token = "";
      clearBoundSession(sess);
      sendControlLogoff(sock, reason === undefined ? 2 : reason);
    }
  });
  return kicked;
}

function kickUser(userId, reason) {
  const uid = Number(userId) || 0;
  let kicked = 0;
  if (uid <= 0) return 0;
  clients.forEach(function (sock) {
    if (!sock || sock.readyState !== 1 || !sock.session) return;
    const sess = sock.session;
    if (Number(sess.userId) === uid) {
      kicked++;
      sess.authed = false;
      sess.token = "";
      clearBoundSession(sess);
      sendControlLogoff(sock, reason === undefined ? 2 : reason);
    }
  });
  return kicked;
}

const ADMIN_MIME = {
  ".html": "text/html",
  ".htm": "text/html",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".txt": "text/plain",
  ".xml": "application/xml",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4"
};

function serveAdminStatic(req, res, pathname) {
  const method = String(req.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
    return;
  }
  const distDir = path.resolve(ADMIN_DIST_DIR);
  const indexFile = path.join(distDir, "index.html");
  if (!fs.existsSync(indexFile)) {
    sendJson(res, 404, { ok: false, error: "管理后台前端尚未构建（缺少 admin/dist/index.html）" });
    return;
  }
  let rel = pathname === "/admin" ? "/" : pathname.slice("/admin".length);
  if (!rel.startsWith("/")) rel = "/" + rel;
  let decoded = rel;
  try { decoded = decodeURIComponent(rel); } catch (e) { decoded = rel; }
  const relNorm = decoded.replace(/\\/g, "/").replace(/^\/+/, "");
  const segments = relNorm.split("/").filter(Boolean);
  if (segments.indexOf("..") >= 0) {
    sendJson(res, 404, { ok: false, error: "not found" });
    return;
  }
  let filePath = null;
  if (relNorm) {
    const cand = path.resolve(distDir, relNorm);
    const rootWithSep = distDir + path.sep;
    if (cand === distDir || cand.startsWith(rootWithSep)) {
      try {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) filePath = cand;
      } catch (e) { /* fall through to SPA fallback */ }
    }
  }
  // /admin, /admin/ and unknown client routes fall back to index.html.
  if (!filePath) filePath = indexFile;
  const ext = path.extname(filePath).toLowerCase();
  const mime = ADMIN_MIME[ext] || "application/octet-stream";
  const withCharset = /^text\//.test(mime) || mime === "application/javascript" || mime === "application/json" || mime === "application/xml";
  let content;
  try {
    content = fs.readFileSync(filePath);
  } catch (e) {
    sendJson(res, 500, { ok: false, error: "读取静态资源失败" });
    return;
  }
  res.writeHead(200, {
    "Content-Type": mime + (withCharset ? "; charset=utf-8" : ""),
    "Content-Length": content.length,
    "Cache-Control": path.basename(filePath) === "index.html" ? "no-cache" : "public, max-age=31536000, immutable"
  });
  if (method === "HEAD") res.end();
  else res.end(content);
}

function initAdminApi() {
  const createAdminApi = require("./lib/admin_api");
  const pushCtx = makeContext(null);
  adminApi = createAdminApi({
    startedAt: SERVER_STARTED_AT,
    adminDistDir: ADMIN_DIST_DIR,
    getOnlinePlayers: getOnlinePlayers,
    kickRole: kickRole,
    kickUser: kickUser,
    pushToRole: pushCtx.pushToRole,
    pushToAll: pushCtx.pushToAll
  });
}

function handleHttp(req, res) {
  const method = String(req.method || "GET").toUpperCase();
  let urlObj;
  try { urlObj = new URL(req.url || "/", "http://localhost"); } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "请求格式错误" }));
    return;
  }
  const pathname = urlObj.pathname || "/";

  if (pathname === "/api/admin" || pathname.startsWith("/api/admin/")) {
    if (!adminApi) {
      sendJson(res, 503, { ok: false, error: "管理后台接口尚未初始化" });
      return;
    }
    adminApi.handle(req, res, urlObj);
    return;
  }

  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    serveAdminStatic(req, res, pathname);
    return;
  }

  if (!pathname.startsWith("/api/")) {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "not found" }));
    return;
  }

  setCors(res);
  if (method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === "/api/auth/register") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
      return;
    }
    readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, err.status || 400, { ok: false, error: err.error || "请求格式错误" });
      const r = accounts.register(body);
      sendJson(res, r.status, r.body);
    });
    return;
  }

  if (pathname === "/api/auth/login") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
      return;
    }
    readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, err.status || 400, { ok: false, error: err.error || "请求格式错误" });
      if (adminApi && typeof adminApi.checkLoginBan === "function") {
        const ban = adminApi.checkLoginBan(body && body.username);
        if (ban && ban.banned) {
          sendJson(res, 403, { ok: false, error: "账号已被封禁" + (ban.reason ? "：" + ban.reason : "") });
          return;
        }
      }
      const r = accounts.login(body);
      sendJson(res, r.status, r.body);
    });
    return;
  }

  if (pathname === "/api/auth/me") {
    if (method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
      return;
    }
    const token = extractBearerToken(req, urlObj);
    const r = accounts.me(token);
    sendJson(res, r.status, r.body);
    return;
  }

  if (pathname === "/api/auth/logout") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
      return;
    }
    const headerToken = extractBearerToken(req, urlObj);
    readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, err.status || 400, { ok: false, error: err.error || "请求格式错误" });
      const token = headerToken || String((body && body.token) || "");
      if (!token) {
        sendJson(res, 401, { ok: false, error: "未登录或登录已过期" });
        return;
      }
      const matched = findSocketsByToken(token);
      accounts.logout(token); // revokes token + associated reLogin record
      matched.forEach(function (sock) {
        if (sock.session) {
          sock.session.authed = false;
          sock.session.token = "";
          clearBoundSession(sock.session);
        }
        sendControlLogoff(sock, 0);
      });
      sendJson(res, 200, { ok: true });
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: "not found" });
}

initAdminApi();

const httpServer = http.createServer(handleHttp);
httpServer.listen(PORT, HOST, function () {
  console.log("==============================================");
  console.log(" 造化仙府 多账号服务端已启动");
  console.log(" 监听: ws://" + HOST + ":" + PORT + "/ws");
  console.log(" HTTP API: http://" + HOST + ":" + PORT + "/api/auth/*");
  console.log(" 管理后台: http://" + HOST + ":" + PORT + "/admin  (API: /api/admin/*)");
  console.log(" 存档目录: " + store.SAVES_DIR);
  console.log(" 数据目录: " + paths.DATA_DIR);
  console.log(" 日志目录: " + paths.LOG_DIR);
  console.log(" 配置来源: " + paths.CONFIG_SOURCES.join(" | "));
  console.log("==============================================");
});
httpServer.on("error", function (err) {
  console.error("[" + ts() + "] 服务器错误: " + err.message);
});

const wss = new WebSocketServer({
  server: httpServer,
  maxPayload: MAX_PAYLOAD,
  perMessageDeflate: false
});

// Per-socket FIFO batch queue. Every response list (and every single push
// frame) is sent as one atomic batch: all frames of an earlier request are
// written before any frame of a later request on the same socket. Without
// this, chaining socket.send callbacks per-request lets two concurrent
// requests interleave their frames (A0,B0,A1,B1...), which can deliver a
// stale SCBuildingInfoV2 / task snapshot after a newer one.
function enqueueSocketBatch(socket, run) {
  if (!socket || socket.readyState !== 1) return;
  let queue = socket._outBatchQueue;
  if (!queue) {
    queue = [];
    socket._outBatchQueue = queue;
  }
  queue.push(run);
  drainSocketBatchQueue(socket);
}

function clearSocketBatchQueue(socket) {
  if (!socket) return;
  if (socket._outBatchQueue) socket._outBatchQueue.length = 0;
}

function drainSocketBatchQueue(socket) {
  if (!socket || socket._outBatchBusy) return;
  const queue = socket._outBatchQueue;
  if (!queue || !queue.length) return;
  if (socket.readyState !== 1) {
    queue.length = 0;
    return;
  }
  socket._outBatchBusy = true;
  const run = queue.shift();
  let finished = false;
  const done = function () {
    if (finished) return;
    finished = true;
    socket._outBatchBusy = false;
    if (socket.readyState !== 1) {
      clearSocketBatchQueue(socket);
      return;
    }
    if (socket._outBatchQueue && socket._outBatchQueue.length) {
      setImmediate(function () { drainSocketBatchQueue(socket); });
    }
  };
  try {
    run(done);
  } catch (e) {
    done();
  }
}

function sendPushFrame(socket, f) {
  if (!socket || socket.readyState !== 1) return;
  const respId = proto.idByName(f.name);
  if (respId === null) return;
  let payload;
  try {
    payload = proto.encodeMessage(f.name, f.obj);
  } catch (e) {
    console.log("推送编码失败 " + f.name + ": " + e.message);
    return;
  }
  const out = framing.encodeServerFrame(respId, 0, pushSerial++, payload, 0);
  enqueueSocketBatch(socket, function (done) {
    if (socket.readyState !== 1) {
      done();
      return;
    }
    socket.send(out, { binary: true }, function (err) {
      if (err) console.log("推送失败 " + f.name + ": " + err.message);
      done();
    });
  });
  journal({ dir: "s2c", push: true, res: f.name, body: f.obj });
}

// Per-saveKey tick: only advance/settle saves that have a connected authed
// client, and only push resulting frames to sockets bound to that saveKey.
setInterval(function () {
  const groups = new Map();
  clients.forEach(function (sock) {
    if (!sock || sock.readyState !== 1 || !sock.session) return;
    const sess = sock.session;
    if (!sess.authed || !sess.saveKey) return;
    let arr = groups.get(sess.saveKey);
    if (!arr) {
      arr = [];
      groups.set(sess.saveKey, arr);
    }
    arr.push(sock);
  });
  groups.forEach(function (sockets, saveKey) {
    let frames = [];
    try {
      frames = store.runWithSave(saveKey, function () {
        return handlers.tick();
      });
    } catch (e) {
      console.error("tick 异常 (" + saveKey + "): " + e.message);
      return;
    }
    if (!frames || !frames.length) return;
    sockets.forEach(function (sock) {
      frames.forEach(function (f) {
        sendPushFrame(sock, f);
      });
    });
  });
}, 1000);

wss.on("connection", function (socket, request) {
  const reqUrl = (request && request.url) || "";
  if (reqUrl.startsWith("/chat")) {
    chat.handleConnection(socket, request);
    return;
  }
  const remote = request && request.socket ? request.socket.remoteAddress : "unknown";
  socket._httpHost = (request && request.headers && request.headers.host) || "";
  console.log("[" + ts() + "] 客户端连接: " + remote);
  socket.session = {
    authed: false,
    userId: 0,
    username: "",
    nickname: "",
    token: "",
    reLoginToken: "",
    serverId: 0,
    roleId: 0,
    saveKey: null,
    sSerialId: 0,
    shopInfoPushes: 0
  };
  clients.add(socket);
  const ctx = makeContext(socket);

  function sendResponses(list, cSerialId, reqName) {
    // Queue the whole response list as one per-socket FIFO batch so frames of
    // concurrent requests can never interleave on the wire.
    const arr = Array.isArray(list) ? list : [];
    // 仅主响应帧回写请求的 cSerialId；其余推送/通知帧统一 cserial=0，
    // 避免客户端 SendWithHandle/SendWithCallback 按 cserial 匹配时被前置 push 劫持。
    const expectedName = reqName && typeof handlers.resolveResponseName === "function"
      ? handlers.resolveResponseName(reqName)
      : null;
    let primaryIndex = -1;
    if (expectedName) {
      primaryIndex = arr.findIndex(function (r) { return r && r.name === expectedName; });
    }
    if (primaryIndex < 0) {
      primaryIndex = arr.findIndex(function (r) { return r && proto.idByName(r.name) !== null; });
    }
    enqueueSocketBatch(socket, function (done) {
      let finished = false;
      const finish = function () {
        if (finished) return;
        finished = true;
        done();
      };
      function sendAt(index) {
        if (finished) return;
        if (index >= arr.length) return finish();
        const resp = arr[index];
        if (!resp) return sendAt(index + 1);
        if (resp.delayMs > 0) {
          const delay = resp.delayMs;
          resp.delayMs = 0;
          setTimeout(function () {
            if (socket.readyState === 1) sendAt(index);
            else finish();
          }, delay);
          return;
        }
        const respId = proto.idByName(resp.name);
        if (respId === null) {
          ctx.log("响应类型未注册: " + resp.name);
          return sendAt(index + 1);
        }
        let payload;
        try {
          payload = proto.encodeMessage(resp.name, resp.obj);
        } catch (e) {
          ctx.log("编码失败 " + resp.name + ": " + e.message);
          return sendAt(index + 1);
        }
        if (socket.readyState !== 1) return finish();
        socket.session.sSerialId = (socket.session.sSerialId + 1) >>> 0;
        const sSerial = socket.session.sSerialId;
        const frameCid = index === primaryIndex ? cSerialId : 0;
        const out = framing.encodeServerFrame(respId, frameCid, sSerial, payload, 0);
        if (resp.name !== "SCPong") {
          ctx.log(">> " + resp.name + " id=" + respId + " cserial=" + frameCid + " bytes=" + out.length);
        }
        socket.send(out, { binary: true }, function (err) {
          if (err) ctx.log("发送失败 " + resp.name + ": " + err.message);
          if (resp.closeAfter) {
            clearSocketBatchQueue(socket);
            clients.delete(socket);
            try { socket.close(1000, "logoff"); } catch (e) {}
            return finish();
          }
          if (socket.readyState !== 1) return finish();
          sendAt(index + 1);
        });
      }
      sendAt(0);
    });
  }

  socket.on("message", function (data, isBinary) {
    let frame;
    try {
      frame = framing.decodeClientFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
    } catch (e) {
      ctx.log("解帧失败: " + e.message);
      return;
    }
    if (!frame) {
      ctx.log("空帧/过短帧 (" + (data ? data.length : 0) + "B)");
      return;
    }

    const name = proto.nameById(frame.msgId);
    if (!name) {
      ctx.log("未注册消息ID " + frame.msgId + " (cserial=" + frame.cSerialId + ")");
      return;
    }

    let body = {};
    try {
      body = proto.decodeMessage(name, frame.body);
    } catch (e) {
      ctx.log("解码失败 " + name + ": " + e.message);
      return;
    }

    if (name !== "CSPing" && shouldLogRequest(name)) {
      ctx.log("<< " + name + " id=" + frame.msgId + " cserial=" + frame.cSerialId);
    }

    const PRE_AUTH_ALLOWED = { CSServerListLS: 1, CSReLogin: 1, CSPing: 1, CSLogoff: 1 };
    const PRE_SAVE_ALLOWED = { CSServerListLS: 1, CSLogin: 1, CSReLogin: 1, CSPing: 1, CSLogoff: 1, CSLatency: 1 };
    if (!socket.session.authed && !PRE_AUTH_ALLOWED[name]) {
      sendResponses([{ name: "SCLogoff", obj: { Reason: 8 }, closeAfter: true }], frame.cSerialId, name);
      return;
    }
    // An authenticated session that has not completed CSLogin (or whose save
    // binding was cleared) must not dispatch stateful handlers outside
    // runWithSave: store.get() would return null and the handler would throw.
    if (socket.session.authed && !socket.session.saveKey && !PRE_SAVE_ALLOWED[name]) {
      ctx.log("拒绝未绑定存档的请求 " + name);
      journal({ dir: "c2s", req: name, id: frame.msgId, explicit: handlers.isExplicit(name), rejected: "no-save" });
      sendResponses([{ name: "SCLogoff", obj: { Reason: 8 }, closeAfter: true }], frame.cSerialId, name);
      return;
    }

    let responses = [];
    try {
      if (socket.session.saveKey) {
        responses = store.runWithSave(socket.session.saveKey, function () {
          return handlers.handle(ctx, { name: name, body: body, msgId: frame.msgId, cSerialId: frame.cSerialId });
        });
      } else {
        responses = handlers.handle(ctx, { name: name, body: body, msgId: frame.msgId, cSerialId: frame.cSerialId });
      }
    } catch (e) {
      const errMsg = (e && e.message) ? e.message : String(e);
      ctx.log("处理异常 " + name + ": " + errMsg);
      console.error("[" + ts() + "] 处理异常 " + name + " (msgId=" + frame.msgId + ", cserial=" + frame.cSerialId + "): " + errMsg);
      if (e && e.stack) console.error("[" + ts() + "] " + e.stack);
      journal({ dir: "s2c", req: name, error: errMsg });
      const fallbackName = typeof handlers.resolveResponseName === "function"
        ? handlers.resolveResponseName(name)
        : null;
      if (fallbackName) {
        responses = [{ name: fallbackName, obj: {} }];
      } else {
        return;
      }
    }

    journal({
      dir: "c2s",
      req: name,
      id: frame.msgId,
      explicit: handlers.isExplicit(name),
      body: body
    });
    responses.forEach(function (r) {
      journal({ dir: "s2c", req: name, res: r.name, body: r.obj });
    });

    sendResponses(responses, frame.cSerialId, name);
  });

  socket.on("close", function (code, reason) {
    clearSocketBatchQueue(socket);
    socket._outBatchBusy = false;
    clients.delete(socket);
    console.log("[" + ts() + "] 客户端断开: code=" + code + (reason ? " reason=" + reason.toString() : ""));
  });

  socket.on("error", function (err) {
    clearSocketBatchQueue(socket);
    socket._outBatchBusy = false;
    clients.delete(socket);
    console.log("[" + ts() + "] socket 错误: " + err.message);
  });
});

wss.on("error", function (err) {
  console.error("[" + ts() + "] websocket 错误: " + err.message);
});
