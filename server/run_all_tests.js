"use strict";
/*
 * Full automated test runner for the 造化仙府 server.
 *
 * Groups:
 *  - offline: in-process / self-contained scripts, each run with its own temp
 *    ZH_DATA_DIR + ZH_LOG_DIR (cleaned up afterwards) so server/data is never touched.
 *  - integration: starts server/index.js on free localhost ports with a temp data
 *    dir, runs the network client tests sequentially, then kills the server tree
 *    (taskkill /T /F on Windows) and deletes the temp dirs.
 *
 * Prints per-item duration/PASS/FAIL and a final summary; exits non-zero if any
 * item failed.
 *
 * Usage: node run_all_tests.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const http = require("http");
const { spawn, spawnSync } = require("child_process");

const SERVER_DIR = __dirname;
const NODE = process.execPath;

const OFFLINE_TESTS = [
  "test_guild.js",
  "test_cross.js",
  "test_pve.js",
  "test_growth.js",
  "test_activity_minigames.js",
  "test_social_ext.js",
  "test_build_queue.js",
  "test_chapter_reward.js",
  "test_battle_offline.js",
  "test_top_hud_sync.js",
  "test_issue2.js",
  "test_accounts.js",
  "test_tutorial_74001.js",
  "test_web_runtime.js",
  "test_recruit_cooldown.js"
];
const OPTIONAL_TESTS = { "test_web_runtime.js": true };
const INTEGRATION_TESTS = [
  "test_activities.js",
  "test_social.js",
  "test_chat.js",
  "test_client.js",
  "test_world.js"
];

const activeChildren = new Set();
const tempDirs = new Set();

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function baseEnv(extra) {
  const env = {};
  Object.keys(process.env).forEach(function (k) {
    if (k.indexOf("ZH_") !== 0) env[k] = process.env[k];
  });
  Object.assign(env, extra || {});
  return env;
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

function removeDir(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }); } catch (e) {}
  tempDirs.delete(dir);
}

function killTree(child) {
  if (!child) return;
  try {
    if (process.platform === "win32" && child.pid && child.exitCode === null) {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else if (child.exitCode === null) {
      try { child.kill("SIGKILL"); } catch (e) {}
    }
  } catch (e) {}
}

function cleanupAllSync() {
  activeChildren.forEach(function (child) { killTree(child); });
  tempDirs.forEach(function (dir) { removeDir(dir); });
}

process.on("SIGINT", function () { cleanupAllSync(); process.exit(130); });
process.on("SIGTERM", function () { cleanupAllSync(); process.exit(143); });

function tailText(text, maxChars) {
  const s = String(text || "");
  if (s.length <= maxChars) return s;
  return "...(truncated)...\n" + s.slice(s.length - maxChars);
}

function indentLines(text) {
  return String(text || "").split(/\r?\n/).filter(function (l) { return l.length > 0; }).map(function (l) { return "      " + l; }).join("\n");
}

function startProcess(cmd, args, opts) {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  activeChildren.add(child);
  let stdout = "";
  let stderr = "";
  const cap = 200 * 1024;
  if (child.stdout) {
    child.stdout.on("data", function (d) {
      stdout += d.toString("utf8");
      if (stdout.length > cap) stdout = stdout.slice(stdout.length - cap);
    });
  }
  if (child.stderr) {
    child.stderr.on("data", function (d) {
      stderr += d.toString("utf8");
      if (stderr.length > cap) stderr = stderr.slice(stderr.length - cap);
    });
  }
  child.once("exit", function () { activeChildren.delete(child); });
  child.once("error", function () { activeChildren.delete(child); });
  return {
    child: child,
    getStdout: function () { return stdout; },
    getStderr: function () { return stderr; }
  };
}

function runNodeScript(scriptPath, env, timeoutMs) {
  return new Promise(function (resolve) {
    const started = Date.now();
    const proc = startProcess(NODE, [scriptPath], { cwd: SERVER_DIR, env: env });
    let settled = false;
    let timedOut = false;
    function finish(extra) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Object.assign({
        durationMs: Date.now() - started,
        stdout: proc.getStdout(),
        stderr: proc.getStderr(),
        timedOut: timedOut
      }, extra || {}));
    }
    const timer = setTimeout(function () {
      timedOut = true;
      killTree(proc.child);
      setTimeout(function () {
        finish({ ok: false, code: null, signal: null, error: "timeout after " + timeoutMs + "ms" });
      }, 500);
    }, timeoutMs);
    proc.child.once("exit", function (code, signal) {
      finish({ ok: !timedOut && code === 0, code: code, signal: signal });
    });
    proc.child.once("error", function (err) {
      finish({ ok: false, code: null, signal: null, error: err && err.message ? err.message : String(err) });
    });
  });
}

function getFreePorts(count) {
  return new Promise(function (resolve, reject) {
    const servers = [];
    let done = false;
    function fail(err) {
      if (done) return;
      done = true;
      servers.forEach(function (s) { try { s.close(); } catch (e) {} });
      reject(err);
    }
    function check() {
      if (done || servers.length < count) return;
      done = true;
      const ports = servers.map(function (s) { return s.address().port; });
      let pending = servers.length;
      if (!pending) return resolve(ports);
      servers.forEach(function (s) {
        try {
          s.close(function () {
            pending -= 1;
            if (pending === 0) resolve(ports);
          });
        } catch (e) {
          pending -= 1;
          if (pending === 0) resolve(ports);
        }
      });
    }
    for (let i = 0; i < count; i++) {
      const s = net.createServer();
      s.once("error", fail);
      s.listen(0, "127.0.0.1", function () {
        servers.push(s);
        check();
      });
    }
  });
}

function probeHttp(port) {
  return new Promise(function (resolve) {
    const req = http.get({ host: "127.0.0.1", port: port, path: "/api/auth/me", timeout: 800 }, function (res) {
      res.resume();
      resolve(res.statusCode > 0);
    });
    req.once("error", function () { resolve(false); });
    req.once("timeout", function () { try { req.destroy(); } catch (e) {} resolve(false); });
  });
}

async function waitForServer(proc, port, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (proc.child.exitCode !== null) {
      throw new Error("server exited early with code " + proc.child.exitCode + "\n" + proc.getStdout().slice(-4000) + "\n" + proc.getStderr().slice(-4000));
    }
    if (await probeHttp(port)) return;
    await sleep(120);
  }
  throw new Error("server did not become ready within " + timeoutMs + "ms\n" + proc.getStdout().slice(-4000) + "\n" + proc.getStderr().slice(-4000));
}

function lastMeaningfulLine(text) {
  const lines = String(text || "").split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
  if (!lines.length) return "";
  const last = lines[lines.length - 1];
  return last.length > 140 ? last.slice(0, 140) + "..." : last;
}

const results = [];

function recordAndPrint(group, name, res) {
  const status = res.ok ? "PASS" : "FAIL";
  const secs = (Number(res.durationMs || 0) / 1000).toFixed(2);
  const label = group + "/" + name.replace(/^test_/, "").replace(/\.js$/, "");
  results.push({ group: group, name: name, status: status, durationMs: Number(res.durationMs || 0) });
  if (res.ok) {
    const last = lastMeaningfulLine(res.stdout);
    console.log("  [PASS] " + label + " (" + secs + "s)" + (last ? " - " + last : ""));
  } else {
    let why = "";
    if (res.timedOut) why = " TIMEOUT";
    else if (res.error) why = " " + res.error;
    else if (res.code !== undefined && res.code !== null) why = " exit=" + res.code;
    console.log("  [FAIL] " + label + " (" + secs + "s)" + why);
    const outTail = tailText(res.stdout, 4000).trim();
    const errTail = tailText(res.stderr, 4000).trim();
    if (outTail) console.log(indentLines(outTail));
    if (errTail) console.log(indentLines("STDERR:\n" + errTail));
  }
}

async function runOfflineGroup() {
  console.log("\n=== Offline suite (isolated temp dirs per test) ===");
  for (let i = 0; i < OFFLINE_TESTS.length; i++) {
    const script = OFFLINE_TESTS[i];
    const scriptPath = path.join(SERVER_DIR, script);
    if (!fs.existsSync(scriptPath)) {
      if (OPTIONAL_TESTS[script]) {
        console.log("  [SKIP] offline/" + script.replace(/^test_/, "").replace(/\.js$/, "") + " (file not present)");
        results.push({ group: "offline", name: script, status: "SKIP", durationMs: 0 });
      } else {
        recordAndPrint("offline", script, { ok: false, durationMs: 0, error: "missing script " + scriptPath });
      }
      continue;
    }
    const root = makeTempDir("zh-offline-");
    const dataDir = path.join(root, "data");
    const logDir = path.join(root, "logs");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(logDir, { recursive: true });
    const env = baseEnv({
      ZH_HOST: "127.0.0.1",
      ZH_DATA_DIR: dataDir,
      ZH_LOG_DIR: logDir,
      ZH_LOG: "0"
    });
    let res;
    try {
      res = await runNodeScript(scriptPath, env, 180000);
    } finally {
      removeDir(root);
    }
    recordAndPrint("offline", script, res);
  }
}

async function runIntegrationGroup() {
  console.log("\n=== Integration suite (localhost server + temp dirs) ===");
  const root = makeTempDir("zh-integration-");
  const dataDir = path.join(root, "data");
  const logDir = path.join(root, "logs");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  let ports;
  try {
    ports = await getFreePorts(2);
  } catch (e) {
    removeDir(root);
    recordAndPrint("integration", "server-bootstrap", { ok: false, durationMs: 0, error: "free port allocation failed: " + e.message });
    return;
  }
  const port = ports[0];
  const panelPort = ports[1];
  const serverEnv = baseEnv({
    ZH_HOST: "127.0.0.1",
    ZH_PORT: String(port),
    ZH_PANEL_PORT: String(panelPort),
    ZH_DATA_DIR: dataDir,
    ZH_LOG_DIR: logDir,
    ZH_LOG: "0"
  });
  const startedAt = Date.now();
  const serverProc = startProcess(NODE, ["index.js"], { cwd: SERVER_DIR, env: serverEnv });
  let ready = false;
  let bootError = null;
  try {
    await waitForServer(serverProc, port, 20000);
    ready = true;
  } catch (e) {
    bootError = e && e.message ? e.message : String(e);
  }
  if (!ready) {
    killTree(serverProc.child);
    await sleep(500);
    removeDir(root);
    recordAndPrint("integration", "server-bootstrap", { ok: false, durationMs: Date.now() - startedAt, error: bootError });
    return;
  }
  console.log("  server ready on 127.0.0.1:" + port + " (panel " + panelPort + ", temp data " + dataDir + ")");
  try {
    for (let i = 0; i < INTEGRATION_TESTS.length; i++) {
      const script = INTEGRATION_TESTS[i];
      const scriptPath = path.join(SERVER_DIR, script);
      if (!fs.existsSync(scriptPath)) {
        recordAndPrint("integration", script, { ok: false, durationMs: 0, error: "missing script " + scriptPath });
        continue;
      }
      if (serverProc.child.exitCode !== null) {
        recordAndPrint("integration", script, {
          ok: false,
          durationMs: 0,
          error: "server exited before test (code " + serverProc.child.exitCode + ")",
          stdout: tailText(serverProc.getStdout(), 3000),
          stderr: tailText(serverProc.getStderr(), 3000)
        });
        continue;
      }
      const env = baseEnv({
        ZH_HOST: "127.0.0.1",
        ZH_PORT: String(port),
        ZH_DATA_DIR: dataDir,
        ZH_LOG_DIR: logDir,
        ZH_LOG: "0"
      });
      const res = await runNodeScript(scriptPath, env, 180000);
      recordAndPrint("integration", script, res);
    }
  } finally {
    killTree(serverProc.child);
    await sleep(500);
    removeDir(root);
  }
}

async function main() {
  console.log("造化仙府 test runner");
  console.log("Server dir: " + SERVER_DIR);
  console.log("Node: " + NODE + " (" + process.version + ")");
  await runOfflineGroup();
  await runIntegrationGroup();

  console.log("\n================ TEST SUMMARY ================");
  results.forEach(function (r) {
    const secs = (r.durationMs / 1000).toFixed(2) + "s";
    console.log("[" + r.status + "] " + r.group + " / " + r.name + " (" + secs + ")");
  });
  const passed = results.filter(function (r) { return r.status === "PASS"; }).length;
  const skipped = results.filter(function (r) { return r.status === "SKIP"; }).length;
  const failed = results.length - passed - skipped;
  console.log("Total: " + results.length + " | PASS: " + passed + " | FAIL: " + failed + (skipped ? " | SKIP: " + skipped : ""));
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch(function (e) {
  cleanupAllSync();
  console.error("RUNNER ERROR: " + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
