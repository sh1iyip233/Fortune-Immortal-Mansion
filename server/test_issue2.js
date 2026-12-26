"use strict";
/*
 * Regression test for GitHub Issue #2:
 *   1) paths.js relative-path loading + ZH_DATA_DIR / ZH_PROTO_DIR / ZH_CONFIG overrides
 *   2) Tower non-sequential settlement (20005 after only 20001/20002) + accept status flags
 *   3) Static checks for the client pre-enter blocker fix and harness self-heal / cache bump
 *
 * Usage: node test_issue2.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const proto = require("./lib/proto");
const paths = require("./lib/paths");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
function log(msg) { console.log("  [ok] " + msg); }

// =====================================================================
// 1. paths.js
// =====================================================================
(function testPaths() {
  assert(fs.existsSync(paths.PROTO_PATH), "PROTO_PATH exists: " + paths.PROTO_PATH);
  assert(fs.existsSync(paths.REGISTRY_PATH), "REGISTRY_PATH exists: " + paths.REGISTRY_PATH);
  assert(fs.existsSync(paths.CONFIG_TABLES_DIR), "CONFIG_TABLES_DIR exists: " + paths.CONFIG_TABLES_DIR);
  assert(path.resolve(paths.PROTO_PATH) === path.resolve(__dirname, "..", "proto", "messages.proto"),
    "default PROTO_PATH follows server-relative ../proto");
  assert(path.resolve(paths.REGISTRY_PATH) === path.resolve(__dirname, "..", "proto", "registry.json"),
    "default REGISTRY_PATH follows server-relative ../proto");
  log("paths.js 相对路径加载：PROTO_PATH / REGISTRY_PATH / CONFIG_TABLES_DIR 均存在");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zh-issue2-"));
  try {
    function runPaths(extraEnv) {
      const clean = {};
      Object.keys(process.env).forEach(function (k) {
        if (k.indexOf("ZH_") !== 0) clean[k] = process.env[k];
      });
      Object.assign(clean, extraEnv || {});
      const code =
        "const p=require(" + JSON.stringify(path.resolve(__dirname, "lib", "paths.js")) + ");" +
        "console.log(JSON.stringify({" +
        "CONFIG_PATH:p.CONFIG_PATH,DATA_DIR:p.DATA_DIR,SAVES_DIR:p.SAVES_DIR,LOG_DIR:p.LOG_DIR," +
        "ACCOUNTS_PATH:p.ACCOUNTS_PATH,SESSIONS_PATH:p.SESSIONS_PATH,CHAT_DATA_PATH:p.CHAT_DATA_PATH," +
        "WORLD_STATE_PATH:p.WORLD_STATE_PATH,GIFT_CODES_PATH:p.GIFT_CODES_PATH,ROLE_SEQ_PATH:p.ROLE_SEQ_PATH," +
        "LEGACY_SAVE_PATH:p.LEGACY_SAVE_PATH,GUILDS_PATH:p.GUILDS_PATH," +
        "CONFIG_TABLES_DIR:p.CONFIG_TABLES_DIR,PROTO_DIR:p.PROTO_DIR,PROTO_PATH:p.PROTO_PATH," +
        "REGISTRY_PATH:p.REGISTRY_PATH,PORT:p.PORT,HOST:p.HOST,PANEL_PORT:p.PANEL_PORT}))";
      const out = cp.execFileSync(process.execPath, ["-e", code], {
        env: clean,
        cwd: os.tmpdir(),
        encoding: "utf8"
      });
      return JSON.parse(out.trim().split(/\r?\n/).pop());
    }

    // ZH_DATA_DIR redirects DATA_DIR and all derived data files / saves.
    const dataDir = path.join(tmp, "redirect-data");
    let res = runPaths({ ZH_DATA_DIR: dataDir });
    const absData = path.resolve(dataDir);
    assert(path.resolve(res.DATA_DIR) === absData, "ZH_DATA_DIR -> DATA_DIR");
    assert(path.resolve(res.SAVES_DIR) === path.join(absData, "saves"), "ZH_DATA_DIR -> SAVES_DIR");
    ["ACCOUNTS_PATH", "SESSIONS_PATH", "CHAT_DATA_PATH", "WORLD_STATE_PATH", "GIFT_CODES_PATH"].forEach(function (k) {
      assert(path.resolve(res[k]) === path.join(absData, path.basename(res[k])), "ZH_DATA_DIR -> " + k);
      assert(path.resolve(res[k]).indexOf(absData + path.sep) === 0, k + " under redirected DATA_DIR");
    });
    log("ZH_DATA_DIR 重定向 DATA_DIR/SAVES_DIR/ACCOUNTS/CHAT/WORLD/GIFT 等派生路径");

    // ZH_PROTO_DIR alone derives PROTO_PATH / REGISTRY_PATH.
    const altProto = path.join(tmp, "alt-proto");
    fs.mkdirSync(altProto, { recursive: true });
    fs.writeFileSync(path.join(altProto, "messages.proto"), "syntax = \"proto3\";\n", "utf8");
    fs.writeFileSync(path.join(altProto, "registry.json"), JSON.stringify({ byId: {}, byName: {} }), "utf8");
    res = runPaths({ ZH_PROTO_DIR: altProto });
    assert(path.resolve(res.PROTO_DIR) === path.resolve(altProto), "ZH_PROTO_DIR -> PROTO_DIR");
    assert(path.resolve(res.PROTO_PATH) === path.join(path.resolve(altProto), "messages.proto"), "ZH_PROTO_DIR derives PROTO_PATH");
    assert(path.resolve(res.REGISTRY_PATH) === path.join(path.resolve(altProto), "registry.json"), "ZH_PROTO_DIR derives REGISTRY_PATH");
    log("ZH_PROTO_DIR 仅覆盖目录时自动派生 messages.proto / registry.json");

    // ZH_CONFIG points at an alternate config file (with protoDir only, dataDir custom).
    const customCfg = path.join(tmp, "custom-config.json");
    const cfgData = path.join(tmp, "cfg-data");
    const cfgLog = path.join(tmp, "cfg-logs");
    fs.writeFileSync(customCfg, JSON.stringify({
      port: 5402,
      host: "127.0.0.2",
      panelPort: 5403,
      paths: {
        protoDir: altProto,
        dataDir: cfgData,
        logDir: cfgLog
      }
    }, null, 2), "utf8");
    res = runPaths({ ZH_CONFIG: customCfg });
    assert(path.resolve(res.CONFIG_PATH) === path.resolve(customCfg), "ZH_CONFIG -> CONFIG_PATH");
    assert(Number(res.PORT) === 5402, "ZH_CONFIG port");
    assert(res.HOST === "127.0.0.2", "ZH_CONFIG host");
    assert(Number(res.PANEL_PORT) === 5403, "ZH_CONFIG panelPort");
    assert(path.resolve(res.DATA_DIR) === path.resolve(cfgData), "ZH_CONFIG dataDir");
    assert(path.resolve(res.SAVES_DIR) === path.join(path.resolve(cfgData), "saves"), "ZH_CONFIG dataDir -> SAVES_DIR");
    assert(path.resolve(res.LOG_DIR || cfgLog) === path.resolve(cfgLog), "ZH_CONFIG logDir");
    assert(path.resolve(res.PROTO_PATH) === path.join(path.resolve(altProto), "messages.proto"),
      "ZH_CONFIG protoDir only (protoFile omitted) still follows PROTO_DIR");
    assert(path.resolve(res.REGISTRY_PATH) === path.join(path.resolve(altProto), "registry.json"),
      "ZH_CONFIG protoDir only (registryFile omitted) still follows PROTO_DIR");
    log("ZH_CONFIG 自定义配置生效（端口/主机/数据目录/protoDir 派生）");
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
})();

// =====================================================================
// 2. Tower non-sequential settlement
// =====================================================================
(function testTowerSettlement() {
  const ctx = {
    log: function (msg) { if (process.env.TRACE) console.log("  [srv] " + msg); },
    journal: function () {}
  };

  function call(name, body) {
    const responses = handlers.handle(ctx, { name: name, body: body || {} });
    assert(Array.isArray(responses) && responses.length > 0, name + " returned no responses");
    responses.forEach(function (r) {
      assert(!!r.name, name + " response without name");
      const buf = proto.encodeMessage(r.name, r.obj || {});
      const back = proto.decodeMessage(r.name, buf);
      assert(back && typeof back === "object", name + " -> " + r.name + " decode failed");
    });
    return responses;
  }
  function find(res, name) {
    return res.find(function (x) { return x.name === name; });
  }
  function setHallLevel(s, level) {
    let found = false;
    (s.buildings || []).forEach(function (b) {
      if (Number(b.id) === 1001) { b.level = level; found = true; }
    });
    if (!found) s.buildings.push({ id: 1001, level: level, lastCollect: Date.now(), upgradeEnd: 0, clickCount: 0, order: 0, fairys: [], apprentices: [], modules: {} });
  }

  const base = 960000000 + Math.floor(Math.random() * 30000000);
  const userId4 = base;
  const saveKey4 = "u_" + userId4 + "_s_1";
  const userId1 = base + 1;
  const saveKey1 = "u_" + userId1 + "_s_1";

  try {
    // --- 主殿 Lv4，仅通关 [20001,20002]，未打可选的 20003/20004 ---
    store.runWithSave(saveKey4, function () {
      const s = store.loadSave(saveKey4, { userId: userId4, serverId: 1, roleId: userId4, name: "Issue2塔防" });
      setHallLevel(s, 4);
      s.td = { passed: [20001, 20002], dispatch: {}, chests: {} };
      s.events = { passed: [] };
      s.generalEvents = { passed: [] };

      let r = call("CSCommonEventUpdateBattlePassTimeReq", { EventId: 5, Pass: true });
      let resp = find(r, "SCCommonEventUpdateBattlePassTimeResp");
      assert(!!resp, "settlement response present");
      assert(resp.obj.Pass === true, "非顺序通关 20005 应允许 Pass=true");
      assert(Number(resp.obj.EventId) === 5, "settlement EventId === 5");
      assert(resp.obj.Items.length > 0, "settlement grants 20005 rewards");
      let passedResp = find(r, "SCQueryTDPassedBattleIdResp");
      assert(!!passedResp && passedResp.obj.BattleId.indexOf(20005) >= 0, "SCQueryTDPassedBattleIdResp includes 20005");
      assert(s.events.passed.indexOf(5) >= 0 && s.events.passed.indexOf(20005) >= 0, "eventId/stageId both marked passed");
      log("主殿 Lv4 + [20001,20002] 通关 20005：Pass=true、发奖、BattleId 含 20005");

      r = call("CSAcceptNewCommonEventV2Req", { EventId: 5 });
      const acc = find(r, "SCAcceptNewCommonEventV2Resp");
      assert(!!acc, "accept response present");
      assert(acc.obj.EventStatus.ExtraBatttleTime === 1, "已通关事件 accept 后 ExtraBatttleTime === 1");
      assert(acc.obj.EventStatus.Status === 2, "已通关事件 accept 后 Status === 2");
      log("已通关事件 CSAcceptNewCommonEventV2Req：Status=2、ExtraBatttleTime=1");

      r = call("CSCommonEventUpdateBattlePassTimeReq", { EventId: 999999, Pass: true });
      resp = find(r, "SCCommonEventUpdateBattlePassTimeResp");
      assert(!!resp && resp.obj.Pass === false, "非法事件 999999 仍被拒绝 Pass=false");
      log("非法事件 999999 仍被拒绝：Pass=false");
    });

    // --- 主殿 Lv1 未达 Lv4 且未 accept：直接结算 20005 应被拒绝 ---
    store.runWithSave(saveKey1, function () {
      const s = store.loadSave(saveKey1, { userId: userId1, serverId: 1, roleId: userId1, name: "Issue2低主殿" });
      setHallLevel(s, 1);
      s.td = { passed: [], dispatch: {}, chests: {} };
      s.events = { passed: [] };
      s.generalEvents = { passed: [] };

      const r = call("CSCommonEventUpdateBattlePassTimeReq", { EventId: 5, Pass: true });
      const resp = find(r, "SCCommonEventUpdateBattlePassTimeResp");
      assert(!!resp && resp.obj.Pass === false, "主殿 Lv1 直接结算 EventId=5 应被拒绝 Pass=false");
      assert((s.td.passed || []).indexOf(20005) < 0, "被拒绝时不得记入 20005");
      log("主殿 Lv1 未达 realm_level=4 直接结算 20005 被拒绝：Pass=false");
    });
  } finally {
    [saveKey4, saveKey1].forEach(function (k) {
      try {
        const fp = store.savePathFor(k);
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch (e) {}
    });
  }
})();

// =====================================================================
// 3. Static checks: client fix + harness self-heal / BUILD_TAG
// =====================================================================
(function testStatic() {
  const clientFile = path.resolve(__dirname, "..", "web", "subpackages", "TowerHostBundleScript", "game.js");
  const harnessFile = path.resolve(__dirname, "..", "web", "harness.js");

  [clientFile, harnessFile].forEach(function (file) {
    const res = cp.spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert(res.status === 0, "node --check failed for " + file + ": " + (res.stderr || ""));
  });

  const clientSrc = fs.readFileSync(clientFile, "utf8");
  assert(clientSrc.indexOf("n.releaseFrozenLobbyFrame(),n.releasePreEnterInputBlocker(),void e()") >= 0,
    "fadeOutFrozenLobbyFrame l>=1 releases pre-enter blocker");
  assert(clientSrc.indexOf("}else n.releasePreEnterInputBlocker(),e()}") >= 0,
    "fadeOutFrozenLobbyFrame else releases pre-enter blocker");
  assert(clientSrc.indexOf("globalThis.__towerMainInstance.currentPassId") >= 0,
    "openStage same-stage guard present");
  assert(clientSrc.indexOf("if(this.loadingPromise)return e.abrupt(\"return\",this.loadingPromise)") >= 0,
    "openStage loadingPromise guard before showPreEnterInputBlocker");

  const harnessSrc = fs.readFileSync(harnessFile, "utf8");
  const tagMatch = /var BUILD_TAG = "4\.6\.3\.0-opt(\d+)";/.exec(harnessSrc);
  assert(!!tagMatch && Number(tagMatch[1]) >= 17, "BUILD_TAG bumped to 4.6.3.0-opt17+");
  assert(harnessSrc.indexOf("@@ released leaked TowerRushPreEnterInputBlocker") >= 0,
    "harness self-heal log marker present");
  assert(harnessSrc.indexOf("TowerRushFrozenLobbyFrame") >= 0 && harnessSrc.indexOf("TowerRushPreEnterInputBlocker") >= 0,
    "harness self-heal checks frozen frame and blocker nodes");
  assert((harnessSrc.match(/releaseLeakedTowerPreEnterBlocker\(\)/g) || []).length >= 3,
    "self-heal called from both dismissStuckGuide and maintenanceTick");
  log("静态校验：TowerHostBundleScript/game.js 与 harness.js 语法通过且包含修复标记（opt17）");
})();

console.log("\nALL ISSUE #2 CHECKS PASSED");
