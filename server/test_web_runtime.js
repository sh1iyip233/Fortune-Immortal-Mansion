"use strict";
/*
 * Batch C runtime regression: web/serve.js (HTTP Range, HEAD, /runtime-config.json,
 * env overrides, ZH_WEB_PORT) and web/auth.js (dynamic API base resolution priority).
 *
 * Usage: node server/test_web_runtime.js
 * No external dependencies; spawns temporary web servers on random free ports.
 */
const http = require("http");
const net = require("net");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { spawn, spawnSync } = require("child_process");

const WEB_DIR = path.resolve(__dirname, "..", "web");
const SERVE_PATH = path.join(WEB_DIR, "serve.js");
const AUTH_PATH = path.join(WEB_DIR, "auth.js");
const SAMPLE_PATH = SERVE_PATH;

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log("[ok] " + name);
  } else {
    failed++;
    const msg = name + (detail ? " -- " + detail : "");
    failures.push(msg);
    console.error("[FAIL] " + msg);
  }
}

function eq(name, actual, expected) {
  check(name, Object.is(actual, expected), "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function httpRequest(port, reqPath, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, opts.headers || {});
    const req = http.request({
      host: "127.0.0.1",
      port: port,
      path: reqPath,
      method: opts.method || "GET",
      headers: headers
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    });
    req.on("error", reject);
    req.setTimeout(10000, () => req.destroy(new Error("HTTP request timeout: " + reqPath)));
    req.end();
  });
}

function cleanEnv(overrides) {
  const env = Object.assign({}, process.env);
  delete env.ZH_API_BASE;
  delete env.ZH_ADMIN_URL;
  delete env.ZH_SERVER_PORT;
  delete env.ZH_WEB_PORT;
  return Object.assign(env, overrides || {});
}

async function startWebServer(envOverrides) {
  const port = await getFreePort();
  const env = cleanEnv(Object.assign({}, envOverrides || {}, { ZH_WEB_PORT: String(port) }));
  const child = spawn(process.execPath, [SERVE_PATH], {
    cwd: WEB_DIR,
    env: env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  let exited = false;
  child.stdout.on("data", (d) => { output += String(d); });
  child.stderr.on("data", (d) => { output += String(d); });
  child.on("exit", () => { exited = true; });

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (exited) throw new Error("serve.js exited early: " + output);
    try {
      const res = await httpRequest(port, "/runtime-config.json");
      if (res.status === 200) return { child: child, port: port };
    } catch (e) { /* retry until listen */ }
    await sleep(40);
  }
  try { child.kill(); } catch (e) {}
  throw new Error("serve.js failed to listen on port " + port + ": " + output);
}

async function stopWebServer(handle) {
  if (!handle || !handle.child) return;
  const child = handle.child;
  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    child.once("exit", finish);
    try { child.kill(); } catch (e) {}
    const timer = setTimeout(() => {
      try {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        } else {
          try { child.kill("SIGKILL"); } catch (e) {}
        }
      } catch (e) {}
      finish();
    }, 800);
    if (timer.unref) timer.unref();
  });
}

function parseJson(buf) {
  try { return JSON.parse(buf.toString("utf8")); } catch (e) { return null; }
}

async function testSyntax() {
  for (const file of [SERVE_PATH, AUTH_PATH, __filename]) {
    const r = spawnSync(process.execPath, ["-c", file], { encoding: "utf8" });
    eq("node -c " + path.basename(file) + " exits 0", r.status, 0);
    if (r.status !== 0) console.error(r.stderr || r.stdout);
  }
}

async function testHttpRangeAndRuntimeConfig() {
  const sample = fs.readFileSync(SAMPLE_PATH);
  const total = sample.length;
  check("sample static file has enough bytes", total > 64, "size=" + total);

  // ---- Server 1: default runtime config (ZH_SERVER_PORT omitted -> 5300) + static/Range ----
  let s1 = null;
  try {
    s1 = await startWebServer({});
    check("ZH_WEB_PORT binds random free port", s1.port > 0 && s1.port !== 8088, "port=" + s1.port);

    // Plain GET
    const plain = await httpRequest(s1.port, "/serve.js");
    eq("GET /serve.js -> 200", plain.status, 200);
    eq("GET /serve.js Accept-Ranges: bytes", plain.headers["accept-ranges"], "bytes");
    eq("GET /serve.js Content-Length matches file size", String(plain.headers["content-length"]), String(total));
    check("GET /serve.js body matches file bytes", Buffer.compare(plain.body, sample) === 0, "body len=" + plain.body.length);

    // Prefix range
    const prefix = await httpRequest(s1.port, "/serve.js", { headers: { Range: "bytes=0-9" } });
    eq("Range bytes=0-9 -> 206", prefix.status, 206);
    eq("Range bytes=0-9 Content-Range", prefix.headers["content-range"], "bytes 0-9/" + total);
    eq("Range bytes=0-9 Content-Length", prefix.headers["content-length"], "10");
    eq("Range bytes=0-9 Accept-Ranges", prefix.headers["accept-ranges"], "bytes");
    check("Range bytes=0-9 body matches slice(0,10)", Buffer.compare(prefix.body, sample.slice(0, 10)) === 0, "len=" + prefix.body.length);

    // Middle range (also verify it bypasses compression even if client advertises br/gzip)
    const midStart = 25;
    const midEnd = Math.min(84, total - 1);
    const mid = await httpRequest(s1.port, "/serve.js", {
      headers: { Range: "bytes=" + midStart + "-" + midEnd, "Accept-Encoding": "br, gzip" }
    });
    const midLen = midEnd - midStart + 1;
    eq("Range middle -> 206", mid.status, 206);
    eq("Range middle Content-Range", mid.headers["content-range"], "bytes " + midStart + "-" + midEnd + "/" + total);
    eq("Range middle Content-Length", mid.headers["content-length"], String(midLen));
    eq("Range middle bypasses compression", mid.headers["content-encoding"], undefined);
    check("Range middle body matches slice", Buffer.compare(mid.body, sample.slice(midStart, midEnd + 1)) === 0, "len=" + mid.body.length);

    // Open-ended range
    const openStart = total - 12;
    const open = await httpRequest(s1.port, "/serve.js", { headers: { Range: "bytes=" + openStart + "-" } });
    eq("Range bytes=<start>- -> 206", open.status, 206);
    eq("Range open Content-Range", open.headers["content-range"], "bytes " + openStart + "-" + (total - 1) + "/" + total);
    eq("Range open Content-Length", open.headers["content-length"], "12");
    check("Range open body matches suffix slice", Buffer.compare(open.body, sample.slice(openStart)) === 0, "len=" + open.body.length);

    // Suffix range
    const suffixLen = 17;
    const suffix = await httpRequest(s1.port, "/serve.js", { headers: { Range: "bytes=-" + suffixLen } });
    eq("Range bytes=-17 -> 206", suffix.status, 206);
    eq("Range suffix Content-Range", suffix.headers["content-range"], "bytes " + (total - suffixLen) + "-" + (total - 1) + "/" + total);
    eq("Range suffix Content-Length", suffix.headers["content-length"], String(suffixLen));
    check("Range suffix body matches tail slice", Buffer.compare(suffix.body, sample.slice(total - suffixLen)) === 0, "len=" + suffix.body.length);

    // End larger than file is clamped to last byte
    const clampStart = 10;
    const clamp = await httpRequest(s1.port, "/serve.js", { headers: { Range: "bytes=" + clampStart + "-99999999" } });
    eq("Range end>total -> 206", clamp.status, 206);
    eq("Range end>total clamped Content-Range", clamp.headers["content-range"], "bytes " + clampStart + "-" + (total - 1) + "/" + total);
    check("Range end>total body matches rest of file", Buffer.compare(clamp.body, sample.slice(clampStart)) === 0, "len=" + clamp.body.length);

    // Invalid ranges -> 416 + Content-Range: bytes */total
    const invalidSpecs = [
      { name: "out of range", value: "bytes=" + total + "-" + (total + 10) },
      { name: "malformed", value: "bytes=abc" },
      { name: "reversed", value: "bytes=20-10" },
      { name: "zero suffix", value: "bytes=-0" },
      { name: "multi range", value: "bytes=0-1,3-4" }
    ];
    for (const inv of invalidSpecs) {
      const r = await httpRequest(s1.port, "/serve.js", { headers: { Range: inv.value } });
      eq("Invalid Range (" + inv.name + ") -> 416", r.status, 416);
      eq("Invalid Range (" + inv.name + ") Content-Range", r.headers["content-range"], "bytes */" + total);
      eq("Invalid Range (" + inv.name + ") Accept-Ranges", r.headers["accept-ranges"], "bytes");
    }

    // HEAD plain + HEAD range
    const head = await httpRequest(s1.port, "/serve.js", { method: "HEAD" });
    eq("HEAD /serve.js -> 200", head.status, 200);
    eq("HEAD /serve.js Accept-Ranges", head.headers["accept-ranges"], "bytes");
    eq("HEAD /serve.js Content-Length", head.headers["content-length"], String(total));
    eq("HEAD /serve.js empty body", head.body.length, 0);

    const headRange = await httpRequest(s1.port, "/serve.js", { method: "HEAD", headers: { Range: "bytes=0-4" } });
    eq("HEAD Range bytes=0-4 -> 206", headRange.status, 206);
    eq("HEAD Range Content-Range", headRange.headers["content-range"], "bytes 0-4/" + total);
    eq("HEAD Range Content-Length", headRange.headers["content-length"], "5");
    eq("HEAD Range empty body", headRange.body.length, 0);

    // Default runtime config (no env overrides): port defaults to 5300
    const rc1 = await httpRequest(s1.port, "/runtime-config.json");
    eq("GET /runtime-config.json -> 200", rc1.status, 200);
    check("runtime-config JSON content-type", String(rc1.headers["content-type"] || "").indexOf("application/json") >= 0, rc1.headers["content-type"]);
    eq("runtime-config Cache-Control no-store", rc1.headers["cache-control"], "no-store");
    const cfg1 = parseJson(rc1.body) || {};
    eq("default runtime-config wsPort=5300", cfg1.wsPort, 5300);
    eq("default runtime-config apiBase", cfg1.apiBase, "http://127.0.0.1:5300");
    eq("default runtime-config adminUrl", cfg1.adminUrl, "http://127.0.0.1:5300/admin");

    // Host header drives default apiBase/adminUrl hostname
    const rcHost = await httpRequest(s1.port, "/runtime-config.json", { headers: { Host: "192.168.5.9:18088" } });
    const cfgHost = parseJson(rcHost.body) || {};
    eq("runtime-config uses request hostname apiBase", cfgHost.apiBase, "http://192.168.5.9:5300");
    eq("runtime-config uses request hostname adminUrl", cfgHost.adminUrl, "http://192.168.5.9:5300/admin");

    // Non-GET/HEAD must be rejected
    const postRc = await httpRequest(s1.port, "/runtime-config.json", { method: "POST" });
    eq("POST /runtime-config.json -> 405", postRc.status, 405);
    eq("POST /runtime-config.json Allow header", postRc.headers["allow"], "GET, HEAD");
  } finally {
    await stopWebServer(s1);
  }

  // ---- Server 2: ZH_SERVER_PORT override ----
  let s2 = null;
  try {
    s2 = await startWebServer({ ZH_SERVER_PORT: "15400" });
    const rc2 = await httpRequest(s2.port, "/runtime-config.json");
    const cfg2 = parseJson(rc2.body) || {};
    eq("ZH_SERVER_PORT override wsPort", cfg2.wsPort, 15400);
    eq("ZH_SERVER_PORT override apiBase", cfg2.apiBase, "http://127.0.0.1:15400");
    eq("ZH_SERVER_PORT override adminUrl", cfg2.adminUrl, "http://127.0.0.1:15400/admin");
    const rc2Host = await httpRequest(s2.port, "/runtime-config.json", { headers: { Host: "10.0.0.7:9999" } });
    const cfg2Host = parseJson(rc2Host.body) || {};
    eq("ZH_SERVER_PORT with Host apiBase", cfg2Host.apiBase, "http://10.0.0.7:15400");
    eq("ZH_SERVER_PORT with Host adminUrl", cfg2Host.adminUrl, "http://10.0.0.7:15400/admin");
  } finally {
    await stopWebServer(s2);
  }

  // ---- Server 3: ZH_API_BASE + ZH_ADMIN_URL override & normalization ----
  let s3 = null;
  try {
    s3 = await startWebServer({
      ZH_SERVER_PORT: "15501",
      ZH_API_BASE: "api.example.test:6000/",
      ZH_ADMIN_URL: "https://admin.example.test/game-admin/"
    });
    const rc3 = await httpRequest(s3.port, "/runtime-config.json");
    const cfg3 = parseJson(rc3.body) || {};
    eq("ZH_API_BASE override normalized", cfg3.apiBase, "http://api.example.test:6000");
    eq("ZH_ADMIN_URL override normalized", cfg3.adminUrl, "https://admin.example.test/game-admin");
    eq("ZH_SERVER_PORT alongside explicit overrides", cfg3.wsPort, 15501);
  } finally {
    await stopWebServer(s3);
  }
}

function makeStorage(initial) {
  const map = new Map();
  Object.keys(initial || {}).forEach((k) => {
    if (initial[k] !== undefined && initial[k] !== null) map.set(k, String(initial[k]));
  });
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
    _dump() { const o = {}; map.forEach((v, k) => { o[k] = v; }); return o; }
  };
}

function makeAuthScenario(opts) {
  opts = opts || {};
  const storage = opts.storage ? makeStorage(opts.storage) : makeStorage({});
  const elements = new Map();
  const fetchCalls = [];
  let reloaded = 0;

  function makeEl(tag, id) {
    const classes = new Set();
    const attrs = {};
    const el = {
      tagName: String(tag || "div").toUpperCase(),
      id: id || "",
      style: {},
      dataset: {},
      textContent: "",
      innerHTML: "",
      className: "",
      value: "",
      href: "",
      title: "",
      disabled: false,
      children: [],
      clientWidth: 1280,
      classList: {
        add() { for (let i = 0; i < arguments.length; i++) classes.add(arguments[i]); },
        remove() { for (let i = 0; i < arguments.length; i++) classes.delete(arguments[i]); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) { classes.delete(c); return false; }
            classes.add(c);
            return true;
          }
          if (force) classes.add(c); else classes.delete(c);
          return !!force;
        },
        contains(c) { return classes.has(c); }
      },
      addEventListener() {},
      removeEventListener() {},
      setAttribute(k, v) { attrs[k] = String(v); el[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : (el[k] !== undefined ? String(el[k]) : null); },
      appendChild(child) {
        el.children.push(child);
        if (child && child.id) elements.set(child.id, child);
        return child;
      },
      querySelector(sel) {
        if (typeof sel === "string" && sel.charAt(0) === "#") return getEl(sel.slice(1));
        return makeEl("div");
      },
      querySelectorAll(sel) {
        if (sel === ".zh-auth-tab") {
          const a = makeEl("button");
          a.setAttribute("data-zh-tab", "login");
          const b = makeEl("button");
          b.setAttribute("data-zh-tab", "register");
          return [a, b];
        }
        return [];
      },
      focus() {},
      blur() {},
      click() {},
      contains() { return false; },
      closest() { return null; },
      getBoundingClientRect() { return { width: 720, height: 1280, left: 0, top: 0 }; }
    };
    return el;
  }

  function getEl(id) {
    if (!elements.has(id)) elements.set(id, makeEl("div", id));
    return elements.get(id);
  }

  const documentStub = {
    readyState: "complete",
    body: makeEl("body"),
    head: makeEl("head"),
    documentElement: Object.assign(makeEl("html"), { clientWidth: 1280 }),
    getElementById(id) { return getEl(id); },
    createElement(tag) { return makeEl(tag); },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };

  const fetchImpl = opts.fetch || function (url, init) {
    fetchCalls.push({ url: url, init: init });
    if (opts.runtimeConfig) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: function () { return Promise.resolve(opts.runtimeConfig); },
        text: function () { return Promise.resolve(JSON.stringify(opts.runtimeConfig)); }
      });
    }
    return Promise.reject(new Error("offline"));
  };

  const locationStub = {
    hostname: opts.hostname || "127.0.0.1",
    search: opts.search || "",
    origin: "http://" + (opts.hostname || "127.0.0.1") + ":8088",
    href: "http://" + (opts.hostname || "127.0.0.1") + ":8088/" + (opts.search || ""),
    reload: function () { reloaded++; }
  };

  const sandbox = {
    console: console,
    Promise: Promise,
    URL: URL,
    URLSearchParams: URLSearchParams,
    AbortController: AbortController,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    fetch: fetchImpl,
    document: documentStub,
    location: locationStub,
    localStorage: storage,
    innerWidth: 1280,
    getComputedStyle: function () { return { getPropertyValue: function () { return ""; } }; },
    addEventListener: function () {},
    removeEventListener: function () {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const source = fs.readFileSync(AUTH_PATH, "utf8");
  vm.runInNewContext(source, sandbox, { filename: AUTH_PATH });
  return {
    sandbox: sandbox,
    window: sandbox.window,
    storage: storage,
    fetchCalls: fetchCalls,
    elements: elements,
    getReloaded: function () { return reloaded; }
  };
}

async function testAuthResolution() {
  // --- Pure resolver priority tests (explicit opts) ---
  const sc = makeAuthScenario({ search: "?api=http://1.2.3.4:6000/", storage: { zh_api_base: "http://stored:7777/" } });
  check("auth.js exposes resolveApiBase", typeof sc.window.__zhAuthResolveApiBase === "function");
  check("auth.js exposes getApiBase", typeof sc.window.__zhAuthGetApiBase === "function");
  check("auth.js exposes getAdminUrl", typeof sc.window.__zhAuthGetAdminUrl === "function");
  check("auth.js exposes getRuntimeConfig", typeof sc.window.__zhAuthGetRuntimeConfig === "function");
  check("auth.js exposes __zhAuthReady promise", !!(sc.window.__zhAuthReady && typeof sc.window.__zhAuthReady.then === "function"));

  const resolve = sc.window.__zhAuthResolveApiBase;
  if (typeof resolve === "function") {
    eq("resolve priority: URL over localStorage/runtime/default",
      resolve({ urlApi: "http://url-api:6100/", stored: "http://stored:6200", runtimeApiBase: "http://runtime:6300", hostname: "10.0.0.5" }),
      "http://url-api:6100");
    eq("resolve priority: localStorage over runtime/default",
      resolve({ urlApi: "", stored: "http://stored:6200/", runtimeApiBase: "http://runtime:6300", hostname: "10.0.0.5" }),
      "http://stored:6200");
    eq("resolve priority: runtime config over default",
      resolve({ urlApi: "", stored: "", runtimeApiBase: "http://runtime:6300/", hostname: "10.0.0.5" }),
      "http://runtime:6300");
    eq("resolve priority: default http://<hostname>:5300",
      resolve({ urlApi: "", stored: "", runtimeApiBase: "", hostname: "10.0.0.5" }),
      "http://10.0.0.5:5300");
    eq("resolve normalizes missing scheme",
      resolve({ urlApi: "127.0.0.1:5400/", stored: "", runtimeApiBase: "", hostname: "10.0.0.5" }),
      "http://127.0.0.1:5400");
    eq("resolve with no opts reads location ?api first",
      resolve({}),
      "http://1.2.3.4:6000");
  }

  // --- Init scenario A: no override -> fetch /runtime-config.json -> apiBase/adminUrl/wsPort applied ---
  const scRuntime = makeAuthScenario({
    hostname: "192.168.1.20",
    runtimeConfig: {
      apiBase: "http://192.168.1.20:15400/",
      adminUrl: "http://192.168.1.20:15400/admin/",
      wsPort: 15400
    }
  });
  eq("runtime init: default before fetch is host:5300", scRuntime.window.__zhAuthGetApiBase(), "http://192.168.1.20:5300");
  await sleep(70);
  eq("runtime init: apiBase applied from /runtime-config.json", scRuntime.window.__zhAuthGetApiBase(), "http://192.168.1.20:15400");
  eq("runtime init: adminUrl applied from /runtime-config.json", scRuntime.window.__zhAuthGetAdminUrl(), "http://192.168.1.20:15400/admin");
  eq("runtime init: wsPort applied from /runtime-config.json", scRuntime.window.__zhAuthGetRuntimeConfig().wsPort, 15400);
  eq("runtime init: requested /runtime-config.json", scRuntime.fetchCalls[0] && scRuntime.fetchCalls[0].url, "/runtime-config.json");
  eq("runtime init: no token -> overlay hint shows resolved backend",
    scRuntime.elements.get("zh-auth-api-hint") && scRuntime.elements.get("zh-auth-api-hint").textContent,
    "当前后端: http://192.168.1.20:15400");
  eq("runtime init: admin link href uses runtime adminUrl",
    scRuntime.elements.get("zh-auth-admin-link") && scRuntime.elements.get("zh-auth-admin-link").href,
    "http://192.168.1.20:15400/admin");

  // --- Init scenario B: URL ?api= override wins over delayed runtime config ---
  const scUrl = makeAuthScenario({
    hostname: "127.0.0.1",
    search: "?api=http://6.7.8.9:6001/",
    runtimeConfig: {
      apiBase: "http://runtime-should-not-win:9999",
      adminUrl: "http://6.7.8.9:6001/admin",
      wsPort: 6001
    }
  });
  eq("URL override: immediate apiBase", scUrl.window.__zhAuthGetApiBase(), "http://6.7.8.9:6001");
  await sleep(70);
  eq("URL override: persists after runtime-config resolves", scUrl.window.__zhAuthGetApiBase(), "http://6.7.8.9:6001");
  eq("URL override: runtime config still supplies adminUrl", scUrl.window.__zhAuthGetAdminUrl(), "http://6.7.8.9:6001/admin");
  eq("URL override: runtime config still supplies wsPort", scUrl.window.__zhAuthGetRuntimeConfig().wsPort, 6001);

  // --- Init scenario C: localStorage zh_api_base wins over runtime apiBase, fetch failure avoids crash ---
  const scStored = makeAuthScenario({
    hostname: "127.0.0.1",
    storage: { zh_api_base: "http://10.1.2.3:5555/" }
  });
  eq("localStorage override: immediate apiBase", scStored.window.__zhAuthGetApiBase(), "http://10.1.2.3:5555");
  await sleep(70);
  eq("localStorage override: persists when runtime fetch fails", scStored.window.__zhAuthGetApiBase(), "http://10.1.2.3:5555");
  eq("localStorage override: adminUrl falls back to override/admin", scStored.window.__zhAuthGetAdminUrl(), "http://10.1.2.3:5555/admin");
  eq("localStorage override: wsPort derived from override port", scStored.window.__zhAuthGetRuntimeConfig().wsPort, 5555);

  // --- Init scenario D: no override and runtime fetch fails -> default host:5300 ---
  const scOffline = makeAuthScenario({
    hostname: "10.9.8.7"
  });
  await sleep(70);
  eq("offline fallback: default apiBase host:5300", scOffline.window.__zhAuthGetApiBase(), "http://10.9.8.7:5300");
  eq("offline fallback: default adminUrl host:5300/admin", scOffline.window.__zhAuthGetAdminUrl(), "http://10.9.8.7:5300/admin");
  eq("offline fallback: default wsPort 5300", scOffline.window.__zhAuthGetRuntimeConfig().wsPort, 5300);

  // --- Init scenario E: runtime config with apiBase only -> adminUrl/wsPort derive from it ---
  const scRuntimeOnlyApi = makeAuthScenario({
    hostname: "127.0.0.1",
    runtimeConfig: { apiBase: "http://127.0.0.1:16666/" }
  });
  await sleep(70);
  eq("runtime apiBase only: apiBase applied", scRuntimeOnlyApi.window.__zhAuthGetApiBase(), "http://127.0.0.1:16666");
  eq("runtime apiBase only: adminUrl derives from apiBase", scRuntimeOnlyApi.window.__zhAuthGetAdminUrl(), "http://127.0.0.1:16666/admin");
  eq("runtime apiBase only: wsPort derives from apiBase port", scRuntimeOnlyApi.window.__zhAuthGetRuntimeConfig().wsPort, 16666);
}

async function main() {
  await testSyntax();
  await testHttpRangeAndRuntimeConfig();
  await testAuthResolution();
  console.log("----------------------------------------------");
  console.log("Web runtime checks: " + passed + " passed, " + failed + " failed");
  if (failed > 0) {
    console.error("FAILURES:\n - " + failures.join("\n - "));
    process.exitCode = 1;
  } else {
    console.log("ALL WEB RUNTIME CHECKS PASSED");
  }
}

main().catch((err) => {
  console.error("[FATAL] " + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
