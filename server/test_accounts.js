"use strict";
/*
 * Account / session / reconnect regression test.
 *
 * Covers:
 *  - register success, duplicate username (including case variant) rejection
 *  - wrong password / unknown user rejection without revoking a live token
 *  - login issuing a fresh token, token verification, me()
 *  - logout revocation (token no longer valid)
 *  - multi-account isolation
 *  - CSLogin full login frame batch + CSReLogin reconnect validation/rotation
 *
 * Usage: node test_accounts.js
 * Automatically uses an isolated temp ZH_DATA_DIR when none is provided and
 * cleans it up on exit, so server/data is never touched.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

let autoTempDataDir = null;
if (!process.env.ZH_DATA_DIR) {
  autoTempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-accounts-test-"));
  process.env.ZH_DATA_DIR = autoTempDataDir;
}
function cleanupAutoTempDataDir() {
  if (!autoTempDataDir) return;
  const dir = autoTempDataDir;
  autoTempDataDir = null;
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) {}
}
process.on("exit", cleanupAutoTempDataDir);
process.on("SIGINT", function () { cleanupAutoTempDataDir(); process.exit(130); });
process.on("SIGTERM", function () { cleanupAutoTempDataDir(); process.exit(143); });

const accounts = require("./lib/accounts");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const paths = require("./lib/paths");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

function makeSession() {
  return {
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
}

function callHandler(session, name, body) {
  const kicked = [];
  const logs = [];
  const ctx = {
    log: function (msg) { logs.push(String(msg)); },
    journal: function () {},
    ws: null,
    session: session,
    isRoleOnline: function () { return false; },
    pushToRole: function () { return 0; },
    pushToAll: function () { return 0; },
    kickUserSessions: function (uid, ws, reason) { kicked.push({ uid: uid, reason: reason }); }
  };
  const frames = handlers.handle(ctx, {
    name: name,
    body: body || {},
    msgId: proto.idByName(name),
    cSerialId: 1
  });
  return { frames: frames, kicked: kicked, logs: logs };
}

function assertEncodableFrames(frames, label) {
  assert(Array.isArray(frames) && frames.length > 0, label + " produced no frames");
  const names = frames.map(function (f) {
    assert(f && typeof f.name === "string" && f.name.indexOf("SC") === 0, label + " frame missing SC name");
    assert(proto.idByName(f.name) !== null, label + " frame not registered: " + f.name);
    const buf = proto.encodeMessage(f.name, f.obj || {});
    const back = proto.decodeMessage(f.name, buf);
    assert(back && typeof back === "object", label + " frame decode failed: " + f.name);
    return f.name;
  });
  return names;
}

function main() {
  // ---- 1) register ----
  const regA = accounts.register({ username: "acct_alpha", password: "pass1234", nickname: "甲道友" });
  assert(regA.status === 200 && regA.body && regA.body.ok === true, "register alpha succeeds");
  const userIdA = Number(regA.body.userId);
  const tokenA = String(regA.body.token || "");
  assert(userIdA >= 10001, "register allocates valid userId");
  assert(/^[0-9a-f]{64}$/.test(tokenA), "register issues 64-hex token");
  assert(accounts.verifyToken(tokenA) && accounts.verifyToken(tokenA).userId === userIdA, "register token verifies");
  assert(fs.existsSync(accounts.ACCOUNTS_PATH), "accounts.json persisted under temp ZH_DATA_DIR");
  assert(path.resolve(accounts.ACCOUNTS_PATH).indexOf(path.resolve(paths.DATA_DIR)) === 0, "accounts.json lives inside temp data dir");
  const accDiskText = fs.readFileSync(accounts.ACCOUNTS_PATH, "utf8");
  const accDisk = JSON.parse(accDiskText);
  assert(accDisk.users[String(userIdA)] && accDisk.users[String(userIdA)].username === "acct_alpha", "accounts.json contains registered user");
  assert(accDiskText.indexOf("pass1234") < 0 && accDiskText.indexOf(tokenA) < 0, "accounts.json stores neither plaintext password nor bearer token");
  log("register succeeds and persists hashed account");

  // ---- 2) duplicate username rejected ----
  const dupExact = accounts.register({ username: "acct_alpha", password: "other1234" });
  assert(dupExact.status === 409 && dupExact.body && dupExact.body.ok === false && !dupExact.body.token, "duplicate username rejected with 409");
  const dupCase = accounts.register({ username: "ACCT_ALPHA", password: "other1234" });
  assert(dupCase.status === 409 && dupCase.body && dupCase.body.ok === false && !dupCase.body.token, "duplicate username rejection is case-insensitive");
  const usersAfterDup = JSON.parse(fs.readFileSync(accounts.ACCOUNTS_PATH, "utf8")).users;
  assert(Object.keys(usersAfterDup).length === 1, "duplicate register does not create extra account");
  assert(accounts.register({ username: "ab", password: "pass1234" }).status === 400, "too-short username rejected with 400");
  log("duplicate and invalid username rejected");

  // ---- 3) wrong password / unknown user rejected ----
  const wrongPw = accounts.login({ username: "acct_alpha", password: "wrong999" });
  assert(wrongPw.status === 401 && wrongPw.body && wrongPw.body.ok === false && !wrongPw.body.token, "wrong password rejected with 401");
  const noUser = accounts.login({ username: "ghost_user", password: "pass1234" });
  assert(noUser.status === 401 && noUser.body && noUser.body.ok === false && !noUser.body.token, "unknown username rejected with 401");
  assert(accounts.verifyToken(tokenA) && accounts.verifyToken(tokenA).userId === userIdA, "failed login does not revoke existing token");
  log("wrong password / unknown user rejected");

  // ---- 4) normal login issues token; token verification ----
  const loginA = accounts.login({ username: "acct_alpha", password: "pass1234" });
  assert(loginA.status === 200 && loginA.body && loginA.body.ok === true, "login succeeds with correct password");
  const tokenA2 = String(loginA.body.token || "");
  assert(/^[0-9a-f]{64}$/.test(tokenA2) && tokenA2 !== tokenA, "login issues fresh token");
  assert(accounts.verifyToken(tokenA) === null, "previous token superseded by fresh login");
  const vA = accounts.verifyToken(tokenA2);
  assert(vA && vA.userId === userIdA && vA.username === "acct_alpha" && vA.nickname === "甲道友", "verifyToken resolves the logged-in user");
  assert(accounts.verifyToken("not-a-real-token") === null && accounts.verifyToken("") === null, "invalid token rejected");
  const meA = accounts.me(tokenA2);
  assert(meA.status === 200 && meA.body && meA.body.ok === true && Number(meA.body.userId) === userIdA && meA.body.username === "acct_alpha", "me returns profile for valid token");
  assert(accounts.me(tokenA).status === 401 && accounts.me("").status === 401, "me rejects superseded/empty token");
  log("login issues token and validate/me succeed");

  // ---- 5) logout revokes token ----
  const logoutRes = accounts.logout(tokenA2);
  assert(logoutRes.status === 200 && logoutRes.body && logoutRes.body.ok === true, "logout returns ok");
  assert(accounts.verifyToken(tokenA2) === null, "logout revokes token");
  assert(accounts.me(tokenA2).status === 401, "me rejects revoked token");
  assert(accounts.logout(tokenA2).body && accounts.logout(tokenA2).body.ok === true, "logout is idempotent");
  log("logout revokes token");

  // ---- 6) multi-account isolation ----
  const regB = accounts.register({ username: "acct_beta", password: "beta1234", nickname: "乙道友" });
  const regC = accounts.register({ username: "acct_gamma", password: "gamma1234", nickname: "丙道友" });
  assert(regB.status === 200 && regC.status === 200, "register beta and gamma succeeds");
  const userIdB = Number(regB.body.userId);
  const userIdC = Number(regC.body.userId);
  const tokenB = String(regB.body.token);
  const tokenC = String(regC.body.token);
  assert(userIdA !== userIdB && userIdB !== userIdC && userIdA !== userIdC, "accounts receive distinct userIds");
  const vB = accounts.verifyToken(tokenB);
  const vC = accounts.verifyToken(tokenC);
  assert(vB && vB.userId === userIdB && vB.username === "acct_beta", "beta token resolves beta");
  assert(vC && vC.userId === userIdC && vC.username === "acct_gamma", "gamma token resolves gamma");
  accounts.logout(tokenB);
  assert(accounts.verifyToken(tokenB) === null, "logout beta revokes beta token");
  assert(accounts.verifyToken(tokenC) && accounts.verifyToken(tokenC).userId === userIdC, "logout beta does not revoke gamma token");
  const loginA3 = accounts.login({ username: "acct_alpha", password: "pass1234" });
  assert(loginA3.status === 200 && loginA3.body.ok === true, "alpha login again succeeds");
  const tokenA3 = String(loginA3.body.token);
  assert(accounts.verifyToken(tokenA3).userId === userIdA && accounts.verifyToken(tokenC).userId === userIdC, "alpha login does not disturb gamma session");
  const sessDisk = JSON.parse(fs.readFileSync(accounts.SESSIONS_PATH, "utf8"));
  assert(!sessDisk.tokens[tokenB] && sessDisk.tokens[tokenC] && sessDisk.tokens[tokenA3], "sessions.json persists only active tokens");
  log("multi-account tokens isolated across logout/login");

  // ---- 7) CSLogin full push frames + CSReLogin reconnect validation ----
  const regD = accounts.register({ username: "acct_delta", password: "delta1234", nickname: "丁道友" });
  assert(regD.status === 200 && regD.body.ok === true, "register delta succeeds");
  const userIdD = Number(regD.body.userId);
  const tokenD = String(regD.body.token);
  const session = makeSession();
  session.authed = true;
  session.userId = userIdD;
  session.username = "acct_delta";
  session.nickname = "丁道友";
  session.token = tokenD;
  const loginCall = callHandler(session, "CSLogin", {
    ServerId: 1, UserId: userIdD, RoleId: 0, ClientTS: Date.now(), ClientPlatform: "windows"
  });
  assert(loginCall.frames.length > 20, "CSLogin returns full login frame batch (got " + loginCall.frames.length + " logs=" + loginCall.logs.join(" | ") + ")");
  const loginNames = assertEncodableFrames(loginCall.frames, "CSLogin");
  const requiredLoginFrames = [
    "SCLoginResp", "SCKVStrongeListResp", "SCPropInfo", "SCPlayerSelfGuildInfosResp",
    "SCBuildingInfoV2", "SCItemListResp", "SCTaskListResp", "SCMailListResp",
    "SCMailNxNotify", "SCShopInfo", "SCNotifyAllActivityInfo", "SCNotifyCommonEventResp",
    "SCArtifactQuery", "SCTechnologyListResp", "SCApprenticeInfo", "SCRoleShenTongInfo",
    "SCPrestigeQueryInfoResp", "SCChangeRoleNameCountNotify", "SCRechargeCounter",
    "SCGetFirstRechargeStatus", "SCPrivilegeCardInfoNotify", "SCCounterInfo",
    "SCSeasonServerTransferMainInfoResp", "SCLoginComplete"
  ];
  requiredLoginFrames.forEach(function (n) {
    assert(loginNames.indexOf(n) >= 0, "CSLogin missing required frame " + n);
  });
  const loginResp = loginCall.frames.find(function (f) { return f.name === "SCLoginResp"; });
  assert(loginResp && Number(loginResp.obj.RoleId) > 0, "SCLoginResp carries RoleId");
  assert(/^[0-9a-f]{64}$/.test(String(loginResp.obj.ReLoginToken || "")), "SCLoginResp carries ReLoginToken");
  assert(Number(loginResp.obj.ServerId) === 1 && !!loginResp.obj.ChatToken, "SCLoginResp carries ServerId and ChatToken");
  assert(loginCall.frames[loginCall.frames.length - 1].name === "SCLoginComplete", "CSLogin ends with SCLoginComplete");
  const roleIdD = Number(loginResp.obj.RoleId);
  assert(session.authed === true && session.saveKey === "u_" + userIdD + "_s_1" && Number(session.roleId) === roleIdD, "CSLogin binds session to save/role");
  assert(fs.existsSync(path.join(paths.SAVES_DIR, "u_" + userIdD + "_s_1.json")), "CSLogin creates save inside temp data dir");
  const reLoginToken1 = String(loginResp.obj.ReLoginToken);
  assert(accounts.verifyReLoginToken(roleIdD, reLoginToken1), "CSLogin stores reLogin token");
  log("CSLogin pushes " + loginCall.frames.length + " encodable frames incl. SCLoginComplete");

  // Valid reconnect: rotates token, restores session, pushes reconnect state frames.
  const session2 = makeSession();
  const reCall = callHandler(session2, "CSReLogin", { RoleId: roleIdD, ReLoginToken: reLoginToken1 });
  assert(reCall.frames.length >= 8, "CSReLogin returns reconnect state frames (got " + reCall.frames.length + " logs=" + reCall.logs.join(" | ") + ")");
  const reNames = assertEncodableFrames(reCall.frames, "CSReLogin");
  const reResp = reCall.frames[0];
  assert(reResp.name === "SCReLoginResp", "CSReLogin first frame is SCReLoginResp");
  const reLoginToken2 = String(reResp.obj.ReLoginToken || "");
  assert(/^[0-9a-f]{64}$/.test(reLoginToken2) && reLoginToken2 !== reLoginToken1, "CSReLogin rotates reLogin token");
  assert(reResp.obj.Nonce === handlers.NONCE, "SCReLoginResp carries server Nonce");
  assert(Number(reResp.obj.RoleId) === roleIdD && Number(reResp.obj.ServerId) === 1, "SCReLoginResp echoes RoleId/ServerId");
  ["SCReLoginResp", "SCChangeRoleNameCountNotify", "SCPropInfo", "SCPrivilegeCardInfoNotify", "SCPrestigeQueryInfoResp"].forEach(function (n) {
    assert(reNames.indexOf(n) >= 0, "CSReLogin missing required frame " + n);
  });
  assert(session2.authed === true && session2.userId === userIdD && session2.saveKey === "u_" + userIdD + "_s_1" && Number(session2.roleId) === roleIdD, "CSReLogin restores session binding");
  assert(accounts.verifyReLoginToken(roleIdD, reLoginToken2), "rotated reLogin token verifies");
  assert(accounts.verifyReLoginToken(roleIdD, reLoginToken1) === null, "old reLogin token invalid after rotation");
  log("CSReLogin succeeds, rotates token, pushes " + reCall.frames.length + " reconnect frames");

  // Invalid reconnect attempts must return SCLogoff Reason 7 and never leave an authed session.
  const sessionBadOld = makeSession();
  const badOld = callHandler(sessionBadOld, "CSReLogin", { RoleId: roleIdD, ReLoginToken: reLoginToken1 });
  assert(badOld.frames.length === 1 && badOld.frames[0].name === "SCLogoff" && Number(badOld.frames[0].obj.Reason) === 7, "reused old reLogin token returns SCLogoff Reason 7");
  assert(sessionBadOld.authed === false && !sessionBadOld.saveKey, "failed CSReLogin leaves session unauthenticated");

  const sessionBadRole = makeSession();
  const badRole = callHandler(sessionBadRole, "CSReLogin", { RoleId: roleIdD + 1, ReLoginToken: reLoginToken2 });
  assert(badRole.frames.length === 1 && badRole.frames[0].name === "SCLogoff" && Number(badRole.frames[0].obj.Reason) === 7, "wrong RoleId reconnect rejected with SCLogoff Reason 7");

  const sessionStale = makeSession();
  sessionStale.authed = true;
  sessionStale.saveKey = "u_" + userIdD + "_s_1";
  sessionStale.roleId = roleIdD;
  const badTok = callHandler(sessionStale, "CSReLogin", { RoleId: roleIdD, ReLoginToken: "0".repeat(64) });
  assert(badTok.frames.length === 1 && badTok.frames[0].name === "SCLogoff" && Number(badTok.frames[0].obj.Reason) === 7, "garbage reLogin token rejected with SCLogoff Reason 7");
  assert(sessionStale.authed === false && sessionStale.saveKey === null && sessionStale.roleId === null, "invalid CSReLogin clears stale session binding");

  // Logout of the bearer token that created the reLogin record must revoke reconnect too.
  accounts.logout(tokenD);
  assert(accounts.verifyReLoginToken(roleIdD, reLoginToken2) === null, "bearer logout revokes reLogin token");
  const sessionAfterLogout = makeSession();
  const postLogoutRe = callHandler(sessionAfterLogout, "CSReLogin", { RoleId: roleIdD, ReLoginToken: reLoginToken2 });
  assert(postLogoutRe.frames.length === 1 && postLogoutRe.frames[0].name === "SCLogoff" && Number(postLogoutRe.frames[0].obj.Reason) === 7, "CSReLogin rejected after bearer logout");
  assert(sessionAfterLogout.authed === false && !sessionAfterLogout.saveKey, "post-logout CSReLogin leaves session unauthenticated");
  log("CSReLogin rejects stale/garbage/logged-out tokens");

  console.log("\nALL ACCOUNT / SESSION CHECKS PASSED");
}

try {
  main();
} catch (e) {
  console.error("\nTEST FAILED: " + (e && e.stack || e));
  process.exitCode = 1;
}
