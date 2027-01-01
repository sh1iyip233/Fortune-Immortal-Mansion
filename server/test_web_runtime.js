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
const HARNESS_PATH = path.join(WEB_DIR, "harness.js");
const INDEX_PATH = path.join(WEB_DIR, "index.html");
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
  for (const file of [SERVE_PATH, AUTH_PATH, HARNESS_PATH, __filename]) {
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

// =====================================================================
// Browser harness (web/harness.js) regression checks in a Node VM stub:
//   - mobile default safe texture policy (no RGB565 / scaleCanvas rewrite)
//   - WebGL texture hook error rollback + session fuse
//   - ?astc=0 extension masking + compressedTexImage2D diagnostics
//   - LobbyMapBgLoader auto-bundle load, per-tile retry, partial tolerance,
//     background backfill, empty-ground self-heal, ReleaseBg reset
//   - LobbyMapNewView culling guard + read-only diagnostics
// =====================================================================

function hCreateClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  function setTimeoutFn(fn, ms) {
    const t = { id: ++seq, at: now + (Number(ms) || 0), fn: fn, cleared: false };
    timers.set(t.id, t);
    return t.id;
  }
  function clearTimeoutFn(id) {
    const t = timers.get(id);
    if (t) { t.cleared = true; timers.delete(id); }
  }
  function advance(ms) {
    const target = now + ms;
    let guard = 0;
    while (guard++ < 10000) {
      let next = null;
      for (const t of timers.values()) {
        if (t.cleared) continue;
        if (t.at <= target && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
      }
      if (!next) break;
      timers.delete(next.id);
      now = Math.max(now, next.at);
      try { next.fn(); } catch (e) { /* harness background ticks are isolated */ }
    }
    now = target;
  }
  return { setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn, setInterval: function () { return 0; }, clearInterval: function () {}, advance: advance, now: function () { return now; } };
}

function hCreateMockGL(opts) {
  opts = opts || {};
  return {
    TEXTURE_2D: 3553, TEXTURE_CUBE_MAP: 34067, TEXTURE0: 33984,
    RGBA: 6408, RGB: 6407, UNSIGNED_BYTE: 5121, UNSIGNED_SHORT_5_6_5: 33635,
    _extensions: opts.astc === false ? { OES_vertex_array_object: {} } : {
      WEBGL_compressed_texture_astc: { COMPRESSED_RGBA_ASTC_6x6_KHR: 0x93B4 },
      OES_vertex_array_object: {}
    },
    _nextError: 0, _getErrorCalls: 0, _calls: [],
    _failRgb565: !!opts.failRgb565, _throwRgb565: !!opts.throwRgb565,
    _compressedErrorOnce: opts.compressedErrorOnce || 0,
    getExtension: function (name) { return this._extensions[name] || null; },
    getSupportedExtensions: function () { return Object.keys(this._extensions); },
    getError: function () {
      this._getErrorCalls++;
      const e = this._nextError || 0;
      this._nextError = 0;
      return e;
    },
    activeTexture: function () {}, bindTexture: function () {}, deleteTexture: function () {},
    texImage2D: function () {
      const args = Array.prototype.slice.call(arguments);
      this._calls.push({ method: "texImage2D", args: args });
      const is565 = args[2] === this.RGB || args[4] === this.UNSIGNED_SHORT_5_6_5;
      if (is565 && this._failRgb565) {
        if (this._throwRgb565) throw new Error("simulated rgb565 texImage2D throw");
        this._nextError = 0x0502;
      }
    },
    texSubImage2D: function () {
      this._calls.push({ method: "texSubImage2D", args: Array.prototype.slice.call(arguments) });
    },
    compressedTexImage2D: function () {
      this._calls.push({ method: "compressedTexImage2D", args: Array.prototype.slice.call(arguments) });
      if (this._compressedErrorOnce > 0) {
        this._compressedErrorOnce--;
        this._nextError = 0x0502;
      }
    }
  };
}

function hMakeEl(tag, gl) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    style: { setProperty: function () {}, removeProperty: function () {} },
    dataset: {}, children: [], classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } },
    className: "", id: "", textContent: "", innerHTML: "", value: "", src: "", currentSrc: "", href: "", title: "", disabled: false,
    clientWidth: 720, clientHeight: 1280, width: 720, height: 1280, complete: true, naturalWidth: 0, naturalHeight: 0, parentNode: null,
    addEventListener: function () {}, removeEventListener: function () {},
    appendChild: function (c) { this.children.push(c); if (c) c.parentNode = this; return c; },
    removeChild: function (c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); },
    insertBefore: function (c) { this.children.unshift(c); return c; },
    setAttribute: function () {}, getAttribute: function () { return null; }, removeAttribute: function () {},
    querySelector: function () { return null; }, querySelectorAll: function () { return []; },
    getBoundingClientRect: function () { return { left: 0, top: 0, width: 720, height: 1280, right: 720, bottom: 1280 }; },
    focus: function () {}, blur: function () {}, click: function () {}, remove: function () {}, contains: function () { return false; }, closest: function () { return null; }
  };
  if (String(tag).toLowerCase() === "canvas") {
    el.getContext = function (type) {
      if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") return gl;
      if (type === "2d") return { imageSmoothingEnabled: true, imageSmoothingQuality: "medium", clearRect: function () {}, fillRect: function () {}, drawImage: function () {} };
      return null;
    };
  }
  return el;
}

function hCreateEnv(opts) {
  opts = opts || {};
  const clock = hCreateClock();
  const gl = opts.gl || hCreateMockGL(opts.glOpts || {});
  const doc = {
    hidden: false, readyState: "complete", body: hMakeEl("body", gl), head: hMakeEl("head", gl), documentElement: hMakeEl("html", gl),
    getElementById: function () { return null; }, querySelector: function () { return null; }, querySelectorAll: function () { return []; },
    createElement: function (tag) { return hMakeEl(tag, gl); },
    addEventListener: function () {}, removeEventListener: function () {}, execCommand: function () { return false; }, fonts: { add: function () {} }
  };
  const storeMap = new Map();
  const storage = {
    getItem: function (k) { return storeMap.has(k) ? storeMap.get(k) : null; },
    setItem: function (k, v) { storeMap.set(String(k), String(v)); },
    removeItem: function (k) { storeMap.delete(k); }, clear: function () { storeMap.clear(); }
  };
  function FakeImage() {
    this.complete = true; this.naturalWidth = 512; this.naturalHeight = 440;
    this.width = 512; this.height = 440; this.src = ""; this.currentSrc = "";
  }
  FakeImage.prototype.setAttribute = function (k, v) { this[k] = v; };
  FakeImage.prototype.removeAttribute = function (k) { delete this[k]; };
  FakeImage.prototype.addEventListener = function () {};
  FakeImage.prototype.removeEventListener = function () {};
  const quietConsole = { log: function () {}, warn: function () {}, error: function () {}, info: function () {}, debug: function () {} };
  const sandbox = {
    console: opts.console || quietConsole,
    Promise: Promise, URL: URL, URLSearchParams: URLSearchParams, TextEncoder: TextEncoder, TextDecoder: TextDecoder, AbortController: AbortController,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    performance: { now: function () { return clock.now(); } },
    document: doc,
    location: {
      hostname: "127.0.0.1", search: opts.search || "",
      href: "http://127.0.0.1:8088/" + (opts.search || ""),
      origin: "http://127.0.0.1:8088", protocol: "http:", pathname: "/", replace: function () {}, reload: function () {}
    },
    localStorage: storage, sessionStorage: storage,
    navigator: {
      userAgent: opts.ua || "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      language: "zh", deviceMemory: opts.mem || 8, hardwareConcurrency: opts.cores || 8
    },
    innerWidth: 720, innerHeight: 1280, devicePixelRatio: opts.dpr || 2,
    matchMedia: function () { return { matches: false, addListener: function () {}, removeListener: function () {} }; },
    addEventListener: function () {}, removeEventListener: function () {},
    getComputedStyle: function () { return { getPropertyValue: function () { return ""; } }; },
    fetch: function () { return Promise.reject(new Error("offline")); },
    Image: FakeImage, Audio: function () { return hMakeEl("audio", gl); },
    WebSocket: function () { return { addEventListener: function () {}, close: function () {}, send: function () {} }; },
    XMLHttpRequest: function () { return { open: function () {}, send: function () {}, setRequestHeader: function () {}, addEventListener: function () {}, abort: function () {}, responseText: "", status: 0 }; },
    Element: { prototype: { getBoundingClientRect: function () {} } }, Document: { prototype: {} },
    HTMLElement: {}, HTMLMediaElement: {}, WebGLRenderingContext: {}, WebGL2RenderingContext: {},
    FontFace: function () { return { load: function () { return Promise.resolve(); } }; }, FileReader: function () {}, Blob: function () {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  URL.createObjectURL = function () { return "blob:x"; };
  URL.revokeObjectURL = function () {};
  const harnessSrc = fs.readFileSync(HARNESS_PATH, "utf8");
  vm.runInNewContext(harnessSrc, sandbox, { filename: "harness.js" });
  return { sandbox: sandbox, clock: clock, gl: gl, FakeImage: FakeImage };
}

function hSetupMapBgEnv() {
  const env = hCreateEnv({});
  const sandbox = env.sandbox;
  const moduleExports = {};
  sandbox.System = {
    register: function (id, deps, declare) {
      if (typeof declare === "function" && /LobbyMapBgLoader\.ts|LobbyMapNewView\.ts/.test(id)) {
        const exp = {};
        declare(function (name, val) { exp[name] = val; return val; }, {});
        moduleExports[id] = exp;
      }
    }
  };
  sandbox.wx.loadSubpackage({ name: "framework", success: function () {} });

  function MockL() {}
  MockL.mBasePath = "Images/NoPack/LobbyMap/";
  MockL.mBgNames = ["mapbg1"];
  MockL.mBgTileXs = [10, 20];
  MockL.mBgTileYs = [30, 40];
  MockL.mBgList = [];
  MockL.mCurLoadBgPath = "";
  MockL.mLoadingBgPath = "";
  MockL.mPendingLoadCallbacks = [];
  MockL.mBgLoadVersion = 0;
  MockL.mBgBudgetVersion = 0;
  Object.defineProperty(MockL, "BgPath", { get: function () { return this.mBasePath + "mapbg1"; } });
  Object.defineProperty(MockL, "IsBgDark", { get: function () { return false; } });
  MockL.GetBgSpriteFramePaths = function (bgPath) {
    const parts = String(bgPath || "").split("/");
    const name = parts[parts.length - 1];
    const out = [];
    for (let i = 0; i < this.mBgTileXs.length; i++) {
      for (let j = 0; j < this.mBgTileYs.length; j++) {
        out.push(bgPath + "/" + name + "_" + this.mBgTileXs[i] + "_" + this.mBgTileYs[j] + "/spriteFrame");
      }
    }
    return out;
  };
  MockL.prototype.IsAlive = function () { return !!(this.node && this.node.isValid !== false); };
  MockL.prototype.CreateBgItems = function (list, cb) {
    const names = {};
    for (let i = 0; i < (list || []).length; i++) names[list[i].name] = 1;
    this.node.children = this.node.children.filter(function (ch) { return names[ch.name]; });
    for (let j = 0; j < (list || []).length; j++) {
      const sf = list[j];
      if (!this.node.children.some(function (ch) { return ch.name === sf.name; })) {
        this.node.children.push({ name: sf.name, k_opacity: 255, isValid: true });
      }
    }
    if (typeof cb === "function") cb();
  };
  MockL.prototype.LoadBg = function (cb, isDark) {
    const self = this;
    if (MockL.mCurLoadBgPath == MockL.BgPath && MockL.mBgList.length > 0) {
      this.CreateBgItems(MockL.mBgList, cb, isDark);
    } else {
      MockL.PreLoadBg(function () {
        self.CreateBgItems(MockL.mBgList, cb, isDark);
      }, isDark);
    }
  };
  MockL.prototype.PreLoadBg = function (cb) { if (typeof cb === "function") cb(); };
  MockL.prototype.ReleaseBg = function () {
    MockL.mBgList.forEach(function (e) { if (e && e.decRef) e.decRef(); });
    MockL.mBgList = [];
  };
  MockL.PreDownloadNext = function (cb) { if (typeof cb === "function") cb(); };
  sandbox.System.register("chunks:///_virtual/LobbyMapBgLoader.ts", [], function (exportsFn) {
    exportsFn("LobbyMapBgLoader", MockL);
  });
  const L = moduleExports["chunks:///_virtual/LobbyMapBgLoader.ts"].LobbyMapBgLoader;

  function MockLMNV(opts) {
    opts = opts || {};
    this.keepOne = !!opts.keepOne;
    this.node = { isValid: true, activeInHierarchy: true };
    this.m_Node_bgSmall = {
      isValid: true, activeInHierarchy: true,
      children: [
        { name: "mapbg1_10_30", isValid: true, k_opacity: 255 },
        { name: "mapbg1_20_40", isValid: true, k_opacity: 255 }
      ]
    };
  }
  MockLMNV.prototype.CullingOutsideNode = function () {
    for (let i = 0; i < this.m_Node_bgSmall.children.length; i++) {
      this.m_Node_bgSmall.children[i].k_opacity = (this.keepOne && i === 0) ? 255 : 0;
    }
  };
  sandbox.System.register("chunks:///_virtual/LobbyMapNewView.ts", [], function (exportsFn) {
    exportsFn("LobbyMapNewView", MockLMNV);
  });
  const LMNV = moduleExports["chunks:///_virtual/LobbyMapNewView.ts"].LobbyMapNewView;
  return { env: env, sandbox: sandbox, L: L, LMNV: LMNV };
}

function hMakeMockCC(loadBehavior) {
  const state = { bundleLoaded: false, loadBundleCalls: 0, loadPaths: [], releaseCalls: [], attempts: {} };
  function makeSF(p) {
    const parts = p.split("/");
    return { name: parts[parts.length - 2], path: p, packable: true, refs: 0, addRef: function () { this.refs++; return this; }, decRef: function () { this.refs--; return this; } };
  }
  const bundle = {
    _config: { getInfoWithPath: function () { return null; } },
    load: function (p, type, cb) {
      state.loadPaths.push({ path: p, isArray: Array.isArray(p) });
      state.attempts[p] = (state.attempts[p] || 0) + 1;
      if (loadBehavior(p, state.attempts[p])) cb(null, makeSF(p));
      else cb(new Error("simulated tile load fail #" + state.attempts[p]), null);
    },
    release: function (p) { state.releaseCalls.push(p); }
  };
  const cc = {
    SpriteFrame: function SF() {},
    assetManager: {
      getBundle: function (name) { return name === "EffectBundle" && state.bundleLoaded ? bundle : null; },
      loadBundle: function (name, cb) { state.loadBundleCalls++; state.bundleLoaded = true; cb(null, bundle); },
      _files: { removed: [], remove: function (u) { this.removed.push(u); } },
      _parsed: { removed: [], remove: function (u) { this.removed.push(u); } }
    },
    find: function () { return null; },
    director: { getScene: function () { return null; } }
  };
  return { state: state, cc: cc, bundle: bundle };
}

function hMakeInst(L) {
  const MockCtor = L;
  const inst = new MockCtor();
  inst.node = {
    name: "bgSmall@", isValid: true, activeInHierarchy: true, children: [],
    getChildByName: function (n) { return this.children.find(function (c) { return c.name === n; }) || null; },
    addChild: function (c) { this.children.push(c); return c; }
  };
  inst.mCurIsDark = false;
  return inst;
}

function hSetupDownloaderEnv() {
  const env = hCreateEnv({});
  const sandbox = env.sandbox;
  const exportsMap = {};
  sandbox.System = {
    register: function (id, deps, declare) {
      if (id === "chunks:///_virtual/DownloaderUtils.ts" && typeof declare === "function") {
        const exp = {};
        declare(function (name, val) { exp[name] = val; return val; }, {});
        exportsMap[id] = exp;
      }
    }
  };
  sandbox.wx.loadSubpackage({ name: "framework", success: function () {} });
  // Mimic the real minified DownloaderUtils.Init: generic/404 errors never invoke the final callback.
  function MockDownloaderUtils() {}
  MockDownloaderUtils.Init = function () {
    const am = sandbox.cc.assetManager;
    const dl = am.downloader;
    dl.maxRetryCount = 0;
    const orig = dl.download;
    const clockSetTimeout = env.clock.setTimeout;
    dl.download = function (id, url, ext, options, cb) {
      orig.call(this, id, url, ext, options, function (err, data) {
        if (err) {
          if (String(err.message) === "404") return;
          clockSetTimeout(function () { dl.download(id, url, ext, options, cb); }, 1000);
          return;
        }
        if (typeof cb === "function") cb(null, data);
      });
    };
  };
  sandbox.System.register("chunks:///_virtual/DownloaderUtils.ts", [], function (exportsFn) {
    exportsFn("DownloaderUtils", MockDownloaderUtils);
  });
  const DU = exportsMap["chunks:///_virtual/DownloaderUtils.ts"].DownloaderUtils;
  const state = { baseCalls: 0, baseBehavior: null };
  const dl = {
    download: function (id, url, ext, options, cb) {
      state.baseCalls++;
      if (state.baseBehavior) state.baseBehavior(id, url, ext, options, cb, state.baseCalls);
    }
  };
  const cc = {
    assetManager: { downloader: dl, loadBundle: function () {}, getBundle: function () { return null; } },
    find: function () { return null; },
    director: { getScene: function () { return null; } }
  };
  sandbox.cc = cc;
  return { env: env, sandbox: sandbox, DU: DU, dl: dl, state: state };
}

function testHarnessFixes() {
  // 0) Static: BUILD_TAG bumped (>= opt21) in harness.js and index.html matches
  const harnessSrc = fs.readFileSync(HARNESS_PATH, "utf8");
  const indexSrc = fs.readFileSync(INDEX_PATH, "utf8");
  const buildTagMatch = /var BUILD_TAG = "(4\.6\.3\.0-opt(\d+))";/.exec(harnessSrc);
  const buildTag = buildTagMatch ? buildTagMatch[1] : "";
  const buildOpt = buildTagMatch ? Number(buildTagMatch[2]) : 0;
  check("harness.js BUILD_TAG is bumped (>= 4.6.3.0-opt21, got " + (buildTag || "none") + ")", !!buildTag && buildOpt >= 21);
  check("index.html loads harness.js?v=" + (buildTag || "<missing>"), !!buildTag && indexSrc.indexOf("harness.js?v=" + buildTag) >= 0);

  // 1) Mobile default safe policy + query overrides
  const mobileUA = "Mozilla/5.0 (Linux; Android 12; Pixel) AppleWebKit/537.36 Mobile Safari";
  let env = hCreateEnv({ search: "", ua: mobileUA, mem: 4, cores: 4 });
  const perfMobile = env.sandbox.__zhPerf;
  eq("mobile low tier auto", env.sandbox.__perfStats.tier, "low");
  check("mobile low default disables rgb565Opaque", perfMobile.rgb565Opaque === false, String(perfMobile.rgb565Opaque));
  eq("mobile low default mapScale 1", perfMobile.mapScale, 1);
  const mobileCanvas = env.sandbox.wx.createCanvas();
  const mobileGl = mobileCanvas.getContext("webgl");
  const mobileImg = new env.FakeImage();
  mobileImg.src = "https://172-zhxf-volcdn.bjxuejing.cn/x/08/08f9f90d-de92-46aa-9e41-1dfa44ca285e.df7c1.jpg";
  mobileGl.texImage2D(mobileGl.TEXTURE_2D, 0, mobileGl.RGBA, mobileGl.RGBA, mobileGl.UNSIGNED_BYTE, mobileImg);
  check("mobile default uploads original RGBA (no RGB565/scaleCanvas)",
    mobileGl._calls.length === 1 && mobileGl._calls[0].args[2] === mobileGl.RGBA && mobileGl._calls[0].args[5] === mobileImg &&
    env.sandbox.__perfStats.gpuTexOptimizedCount === 0 && env.sandbox.__perfStats.gpuTexRgb565Count === 0);

  env = hCreateEnv({ search: "", ua: "Mozilla/5.0 (Linux; Android 13) Mobile", mem: 8, cores: 8 });
  check("mobile mid default disables rgb565Opaque and mapScale=1", env.sandbox.__perfStats.tier === "mid" && env.sandbox.__zhPerf.rgb565Opaque === false && env.sandbox.__zhPerf.mapScale === 1);
  env = hCreateEnv({ search: "?quality=high&rgb565=1&texScale=0.5", ua: mobileUA, mem: 4, cores: 4 });
  check("explicit ?quality=high&rgb565=1&texScale=0.5 overrides mobile defaults", env.sandbox.__zhPerf.rgb565Opaque === true && env.sandbox.__zhPerf.mapScale === 0.5);
  env = hCreateEnv({ search: "?rgb565=0" });
  check("desktop ?rgb565=0 disables rgb565Opaque", env.sandbox.__zhPerf.rgb565Opaque === false);
  env = hCreateEnv({ search: "" });
  check("desktop high default keeps rgb565Opaque (backward compatible)", env.sandbox.__zhPerf.rgb565Opaque === true && env.sandbox.__zhPerf.mapScale === 1);

  // 2) WebGL hook rollback + fuse (GL error and thrown exception)
  env = hCreateEnv({ search: "?quality=high&rgb565=1&texScale=0.5", glOpts: { failRgb565: true } });
  const cFallback = env.sandbox.wx.createCanvas();
  const glFallback = cFallback.getContext("webgl");
  const imgFallback = new env.FakeImage();
  imgFallback.src = "https://cdn.test/x/a.jpg";
  glFallback.texImage2D(glFallback.TEXTURE_2D, 0, glFallback.RGBA, glFallback.RGBA, glFallback.UNSIGNED_BYTE, imgFallback);
  check("hook rollback: RGB565 attempt failed then RGBA original image rolled back",
    glFallback._calls.length === 2 &&
    glFallback._calls[0].args[4] === glFallback.UNSIGNED_SHORT_5_6_5 &&
    glFallback._calls[1].args[2] === glFallback.RGBA &&
    glFallback._calls[1].args[4] === glFallback.UNSIGNED_BYTE &&
    glFallback._calls[1].args[5] === imgFallback,
    JSON.stringify(glFallback._calls.map(function (c) { return Array.prototype.slice.call(c.args, 0, 5); })));
  check("hook rollback: fallback count 1 and fused", env.sandbox.__zhPerf.gpuTexFallbackCount === 1 && env.sandbox.__zhPerf.texHookFused === true &&
    env.sandbox.__perfStats.gpuTexRgb565Count === 0);
  const imgFallback2 = new env.FakeImage();
  imgFallback2.src = "https://cdn.test/x/b.jpg";
  glFallback.texImage2D(glFallback.TEXTURE_2D, 0, glFallback.RGBA, glFallback.RGBA, glFallback.UNSIGNED_BYTE, imgFallback2);
  check("hook fuse: subsequent texture uploads go native RGBA without further attempts",
    glFallback._calls.length === 3 && glFallback._calls[2].args[2] === glFallback.RGBA && glFallback._calls[2].args[5] === imgFallback2 &&
    env.sandbox.__zhPerf.gpuTexFallbackCount === 1);

  env = hCreateEnv({ search: "?quality=high&rgb565=1&texScale=0.5", glOpts: { failRgb565: true, throwRgb565: true } });
  const glThrow = env.sandbox.wx.createCanvas().getContext("webgl");
  const imgThrow = new env.FakeImage();
  imgThrow.src = "https://cdn.test/x/a.jpg";
  glThrow.texImage2D(glThrow.TEXTURE_2D, 0, glThrow.RGBA, glThrow.RGBA, glThrow.UNSIGNED_BYTE, imgThrow);
  check("hook exception path also rolls back original RGBA and fuses",
    glThrow._calls.length === 2 && glThrow._calls[1].args[2] === glThrow.RGBA && glThrow._calls[1].args[5] === imgThrow &&
    env.sandbox.__zhPerf.texHookFused === true && env.sandbox.__zhPerf.gpuTexFallbackCount === 1);

  // texSubImage2D path (preallocated RGBA texture -> optimize attempted -> failure rolls back)
  env = hCreateEnv({ search: "?quality=high&rgb565=1&texScale=0.5", glOpts: { failRgb565: true } });
  const glSubFail = env.sandbox.wx.createCanvas().getContext("webgl");
  const imgSubFail = new env.FakeImage();
  imgSubFail.src = "https://cdn.test/x/a.jpg";
  glSubFail.texImage2D(glSubFail.TEXTURE_2D, 0, glSubFail.RGBA, 512, 440, 0, glSubFail.RGBA, glSubFail.UNSIGNED_BYTE, null);
  glSubFail.texSubImage2D(glSubFail.TEXTURE_2D, 0, 0, 0, glSubFail.RGBA, glSubFail.UNSIGNED_BYTE, imgSubFail);
  check("texSubImage2D hook failure rolls back full RGBA image upload",
    glSubFail._calls.length === 3 &&
    glSubFail._calls[1].args[4] === glSubFail.UNSIGNED_SHORT_5_6_5 &&
    glSubFail._calls[2].method === "texImage2D" && glSubFail._calls[2].args[2] === glSubFail.RGBA && glSubFail._calls[2].args[5] === imgSubFail &&
    env.sandbox.__zhPerf.gpuTexFallbackCount === 1 && env.sandbox.__zhPerf.texHookFused === true);

  env = hCreateEnv({ search: "?quality=high&rgb565=1&texScale=0.5" });
  const glSubOk = env.sandbox.wx.createCanvas().getContext("webgl");
  const imgSubOk = new env.FakeImage();
  imgSubOk.src = "https://cdn.test/x/a.jpg";
  glSubOk.texImage2D(glSubOk.TEXTURE_2D, 0, glSubOk.RGBA, 512, 440, 0, glSubOk.RGBA, glSubOk.UNSIGNED_BYTE, null);
  glSubOk.texSubImage2D(glSubOk.TEXTURE_2D, 0, 0, 0, glSubOk.RGBA, glSubOk.UNSIGNED_BYTE, imgSubOk);
  check("texSubImage2D success still optimizes (RGB565 scaled canvas) when explicitly enabled",
    glSubOk._calls.length === 2 && glSubOk._calls[1].args[4] === glSubOk.UNSIGNED_SHORT_5_6_5 &&
    env.sandbox.__perfStats.gpuTexRgb565Count === 1 && env.sandbox.__perfStats.gpuTexFallbackCount === 0);

  // 3) ?astc=0 + compressedTexImage2D diagnostics
  env = hCreateEnv({ search: "?astc=0" });
  const glAstcOff = env.sandbox.wx.createCanvas().getContext("webgl");
  check("?astc=0 masks WEBGL_compressed_texture_astc via getExtension",
    glAstcOff.getExtension("WEBGL_compressed_texture_astc") === null &&
    glAstcOff.getSupportedExtensions().every(function (n) { return !/astc/i.test(n); }) &&
    env.sandbox.__zhPerf.astcSupported === false && env.sandbox.__perfStats.astcDisabledByQuery === true);
  env = hCreateEnv({ search: "" });
  const glAstcOn = env.sandbox.wx.createCanvas().getContext("webgl");
  check("default reports astcSupported=true when extension present",
    glAstcOn.getExtension("WEBGL_compressed_texture_astc") !== null && env.sandbox.__zhPerf.astcSupported === true && env.sandbox.__perfStats.astcDisabledByQuery === false);

  env = hCreateEnv({ search: "", glOpts: { compressedErrorOnce: 1 } });
  const glComp = env.sandbox.wx.createCanvas().getContext("webgl");
  glComp.compressedTexImage2D(glComp.TEXTURE_2D, 0, 0x93B4, 512, 440, 0, new Uint8Array(16));
  check("compressedTexImage2D error is monitored into astcErrorCount", env.sandbox.__perfStats.astcErrorCount === 1 && env.sandbox.__zhMapBgDebug.astcErrorCount === 1);
  const errBeforeBatch = glComp._getErrorCalls;
  for (let i = 0; i < 20; i++) glComp.compressedTexImage2D(glComp.TEXTURE_2D, 0, 0x93B4, 512, 512, 0, new Uint8Array(16));
  const errAfterPOT = glComp._getErrorCalls;
  glComp.compressedTexImage2D(glComp.TEXTURE_2D, 0, 0x93B4, 120, 440, 0, new Uint8Array(16));
  check("compressedTexImage2D monitoring stays bounded for repeated POT calls but watches new NPOT size",
    (errAfterPOT - errBeforeBatch) <= 34 && glComp._getErrorCalls > errAfterPOT && env.sandbox.__perfStats.astcCompressedCalls === 22,
    JSON.stringify({ delta: errAfterPOT - errBeforeBatch, afterNpot: glComp._getErrorCalls, calls: env.sandbox.__perfStats.astcCompressedCalls }));

  env = hCreateEnv({ search: "", glOpts: { compressedErrorOnce: 1 } });
  const glNonAstc = env.sandbox.wx.createCanvas().getContext("webgl");
  glNonAstc.compressedTexImage2D(glNonAstc.TEXTURE_2D, 0, 0x83F0, 64, 64, 0, new Uint8Array(16)); // S3TC/DXT1
  check("non-ASTC compressedTexImage2D error only increments compressedTexErrorCount (not astcErrorCount)",
    env.sandbox.__perfStats.compressedTexErrorCount === 1 && env.sandbox.__perfStats.astcErrorCount === 0 && env.sandbox.__zhMapBgDebug.astcErrorCount === 0,
    JSON.stringify({ c: env.sandbox.__perfStats.compressedTexErrorCount, a: env.sandbox.__perfStats.astcErrorCount }));

  // 3b) DownloaderUtils.Init infinite-retry wrapper must be replaced by bounded retries + final callback.
  let dlCtx = hSetupDownloaderEnv();
  const dlSandbox = dlCtx.sandbox, dlClock = dlCtx.env.clock, dlState = dlCtx.state;
  dlCtx.DU.Init();
  const dlWrapped = dlSandbox.cc.assetManager.downloader;
  let transientResult = null;
  dlState.baseCalls = 0;
  dlState.baseBehavior = function (id, url, ext, options, cb, calls) { if (calls === 1) cb(new Error("http 500")); else cb(null, { ok: true, url: url }); };
  dlWrapped.download("id-transient", "transient://tile", ".json", {}, function (err, data) { transientResult = { err: err, data: data }; });
  dlClock.advance(1000);
  check("DownloaderUtils bounded wrapper retries transient error and succeeds", !!transientResult && !transientResult.err && !!(transientResult.data && transientResult.data.ok) && dlState.baseCalls === 2,
    JSON.stringify({ res: !!transientResult, calls: dlState.baseCalls }));
  let permanentResult = null, permanentCbCalls = 0;
  dlState.baseCalls = 0;
  dlState.baseBehavior = function (id, url, ext, options, cb) { cb(new Error("http 500")); };
  dlWrapped.download("id-permanent", "permanent://tile", ".json", {}, function (err, data) { permanentCbCalls++; permanentResult = { err: err, data: data }; });
  dlClock.advance(5000);
  check("DownloaderUtils bounded wrapper stops after max retries and invokes final error callback", permanentCbCalls === 1 && !!permanentResult && !!permanentResult.err && dlState.baseCalls === 3,
    JSON.stringify({ cb: permanentCbCalls, calls: dlState.baseCalls, err: permanentResult && String(permanentResult.err && permanentResult.err.message) }));
  dlClock.advance(5000);
  check("DownloaderUtils bounded wrapper does not keep retrying forever", dlState.baseCalls === 3, String(dlState.baseCalls));
  let err404 = null;
  dlState.baseCalls = 0;
  dlState.baseBehavior = function (id, url, ext, options, cb) { cb(new Error("404")); };
  dlWrapped.download("id-404", "missing://asset", ".json", {}, function (err) { err404 = err; });
  dlClock.advance(3000);
  check("DownloaderUtils bounded wrapper reports 404 error to final callback instead of swallowing it", !!err404 && dlState.baseCalls === 3,
    JSON.stringify({ hasErr: !!err404, calls: dlState.baseCalls }));
  check("DownloaderUtils bounded wrapper tracks retries in __zhDownloadDebug", dlSandbox.__zhDownloadDebug && dlSandbox.__zhDownloadDebug.retries >= 5, JSON.stringify(dlSandbox.__zhDownloadDebug));

  // 4) LobbyMapBgLoader partial failure / retry / backfill / ReleaseBg
  let ctx = hSetupMapBgEnv();
  let L = ctx.L, sandbox = ctx.sandbox, mclock = ctx.env.clock;
  const paths = L.GetBgSpriteFramePaths(L.BgPath);
  const t1 = paths[1], t2 = paths[2];
  let allowT2 = false;
  const mock = hMakeMockCC(function (p, attemptNo) {
    if (p === t1) return attemptNo >= 3; // fail first 2 attempts, succeed on 3rd
    if (p === t2) return allowT2;        // fail initial load, succeed in backfill
    return true;
  });
  sandbox.cc = mock.cc;
  maybeAttachWindowCC(sandbox, mock.cc);
  const inst = hMakeInst(L);
  let cbFired = 0;
  inst.LoadBg(function () { cbFired++; }, false);
  mclock.advance(4000);
  check("LobbyMapBgLoader auto-loads EffectBundle when missing", mock.state.loadBundleCalls === 1);
  check("LobbyMapBgLoader loads per-tile (never batch array)", mock.state.loadPaths.length > 0 && mock.state.loadPaths.every(function (x) { return !x.isArray && typeof x.path === "string"; }));
  check("LobbyMapBgLoader keeps partial successes (3/4) and does not discard all tiles",
    L.mBgList.length === 3 && inst.node.children.length === 3 && sandbox.__zhMapBgDebug.tilesLoaded === 3 && sandbox.__zhMapBgDebug.tilesFailed === 1 && cbFired >= 1,
    JSON.stringify({ list: L.mBgList.length, children: inst.node.children.length, d: snapshotDiag(sandbox) }));
  check("LobbyMapBgLoader retries failed tiles with backoff (2 retries on transient tile + 3 on hard-fail tile)",
    sandbox.__zhMapBgDebug.retryCount === 5 && mock.state.attempts[t1] === 3 && mock.state.attempts[t2] === 4,
    JSON.stringify({ retry: sandbox.__zhMapBgDebug.retryCount, a1: mock.state.attempts[t1], a2: mock.state.attempts[t2] }));
  check("LobbyMapBgLoader cleans failed tile cache entries", mock.state.releaseCalls.filter(function (p) { return p === t2; }).length >= 1);

  allowT2 = true;
  mclock.advance(1600);
  check("LobbyMapBgLoader background backfill recovers missing tile and appends to live node",
    L.mBgList.length === 4 && inst.node.children.length === 4 &&
    inst.node.children.some(function (c) { return c.name === "mapbg1_20_30"; }) &&
    sandbox.__zhMapBgDebug.tilesLoaded === 4 && sandbox.__zhMapBgDebug.tilesFailed === 0 && sandbox.__zhMapBgDebug.backfillRounds >= 1,
    JSON.stringify({ list: L.mBgList.length, kids: inst.node.children.map(function (c) { return c.name; }), d: snapshotDiag(sandbox) }));

  inst.ReleaseBg();
  check("LobbyMapBgLoader.ReleaseBg clears list and resets mCurLoadBgPath/mLoadingBgPath",
    L.mBgList.length === 0 && L.mCurLoadBgPath === "" && L.mLoadingBgPath === "",
    JSON.stringify({ n: L.mBgList.length, cur: L.mCurLoadBgPath, loading: L.mLoadingBgPath }));

  // 5) Empty-ground self-heal
  ctx = hSetupMapBgEnv();
  L = ctx.L; sandbox = ctx.sandbox; mclock = ctx.env.clock;
  let failAll = true;
  const mock2 = hMakeMockCC(function () { return !failAll; });
  sandbox.cc = mock2.cc;
  maybeAttachWindowCC(sandbox, mock2.cc);
  const inst2 = hMakeInst(L);
  inst2.LoadBg(function () {}, false);
  mclock.advance(3400);
  check("all-tiles-failed first pass leaves ground empty", L.mBgList.length === 0 && inst2.node.children.length === 0);
  failAll = false;
  mclock.advance(2000);
  check("empty-ground self-heal retries LoadBg and restores all tiles",
    L.mBgList.length === 4 && inst2.node.children.length === 4 && sandbox.__zhMapBgDebug.tilesLoaded === 4 && sandbox.__zhMapBgDebug.selfHealRounds >= 1,
    JSON.stringify({ list: L.mBgList.length, kids: inst2.node.children.length, d: snapshotDiag(sandbox) }));

  // 5b) Per-tile load timeout: a hung bundle.load must not block the other tiles forever.
  ctx = hSetupMapBgEnv();
  L = ctx.L; sandbox = ctx.sandbox; mclock = ctx.env.clock;
  const hangPaths = L.GetBgSpriteFramePaths(L.BgPath);
  const hungPath = hangPaths[2];
  const mockHang = hMakeMockCC(function () { return true; });
  const origHangLoad = mockHang.bundle.load;
  mockHang.bundle._config.getInfoWithPath = function (p) {
    if (p && (p === hungPath || p === hungPath.replace(/\/spriteFrame$/, ""))) return { uuid: "hung-uuid-0001" };
    return null;
  };
  mockHang.bundle.load = function (p, type, cb) {
    if (p === hungPath) {
      mockHang.state.loadPaths.push({ path: p, isArray: false });
      mockHang.state.attempts[p] = (mockHang.state.attempts[p] || 0) + 1;
      return; // never invokes callback -> must be settled by the per-tile timeout
    }
    origHangLoad(p, type, cb);
  };
  sandbox.cc = mockHang.cc;
  maybeAttachWindowCC(sandbox, mockHang.cc);
  const instHang = hMakeInst(L);
  let hangCbFired = 0;
  instHang.LoadBg(function () { hangCbFired++; }, false);
  mclock.advance(6500);
  mclock.advance(30000);
  check("per-tile timeout settles hung tile and renders the remaining 3 tiles",
    L.mBgList.length === 3 && instHang.node.children.length === 3 && sandbox.__zhMapBgDebug.tilesLoaded === 3 && sandbox.__zhMapBgDebug.tilesFailed === 1 &&
    hangCbFired >= 1 && sandbox.__zhMapBgDebug.retryCount >= 3,
    JSON.stringify({ list: L.mBgList.length, kids: instHang.node.children.length, d: snapshotDiag(sandbox), attempts: mockHang.state.attempts[hungPath] }));

  // 5c) ReleaseBg flushes/clears pending PreLoadBg callbacks so callers never hang.
  ctx = hSetupMapBgEnv();
  L = ctx.L; sandbox = ctx.sandbox; mclock = ctx.env.clock;
  const mockPending = hMakeMockCC(function () { return true; });
  mockPending.bundle.load = function () { /* hang: keep pending */ };
  sandbox.cc = mockPending.cc;
  maybeAttachWindowCC(sandbox, mockPending.cc);
  const instPending = hMakeInst(L);
  let pendingCbFired = 0;
  instPending.LoadBg(function () { pendingCbFired++; }, false);
  check("PreLoadBg queues pending callback while load is in flight", L.mPendingLoadCallbacks.length === 1 && L.mLoadingBgPath === L.BgPath);
  instPending.ReleaseBg();
  check("ReleaseBg flushes/clears pending callbacks and resets loading state",
    pendingCbFired === 1 && L.mPendingLoadCallbacks.length === 0 && L.mLoadingBgPath === "" && L.mCurLoadBgPath === "",
    JSON.stringify({ fired: pendingCbFired, pending: L.mPendingLoadCallbacks.length, loading: L.mLoadingBgPath }));

  // 6) Culling guard
  const vAll = new ctx.LMNV();
  vAll.CullingOutsideNode();
  check("culling guard restores all-hidden ground tiles to opacity 255",
    vAll.m_Node_bgSmall.children.every(function (c) { return c.k_opacity === 255; }) && sandbox.__zhMapBgDebug.cullGuardHits === 1,
    JSON.stringify({ ops: vAll.m_Node_bgSmall.children.map(function (c) { return c.k_opacity; }), hits: sandbox.__zhMapBgDebug.cullGuardHits }));
  const vPart = new ctx.LMNV({ keepOne: true });
  vPart.CullingOutsideNode();
  check("culling guard does not interfere when at least one tile is visible",
    vPart.m_Node_bgSmall.children[0].k_opacity === 255 && vPart.m_Node_bgSmall.children[1].k_opacity === 0 && sandbox.__zhMapBgDebug.cullGuardHits === 1);

  // 7) Read-only diagnostics surface
  const requiredKeys = ["tilesTotal", "tilesLoaded", "tilesFailed", "retryCount", "gpuTexFallbackCount", "astcSupported", "astcErrorCount", "rgb565Opaque", "mapScale", "cullGuardHits"];
  const perEnv = hCreateEnv({ search: "" });
  check("__zhMapBgDebug exposes read-only diagnostics fields",
    requiredKeys.every(function (k) { const d = Object.getOwnPropertyDescriptor(perEnv.sandbox.__zhMapBgDebug, k); return !!d && typeof d.get === "function" && d.set === undefined; }));
  check("__zhPerf exposes the same diagnostics getters",
    requiredKeys.every(function (k) { const d = Object.getOwnPropertyDescriptor(perEnv.sandbox.__zhPerf, k); return !!d && typeof d.get === "function" && d.set === undefined; }));
  check("diagnostic getters read live state", perEnv.sandbox.__zhPerf.rgb565Opaque === true && perEnv.sandbox.__zhPerf.mapScale === 1 && perEnv.sandbox.__zhPerf.astcSupported === false);
}

function maybeAttachWindowCC(sandbox, cc) {
  sandbox.cc = cc;
  if (sandbox.window && sandbox.window !== sandbox) sandbox.window.cc = cc;
  else sandbox.window = sandbox;
}

function snapshotDiag(sandbox) {
  const d = sandbox.__zhMapBgDebug;
  return { total: d.tilesTotal, loaded: d.tilesLoaded, failed: d.tilesFailed, retry: d.retryCount, selfHeal: d.selfHealRounds, backfill: d.backfillRounds };
}

async function main() {
  await testSyntax();
  await testHttpRangeAndRuntimeConfig();
  await testAuthResolution();
  testHarnessFixes();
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
