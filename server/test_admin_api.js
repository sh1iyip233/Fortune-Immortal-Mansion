"use strict";
/*
 * End-to-end tests for the /api/admin/* management API and /admin static hosting.
 *
 * Runs against an isolated temporary data directory (ZH_DATA_DIR / ZH_SAVES_DIR /
 * ZH_LOG_DIR / ZH_ADMIN_DIST) on ephemeral ports, so it never touches the real
 * server/data files or port 5300.
 *
 * Usage: node test_admin_api.js   (or npm run test:admin)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");
const WebSocket = require("ws");
const framing = require("./lib/framing");
const proto = require("./lib/proto");

const SERVER_DIR = __dirname;
const PROJECT_ROOT = path.resolve(SERVER_DIR, "..");

let passed = 0;
function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function ok(msg) {
  passed++;
  console.log("  [ok] " + msg);
}
function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

function getFreePort() {
  return new Promise(function (resolve, reject) {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", function () {
      const port = srv.address().port;
      srv.close(function () { resolve(port); });
    });
  });
}

function hashPassword(password, saltHex) {
  return crypto.scryptSync(String(password), Buffer.from(saltHex, "hex"), 64).toString("hex");
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), "utf8");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function makeAccount(userId, username, password, nickname) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    userId: userId,
    username: username,
    usernameLower: username.toLowerCase(),
    nickname: nickname,
    salt: salt,
    passwordHash: hashPassword(password, salt),
    createdAt: Date.now() - 86400000,
    lastLoginAt: 0
  };
}

async function waitServer(base, child, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) throw new Error("server exited early with code " + child.exitCode);
    try {
      const resp = await fetch(base + "/api/admin/me");
      if (resp.status === 401 || resp.status === 200) return;
    } catch (e) { /* not listening yet */ }
    await sleep(120);
  }
  throw new Error("server did not become ready within " + timeoutMs + "ms");
}

async function api(base, method, urlPath, opts) {
  const o = opts || {};
  const headers = Object.assign({ "Content-Type": "application/json" }, o.headers || {});
  if (o.token) headers["Authorization"] = "Bearer " + o.token;
  const resp = await fetch(base + urlPath, {
    method: method,
    headers: headers,
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined
  });
  const text = await resp.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = { raw: text }; }
  return { status: resp.status, json: json, headers: resp.headers, text: text };
}

async function rawGet(base, urlPath) {
  const resp = await fetch(base + urlPath);
  const text = await resp.text();
  return { status: resp.status, headers: resp.headers, text: text };
}

async function stopServer(proc) {
  if (!proc || proc.exitCode !== null) return;
  try { proc.kill(); } catch (e) {}
  await new Promise(function (resolve) {
    const timer = setTimeout(function () {
      try { proc.kill("SIGKILL"); } catch (e) {}
      resolve();
    }, 2000);
    proc.once("exit", function () { clearTimeout(timer); resolve(); });
  });
}

// ---- minimal WS client helpers for the online-session tests ----
function secretHash(e, t) {
  let i = 8e6,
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
  const name = proto.nameById(msgId);
  let obj = null;
  if (name) {
    try { obj = proto.decodeMessage(name, body); } catch (e) { obj = null; }
  }
  return { msgId: msgId, cSerialId: cSerialId, sSerialId: sSerialId, name: name, obj: obj };
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zh-admin-test-"));
  const dataDir = path.join(tmpRoot, "data");
  const savesDir = path.join(dataDir, "saves");
  const logsDir = path.join(tmpRoot, "logs");
  const distDir = path.join(tmpRoot, "dist");
  fs.mkdirSync(savesDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(path.join(distDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(distDir, "index.html"), "<!doctype html><html><body><div id=\"root\">Admin SPA Test</div></body></html>", "utf8");
  fs.writeFileSync(path.join(distDir, "assets", "app.js"), "console.log('admin asset ok');\n", "utf8");

  const port = await getFreePort();
  const panelPort = await getFreePort();
  const base = "http://127.0.0.1:" + port;
  let child = null;
  let serverOut = "";
  let serverErr = "";

  try {
    // 1) Generate real store saves inside the temp dir so CSLogin works normally.
    const seedEnv = Object.assign({}, process.env, {
      ZH_DATA_DIR: dataDir,
      ZH_SAVES_DIR: savesDir,
      ZH_LOG_DIR: logsDir
    });
    const seedScript = [
      "const store = require('./lib/store');",
      "store.loadSave('u_10001_s_1', { userId: 10001, serverId: 1, name: '测试道友甲' });",
      "store.loadSave('u_10002_s_1', { userId: 10002, serverId: 1, name: '测试道友乙' });"
    ].join("\n");
    execFileSync(process.execPath, ["-e", seedScript], { cwd: SERVER_DIR, env: seedEnv, stdio: "pipe" });

    const saveA = path.join(savesDir, "u_10001_s_1.json");
    const saveB = path.join(savesDir, "u_10002_s_1.json");
    const sA = readJson(saveA);
    const sB = readJson(saveB);
    const now = Date.now();
    function applyTestDefaults(st, roleId, userId, name, guildSnapshot) {
      st.player.roleId = roleId;
      st.player.userId = userId;
      st.player.serverId = 1;
      st.player.name = name;
      st.player.level = 12;
      st.player.realm = 3;
      st.player.sex = 1;
      st.player.professionId = 1;
      st.createdAt = now - 7200000;
      st.lastLogin = now - 3600000;
      st.items = {
        "1": 100,
        "2": 500,
        "3": 2000,
        "4": 300,
        "6": 50,
        "15": 80,
        "57": 20
      };
      st.buildings = [
        { id: 1001, level: 5, lastCollect: now, upgradeEnd: 0, clickCount: 0, order: 0, fairys: [], apprentices: [], modules: {} },
        { id: 2001, level: 3, lastCollect: now, upgradeEnd: 0, clickCount: 0, order: 1, fairys: [], apprentices: [], modules: {} }
      ];
      st.fairies = [{ cfgId: 81000, level: 4, star: 2, starStage: 0 }];
      st.gears = [{ uid: 1, cfgId: 700201, level: 2, star: 1, stage: 0, fairyCfgId: 81000 }];
      st.artifacts = [{ cfgId: 904001, star: 2, starStage: 0 }];
      st.pets = [{ petId: 1, level: 5, realm: 2, contracted: true, favorability: 0, contractCount: 1, capturedAt: now, refine: {}, power: 0 }];
      st.apprentices = [{ id: 1001, configId: 54001, name: "林铁玄", realm: 2001, exp: 0, age: 18, lifetime: 60, buildingId: 0, createTime: now, attrs: [] }];
      st.mails = [{
        mailUid: 1, channel: 1, mailType: 1, senderId: 0, senderName: "天道",
        readStatus: 0, attachStatus: 0, delStatus: 0, title: "初入仙府", content: "欢迎道友",
        attachments: { "3": 100 }, createTime: now - 86400000, expireTime: now + 86400000, contentArgs: "{}", cfgId: 0
      }];
      st.guild = guildSnapshot || null;
      st.guildApply = null;
    }
    const guildSnapshot = {
      id: 1,
      name: "测试仙盟",
      simpleName: "测试",
      flag: 1,
      flagColor: 0,
      notice: "旧公告",
      innerNotice: "",
      needApprove: false,
      createTime: now - 86400000,
      joinTime: now - 86400000,
      level: 1,
      exp: 0,
      presidentRoleId: 10001,
      members: [
        { roleId: 10001, position: 1, joinTimestamp: now - 86400000, name: "测试道友甲", professionId: 1, sex: 1, battleScore: 4000 },
        { roleId: 10002, position: 12, joinTimestamp: now - 80000000, name: "测试道友乙", professionId: 1, sex: 1, battleScore: 3000 }
      ],
      applies: [],
      hall: { level: 1, material: 500, moveTimes: 0, moveRefreshMs: 0, posX: 0, posY: 0, status: 3 },
      tech: { nodes: {} },
      logs: []
    };
    applyTestDefaults(sA, 10001, 10001, "测试道友甲", JSON.parse(JSON.stringify(guildSnapshot)));
    applyTestDefaults(sB, 10002, 10002, "测试道友乙", null);
    // One historical mail already delivered to B is not needed; keep empty-minus-base.
    sB.mails = [];
    writeJson(saveA, sA);
    writeJson(saveB, sB);

    writeJson(path.join(dataDir, "accounts.json"), {
      version: 1,
      nextUserId: 10003,
      users: {
        "10001": makeAccount(10001, "test_admin_a", "pass1234", "甲"),
        "10002": makeAccount(10002, "test_admin_b", "pass5678", "乙")
      }
    });
    writeJson(path.join(dataDir, "sessions.json"), { version: 1, tokens: {}, reLogin: {} });
    writeJson(path.join(dataDir, "guilds.json"), { nextId: 2, guilds: { "1": guildSnapshot } });
    writeJson(path.join(dataDir, "world_state.json"), {
      version: 1,
      nextId: 900010,
      rallies: { "1": { id: 1 } },
      favorites: { "10001": [10002] },
      assist: {},
      shareActions: [{ t: now }]
    });
    writeJson(path.join(dataDir, "chat.json"), {
      nextMessageId: 4,
      channels: {
        "C1_serverId_1": [
          {
            messageId: 1, channelType: 1, channelId: "C1_serverId_1", content: "你好世界频道",
            type: 1, sendLocalTime: now - 120000, senderUserId: 10001, gameType: 0, serverId: 1,
            receiverId: 0, anchorType: 0, extra: "", serverTime: now - 120000, messageIndex: 0,
            senderName: "测试道友甲", senderGuildId: "1", senderGuildName: "测试仙盟"
          },
          {
            messageId: 2, channelType: 1, channelId: "C1_serverId_1", content: "违规广告内容",
            type: 1, sendLocalTime: now - 60000, senderUserId: 10002, gameType: 0, serverId: 1,
            receiverId: 0, anchorType: 0, extra: "", serverTime: now - 60000, messageIndex: 1,
            senderName: "测试道友乙", senderGuildId: "", senderGuildName: ""
          }
        ],
        "C1_guildId_1": [
          {
            messageId: 3, channelType: 2, channelId: "C1_guildId_1", content: "仙盟内部消息",
            type: 1, sendLocalTime: now - 30000, senderUserId: 10001, gameType: 0, serverId: 1,
            receiverId: 0, anchorType: 0, extra: "", serverTime: now - 30000, messageIndex: 0,
            senderName: "测试道友甲", senderGuildId: "1", senderGuildName: "测试仙盟"
          }
        ]
      }
    });
    fs.writeFileSync(path.join(logsDir, "requests.jsonl"), [
      JSON.stringify({ dir: "c2s", req: "CSLogin", id: 1001, explicit: true, body: { RoleId: 10001, Name: "测试" }, t: now - 120000 }),
      JSON.stringify({ dir: "s2c", req: "CSLogin", res: "SCLoginResp", body: { RoleId: 10001, Role: { Name: "测试" } }, t: now - 119000 }),
      JSON.stringify({ dir: "c2s", req: "CSGuildInfoReq", id: 1002, explicit: true, body: { RoleId: 10002, GuildId: 1 }, t: now - 5000 })
    ].join("\n") + "\n", "utf8");

    // 2) Start the isolated server process.
    const serverEnv = Object.assign({}, process.env, {
      ZH_PORT: String(port),
      ZH_PANEL_PORT: String(panelPort),
      ZH_HOST: "127.0.0.1",
      ZH_DATA_DIR: dataDir,
      ZH_SAVES_DIR: savesDir,
      ZH_LOG_DIR: logsDir,
      ZH_ADMIN_DIST: distDir,
      ZH_CONFIG_TABLES_DIR: path.join(SERVER_DIR, "config_tables"),
      ZH_ADMIN_USER: "admin",
      ZH_ADMIN_PASS: "admin123",
      ZH_LOG: "1"
    });
    child = spawn(process.execPath, ["index.js"], { cwd: SERVER_DIR, env: serverEnv, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", function (d) { serverOut += d.toString(); });
    child.stderr.on("data", function (d) { serverErr += d.toString(); });
    await waitServer(base, child, 15000);
    ok("isolated server started on port " + port);

    // ---------------- Auth ----------------
    let r = await api(base, "GET", "/api/admin/overview");
    assert(r.status === 401 && r.json && r.json.ok === false && r.json.error, "unauthenticated overview should 401, got " + JSON.stringify(r));
    ok("unauthenticated /api/admin/overview rejected with 401");

    r = await api(base, "POST", "/api/admin/login", { body: { username: "admin", password: "wrong" } });
    assert(r.status === 401 && r.json.ok === false, "wrong admin login should 401");
    ok("wrong admin password rejected");

    r = await api(base, "OPTIONS", "/api/admin/overview");
    assert(r.status === 204, "OPTIONS preflight should be 204, got " + r.status);
    assert(/PATCH/i.test(r.headers.get("access-control-allow-methods") || ""), "CORS allow-methods should include PATCH");
    ok("admin CORS preflight returns 204 with PATCH/DELETE");

    r = await api(base, "POST", "/api/admin/login", { body: { username: "admin", password: "admin123" } });
    assert(r.status === 200 && r.json.ok === true && r.json.data.token, "admin login failed: " + JSON.stringify(r.json));
    let token = r.json.data.token;
    assert(r.json.data.username === "admin" && Number(r.json.data.expiresAt) > Date.now(), "login data invalid");
    ok("admin login returns token");

    r = await api(base, "GET", "/api/admin/me", { token: token });
    assert(r.status === 200 && r.json.data.username === "admin", "/me with Bearer failed");
    r = await api(base, "GET", "/api/admin/me", { headers: { "X-Admin-Token": token } });
    assert(r.status === 200 && r.json.data.username === "admin", "/me with X-Admin-Token failed");
    ok("/api/admin/me works with Bearer and X-Admin-Token");

    // ---------------- Overview ----------------
    r = await api(base, "GET", "/api/admin/overview", { token: token });
    assert(r.status === 200 && r.json.ok === true, "overview failed: " + JSON.stringify(r.json));
    let ov = r.json.data;
    assert(ov.stats.totalAccounts === 2, "totalAccounts expected 2 got " + ov.stats.totalAccounts);
    assert(ov.stats.totalPlayers === 2, "totalPlayers expected 2 got " + ov.stats.totalPlayers);
    assert(ov.stats.totalGuilds === 1, "totalGuilds expected 1 got " + ov.stats.totalGuilds);
    assert(ov.stats.onlinePlayers === 0, "onlinePlayers expected 0");
    assert(Array.isArray(ov.onlinePlayers) && ov.onlinePlayers.length === 0, "onlinePlayers list should be array");
    assert(ov.memory && Number(ov.memory.rss) > 0 && Number(ov.memory.heapUsedMB) > 0, "memory stats missing");
    assert(Number(ov.server.uptimeSec) >= 0 && ov.server.port === port, "server stats invalid");
    assert(Array.isArray(ov.activityTrend.points) && ov.activityTrend.points.length === 12, "activityTrend should have 12 points");
    assert(ov.activityTrend.points.every(function (p) { return typeof p.time === "string" && typeof p.requests === "number" && typeof p.activePlayers === "number"; }), "trend point shape invalid");
    assert(ov.requestStats.totalRequests >= 3 && Array.isArray(ov.requestStats.topMessages) && ov.requestStats.topMessages.length > 0, "request stats invalid");
    assert(Array.isArray(ov.distribution.realms) && ov.distribution.realms.length > 0, "realm distribution missing");
    assert(Array.isArray(ov.distribution.vipLevels) && ov.distribution.vipLevels.length > 0, "vip distribution missing");
    ok("overview returns server/memory/stats/onlinePlayers/requestStats/trend/distribution");

    // ---------------- Accounts & Players ----------------
    r = await api(base, "GET", "/api/admin/accounts?page=1&pageSize=10&q=test_admin", { token: token });
    assert(r.status === 200 && r.json.ok, "accounts list failed");
    assert(r.json.data.total === 2 && r.json.data.items.length === 2, "accounts total expected 2");
    const accA = r.json.data.items.find(function (a) { return a.username === "test_admin_a"; });
    const accB = r.json.data.items.find(function (a) { return a.username === "test_admin_b"; });
    assert(accA && accB, "accounts missing seeded users");
    assert(accA.roleCount === 1 && accA.roles[0].roleId === 10001 && accA.roles[0].name === "测试道友甲", "account role summary mismatch: " + JSON.stringify(accA));
    assert(accA.banned === false && accB.banned === false, "accounts should start unbanned");
    assert(accA.roles[0].combatPower > 0 && accA.roles[0].vipLevel >= 1, "account role summary missing combat/vip");
    r = await api(base, "GET", "/api/admin/accounts?page=2&pageSize=1", { token: token });
    assert(r.json.data.items.length === 1 && r.json.data.total === 2 && r.json.data.page === 2 && r.json.data.totalPages === 2, "accounts pagination mismatch");
    ok("GET /api/admin/accounts pagination/search/roles/banned");

    r = await api(base, "GET", "/api/admin/players?page=1&pageSize=10", { token: token });
    assert(r.status === 200 && r.json.data.total === 2, "players list failed");
    let pA = r.json.data.items.find(function (p) { return p.roleId === 10001; });
    assert(pA && pA.name === "测试道友甲" && pA.username === "test_admin_a", "players item mismatch: " + JSON.stringify(pA));
    assert(pA.level === 12 && pA.realm === 3 && pA.combatPower > 0 && pA.vipLevel >= 1, "player basic stats missing");
    assert(pA.currencies["2"] === 500 && pA.currencies["3"] === 2000 && pA.currencies["4"] === 300, "player currencies mismatch: " + JSON.stringify(pA.currencies));
    assert(pA.online === false && pA.guildId === 1 && pA.guildName === "测试仙盟", "player online/guild mismatch");
    assert(typeof pA.realmName === "string" && pA.realmName.length > 0, "realmName missing");
    r = await api(base, "GET", "/api/admin/players?q=道友乙", { token: token });
    assert(r.json.data.total === 1 && r.json.data.items[0].roleId === 10002, "players search failed");
    r = await api(base, "GET", "/api/admin/players?online=true", { token: token });
    assert(r.json.data.total === 0, "online=true filter should be empty");
    r = await api(base, "GET", "/api/admin/players?online=false", { token: token });
    assert(r.json.data.total === 2, "online=false filter should return 2");
    ok("GET /api/admin/players pagination/search/online filter");

    r = await api(base, "GET", "/api/admin/players/10001", { token: token });
    assert(r.status === 200 && r.json.ok, "player detail failed: " + JSON.stringify(r.json));
    const detail = r.json.data;
    assert(detail.roleId === 10001 && detail.account.username === "test_admin_a", "detail account mismatch");
    assert(detail.profile.name === "测试道友甲" && detail.profile.level === 12 && detail.profile.realm === 3, "detail profile mismatch");
    assert(detail.currencies["3"] === 2000 && detail.items.some(function (it) { return it.id === 3 && it.count === 2000 && it.name; }), "detail items missing/name missing");
    assert(detail.buildings.length === 2 && detail.buildings[0].name && detail.buildings[0].level === 5, "detail buildings mismatch: " + JSON.stringify(detail.buildings));
    assert(detail.realm && detail.realm.level === 3 && detail.realm.name, "detail realm missing");
    assert(detail.vip && typeof detail.vip.level === "number" && detail.vip.exp === 0, "detail vip missing");
    assert(Array.isArray(detail.fairies) && detail.fairies.length === 1 && Array.isArray(detail.pets) && detail.pets.length === 1, "detail fairies/pets missing");
    assert(Array.isArray(detail.apprentices) && detail.apprentices.length === 1, "detail apprentices missing");
    assert(detail.guild && detail.guild.id === 1 && detail.guild.name === "测试仙盟", "detail guild missing");
    assert(detail.rawSave && detail.rawSave.player && detail.rawSave.items && detail.rawSave.player.roleId === 10001, "detail rawSave missing");
    assert(detail.online === false && detail.mailCount === 1, "detail online/mailCount mismatch");
    r = await api(base, "GET", "/api/admin/players/999999", { token: token });
    assert(r.status === 404 && r.json.ok === false, "missing player should 404");
    ok("GET /api/admin/players/:roleId returns full detail + rawSave");

    // ---------------- PATCH player ----------------
    r = await api(base, "PATCH", "/api/admin/players/10001", {
      token: token,
      body: {
        name: "改名道友",
        level: 20,
        realm: 5,
        vipLevel: 3,
        currencyDeltas: { "2": 1000, "3": -500, "4": -999999 }
      }
    });
    assert(r.status === 200 && r.json.ok, "PATCH player failed: " + JSON.stringify(r.json));
    assert(r.json.data.updated.some(function (u) { return u.field === "name" && u.to === "改名道友"; }), "updated missing name");
    pA = r.json.data.player;
    assert(pA.name === "改名道友" && pA.level === 20 && pA.realm === 5 && pA.vipLevel === 3, "PATCH result profile mismatch: " + JSON.stringify(pA));
    assert(pA.currencies["2"] === 1500 && pA.currencies["3"] === 1500 && pA.currencies["4"] === 0, "PATCH currencies mismatch: " + JSON.stringify(pA.currencies));
    assert(pA.vipExp === 1000, "vipLevel 3 should set item 40 exp 1000, got " + pA.vipExp);
    const diskAfterPatch = readJson(saveA);
    assert(diskAfterPatch.player.name === "改名道友" && diskAfterPatch.player.level === 20 && diskAfterPatch.player.realm === 5, "PATCH not persisted to disk");
    assert(diskAfterPatch.items["2"] === 1500 && diskAfterPatch.items["3"] === 1500 && !diskAfterPatch.items["4"], "PATCH currency deltas not persisted: " + JSON.stringify(diskAfterPatch.items));
    r = await api(base, "PATCH", "/api/admin/players/10001", { token: token, body: { level: 0 } });
    assert(r.status === 400, "invalid level should 400");
    r = await api(base, "PATCH", "/api/admin/players/10001", { token: token, body: { name: "不应生效", level: 0 } });
    assert(r.status === 400, "mixed invalid PATCH should 400");
    r = await api(base, "GET", "/api/admin/players/10001", { token: token });
    assert(r.json.data.profile.name === "改名道友", "failed PATCH must not partially mutate cached state, got " + r.json.data.profile.name);
    r = await api(base, "PATCH", "/api/admin/players/10001", { token: token, body: { unknownField: 1 } });
    assert(r.status === 400, "unknown fields should 400");
    ok("PATCH /api/admin/players/:roleId modifies and persists name/level/realm/vip/currencies");

    // ---------------- Grant ----------------
    r = await api(base, "POST", "/api/admin/players/10001/grant", {
      token: token,
      body: { items: [{ id: 3, count: 500 }, { id: 4, count: 200 }], currencies: { "2": 50 } }
    });
    assert(r.status === 200 && r.json.ok, "grant failed: " + JSON.stringify(r.json));
    const grantMap = {};
    r.json.data.granted.forEach(function (g) { grantMap[g.id] = g; });
    assert(grantMap[3].balance === 2000 && grantMap[4].balance === 200 && grantMap[2].balance === 1550, "grant balances mismatch: " + JSON.stringify(r.json.data.granted));
    assert(grantMap[3].name && grantMap[3].name.length > 0, "grant missing item name");
    assert(r.json.data.currencies["3"] === 2000 && r.json.data.currencies["2"] === 1550 && r.json.data.currencies["4"] === 200, "grant currencies mismatch");
    const diskAfterGrant = readJson(saveA);
    assert(diskAfterGrant.items["3"] === 2000 && diskAfterGrant.items["4"] === 200 && diskAfterGrant.items["2"] === 1550, "grant not persisted");
    r = await api(base, "POST", "/api/admin/players/10001/grant", { token: token, body: { itemId: 6, count: 10 } });
    assert(r.status === 200 && r.json.data.granted[0].id === 6 && r.json.data.granted[0].balance === 60, "single grant failed");
    r = await api(base, "POST", "/api/admin/players/10001/grant", { token: token, body: { items: [{ id: 3, count: -5 }] } });
    assert(r.status === 400, "negative grant should 400");
    ok("POST /api/admin/players/:roleId/grant supports multi items/currencies and persists");

    // ---------------- Kick (offline) ----------------
    r = await api(base, "POST", "/api/admin/players/10001/kick", { token: token, body: { reason: "测试" } });
    assert(r.status === 200 && r.json.data.kicked === 0 && r.json.data.online === false, "kick offline should return kicked 0");
    ok("POST /api/admin/players/:roleId/kick offline returns kicked=0");

    // ---------------- Account ban / reset password + game auth enforcement ----------------
    let gLogin = await api(base, "POST", "/api/auth/login", { body: { username: "test_admin_b", password: "pass5678" } });
    assert(gLogin.status === 200 && gLogin.json.ok && gLogin.json.token, "seeded game account login failed: " + JSON.stringify(gLogin.json));
    const oldGameToken = gLogin.json.token;

    r = await api(base, "POST", "/api/admin/accounts/test_admin_b/ban", { token: token, body: { banned: true, reason: "违规测试" } });
    assert(r.status === 200 && r.json.ok && r.json.data.account.banned === true && r.json.data.account.banReason === "违规测试", "ban failed: " + JSON.stringify(r.json));
    gLogin = await api(base, "POST", "/api/auth/login", { body: { username: "test_admin_b", password: "pass5678" } });
    assert(gLogin.status === 403 && gLogin.json.ok === false && /封禁/.test(gLogin.json.error), "banned game login should 403, got " + JSON.stringify(gLogin));
    let meGame = await api(base, "GET", "/api/auth/me", { token: oldGameToken });
    assert(meGame.status === 401, "old game token should be revoked after ban");
    r = await api(base, "GET", "/api/admin/accounts?q=test_admin_b", { token: token });
    assert(r.json.data.items[0].banned === true, "accounts list should show banned");
    r = await api(base, "POST", "/api/admin/accounts/test_admin_b/ban", { token: token, body: { banned: false } });
    assert(r.status === 200 && r.json.data.account.banned === false, "unban failed");
    gLogin = await api(base, "POST", "/api/auth/login", { body: { username: "test_admin_b", password: "pass5678" } });
    assert(gLogin.status === 200 && gLogin.json.ok, "unbanned login failed");
    const preResetGameToken = gLogin.json.token;
    ok("account ban blocks game login and revokes tokens; unban restores login");

    r = await api(base, "POST", "/api/admin/accounts/test_admin_b/reset-password", { body: { password: "newpass999" } });
    assert(r.status === 401 && r.json && r.json.ok === false, "unauthenticated reset-password should 401, got " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/accounts/test_admin_b/reset-password", { token: token, body: { password: "123" } });
    assert(r.status === 400 && r.json.ok === false && /6-128/.test(r.json.error || ""), "short reset-password should 400: " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/accounts/no_such_account/reset-password", { token: token, body: { password: "newpass999" } });
    assert(r.status === 404 && r.json.ok === false, "missing account reset-password should 404: " + JSON.stringify(r));
    ok("account reset-password rejects unauthenticated / invalid length / unknown account");

    r = await api(base, "POST", "/api/admin/accounts/test_admin_b/reset-password", { token: token, body: { password: "newpass999" } });
    assert(r.status === 200 && r.json.ok && r.json.data.password === "newpass999" && r.json.data.generated === false, "reset-password failed: " + JSON.stringify(r.json));
    assert(r.json.data.username === "test_admin_b" && r.json.data.userId === 10002, "reset-password response identity mismatch: " + JSON.stringify(r.json.data));
    let preResetMe = await api(base, "GET", "/api/auth/me", { token: preResetGameToken });
    assert(preResetMe.status === 401, "reset-password should revoke existing game tokens");
    let oldPw = await api(base, "POST", "/api/auth/login", { body: { username: "test_admin_b", password: "pass5678" } });
    assert(oldPw.status === 401, "old password should fail after reset");
    let newPw = await api(base, "POST", "/api/auth/login", { body: { username: "test_admin_b", password: "newpass999" } });
    assert(newPw.status === 200 && newPw.json.ok, "new password login failed: " + JSON.stringify(newPw.json));
    r = await api(base, "POST", "/api/admin/accounts/test_admin_b/reset-password", { token: token, body: {} });
    assert(r.status === 200 && r.json.ok && r.json.data.generated === true && r.json.data.password.length >= 6, "generated reset-password failed");
    const genPw = r.json.data.password;
    let genLogin = await api(base, "POST", "/api/auth/login", { body: { username: "test_admin_b", password: genPw } });
    assert(genLogin.status === 200 && genLogin.json.ok, "generated password login failed");
    ok("account reset-password updates hash and invalidates old password (explicit + generated)");

    // ---------------- Mail send ----------------
    r = await api(base, "POST", "/api/admin/mail/send", {
      token: token,
      body: {
        roleIds: [10001, 10002, 999999],
        title: "系统补偿",
        content: "请查收补偿附件",
        senderName: "运营团队",
        attachments: [{ id: 3, count: 1000 }, { id: 2, count: 50 }]
      }
    });
    assert(r.status === 200 && r.json.ok, "mail send failed: " + JSON.stringify(r.json));
    assert(r.json.data.sent === 2 && r.json.data.totalTargets === 3 && r.json.data.failed.length === 1 && r.json.data.failed[0].roleId === 999999, "mail send result mismatch: " + JSON.stringify(r.json.data));
    const diskA1 = readJson(saveA);
    const diskB1 = readJson(saveB);
    const newMailA = diskA1.mails.find(function (m) { return m.title === "系统补偿"; });
    const newMailB = diskB1.mails.find(function (m) { return m.title === "系统补偿"; });
    assert(newMailA && newMailA.senderName === "运营团队" && newMailA.attachments["3"] === 1000 && newMailA.attachments["2"] === 50, "mail A not persisted correctly: " + JSON.stringify(newMailA));
    assert(newMailB && newMailB.mailUid === 1 && newMailB.attachments["3"] === 1000, "mail B not persisted correctly: " + JSON.stringify(newMailB));
    assert(newMailA.mailUid === 2, "mail UID should increment from existing 1, got " + newMailA.mailUid);
    r = await api(base, "POST", "/api/admin/mail/send", {
      token: token,
      body: { all: true, title: "全服维护礼", content: "感谢支持", attachments: { "4": 100 } }
    });
    assert(r.status === 200 && r.json.data.sent === 2, "all-server mail send failed: " + JSON.stringify(r.json.data));
    assert(readJson(saveA).mails.some(function (m) { return m.title === "全服维护礼"; }), "all mail missing in A");
    assert(readJson(saveB).mails.some(function (m) { return m.title === "全服维护礼"; }), "all mail missing in B");
    r = await api(base, "POST", "/api/admin/mail/send", { token: token, body: { roleIds: [10001], title: "", content: "x" } });
    assert(r.status === 400, "empty mail title should 400");
    ok("POST /api/admin/mail/send targets role list/all and persists system mails");

    // ---------------- Broadcast ----------------
    r = await api(base, "POST", "/api/admin/broadcast", {
      token: token,
      body: { content: "仙府维护公告：今晚 24:00 例行维护", type: "both", senderName: "天道" }
    });
    assert(r.status === 200 && r.json.ok && r.json.data.messageId > 0 && r.json.data.senderName === "天道", "broadcast failed: " + JSON.stringify(r.json));
    assert(r.json.data.channelId === "C1_serverId_1" && r.json.data.onlineNotified === 0, "broadcast channel/online mismatch");
    const chatAfterBroadcast = readJson(path.join(dataDir, "chat.json"));
    const worldMsgs = chatAfterBroadcast.channels["C1_serverId_1"] || [];
    const bcastMsg = worldMsgs.find(function (m) { return m.content.indexOf("仙府维护公告") >= 0; });
    assert(bcastMsg && bcastMsg.senderName === "天道" && bcastMsg.senderUserId === 0, "broadcast not written to chat.json properly: " + JSON.stringify(bcastMsg));
    r = await api(base, "POST", "/api/admin/broadcast", { token: token, body: { content: "   " } });
    assert(r.status === 400, "empty broadcast should 400");
    ok("POST /api/admin/broadcast writes world chat record");

    // ---------------- Guilds ----------------
    r = await api(base, "GET", "/api/admin/guilds?page=1&pageSize=10&q=测试", { token: token });
    assert(r.status === 200 && r.json.ok && r.json.data.total === 1, "guilds list failed: " + JSON.stringify(r.json));
    const gItem = r.json.data.items[0];
    assert(gItem.id === 1 && gItem.name === "测试仙盟" && gItem.memberCount === 2 && gItem.presidentRoleId === 10001 && gItem.presidentName === "测试道友甲", "guild summary mismatch: " + JSON.stringify(gItem));
    assert(gItem.funds === 500 && gItem.notice === "旧公告", "guild funds/notice mismatch");
    r = await api(base, "GET", "/api/admin/guilds/1", { token: token });
    assert(r.status === 200 && r.json.data.members.length === 2, "guild detail failed");
    assert(r.json.data.members.some(function (m) { return m.roleId === 10001 && m.positionName; }), "guild member positionName missing");
    r = await api(base, "PATCH", "/api/admin/guilds/1", {
      token: token,
      body: { notice: "新公告：同心证道", level: 3, funds: 12345 }
    });
    assert(r.status === 200 && r.json.ok, "guild PATCH failed: " + JSON.stringify(r.json));
    assert(r.json.data.guild.notice === "新公告：同心证道" && r.json.data.guild.level === 3 && r.json.data.guild.funds === 12345, "guild PATCH result mismatch: " + JSON.stringify(r.json.data.guild));
    const guildDisk = readJson(path.join(dataDir, "guilds.json")).guilds["1"];
    assert(guildDisk.notice === "新公告：同心证道" && guildDisk.level === 3 && guildDisk.exp === 1500 && guildDisk.hall.material === 12345 && guildDisk.hall.level === 3, "guild PATCH not persisted properly: " + JSON.stringify({ notice: guildDisk.notice, level: guildDisk.level, exp: guildDisk.exp, hall: guildDisk.hall }));
    r = await api(base, "GET", "/api/admin/guilds/999", { token: token });
    assert(r.status === 404, "missing guild should 404");
    ok("guilds list/detail/PATCH updates notice/level/funds with persistence");

    // ---------------- Chat moderation ----------------
    r = await api(base, "GET", "/api/admin/chat?page=1&pageSize=10", { token: token });
    assert(r.status === 200 && r.json.ok && r.json.data.total >= 4, "chat list failed: " + JSON.stringify(r.json));
    assert(Array.isArray(r.json.data.channels) && r.json.data.channels.length >= 2, "chat channels summary missing");
    assert(r.json.data.items[0].channelLabel, "chat item channelLabel missing");
    r = await api(base, "GET", "/api/admin/chat?q=违规广告", { token: token });
    assert(r.json.data.total === 1 && r.json.data.items[0].messageId === 2, "chat keyword search failed");
    r = await api(base, "GET", "/api/admin/chat?channel=2", { token: token });
    assert(r.json.data.items.every(function (m) { return m.channelType === 2; }), "chat channelType filter failed");
    r = await api(base, "DELETE", "/api/admin/chat/2", { token: token });
    assert(r.status === 200 && r.json.ok && r.json.data.messageId === 2 && r.json.data.deleted === true, "chat delete failed: " + JSON.stringify(r.json));
    r = await api(base, "GET", "/api/admin/chat?q=违规广告", { token: token });
    assert(r.json.data.total === 0, "deleted chat should be hidden from admin list");
    const chatFileAfterDelete = readJson(path.join(dataDir, "chat.json"));
    assert(!(chatFileAfterDelete.channels["C1_serverId_1"] || []).some(function (m) { return m.messageId === 2; }), "deleted chat should be removed from chat.json");
    r = await api(base, "DELETE", "/api/admin/chat/99999", { token: token });
    assert(r.status === 404, "missing chat id should 404");
    ok("GET/DELETE /api/admin/chat filters and removes messages");

    // ---------------- Request logs ----------------
    r = await api(base, "GET", "/api/admin/logs?limit=10&dir=c2s&req=CSLogin&roleId=10001&keyword=测试", { token: token });
    assert(r.status === 200 && r.json.ok, "logs failed");
    assert(r.json.data.items.length === 1 && r.json.data.items[0].req === "CSLogin" && r.json.data.items[0].dir === "c2s", "logs filters mismatch: " + JSON.stringify(r.json.data));
    assert(r.json.data.total === 1 && r.json.data.scanned >= 3 && r.json.data.fileSize > 0, "logs metadata mismatch: " + JSON.stringify(r.json.data));
    r = await api(base, "GET", "/api/admin/logs?limit=2", { token: token });
    assert(r.json.data.items.length === 2 && r.json.data.items[0].req === "CSGuildInfoReq", "logs newest-first/limit failed");
    ok("GET /api/admin/logs filters by dir/req/roleId/keyword and returns newest first");

    // ---------------- Config / World / Tables ----------------
    r = await api(base, "GET", "/api/admin/config", { token: token });
    assert(r.status === 200 && r.json.ok, "config failed");
    assert(r.json.data.effective.port === port && r.json.data.effective.panelPort === panelPort, "config effective ports mismatch");
    assert(r.json.data.effective.adminDistExists === true && r.json.data.effective.dataDir === dataDir, "config paths mismatch");
    assert(!/passwordHash/.test(JSON.stringify(r.json.data)), "config response should not contain passwordHash");
    ok("GET /api/admin/config returns sanitized config + effective paths");

    r = await api(base, "GET", "/api/admin/world", { token: token });
    assert(r.status === 200 && r.json.ok && r.json.data.state && r.json.data.state.nextId === 900010, "world endpoint failed: " + JSON.stringify(r.json));
    assert(r.json.data.summary.rallies === 1 && r.json.data.summary.shareActions === 1, "world summary mismatch");
    ok("GET /api/admin/world returns world_state.json content + summary");

    r = await api(base, "GET", "/api/admin/tables", { token: token });
    assert(r.status === 200 && r.json.ok && r.json.data.total > 100, "tables list failed");
    assert(r.json.data.items.some(function (t) { return t.name === "item_tbitems"; }), "tables list missing item_tbitems");
    r = await api(base, "GET", "/api/admin/tables/item_tbitems?id=3&pageSize=5", { token: token });
    assert(r.status === 200 && r.json.ok && r.json.data.total === 1, "table id query failed: " + JSON.stringify(r.json));
    assert(r.json.data.rows[0].id === 3 && r.json.data.rows[0]._displayName === "灵石", "table row localization mismatch: " + JSON.stringify(r.json.data.rows[0]));
    r = await api(base, "GET", "/api/admin/tables/item_tbitems?q=" + encodeURIComponent("灵石") + "&pageSize=5", { token: token });
    assert(r.status === 200 && r.json.data.total >= 1 && r.json.data.rows.some(function (row) { return row.id === 3; }), "table chinese keyword search failed");
    r = await api(base, "GET", "/api/admin/tables/item_tbitems?page=2&pageSize=10", { token: token });
    assert(r.json.data.page === 2 && r.json.data.rows.length === 10 && r.json.data.columns.length > 0, "table pagination/columns failed");
    r = await api(base, "GET", "/api/admin/tables/not_a_real_table", { token: token });
    assert(r.status === 404, "missing table should 404");
    ok("GET /api/admin/tables lists tables; detail supports pagination/id/q/localization");

    // ---------------- Static /admin hosting ----------------
    r = await rawGet(base, "/admin");
    assert(r.status === 200 && r.text.indexOf("Admin SPA Test") >= 0 && /text\/html/.test(r.headers.get("content-type") || ""), "GET /admin should serve index.html");
    r = await rawGet(base, "/admin/");
    assert(r.status === 200 && r.text.indexOf("Admin SPA Test") >= 0, "GET /admin/ should serve index.html");
    r = await rawGet(base, "/admin/assets/app.js");
    assert(r.status === 200 && r.text.indexOf("admin asset ok") >= 0 && /javascript/.test(r.headers.get("content-type") || ""), "admin asset not served with JS mime");
    r = await rawGet(base, "/admin/guilds/some/spa/route");
    assert(r.status === 200 && r.text.indexOf("Admin SPA Test") >= 0, "SPA fallback failed");
    r = await rawGet(base, "/admin/%2e%2e/server/config.json");
    assert(r.text.indexOf("panelPort") < 0, "path traversal must not leak config");
    ok("static /admin hosting serves index/assets with SPA fallback and traversal protection");

    // ---------------- Online WS session integration ----------------
    const gLoginA = await api(base, "POST", "/api/auth/login", { body: { username: "test_admin_a", password: "pass1234" } });
    assert(gLoginA.status === 200 && gLoginA.json.ok, "test_admin_a game login failed: " + JSON.stringify(gLoginA.json));
    const wsToken = gLoginA.json.token;
    const wsUserId = Number(gLoginA.json.userId);
    const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws");
    const recvFrames = [];
    let frameWaiters = [];
    ws.on("message", function (data) {
      const f = decodeServerFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
      recvFrames.push(f);
      const waiters = frameWaiters;
      frameWaiters = [];
      waiters.forEach(function (fn) { fn(); });
    });
    await new Promise(function (resolve, reject) {
      const timer = setTimeout(function () { reject(new Error("ws connect timeout")); }, 5000);
      ws.once("open", function () { clearTimeout(timer); resolve(); });
      ws.once("error", function (e) { clearTimeout(timer); reject(e); });
    });
    let serial = 0;
    function sendWs(name, obj) {
      const id = proto.idByName(name);
      assert(id !== null && id !== undefined, "unknown proto req " + name);
      serial += 1;
      ws.send(encodeClientFrame(id, serial, proto.encodeMessage(name, obj || {})), { binary: true });
      return serial;
    }
    async function waitFrame(pred, timeoutMs, label) {
      const start = Date.now();
      while (true) {
        const hit = recvFrames.find(pred);
        if (hit) return hit;
        if (Date.now() - start > (timeoutMs || 8000)) throw new Error("timeout waiting WS frame " + (label || ""));
        await new Promise(function (resolve) {
          let settled = false;
          const done = function () { if (settled) return; settled = true; resolve(); };
          frameWaiters.push(done);
          setTimeout(done, 100);
        });
      }
    }
    let cid = sendWs("CSServerListLS", { UserId: wsUserId, UserName: "test_admin_a", Token: wsToken, ClientTS: Date.now() });
    await waitFrame(function (f) { return f.name === "SCServerListResp" && f.cSerialId === cid; }, 8000, "SCServerListResp");
    cid = sendWs("CSLogin", { ServerId: 1, UserId: wsUserId, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows" });
    const loginResp = await waitFrame(function (f) { return f.name === "SCLoginResp" && f.cSerialId === cid; }, 15000, "SCLoginResp");
    await waitFrame(function (f) { return f.name === "SCLoginComplete" && f.cSerialId === 0; }, 15000, "SCLoginComplete");
    const onlineRoleId = Number(loginResp.obj && loginResp.obj.RoleId) || 0;
    assert(onlineRoleId === 10001, "WS login bound unexpected roleId " + onlineRoleId);

    r = await api(base, "GET", "/api/admin/overview", { token: token });
    assert(r.json.data.stats.onlinePlayers === 1 && r.json.data.onlinePlayers.length === 1, "overview should show 1 online player: " + JSON.stringify(r.json.data.onlinePlayers));
    assert(r.json.data.onlinePlayers[0].roleId === 10001 && r.json.data.onlinePlayers[0].username === "test_admin_a", "online player entry mismatch: " + JSON.stringify(r.json.data.onlinePlayers[0]));
    r = await api(base, "GET", "/api/admin/players?online=true", { token: token });
    assert(r.json.data.total === 1 && r.json.data.items[0].roleId === 10001 && r.json.data.items[0].online === true, "players online filter mismatch: " + JSON.stringify(r.json.data));
    r = await api(base, "GET", "/api/admin/players/10001", { token: token });
    assert(r.json.data.online === true, "player detail should show online=true");
    ok("online WS player visible in overview/players/detail");

    // PATCH while online should push SCRoleInfoUpdate + SCItemListResp to the socket.
    const beforePatchMark = recvFrames.length;
    r = await api(base, "PATCH", "/api/admin/players/10001", { token: token, body: { name: "在线改名道友", currencyDeltas: { "3": 777 } } });
    assert(r.status === 200 && r.json.ok && r.json.data.online === true, "online PATCH failed");
    const roleInfoPush = await waitFrame(function (f, idx) {
      return recvFrames.indexOf(f) >= beforePatchMark && f.name === "SCRoleInfoUpdate" && f.obj && f.obj.Role && f.obj.Role.Name === "在线改名道友";
    }, 5000, "SCRoleInfoUpdate push");
    assert(!!roleInfoPush, "missing scr rinfo push");
    await waitFrame(function (f) { return recvFrames.indexOf(f) >= beforePatchMark && f.name === "SCItemListResp"; }, 5000, "SCItemListResp push");
    ok("online PATCH pushes SCRoleInfoUpdate + SCItemListResp to session");

    // Grant while online should push SCItemListResp with updated balance.
    const beforeGrantMark = recvFrames.length;
    r = await api(base, "POST", "/api/admin/players/10001/grant", { token: token, body: { items: [{ id: 6, count: 5 }] } });
    assert(r.status === 200 && r.json.data.online === true, "online grant failed");
    const itemPush = await waitFrame(function (f) { return recvFrames.indexOf(f) >= beforeGrantMark && f.name === "SCItemListResp"; }, 5000, "grant SCItemListResp");
    assert(Array.isArray(itemPush.obj.ItemList) && itemPush.obj.ItemList.some(function (it) { return Number(it.ItemId) === 6; }), "grant push item list mismatch");
    ok("online grant pushes SCItemListResp to session");

    // Broadcast + mail send should reach the online socket.
    const beforeBcastMark = recvFrames.length;
    r = await api(base, "POST", "/api/admin/broadcast", { token: token, body: { content: "在线广播测试", type: "both", senderName: "系统公告" } });
    assert(r.status === 200 && r.json.ok && r.json.data.onlineNotified === 1, "online broadcast should notify 1 socket, got " + JSON.stringify(r.json.data));
    const marqueePush = await waitFrame(function (f) { return recvFrames.indexOf(f) >= beforeBcastMark && f.name === "SCNotifyMarqueeMsg"; }, 5000, "SCNotifyMarqueeMsg");
    assert(marqueePush.obj && marqueePush.obj.Infos && marqueePush.obj.Infos[0].Param[0] === "在线广播测试", "marquee payload mismatch: " + JSON.stringify(marqueePush.obj));
    const beforeMailMark = recvFrames.length;
    r = await api(base, "POST", "/api/admin/mail/send", { token: token, body: { roleIds: [10001], title: "在线邮件测试", content: "内容", attachments: [{ id: 3, count: 10 }] } });
    assert(r.status === 200 && r.json.data.sent === 1, "online mail send failed");
    await waitFrame(function (f) { return recvFrames.indexOf(f) >= beforeMailMark && f.name === "SCMailListResp"; }, 5000, "SCMailListResp");
    await waitFrame(function (f) { return recvFrames.indexOf(f) >= beforeMailMark && f.name === "SCMailNxNotify"; }, 5000, "SCMailNxNotify");
    ok("online broadcast pushes SCNotifyMarqueeMsg; online mail send pushes SCMailListResp + SCMailNxNotify");

    // Kick online role -> SCLogoff + socket close + offline in overview.
    const closedPromise = new Promise(function (resolve) { ws.once("close", function () { resolve(); }); });
    r = await api(base, "POST", "/api/admin/players/10001/kick", { token: token, body: { reason: "测试踢人" } });
    assert(r.status === 200 && r.json.ok && r.json.data.kicked === 1, "online kick returned kicked=" + (r.json && r.json.data && r.json.data.kicked));
    await waitFrame(function (f) { return f.name === "SCLogoff"; }, 5000, "SCLogoff");
    await Promise.race([closedPromise, sleep(3000)]);
    await sleep(100);
    r = await api(base, "GET", "/api/admin/overview", { token: token });
    assert(r.json.data.stats.onlinePlayers === 0, "after kick overview should show 0 online, got " + r.json.data.stats.onlinePlayers);
    ok("POST /api/admin/players/:roleId/kick disconnects online session (SCLogoff + offline)");

    // ---------------- Logout ----------------
    r = await api(base, "POST", "/api/admin/logout", { token: token });
    assert(r.status === 200 && r.json.ok && r.json.data.loggedOut === true, "logout failed");
    r = await api(base, "GET", "/api/admin/me", { token: token });
    assert(r.status === 401, "token should be invalid after logout");
    ok("POST /api/admin/logout invalidates token");

    // ---------------- Admin change password ----------------
    const credFile = path.join(dataDir, "admin_credentials.json");
    const auditFile = path.join(logsDir, "admin_audit.jsonl");
    const newAdminPw = "NewAdminPass_2027";
    const finalAdminPw = "FinalAdminPass_2027";
    assert(!fs.existsSync(credFile), "credentials file should not exist before first password change");

    r = await api(base, "POST", "/api/admin/change-password", { body: { currentPassword: "admin123", newPassword: newAdminPw } });
    assert(r.status === 401 && r.json && r.json.ok === false, "unauthenticated change-password should 401, got " + JSON.stringify(r));
    ok("unauthenticated change-password rejected with 401");

    r = await api(base, "POST", "/api/admin/login", { body: { username: "admin", password: "admin123" } });
    assert(r.status === 200 && r.json.ok && r.json.data.token, "re-login before password change failed");
    let pwToken = r.json.data.token;

    r = await api(base, "GET", "/api/admin/change-password", { token: pwToken });
    assert(r.status === 405, "GET change-password should 405, got " + r.status);

    r = await api(base, "POST", "/api/admin/change-password", { token: pwToken, body: { newPassword: newAdminPw } });
    assert(r.status === 400 && r.json.ok === false && /当前密码/.test(r.json.error || ""), "missing currentPassword should 400: " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/change-password", { token: pwToken, body: { currentPassword: "admin123" } });
    assert(r.status === 400 && r.json.ok === false && /新密码/.test(r.json.error || ""), "missing newPassword should 400: " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/change-password", { token: pwToken, body: { currentPassword: "admin123", newPassword: "12345" } });
    assert(r.status === 400 && r.json.ok === false && /6-128/.test(r.json.error || ""), "short newPassword should 400: " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/change-password", { token: pwToken, body: { currentPassword: "admin123", newPassword: "a".repeat(129) } });
    assert(r.status === 400 && r.json.ok === false && /6-128/.test(r.json.error || ""), "overlong newPassword should 400: " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/change-password", { token: pwToken, body: { currentPassword: "admin123", newPassword: newAdminPw, confirmPassword: "DifferentPass_1" } });
    assert(r.status === 400 && r.json.ok === false && /不一致/.test(r.json.error || ""), "confirmPassword mismatch should 400: " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/change-password", { token: pwToken, body: { currentPassword: "wrongpass", newPassword: newAdminPw } });
    assert(r.status === 400 && r.json.ok === false && /当前密码错误/.test(r.json.error || ""), "wrong currentPassword should 400 (not 401): " + JSON.stringify(r));
    r = await api(base, "POST", "/api/admin/change-password", { token: pwToken, body: { currentPassword: "admin123", newPassword: "admin123" } });
    assert(r.status === 400 && r.json.ok === false && /不能与当前密码相同/.test(r.json.error || ""), "same password should 400: " + JSON.stringify(r));
    r = await api(base, "GET", "/api/admin/me", { token: pwToken });
    assert(r.status === 200 && r.json.ok, "failed password changes must not revoke current session");
    assert(!fs.existsSync(credFile), "failed password changes must not create credentials file");
    ok("change-password validates input, wrong current password (400), same password and confirm mismatch");

    r = await api(base, "POST", "/api/admin/change-password", {
      token: pwToken,
      body: { currentPassword: "admin123", newPassword: newAdminPw, confirmPassword: newAdminPw }
    });
    assert(r.status === 200 && r.json.ok, "change-password failed: " + JSON.stringify(r));
    const changed = r.json.data;
    assert(changed.username === "admin" && changed.token && changed.token !== pwToken, "change-password token payload invalid: " + JSON.stringify(changed));
    assert(Number(changed.expiresAt) > Date.now() && Number(changed.changedAt) > 0, "change-password timestamps invalid");
    assert(changed.requireRelogin === false && typeof changed.message === "string", "change-password flags invalid: " + JSON.stringify(changed));
    const newAdminToken = changed.token;

    r = await api(base, "GET", "/api/admin/me", { token: pwToken });
    assert(r.status === 401, "old admin token should be revoked after password change");
    r = await api(base, "GET", "/api/admin/me", { token: newAdminToken });
    assert(r.status === 200 && r.json.ok && r.json.data.username === "admin", "new admin token should stay valid: " + JSON.stringify(r));

    r = await api(base, "POST", "/api/admin/login", { body: { username: "admin", password: "admin123" } });
    assert(r.status === 401 && r.json.ok === false, "old admin password should fail after change");
    r = await api(base, "POST", "/api/admin/login", { body: { username: "admin", password: newAdminPw } });
    assert(r.status === 200 && r.json.ok && r.json.data.token, "new admin password login failed: " + JSON.stringify(r));
    const freshAdminToken = r.json.data.token;

    assert(fs.existsSync(credFile), "credentials file should be persisted to dataDir");
    const credJson = readJson(credFile);
    assert(credJson.algo === "scrypt" && typeof credJson.salt === "string" && typeof credJson.passwordHash === "string", "credentials file missing scrypt fields: " + JSON.stringify(Object.keys(credJson)));
    assert(credJson.salt.length >= 32 && credJson.passwordHash.length === 128, "credentials hash/salt size invalid");
    const credText = fs.readFileSync(credFile, "utf8");
    assert(credText.indexOf(newAdminPw) < 0 && credText.indexOf("admin123") < 0, "credentials file must not contain plaintext passwords");
    ok("POST /api/admin/change-password persists scrypt hash, revokes old tokens, returns new token");

    // Restart the isolated server with the same data dir and original ZH_ADMIN_PASS env.
    await stopServer(child);
    const port2 = await getFreePort();
    const base2 = "http://127.0.0.1:" + port2;
    const restartedEnv = Object.assign({}, serverEnv, { ZH_PORT: String(port2) });
    child = spawn(process.execPath, ["index.js"], { cwd: SERVER_DIR, env: restartedEnv, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", function (d) { serverOut += d.toString(); });
    child.stderr.on("data", function (d) { serverErr += d.toString(); });
    await waitServer(base2, child, 15000);
    ok("server restarted on port " + port2 + " with persisted admin credentials");

    r = await api(base2, "GET", "/api/admin/me", { token: freshAdminToken });
    assert(r.status === 401, "pre-restart admin token should be invalid after restart");
    r = await api(base2, "POST", "/api/admin/login", { body: { username: "admin", password: "admin123" } });
    assert(r.status === 401 && r.json.ok === false, "env/default admin password must fail after restart once persisted");
    r = await api(base2, "POST", "/api/admin/login", { body: { username: "admin", password: newAdminPw } });
    assert(r.status === 200 && r.json.ok && r.json.data.token, "persisted admin password login failed after restart: " + JSON.stringify(r));
    let persistedToken = r.json.data.token;
    r = await api(base2, "GET", "/api/admin/me", { token: persistedToken });
    assert(r.status === 200 && r.json.data.username === "admin", "persisted token /me failed after restart");
    ok("after server restart: new password works, old env password fails, old tokens invalid");

    // Changing again verifies persisted-hash current-password checks and updates on disk.
    r = await api(base2, "POST", "/api/admin/change-password", { token: persistedToken, body: { currentPassword: "admin123", newPassword: finalAdminPw } });
    assert(r.status === 400 && r.json.ok === false && /当前密码错误/.test(r.json.error || ""), "old env password must not pass currentPassword after restart: " + JSON.stringify(r));
    r = await api(base2, "POST", "/api/admin/change-password", { token: persistedToken, body: { currentPassword: newAdminPw, newPassword: newAdminPw } });
    assert(r.status === 400 && r.json.ok === false && /不能与当前密码相同/.test(r.json.error || ""), "same as persisted password should 400: " + JSON.stringify(r));
    r = await api(base2, "POST", "/api/admin/change-password", { token: persistedToken, body: { currentPassword: newAdminPw, newPassword: finalAdminPw } });
    assert(r.status === 200 && r.json.ok && r.json.data.token && r.json.data.token !== persistedToken, "second change-password after restart failed: " + JSON.stringify(r));
    const finalAdminToken = r.json.data.token;
    r = await api(base2, "GET", "/api/admin/me", { token: finalAdminToken });
    assert(r.status === 200 && r.json.ok && r.json.data.username === "admin", "final admin token /me failed");
    r = await api(base2, "GET", "/api/admin/me", { token: persistedToken });
    assert(r.status === 401, "second change-password should revoke previous token");
    r = await api(base2, "POST", "/api/admin/login", { body: { username: "admin", password: newAdminPw } });
    assert(r.status === 401, "previous persisted password should fail after second change");
    r = await api(base2, "POST", "/api/admin/login", { body: { username: "admin", password: finalAdminPw } });
    assert(r.status === 200 && r.json.ok && r.json.data.token, "final admin password login failed");
    const finalLoginToken = r.json.data.token;
    r = await api(base2, "GET", "/api/admin/overview", { token: finalLoginToken });
    assert(r.status === 200 && r.json.ok, "overview with final admin token failed");
    ok("change-password works again against persisted hash and updates credentials file");

    // Audit log: entries exist for password events and never contain plaintext passwords.
    assert(fs.existsSync(auditFile), "admin audit log should exist after password events");
    const auditText = fs.readFileSync(auditFile, "utf8");
    const auditLines = auditText.split(/\r?\n/).filter(Boolean).map(function (line) { return JSON.parse(line); });
    assert(auditLines.some(function (e) { return e.action === "admin.change-password" && e.result === "success"; }), "audit log missing admin.change-password success");
    assert(auditLines.some(function (e) { return e.action === "admin.change-password" && e.result === "failed" && e.reason === "wrong_current_password"; }), "audit log missing failed change-password event");
    assert(auditLines.some(function (e) { return e.action === "account.reset-password" && e.target === "test_admin_b" && e.result === "success"; }), "audit log missing account.reset-password event");
    [ "admin123", "wrongpass", newAdminPw, finalAdminPw, "newpass999", genPw ].forEach(function (secret) {
      assert(auditText.indexOf(secret) < 0, "audit log must not contain plaintext password: " + secret);
    });
    ok("admin audit log records password events without plaintext secrets");

    // Corrupt credentials file must fail closed (never fall back to env/default secret).
    await stopServer(child);
    fs.writeFileSync(credFile, "{not valid json", "utf8");
    const port3 = await getFreePort();
    const base3 = "http://127.0.0.1:" + port3;
    child = spawn(process.execPath, ["index.js"], {
      cwd: SERVER_DIR,
      env: Object.assign({}, serverEnv, { ZH_PORT: String(port3) }),
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout.on("data", function (d) { serverOut += d.toString(); });
    child.stderr.on("data", function (d) { serverErr += d.toString(); });
    await waitServer(base3, child, 15000);
    r = await api(base3, "POST", "/api/admin/login", { body: { username: "admin", password: "admin123" } });
    assert(r.status === 401 && r.json.ok === false, "corrupt credentials must not fall back to default password");
    r = await api(base3, "POST", "/api/admin/login", { body: { username: "admin", password: finalAdminPw } });
    assert(r.status === 401 && r.json.ok === false, "corrupt credentials must fail closed");
    ok("corrupt admin credentials file fails closed instead of falling back to default password");

    console.log("\nALL ADMIN API TESTS PASSED (" + passed + " checks)");
  } catch (err) {
    console.error("\nTEST FAILED:", err && err.stack ? err.stack : err);
    if (serverErr) console.error("\n--- server stderr ---\n" + serverErr.slice(-4000));
    if (serverOut) console.error("\n--- server stdout (tail) ---\n" + serverOut.slice(-4000));
    process.exitCode = 1;
  } finally {
    if (child && child.exitCode === null) {
      try { child.kill(); } catch (e) {}
      await new Promise(function (resolve) {
        const timer = setTimeout(function () {
          try { child.kill("SIGKILL"); } catch (e) {}
          resolve();
        }, 2000);
        child.once("exit", function () { clearTimeout(timer); resolve(); });
      });
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    } catch (e) {
      console.warn("temp cleanup warning:", e.message);
    }
  }
}

main();
