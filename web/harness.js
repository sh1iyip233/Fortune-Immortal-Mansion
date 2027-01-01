/* Browser harness for the Cocos mini-game build: CommonJS define/require loader + wx shim.
 * Mobile-friendly memory & performance optimizations:
 * - Auto device quality tier (low/mid/high) with DPR cap, antialias control, FPS/idle pacing
 * - Lazy ZIP-backed ConfigManager store (keeps 4.8MB zip instead of 151MB unpacked strings)
 * - WebGL smart texture upload (RGB565 for opaque map/JPG textures + optional downscaling)
 * - Zero-leak remote asset loading (direct browser HTTP cache, no leaked Blob URLs)
 * - Throttled manifest preload with post-boot eviction of large JSON strings
 * - Visibility pause/resume, audio cleanup, cached input rects, LAN host rewriting
 */
(function () {
  "use strict";

  // ---------- module registry (WeChat mini-game define/require) ----------
  var registry = Object.create(null);
  var cache = Object.create(null);

  function norm(name) {
    return String(name).replace(/^\.\//, "").replace(/\/{2,}/g, "/").replace(/^\/+/, "");
  }
  function resolve(base, req) {
    req = String(req).replace(/\/{2,}/g, "/");
    if (req.charAt(0) === ".") {
      var dir = base.split("/");
      dir.pop();
      var parts = req.split("/");
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (p === "" || p === ".") continue;
        if (p === "..") { dir.pop(); continue; }
        dir.push(p);
      }
      return dir.join("/");
    }
    var pkg = base.split("/");
    if (pkg[0] === "subpackages" && pkg.length >= 3 && req.indexOf("subpackages/") !== 0) {
      return "subpackages/" + pkg[1] + "/" + req.replace(/^\/+/, "");
    }
    return req.replace(/^\/+/, "");
  }
  function lookup(name) {
    if (registry[name]) return registry[name];
    if (registry[name + ".js"]) return registry[name + ".js"];
    return null;
  }
  function requireModule(name) {
    name = norm(name);
    if (Object.prototype.hasOwnProperty.call(cache, name)) return cache[name];
    var factory = lookup(name);
    if (!factory) {
      window.__errs = window.__errs || [];
      window.__errs.push("not found: " + name);
      console.log("@@ module missing " + name);
      throw new Error("module not found: " + name);
    }
    var module = { exports: {} };
    cache[name] = module.exports;
    try {
      factory(function (localReq) {
        return requireModule(resolve(name, localReq));
      }, module, module.exports);
    } catch (err) {
      window.__errs = window.__errs || [];
      window.__errs.push(name + ": " + (err && (err.stack || err.message || err)));
      console.log("@@ module error " + name + ": " + (err && (err.message || err)));
      throw err;
    }
    cache[name] = module.exports;
    return module.exports;
  }

  window.define = function (name, factory) { registry[norm(name)] = factory; };
  window.require = function (name) { return requireModule(name); };
  window.__registry = registry;
  window.__cache = cache;

  // ---------- globals ----------
  window.GameGlobal = window;
  // Capture browser primitives before the engine adapter patches window.
  var nativeSetTimeout = window.setTimeout.bind(window);
  var nativeClearTimeout = window.clearTimeout.bind(window);
  var nativeSetInterval = window.setInterval.bind(window);
  var nativeClearInterval = window.clearInterval.bind(window);
  var nativeRaf = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : function (cb) { return nativeSetTimeout(function () { cb(nowMs()); }, 16); };
  var nativeCaf = window.cancelAnimationFrame
    ? window.cancelAnimationFrame.bind(window)
    : nativeClearTimeout;
  var nativeWindowAdd = window.addEventListener.bind(window);
  var nativePerf = window.performance;
  function nowMs() { return (nativePerf && nativePerf.now) ? nativePerf.now() : Date.now(); }

  // MessageChannel-based setImmediate (faster than clamped 4ms setTimeout(0)).
  var immSeq = 0;
  var immQueue = [];
  var immScheduled = false;
  var immChannel = (typeof MessageChannel === "function") ? new MessageChannel() : null;
  var immHandles = new Set();
  function rethrowAsync(e) { nativeSetTimeout(function () { throw e; }, 0); }
  function flushImmediates() {
    immScheduled = false;
    var q = immQueue;
    immQueue = [];
    for (var i = 0; i < q.length; i++) {
      var item = q[i];
      if (!immHandles.delete(item.id)) continue;
      try {
        if (item.args) item.fn.apply(null, item.args);
        else item.fn();
      } catch (e) { rethrowAsync(e); }
    }
  }
  if (immChannel) immChannel.port1.onmessage = flushImmediates;
  window.setImmediate = function (fn) {
    var id = ++immSeq;
    immHandles.add(id);
    var args = arguments.length > 1 ? Array.prototype.slice.call(arguments, 1) : null;
    immQueue.push({ id: id, fn: fn, args: args });
    if (!immScheduled) {
      immScheduled = true;
      if (immChannel) immChannel.port2.postMessage(0);
      else nativeSetTimeout(flushImmediates, 0);
    }
    return id;
  };
  window.clearImmediate = function (id) {
    immHandles.delete(id);
  };

  // Share one protobuf namespace object with the engine's module sandbox.
  window.pb = window.pb || {};

  // Capture native constructors before the engine adapter patches them.
  var nativeCreateElement = document.createElement.bind(document);
  var nativeDocument = document;
  var nativeBody = document.body;
  var nativeDocEl = document.documentElement;
  var nativeGetBCR = Element.prototype.getBoundingClientRect;
  var nativeGetById = document.getElementById.bind(document);
  var nativeQuerySelector = document.querySelector.bind(document);
  var nativeHiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
  function nativeDocHidden() {
    try { return nativeHiddenDesc && nativeHiddenDesc.get ? !!nativeHiddenDesc.get.call(nativeDocument) : !!nativeDocument.hidden; }
    catch (e) { return false; }
  }
  var nativeHead = document.head;
  var nativeDocAdd = document.addEventListener.bind(document);
  window.__nativeDocument = nativeDocument;
  var NativeImage = window.Image;
  var NativeAudio = window.Audio;
  var NativeWebAssembly = window.WebAssembly;
  var NativeWebSocket = window.WebSocket;
  var NativeXHR = window.XMLHttpRequest;
  var sharedTextDecoder = typeof TextDecoder === "function" ? new TextDecoder("utf-8") : null;
  var sharedTextEncoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
  function newCanvasElement() { return nativeCreateElement("canvas"); }

  // ---------- offline analytics / CDN host normalization ----------
  // The original client reports to Tencent/Umeng endpoints. They are useless in
  // an offline browser build and their CORS failures used to flood the console
  // (~20 errors per page load). Short-circuit them instead of hiding real errors.
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  var OFFLINE_HOST_RE = /(^|\.)(tuyoo\.com|umeng\.com|umengcloud\.com|datanexus\.qq\.com|bugly\.qq\.com|bugly\.qcloud\.com)$/i;
  var offlineNotified = Object.create(null);
  function hostOf(u) {
    try { return new URL(String(u), location.href).hostname; } catch (e) { return ""; }
  }
  function isOfflineHost(u) {
    var h = hostOf(u);
    return !!h && OFFLINE_HOST_RE.test(h);
  }
  function notifyOfflineHost(h) {
    if (offlineNotified[h]) return;
    offlineNotified[h] = 1;
    console.log("@@ offline analytics disabled: " + h);
  }
  if (nativeFetch) {
    window.fetch = function (input, init) {
      var u = typeof input === "string" ? input : (input && input.url) || "";
      if (isOfflineHost(u)) {
        notifyOfflineHost(hostOf(u));
        return Promise.resolve(new Response("", { status: 200, headers: { "Content-Type": "application/json" } }));
      }
      return nativeFetch(input, init);
    };
  }
  try {
    var nativeBeacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
    if (nativeBeacon) navigator.sendBeacon = function (u, data) {
      if (isOfflineHost(u)) { notifyOfflineHost(hostOf(u)); return true; }
      return nativeBeacon(u, data);
    };
  } catch (e) {}

  // The mini-game client rotates between volcdn/hwcdn every 19s. hwcdn is not
  // reachable from this browser (PNA/CORS ERR_FAILED), so always normalize it.
  function rewriteCdnHost(u) {
    return String(u).replace(/\/\/172-zhxf-hwcdn\.bjxuejing\.cn\//g, "//172-zhxf-volcdn.bjxuejing.cn/");
  }

  var loggedOnce = Object.create(null);
  function logOnce(key, msg) {
    if (loggedOnce[key]) return;
    loggedOnce[key] = 1;
    console.log(msg);
  }

  // Browsers expose localStorage as a getter-only property; make it writable for engine adapter.
  try {
    var realLS = window.localStorage;
    Object.defineProperty(window, "localStorage", {
      configurable: true, enumerable: true, writable: true, value: realLS
    });
  } catch (e) {}
  try {
    var realSS = window.sessionStorage;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true, enumerable: true, writable: true, value: realSS
    });
  } catch (e) {}

  // ---------- storage ----------
  var nativeLocalStorage = window.localStorage;
  var STORE_KEY = "__wx_storage_v2__";
  var LEGACY_STORE_KEY = "__wx_storage__";
  var QUALITY_STORAGE_KEY = "__zh_quality__";
  var STORE_MAX_BYTES = 4 * 1024 * 1024;
  var store = {};
  try {
    var saved = nativeLocalStorage.getItem(STORE_KEY);
    if (saved) {
      store = JSON.parse(saved) || {};
    } else {
      var legacy = nativeLocalStorage.getItem(LEGACY_STORE_KEY);
      if (legacy && legacy.length < 1024 * 1024) {
        try {
          var parsed = JSON.parse(legacy);
          if (parsed && typeof parsed === "object") {
            delete parsed[LEGACY_STORE_KEY];
            store = parsed;
          }
        } catch (e) { store = {}; }
      }
      try { nativeLocalStorage.removeItem(LEGACY_STORE_KEY); } catch (e) {}
      if (Object.keys(store).length) {
        try { nativeLocalStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) {}
      }
    }
  } catch (e) { store = {}; }

  var persistTimer = 0;
  function persistNow() {
    persistTimer = 0;
    try {
      var json = JSON.stringify(store);
      if (json.length > STORE_MAX_BYTES) {
        console.log("@@ storage skipped: value too large (" + json.length + " bytes)");
        return;
      }
      nativeLocalStorage.setItem(STORE_KEY, json);
    } catch (e) {}
  }
  function persist() {
    if (persistTimer) return;
    persistTimer = nativeSetTimeout(persistNow, 120);
  }
  function flushStorageNow() {
    if (persistTimer) { try { nativeClearTimeout(persistTimer); } catch (e) {} persistTimer = 0; }
    persistNow();
  }
  window.__zhFlushStorage = flushStorageNow;
  // Server switches and restartGame call location.reload immediately after
  // writing ServerIdKey / ReturnNewServerLogin; flush the 120ms debounce first.
  nativeWindowAdd("pagehide", flushStorageNow);
  nativeWindowAdd("beforeunload", flushStorageNow);

  // Older sessions stored Cocos cacheManager file lists pointing at
  // /usr/gamecaches/... . Those paths are not served by the web build and used
  // to produce a 404 per asset on every boot. Drop only engine cache keys.
  try {
    var staleCacheKeys = [];
    for (var sk in store) {
      if (/^cocos([\/_])/i.test(sk)) staleCacheKeys.push(sk);
    }
    if (staleCacheKeys.length) {
      for (var si = 0; si < staleCacheKeys.length; si++) delete store[staleCacheKeys[si]];
      persistNow();
      console.log("@@ cleared stale cocos asset cache keys: " + staleCacheKeys.length);
    }
  } catch (e) {}

  function cleanStaleCocosKeysIn(obj) {
    var cleaned = 0;
    try {
      var stale = [];
      for (var k in obj) {
        if (/^cocos([\/_])/i.test(k)) stale.push(k);
      }
      for (var i = 0; i < stale.length; i++) { delete obj[stale[i]]; cleaned++; }
    } catch (e) {}
    return cleaned;
  }

  // Called by auth.js before resolving __zhAuthReady: switch the wx storage
  // object to a per-account localStorage bucket and force the original
  // LoginPanel (server select) when requested or on an account's first visit.
  // Note: LocalStorageManager writes ServerIdKey with its "~" prefix, so the
  // effective wx storage key read by Start.GetServerKey() and LoginMgr is "~ServerIdKey".
  window.__zhInitUserStorage = function (userId, opts) {
    opts = opts || {};
    var uid = String(userId == null ? "" : userId).replace(/[^0-9A-Za-z_\-]/g, "");
    if (!uid) return null;
    // Persist any pending writes to the previous bucket before switching.
    if (persistTimer) { try { nativeClearTimeout(persistTimer); } catch (e) {} persistTimer = 0; persistNow(); }
    STORE_KEY = "__wx_storage_u_" + uid + "__";
    store = {};
    try {
      var raw = nativeLocalStorage.getItem(STORE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") store = parsed;
      }
    } catch (e) { store = {}; }
    cleanStaleCocosKeysIn(store);

    var hasServerKey = Object.prototype.hasOwnProperty.call(store, "~ServerIdKey") &&
      store["~ServerIdKey"] !== undefined && store["~ServerIdKey"] !== null && store["~ServerIdKey"] !== "";
    if (!hasServerKey && Object.prototype.hasOwnProperty.call(store, "ServerIdKey") &&
        store["ServerIdKey"] !== undefined && store["ServerIdKey"] !== null && store["ServerIdKey"] !== "") {
      hasServerKey = true;
    }
    if (!hasServerKey) {
      for (var k in store) {
        if (Object.prototype.hasOwnProperty.call(store, k) && /@~ServerIdKey$/.test(k) &&
            store[k] !== undefined && store[k] !== null && store[k] !== "") {
          hasServerKey = true;
          break;
        }
      }
    }
    if (opts.forceLoginPanel || !hasServerKey) {
      var isolated = [];
      for (var k2 in store) {
        if (Object.prototype.hasOwnProperty.call(store, k2) && /@~ServerIdKey$/.test(k2)) isolated.push(k2);
      }
      for (var j = 0; j < isolated.length; j++) delete store[isolated[j]];
      store["~ServerIdKey"] = "-1";
    }
    try { nativeLocalStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) {}
    return store;
  };

  // Preloaded text files (JSON), served synchronously to the engine.
  // Large entries (> 32KB) are evicted after startup to reclaim ~10-13MB of JS heap.
  var textCache = Object.create(null);
  var textCacheEvicted = false;
  var TEXT_EVICT_MIN_CHARS = 32768;

  // ---------- query & device quality tier ----------
  var DESIGN_W = 720;
  var DESIGN_H = 1280;
  var query = {};
  try {
    (location.search || "").replace(/^\?/, "").split("&").forEach(function (pair) {
      if (!pair) return;
      var eq = pair.indexOf("=");
      var k = decodeURIComponent(eq < 0 ? pair : pair.slice(0, eq));
      var v = eq < 0 ? "" : decodeURIComponent(pair.slice(eq + 1));
      query[k] = v;
    });
  } catch (e) { query = {}; }

  // ---------- global audio mute (installed before game.js creates any audio) ----------
  var MUTE_STORAGE_KEY = "__zh_muted__";
  var isGloballyMuted = false;
  var wxInnerAudioInstances = new Set();
  var trackedMediaElements = new Set();
  var trackedAudioContexts = new Set();
  var mediaVolumeDesc = null;
  var mediaMutedDesc = null;
  var origAudioNodeConnect = null;

  function applyMediaElementMute(el) {
    if (!el || !el.__zhMediaState) return;
    var st = el.__zhMediaState;
    var vol = isGloballyMuted ? 0 : st.volume;
    var mut = isGloballyMuted ? true : st.muted;
    try {
      if (mediaVolumeDesc && mediaVolumeDesc.set) mediaVolumeDesc.set.call(el, vol);
      else el.volume = vol;
    } catch (e) {}
    try {
      if (mediaMutedDesc && mediaMutedDesc.set) mediaMutedDesc.set.call(el, mut);
      else el.muted = mut;
    } catch (e) {}
  }

  function trackMediaElement(el) {
    if (!el || el.__zhMediaTracked) return el;
    try {
      if (typeof HTMLMediaElement === "undefined" || !(el instanceof HTMLMediaElement)) return el;
    } catch (e) { return el; }
    el.__zhMediaTracked = true;
    var st = { volume: 1, muted: false };
    try {
      var iv = mediaVolumeDesc && mediaVolumeDesc.get ? mediaVolumeDesc.get.call(el) : el.volume;
      if (isFinite(iv)) st.volume = Math.max(0, Math.min(1, Number(iv)));
    } catch (e) {}
    try {
      var im = mediaMutedDesc && mediaMutedDesc.get ? mediaMutedDesc.get.call(el) : el.muted;
      st.muted = !!im;
    } catch (e) {}
    el.__zhMediaState = st;
    try {
      Object.defineProperty(el, "volume", {
        configurable: true,
        enumerable: true,
        get: function () { return st.volume; },
        set: function (v) {
          st.volume = Math.max(0, Math.min(1, Number(v) || 0));
          applyMediaElementMute(el);
        }
      });
      Object.defineProperty(el, "muted", {
        configurable: true,
        enumerable: true,
        get: function () { return !!st.muted; },
        set: function (v) {
          st.muted = !!v;
          applyMediaElementMute(el);
        }
      });
    } catch (e) {}
    trackedMediaElements.add(el);
    applyMediaElementMute(el);
    return el;
  }

  function applyAudioMuteAll() {
    wxInnerAudioInstances.forEach(function (ctx) {
      try { if (typeof ctx._zhApplyMute === "function") ctx._zhApplyMute(); } catch (e) {}
    });
    trackedMediaElements.forEach(function (el) {
      try { applyMediaElementMute(el); } catch (e) {}
    });
    trackedAudioContexts.forEach(function (ctx) {
      try {
        if (ctx && ctx._zhMasterGain && ctx._zhMasterGain.gain) {
          ctx._zhMasterGain.gain.value = isGloballyMuted ? 0 : 1;
        }
      } catch (e) {}
    });
  }

  function installAudioMutePatches() {
    // 1) HTMLMediaElement.play + cache native volume/muted accessors.
    try {
      if (typeof HTMLMediaElement !== "undefined" && HTMLMediaElement.prototype) {
        var mp = HTMLMediaElement.prototype;
        mediaVolumeDesc = Object.getOwnPropertyDescriptor(mp, "volume") || null;
        mediaMutedDesc = Object.getOwnPropertyDescriptor(mp, "muted") || null;
        if (!mp.__zhMutePlayPatched && typeof mp.play === "function") {
          mp.__zhMutePlayPatched = true;
          var origPlay = mp.play;
          mp.play = function () {
            try {
              trackMediaElement(this);
              applyMediaElementMute(this);
            } catch (e) {}
            return origPlay.apply(this, arguments);
          };
        }
      }
    } catch (e) {}

    // 2) window.Audio constructor wrapper.
    try {
      var NativeAudioCtor = window.Audio;
      if (typeof NativeAudioCtor === "function" && !NativeAudioCtor.__zhMuteWrapped) {
        var WrappedAudio = function (src) {
          var el = arguments.length ? new NativeAudioCtor(src) : new NativeAudioCtor();
          trackMediaElement(el);
          return el;
        };
        WrappedAudio.prototype = NativeAudioCtor.prototype;
        WrappedAudio.__zhMuteWrapped = true;
        try { Object.setPrototypeOf(WrappedAudio, NativeAudioCtor); } catch (e) {}
        window.Audio = WrappedAudio;
      }
    } catch (e) {}

    // 3) document.createElement('audio'|'video').
    try {
      if (typeof Document !== "undefined" && Document.prototype &&
          typeof Document.prototype.createElement === "function" &&
          !Document.prototype.__zhMuteCreatePatched) {
        var origDCE = Document.prototype.createElement;
        Document.prototype.createElement = function (tag) {
          var el = origDCE.apply(this, arguments);
          try {
            var t = String(tag || "").toLowerCase();
            if (t === "audio" || t === "video") trackMediaElement(el);
          } catch (e) {}
          return el;
        };
        Document.prototype.__zhMuteCreatePatched = true;
      }
    } catch (e) {}

    // 4) Route all WebAudio destination connections through a master gain.
    try {
      if (typeof AudioNode !== "undefined" && AudioNode.prototype &&
          typeof AudioNode.prototype.connect === "function" &&
          !AudioNode.prototype.__zhMuteConnectPatched) {
        origAudioNodeConnect = AudioNode.prototype.connect;
        AudioNode.prototype.__zhMuteConnectPatched = true;
        AudioNode.prototype.connect = function (dest) {
          var args = Array.prototype.slice.call(arguments);
          try {
            if (dest && dest.context && dest.context._zhMasterGain && dest === dest.context.destination) {
              args[0] = dest.context._zhMasterGain;
            }
          } catch (e) {}
          return origAudioNodeConnect.apply(this, args);
        };
      }
    } catch (e) {}

    function wrapAudioContextCtor(name) {
      try {
        var Orig = window[name];
        if (typeof Orig !== "function" || Orig.__zhMuteWrapped) return;
        var Wrapped = function () {
          var ctx = Reflect.construct(Orig, Array.prototype.slice.call(arguments), Orig);
          try {
            if (ctx && typeof ctx.createGain === "function" && origAudioNodeConnect) {
              var master = ctx.createGain();
              if (master && master.gain) {
                master.gain.value = isGloballyMuted ? 0 : 1;
                try { origAudioNodeConnect.call(master, ctx.destination); } catch (e) {}
                ctx._zhMasterGain = master;
                trackedAudioContexts.add(ctx);
              }
            }
          } catch (e) {}
          return ctx;
        };
        Wrapped.prototype = Orig.prototype;
        try { Object.setPrototypeOf(Wrapped, Orig); } catch (e) {}
        Wrapped.__zhMuteWrapped = true;
        window[name] = Wrapped;
      } catch (e) {}
    }
    wrapAudioContextCtor("AudioContext");
    wrapAudioContextCtor("webkitAudioContext");
  }

  (function initGlobalMuteState() {
    try {
      var qMute = String(query.mute || "").toLowerCase();
      var qDebug = String(query.debug || "").toLowerCase();
      var stored = false;
      try { stored = nativeLocalStorage.getItem(MUTE_STORAGE_KEY) === "1"; } catch (e) {}
      if (qMute === "0" || qMute === "false") isGloballyMuted = false;
      else if (qMute === "1" || qMute === "true") isGloballyMuted = true;
      else isGloballyMuted = (qDebug === "1" || qDebug === "true") || stored;
    } catch (e) { isGloballyMuted = false; }
    installAudioMutePatches();
    applyAudioMuteAll();
  })();

  window.__zhIsMuted = function () { return !!isGloballyMuted; };
  window.__zhSetMuted = function (muted, opts) {
    isGloballyMuted = !!muted;
    if (!opts || opts.persist !== false) {
      try { nativeLocalStorage.setItem(MUTE_STORAGE_KEY, isGloballyMuted ? "1" : "0"); } catch (e) {}
    }
    applyAudioMuteAll();
    try { if (typeof window.__zhAuthSyncMute === "function") window.__zhAuthSyncMute(isGloballyMuted); } catch (e) {}
    return isGloballyMuted;
  };

  // Stable build tag lets mobile browsers cache JS subpackages + V8 bytecode across reloads.
  var BUILD_TAG = "4.6.3.0-opt21";

  var isMobileDevice = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(navigator.userAgent || "") ||
    !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  var deviceMemoryGB = Number(navigator.deviceMemory) || 0;
  var cpuCores = Number(navigator.hardwareConcurrency) || 0;

  var savedQuality = "";
  try { savedQuality = nativeLocalStorage.getItem(QUALITY_STORAGE_KEY) || ""; } catch (e) {}
  var requestedQuality = (query.quality || savedQuality || "auto").toLowerCase();
  var qualityTier = requestedQuality;
  if (qualityTier !== "low" && qualityTier !== "mid" && qualityTier !== "high") {
    if (isMobileDevice) {
      qualityTier = ((deviceMemoryGB > 0 && deviceMemoryGB <= 4) || (cpuCores > 0 && cpuCores <= 4)) ? "low" : "mid";
    } else {
      qualityTier = ((deviceMemoryGB > 0 && deviceMemoryGB <= 4) || (cpuCores > 0 && cpuCores <= 2)) ? "mid" : "high";
    }
  }

  var forceDisableAstc = String(query.astc || "").toLowerCase();
  forceDisableAstc = forceDisableAstc === "0" || forceDisableAstc === "false";

  var QUALITY_PROFILES = {
    low: {
      label: "流畅省内存",
      maxDPR: 1.0,
      fps: 30,
      idleFps: 18,
      antialias: false,
      mapScale: isMobileDevice ? 1.0 : 0.5,
      atlasScale: 0.5,
      atlasMinDim: 1024,
      rgb565Opaque: isMobileDevice ? false : true,
      releaseDelay: 2,
      maxConcurrency: 6,
      maxRequestsPerFrame: 8
    },
    mid: {
      label: "均衡",
      maxDPR: 1.25,
      fps: 45,
      idleFps: 24,
      antialias: false,
      mapScale: isMobileDevice ? 1.0 : 0.5,
      atlasScale: 0.75,
      atlasMinDim: 1400,
      rgb565Opaque: isMobileDevice ? false : true,
      releaseDelay: 3,
      maxConcurrency: 8,
      maxRequestsPerFrame: 16
    },
    high: {
      label: "高画质",
      maxDPR: 2.0,
      fps: 0,
      idleFps: 0,
      antialias: true,
      mapScale: 1.0,
      atlasScale: 1.0,
      atlasMinDim: 99999,
      rgb565Opaque: isMobileDevice ? false : true,
      releaseDelay: 5,
      maxConcurrency: 12,
      maxRequestsPerFrame: 32
    }
  };
  var profile = Object.assign({}, QUALITY_PROFILES[qualityTier]);
  if (query.aa === "0" || query.aa === "false") profile.antialias = false;
  else if (query.aa === "1" || query.aa === "true") profile.antialias = true;
  if (query.rgb565 === "0" || query.rgb565 === "false") profile.rgb565Opaque = false;
  else if (query.rgb565 === "1" || query.rgb565 === "true") profile.rgb565Opaque = true;
  if (query.texScale && !isNaN(parseFloat(query.texScale))) {
    var tsVal = Math.max(0.25, Math.min(1, parseFloat(query.texScale)));
    profile.mapScale = tsVal;
    profile.atlasScale = tsVal;
    profile.atlasMinDim = tsVal < 1 ? 512 : 99999;
  }

  var viewportMode = query.viewport || "portrait";
  var fullW = window.innerWidth || 414;
  var fullH = window.innerHeight || 896;
  var rawDPR = window.devicePixelRatio || 1;
  var maxDPR = profile.maxDPR;
  if (query.dpr === "raw") maxDPR = Infinity;
  else if (query.dpr && !isNaN(parseFloat(query.dpr))) maxDPR = Math.max(0.5, parseFloat(query.dpr));
  var DPR = Math.min(rawDPR, maxDPR);
  if (query.pixelRatio && !isNaN(parseFloat(query.pixelRatio))) DPR = parseFloat(query.pixelRatio);

  var perfStats = {
    tier: qualityTier,
    requestedQuality: requestedQuality,
    isMobile: isMobileDevice,
    deviceMemoryGB: deviceMemoryGB,
    cpuCores: cpuCores,
    dpr: DPR,
    antialias: profile.antialias,
    lazyZipActive: false,
    lazyZipEntries: 0,
    lazyZipInflates: 0,
    lazyZipBytes: 0,
    gpuTexCount: 0,
    gpuTexBytes: 0,
    gpuTexOrigBytes: 0,
    gpuTexOptimizedCount: 0,
    gpuTexRgb565Count: 0,
    gpuTexFallbackCount: 0,
    texHookFused: false,
    astcSupported: false,
    astcDisabledByQuery: forceDisableAstc,
    astcErrorCount: 0,
    compressedTexErrorCount: 0,
    astcCompressedCalls: 0,
    textCacheEvictedBytes: 0,
    curFps: 0
  };
  window.__perfProfile = profile;
  window.__perfStats = perfStats;

  // Read-only diagnostics for the lobby map background loader / texture hook / culling guard.
  var mapBgDebug = {
    tilesTotal: 0,
    tilesLoaded: 0,
    tilesFailed: 0,
    retryCount: 0,
    cullGuardHits: 0,
    selfHealRounds: 0,
    backfillRounds: 0,
    path: ""
  };
  function installDiagGetters(target) {
    Object.defineProperties(target, {
      tilesTotal: { enumerable: true, get: function () { return mapBgDebug.tilesTotal || 0; } },
      tilesLoaded: { enumerable: true, get: function () { return mapBgDebug.tilesLoaded || 0; } },
      tilesFailed: { enumerable: true, get: function () { return mapBgDebug.tilesFailed || 0; } },
      retryCount: { enumerable: true, get: function () { return mapBgDebug.retryCount || 0; } },
      gpuTexFallbackCount: { enumerable: true, get: function () { return perfStats.gpuTexFallbackCount || 0; } },
      astcSupported: { enumerable: true, get: function () { return !!perfStats.astcSupported; } },
      astcErrorCount: { enumerable: true, get: function () { return perfStats.astcErrorCount || 0; } },
      rgb565Opaque: { enumerable: true, get: function () { return !!profile.rgb565Opaque; } },
      mapScale: { enumerable: true, get: function () { return profile.mapScale; } },
      cullGuardHits: { enumerable: true, get: function () { return mapBgDebug.cullGuardHits || 0; } },
      selfHealRounds: { enumerable: true, get: function () { return mapBgDebug.selfHealRounds || 0; } },
      backfillRounds: { enumerable: true, get: function () { return mapBgDebug.backfillRounds || 0; } },
      texHookFused: { enumerable: true, get: function () { return !!perfStats.texHookFused; } },
      path: { enumerable: true, get: function () { return mapBgDebug.path || ""; } }
    });
  }
  window.__zhPerf = {};
  window.__zhMapBgDebug = {};
  installDiagGetters(window.__zhPerf);
  installDiagGetters(window.__zhMapBgDebug);

  // Downloader guard diagnostics + active token registry (shared by DownloaderUtils hook and LobbyMapBgLoader).
  var downloadDebug = { calls: 0, retries: 0, failures: 0, timeouts: 0, cancelled: 0 };
  window.__zhDownloadDebug = downloadDebug;
  var activeDownloadTokens = [];
  function cancelPendingDownloadsForUuid(uuid) {
    if (!uuid) return;
    var key = String(uuid).split("@")[0];
    if (!key) return;
    for (var i = activeDownloadTokens.length - 1; i >= 0; i--) {
      var tok = activeDownloadTokens[i];
      if (!tok) continue;
      if (String(tok.id || "").indexOf(key) >= 0 || String(tok.url || "").indexOf(key) >= 0) {
        try { if (typeof tok.cancel === "function") tok.cancel("cancelled by tile timeout"); } catch (e) {}
      }
    }
  }

  function computeViewport() {
    if (viewportMode === "full") return { w: fullW, h: fullH };
    var ratio = DESIGN_W / DESIGN_H;
    var w = fullW, h = fullH;
    if (w / h > ratio) w = Math.round(h * ratio);
    else h = Math.round(w / ratio);
    return { w: Math.max(1, w), h: Math.max(1, h) };
  }

  var vp = computeViewport();
  var W = vp.w;
  var H = vp.h;
  var sys = {
    platform: "devtools", model: isMobileDevice ? "MobileWeb" : "PC", system: isMobileDevice ? "Mobile" : "Windows 10", version: "10.0",
    SDKVersion: "3.0.0", language: "zh_CN",
    screenWidth: W, screenHeight: H, windowWidth: W, windowHeight: H,
    pixelRatio: DPR, devicePixelRatio: DPR, statusBarHeight: 0,
    safeArea: { left: 0, top: 0, right: W, bottom: H, width: W, height: H }
  };

  // ---------- WebGL smart texture & context optimization ----------
  // Opaque LobbyMap tile UUIDs (populated before LobbyMapBgLoader downloads them).
  var opaqueUuids = new Set();
  var scaleCanvas = null;
  var scaleCtx = null;
  var scaleResetTimer = 0;
  var texOptimizeFused = false;
  var texFallbackLogged = false;

  function drainGlErrors(gl) {
    try {
      if (!gl || typeof gl.getError !== "function") return;
      for (var i = 0; i < 8; i++) {
        if (!gl.getError()) break;
      }
    } catch (e) {}
  }

  function scheduleScaleCanvasReset() {
    if (scaleResetTimer) nativeClearTimeout(scaleResetTimer);
    scaleResetTimer = nativeSetTimeout(function () {
      scaleResetTimer = 0;
      if (scaleCanvas) {
        scaleCanvas.width = 1;
        scaleCanvas.height = 1;
      }
    }, 1500);
  }

  function isOpaqueImageUrl(url) {
    if (!url) return false;
    var s = String(url);
    if (/\.(?:jpg|jpeg)(?:[?#]|$)/i.test(s)) return true;
    if (opaqueUuids.size > 0) {
      // Cocos native URL format: .../<2hex>/<uuid>.<hash>.<ext>
      var m = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:@[^/.]+)?\./i.exec(s);
      if (m && opaqueUuids.has(m[1])) return true;
    }
    return false;
  }

  function bytesPerPixel(gl, fmt, type) {
    if (type === gl.UNSIGNED_SHORT_5_6_5 || type === gl.UNSIGNED_SHORT_4_4_4_4 || type === gl.UNSIGNED_SHORT_5_5_5_1) return 2;
    if (fmt === gl.ALPHA || fmt === gl.LUMINANCE) return 1;
    if (fmt === gl.LUMINANCE_ALPHA) return 2;
    if (fmt === gl.RGB) return 3;
    return 4;
  }

  function installWebGLTextureHook(gl) {
    if (!gl || gl.__zhTexHooked) return;
    gl.__zhTexHooked = true;

    var texMeta = new WeakMap();
    var activeUnit = 0;
    var boundTex2D = [];

    var origActiveTexture = gl.activeTexture.bind(gl);
    var origBindTexture = gl.bindTexture.bind(gl);
    var origDeleteTexture = gl.deleteTexture.bind(gl);
    var origTexImage2D = gl.texImage2D.bind(gl);
    var origTexSubImage2D = gl.texSubImage2D.bind(gl);
    var origGetExtension = typeof gl.getExtension === "function" ? gl.getExtension.bind(gl) : null;
    var origGetSupportedExtensions = typeof gl.getSupportedExtensions === "function" ? gl.getSupportedExtensions.bind(gl) : null;

    function isAstcExtName(name) {
      return /compressed_texture_astc/i.test(String(name || ""));
    }
    function isAstcInternalFormat(fmt) {
      return (fmt >= 0x93B0 && fmt <= 0x93BD) || (fmt >= 0x93D0 && fmt <= 0x93DD);
    }
    try {
      var rawAstcExt = null;
      if (origGetExtension) {
        rawAstcExt = origGetExtension("WEBGL_compressed_texture_astc") ||
          origGetExtension("WEBKIT_WEBGL_compressed_texture_astc") || null;
      }
      if (forceDisableAstc) {
        perfStats.astcSupported = false;
      } else if (rawAstcExt) {
        perfStats.astcSupported = true;
      }
    } catch (e) {}
    if (forceDisableAstc && origGetExtension) {
      gl.getExtension = function (name) {
        if (isAstcExtName(name)) return null;
        return origGetExtension(name);
      };
      if (origGetSupportedExtensions) {
        gl.getSupportedExtensions = function () {
          var list = origGetSupportedExtensions() || [];
          var out = [];
          for (var i = 0; i < list.length; i++) {
            if (!isAstcExtName(list[i])) out.push(list[i]);
          }
          return out;
        };
      }
    }
    if (typeof gl.compressedTexImage2D === "function") {
      var origCompressedTexImage2D = gl.compressedTexImage2D.bind(gl);
      var ctiCalls = 0;
      var ctiFmtSeen = Object.create(null);
      var ctiNpotSeen = Object.create(null);
      var ctiErrLogged = false;
      var isPotDim = function (n) { return n > 0 && (n & (n - 1)) === 0; };
      gl.compressedTexImage2D = function (target, level, internalformat, width, height, border, data) {
        ctiCalls++;
        perfStats.astcCompressedCalls = ctiCalls;
        var watch = ctiCalls <= 16;
        var fkey = String(internalformat);
        if (!ctiFmtSeen[fkey]) { ctiFmtSeen[fkey] = 1; watch = true; }
        if (!(isPotDim(width) && isPotDim(height))) {
          var nkey = width + "x" + height;
          if (!ctiNpotSeen[nkey]) { ctiNpotSeen[nkey] = 1; watch = true; }
        }
        if (!watch) return origCompressedTexImage2D.apply(gl, arguments);
        drainGlErrors(gl);
        var out;
        try {
          out = origCompressedTexImage2D.apply(gl, arguments);
          var err = typeof gl.getError === "function" ? gl.getError() : 0;
          if (err) {
            perfStats.compressedTexErrorCount = (perfStats.compressedTexErrorCount || 0) + 1;
            if (isAstcInternalFormat(Number(internalformat))) {
              perfStats.astcErrorCount = (perfStats.astcErrorCount || 0) + 1;
            }
            if (!ctiErrLogged) {
              ctiErrLogged = true;
              console.log("@@ compressedTexImage2D GL error " + err + " fmt=0x" + (Number(internalformat) || 0).toString(16) +
                " " + width + "x" + height + " level=" + level);
            }
          }
        } catch (e) {
          perfStats.compressedTexErrorCount = (perfStats.compressedTexErrorCount || 0) + 1;
          if (isAstcInternalFormat(Number(internalformat))) {
            perfStats.astcErrorCount = (perfStats.astcErrorCount || 0) + 1;
          }
          if (!ctiErrLogged) {
            ctiErrLogged = true;
            console.log("@@ compressedTexImage2D threw: " + ((e && e.message) || e));
          }
          throw e;
        }
        return out;
      };
    }

    function updateTexStats(tex, newBytes, origBytes, w, h) {
      if (!tex) return;
      var prev = texMeta.get(tex);
      if (prev) {
        perfStats.gpuTexBytes -= prev.bytes;
        perfStats.gpuTexOrigBytes -= prev.origBytes;
      } else {
        perfStats.gpuTexCount++;
      }
      var rec = { w: w, h: h, bytes: newBytes, origBytes: origBytes };
      texMeta.set(tex, rec);
      perfStats.gpuTexBytes += newBytes;
      perfStats.gpuTexOrigBytes += origBytes;
    }

    gl.activeTexture = function (unit) {
      activeUnit = (unit - gl.TEXTURE0) | 0;
      if (activeUnit < 0) activeUnit = 0;
      return origActiveTexture(unit);
    };
    gl.bindTexture = function (target, tex) {
      if (target === gl.TEXTURE_2D) boundTex2D[activeUnit] = tex || null;
      return origBindTexture(target, tex);
    };
    gl.deleteTexture = function (tex) {
      if (tex) {
        var prev = texMeta.get(tex);
        if (prev) {
          perfStats.gpuTexBytes = Math.max(0, perfStats.gpuTexBytes - prev.bytes);
          perfStats.gpuTexOrigBytes = Math.max(0, perfStats.gpuTexOrigBytes - prev.origBytes);
          perfStats.gpuTexCount = Math.max(0, perfStats.gpuTexCount - 1);
          texMeta.delete(tex);
        }
      }
      return origDeleteTexture(tex);
    };

    function noteTexFallbackFuse(reason) {
      texOptimizeFused = true;
      perfStats.texHookFused = true;
      perfStats.gpuTexFallbackCount = (perfStats.gpuTexFallbackCount || 0) + 1;
      if (!texFallbackLogged) {
        texFallbackLogged = true;
        console.log("@@ WebGL texture optimization fallback (fused): " + reason);
      }
    }

    function optimizeImageToTex(target, level, fmt, type, source, curTex, fromSub) {
      if (texOptimizeFused) return false;
      if (!source || source.complete === false) return false;
      var sw = source.naturalWidth || source.width || 0;
      var sh = source.naturalHeight || source.height || 0;
      if (!sw || !sh) return false;
      var opaque = isOpaqueImageUrl(source.currentSrc || source.src);
      var maxDim = sw > sh ? sw : sh;
      var scale = 1.0;
      if (opaque) {
        if (profile.mapScale < 1.0 && maxDim >= 256) scale = profile.mapScale;
      } else {
        if (profile.atlasScale < 1.0 && maxDim >= profile.atlasMinDim) scale = profile.atlasScale;
      }
      var useRgb565 = !!(profile.rgb565Opaque && opaque);
      if (scale >= 1.0 && !useRgb565) return false;

      var uploadSrc = source;
      var dw = sw, dh = sh;
      if (scale < 1.0) {
        dw = Math.max(1, Math.round(sw * scale));
        dh = Math.max(1, Math.round(sh * scale));
        try {
          if (!scaleCanvas) {
            scaleCanvas = newCanvasElement();
            scaleCtx = scaleCanvas.getContext("2d", { alpha: true });
          }
          if (!scaleCtx || typeof scaleCtx.drawImage !== "function") {
            noteTexFallbackFuse("2d scale canvas unavailable");
            return false;
          }
          if (scaleCanvas.width !== dw || scaleCanvas.height !== dh) {
            scaleCanvas.width = dw;
            scaleCanvas.height = dh;
          } else if (!opaque) {
            scaleCtx.clearRect(0, 0, dw, dh);
          }
          scaleCtx.imageSmoothingEnabled = true;
          if ("imageSmoothingQuality" in scaleCtx) scaleCtx.imageSmoothingQuality = "medium";
          scaleCtx.drawImage(source, 0, 0, dw, dh);
          uploadSrc = scaleCanvas;
          scheduleScaleCanvasReset();
        } catch (e) {
          noteTexFallbackFuse("scaleCanvas draw error: " + ((e && e.message) || e));
          return false;
        }
      }

      var targetFmt = useRgb565 ? gl.RGB : fmt;
      var targetType = useRgb565 ? gl.UNSIGNED_SHORT_5_6_5 : type;
      drainGlErrors(gl);
      var uploadErr = 0;
      var threw = false;
      try {
        origTexImage2D(target, level, targetFmt, targetFmt, targetType, uploadSrc);
        uploadErr = gl.getError();
      } catch (e) {
        threw = true;
        uploadErr = -1;
      }
      if (!threw && uploadErr === 0) {
        var bpp = useRgb565 ? 2 : bytesPerPixel(gl, fmt, type);
        updateTexStats(curTex, dw * dh * bpp, sw * sh * 4, sw, sh);
        perfStats.gpuTexOptimizedCount++;
        if (useRgb565) perfStats.gpuTexRgb565Count++;
        return true;
      }

      // Optimization upload failed: clear the GL error, roll back to the original RGBA image upload,
      // count the fallback and fuse the optimization for the rest of this session (never leave a black texture).
      drainGlErrors(gl);
      var rollbackOk = false;
      try {
        origTexImage2D(target, level, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        rollbackOk = (gl.getError() === 0);
      } catch (e2) {
        rollbackOk = false;
      }
      if (!rollbackOk) drainGlErrors(gl);
      if (rollbackOk) updateTexStats(curTex, sw * sh * 4, sw * sh * 4, sw, sh);
      noteTexFallbackFuse("upload error=" + uploadErr + (threw ? " (exception)" : "") + (fromSub ? " [texSubImage2D]" : ""));
      return rollbackOk;
    }

    gl.texImage2D = function () {
      var target = arguments[0];
      var level = arguments[1];
      var curTex = target === gl.TEXTURE_2D ? boundTex2D[activeUnit] : null;
      if (arguments.length === 6 && target === gl.TEXTURE_2D && level === 0 &&
          arguments[2] === gl.RGBA && arguments[4] === gl.UNSIGNED_BYTE &&
          arguments[5] instanceof NativeImage) {
        try {
          if (optimizeImageToTex(target, 0, gl.RGBA, gl.UNSIGNED_BYTE, arguments[5], curTex, false)) return;
        } catch (e) {}
      }
      var res = origTexImage2D.apply(gl, arguments);
      if (target === gl.TEXTURE_2D && level === 0 && curTex) {
        if (arguments.length >= 9) {
          var w = arguments[3] | 0, h = arguments[4] | 0;
          var b = w * h * bytesPerPixel(gl, arguments[6], arguments[7]);
          updateTexStats(curTex, b, b, w, h);
        } else if (arguments.length === 6 && arguments[5]) {
          var src = arguments[5];
          var sw = src.naturalWidth || src.width || 0;
          var sh = src.naturalHeight || src.height || 0;
          var sb = sw * sh * bytesPerPixel(gl, arguments[3], arguments[4]);
          updateTexStats(curTex, sb, sb, sw, sh);
        }
      }
      return res;
    };

    gl.texSubImage2D = function () {
      if (arguments.length === 7 &&
          arguments[0] === gl.TEXTURE_2D &&
          arguments[1] === 0 &&
          arguments[2] === 0 &&
          arguments[3] === 0 &&
          arguments[4] === gl.RGBA &&
          arguments[5] === gl.UNSIGNED_BYTE &&
          arguments[6] instanceof NativeImage) {
        var curTex = boundTex2D[activeUnit];
        var src = arguments[6];
        var meta = curTex ? texMeta.get(curTex) : null;
        var sw = src.naturalWidth || src.width || 0;
        var sh = src.naturalHeight || src.height || 0;
        // Only optimize full-texture uploads (never partial sub-region atlas writes).
        if (!meta || (meta.w === sw && meta.h === sh)) {
          try {
            if (optimizeImageToTex(arguments[0], 0, gl.RGBA, gl.UNSIGNED_BYTE, src, curTex, true)) return;
          } catch (e) {}
        }
      }
      return origTexSubImage2D.apply(gl, arguments);
    };
  }

  // ---------- main canvas ----------
  var mainCanvas = null;
  function applyCanvasMetrics() {
    if (!mainCanvas) return;
    mainCanvas.width = Math.floor(W * DPR);
    mainCanvas.height = Math.floor(H * DPR);
    mainCanvas.style.width = W + "px";
    mainCanvas.style.height = H + "px";
    try {
      nativeDocEl.style.setProperty("--game-css-width", W + "px");
      nativeDocEl.style.setProperty("--game-css-height", H + "px");
    } catch (e) {}
    invalidateCanvasRect();
  }
  function makeCanvas() {
    var c = newCanvasElement();
    c.style.position = "absolute";
    c.style.left = "50%";
    c.style.top = "50%";
    c.style.transform = "translate(-50%, -50%)";
    c.style.display = "block";
    c.style.background = "#000";

    // Intercept WebGL context creation to disable MSAA on low/mid mobile & hook texture uploads.
    var origGetContext = c.getContext.bind(c);
    c.getContext = function (type, attrs) {
      if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {
        var opts = attrs ? Object.assign({}, attrs) : {};
        if (!profile.antialias) opts.antialias = false;
        var gl = origGetContext(type, opts);
        if (gl) installWebGLTextureHook(gl);
        return gl;
      }
      return origGetContext(type, attrs);
    };
    c.addEventListener("webglcontextlost", function (e) {
      if (e && e.preventDefault) e.preventDefault();
      console.log("@@ webglcontextlost");
    }, false);
    c.addEventListener("webglcontextrestored", function () {
      console.log("@@ webglcontextrestored");
    }, false);

    nativeBody.appendChild(c);
    mainCanvas = c;
    applyCanvasMetrics();
    window.__mainCanvas = c;
    return c;
  }
  function getMainCanvas() {
    if (!mainCanvas) mainCanvas = makeCanvas();
    return mainCanvas;
  }

  // ---------- viewport resize ----------
  var resizeCbs = [];
  var resizeTimer = 0;
  function realViewportSize() {
    try {
      if (nativeDocEl && nativeDocEl.clientWidth) {
        return { w: nativeDocEl.clientWidth, h: nativeDocEl.clientHeight };
      }
    } catch (e) {}
    if (window.visualViewport) {
      return { w: Math.round(window.visualViewport.width), h: Math.round(window.visualViewport.height) };
    }
    return { w: window.innerWidth || fullW, h: window.innerHeight || fullH };
  }
  function refreshViewport() {
    var real = realViewportSize();
    if (!real || !real.w || !real.h) return;
    fullW = real.w;
    fullH = real.h;
    var next = computeViewport();
    var changed = next.w !== W || next.h !== H;
    W = next.w;
    H = next.h;
    sys.screenWidth = W;
    sys.screenHeight = H;
    sys.windowWidth = W;
    sys.windowHeight = H;
    sys.pixelRatio = DPR;
    sys.devicePixelRatio = DPR;
    sys.safeArea = { left: 0, top: 0, right: W, bottom: H, width: W, height: H };
    try { invalidateCanvasRect(); } catch (e) {}
    if (changed) {
      applyCanvasMetrics();
      for (var i = 0; i < resizeCbs.length; i++) {
        try { resizeCbs[i]({ windowWidth: W, windowHeight: H }); } catch (e) {}
      }
    }
  }
  nativeWindowAdd("resize", function () {
    try { invalidateCanvasRect(); } catch (e) {}
    if (resizeTimer) nativeClearTimeout(resizeTimer);
    resizeTimer = nativeSetTimeout(function () { refreshViewport(); try { invalidateCanvasRect(); } catch (e) {} }, 150);
  }, { passive: true });
  nativeWindowAdd("scroll", function () { try { invalidateCanvasRect(); } catch (e) {} }, true);

  // ---------- WXWebAssembly -> native WebAssembly ----------
  var WXWasm = {
    instantiate: function (path, imports) {
      if (path && (path instanceof ArrayBuffer || ArrayBuffer.isView(path))) {
        return NativeWebAssembly.instantiate(path, imports);
      }
      var url = String(path);
      if (url.indexOf(".br") >= 0) url = url.replace(/\.br$/, "");
      if (url.charAt(0) !== "/") url = "/" + url;
      return fetch(url).then(function (r) {
        if (!r.ok) throw new Error("wasm fetch failed " + url + " " + r.status);
        return r.arrayBuffer();
      }).then(function (buf) { return NativeWebAssembly.instantiate(buf, imports); });
    },
    compile: function (buf) { return NativeWebAssembly.compile(buf); },
    validate: function (buf) { return NativeWebAssembly.validate(buf); },
    Memory: NativeWebAssembly.Memory,
    Table: NativeWebAssembly.Table,
    Global: NativeWebAssembly.Global,
    Module: NativeWebAssembly.Module,
    Instance: NativeWebAssembly.Instance,
    RuntimeError: NativeWebAssembly.RuntimeError,
    CompileError: NativeWebAssembly.CompileError
  };
  window.WXWebAssembly = WXWasm;

  // ---------- Lazy ZIP Config Store ----------
  // Parses a standard ZIP32 central directory in ~2ms and keeps only the single
  // compressed Uint8Array (~4.8MB) instead of 830 unpacked UTF-16 JSON strings (~151MB).
  function createLazyZipMap(buf) {
    var u8 = buf instanceof Uint8Array ? buf
      : (ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        : new Uint8Array(buf));
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var eocd = -1;
    var minPos = Math.max(0, u8.length - 65558);
    for (var i = u8.length - 22; i >= minPos; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;

    var totalEntries = dv.getUint16(eocd + 10, true);
    var cdOffset = dv.getUint32(eocd + 16, true);
    if (totalEntries === 0xffff || cdOffset === 0xffffffff) return null; // ZIP64 fallback

    var entries = new Map();
    var overrides = new Map();
    var pos = cdOffset;
    for (var idx = 0; idx < totalEntries; idx++) {
      if (pos + 46 > u8.length || dv.getUint32(pos, true) !== 0x02014b50) return null;
      var method = dv.getUint16(pos + 10, true);
      var compSize = dv.getUint32(pos + 20, true);
      var uncompSize = dv.getUint32(pos + 24, true);
      var nameLen = dv.getUint16(pos + 28, true);
      var extraLen = dv.getUint16(pos + 30, true);
      var commentLen = dv.getUint16(pos + 32, true);
      var lhOff = dv.getUint32(pos + 42, true);
      var nameBytes = u8.subarray(pos + 46, pos + 46 + nameLen);
      var name = sharedTextDecoder ? sharedTextDecoder.decode(nameBytes) : String.fromCharCode.apply(null, nameBytes);
      pos += 46 + nameLen + extraLen + commentLen;
      if (name.charAt(name.length - 1) === "/") continue;
      if (method !== 0 && method !== 8) return null;
      entries.set(name, { method: method, compSize: compSize, uncompSize: uncompSize, lhOff: lhOff });
    }

    function decodeEntry(meta) {
      var lh = meta.lhOff;
      var lhNameLen = dv.getUint16(lh + 26, true);
      var lhExtraLen = dv.getUint16(lh + 28, true);
      var start = lh + 30 + lhNameLen + lhExtraLen;
      var slice = u8.subarray(start, start + meta.compSize);
      var raw = meta.method === 8 ? window.pako.inflateRaw(slice) : slice;
      perfStats.lazyZipInflates++;
      return sharedTextDecoder ? sharedTextDecoder.decode(raw) : String.fromCharCode.apply(null, raw);
    }

    perfStats.lazyZipActive = true;
    perfStats.lazyZipEntries = entries.size;
    perfStats.lazyZipBytes = u8.byteLength;

    var lazyMap = {
      get size() { return entries.size + overrides.size; },
      has: function (k) { return overrides.has(k) || entries.has(k); },
      get: function (k) {
        if (overrides.has(k)) return overrides.get(k);
        var meta = entries.get(k);
        if (!meta) return undefined;
        try { return decodeEntry(meta); } catch (e) {
          console.error("@@ lazyZip inflate fail " + k + ": " + e);
          return undefined;
        }
      },
      set: function (k, v) {
        entries.delete(k);
        overrides.set(k, v);
        return lazyMap;
      },
      delete: function (k) {
        var a = overrides.delete(k);
        var b = entries.delete(k);
        return a || b;
      },
      clear: function () { overrides.clear(); entries.clear(); },
      keys: function () {
        var all = [];
        overrides.forEach(function (_, k) { all.push(k); });
        entries.forEach(function (_, k) { all.push(k); });
        return all[Symbol.iterator]();
      },
      forEach: function (cb, thisArg) {
        overrides.forEach(function (v, k) { cb.call(thisArg, v, k, lazyMap); });
        entries.forEach(function (_, k) { cb.call(thisArg, lazyMap.get(k), k, lazyMap); });
      }
    };
    lazyMap[Symbol.iterator] = function () {
      var ks = Array.from(lazyMap.keys());
      var i = 0;
      return {
        next: function () {
          if (i >= ks.length) return { done: true, value: undefined };
          var k = ks[i++];
          return { done: false, value: [k, lazyMap.get(k)] };
        }
      };
    };
    return lazyMap;
  }

  // ---------- touch & idle activity tracking ----------
  var lastUserInputMs = nowMs();
  function markUserInput() {
    lastUserInputMs = nowMs();
  }

  var canvasRectCache = null;
  function canvasRect(c) {
    if (canvasRectCache && canvasRectCache.c === c) return canvasRectCache.r;
    var r;
    try { r = nativeGetBCR.call(c); } catch (e) { r = c.getBoundingClientRect(); }
    canvasRectCache = { c: c, r: r };
    return r;
  }
  function invalidateCanvasRect() { canvasRectCache = null; }
  var pointerDown = false;
  function bindTouch(type, cb) {
    var canvas = getMainCanvas();
    var reuseTouch = { identifier: 1, pageX: 0, pageY: 0, clientX: 0, clientY: 0 };
    var reuseSingleArr = [reuseTouch];
    var reuseEmptyArr = [];
    var reuseEvt = { touches: reuseEmptyArr, changedTouches: reuseSingleArr, timeStamp: 0 };

    nativeWindowAdd(type, function (e) {
      if (e.target !== canvas) return;
      if (type === "touchstart") { dismissStaleDisconnect(); }
      markUserInput();
      var r = canvasRect(canvas);
      var rl = r.left, rt = r.top;
      var list = e.touches || [];
      var clist = e.changedTouches || list;
      if (list.length <= 1 && clist.length === 1) {
        var c0 = clist[0];
        var qx = c0.clientX - rl, qy = c0.clientY - rt;
        reuseTouch.identifier = c0.identifier || 0;
        reuseTouch.pageX = qx; reuseTouch.pageY = qy;
        reuseTouch.clientX = qx; reuseTouch.clientY = qy;
        reuseEvt.touches = list.length === 1 ? reuseSingleArr : reuseEmptyArr;
        reuseEvt.changedTouches = reuseSingleArr;
        reuseEvt.timeStamp = e.timeStamp;
        cb(reuseEvt);
      } else {
        var touches = new Array(list.length);
        for (var i = 0; i < list.length; i++) {
          var t = list[i];
          var px = t.clientX - rl, py = t.clientY - rt;
          touches[i] = { identifier: t.identifier || i, pageX: px, pageY: py, clientX: px, clientY: py };
        }
        var changed = new Array(clist.length);
        for (var j = 0; j < clist.length; j++) {
          var c = clist[j];
          var cx = c.clientX - rl, cy = c.clientY - rt;
          changed[j] = { identifier: c.identifier || j, pageX: cx, pageY: cy, clientX: cx, clientY: cy };
        }
        cb({ touches: touches, changedTouches: changed, timeStamp: e.timeStamp });
      }
      if (e.cancelable) e.preventDefault();
    }, true);

    var mouse = type === "touchstart" ? "mousedown"
      : type === "touchmove" ? "mousemove"
      : type === "touchend" ? "mouseup"
      : type === "touchcancel" ? "mouseleave" : null;
    if (mouse) {
      nativeWindowAdd(mouse, function (e) {
        if (e.target !== canvas) return;
        if (mouse === "mousemove" && !pointerDown) return;
        if (mouse === "mouseleave" && !pointerDown) return;
        if (mouse === "mousedown") { dismissStaleDisconnect(); }
        markUserInput();
        if (mouse === "mousedown") pointerDown = true;
        if (mouse === "mouseup" || mouse === "mouseleave") pointerDown = false;
        var r = canvasRect(canvas);
        var mx = e.clientX - r.left, my = e.clientY - r.top;
        reuseTouch.identifier = 1;
        reuseTouch.pageX = mx; reuseTouch.pageY = my;
        reuseTouch.clientX = mx; reuseTouch.clientY = my;
        var active = (type === "touchstart" || type === "touchmove");
        reuseEvt.touches = active ? reuseSingleArr : reuseEmptyArr;
        reuseEvt.changedTouches = reuseSingleArr;
        reuseEvt.timeStamp = e.timeStamp;
        cb(reuseEvt);
        if (e.cancelable) e.preventDefault();
      }, true);
    }
  }

  function normalizeAssetUrl(p) {
    var s = rewriteCdnHost(p);
    // app-config.json is edited between client batches; do not let a 5-minute
    // browser cache keep the old subpackage list.
    if (/^app-config\.json$/i.test(s)) return s + "?v=" + BUILD_TAG;
    // Strip ?timestamp cache-buster on versioned config packs so mobile browsers cache the 4.8MB bin.
    if (/config[\d.]+\.bin\?\d+$/i.test(s)) {
      s = s.replace(/\?\d+$/, "");
    }
    return s;
  }
  function fsUrl(p) {
    var s = normalizeAssetUrl(p);
    if (/^(blob:|https?:|data:)/.test(s)) return s;
    return "/" + s.replace(/^\/+/, "");
  }
  function rewriteLocalHost(url) {
    var host = location.hostname;
    if (!host || host === "127.0.0.1" || host === "localhost") return url;
    return String(url).replace(/^(wss?|https?):\/\/(?:127\.0\.0\.1|localhost)(?=[/:]|$)/i, "$1://" + host);
  }

  // ---------- visibility & audio tracking ----------
  var showCbs = [];
  var hideCbs = [];
  var activeAudios = new Set();
  var pageHidden = nativeDocHidden();

  function onVisibilityChange() {
    var hidden = nativeDocHidden();
    if (hidden === pageHidden) return;
    pageHidden = hidden;
    if (hidden) {
      if (rafPumpHandle) {
        nativeCaf(rafPumpHandle);
        rafPumpHandle = 0;
      }
      activeAudios.forEach(function (a) { try { a.pause(); } catch (e) {} });
      try { if (window.cc && window.cc.game && window.cc.game.pause) window.cc.game.pause(); } catch (e) {}
      for (var i = 0; i < hideCbs.length; i++) {
        try { hideCbs[i]({}); } catch (e) {}
      }
    } else {
      markUserInput();
      rafNext = 0;
      try { if (window.cc && window.cc.game && window.cc.game.resume) window.cc.game.resume(); } catch (e) {}
      for (var j = 0; j < showCbs.length; j++) {
        try { showCbs[j]({}); } catch (e) {}
      }
      if (rafQueue.length && !rafPumpHandle) rafPumpHandle = nativeRaf(rafPump);
    }
  }
  nativeDocAdd("visibilitychange", onVisibilityChange, false);

  // ---------- post-subpackage runtime optimizations ----------
  var cacheMgrPatched = false;
  // The guide's full-screen BlockInputEvents was enabled a frame before the
  // 0.7s watchdog could neutralize it, so the very first tap after entering the
  // lobby could still be eaten. Patch the component prototype so any guide
  // blocker disables itself immediately when enabled: visuals stay, input never
  // gets intercepted (R2b P1).
  function patchGuideBlockInput() {
    try {
      var cc = window.cc;
      if (!cc) return;
      var BE = cc.BlockInputEvents ||
        (cc.js && cc.js.getClassByName && cc.js.getClassByName("cc.BlockInputEvents"));
      if (!BE || !BE.prototype || BE.prototype.__zhGuidePatched) return;
      BE.prototype.__zhGuidePatched = true;
      var orig = BE.prototype.onEnable;
      BE.prototype.onEnable = function () {
        if (orig) { try { orig.apply(this, arguments); } catch (e) {} }
        try {
          var n = this.node;
          if (n && (n.name === "Finger@" || n.name === "GuideBlockInputLayer" ||
            n.name === "BlockEvent@" || n.name === "LobbyBlockInput")) {
            var self = this;
            nativeSetTimeout(function () {
              try { if (self && self.isValid !== false && self.enabled) self.enabled = false; } catch (e) {}
            }, 0);
          }
        } catch (e) {}
      };
      console.log("@@ patched cc.BlockInputEvents for guide (visual only)");
    } catch (e) {
      console.log("@@ guide block patch failed: " + ((e && e.message) || e));
    }
  }

  function patchCocosRuntime() {
    if (cacheMgrPatched) return;
    var cc = window.cc;
    if (!cc || !cc.assetManager) return;
    cacheMgrPatched = true;
    try {
      var cm = cc.assetManager.cacheManager;
      if (cm) {
        cm.cacheEnabled = false;
        cm.autoClear = false;
        var noop = function () {};
        cm.cacheFile = noop;
        cm._cache = noop;
        cm._write = noop;
        cm.writeCacheFile = noop;
        if (cm.cacheQueue) cm.cacheQueue = {};
        try {
          if (cm.tempFiles && cm.tempFiles.clear) cm.tempFiles.clear();
          if (cm.cachedFiles && cm.cachedFiles.clear) cm.cachedFiles.clear();
        } catch (e) {}
      }
      // During initial boot, keep fast concurrency; tighten once lobby is live.
      var dl = cc.assetManager.downloader;
      if (dl && bootCleanupDone) {
        dl.maxConcurrency = profile.maxConcurrency;
        dl.maxRequestsPerFrame = profile.maxRequestsPerFrame;
      }
      // Trim tempFiles cache periodically so URL strings don't accumulate in long sessions.
      nativeSetInterval(function () {
        if (pageHidden) return;
        try {
          if (cm && cm.tempFiles && cm.tempFiles.count > 200) cm.tempFiles.clear();
        } catch (e) {}
      }, 30000);
    } catch (e) {}
  }

  function installLocalRegenerator() {
    if (window.regeneratorRuntime) return;
    try {
      var mod = requireModule("@babel/runtime/helpers/regeneratorRuntime.js");
      var rt = typeof mod === "function" ? mod() : (mod && typeof mod.default === "function" ? mod.default() : mod);
      if (rt && typeof rt.mark === "function") {
        window.regeneratorRuntime = rt;
        return;
      }
    } catch (e) {}
    // Fallback to remote polyfill only if local helper is somehow absent.
    if (window.__regenFallbackLoaded) return;
    window.__regenFallbackLoaded = true;
    var el = nativeCreateElement("script");
    el.src = "https://172-zhxf-volcdn.bjxuejing.cn/172-zhxf/app/web_shell/Release/officialtaptap/web-mobile/src/polyfills.bundle.5adbf.js";
    el.onerror = function () { console.log("@@ regenerator polyfill unavailable"); };
    nativeHead.appendChild(el);
  }

  // ---------- main-thread stall guard & GameNet heartbeat/reconnect hardening ----------
  var gameNetGuard = {
    prototypePatched: false,
    GameNetClass: null,
    lastStallAt: 0,
    lastStallDurationMs: 0,
    lastStallUntil: 0,
    instances: [],
    _pending: false
  };
  function rememberGameNetInstance(inst) {
    if (!inst) return;
    if (gameNetGuard.instances.indexOf(inst) < 0) gameNetGuard.instances.push(inst);
    if (gameNetGuard.instances.length > 8) gameNetGuard.instances.splice(0, gameNetGuard.instances.length - 8);
  }
  function refreshGameNetHeartbeat(now) {
    var t = now || Date.now();
    try {
      if (gameNetGuard.GameNetClass && gameNetGuard.GameNetClass.Instance) {
        rememberGameNetInstance(gameNetGuard.GameNetClass.Instance);
      }
    } catch (e) {}
    for (var i = 0; i < gameNetGuard.instances.length; i++) {
      var inst = gameNetGuard.instances[i];
      if (!inst) continue;
      inst.mLastCmdTs = t;
      inst.__zhLastPingAt = t;
      inst.__zhStallGraceUntil = t + 15000;
      inst.HeartTimeOutTs = Math.max(Number(inst.HeartTimeOutTs) || 10000, 25000);
    }
  }
  function installGameNetPatches(GN) {
    if (!GN || !GN.prototype || GN.prototype.__zhHeartbeatPatched) return false;
    var proto = GN.prototype;
    gameNetGuard.GameNetClass = GN;
    gameNetGuard.prototypePatched = true;
    var origOnOnline = proto.OnSocketOnline;
    var origOnReceive = proto.OnReceiveMessageHandler;
    var origPingClick = proto.PingClick;
    var origReConnectAsync = proto.ReConnectAsync;
    var origOnClose = proto.OnCloseHandler;
    if (typeof origPingClick === "function") {
      proto.PingClick = function () {
        var now = Date.now();
        rememberGameNetInstance(this);
        var prevPing = Number(this.__zhLastPingAt) || 0;
        var stallGap = prevPing > 0 ? (now - prevPing) : 0;
        this.__zhLastPingAt = now;
        var inStallGrace = now < (gameNetGuard.lastStallUntil || 0) || now < (this.__zhStallGraceUntil || 0);
        // PingClick normally fires every HeartTimeTick (5s); a >8s gap indicates main-thread blocking.
        if (stallGap > 8000 || inStallGrace) {
          this.mLastCmdTs = now;
          this.__zhStallGraceUntil = now + 15000;
          try {
            if (typeof this.checkConnectEnv === "function" && this.checkConnectEnv() &&
                typeof this.SendPingMsg === "function") {
              this.SendPingMsg();
            }
          } catch (e) {}
          return;
        }
        var realTimeout = Number(this.HeartTimeOutTs) || 10000;
        try {
          this.HeartTimeOutTs = Math.max(realTimeout, 25000);
          return origPingClick.apply(this, arguments);
        } finally {
          this.HeartTimeOutTs = realTimeout;
        }
      };
    }
    if (typeof origOnOnline === "function") {
      proto.OnSocketOnline = function () {
        rememberGameNetInstance(this);
        var now = Date.now();
        this.__zhLastPingAt = now;
        this.mLastCmdTs = now;
        this.HeartTimeOutTs = Math.max(Number(this.HeartTimeOutTs) || 10000, 25000);
        return origOnOnline.apply(this, arguments);
      };
    }
    if (typeof origOnReceive === "function") {
      proto.OnReceiveMessageHandler = function () {
        rememberGameNetInstance(this);
        this.__zhLastRecvAt = Date.now();
        return origOnReceive.apply(this, arguments);
      };
    }
    if (typeof origReConnectAsync === "function") {
      proto.ReConnectAsync = function (quiet) {
        rememberGameNetInstance(this);
        var now = Date.now();
        var isQuiet = !!quiet || !!this.__zhQuietDisconnect;
        var recentlyStalled = now < (gameNetGuard.lastStallUntil || 0) || now < (this.__zhStallGraceUntil || 0);
        var connected = false;
        try { connected = !!(this.CheckConnect && this.CheckConnect()); } catch (e) {}
        if (isQuiet && connected && recentlyStalled) {
          this.mLastCmdTs = now;
          this.__zhLastPingAt = now;
          this.__zhStallGraceUntil = now + 15000;
          try { if (typeof this.SendPingMsg === "function") this.SendPingMsg(); } catch (e) {}
          console.log("@@ suppressed heartbeat reconnect during stall grace window");
          return;
        }
        if (Number(this.m_MaxReconnectTimes) < 5) this.m_MaxReconnectTimes = 5;
        if (isQuiet && quiet === undefined) return origReConnectAsync.call(this, true);
        return origReConnectAsync.apply(this, arguments);
      };
    }
    if (typeof origOnClose === "function") {
      proto.OnCloseHandler = function () {
        rememberGameNetInstance(this);
        this.__zhQuietDisconnect = true;
        try {
          return origOnClose.apply(this, arguments);
        } finally {
          this.__zhQuietDisconnect = false;
        }
      };
    }
    proto.__zhHeartbeatPatched = true;
    console.log("@@ patched GameNet heartbeat grace window & silent reconnect");
    return true;
  }
  function patchGameNetHeartbeat() {
    try {
      if (gameNetGuard.GameNetClass && gameNetGuard.GameNetClass.Instance) {
        rememberGameNetInstance(gameNetGuard.GameNetClass.Instance);
      }
    } catch (e) {}
    if (gameNetGuard.prototypePatched || !window.__zhMainGameReady) return;
    if (typeof System === "undefined" || !System || typeof System.import !== "function") return;
    if (gameNetGuard._pending) return;
    gameNetGuard._pending = true;
    try {
      System.import("chunks:///_virtual/GameNet.ts").then(function (gm) {
        gameNetGuard._pending = false;
        var GN = gm && (gm.GameNet || gm.default);
        if (GN) installGameNetPatches(GN);
      }).catch(function () {
        gameNetGuard._pending = false;
      });
    } catch (e) { gameNetGuard._pending = false; }
  }
  var stallWatchLast = Date.now();
  function stallWatchTick() {
    var now = Date.now();
    var dt = now - stallWatchLast;
    stallWatchLast = now;
    if (!pageHidden && dt >= 4000) {
      gameNetGuard.lastStallAt = now;
      gameNetGuard.lastStallDurationMs = dt;
      gameNetGuard.lastStallUntil = now + 15000;
      window.__zhLastStallAt = now;
      window.__zhLastStallUntil = gameNetGuard.lastStallUntil;
      refreshGameNetHeartbeat(now);
      console.log("@@ main-thread stall " + Math.round(dt) + "ms detected; extending heartbeat grace");
    }
    nativeSetTimeout(stallWatchTick, 500);
  }
  nativeSetTimeout(stallWatchTick, 500);
  window.__zhNetGuard = {
    state: gameNetGuard,
    refresh: refreshGameNetHeartbeat,
    install: installGameNetPatches,
    simulateStall: function (ms) {
      var now = Date.now();
      gameNetGuard.lastStallAt = now;
      gameNetGuard.lastStallDurationMs = Math.max(0, Number(ms) || 10000);
      gameNetGuard.lastStallUntil = now + 15000;
      window.__zhLastStallAt = now;
      window.__zhLastStallUntil = gameNetGuard.lastStallUntil;
      refreshGameNetHeartbeat(now);
      return { lastStallAt: now, lastStallUntil: gameNetGuard.lastStallUntil, instances: gameNetGuard.instances.length };
    }
  };

  // Bounded wrapper installed after DownloaderUtils.Init(). The original DownloaderUtils wrapper
  // retries generic/404 download errors forever without invoking the final callback (h), which
  // hangs assetManager.loadAny and prevents our per-tile retry/partial rendering from running.
  function installBoundedDownloader(dl, baseDownload) {
    if (!dl || typeof baseDownload !== "function" || dl.__zhBoundedDlInstalled) return;
    dl.__zhBoundedDlInstalled = true;
    var DL_MAX_RETRIES = 2;
    var DL_RETRY_DELAYS = [200, 500];
    var DL_ATTEMPT_TIMEOUT_MS = 20000;
    dl.download = function (id, url, ext, options, onComplete) {
      var self = this || dl;
      var argsLen = arguments.length;
      if (argsLen < 2) return;
      var reqId = String(id == null ? "" : id);
      var reqUrl = String(url == null ? "" : url);
      var attempt = 0;
      var finished = false;
      var retryTimer = 0;
      var attemptTimer = 0;
      var token = { id: reqId, url: reqUrl, cancel: null };
      downloadDebug.calls++;
      activeDownloadTokens.push(token);

      function cleanupToken() {
        var idx = activeDownloadTokens.indexOf(token);
        if (idx >= 0) activeDownloadTokens.splice(idx, 1);
      }
      function clearTimers() {
        if (retryTimer) { try { nativeClearTimeout(retryTimer); } catch (e) {} retryTimer = 0; }
        if (attemptTimer) { try { nativeClearTimeout(attemptTimer); } catch (e) {} attemptTimer = 0; }
      }
      function finish(err, data) {
        if (finished) return;
        finished = true;
        clearTimers();
        cleanupToken();
        if (err) downloadDebug.failures++;
        if (typeof onComplete === "function") {
          try { onComplete(err || null, data); } catch (e) {
            console.log("@@ [Downloader] callback error: " + ((e && e.message) || e));
          }
        }
      }
      token.cancel = function (reason) {
        if (finished) return;
        downloadDebug.cancelled++;
        finish(new Error(reason || "download cancelled"), null);
      };
      function scheduleRetry() {
        attempt++;
        downloadDebug.retries++;
        var delay = DL_RETRY_DELAYS[Math.min(attempt - 1, DL_RETRY_DELAYS.length - 1)];
        retryTimer = nativeSetTimeout(attemptOnce, delay);
      }
      function attemptOnce() {
        if (finished) return;
        var cbDone = false;
        function settle(err, data) {
          if (cbDone) return;
          cbDone = true;
          if (attemptTimer) { try { nativeClearTimeout(attemptTimer); } catch (e) {} attemptTimer = 0; }
          if (finished) return;
          if (!err) { finish(null, data); return; }
          if (attempt < DL_MAX_RETRIES) {
            scheduleRetry();
          } else {
            finish(err instanceof Error ? err : new Error(String((err && (err.message || err)) || "download failed")), null);
          }
        }
        attemptTimer = nativeSetTimeout(function () {
          attemptTimer = 0;
          if (cbDone || finished) return;
          cbDone = true; // ignore any late base callback
          if (attempt < DL_MAX_RETRIES) {
            scheduleRetry();
          } else {
            downloadDebug.timeouts++;
            finish(new Error("download timeout"), null);
          }
        }, DL_ATTEMPT_TIMEOUT_MS);
        try {
          baseDownload.call(self, id, url, ext, options || {}, function (err, data) { settle(err, data); });
        } catch (e) { settle(e, null); }
      }
      attemptOnce();
    };
  }

  var sysRegHooked = false;
  var patchedCM = null;
  function hookSystemRegister() {
    if (sysRegHooked) return;
    var Sys = window.System;
    if (!Sys) return;
    var proto = Object.getPrototypeOf(Sys);
    var target = (proto && typeof proto.register === "function") ? proto : Sys;
    var origReg = target.register;
    if (typeof origReg !== "function") return;
    sysRegHooked = true;

    target.register = function (id, deps, declare) {
      if (typeof id === "string" && typeof declare === "function") {
        var isCM = id === "chunks:///_virtual/ConfigManager2.ts";
        var isZip = id === "chunks:///_virtual/jszip.min.js";
        var isMap = id === "chunks:///_virtual/LobbyMapBgLoader.ts";
        var isAR = id === "chunks:///_virtual/AssetRelease.ts";
        var isGC = id === "chunks:///_virtual/GameConst.ts";
        var isGuide = id === "chunks:///_virtual/Guide.ts";
        var isCUI = id === "chunks:///_virtual/CommonUIInterface.ts";
        var isFacePop = id === "chunks:///_virtual/FacePopManager.ts";
        var isTL = id === "chunks:///_virtual/GuideTimeLinePlay1.ts";
        var isLog2 = id === "chunks:///_virtual/Log2.ts";
        var isTowerRA = id === "chunks:///_virtual/TowerResourceAdapter.ts";
        var isGameNet = id === "chunks:///_virtual/GameNet.ts";
        var isLMNV = id === "chunks:///_virtual/LobbyMapNewView.ts";
        var isDU = id === "chunks:///_virtual/DownloaderUtils.ts";
        if (isCM || isZip || isMap || isAR || isGC || isGuide || isCUI || isFacePop || isTL || isLog2 || isTowerRA || isGameNet || isLMNV || isDU) {
          var origDeclare = declare;
          declare = function (exportsFn, ctx) {
            var wrappedExports = function (name, val) {
              var ret = exportsFn(name, val);
              try {
                if (isGameNet && (name === "GameNet" || name === "default") && val && val.prototype) {
                  installGameNetPatches(val);
                } else if (isCM && name === "ConfigManager" && val && val.prototype) {
                  patchedCM = val;
                  val.prototype.getArrayBufferMd5 = function (buf) {
                    return "len_" + (buf && buf.byteLength ? buf.byteLength : 0);
                  };
                  val.prototype.getArrayBufferMd5Sliced = function (buf) {
                    return Promise.resolve("len_" + (buf && buf.byteLength ? buf.byteLength : 0));
                  };
                } else if (isZip && name === "default" && val && val.prototype && typeof val.prototype.loadAsync === "function") {
                  var origLoadAsync = val.prototype.loadAsync;
                  val.prototype.loadAsync = function (data, opts) {
                    if (patchedCM && window.pako && typeof window.pako.inflateRaw === "function" &&
                        data && ((data instanceof ArrayBuffer && data.byteLength > 500000) ||
                                 (ArrayBuffer.isView(data) && data.byteLength > 500000))) {
                      try {
                        var lazy = createLazyZipMap(data);
                        if (lazy && lazy.size > 0) {
                          patchedCM.Instance.mConfigRaw = lazy;
                          console.log("@@ lazyZip active entries=" + lazy.size + " MB=" + (perfStats.lazyZipBytes / 1048576).toFixed(2));
                          return Promise.resolve({ files: Object.create(null) });
                        }
                      } catch (e) {
                        console.log("@@ lazyZip fallback: " + e);
                      }
                    }
                    return origLoadAsync.call(this, data, opts);
                  };
                } else if (isMap && name === "LobbyMapBgLoader" && val) {
                  var L = val;
                  var MAP_BG_CONCURRENCY = 8;
                  var MAP_BG_MAX_RETRIES = 3;
                  var MAP_BG_RETRY_DELAYS = [400, 1000, 1800];
                  var MAP_BG_BACKFILL_DELAYS = [1500, 3000, 6000, 6000, 6000, 6000];
                  var MAP_BG_BACKFILL_MAX_ROUNDS = 6;
                  var MAP_BG_EMPTY_DELAYS = [1500, 3000, 6000, 6000, 6000];
                  var MAP_BG_EMPTY_MAX_ROUNDS = 5;
                  var MAP_BG_TILE_TIMEOUT_MS = 6000;
                  var liveLoaders = [];
                  var mapBgState = { path: "", failedPaths: [], backfillTimer: 0, backfillRound: 0, backfillBusy: false, generation: 0 };
                  var bgPendingBundleWaiters = [];
                  var bgBundleLoading = false;

                  function isLoaderAlive(inst) {
                    try { return !!(inst && (!inst.IsAlive || inst.IsAlive())); } catch (e) { return false; }
                  }
                  function registerLoader(inst) {
                    if (!inst) return;
                    pruneLoaders();
                    if (liveLoaders.indexOf(inst) < 0) liveLoaders.push(inst);
                  }
                  function pruneLoaders() {
                    for (var i = liveLoaders.length - 1; i >= 0; i--) {
                      if (!isLoaderAlive(liveLoaders[i])) liveLoaders.splice(i, 1);
                    }
                  }
                  function countGroundTileChildren(inst) {
                    try {
                      var node = inst && inst.node;
                      if (!node || node.isValid === false) return 0;
                      var kids = node.children || [];
                      var cnt = 0;
                      for (var i = 0; i < kids.length; i++) {
                        var nm = String((kids[i] && kids[i].name) || "");
                        if (nm === "DayNightSceneOverlay" || nm === "prestigeBuidlingMap") continue;
                        cnt++;
                      }
                      return cnt;
                    } catch (e) { return 0; }
                  }
                  function releaseList(list) {
                    if (!list) return;
                    for (var i = 0; i < list.length; i++) {
                      try { list[i] && list[i].decRef && list[i].decRef(); } catch (e) {}
                    }
                  }
                  function flushPendingBgCallbacks() {
                    var cbs = (L.mPendingLoadCallbacks || []).slice();
                    L.mPendingLoadCallbacks.length = 0;
                    for (var i = 0; i < cbs.length; i++) {
                      try { if (typeof cbs[i] === "function") cbs[i](); } catch (e) {
                        console.log("@@ [MapBg] pending callback error: " + ((e && e.message) || e));
                      }
                    }
                  }
                  function collectOpaqueUuids(bundle, bgPath) {
                    try {
                      if (bundle && bundle._config && typeof L.GetBgSpriteFramePaths === "function") {
                        var paths = L.GetBgSpriteFramePaths(bgPath || L.BgPath);
                        for (var i = 0; i < paths.length; i++) {
                          var basePath = paths[i].replace(/\/spriteFrame$/, "");
                          var info = bundle._config.getInfoWithPath(basePath) || bundle._config.getInfoWithPath(paths[i]);
                          if (info && info.uuid) opaqueUuids.add(String(info.uuid).split("@")[0]);
                        }
                      }
                    } catch (e) {}
                  }
                  function cleanupFailedTile(bundle, path, type) {
                    try {
                      if (bundle && typeof bundle.release === "function") bundle.release(path, type);
                    } catch (e) {}
                    try {
                      var info = (bundle && bundle._config && typeof bundle._config.getInfoWithPath === "function")
                        ? (bundle._config.getInfoWithPath(path, type) || bundle._config.getInfoWithPath(path)) : null;
                      var uuid = info && info.uuid;
                      var am = window.cc && window.cc.assetManager;
                      if (uuid && am) {
                        if (am._files && typeof am._files.remove === "function") am._files.remove(uuid);
                        if (am._parsed && typeof am._parsed.remove === "function") am._parsed.remove(uuid);
                      }
                    } catch (e) {}
                  }
                  function loadPathsControlled(bundle, paths, type, onDone) {
                    var total = paths.length;
                    if (!total) { onDone([], []); return; }
                    var results = new Array(total);
                    var failed = [];
                    var completed = 0;
                    var active = 0;
                    var pending = [];

                    function finishTask() {
                      active = Math.max(0, active - 1);
                      while (pending.length && active < MAP_BG_CONCURRENCY) {
                        var nextFn = pending.shift();
                        active++;
                        try { nextFn(); } catch (e) {}
                      }
                    }
                    function startTask(fn) {
                      if (active < MAP_BG_CONCURRENCY) {
                        active++;
                        try { fn(); } catch (e) {}
                      } else {
                        pending.push(fn);
                      }
                    }
                    function finishAll() {
                      var okList = [];
                      for (var k = 0; k < results.length; k++) if (results[k]) okList.push(results[k]);
                      onDone(okList, failed);
                    }
                    function attemptTile(idx, attempt) {
                      var p = paths[idx];
                      startTask(function () {
                        var settled = false;
                        var tileTimer = 0;
                        function cancelPendingForTile() {
                          try {
                            var info = (bundle && bundle._config && typeof bundle._config.getInfoWithPath === "function")
                              ? (bundle._config.getInfoWithPath(p) || bundle._config.getInfoWithPath(String(p).replace(/\/spriteFrame$/, "")))
                              : null;
                            var uuid = info && info.uuid;
                            if (uuid) cancelPendingDownloadsForUuid(uuid);
                          } catch (e) {}
                        }
                        function settle(err, asset, timedOut) {
                          if (settled) return;
                          settled = true;
                          if (tileTimer) { try { nativeClearTimeout(tileTimer); } catch (e) {} tileTimer = 0; }
                          finishTask();
                          if (!err && asset) {
                            results[idx] = asset;
                            completed++;
                            if (completed >= total) finishAll();
                            return;
                          }
                          var msg = (err && (err.message || err)) || "asset empty";
                          try { cleanupFailedTile(bundle, p, type); } catch (e) {}
                          if (attempt < MAP_BG_MAX_RETRIES) {
                            mapBgDebug.retryCount = (Number(mapBgDebug.retryCount) || 0) + 1;
                            var delay = MAP_BG_RETRY_DELAYS[Math.min(attempt, MAP_BG_RETRY_DELAYS.length - 1)];
                            // Free the concurrency slot while backing off so slow/failed tiles never starve the rest.
                            nativeSetTimeout(function () { attemptTile(idx, attempt + 1); }, delay);
                          } else {
                            failed.push({ path: p, error: msg, index: idx, timeout: !!timedOut });
                            completed++;
                            if (completed >= total) finishAll();
                          }
                        }
                        tileTimer = nativeSetTimeout(function () {
                          tileTimer = 0;
                          if (settled) return;
                          cancelPendingForTile();
                          settle(new Error("tile load timeout (" + MAP_BG_TILE_TIMEOUT_MS + "ms)"), null, true);
                        }, MAP_BG_TILE_TIMEOUT_MS);
                        try {
                          bundle.load(p, type, function (err, asset) { settle(err, asset, false); });
                        } catch (e) { settle(e, null, false); }
                      });
                    }
                    for (var i = 0; i < total; i++) attemptTile(i, 0);
                  }
                  function ensureEffectBundle(cb) {
                    var am = window.cc && window.cc.assetManager;
                    var b = am && typeof am.getBundle === "function" ? am.getBundle("EffectBundle") : null;
                    if (b) { cb(null, b); return; }
                    bgPendingBundleWaiters.push(cb);
                    if (bgBundleLoading) return;
                    bgBundleLoading = true;
                    function finish(err, bundle) {
                      bgBundleLoading = false;
                      var waiters = bgPendingBundleWaiters.slice();
                      bgPendingBundleWaiters.length = 0;
                      for (var i = 0; i < waiters.length; i++) {
                        try { waiters[i](err, bundle); } catch (e) {}
                      }
                    }
                    if (!am || typeof am.loadBundle !== "function") {
                      finish(new Error("assetManager 不可用"), null);
                      return;
                    }
                    try {
                      am.loadBundle("EffectBundle", function (err, loaded) {
                        if (err || !loaded) finish(err || new Error("EffectBundle 加载失败"), null);
                        else finish(null, loaded);
                      });
                    } catch (e) { finish(e, null); }
                  }
                  function cancelBackfill() {
                    if (mapBgState.backfillTimer) {
                      try { nativeClearTimeout(mapBgState.backfillTimer); } catch (e) {}
                      mapBgState.backfillTimer = 0;
                    }
                    mapBgState.generation = (Number(mapBgState.generation) || 0) + 1;
                    mapBgState.failedPaths = [];
                    mapBgState.backfillRound = 0;
                    mapBgState.backfillBusy = false;
                  }
                  function rebuildLiveLoaders() {
                    pruneLoaders();
                    var list = (L.mBgList || []).slice();
                    for (var i = 0; i < liveLoaders.length; i++) {
                      var inst = liveLoaders[i];
                      try {
                        if (inst && inst.IsAlive && inst.IsAlive() && typeof inst.CreateBgItems === "function") {
                          inst.CreateBgItems(list.slice(), null, !!inst.mCurIsDark);
                        }
                      } catch (e) {
                        console.log("@@ [MapBg] live loader refresh error: " + ((e && e.message) || e));
                      }
                    }
                  }
                  function armBackfillTimer() {
                    if (!mapBgState.failedPaths || !mapBgState.failedPaths.length) return;
                    if (mapBgState.backfillRound >= MAP_BG_BACKFILL_MAX_ROUNDS) return;
                    if (mapBgState.backfillTimer) {
                      try { nativeClearTimeout(mapBgState.backfillTimer); } catch (e) {}
                    }
                    var delay = MAP_BG_BACKFILL_DELAYS[Math.min(mapBgState.backfillRound, MAP_BG_BACKFILL_DELAYS.length - 1)];
                    mapBgState.backfillTimer = nativeSetTimeout(runBackfillRound, delay);
                  }
                  function runBackfillRound() {
                    mapBgState.backfillTimer = 0;
                    if (mapBgState.backfillBusy) return;
                    if (!mapBgState.failedPaths || !mapBgState.failedPaths.length) return;
                    if (mapBgState.path && mapBgState.path !== L.BgPath) return;
                    var am = window.cc && window.cc.assetManager;
                    var bundle = am && typeof am.getBundle === "function" ? am.getBundle("EffectBundle") : null;
                    var type = window.cc && window.cc.SpriteFrame;
                    if (!bundle || !type) {
                      mapBgState.backfillRound++;
                      armBackfillTimer();
                      return;
                    }
                    mapBgState.backfillBusy = true;
                    var myGen = mapBgState.generation;
                    var paths = mapBgState.failedPaths.slice();
                    mapBgDebug.backfillRounds = (Number(mapBgDebug.backfillRounds) || 0) + 1;
                    console.log("@@ [MapBg] backfill round " + (mapBgState.backfillRound + 1) + ": retrying " + paths.length + " tile(s)");
                    collectOpaqueUuids(bundle, mapBgState.path || L.BgPath);
                    loadPathsControlled(bundle, paths, type, function (okList, failed) {
                      if (myGen !== mapBgState.generation) {
                        releaseList(okList);
                        return;
                      }
                      mapBgState.backfillBusy = false;
                      mapBgState.backfillRound++;
                      var added = 0;
                      var curList = L.mBgList || [];
                      var existingNames = Object.create(null);
                      for (var i = 0; i < curList.length; i++) {
                        var nm = curList[i] && curList[i].name;
                        if (nm) existingNames[nm] = 1;
                      }
                      for (var j = 0; j < okList.length; j++) {
                        var sf = okList[j];
                        if (!sf) continue;
                        var key = sf.name || "";
                        if (key && existingNames[key]) {
                          try { sf.decRef && sf.decRef(); } catch (e) {}
                          continue;
                        }
                        if (key) existingNames[key] = 1;
                        try { sf.packable = false; sf.addRef(); } catch (e) {}
                        curList.push(sf);
                        added++;
                      }
                      if (added > 0) {
                        L.mBgList = curList;
                        if (!L.mLoadingBgPath || L.mLoadingBgPath === L.BgPath) L.mCurLoadBgPath = L.BgPath;
                        mapBgDebug.tilesLoaded = curList.length;
                        mapBgDebug.tilesFailed = failed.length;
                        console.log("@@ [MapBg] backfill added " + added + " tile(s); loaded=" + curList.length + " failed=" + failed.length);
                        rebuildLiveLoaders();
                      } else {
                        mapBgDebug.tilesFailed = failed.length;
                      }
                      mapBgState.failedPaths = [];
                      for (var k = 0; k < failed.length; k++) mapBgState.failedPaths.push(failed[k].path);
                      if (mapBgState.failedPaths.length) armBackfillTimer();
                    });
                  }
                  function scheduleBackfill(failed, path) {
                    mapBgState.path = path;
                    mapBgState.failedPaths = [];
                    for (var i = 0; i < (failed || []).length; i++) mapBgState.failedPaths.push(failed[i].path);
                    mapBgDebug.tilesFailed = mapBgState.failedPaths.length;
                    mapBgState.backfillRound = 0;
                    if (mapBgState.backfillTimer) {
                      try { nativeClearTimeout(mapBgState.backfillTimer); } catch (e) {}
                      mapBgState.backfillTimer = 0;
                    }
                    if (!mapBgState.failedPaths.length) return;
                    armBackfillTimer();
                  }
                  function scheduleEmptyGroundGuard(inst) {
                    if (!inst || !isLoaderAlive(inst)) return;
                    if (countGroundTileChildren(inst) > 0) {
                      inst.__zhEmptyGroundAttempts = 0;
                      if (inst.__zhEmptyGroundTimer) {
                        try { nativeClearTimeout(inst.__zhEmptyGroundTimer); } catch (e) {}
                        inst.__zhEmptyGroundTimer = 0;
                      }
                      return;
                    }
                    if (inst.__zhEmptyGroundTimer) return;
                    var attempts = Number(inst.__zhEmptyGroundAttempts) || 0;
                    if (attempts >= MAP_BG_EMPTY_MAX_ROUNDS) return;
                    var delay = MAP_BG_EMPTY_DELAYS[Math.min(attempts, MAP_BG_EMPTY_DELAYS.length - 1)];
                    inst.__zhEmptyGroundTimer = nativeSetTimeout(function () {
                      inst.__zhEmptyGroundTimer = 0;
                      if (!isLoaderAlive(inst)) return;
                      if (countGroundTileChildren(inst) > 0) { inst.__zhEmptyGroundAttempts = 0; return; }
                      if (L.mLoadingBgPath === L.BgPath) {
                        scheduleEmptyGroundGuard(inst);
                        return;
                      }
                      inst.__zhEmptyGroundAttempts = (Number(inst.__zhEmptyGroundAttempts) || 0) + 1;
                      mapBgDebug.selfHealRounds = Math.max(Number(mapBgDebug.selfHealRounds) || 0, inst.__zhEmptyGroundAttempts);
                      console.log("@@ [MapBg] empty-ground self-heal retry " + inst.__zhEmptyGroundAttempts + "/" + MAP_BG_EMPTY_MAX_ROUNDS + " (path=" + L.BgPath + ")");
                      try {
                        if (!L.mBgList || L.mBgList.length === 0) {
                          L.mCurLoadBgPath = "";
                          L.mLoadingBgPath = "";
                        }
                        inst.LoadBg(undefined, !!L.IsBgDark);
                      } catch (e) {
                        console.log("@@ [MapBg] self-heal LoadBg error: " + ((e && e.message) || e));
                      }
                    }, delay);
                  }
                  function onAllTilesLoaded(path, okList, failed, prevList, myVer, totalPaths) {
                    if (myVer !== L.mBgLoadVersion) {
                      releaseList(okList);
                      return;
                    }
                    mapBgDebug.tilesTotal = totalPaths;
                    mapBgDebug.path = path;
                    if (okList.length > 0) {
                      for (var i = 0; i < okList.length; i++) {
                        try { okList[i].packable = false; okList[i].addRef(); } catch (e) {}
                      }
                      L.mBgList = okList;
                      L.mCurLoadBgPath = path;
                      L.mLoadingBgPath = "";
                      mapBgDebug.tilesLoaded = okList.length;
                      mapBgDebug.tilesFailed = failed.length;
                      if (failed.length) {
                        console.log("@@ [MapBg] " + path + " partial load " + okList.length + "/" + totalPaths + " tiles; firstErr=" +
                          (failed[0] ? (failed[0].path + " :: " + failed[0].error) : "?"));
                        scheduleBackfill(failed, path);
                      } else {
                        cancelBackfill();
                      }
                      try {
                        flushPendingBgCallbacks();
                      } finally {
                        releaseList(prevList);
                      }
                      try { if (typeof L.PreDownloadNext === "function") L.PreDownloadNext(); } catch (e) {}
                    } else {
                      L.mLoadingBgPath = "";
                      if (!L.mBgList || !L.mBgList.length) L.mBgList = prevList || [];
                      mapBgDebug.tilesLoaded = (L.mBgList && L.mBgList.length) || 0;
                      mapBgDebug.tilesFailed = failed.length;
                      console.log("@@ [MapBg] 背景图加载失败：all " + totalPaths + " tiles failed (path=" + path +
                        (failed[0] ? "; firstErr=" + failed[0].path + " :: " + failed[0].error : "") + "); scheduling backfill");
                      flushPendingBgCallbacks();
                      scheduleBackfill(failed, path);
                    }
                  }

                  L.PreLoadBg = function (cb, workBudget) {
                    var n = L.BgPath;
                    if (L.mCurLoadBgPath == n && L.mBgList && L.mBgList.length > 0) {
                      if (mapBgState.path === n && mapBgState.failedPaths && mapBgState.failedPaths.length &&
                          !mapBgState.backfillTimer && !mapBgState.backfillBusy &&
                          mapBgState.backfillRound < MAP_BG_BACKFILL_MAX_ROUNDS) {
                        armBackfillTimer();
                      }
                      if (typeof cb === "function") cb();
                      return;
                    }
                    if (L.mLoadingBgPath == n) {
                      if (typeof cb === "function") L.mPendingLoadCallbacks.push(cb);
                      return;
                    }
                    cancelBackfill();
                    mapBgState.path = n;
                    var prevList = L.mBgList || [];
                    L.mLoadingBgPath = n;
                    L.mBgLoadVersion = (Number(L.mBgLoadVersion) || 0) + 1;
                    var myVer = L.mBgLoadVersion;
                    if (typeof cb === "function") L.mPendingLoadCallbacks.push(cb);
                    if (workBudget && workBudget.active) {
                      L.mBgBudgetVersion = (Number(L.mBgBudgetVersion) || 0) + 1;
                    }
                    var paths = (typeof L.GetBgSpriteFramePaths === "function") ? L.GetBgSpriteFramePaths(n) : [];
                    var totalPaths = paths ? paths.length : 0;
                    mapBgDebug.tilesTotal = totalPaths;
                    mapBgDebug.tilesLoaded = 0;
                    mapBgDebug.tilesFailed = 0;
                    mapBgDebug.path = n;
                    if (!totalPaths) {
                      L.mLoadingBgPath = "";
                      if (!L.mBgList || !L.mBgList.length) L.mBgList = prevList;
                      console.log("@@ [MapBg] 背景图加载失败：文件清单为空，path=" + n);
                      flushPendingBgCallbacks();
                      return;
                    }
                    ensureEffectBundle(function (err, bundle) {
                      if (myVer !== L.mBgLoadVersion) return;
                      var type = window.cc && window.cc.SpriteFrame;
                      if (err || !bundle || !type) {
                        L.mLoadingBgPath = "";
                        if (!L.mBgList || !L.mBgList.length) L.mBgList = prevList;
                        console.log("@@ [MapBg] 背景图加载失败：EffectBundle 未加载/不可用（" +
                          ((err && (err.message || err)) || "unknown") + "）");
                        flushPendingBgCallbacks();
                        return;
                      }
                      collectOpaqueUuids(bundle, n);
                      loadPathsControlled(bundle, paths, type, function (okList, failed) {
                        onAllTilesLoaded(n, okList, failed, prevList, myVer, totalPaths);
                      });
                    });
                  };
                  L.PreDownloadNext = function (cb) { if (typeof cb === "function") cb(); };
                  if (L.prototype && typeof L.prototype.ReleaseBg === "function") {
                    var origReleaseBg = L.prototype.ReleaseBg;
                    L.prototype.ReleaseBg = function () {
                      var res;
                      try {
                        res = origReleaseBg.apply(this, arguments);
                      } finally {
                        L.mCurLoadBgPath = "";
                        L.mLoadingBgPath = "";
                        L.mBgLoadVersion = (Number(L.mBgLoadVersion) || 0) + 1;
                        cancelBackfill();
                        mapBgDebug.tilesLoaded = 0;
                        mapBgDebug.tilesFailed = 0;
                        for (var ri = 0; ri < liveLoaders.length; ri++) {
                          var rli = liveLoaders[ri];
                          if (rli && rli.__zhEmptyGroundTimer) {
                            try { nativeClearTimeout(rli.__zhEmptyGroundTimer); } catch (e) {}
                            rli.__zhEmptyGroundTimer = 0;
                          }
                        }
                        // Answer/clear any pending PreLoadBg callbacks so a destroyed caller never hangs.
                        try { flushPendingBgCallbacks(); } catch (e) {
                          try { L.mPendingLoadCallbacks.length = 0; } catch (x) {}
                        }
                      }
                      return res;
                    };
                  }
                  if (L.prototype && typeof L.prototype.LoadBg === "function") {
                    var origLoadBg = L.prototype.LoadBg;
                    L.prototype.LoadBg = function (e, t) {
                      registerLoader(this);
                      return origLoadBg.apply(this, arguments);
                    };
                  }
                  if (L.prototype && typeof L.prototype.CreateBgItems === "function") {
                    var origCreateBgItems = L.prototype.CreateBgItems;
                    L.prototype.CreateBgItems = function (e, t, n) {
                      registerLoader(this);
                      var res = origCreateBgItems.apply(this, arguments);
                      try { scheduleEmptyGroundGuard(this); } catch (err) {}
                      return res;
                    };
                  }
                } else if (isAR && name === "AssetRelease" && val && val.prototype) {
                  var origUpdate = val.prototype.update;
                  val.prototype.update = function (dt) {
                    if (this.mDelayTime > profile.releaseDelay) this.mDelayTime = profile.releaseDelay;
                    return origUpdate.call(this, dt);
                  };
                } else if (isLog2 && name === "Log" && val) {
                  // TowerBundleScript / Main.ts calls Te.Warning() on the debug Log2
                  // object (which only defines info/setup/spawn/event/dmg/path).
                  // When the BattleConversation prefab isn't ready at boss reveals,
                  // showBossShoutAt hits Te.Warning -> TypeError, rejecting
                  // waitForTowerBattleReady and tearing down TD 20002 after ~5.4s.
                  if (typeof val.Warning !== "function") {
                    val.Warning = function (msg) {
                      try { if (typeof val.info === "function") val.info(msg); } catch (e) {}
                      try { console.log("@@ [battle.warn] " + msg); } catch (e) {}
                    };
                  }
                  if (typeof val.warning !== "function") val.warning = val.Warning;
                } else if (isTowerRA && name === "TowerResourceAdapter" && val) {
                  // loadAsync wraps loads in awaitWithPump()/pumpUntilIdle(); during
                  // TD 20002 entry the critical BattleConversation prefab finishes
                  // quickly but that wrapper waits for unrelated stuck audio loads,
                  // so Main.preloadOpeningBossAssets cannot assign
                  // battleConversationPrefab before the 4s critical barrier and
                  // showBossShoutAt has no prefab. Resolve this specific critical
                  // prefab straight from its own load callback instead.
                  if (typeof val.loadAsync === "function" && !val.loadAsync.__zhConvLoadPatched) {
                    var origTowerLoadAsync = val.loadAsync;
                    val.loadAsync = function (path, type, opts) {
                      if (typeof path === "string" && path.indexOf("prefab/ui/battle/BattleConversation") >= 0 && typeof val.load === "function") {
                        var priority = (opts && opts.priority) || "normal";
                        try {
                          return new Promise(function (resolve, reject) {
                            val.load(path, type, function (err, asset) {
                              if (err || !asset || Array.isArray(asset)) {
                                reject(err instanceof Error ? err : new Error("Tower asset load failed: " + path));
                              } else {
                                resolve(asset);
                              }
                            }, priority);
                          });
                        } catch (e) {
                          return Promise.reject(e);
                        }
                      }
                      return origTowerLoadAsync.apply(this, arguments);
                    };
                    val.loadAsync.__zhConvLoadPatched = true;
                  }
                } else if (isGC && name === "GameConst" && val) {
                  zhGameConst = val;
                } else if (isGuide && name === "Guide" && val && val.prototype) {
                  zhGuideClass = val;
                  if (typeof val.DoShowGuide === "function" && !val.DoShowGuide.__zhWrapped) {
                    var origDoShow = val.DoShowGuide;
                    val.DoShowGuide = function (groupId, cb) {
                      var wrapped = cb;
                      if (typeof cb === "function" && !cb.__zhOnce) {
                        wrapped = function () {
                          if (wrapped.__zhFired) return;
                          wrapped.__zhFired = true;
                          return cb.apply(this, arguments);
                        };
                        wrapped.__zhOnce = true;
                        wrapped.__zhFired = false;
                      }
                      return origDoShow.call(this, groupId, wrapped);
                    };
                    val.DoShowGuide.__zhWrapped = true;
                  }
                  if (typeof val.prototype.CloseGuide === "function" && !val.prototype.CloseGuide.__zhWrapped) {
                    var origClose = val.prototype.CloseGuide;
                    val.prototype.CloseGuide = function () {
                      var tlActive = (zhGameConst && zhGameConst.GuideTimelineIsOpen) || hasActiveTimelineOrSkillGuide();
                      var cb = (tlActive && typeof this.mCallback === "function") ? this.mCallback : null;
                      var cbTl = (tlActive && typeof this.mCallbackTimeline === "function") ? this.mCallbackTimeline : null;
                      var res = origClose.apply(this, arguments);
                      // If a guide step aborted while GuideTimeLinePlay1 was paused waiting on
                      // its callback, invoke it once so ResumeTimeline is never dropped.
                      if (cb && !cb.__zhFired) {
                        cb.__zhFired = true;
                        console.log("@@ Guide.CloseGuide: invoking dropped timeline resume callback");
                        try { cb(); } catch (e) { console.log("@@ guide resume cb err: " + ((e && e.message) || e)); }
                      }
                      if (cbTl && !cbTl.__zhFired) {
                        cbTl.__zhFired = true;
                        try { cbTl(); } catch (e) {}
                      }
                      return res;
                    };
                    val.prototype.CloseGuide.__zhWrapped = true;
                  }
                } else if (isCUI && name === "CommonUIInterface" && val) {
                  if (typeof val.ShowEnterGuildGuide === "function" && !val.ShowEnterGuildGuide.__zhWrapped) {
                    var origGuildGuide = val.ShowEnterGuildGuide;
                    val.ShowEnterGuildGuide = function () {
                      if (isGuideSystemActive()) {
                        var self = this, args = arguments;
                        zhGuildGuideDeferred = function () { origGuildGuide.apply(self, args); };
                        console.log("@@ deferred ShowEnterGuildGuide while intro/guide active");
                        scheduleDeferredPopupsFlush(1500);
                        return;
                      }
                      return origGuildGuide.apply(this, arguments);
                    };
                    val.ShowEnterGuildGuide.__zhWrapped = true;
                  }
                } else if (isFacePop && name === "FacePopManager" && val && val.prototype) {
                  if (typeof val.prototype.StartPop === "function" && !val.prototype.StartPop.__zhWrapped) {
                    var origStartPop = val.prototype.StartPop;
                    val.prototype.StartPop = function () {
                      if (isGuideSystemActive()) {
                        var self = this, args = arguments;
                        console.log("@@ deferred FacePopManager.StartPop while intro/guide active");
                        zhFacePopDeferred.push(function () { origStartPop.apply(self, args); });
                        scheduleDeferredPopupsFlush(1500);
                        return;
                      }
                      return origStartPop.apply(this, arguments);
                    };
                    val.prototype.StartPop.__zhWrapped = true;
                  }
                } else if (isTL && name === "GuideTimeLinePlay1" && val && val.prototype) {
                  if (typeof val.prototype.CloseWindowWithFade === "function" && !val.prototype.CloseWindowWithFade.__zhWrapped) {
                    var origFade = val.prototype.CloseWindowWithFade;
                    val.prototype.CloseWindowWithFade = function () {
                      nativeSetTimeout(function () { cleanupLingeringAlertScreen(); }, 700);
                      return origFade.apply(this, arguments);
                    };
                    val.prototype.CloseWindowWithFade.__zhWrapped = true;
                  }
                  if (typeof val.prototype.OnRelease === "function" && !val.prototype.OnRelease.__zhWrapped) {
                    var origRel = val.prototype.OnRelease;
                    val.prototype.OnRelease = function () {
                      var res = origRel.apply(this, arguments);
                      nativeSetTimeout(function () { cleanupLingeringAlertScreen(); }, 0);
                      return res;
                    };
                    val.prototype.OnRelease.__zhWrapped = true;
                  }
                } else if (isDU && name === "DownloaderUtils" && val && typeof val.Init === "function" && !val.__zhBoundedInitPatched) {
                  var DU = val;
                  var origDUInit = DU.Init;
                  DU.Init = function () {
                    var am = window.cc && window.cc.assetManager;
                    var dl = am && am.downloader;
                    if (dl && !dl.__zhBaseDownload && typeof dl.download === "function") {
                      try { dl.__zhBaseDownload = dl.download; } catch (e) {}
                    }
                    var res = origDUInit.apply(this, arguments);
                    try {
                      dl = am && am.downloader;
                      var baseDl = dl && dl.__zhBaseDownload ? dl.__zhBaseDownload : null;
                      if (dl && typeof baseDl === "function") {
                        dl.__zhBoundedDlInstalled = false; // re-install if Init is called more than once
                        installBoundedDownloader(dl, baseDl);
                      }
                    } catch (e2) {
                      console.log("@@ [Downloader] bounded wrapper install error: " + ((e2 && e2.message) || e2));
                    }
                    return res;
                  };
                  DU.__zhBoundedInitPatched = true;
                } else if (isLMNV && name === "LobbyMapNewView" && val && val.prototype &&
                           typeof val.prototype.CullingOutsideNode === "function" &&
                           !val.prototype.__zhCullGuardPatched) {
                  var origCullOutsideNode = val.prototype.CullingOutsideNode;
                  val.prototype.CullingOutsideNode = function () {
                    var res = origCullOutsideNode.apply(this, arguments);
                    try {
                      var bgNode = this.m_Node_bgSmall;
                      var selfNode = this.node;
                      if (bgNode && bgNode.isValid !== false && bgNode.activeInHierarchy !== false &&
                          bgNode.children && bgNode.children.length > 0 &&
                          selfNode && selfNode.isValid !== false && selfNode.activeInHierarchy !== false) {
                        var tiles = [];
                        for (var ti = 0; ti < bgNode.children.length; ti++) {
                          var tch = bgNode.children[ti];
                          if (!tch || tch.isValid === false) continue;
                          var tnm = String(tch.name || "");
                          if (tnm === "DayNightSceneOverlay" || tnm === "prestigeBuidlingMap") continue;
                          tiles.push(tch);
                        }
                        if (tiles.length > 0) {
                          var visibleCount = 0;
                          for (var tj = 0; tj < tiles.length; tj++) {
                            var top = 0;
                            try {
                              if (typeof tiles[tj].k_opacity === "number") {
                                top = tiles[tj].k_opacity;
                              } else if (typeof tiles[tj].getComponent === "function") {
                                var tu = tiles[tj].getComponent("cc.UIOpacity");
                                top = tu ? tu.opacity : 255;
                              } else {
                                top = 255;
                              }
                            } catch (e) { top = 255; }
                            if (top > 0) visibleCount++;
                          }
                          if (visibleCount === 0) {
                            mapBgDebug.cullGuardHits = (Number(mapBgDebug.cullGuardHits) || 0) + 1;
                            if (!mapBgDebug.cullGuardLogged) {
                              mapBgDebug.cullGuardLogged = true;
                              console.log("@@ [CullingGuard] all " + tiles.length + " ground tiles were culled to opacity 0; restoring visible (hits=" + mapBgDebug.cullGuardHits + ")");
                            }
                            for (var tk = 0; tk < tiles.length; tk++) {
                              try {
                                if (typeof tiles[tk].k_opacity === "number") {
                                  tiles[tk].k_opacity = 255;
                                } else if (typeof tiles[tk].getComponent === "function") {
                                  var tuo = tiles[tk].getComponent("cc.UIOpacity");
                                  if (tuo) tuo.opacity = 255;
                                }
                              } catch (e) {}
                            }
                          }
                        }
                      }
                    } catch (e) {}
                    return res;
                  };
                  val.prototype.__zhCullGuardPatched = true;
                }
              } catch (e) {
                console.log("@@ modHook err " + id + ": " + e);
              }
              return ret;
            };
            return origDeclare(wrappedExports, ctx);
          };
        }
      }
      return origReg.call(this, id, deps, declare);
    };
  }

  function evictLargeTextCache() {
    if (textCacheEvicted) return;
    textCacheEvicted = true;
    var freed = 0;
    for (var k in textCache) {
      var val = textCache[k];
      if (typeof val === "string" && val.length >= TEXT_EVICT_MIN_CHARS) {
        freed += val.length * 2;
        delete textCache[k];
      }
    }
    perfStats.textCacheEvictedBytes += freed;
  }

  function releaseBootOnlyAssets() {
    try {
      var cc = window.cc;
      if (!cc || !cc.assetManager || !cc.assetManager.assets) return;
      // Release the 720x1560 (4.3MB) login splash texture once lobby is running.
      var splash = cc.assetManager.assets.get("eb120cc8-598c-4db2-ad58-1475d1f53d8e@6c48a");
      if (splash && splash.refCount <= 1) {
        cc.assetManager.releaseAsset(splash);
      }
    } catch (e) {}
  }

  // ---------- subpackage loading ----------
  // Script subpackages are real System.register bundles. They must all go through
  // the same regenerator shim (the web build uses babel helpers whose local
  // regeneratorRuntime export is absent in the mini-game engine).
  var scriptLoads = Object.create(null);
  var assetNotice = Object.create(null);

  function loadScriptBundle(name, o) {
    var st = scriptLoads[name];
    if (st && st.state === "ok") {
      nativeSetTimeout(function () { if (o && o.success) o.success({}); }, 0);
      return;
    }
    if (st && st.state === "loading") {
      if (o && o.success) st.ok.push(o.success);
      if (o && o.fail) st.fail.push(o.fail);
      return;
    }
    st = scriptLoads[name] = { state: "loading", ok: [], fail: [] };
    if (o && o.success) st.ok.push(o.success);
    if (o && o.fail) st.fail.push(o.fail);
    installLocalRegenerator();
    fetch("subpackages/" + name + "/game.js?v=" + BUILD_TAG).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    }).then(function (text) {
      text = text.replace(/=t\.regeneratorRuntime\}/g, "=t.regeneratorRuntime||function(){return window.regeneratorRuntime}}");
      var inline = nativeCreateElement("script");
      inline.text = text;
      nativeHead.appendChild(inline);
      st.state = "ok";
      console.log("[loadSubpackage ok] " + name);
      for (var i = 0; i < st.ok.length; i++) {
        try { st.ok[i]({}); } catch (e) { console.log("@@ loadSubpackage callback error " + name + ": " + e); }
      }
    }).catch(function (e) {
      st.state = "fail";
      var msg = String((e && e.message) || e);
      console.log("[loadSubpackage fail] " + name + " " + msg);
      for (var i = 0; i < st.fail.length; i++) {
        try { st.fail[i]({ errMsg: "loadSubpackage fail " + name + ": " + msg }); } catch (x) {}
      }
    });
  }

  // In the browser there is no "subpackage" to preload for asset bundles: the
  // engine's assetManager.loadBundle() reads the local config or the remote CDN
  // config later. Returning success here is accurate and avoids a 404 for every
  // asset bundle that the engine preloads before its *Script bundle.
  function preloadAssetBundle(name, o) {
    if (!assetNotice[name]) {
      assetNotice[name] = 1;
      if (name === "PetBundle" || name === "TowerHostBundle") {
        console.log("[loadSubpackage] " + name + " optional asset bundle absent from the official web build; skipped");
      } else {
        console.log("[loadSubpackage] " + name + " asset bundle -> loaded on demand (local package or CDN)");
      }
    }
    nativeSetTimeout(function () { if (o && o.success) o.success({}); }, 0);
  }

  // UI windows in this build often come from a *different* asset bundle than
  // their script (SLGArenaMainPop lives in SLGArenaBundle, not the loaded
  // MainBundle). UIManager.ShowWindow does not auto-load that bundle, so the
  // bubble click silently produced no window. Ensure it explicitly.
  var assetBundleLoading = Object.create(null);
  function ensureAssetBundle(name, cb) {
    if (!name) { if (cb) cb(false); return; }
    if (!window.cc || !cc.assetManager || !cc.assetManager.loadBundle) { if (cb) cb(false); return; }
    if (cc.assetManager.bundles.get(name)) { if (cb) cb(true); return; }
    var q = assetBundleLoading[name];
    if (q) { if (cb) q.push(cb); return; }
    q = assetBundleLoading[name] = cb ? [cb] : [];
    cc.assetManager.loadBundle(name, function (err, bundle) {
      delete assetBundleLoading[name];
      if (err) {
        console.log("@@ asset bundle load failed: " + name + " " + ((err && err.message) || err));
      } else {
        console.log("@@ asset bundle loaded: " + name);
      }
      for (var i = 0; i < q.length; i++) {
        try { q[i](!err, bundle); } catch (e) {}
      }
    });
  }

  // ---------- soft keyboard bridge (Cocos EditBox on mini-game) ----------
  // Cocos EditBox on wechatgame uses wx.showKeyboard + wx.onKeyboardInput, not a
  // <input>. Without it the buy-quantity field is blank and cannot be typed
  // into (auditor P1-10). This bridge focuses a real off-screen input and
  // forwards its events with WeChat's callback shape.
  var keyboardBridge = (function () {
    var input = null;
    var confirmHold = false;
    var handlers = { Input: [], Confirm: [], Complete: [] };
    function emit(name, value) {
      var list = handlers[name];
      for (var i = 0; i < list.length; i++) {
        try { list[i]({ value: value == null ? "" : String(value) }); } catch (e) {
          console.log("@@ keyboard callback error " + name + ": " + e);
        }
      }
    }
    function emitOnce(name, value) {
      // WeChat's onKeyboardConfirm/Complete are one-shot per showKeyboard call.
      var list = handlers[name].slice();
      handlers[name].length = 0;
      for (var i = 0; i < list.length; i++) {
        try { list[i]({ value: value == null ? "" : String(value) }); } catch (e) {
          console.log("@@ keyboard callback error " + name + ": " + e);
        }
      }
    }
    function ensure() {
      if (input) return input;
      input = nativeCreateElement("input");
      input.type = "text";
      input.autocomplete = "off";
      input.style.cssText = "position:fixed;left:50%;bottom:2px;width:1px;height:1px;opacity:0.01;border:0;padding:0;margin:0;z-index:100004;";
      nativeBody.appendChild(input);
      input.addEventListener("input", function () { emit("Input", input.value); });
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.keyCode === 13) {
          emitOnce("Confirm", input.value);
          if (!confirmHold) { try { input.blur(); } catch (x) {} }
        }
      });
      input.addEventListener("blur", function () { emitOnce("Complete", input.value); });
      return input;
    }
    return {
      show: function (o) {
        o = o || {};
        var inp = ensure();
        confirmHold = !!o.confirmHold;
        try { inp.maxLength = Number(o.maxLength) > 0 ? Number(o.maxLength) : 140; } catch (e) {}
        inp.value = o.defaultValue == null ? "" : String(o.defaultValue);
        try {
          inp.focus();
          if (inp.setSelectionRange) inp.setSelectionRange(inp.value.length, inp.value.length);
        } catch (e) {}
        if (o.success) nativeSetTimeout(function () { o.success({}); }, 0);
      },
      hide: function () {
        if (!input) return;
        try { input.blur(); } catch (e) {}
      },
      update: function (o) {
        if (!input || !o) return;
        input.value = o.value == null ? "" : String(o.value);
        try { if (input.setSelectionRange) input.setSelectionRange(input.value.length, input.value.length); } catch (e) {}
      },
      onInput: function (cb) { if (typeof cb === "function") handlers.Input.push(cb); },
      offInput: function (cb) {
        if (!cb) { handlers.Input.length = 0; return; }
        var i = handlers.Input.indexOf(cb); if (i >= 0) handlers.Input.splice(i, 1);
      },
      onConfirm: function (cb) { if (typeof cb === "function") handlers.Confirm.push(cb); },
      offConfirm: function (cb) {
        if (!cb) { handlers.Confirm.length = 0; return; }
        var i = handlers.Confirm.indexOf(cb); if (i >= 0) handlers.Confirm.splice(i, 1);
      },
      onComplete: function (cb) { if (typeof cb === "function") handlers.Complete.push(cb); },
      offComplete: function (cb) {
        if (!cb) { handlers.Complete.length = 0; return; }
        var i = handlers.Complete.indexOf(cb); if (i >= 0) handlers.Complete.splice(i, 1);
      }
    };
  })();

  // ---------- real browser capabilities for wx.* (audio unlock / clipboard / modal) ----------
  var audioUnlockBound = false;
  var audioUnlockedByGesture = false;
  var pendingAutoPlayCtxs = new Set();
  function bindAudioUnlockListeners() {
    if (audioUnlockBound) return;
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    audioUnlockBound = true;
    var handler = function () {
      audioUnlockedByGesture = true;
      try { window.removeEventListener("pointerdown", handler, true); } catch (e) {}
      try { window.removeEventListener("touchstart", handler, true); } catch (e) {}
      try { window.removeEventListener("keydown", handler, true); } catch (e) {}
      flushPendingAutoPlays();
    };
    try { window.addEventListener("pointerdown", handler, { capture: true, passive: true }); }
    catch (e) { try { window.addEventListener("pointerdown", handler, true); } catch (e2) {} }
    try { window.addEventListener("touchstart", handler, { capture: true, passive: true }); }
    catch (e) { try { window.addEventListener("touchstart", handler, true); } catch (e2) {} }
    try { window.addEventListener("keydown", handler, { capture: true, passive: true }); }
    catch (e) { try { window.addEventListener("keydown", handler, true); } catch (e2) {} }
  }
  function flushPendingAutoPlays() {
    var list = [];
    pendingAutoPlayCtxs.forEach(function (c) { list.push(c); });
    pendingAutoPlayCtxs.clear();
    for (var i = 0; i < list.length; i++) {
      try { if (list[i] && typeof list[i]._zhRetryAutoPlay === "function") list[i]._zhRetryAutoPlay(); } catch (e) {}
    }
  }

  var memoryClipboard = "";
  function wxInvokeCallback(opt, type, payload) {
    if (opt && typeof opt[type] === "function") {
      try { opt[type](payload); } catch (e) { console.log("@@ wx." + type + " callback error: " + e); }
    }
  }
  function wxCopyTextFallback(text) {
    try {
      if (typeof document === "undefined" || !document || !document.body || typeof document.createElement !== "function") return false;
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;";
      document.body.appendChild(ta);
      var ok = false;
      try {
        ta.focus();
        ta.select();
        if (typeof document.execCommand === "function") ok = !!document.execCommand("copy");
      } catch (e) { ok = false; }
      try { if (ta.parentNode) ta.parentNode.removeChild(ta); } catch (e) {}
      return ok;
    } catch (e) { return false; }
  }

  var wxModalSeq = 0;
  function wxEnsureModalStyle() {
    try {
      if (typeof document === "undefined" || !document || !document.head) return;
      if (document.getElementById && document.getElementById("zh-wx-modal-style")) return;
      var st = document.createElement("style");
      st.id = "zh-wx-modal-style";
      st.textContent = [
        ".zh-wx-modal{position:fixed;inset:0;z-index:100010;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.58);pointer-events:auto;font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif}",
        ".zh-wx-modal-box{width:min(86vw,360px);max-width:92vw;background:linear-gradient(180deg,#16303a,#0d1c24);border:1px solid rgba(111,224,207,.5);border-radius:14px;box-shadow:0 16px 44px rgba(0,0,0,.6);color:#effaf7;overflow:hidden}",
        ".zh-wx-modal-title{padding:16px 18px 4px;font-size:17px;font-weight:700;text-align:center;color:#d9fff8}",
        ".zh-wx-modal-content{padding:12px 18px 18px;font-size:14px;line-height:1.55;text-align:center;color:#d3e7e3;white-space:pre-wrap;word-break:break-word;max-height:52vh;overflow:auto}",
        ".zh-wx-modal-btns{display:flex;border-top:1px solid rgba(111,224,207,.22)}",
        ".zh-wx-modal-btn{flex:1;min-height:44px;border:0;background:transparent;color:#b8c4c2;font-size:15px;cursor:pointer;font-family:inherit;padding:10px 8px}",
        ".zh-wx-modal-btn+.zh-wx-modal-btn{border-left:1px solid rgba(111,224,207,.22)}",
        ".zh-wx-modal-btn:active{background:rgba(111,224,207,.12)}",
        ".zh-wx-modal-ok{color:#6fe0cf;font-weight:700}"
      ].join("\n");
      document.head.appendChild(st);
    } catch (e) {}
  }
  function wxShowModalDom(opt) {
    try {
      if (typeof document === "undefined" || !document || !document.body || typeof document.createElement !== "function") return false;
      wxEnsureModalStyle();
      var title = opt.title != null ? String(opt.title) : "";
      var content = opt.content != null ? String(opt.content) : "";
      var showCancel = opt.showCancel !== false;
      var confirmText = opt.confirmText != null ? String(opt.confirmText) : "确定";
      var cancelText = opt.cancelText != null ? String(opt.cancelText) : "取消";
      var confirmColor = opt.confirmColor != null ? String(opt.confirmColor) : "#6fe0cf";
      var cancelColor = opt.cancelColor != null ? String(opt.cancelColor) : "#b8c4c2";
      var overlay = document.createElement("div");
      overlay.className = "zh-wx-modal";
      overlay.id = "zh-wx-modal-" + (++wxModalSeq);
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      var box = document.createElement("div");
      box.className = "zh-wx-modal-box";
      if (title) {
        var titleEl = document.createElement("div");
        titleEl.className = "zh-wx-modal-title";
        titleEl.textContent = title;
        box.appendChild(titleEl);
      }
      var contentEl = document.createElement("div");
      contentEl.className = "zh-wx-modal-content";
      contentEl.textContent = content;
      box.appendChild(contentEl);
      var btns = document.createElement("div");
      btns.className = "zh-wx-modal-btns";
      var closed = false;
      function close(confirm) {
        if (closed) return;
        closed = true;
        try { if (typeof window.removeEventListener === "function") window.removeEventListener("keydown", onKeydown, true); } catch (e) {}
        try { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); } catch (e) {}
        var res = { confirm: !!confirm, cancel: showCancel ? !confirm : false, errMsg: "showModal:ok" };
        wxInvokeCallback(opt, "success", res);
        wxInvokeCallback(opt, "complete", res);
      }
      function onKeydown(e) {
        var k = (e && (e.key || e.keyCode)) || "";
        if (k === "Escape" || k === "Esc" || k === 27) {
          try { e.preventDefault && e.preventDefault(); } catch (x) {}
          close(false);
        }
      }
      if (showCancel) {
        var cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "zh-wx-modal-btn zh-wx-modal-cancel";
        cancelBtn.textContent = cancelText;
        if (cancelColor) cancelBtn.style.color = cancelColor;
        cancelBtn.addEventListener("click", function (ev) {
          try { ev && ev.stopPropagation && ev.stopPropagation(); } catch (x) {}
          close(false);
        });
        btns.appendChild(cancelBtn);
      }
      var okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "zh-wx-modal-btn zh-wx-modal-ok";
      okBtn.textContent = confirmText;
      if (confirmColor) okBtn.style.color = confirmColor;
      okBtn.addEventListener("click", function (ev) {
        try { ev && ev.stopPropagation && ev.stopPropagation(); } catch (x) {}
        close(true);
      });
      btns.appendChild(okBtn);
      box.appendChild(btns);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      try { if (typeof window.addEventListener === "function") window.addEventListener("keydown", onKeydown, true); } catch (e) {}
      return true;
    } catch (e) {
      return false;
    }
  }
  function wxShowUnsupportedToast(label, apiName, opt) {
    try { lpToast("网页运行版暂不支持" + label); } catch (e) {}
    var res = { errMsg: apiName + ":fail unsupported in web browser build" };
    nativeSetTimeout(function () {
      wxInvokeCallback(opt, "fail", res);
      wxInvokeCallback(opt, "complete", res);
    }, 0);
  }

  // ---------- wx API ----------
  var fontSeq = 0;
  var wx = {
    env: { USER_DATA_PATH: "/usr" },
    getSystemInfoSync: function () { return sys; },
    getDeviceInfo: function () { return { platform: "devtools", model: sys.model, system: sys.system }; },
    getAppBaseInfo: function () { return { SDKVersion: "3.0.0", language: "zh_CN", version: "8.0.0" }; },
    getWindowInfo: function () { return { windowWidth: W, windowHeight: H, windowTop: 0, pixelRatio: DPR, safeArea: sys.safeArea }; },
    getMenuButtonBoundingClientRect: function () { return { top: 8, left: W - 100, width: 90, height: 32, right: W - 10, bottom: 40 }; },
    getWindowCoordinateScale: function () { return 1; },
    setPreferredFramesPerSecond: function () { return 0; },
    getAccountInfoSync: function () { return { miniProgram: { appId: "wxlocal", envVersion: "develop" }, plugin: {} }; },
    getLaunchOptionsSync: function () { return { scene: 1001, query: {}, referrerInfo: {} }; },
    getNetworkType: function (o) { if (o && o.success) o.success({ networkType: "wifi" }); },
    getStorageSync: function (k) { return store[k]; },
    setStorageSync: function (k, v) { store[k] = v; persist(); },
    clearStorageSync: function () { store = {}; persist(); },
    removeStorageSync: function (k) { delete store[k]; persist(); },
    getStorageInfoSync: function () { return { keys: Object.keys(store), currentSize: 0, limitSize: 10240 }; },
    setStorage: function (o) { if (o && o.key != null) { store[o.key] = o.data; persist(); if (o.success) o.success({}); } },
    createCanvas: function () { return mainCanvas ? newCanvasElement() : getMainCanvas(); },
    createImage: function () {
      var img = new NativeImage();
      img.crossOrigin = "anonymous";
      try { img.decoding = "async"; } catch (e) {}
      // Some engine paths set img.src directly from the CDN URL (bypassing
      // downloadFile); normalize hwcdn there as well, otherwise the browser
      // throws ERR_FAILED and the texture stays blank.
      try {
        var realSrc = "";
        Object.defineProperty(img, "src", {
          configurable: true,
          get: function () { return realSrc; },
          set: function (v) {
            realSrc = normalizeAssetUrl(v == null ? "" : v);
            if (realSrc) img.setAttribute("src", realSrc);
            else img.removeAttribute("src");
          }
        });
      } catch (e) {}
      return img;
    },
    createInnerAudioContext: function () {
      var a = new NativeAudio();
      // preload="none" never fetches the file, so canplay/loadedmetadata/error
      // never fire; the engine's AudioPlayer.loadNative then blocks on its 8s
      // timeout and TowerResourceAdapter.pumpUntilIdle stalls tower entry on
      // its 4s critical-load barrier. "metadata" fires loadedmetadata (mapped
      // to Canplay below) as soon as the header arrives.
      a.preload = "metadata";
      activeAudios.add(a);
      var desiredVolume = 1;
      var desiredMuted = false;
      var handlers = Object.create(null);
      function applyInnerMute() {
        try { a.muted = isGloballyMuted ? true : desiredMuted; } catch (e) {}
        try { a.volume = isGloballyMuted ? 0 : desiredVolume; } catch (e) {}
      }
      function on(name, cb) {
        if (typeof cb !== "function") return;
        (handlers[name] = handlers[name] || []).push(cb);
      }
      function off(name, cb) {
        var list = handlers[name];
        if (!list) return;
        if (!cb) { handlers[name] = []; return; }
        var i = list.indexOf(cb);
        if (i >= 0) list.splice(i, 1);
      }
      function emit(name, arg) {
        var list = handlers[name];
        if (!list) return;
        for (var i = 0; i < list.length; i++) {
          try { list[i](arg); } catch (e) { console.log("@@ audio callback error " + name + ": " + e); }
        }
      }
      a.addEventListener("play", function () { applyInnerMute(); emit("Play"); });
      a.addEventListener("pause", function () { emit("Pause"); });
      a.addEventListener("ended", function () { emit("Ended"); });
      a.addEventListener("error", function (e) {
        var code = 0;
        try { code = (a.error && a.error.code) || 0; } catch (x) {}
        emit("Error", { errMsg: "audio error", errCode: code });
      });
      a.addEventListener("timeupdate", function () { emit("TimeUpdate"); });
      a.addEventListener("canplay", function () { emit("Canplay"); });
      a.addEventListener("loadedmetadata", function () { emit("Canplay"); });
      a.addEventListener("seeking", function () { emit("Seeking"); });
      a.addEventListener("seeked", function () { emit("Seeked"); });
      a.addEventListener("waiting", function () { emit("Waiting"); });
      var destroyed = false;
      var wantPlaying = false;
      var pendingUnlock = false;
      function clearPendingUnlock() {
        pendingUnlock = false;
        try { pendingAutoPlayCtxs.delete(ctx); } catch (e) {}
      }
      function handlePlayBlocked(e, retryAttempt) {
        var msg = String((e && e.message) || e || "audio play blocked");
        if (!audioUnlockedByGesture && !retryAttempt) {
          // Browser autoplay policy blocked playback before the first user
          // gesture; keep the instance pending and retry after pointer/touch/key.
          pendingUnlock = true;
          try { pendingAutoPlayCtxs.add(ctx); } catch (x) {}
          bindAudioUnlockListeners();
          return;
        }
        clearPendingUnlock();
        emit("Error", { errMsg: msg, errCode: -1 });
      }
      function attemptPlay(retryAttempt) {
        if (destroyed || !wantPlaying) return;
        if (pageHidden) return;
        applyInnerMute();
        var p = null;
        try {
          p = a.play();
        } catch (e) {
          handlePlayBlocked(e, !!retryAttempt);
          return;
        }
        if (p && typeof p.then === "function") {
          p.then(function () {
            clearPendingUnlock();
          }, function (e) {
            handlePlayBlocked(e, !!retryAttempt);
          });
        } else {
          clearPendingUnlock();
        }
      }
      var ctx = {
        _desiredVolume: 1,
        _desiredMuted: false,
        _zhApplyMute: applyInnerMute,
        _zhRetryAutoPlay: function () {
          if (destroyed || !wantPlaying || !pendingUnlock) return;
          attemptPlay(true);
        },
        get src() { return a.src; },
        set src(v) { try { a.src = v ? fsUrl(v) : ""; } catch (e) {} },
        get loop() { return a.loop; },
        set loop(v) { a.loop = !!v; },
        get volume() { return desiredVolume; },
        set volume(v) {
          desiredVolume = Math.max(0, Math.min(1, Number(v) || 0));
          ctx._desiredVolume = desiredVolume;
          applyInnerMute();
        },
        get muted() { return desiredMuted; },
        set muted(v) {
          desiredMuted = !!v;
          ctx._desiredMuted = desiredMuted;
          applyInnerMute();
        },
        get paused() { return a.paused; },
        get duration() { return a.duration || 0; },
        get currentTime() { return a.currentTime || 0; },
        set currentTime(v) { try { a.currentTime = Math.max(0, Number(v) || 0); } catch (e) {} },
        get buffered() { return a.buffered ? a.buffered.length : 0; },
        autoplay: false,
        obeyMuteSwitch: false,
        play: function () {
          wantPlaying = true;
          attemptPlay(false);
        },
        pause: function () {
          wantPlaying = false;
          clearPendingUnlock();
          try { a.pause(); } catch (e) {}
        },
        stop: function () {
          wantPlaying = false;
          clearPendingUnlock();
          try { a.pause(); a.currentTime = 0; } catch (e) {}
          emit("Stop");
        },
        seek: function (t) { try { a.currentTime = Math.max(0, Number(t) || 0); } catch (e) {} },
        destroy: function () {
          destroyed = true;
          wantPlaying = false;
          clearPendingUnlock();
          wxInnerAudioInstances.delete(ctx);
          activeAudios.delete(a);
          handlers = Object.create(null);
          try { a.pause(); a.removeAttribute("src"); a.load(); } catch (e) {}
        },
        onPlay: function (cb) { on("Play", cb); },
        offPlay: function (cb) { off("Play", cb); },
        onEnded: function (cb) { on("Ended", cb); },
        offEnded: function (cb) { off("Ended", cb); },
        onError: function (cb) { on("Error", cb); },
        offError: function (cb) { off("Error", cb); },
        onCanplay: function (cb) { on("Canplay", cb); },
        offCanplay: function (cb) { off("Canplay", cb); },
        onWaiting: function (cb) { on("Waiting", cb); },
        offWaiting: function (cb) { off("Waiting", cb); },
        onSeeking: function (cb) { on("Seeking", cb); },
        offSeeking: function (cb) { off("Seeking", cb); },
        onSeeked: function (cb) { on("Seeked", cb); },
        offSeeked: function (cb) { off("Seeked", cb); },
        onTimeUpdate: function (cb) { on("TimeUpdate", cb); },
        offTimeUpdate: function (cb) { off("TimeUpdate", cb); },
        onPause: function (cb) { on("Pause", cb); },
        offPause: function (cb) { off("Pause", cb); },
        onStop: function (cb) { on("Stop", cb); },
        offStop: function (cb) { off("Stop", cb); }
      };
      wxInnerAudioInstances.add(ctx);
      applyInnerMute();
      return ctx;
    },
    createVideo: function () {
      var v = nativeCreateElement("video");
      try { trackMediaElement(v); } catch (e) {}
      v.playsInline = true;
      try { v.setAttribute("playsinline", ""); } catch (e) {}
      v.style.cssText = "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:100%;height:100%;object-fit:contain;background:#000;z-index:100003;display:none;";
      try { nativeBody.appendChild(v); } catch (e) {}
      var handlers = Object.create(null);
      var playTimer = 0;
      function clearPlayTimer() {
        if (playTimer) { nativeClearTimeout(playTimer); playTimer = 0; }
      }
      function armPlayTimer() {
        clearPlayTimer();
        // If the video file is absent or autoplay is blocked, do not leave the
        // game UI waiting for an ended event forever. Report and advance.
        playTimer = nativeSetTimeout(function () {
          playTimer = 0;
          if (visible && v.paused) {
            emit("Error", { errMsg: "video play timeout" });
            emit("Ended", {});
          }
        }, 8000);
      }
      function on(name, cb) {
        if (typeof cb !== "function") return;
        (handlers[name] = handlers[name] || []).push(cb);
      }
      function off(name, cb) {
        var list = handlers[name];
        if (!list) return;
        if (!cb) { handlers[name] = []; return; }
        var i = list.indexOf(cb);
        if (i >= 0) list.splice(i, 1);
      }
      function emit(name, arg) {
        var list = handlers[name];
        if (!list) return;
        for (var i = 0; i < list.length; i++) {
          try { list[i](arg); } catch (e) { console.log("@@ video callback error " + name + ": " + e); }
        }
      }
      v.addEventListener("play", function () { clearPlayTimer(); emit("Play"); });
      v.addEventListener("ended", function () { clearPlayTimer(); emit("Ended"); });
      v.addEventListener("pause", function () { clearPlayTimer(); emit("Pause"); });
      v.addEventListener("timeupdate", function () { emit("TimeUpdate"); });
      v.addEventListener("canplay", function () { ready = true; if (wantVisible) v.style.display = "block"; emit("Canplay"); });
      v.addEventListener("loadedmetadata", function () { ready = true; if (wantVisible) v.style.display = "block"; emit("Canplay"); });
      v.addEventListener("waiting", function () { emit("Waiting"); });
      v.addEventListener("error", function () {
        clearPlayTimer();
        ready = false;
        v.style.display = "none";
        var code = 0;
        try { code = (v.error && v.error.code) || 0; } catch (x) {}
        emit("Error", { errMsg: "video error", errCode: code });
        // Web build has no native video bundle for some cutscenes; advance the
        // flow instead of leaving the first-pay/story panel waiting forever.
        emit("Ended", {});
      });
      var visible = false;
      var wantVisible = false;
      var ready = false;
      var declaredSrc = "";
      var api = {
        get src() { return declaredSrc; },
        set src(x) {
          declaredSrc = x == null ? "" : String(x);
          ready = false;
          if (!wantVisible) v.style.display = "none";
          try { v.src = declaredSrc ? fsUrl(declaredSrc) : ""; } catch (e) {}
        },
        get currentTime() { return v.currentTime || 0; },
        set currentTime(t) { try { v.currentTime = Math.max(0, Number(t) || 0); } catch (e) {} },
        get duration() { return isFinite(v.duration) ? v.duration : 0; },
        get paused() { return v.paused; },
        get loop() { return v.loop; }, set loop(x) { v.loop = !!x; },
        get muted() { return v.muted; }, set muted(x) { v.muted = !!x; },
        get volume() { return v.volume; }, set volume(x) { v.volume = Math.max(0, Math.min(1, Number(x) || 0)); },
        get playbackRate() { return v.playbackRate; }, set playbackRate(x) { v.playbackRate = Number(x) || 1; },
        get width() { return visible ? (v.clientWidth || W) : 0; },
        set width(x) { if (Number(x) > 0) api.show(); else api.hide(); },
        autoplay: false,
        controls: false,
        showCenterPlayBtn: false,
        show: function () { wantVisible = true; visible = true; if (ready) v.style.display = "block"; },
        hide: function () { wantVisible = false; visible = false; v.style.display = "none"; clearPlayTimer(); },
        play: function () {
          armPlayTimer();
          try { applyMediaElementMute(v); } catch (e) {}
          try {
            var p = v.play();
            if (p && p.catch) p.catch(function (e) {
              // Autoplay may be blocked before a user gesture; report it instead
              // of leaving the UI waiting forever.
              clearPlayTimer();
              emit("Error", { errMsg: String((e && e.message) || e) });
            });
          } catch (e) { clearPlayTimer(); emit("Error", { errMsg: String((e && e.message) || e) }); }
        },
        pause: function () { try { v.pause(); } catch (e) {} },
        stop: function () { clearPlayTimer(); try { v.pause(); v.currentTime = 0; } catch (e) {} },
        seek: function (t) { try { v.currentTime = Math.max(0, Number(t) || 0); } catch (e) {} },
        requestFullScreen: function () { try { v.requestFullscreen && v.requestFullscreen(); } catch (e) {} },
        exitFullScreen: function () { try { nativeDocument.exitFullscreen && nativeDocument.exitFullscreen(); } catch (e) {} },
        destroy: function () {
          clearPlayTimer();
          try { trackedMediaElements.delete(v); } catch (e) {}
          handlers = Object.create(null);
          try {
            v.pause();
            v.removeAttribute("src");
            v.load();
            if (v.parentNode) v.parentNode.removeChild(v);
          } catch (e) {}
        },
        onPlay: function (cb) { on("Play", cb); }, offPlay: function (cb) { off("Play", cb); },
        onEnded: function (cb) { on("Ended", cb); }, offEnded: function (cb) { off("Ended", cb); },
        onPause: function (cb) { on("Pause", cb); }, offPause: function (cb) { off("Pause", cb); },
        onTimeUpdate: function (cb) { on("TimeUpdate", cb); }, offTimeUpdate: function (cb) { off("TimeUpdate", cb); },
        onError: function (cb) { on("Error", cb); }, offError: function (cb) { off("Error", cb); },
        onWaiting: function (cb) { on("Waiting", cb); }, offWaiting: function (cb) { off("Waiting", cb); },
        onCanplay: function (cb) { on("Canplay", cb); }, offCanplay: function (cb) { off("Canplay", cb); }
      };
      return api;
    },
    createVideoContext: function (id) {
      function find() {
        try { return nativeGetById(id); } catch (e) { return null; }
      }
      return {
        play: function () { var v = find(); if (v && v.play) { try { var p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {} } },
        pause: function () { var v = find(); if (v && v.pause) { try { v.pause(); } catch (e) {} } },
        stop: function () { var v = find(); if (v) { try { v.pause(); v.currentTime = 0; } catch (e) {} } },
        seek: function (t) { var v = find(); if (v) { try { v.currentTime = Math.max(0, Number(t) || 0); } catch (e) {} } },
        requestFullScreen: function (o) { var v = find(); if (v && v.requestFullscreen) { try { v.requestFullscreen(); } catch (e) {} } },
        exitFullScreen: function () { try { nativeDocument.exitFullscreen && nativeDocument.exitFullscreen(); } catch (e) {} },
        showStatusBar: function () {}, hideStatusBar: function () {}
      };
    },
    connectSocket: function (o) {
      // Offline harness smoke tests (?nosocket=1) must not create a second game
      // session on 5300; it would kick the verifier's single-client session.
      if (query.nosocket === "1") {
        console.log("@@ connectSocket disabled by nosocket=1");
        var dummy = {
          send: function () {}, close: function () {},
          onOpen: function () {}, onMessage: function () {}, onClose: function () {}, onError: function () {}
        };
        if (o && o.success) nativeSetTimeout(function () { o.success({ socketTask: dummy }); }, 0);
        return dummy;
      }
      var targetUrl = rewriteLocalHost(o.url);
      console.log("@@ connectSocket " + targetUrl);
      var ws = new NativeWebSocket(targetUrl);
      ws.binaryType = "arraybuffer";
      var opened = false;
      var closed = null;
      var openQ = [];
      var msgQ = [];
      var msgCbs = [];
      var closeCbs = [];
      ws.addEventListener("open", function () {
        opened = true;
        window.__zhSocketOpen = true;
        var q = openQ; openQ = [];
        for (var i = 0; i < q.length; i++) q[i]({});
      });
      ws.addEventListener("message", function (e) {
        if (msgCbs.length) {
          for (var i = 0; i < msgCbs.length; i++) msgCbs[i]({ data: e.data });
        } else {
          msgQ.push(e.data);
        }
      });
      ws.addEventListener("close", function (e) {
        closed = { code: e.code, reason: e.reason };
        window.__zhSocketOpen = false;
        for (var i = 0; i < closeCbs.length; i++) closeCbs[i](closed);
      });
      ws.addEventListener("error", function (e) { window.__zhSocketOpen = false; console.log("@@ socket error " + String((e && e.message) || e)); });
      var task = {
        send: function (opt) { try { ws.send(opt && opt.data); } catch (e) {} },
        close: function () { try { ws.close(); } catch (e) {} },
        onOpen: function (cb) { if (opened) cb({}); else openQ.push(cb); },
        onMessage: function (cb) {
          msgCbs.push(cb);
          while (msgQ.length) cb({ data: msgQ.shift() });
        },
        onClose: function (cb) { if (closed) cb(closed); else closeCbs.push(cb); },
        onError: function (cb) { ws.addEventListener("error", function (e) { cb({ errMsg: String((e && e.message) || e) }); }); }
      };
      if (o.success) nativeSetTimeout(function () { o.success({ socketTask: task }); }, 0);
      return task;
    },
    loadSubpackage: function (o) {
      var name = o && o.name;
      console.log("[loadSubpackage] " + name);
      var task = { onProgressUpdate: function () {} };
      if (name === "leviathan_wasm") {
        // The mini-game bootstrap loads leviathan.js only when WX_API_LEVEL is
        // 1. The devtools platform reports 2 -> wx.createWorker(), which the
        // browser cannot provide, so every Leviathan video timed out with
        // "WASM初始化超时" / "destroy response timeout". Register the wrapper
        // module first, then force the single-thread wasm path.
        var lv = nativeCreateElement("script");
        lv.src = "subpackages/leviathan_wasm/game.js?v=" + BUILD_TAG;
        lv.onload = function () {
          window.WX_API_LEVEL = 1;
          console.log("[loadSubpackage ok] " + name + " (single-thread wasm)");
          if (o && o.success) o.success({});
        };
        lv.onerror = function () {
          console.log("[loadSubpackage fail] " + name);
          if (o && o.fail) o.fail({ errMsg: "leviathan_wasm load failed" });
        };
        nativeHead.appendChild(lv);
        return task;
      }
      if (name && /Script$/.test(name)) {
        loadScriptBundle(name, o);
        return task;
      }
      if (!name || name === "engine" || name === "framework" || name === "main_game") {
        if (name === "engine") installLocalRegenerator();
        hookSystemRegister();
        var s = nativeCreateElement("script");
        s.src = "subpackages/" + name + "/game.js?v=" + BUILD_TAG;
        s.onload = function () {
          console.log("[loadSubpackage ok] " + name);
          hookSystemRegister();
          if (name === "engine") {
            installLocalRegenerator();
            nativeSetTimeout(function () { hookSystemRegister(); patchCocosRuntime(); }, 0);
          } else if (name === "main_game") {
            patchCocosRuntime();
            window.__zhMainGameReady = true;
            patchLoginPanelServerLabel();
          }
          if (o && o.success) o.success({});
        };
        s.onerror = function () {
          console.log("[loadSubpackage fail] " + name);
          if (o && o.fail) o.fail({ errMsg: "loadSubpackage fail " + name });
        };
        nativeHead.appendChild(s);
        return task;
      }
      preloadAssetBundle(name, o);
      return task;
    },
    getFileSystemManager: function () {
      return {
        readFileSync: function (p, enc) {
          var encoding = enc;
          if (enc && typeof enc === "object") encoding = enc.encoding || enc.encodingType;
          var key = String(p).replace(/^\/+/, "");
          var utf8 = (encoding === "utf8" || encoding === "utf-8");
          if (Object.prototype.hasOwnProperty.call(textCache, key)) {
            var t = textCache[key];
            return utf8 ? t : sharedTextEncoder.encode(t).buffer;
          }
          if (key.indexOf("usr/") === 0) {
            logOnce("usr:" + key, "@@ readFileSync optional user file missing: " + key);
            if (utf8) return key.slice(-5) === ".json" ? "[]" : "";
            return new ArrayBuffer(0);
          }
          // Fallback sync fetch if a previously evicted large manifest JSON is requested again.
          if (textCacheEvicted && /\.json$/i.test(key)) {
            try {
              var xhr = new NativeXHR();
              xhr.open("GET", "/" + key, false);
              xhr.send(null);
              if (xhr.status >= 200 && xhr.status < 300) {
                var txt = xhr.responseText || "";
                return utf8 ? txt : sharedTextEncoder.encode(txt).buffer;
              }
            } catch (e) {}
          }
          logOnce("sync:" + key, "@@ readFileSync missing: " + key);
          return utf8 ? "" : new ArrayBuffer(0);
        },
        readFile: function (o) {
          var utf8 = (o.encoding === "utf8" || o.encoding === "utf-8");
          var rawPath = String(o.filePath || "");
          var key = rawPath.replace(/^\/+/, "");
          if (Object.prototype.hasOwnProperty.call(textCache, key)) {
            if (utf8) {
              if (o.success) o.success({ data: textCache[key] });
            } else {
              var bytes = sharedTextEncoder.encode(textCache[key]);
              if (o.success) o.success({ data: bytes.buffer });
            }
            return;
          }
          var url = fsUrl(rawPath);
          var isRemote = /^https?:/i.test(url);
          fetch(url)
            .then(function (r) {
              if (!r.ok && isRemote) throw new Error("http " + r.status);
              return utf8 ? r.text() : r.arrayBuffer();
            })
            .then(function (data) { if (o.success) o.success({ data: data }); })
            .catch(function (e) {
              var msg = String((e && e.message) || e);
              logOnce("async:" + key, "@@ readFile missing: " + key + " (" + msg + ")");
              if (isRemote && o.fail) o.fail({ errMsg: msg });
              else if (o.success) o.success({ data: utf8 ? "" : new ArrayBuffer(0) });
            });
        },
        accessSync: function () {},
        access: function (o) { if (o && o.success) o.success({}); },
        stat: function (o) { if (o && o.success) o.success({ stats: { size: 0, isFile: function () { return true; }, isDirectory: function () { return false; } } }); },
        mkdir: function (o) { if (o && o.success) o.success({}); },
        rmdir: function (o) { if (o && o.success) o.success({}); },
        unlink: function (o) { if (o && o.success) o.success({}); },
        readdir: function (o) { if (o && o.success) o.success({ files: [] }); },
        writeFile: function (o) { if (o && o.success) o.success({}); },
        appendFile: function (o) { if (o && o.success) o.success({}); },
        copyFile: function (o) { if (o && o.success) o.success({}); },
        rename: function (o) { if (o && o.success) o.success({}); },
        rm: function (o) { if (o && o.success) o.success({}); },
        statSync: function () { return { size: 0, isFile: function () { return true; }, isDirectory: function () { return false; } }; },
        mkdirSync: function () {},
        rmdirSync: function () {},
        rmSync: function () {},
        unlinkSync: function () {},
        writeFileSync: function () {},
        appendFileSync: function () {},
        copyFileSync: function () {},
        renameSync: function () {},
        readdirSync: function () { return []; }
      };
    },
    // Pass remote URLs straight through instead of creating unrevoked Blob URLs.
    // Browser HTTP disk cache handles caching natively with zero Blob RAM leaks.
    downloadFile: function (o) {
      var u = normalizeAssetUrl(o && o.url ? o.url : "");
      if (o && o.success) {
        nativeSetTimeout(function () { o.success({ statusCode: 200, tempFilePath: u }); }, 0);
      }
      return { onProgressUpdate: function () {} };
    },
    loadFont: function (path) {
      var name = "zhxf_font_" + (++fontSeq);
      try {
        if (window.FontFace && nativeDocument.fonts) {
          var face = new window.FontFace(name, "url('" + fsUrl(path) + "')");
          nativeDocument.fonts.add(face);
          if (face.load) face.load().catch(function () {});
        }
      } catch (e) {}
      return name;
    },
    request: function (o) {
      o = o || {};
      var url = normalizeAssetUrl(o.url || "");
      var method = String(o.method || "GET").toUpperCase();
      var headers = {};
      if (o.header) { for (var hk in o.header) headers[hk] = o.header[hk]; }
      var body;
      if (o.data !== undefined && o.data !== null && method !== "GET" && method !== "HEAD") {
        if (typeof o.data === "string" || o.data instanceof ArrayBuffer ||
            (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(o.data))) {
          body = o.data;
        } else {
          body = JSON.stringify(o.data);
          if (!headers["content-type"] && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
        }
      }
      var controller = null, timer = 0, done = false;
      if (typeof AbortController === "function") controller = new AbortController();
      var opts = { method: method, headers: headers };
      if (body !== undefined) opts.body = body;
      if (controller) opts.signal = controller.signal;
      var timeoutMs = Number(o.timeout) || 0;
      if (timeoutMs > 0) {
        timer = nativeSetTimeout(function () { try { controller && controller.abort(); } catch (e) {} }, timeoutMs);
      }
      function finish(fn, val) {
        if (done) return;
        done = true;
        if (timer) nativeClearTimeout(timer);
        try { if (fn) fn(val); } catch (e) { console.log("@@ wx.request callback error: " + ((e && e.stack) || e)); }
      }
      (nativeFetch || window.fetch)(url, opts).then(function (r) {
        var respHeaders = {};
        try { r.headers.forEach(function (v, k) { respHeaders[k] = v; }); } catch (e) {}
        if (o.responseType === "arraybuffer") {
          return r.arrayBuffer().then(function (data) {
            return { statusCode: r.status, data: data, header: respHeaders };
          });
        }
        return r.text().then(function (text) {
          var data = text;
          // WeChat defaults dataType to "json" and parses the response. The
          // engine's XHR adapter explicitly passes "other" to get raw text;
          // ChatCocos parses responseText itself, so keep that path as text.
          var dataType = o.dataType || "json";
          if (dataType !== "text" && dataType !== "other") {
            try { data = JSON.parse(text); } catch (e) { data = text; }
          }
          return { statusCode: r.status, data: data, header: respHeaders };
        });
      }).then(function (res) {
        finish(o.success, res);
      }).catch(function (e) {
        finish(o.fail, { errMsg: String((e && e.message) || e) });
      });
      return {
        abort: function () {
          done = true;
          if (timer) nativeClearTimeout(timer);
          try { controller && controller.abort(); } catch (e) {}
        }
      };
    },
    onTouchStart: function (cb) { bindTouch("touchstart", cb); },
    onTouchMove: function (cb) { bindTouch("touchmove", cb); },
    onTouchEnd: function (cb) { bindTouch("touchend", cb); },
    onTouchCancel: function (cb) { bindTouch("touchcancel", cb); },
    offTouchStart: function () {}, offTouchMove: function () {}, offTouchEnd: function () {},
    onMouseDown: function (cb) {
      if (isMobileDevice) return;
      nativeWindowAdd("mousedown", function (e) { if (e.target !== getMainCanvas()) return; markUserInput(); var c = canvasRect(getMainCanvas()); cb({ x: e.clientX - c.left, y: e.clientY - c.top, button: e.button }); });
    },
    onMouseUp: function (cb) {
      if (isMobileDevice) return;
      nativeWindowAdd("mouseup", function (e) { if (e.target !== getMainCanvas()) return; var c = canvasRect(getMainCanvas()); cb({ x: e.clientX - c.left, y: e.clientY - c.top, button: e.button }); });
    },
    onMouseMove: function (cb) {
      if (isMobileDevice) return;
      nativeWindowAdd("mousemove", function (e) { if (e.target !== getMainCanvas()) return; var c = canvasRect(getMainCanvas()); cb({ x: e.clientX - c.left, y: e.clientY - c.top }); });
    },
    onWheel: function (cb) {
      if (isMobileDevice) return;
      nativeWindowAdd("wheel", function (e) { if (e.target !== getMainCanvas()) return; markUserInput(); var c = canvasRect(getMainCanvas()); cb({ deltaX: e.deltaX, deltaY: e.deltaY, x: e.clientX - c.left, y: e.clientY - c.top }); });
    },
    onKeyDown: function (cb) { nativeWindowAdd("keydown", function (e) { markUserInput(); cb({ key: e.key, keyCode: e.keyCode }); }); },
    onKeyUp: function (cb) { nativeWindowAdd("keyup", function (e) { cb({ key: e.key, keyCode: e.keyCode }); }); },
    showKeyboard: keyboardBridge.show,
    hideKeyboard: keyboardBridge.hide,
    updateKeyboard: keyboardBridge.update,
    onKeyboardInput: keyboardBridge.onInput,
    offKeyboardInput: keyboardBridge.offInput,
    onKeyboardConfirm: keyboardBridge.onConfirm,
    offKeyboardConfirm: keyboardBridge.offConfirm,
    onKeyboardComplete: keyboardBridge.onComplete,
    offKeyboardComplete: keyboardBridge.offComplete,
    onKeyboardHeightChange: function () {}, offKeyboardHeightChange: function () {},
    onShow: function (cb) { if (typeof cb === "function") showCbs.push(cb); },
    onHide: function (cb) { if (typeof cb === "function") hideCbs.push(cb); },
    onAppShow: function (cb) { if (typeof cb === "function") showCbs.push(cb); },
    onAppHide: function (cb) { if (typeof cb === "function") hideCbs.push(cb); },
    onError: function () {}, onUnhandledRejection: function () {},
    onWindowStateChange: function () {}, onNetworkStatusChange: function () {},
    onWindowResize: function (cb) { if (typeof cb === "function") resizeCbs.push(cb); },
    offWindowResize: function (cb) {
      if (!cb) { resizeCbs.length = 0; return; }
      var i = resizeCbs.indexOf(cb);
      if (i >= 0) resizeCbs.splice(i, 1);
    },
    onNetworkWeakChange: function () {}, offNetworkWeakChange: function () {},
    onMemoryWarning: function () {},
    onAccelerometerChange: function () {}, startAccelerometer: function () {}, stopAccelerometer: function () {}, offAccelerometerChange: function () {},
    onDeviceOrientationChange: function () {},
    login: function (o) { if (o && o.success) o.success({ code: "local_code" }); },
    getSetting: function (o) { if (o && o.success) o.success({ authSetting: {} }); },
    getUserInfo: function (o) { if (o && o.success) o.success({ userInfo: { nickName: "本地", avatarUrl: "" } }); },
    authorize: function (o) { if (o && o.success) o.success({}); },
    showLoading: function () {}, hideLoading: function () {},
    showModal: function (o) {
      var opt = o || {};
      if (wxShowModalDom(opt)) return;
      // DOM not ready: degrade safely without silently auto-confirming.
      var fallback = { confirm: false, cancel: true, errMsg: "showModal:fail dom not ready" };
      nativeSetTimeout(function () {
        wxInvokeCallback(opt, "fail", fallback);
        wxInvokeCallback(opt, "complete", fallback);
      }, 0);
    },
    showShareMenu: function () {}, onShareAppMessage: function () {}, onAddToFavorites: function () {},
    navigateToMiniProgram: function (o) {
      wxShowUnsupportedToast("跳转外部小程序", "navigateToMiniProgram", o);
    },
    exitMiniProgram: function () {},
    restartMiniProgram: function () {
      try { if (typeof window.__zhFlushStorage === "function") window.__zhFlushStorage(); } catch (e) {}
      try { location.reload(); } catch (e) {}
    },
    setClipboardData: function (o) {
      var opt = o || {};
      var text = opt.data == null ? "" : String(opt.data);
      memoryClipboard = text;
      var finished = false;
      function finish(ok) {
        if (finished) return;
        finished = true;
        var res = { errMsg: ok ? "setClipboardData:ok" : "setClipboardData:fail" };
        if (ok) wxInvokeCallback(opt, "success", res);
        else wxInvokeCallback(opt, "fail", res);
        wxInvokeCallback(opt, "complete", res);
      }
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          var p = navigator.clipboard.writeText(text);
          if (p && typeof p.then === "function") {
            p.then(function () { finish(true); }, function () { finish(wxCopyTextFallback(text)); });
            return;
          }
        }
      } catch (e) {}
      finish(wxCopyTextFallback(text));
    },
    getClipboardData: function (o) {
      var opt = o || {};
      var finished = false;
      function finish(val) {
        if (finished) return;
        finished = true;
        memoryClipboard = val == null ? "" : String(val);
        var res = { data: memoryClipboard, errMsg: "getClipboardData:ok" };
        wxInvokeCallback(opt, "success", res);
        wxInvokeCallback(opt, "complete", res);
      }
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.readText === "function") {
          var p = navigator.clipboard.readText();
          if (p && typeof p.then === "function") {
            p.then(function (text) { finish(text == null ? memoryClipboard : text); }, function () { finish(memoryClipboard); });
            return;
          }
        }
      } catch (e) {}
      finish(memoryClipboard);
    },
    vibrateShort: function () {}, vibrateLong: function () {}, triggerGC: function () {},
    setKeepScreenOn: function () {}, reportScene: function () {},
    createWorker: function () {
      var noop = function () {};
      return { postMessage: noop, onMessage: noop, terminate: noop, onProcessKilled: noop };
    },
    getOpenDataContext: function () { return { postMessage: function () {} }; },
    createUserInfoButton: function () { return { show: function () {}, hide: function () {}, destroy: function () {}, onTap: function () {} }; },
    getUpdateManager: function () { return { onCheckForUpdate: function () {}, onUpdateReady: function () {}, onUpdateFailed: function () {}, applyUpdate: function () {} }; },
    getGameClubData: function () {}, getDeviceBenchmarkInfo: function () {}, getDirectAdStatusSync: function () { return 0; },
    onDirectAdStatusChange: function () {},
    createRewardedVideoAd: function (opts) {
      var closeCbs = [];
      var errorCbs = [];
      var loadCbs = [];
      var showing = false;
      function emit(list, arg) {
        for (var i = 0; i < list.length; i++) {
          try { list[i](arg); } catch (e) { console.log("@@ rewarded ad callback error: " + e); }
        }
      }
      return {
        load: function () {
          nativeSetTimeout(function () { emit(loadCbs, {}); }, 0);
          return Promise.resolve();
        },
        show: function () {
          // Single-player web build has no real ad network. Grant the reward
          // path deterministically so "watch ad" flows never hang on a callback
          // that never fires, and log it once for transparency.
          if (!showing) {
            showing = true;
            logOnce("rewarded-ad", "@@ rewarded video: single-player mode, treating ad as completed");
          }
          nativeSetTimeout(function () {
            showing = false;
            emit(closeCbs, { isEnded: true });
          }, 80);
          return Promise.resolve();
        },
        onClose: function (cb) { if (typeof cb === "function") closeCbs.push(cb); },
        offClose: function (cb) {
          if (!cb) { closeCbs.length = 0; return; }
          var i = closeCbs.indexOf(cb); if (i >= 0) closeCbs.splice(i, 1);
        },
        onError: function (cb) { if (typeof cb === "function") errorCbs.push(cb); },
        offError: function (cb) {
          if (!cb) { errorCbs.length = 0; return; }
          var i = errorCbs.indexOf(cb); if (i >= 0) errorCbs.splice(i, 1);
        },
        onLoad: function (cb) { if (typeof cb === "function") loadCbs.push(cb); },
        offLoad: function (cb) {
          if (!cb) { loadCbs.length = 0; return; }
          var i = loadCbs.indexOf(cb); if (i >= 0) loadCbs.splice(i, 1);
        },
        destroy: function () { closeCbs.length = 0; errorCbs.length = 0; loadCbs.length = 0; }
      };
    },
    createPageManager: function () { return { getCurrentPage: function () { return { route: "game" }; } }; },
    createSharedArrayBuffer: function (n) { try { return new SharedArrayBuffer(n); } catch (e) { return null; } },
    requestMidasPaymentGameItem: function (o) { if (o && o.fail) o.fail({ errCode: -1 }); },
    requestMerchantTransfer: function (o) { if (o && o.fail) o.fail({ errCode: -1 }); },
    requestSubscribeMessage: function (o) { if (o && o.fail) o.fail({ errCode: -1 }); },
    openSetting: function (o) { if (o && o.success) o.success({ authSetting: {} }); },
    openCustomerServiceConversation: function (o) {
      wxShowUnsupportedToast("打开客服会话", "openCustomerServiceConversation", o);
    },
    previewImage: function () {},
    saveFile: function (o) { if (o && o.fail) o.fail({}); }
  };
  window.wx = wx;

  // ---------- animation frame with FPS cap, idle step-down & visibility pause ----------
  var explicitFps = (query.fps !== undefined && query.fps !== "");
  var RAF_FPS = explicitFps ? parseFloat(query.fps) : profile.fps;
  if (!isFinite(RAF_FPS) || RAF_FPS < 0) RAF_FPS = 0;
  var IDLE_AFTER_MS = 8000;
  var rafSeq = 0;
  var rafStates = new Map();
  var rafQueue = [];
  var rafPumpHandle = 0;
  var rafNext = 0;
  var fpsFrames = 0;
  var fpsLastSample = nowMs();

  function currentFrameMs(now) {
    // Keep full 60Hz pacing during initial boot so Cocos FrameWorkBudget / sliced
    // language map loading finish as fast as possible; apply target/idle caps after boot.
    if (!bootCleanupDone && !explicitFps) return 1000 / 60;
    if (RAF_FPS > 0) {
      if (!explicitFps && profile.idleFps > 0 && (now - lastUserInputMs) > IDLE_AFTER_MS) {
        return 1000 / profile.idleFps;
      }
      return 1000 / RAF_FPS;
    }
    var rate = (window.cc && window.cc.game && window.cc.game.frameRate) || 60;
    return 1000 / (rate > 0 ? rate : 60);
  }
  function rafPump(ts) {
    rafPumpHandle = 0;
    if (pageHidden) return;
    var now = nowMs();
    var frame = currentFrameMs(now);
    if (!rafNext) rafNext = now;
    if (now + 0.25 < rafNext) {
      rafPumpHandle = nativeRaf(rafPump);
      return;
    }
    rafNext += frame;
    if (rafNext < now - frame) rafNext = now + frame;

    fpsFrames++;
    if (now - fpsLastSample >= 1000) {
      perfStats.curFps = Math.round((fpsFrames * 1000) / (now - fpsLastSample));
      fpsFrames = 0;
      fpsLastSample = now;
    }

    var q = rafQueue;
    rafQueue = [];
    for (var i = 0; i < q.length; i++) {
      var id = q[i];
      var cb = rafStates.get(id);
      if (!cb) continue;
      rafStates.delete(id);
      try { cb(ts); } catch (e) { rethrowAsync(e); }
    }
    if (rafQueue.length && !rafPumpHandle && !pageHidden) rafPumpHandle = nativeRaf(rafPump);
  }
  window.requestAnimationFrame = function (cb) {
    var id = ++rafSeq;
    rafStates.set(id, cb);
    rafQueue.push(id);
    if (!rafPumpHandle && !pageHidden) rafPumpHandle = nativeRaf(rafPump);
    return id;
  };
  window.cancelAnimationFrame = function (id) {
    rafStates.delete(id);
  };

  // ---------- throttled manifest preload ----------
  function preloadText() {
    return fetch("manifest.json").then(function (r) { return r.json(); }).then(function (list) {
      if (!Array.isArray(list) || !list.length) return;
      var concurrency = isMobileDevice ? 6 : 10;
      var idx = 0;
      function worker() {
        if (idx >= list.length) return Promise.resolve();
        var p = list[idx++];
        // app-config.json changes between client batches; bypass the 5-minute
        // browser cache while keeping the plain textCache key for readFileSync.
        var url = (p === "app-config.json") ? (p + "?v=" + BUILD_TAG) : p;
        return fetch(url).then(function (r) { return r.text(); }).then(function (t) {
          textCache[p] = t;
        }).catch(function () {}).then(worker);
      }
      var workers = [];
      for (var i = 0; i < Math.min(concurrency, list.length); i++) workers.push(worker());
      return Promise.all(workers);
    }).catch(function () {});
  }
  window.__harnessReady = preloadText();

  // ---------- debug-only helper panel (quality + official entries) ----------
  // The old "本地功能" dock hard-coded a fake arena panel and covered the game's
  // left-edge buttons (the verifier confirmed task-entrance clicks were swallowed).
  // It is now only created with ?debug=1, folded into one corner button.
  var debugUiEnabled = query.debug === "1";
  var lpEls = {};
  var lpStyleInstalled = false;

  function lpEsc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function lpStyle() {
    if (lpStyleInstalled) return;
    lpStyleInstalled = true;
    var st = nativeCreateElement("style");
    st.id = "lp-style";
    st.textContent = [
      "#lp-debug-btn{position:fixed;right:10px;bottom:12px;z-index:99998;width:42px;height:42px;border-radius:50%;border:1px solid rgba(111,224,207,.75);background:rgba(12,42,40,.72);color:#d9fff8;font-size:20px;line-height:1;cursor:pointer;opacity:.55;padding:0}",
      "#lp-debug-btn:hover{opacity:1}",
      "#lp-overlay{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);font-family:system-ui,'Microsoft YaHei',sans-serif}",
      "#lp-panel{width:min(440px,90vw);max-height:82vh;overflow:auto;padding:16px 18px;border-radius:16px;border:2px solid #6fe0cf;color:#eafffb;background:linear-gradient(160deg,#2e7d73,#14504a);box-shadow:0 18px 50px rgba(0,0,0,.45)}",
      "#lp-head{display:flex;align-items:center;justify-content:space-between;font-size:18px;font-weight:700;margin-bottom:6px}",
      "#lp-close{border:0;background:transparent;color:#d9fff8;font-size:24px;line-height:1;cursor:pointer;padding:0}",
      ".lp-row{display:flex;justify-content:space-between;gap:14px;padding:9px 2px;border-bottom:1px dashed rgba(255,255,255,.18);font-size:14px}",
      ".lp-k{color:#9fded4;flex:0 0 auto}.lp-v{text-align:right;word-break:break-all}",
      ".lp-sec{margin:12px 0 4px;font-size:13px;color:#ffd76a;letter-spacing:1px}",
      ".lp-note{margin-top:14px;text-align:center;font-size:11px;opacity:.65}",
      ".lp-qgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0 4px}",
      ".lp-qbtn,.lp-obtn{padding:10px 6px;border-radius:10px;border:1px solid rgba(255,255,255,.35);background:rgba(0,0,0,.22);color:#eafffb;font-size:13px;cursor:pointer;font-family:inherit}",
      ".lp-qbtn.active{border-color:#ffd76a;background:rgba(255,215,106,.24);color:#fff6d1;font-weight:700}",
      ".lp-obtns{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0 4px}",
      "#lp-toast{position:fixed;left:50%;bottom:12%;transform:translateX(-50%);z-index:100002;max-width:86vw;padding:10px 16px;border-radius:10px;background:rgba(20,60,56,.94);border:1px solid #6fe0cf;color:#eafffb;font:13px/1.5 system-ui,'Microsoft YaHei',sans-serif;display:none;text-align:center}"
    ].join("\n");
    nativeHead.appendChild(st);
  }

  function lpToast(msg) {
    try {
      lpStyle();
      var el = lpEls.toast;
      if (!el) {
        el = nativeCreateElement("div");
        el.id = "lp-toast";
        nativeBody.appendChild(el);
        lpEls.toast = el;
      }
      el.textContent = String(msg);
      el.style.display = "block";
      if (lpEls.toastTimer) nativeClearTimeout(lpEls.toastTimer);
      lpEls.toastTimer = nativeSetTimeout(function () { el.style.display = "none"; }, 3200);
    } catch (e) {
      console.log("@@ toast failed: " + msg);
    }
  }

  function lpShowOfficialError(label, e) {
    var msg = String((e && e.message) || e);
    console.log("@@ " + label + " open failed: " + msg);
    lpToast(label + "打开失败：" + msg);
  }

  function lpOpenRealTower() {
    try {
      if (!window.System || !System.import) { lpToast("引擎未就绪，无法打开塔防"); return; }
      System.import("chunks:///_virtual/CommonUIInterface.ts").then(function (m) {
        var C = m && m.CommonUIInterface;
        if (!C || !C.PrepareTowerRushEntry) throw new Error("CommonUIInterface missing");
        return C.CheckAndloadScriptBundle("MainBundleScript").then(function () {
          return C.PrepareTowerRushEntry();
        }).then(function () {
          return C.ShowTowerRushStage(20001);
        });
      }).catch(function (e) { lpShowOfficialError("塔防", e); });
    } catch (e) {
      lpShowOfficialError("塔防", e);
    }
  }

  function lpOpenRealGuild() {
    try {
      if (!window.System || !System.import) { lpToast("引擎未就绪，无法打开仙门"); return; }
      System.import("chunks:///_virtual/CommonUIInterface.ts").then(function (m) {
        var C = m && m.CommonUIInterface;
        if (!C || !C.CheckAndloadScriptBundle) throw new Error("CommonUIInterface missing");
        return C.CheckAndloadScriptBundle("MainBundleScript").then(function () {
          return C.CheckAndloadScriptBundle("GuildBundleScript");
        }).then(function () {
          return Promise.all([
            System.import("chunks:///_virtual/GuildData.ts"),
            System.import("chunks:///_virtual/FrameworkManager.ts"),
            System.import("chunks:///_virtual/PREFABS.ts")
          ]);
        }).then(function (a) {
          var D = a[0].GuildData.Instance;
          if (D.IsHaveGuild()) {
            var U = a[1].FrameworkManager.GetManager("IUIManager");
            var P = a[2].PREFABS;
            U.ShowWindow(P.GuildMainInfoView, "Panel", null);
            return;
          }
          var CJ = m.CommonUIInterface;
          if (typeof CJ.ShowGuildChangePop === "function") { CJ.ShowGuildChangePop(); return; }
          throw new Error("ShowGuildChangePop missing");
        });
      }).catch(function (e) { lpShowOfficialError("仙门", e); });
    } catch (e) {
      lpShowOfficialError("仙门", e);
    }
  }

  function lpOpenRealArena() {
    try {
      if (!window.System || !System.import) { lpToast("引擎未就绪，无法打开竞技场"); return; }
      System.import("chunks:///_virtual/CommonUIInterface.ts").then(function (m) {
        var C = m && m.CommonUIInterface;
        if (!C || !C.CheckAndloadScriptBundle) throw new Error("CommonUIInterface missing");
        return C.CheckAndloadScriptBundle("MainBundleScript").then(function () {
          return C.CheckAndloadScriptBundle("SLGArenaBundleScript");
        });
      }).then(function () {
        return Promise.all([
          System.import("chunks:///_virtual/FrameworkManager.ts"),
          System.import("chunks:///_virtual/PREFABS.ts")
        ]);
      }).then(function (a) {
        var U = a[0].FrameworkManager.GetManager("IUIManager");
        var P = a[1].PREFABS;
        if (!U || !P || !P.SLGArenaMainPop) throw new Error("arena ui refs missing");
        U.ShowWindow(P.SLGArenaMainPop, "Pop", { arenaId: 1 });
      }).catch(function (e) { lpShowOfficialError("竞技场", e); });
    } catch (e) {
      lpShowOfficialError("竞技场", e);
    }
  }

  function lpRows(rows) {
    return rows.map(function (r) {
      return '<div class="lp-row"><span class="lp-k">' + lpEsc(r[0]) + '</span><span class="lp-v">' + lpEsc(r[1]) + '</span></div>';
    }).join("");
  }

  function lpRenderPerf() {
    lpEls.title.textContent = "性能与画质（调试）";
    var vramMB = (perfStats.gpuTexBytes / 1048576).toFixed(1);
    var origVramMB = (perfStats.gpuTexOrigBytes / 1048576).toFixed(1);
    var heapStr = (nativePerf && nativePerf.memory)
      ? (nativePerf.memory.usedJSHeapSize / 1048576).toFixed(1) + " MB"
      : "浏览器未暴露";

    lpEls.body.innerHTML = "";
    var sec1 = nativeCreateElement("div");
    sec1.className = "lp-sec";
    sec1.textContent = "选择档位（切换后自动刷新生效）";
    lpEls.body.appendChild(sec1);

    var grid = nativeCreateElement("div");
    grid.className = "lp-qgrid";
    var tiers = [
      ["low", "流畅省内存", "30帧 · 1x"],
      ["mid", "均衡", "45帧 · 1.25x"],
      ["high", "高画质", "60帧 · 2x"]
    ];
    tiers.forEach(function (t) {
      var b = nativeCreateElement("button");
      b.type = "button";
      b.className = "lp-qbtn" + (qualityTier === t[0] ? " active" : "");
      b.innerHTML = lpEsc(t[1]) + "<br><small>" + lpEsc(t[2]) + "</small>";
      b.addEventListener("click", function () {
        var q = t[0];
        try { nativeLocalStorage.setItem(QUALITY_STORAGE_KEY, q); } catch (e) {}
        var url = location.pathname;
        var parts = [];
        for (var k in query) {
          if (k === "quality") continue;
          parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(query[k]));
        }
        parts.push("quality=" + q);
        location.replace(url + "?" + parts.join("&"));
      });
      grid.appendChild(b);
    });
    lpEls.body.appendChild(grid);

    var statsWrap = nativeCreateElement("div");
    statsWrap.innerHTML = '<div class="lp-sec">当前运行状态</div>' +
      lpRows([
        ["当前档位", profile.label + " (" + qualityTier + ")"],
        ["实时帧率", (perfStats.curFps || 0) + " FPS"],
        ["渲染分辨率", (mainCanvas ? mainCanvas.width + "×" + mainCanvas.height : "-") + " (DPR " + DPR.toFixed(2) + ")"],
        ["抗锯齿 (MSAA)", profile.antialias ? "开启" : "关闭（省电流畅）"],
        ["GPU 纹理显存", vramMB + " MB (原始约 " + origVramMB + " MB)"],
        ["配置表按需解压", perfStats.lazyZipActive ? ("已开启 (" + perfStats.lazyZipInflates + "/" + perfStats.lazyZipEntries + " 张)") : "未启用"],
        ["JS 堆内存", heapStr]
      ]);
    lpEls.body.appendChild(statsWrap);

    var sec2 = nativeCreateElement("div");
    sec2.className = "lp-sec";
    sec2.textContent = "官方入口（调试，无本地假面板）";
    lpEls.body.appendChild(sec2);
    var ob = nativeCreateElement("div");
    ob.className = "lp-obtns";
    [["仙门", lpOpenRealGuild], ["竞技场", lpOpenRealArena], ["塔防", lpOpenRealTower], ["一键全收资源", function () {
      var res = null;
      try { res = window.__zhCollectAllResources && window.__zhCollectAllResources(); } catch (e) { lpToast("一键全收异常：" + ((e && e.message) || e)); return; }
      if (res && typeof res.then === "function") {
        res.then(function (r) { if (r && r.ok === false) lpToast("一键全收失败：" + (r.error || "未知错误")); });
      } else if (res && res.ok === false) {
        lpToast("一键全收失败：" + (res.error || "未知错误"));
      }
    }]].forEach(function (d) {
      var b = nativeCreateElement("button");
      b.type = "button";
      b.className = "lp-obtn";
      b.textContent = d[0];
      b.addEventListener("click", function () { lpClose(); d[1](); });
      ob.appendChild(b);
    });
    lpEls.body.appendChild(ob);

    var sec3 = nativeCreateElement("div");
    sec3.className = "lp-sec";
    sec3.textContent = "调试开关";
    lpEls.body.appendChild(sec3);
    var dbgRow = nativeCreateElement("div");
    dbgRow.className = "lp-obtns";
    [[isGloballyMuted ? "🔇 取消静音" : "🔊 开启静音", function () {
      window.__zhSetMuted(!isGloballyMuted, { persist: true });
      lpRenderPerf();
    }], ["解除引导遮罩", function () {
      try { if (typeof window.__zhManualReleaseGuideMask === "function") window.__zhManualReleaseGuideMask(); } catch (e) {}
      lpToast("已尝试解除引导遮罩");
    }]].forEach(function (d) {
      var b = nativeCreateElement("button");
      b.type = "button";
      b.className = "lp-obtn";
      b.textContent = d[0];
      b.addEventListener("click", d[1]);
      dbgRow.appendChild(b);
    });
    lpEls.body.appendChild(dbgRow);
  }

  function lpOpenPerf() {
    lpBuild();
    if (!lpEls.overlay) return;
    lpRenderPerf();
    lpEls.overlay.style.display = "flex";
  }

  function lpBuild() {
    if (!debugUiEnabled || lpEls.dock) return;
    lpStyle();
    var dock = nativeCreateElement("button");
    dock.id = "lp-debug-btn";
    dock.type = "button";
    dock.textContent = "⚙";
    dock.title = "调试与画质";
    dock.addEventListener("click", lpOpenPerf);
    var overlay = nativeCreateElement("div");
    overlay.id = "lp-overlay";
    overlay.style.display = "none";
    overlay.innerHTML = '<div id="lp-panel"><div id="lp-head"><span id="lp-title"></span><button type="button" id="lp-close">×</button></div><div id="lp-body"></div><div class="lp-note">造化仙府 · Web 调试面板（?debug=1）</div></div>';
    overlay.addEventListener("click", function (e) { if (e.target === overlay) lpClose(); });
    overlay.querySelector("#lp-close").addEventListener("click", lpClose);
    nativeBody.appendChild(dock);
    nativeBody.appendChild(overlay);
    lpEls = { dock: dock, overlay: overlay, title: overlay.querySelector("#lp-title"), body: overlay.querySelector("#lp-body"), toast: lpEls.toast };
  }

  function lpClose() {
    if (lpEls.overlay) lpEls.overlay.style.display = "none";
  }

  window.__lpOpenPerf = lpOpenPerf;
  window.__lpOpenRealTower = lpOpenRealTower;
  window.__lpOpenRealGuild = lpOpenRealGuild;
  window.__lpOpenRealArena = lpOpenRealArena;
  window.__lpToast = lpToast;
  window.__lpClose = function () { try { lpClose(); } catch (e) {} };

  // ---------- runtime tools (exposed for console / debug panel) ----------
  function findGameNetInstance() {
    try {
      if (gameNetGuard.GameNetClass && gameNetGuard.GameNetClass.Instance) {
        rememberGameNetInstance(gameNetGuard.GameNetClass.Instance);
        return gameNetGuard.GameNetClass.Instance;
      }
    } catch (e) {}
    for (var i = gameNetGuard.instances.length - 1; i >= 0; i--) {
      if (gameNetGuard.instances[i]) return gameNetGuard.instances[i];
    }
    try { if (window.GameNet && window.GameNet.Instance) return window.GameNet.Instance; } catch (e) {}
    return null;
  }
  function collectAllResources() {
    var inst = findGameNetInstance();
    var pb = window.pb;
    var msg = null;
    if (pb && pb.CSBuildingCollectV2) {
      try {
        if (typeof pb.CSBuildingCollectV2.create === "function") msg = pb.CSBuildingCollectV2.create({ Id: 0 });
        else { msg = new pb.CSBuildingCollectV2(); msg.Id = 0; }
      } catch (e) { msg = null; }
    }
    if (!inst && typeof System !== "undefined" && System && typeof System.import === "function" && window.__zhMainGameReady) {
      return System.import("chunks:///_virtual/GameNet.ts").then(function (gm) {
        var GN = gm && (gm.GameNet || gm.default);
        if (GN) {
          installGameNetPatches(GN);
          gameNetGuard.GameNetClass = GN;
          try { rememberGameNetInstance(GN.Instance); } catch (e) {}
        }
        return collectAllResources();
      }).catch(function (e) {
        return { ok: false, error: (e && e.message) || String(e) };
      });
    }
    if (!inst) return { ok: false, error: "GameNet 尚未就绪" };
    if (!msg) return { ok: false, error: "CSBuildingCollectV2 协议未加载" };
    try {
      var connected = false;
      try { connected = !!(inst.CheckConnect && inst.CheckConnect()); } catch (e) {}
      if (!connected) {
        try { lpToast("未连接服务器，无法一键全收"); } catch (e) {}
        return { ok: false, error: "socket not connected" };
      }
      if (typeof inst.Send === "function") inst.Send(msg, false);
      else if (typeof inst.SendAsync === "function") inst.SendAsync(msg);
      else return { ok: false, error: "GameNet.Send unavailable" };
      try { lpToast("已发送一键全收全部资源建筑"); } catch (e) {}
      console.log("@@ collect all resources requested (CSBuildingCollectV2 Id=0)");
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }
  window.__zhCollectAllResources = collectAllResources;
  window.__zhRuntimeTools = {
    collectAllResources: collectAllResources,
    showToast: lpToast,
    netGuard: window.__zhNetGuard
  };

  // ---------- verification helpers (no gameplay side effects) ----------
  // Resolve any UI node path to real CSS pixels. Camera/map offsets change per
  // session, so verification must compute the point instead of hard-coding it.
  window.__zhPoint = function (path) {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return { error: "engine not ready" };
      var n = cc.find(path);
      if (!n) return { error: "node not found", path: path };
      var w = n.worldPosition;
      var d = cc.view.getDesignResolutionSize();
      var c = nativeQuerySelector("canvas");
      var r = nativeGetBCR.call(c);
      var sx = d.width > 0 ? r.width / d.width : 1;
      var sy = d.height > 0 ? r.height / d.height : 1;
      return {
        path: path,
        active: n.activeInHierarchy,
        world: [Math.round(w.x), Math.round(w.y)],
        x: Math.round(r.left + w.x * sx),
        y: Math.round(r.top + (d.height - w.y) * sy),
        canvas: [Math.round(r.width), Math.round(r.height)],
        design: [d.width, d.height],
        scale: [sx, sy]
      };
    } catch (e) { return { error: String(e) }; }
  };

  // Trigger a real UI Button's own click handler (the same clickEvents entry a
  // finger tap executes). Used when a headed/headless hit test is ambiguous but
  // the official interaction itself must be verified.
  window.__zhClick = function (path) {
    try {
      dismissStaleDisconnect();
      var cc = window.cc;
      if (!cc || !cc.find) return "engine not ready";
      var n = cc.find(path);
      if (!n) return "node not found: " + path;
      var b = null;
      try { b = n.getComponent("cc.Button"); } catch (e) {}
      if (!b) return "no cc.Button on " + path;
      var evs = b.clickEvents || [];
      var done = [];
      for (var i = 0; i < evs.length; i++) {
        var e = evs[i];
        var owner = e.target || n;
        var comp = null;
        try { comp = owner.getComponent(e.component); } catch (x) {}
        if (comp && typeof comp[e.handler] === "function") {
          comp[e.handler](n);
          done.push((owner.name || "?") + "." + e.handler);
        }
      }
      return done.length ? "clicked " + done.join(",") : "no handler on " + path;
    } catch (e) { return "click error: " + ((e && e.message) || e); }
  };

  // Drive a cc.ScrollView programmatically (verifies the scrollable content
  // itself; real touch drag also works when it starts inside the view mask).
  window.__zhScroll = function (path, pct) {
    try {
      var cc = window.cc;
      var n = cc && cc.find && cc.find(path);
      if (!n) return "node not found: " + path;
      var sv = null;
      try { sv = n.getComponent("cc.ScrollView"); } catch (e) {}
      if (!sv) return "no cc.ScrollView on " + path;
      sv.stopAutoScroll && sv.stopAutoScroll();
      pct = (pct === undefined || pct === null) ? 1 : Number(pct);
      sv.scrollToPercentHorizontal(pct, 0.2);
      return "scrolled to " + pct;
    } catch (e) { return "scroll error: " + ((e && e.message) || e); }
  };

  // Find an active node by exact name anywhere in the scene and return its path.
  window.__zhFind = function (name) {
    try {
      var cc = window.cc;
      var scene = cc && cc.director && cc.director.getScene();
      if (!scene) return null;
      var found = null;
      function walk(n) {
        if (found || !n) return;
        if (n.name === name && n.activeInHierarchy) {
          var p = [], x = n;
          while (x && x !== scene) { p.unshift(x.name); x = x.parent; }
          found = p.join("/");
          return;
        }
        for (var i = 0; i < (n.children || []).length; i++) walk(n.children[i]);
      }
      walk(scene);
      return found;
    } catch (e) { return null; }
  };

  window.__zhClickName = function (name) {
    var p = window.__zhFind(name);
    if (!p) return "no active node named " + name;
    return window.__zhClick(p) + " @ " + p;
  };

  // Official tower-rush entry (the same CommonUIInterface path the task
  // "迎敌" button uses). The lobby "玩法" bubble intentionally contains only
  // Encounter/DengTianTa/Mine, so tower is not a bubble item.
  window.__zhTower = function (stageId) {
    return System.import("chunks:///_virtual/CommonUIInterface.ts").then(function (m) {
      var C = m.CommonUIInterface;
      var stage = Number(stageId) || 20001;
      return C.PrepareTowerRushEntry().then(function () {
        return C.ShowTowerRushStage(stage);
      }).then(function () { return "tower stage " + stage + " opened"; });
    }).catch(function (e) { return "tower failed: " + ((e && e.message) || e); });
  };

  if (debugUiEnabled) lpBuild();

  // ---------------------------------------------------------------
  // Guild entry guard: the client's GuildData.OpenGuildWindow() shows the
  // GuildBundle prefabs directly, but nothing loads GuildBundleScript first.
  // In the web build that produced "Unable to instantiate UrlGroupLoad.ts from
  // ChangeNewActiveGuildPop.ts" and left Group-Panel empty. Load the script
  // (after MainBundleScript, which owns UrlGroupLoad) and then run the original.
  // The client's "游戏连接已断开 / 重新连接" modal sometimes stays alive (and
  // keeps a full-screen BlockInputEvents) after the socket has reconnected.
  // When the socket is open, that stale modal silently eats every tap, which is
  // exactly how a "click does nothing" report looks. Dismiss it while open.
  function dismissStaleDisconnect() {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      if (!window.__zhSocketOpen) return false;
      var w = cc.find("Canvas/Groups/Group-System/OkCancelPop");
      if (!w || !w.active) return false;
      var texts = [];
      try { w.getComponentsInChildren(cc.Label).forEach(function (l) { texts.push(String(l.string)); }); } catch (e) {}
      var all = texts.join("|");
      if (all.indexOf("其他设备") >= 0 || all.indexOf("重新登录") >= 0 || all.indexOf("账号在") >= 0) return false;
      if (all.indexOf("连接已断开") < 0 && all.indexOf("重新连接") < 0) return false;
      var comp = null;
      try { comp = w.getComponent("OkCancelPop"); } catch (e) {}
      if (comp) {
        try {
          if (typeof comp.On_Btn_Close === "function") comp.On_Btn_Close();
          else if (typeof comp.On_Btn_BtnClose === "function") comp.On_Btn_BtnClose();
        } catch (e) {}
      }
      if (w.active) w.active = false;
      if (!window.__zhStaleDiscLogged) {
        window.__zhStaleDiscLogged = 1;
        console.log("@@ stale disconnect modal dismissed (socket is open)");
      }
      return true;
    } catch (e) { return false; }
  }

  // Cached module references captured via System.register for guide/popup guards.
  var zhGameConst = null;
  var zhGuideClass = null;
  var zhFacePopDeferred = [];
  var zhFacePopRetryTimer = 0;
  var zhGuildGuideDeferred = null;

  function isGuideSystemActive() {
    if (zhGameConst && zhGameConst.GuideTimelineIsOpen) return true;
    if (hasActiveTimelineOrSkillGuide()) return true;
    try {
      if (zhGuideClass && typeof zhGuideClass.IsGuiding === "function" && zhGuideClass.IsGuiding()) return true;
    } catch (e) {}
    return false;
  }

  function isLoginPanelActive() {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      var lp = cc.find("Canvas/Groups/Group-Panel/LoginPanel");
      return !!(lp && lp.activeInHierarchy);
    } catch (e) { return false; }
  }

  function isComponentBlocking(node) {
    if (!node || !node.activeInHierarchy) return false;
    try {
      var be = node.getComponent("cc.BlockInputEvents");
      if (be && be.enabled) return true;
    } catch (e) {}
    return false;
  }

  function cleanupLingeringAlertScreen() {
    try {
      if (hasActiveTimelineOrSkillGuide()) return false;
      if (zhGameConst && zhGameConst.GuideTimelineIsOpen) return false;
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      var alertNode = cc.find("Canvas/Groups/Group-Toast/TimeLineAlertScreen");
      if (!alertNode || !alertNode.active) return false;
      var comp = null;
      try { comp = alertNode.getComponent("TimeLineAlertScreen"); } catch (e) {}
      if (comp && comp.IsOneShotAlertScreen) return false;
      var closed = false;
      if (comp) {
        try { if (typeof comp.StopAlertAnim === "function") comp.StopAlertAnim(); } catch (e) {}
        try {
          if (typeof comp.CloseWindow === "function") { comp.CloseWindow(); closed = true; }
        } catch (e) {}
      }
      if (!closed && alertNode.active) {
        alertNode.active = false;
        closed = true;
      }
      if (closed) console.log("@@ closed lingering TimeLineAlertScreen after intro timeline");
      return closed;
    } catch (e) { return false; }
  }

  function scheduleDeferredPopupsFlush(delayMs) {
    if (zhFacePopRetryTimer) return;
    zhFacePopRetryTimer = nativeSetTimeout(function () {
      zhFacePopRetryTimer = 0;
      if (isGuideSystemActive() || isLoginPanelActive()) {
        if (zhFacePopDeferred.length || zhGuildGuideDeferred) scheduleDeferredPopupsFlush(1500);
        return;
      }
      var list = zhFacePopDeferred.splice(0, zhFacePopDeferred.length);
      for (var i = 0; i < list.length; i++) {
        try { list[i](); } catch (e) { console.log("@@ deferred FacePop error: " + ((e && e.message) || e)); }
      }
      if (zhGuildGuideDeferred) {
        var fn = zhGuildGuideDeferred;
        zhGuildGuideDeferred = null;
        try { fn(); } catch (e) { console.log("@@ deferred guild guide error: " + ((e && e.message) || e)); }
      }
    }, delayMs || 1500);
  }

  var leakedTowerBlockerLogged = false;
  // Self-heal a leaked full-screen blocker left by re-entrant tower entry
  // (e.g. two SCNotifyCommonEventResp pushes opening the same stage).
  function releaseLeakedTowerPreEnterBlocker() {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      var inst = globalThis.__towerMainInstance;
      if (!inst || inst.battleSetupPending) return false;
      var frozen = cc.find("Canvas/Groups/Group-Toast/TowerRushFrozenLobbyFrame");
      if (frozen && frozen.activeInHierarchy) return false;
      var blocker = cc.find("Canvas/Groups/Group-Toast/TowerRushPreEnterInputBlocker");
      if (blocker && blocker.activeInHierarchy) {
        try { blocker.active = false; } catch (e) {}
        try { blocker.destroy(); } catch (e) {}
        if (!leakedTowerBlockerLogged) {
          leakedTowerBlockerLogged = true;
          console.log("@@ released leaked TowerRushPreEnterInputBlocker");
        }
        return true;
      }
    } catch (e) {}
    return false;
  }

  function dismissStuckGuide(reason) {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      releaseLeakedTowerPreEnterBlocker();
      var g = cc.find("Canvas/Groups/Group-Guide/Guide");
      var b = cc.find("Canvas/Groups/Group-Guide/GuideBlockInputLayer");
      var lb = cc.find("Canvas/Groups/Group-Status/LobbyBlockInput");
      var be = cc.find("Canvas/Groups/Group-Guide/Guide/BlockEvent@");
      var did = false;

      if (g) {
        var comp = null;
        try { comp = g.getComponent("Guide"); } catch (e) {}
        if (comp) {
          var pendingCb = (typeof comp.mCallback === "function") ? comp.mCallback : null;
          var pendingTlCb = (typeof comp.mCallbackTimeline === "function") ? comp.mCallbackTimeline : null;
          var wasGuiding = !!comp.mIsGuide;
          if (typeof comp.CloseGuide === "function") {
            try { comp.CloseGuide(); did = did || wasGuiding; } catch (e) {}
          }
          if (comp.mIsGuide) { comp.mIsGuide = false; did = true; }
          if (comp.mBlockCount > 0) { comp.mBlockCount = 0; did = true; }
          if (comp.mBlockWithGuideCount > 0) { comp.mBlockWithGuideCount = 0; did = true; }
          comp.mCallback = null;
          comp.mCallbackTimeline = null;
          // Invoke pending callback once if CloseGuide hook did not already fire it.
          if (pendingCb && !pendingCb.__zhFired) {
            pendingCb.__zhFired = true;
            try { pendingCb(); } catch (e) {}
          }
          if (pendingTlCb && !pendingTlCb.__zhFired) {
            pendingTlCb.__zhFired = true;
            try { pendingTlCb(); } catch (e) {}
          }
        }
        // Hide only step/blocker children; keep Guide window node active so future
        // ShowCommonGuide calls via UIManager.GetWindow + OnGuideStart still render.
        var kids = g.children || [];
        for (var i = 0; i < kids.length; i++) {
          if (kids[i].active) { kids[i].active = false; did = true; }
        }
      }

      if (be && be.active) { be.active = false; did = true; }
      if (b) {
        var bComp = null;
        try { bComp = b.getComponent("cc.BlockInputEvents"); } catch (e) {}
        if (bComp && bComp.enabled) { bComp.enabled = false; did = true; }
        if (zhGuideClass && zhGuideClass.GuideBlockInputCount > 0) {
          zhGuideClass.GuideBlockInputCount = 0;
          try { if (zhGuideClass.GuideGroupLabel) zhGuideClass.GuideGroupLabel.string = ""; } catch (e) {}
          did = true;
        }
      }
      if (lb) {
        var lbComp = null;
        try { lbComp = lb.getComponent("LobbyBlockInput"); } catch (e) {}
        if (lbComp) {
          if (lbComp.m_Node_BlockInput && lbComp.m_Node_BlockInput.active) { lbComp.m_Node_BlockInput.active = false; did = true; }
          if (lbComp.m_Node_touchMask && lbComp.m_Node_touchMask.active) { lbComp.m_Node_touchMask.active = false; did = true; }
          try { if (typeof lbComp.StopTimer === "function") lbComp.StopTimer(); } catch (e) {}
        }
      }
      var wNode = cc.find("Canvas/Groups/Group-System/Waiting");
      if (wNode && wNode.activeInHierarchy) {
        var wComp = null;
        try { wComp = wNode.getComponent("WaitingWindow"); } catch (e) {}
        if (wComp && wComp.mBlockInputEvents && wComp.mBlockInputEvents.enabled) {
          wComp.mBlockInputEvents.enabled = false;
          if (wComp.mSpr && wComp.mSpr.active) wComp.mSpr.active = false;
          try { if (typeof wComp.ClearWork === "function") wComp.ClearWork(); } catch (e) {}
          did = true;
        }
      }
      if (did) console.log("@@ guide dismissed: " + reason);
      return did;
    } catch (e) { return false; }
  }

  // A guide "finger" step must only point at the target button; in this web
  // port its full-screen BlockInputEvents swallowed the very first tap of a
  // new player (R2 P1: BtnGuild dead on the 1st click, BtnBag never received
  // touch). Keep the finger visuals, but never let them intercept input.
  function neutralizeGuideInput() {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      var finger = cc.find("Canvas/Groups/Group-Guide/Guide/Finger@");
      if (!finger || !finger.active) return false;
      var did = false;
      var comps = finger.components || [];
      for (var i = 0; i < comps.length; i++) {
        var c = comps[i];
        var cls = c.__classname__ || c.constructor.name;
        if (cls === "cc.BlockInputEvents" && c.enabled) { c.enabled = false; did = true; }
      }
      var block = cc.find("Canvas/Groups/Group-Guide/GuideBlockInputLayer");
      if (block && block.active) { block.active = false; did = true; }
      var lb = cc.find("Canvas/Groups/Group-Status/LobbyBlockInput");
      if (lb && lb.active) { lb.active = false; did = true; }
      var be = cc.find("Canvas/Groups/Group-Guide/Guide/BlockEvent@");
      if (be && be.active) { be.active = false; did = true; }
      if (did) console.log("@@ guide finger: input released (visual only)");
      return did;
    } catch (e) { return false; }
  }

  // The guide root itself registers touch-start/move/end/cancel listeners on
  // Canvas/Groups/Group-Guide (its Finger@ child is a FULL-SCREEN node with the
  // same listeners). When a step ends the root frequently stays active with no
  // visible artwork, and then it swallows every real tap: the lobby looks fine
  // but nothing is clickable (R3 P1: building_1001 dead to real mouse clicks).
  // Keep genuine steps working, but switch the whole layer off while no step is
  // visibly on screen; re-enable it as soon as a real step shows content.
  function nodeShowsContent(n, depth) {
    if (!n || !n.active) return false;
    try {
      var op = n.getComponent("cc.UIOpacity");
      if (op && op.opacity <= 2) return false;
    } catch (e) {}
    try {
      var sp = n.getComponent("cc.Sprite");
      if (sp && sp.spriteFrame && sp.color && sp.color.a > 10) return true;
    } catch (e) {}
    try {
      var lb = n.getComponent("cc.Label");
      if (lb && String(lb.string || "").replace(/\s/g, "").length > 0) return true;
    } catch (e) {}
    try {
      var rt = n.getComponent("cc.RichText");
      if (rt && String(rt.string || "").replace(/\s/g, "").length > 0 && (!rt.color || rt.color.a > 10)) return true;
    } catch (e) {}
    try {
      var gr = n.getComponent("cc.Graphics");
      if (gr && gr.enabled) return true;
    } catch (e) {}
    try {
      var sk = n.getComponent("sp.Skeleton");
      if (sk && sk.skeletonData) return true;
    } catch (e) {}
    if (depth < 5 && n.children) {
      for (var i = 0; i < n.children.length; i++) {
        if (nodeShowsContent(n.children[i], depth + 1)) return true;
      }
    }
    return false;
  }

  var guideIdleTicks = 0;
  var guideLiveTicks = 0;
  var guideRootOffLogged = false;
  function guideIdleGuard() {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return;
      var root = cc.find("Canvas/Groups/Group-Guide");
      var guide = cc.find("Canvas/Groups/Group-Guide/Guide");
      if (!root || !guide) return;
      var stepNames2 = ["Conversation@", "Bubble@", "Finger@", "Frame@", "Transition@"];
      var live = false;
      if (guide.active) {
        for (var i = 0; i < stepNames2.length; i++) {
          var step = guide.getChildByName(stepNames2[i]);
          if (step && step.active && nodeShowsContent(step, 0)) { live = true; break; }
        }
      }
      if (!live) {
        guideIdleTicks++;
        guideLiveTicks = 0;
        if (guideIdleTicks >= 2) {
          if (root.active) {
            root.active = false;
            if (!guideRootOffLogged) {
              guideRootOffLogged = true;
              console.log("@@ guide idle: full-screen input layer disabled (no visible step)");
            }
          }
        }
      } else {
        guideIdleTicks = 0;
        guideLiveTicks++;
        if (!root.active && guideLiveTicks >= 2) {
          root.active = true;
          guideRootOffLogged = false;
          console.log("@@ guide live: input layer re-enabled");
        }
      }
    } catch (e) {}
  }

  // LobbyBuildInfo (the main-hall 宗主境界 / 升级 panel reached through
  // BUILD_INFO.SHOW) is loaded lazily by LobbyPanel.OnBuildInfoShow; its content
  // prefab (CommonContent) loads lazily again on the first open. That cold path
  // takes seconds and mIsLoadingBuildInfo=true swallows every further click -
  // exactly the "main hall click does nothing" report (R3 P1). Attach the panel
  // idle as soon as the lobby exists and warm CommonContent once, so the first
  // real click opens immediately.
  var buildInfoPrep = { panelPatched: false, attachStarted: false, attached: false, content: false, contentTries: 0 };

  function patchLobbyPanelBuildInfo() {
    var cc = window.cc;
    var L = cc.js.getClassByName("LobbyPanel");
    if (!L || !L.prototype) return false;
    if (L.prototype.__zhBuildInfoPatched) return true;
    L.prototype.__zhBuildInfoPatched = true;
    var orig = L.prototype.OnBuildInfoShow;
    if (typeof orig !== "function") return true;
    L.prototype.OnBuildInfoShow = function (t) {
      this.__zhLastBuildInfo = t;
      var ret = orig.call(this, t);
      var self = this;
      if (self.mBuildInfoComp) { self.mIsLoadingBuildInfo = false; return ret; }
      if (!self.__zhBIWatch) {
        self.__zhBIWatch = true;
        var tick = function () {
          if (!self.isValid) { self.__zhBIWatch = false; return; }
          if (self.mBuildInfoComp) {
            self.mIsLoadingBuildInfo = false;
            var c = self.mBuildInfoComp;
            var want = self.__zhLastBuildInfo;
            var wantId = want && want.buildCfg && want.buildCfg.id;
            if (!c.mBuildCfg || (wantId && c.mBuildCfg.id !== wantId)) {
              try { c.OnShowContent(want); } catch (e) {}
            }
            self.__zhBIWatch = false;
            return;
          }
          self.scheduleOnce(tick, 0.5);
        };
        self.scheduleOnce(tick, 0.5);
      }
      return ret;
    };
    console.log("@@ patched LobbyPanel.OnBuildInfoShow (build-info queue)");
    return true;
  }

  function preloadCommonBuildContent(panel) {
    if (buildInfoPrep.content) return;
    buildInfoPrep.content = true;
    buildInfoPrep.contentTries++;
    if (buildInfoPrep.contentTries > 4) return;
    Promise.all([
      System.import("chunks:///_virtual/PREFABS.ts"),
      System.import("chunks:///_virtual/ConfigManager2.ts")
    ]).then(function (a) {
      var P = a[0] && a[0].PREFABS;
      var CM = a[1] && a[1].ConfigManager;
      var cfg = CM && CM.Instance && CM.Instance.Tables && CM.Instance.Tables.TbBuildingV2System.get(1001);
      if (!P || !P.CommonContent || !cfg || !panel || !panel.isValid) { buildInfoPrep.content = false; return; }
      panel.LoadPrefabAsync(P.CommonContent, null, { BuildCfg: cfg, ShowType: 2, SelectModuleType: 0 }, null, function (n) {
        try { if (n && n.isValid) n.destroy(); } catch (e) {}
        console.log("@@ CommonContent build panel preloaded (instant building info)");
      });
    }).catch(function (e) {
      buildInfoPrep.content = false;
      console.log("@@ CommonContent preload failed: " + ((e && e.message) || e));
    });
  }

  function prepareBuildInfo() {
    var cc = window.cc;
    if (!cc || !cc.find || !cc.js) return;
    if (!buildInfoPrep.panelPatched) buildInfoPrep.panelPatched = patchLobbyPanelBuildInfo();
    var panelNode = cc.find("Canvas/Groups/Group-Panel/LobbyPanel");
    var panel = panelNode && panelNode.getComponent("LobbyPanel");
    if (!panel || !panel.isValid) return;
    if (!buildInfoPrep.attached) {
      if (panel.mBuildInfoComp) {
        buildInfoPrep.attached = true;
      } else if (!buildInfoPrep.attachStarted && !panel.mIsLoadingBuildInfo) {
        buildInfoPrep.attachStarted = true;
        panel.mIsLoadingBuildInfo = true;
        try {
          panel.LoadPrefabAsync({
            ClassName: "LobbyBuildInfo",
            PackageName: "MainBundle",
            AssetName: "Prefab/Lobby/LobbyUI/LobbyBuildInfo"
          }, panel.m_Node_BuildInfo, null, null, function (node) {
            panel.mIsLoadingBuildInfo = false;
            try { panel.mBuildInfoComp = node.getComponent("LobbyBuildInfo"); } catch (e) {}
            buildInfoPrep.attached = !!panel.mBuildInfoComp;
            if (panel.mBuildInfoComp) {
              try { panel.mBuildInfoComp.OnHideContentNoAnim(); } catch (e) {}
              console.log("@@ LobbyBuildInfo attached idle (first building click instant)");
            } else {
              buildInfoPrep.attachStarted = false;
            }
          });
        } catch (e) {
          panel.mIsLoadingBuildInfo = false;
          buildInfoPrep.attachStarted = false;
        }
      }
    }
    if (buildInfoPrep.attached) preloadCommonBuildContent(panel);
  }

  // Reward icons are set through UIViewBase.SetItemSprite -> async texture load.
  // A Sprite whose SpriteFrame arrived but whose bitmap is not uploaded yet draws
  // a pure white square - the blank cells in CommonRewardPop (R3 P2). Inside a
  // reward popup, tint the icon/frame dark and hide its count until the texture
  // is ready, then restore. The cell stays active so the bitmap uploads.
  // Readiness must NOT probe ImageAsset.width: its getter reads _nativeData.width
  // and throws while the bitmap is detached (which is exactly the state after the
  // prewarm pass releases the ImageAsset) - the old check always threw, so the
  // placeholder stayed for the full 2.5s timeout on every reward popup (R4).
  // Texture2D._gfxTexture exists as soon as the Texture2D is created (even with
  // an empty bitmap), so it is not a ready signal either. Mark a texture when
  // uploadData actually uploads a bitmap, and treat that as ready.
  var rewardItemIconPatched = false;
  var rewardIconTexHooked = false;
  function patchRewardIconTextureUpload() {
    if (rewardIconTexHooked) return true;
    var cc = window.cc;
    var T = cc && cc.Texture2D;
    if (!T || !T.prototype || typeof T.prototype.uploadData !== "function") return false;
    if (!T.prototype.__zhUploadPatched) {
      var origUpload = T.prototype.uploadData;
      T.prototype.uploadData = function () {
        var r = origUpload.apply(this, arguments);
        try { this.__zhBitmapUploaded = true; } catch (e) {}
        return r;
      };
      T.prototype.__zhUploadPatched = true;
    }
    rewardIconTexHooked = true;
    return true;
  }
  function isInRewardPop(node) {
    var n = node;
    for (var i = 0; i < 8 && n; i++) {
      if (n.name === "CommonRewardPop") return true;
      n = n.parent;
    }
    return false;
  }
  function isRewardIconReady(sp) {
    var sf = sp && sp.spriteFrame;
    if (!sf) return false;
    var tex = null;
    try { tex = sf.texture; } catch (e) { return false; }
    if (!tex) return false;
    if (tex.__zhBitmapUploaded) return true;
    try {
      var nd = tex.image && tex.image._nativeData;
      if (nd && ((nd.width || nd.naturalWidth || 0) > 0)) return true;
    } catch (e) {}
    return false;
  }
  function patchRewardItemIcons() {
    if (rewardItemIconPatched) return;
    var cc = window.cc;
    if (!cc || !cc.js || !cc.Color) return;
    var C = cc.js.getClassByName("CommonItem");
    if (!C || !C.prototype || C.prototype.__zhIconPatched) return;
    if (!patchRewardIconTextureUpload()) return;
    rewardItemIconPatched = true;
    C.prototype.__zhIconPatched = true;
    var orig = C.prototype.SetRuntimeItemData;
    if (typeof orig !== "function") return;
    C.prototype.SetRuntimeItemData = function (data) {
      var ret = orig.apply(this, arguments);
      var self = this;
      try {
        self.__zhIconData = data;
        if (!isInRewardPop(self.node)) return ret;
        var sp = self.m_Sp_ItemIcon;
        var qf = self.m_Sp_QualityFrame;
        var count = self.m_TextMeshPro_ItemCount;
        // Prewarmed icons already have their GPU texture: show them immediately
        // instead of flashing the dark placeholder for a few frames.
        if (isRewardIconReady(sp)) return ret;
        var spColor = sp && sp.color ? sp.color.clone() : null;
        var qfColor = qf && qf.color ? qf.color.clone() : null;
        var countActive = !!(count && count.node && count.node.active);
        var apply = function (ready) {
          try { if (sp && spColor) sp.color = ready ? spColor : new cc.Color(42, 48, 56, 255); } catch (e) {}
          try { if (qf && qfColor) qf.color = ready ? qfColor : new cc.Color(42, 48, 56, 255); } catch (e) {}
          try { if (count && count.node) count.node.active = ready ? countActive : false; } catch (e) {}
        };
        apply(false);
        var tries = 0;
        var check = function () {
          try {
            if (!self.isValid) return;
            var ready = isRewardIconReady(sp);
            if (ready || ++tries > 15) { apply(true); return; }
            nativeSetTimeout(check, 100);
          } catch (e) { try { apply(true); } catch (e2) {} }
        };
        check();
      } catch (e) {}
      return ret;
    };
    console.log("@@ patched CommonItem.SetRuntimeItemData (reward texture placeholder)");
  }

  // CommonRewardPop builds its cells while every icon/frame is still loaded
  // asynchronously, so its first frames show untextured white cells (R3 P2).
  // Warm the reward icons first (one invisible sprite per item, in parallel) and
  // open the content as soon as the prewarm finishes (with a short fallback so
  // a missing asset can never hang the popup).
  //
  // window.cc.UIOpacity is undefined in this web build (only
  // cc.js.getClassByName("cc.UIOpacity") resolves it), so adding it through the
  // global threw and left the warm sprites fully visible at screen center.
  // Also keep the "点击任意位置关闭" tip hidden from the start of prewarm until
  // the real CommonRewardContent has mounted, so no empty shell frame can show.
  var rewardPopPatched = false;
  var rewardContentOpenHooked = false;
  function getRewardUIOpacityClass(cc) {
    try {
      return (cc && (cc.UIOpacity || (cc.js && cc.js.getClassByName && cc.js.getClassByName("cc.UIOpacity")))) || null;
    } catch (e) { return null; }
  }
  function restoreRewardPopTip(popComp) {
    if (!popComp) return;
    try {
      if (popComp.__zhTipFallbackTimer) {
        nativeClearTimeout(popComp.__zhTipFallbackTimer);
        popComp.__zhTipFallbackTimer = 0;
      }
      var tip = popComp.__zhLabTip;
      if (!tip || !tip.isValid) {
        tip = popComp.node && popComp.node.isValid ? popComp.node.getChildByName("LabTip@") : null;
      }
      if (tip && tip.isValid && typeof popComp.__zhLabTipWasActive === "boolean") {
        tip.active = popComp.__zhLabTipWasActive;
      }
      popComp.__zhLabTipPending = false;
    } catch (e) {}
  }
  function abortRewardPopWarm(popComp) {
    if (!popComp) return;
    var st = popComp.__zhWarmState;
    if (st) {
      popComp.__zhWarmState = null;
      st.aborted = true;
      try { if (st.timer) nativeClearTimeout(st.timer); } catch (e) {}
      st.timer = 0;
      var stNodes = st.nodes || [];
      for (var j = 0; j < stNodes.length; j++) {
        try {
          if (stNodes[j] && stNodes[j].isValid) {
            stNodes[j].active = false;
            stNodes[j].destroy();
          }
        } catch (e) {}
      }
    }
    restoreRewardPopTip(popComp);
  }
  function hookCommonRewardContentOpen(cc) {
    if (rewardContentOpenHooked) return;
    var CC = cc && cc.js && cc.js.getClassByName && cc.js.getClassByName("CommonRewardContent");
    if (!CC || !CC.prototype || typeof CC.prototype.OnOpen !== "function" || CC.prototype.__zhRewardContentOpenHooked) return;
    CC.prototype.__zhRewardContentOpenHooked = true;
    rewardContentOpenHooked = true;
    var origContentOpen = CC.prototype.OnOpen;
    CC.prototype.OnOpen = function () {
      try {
        var p = this.node && this.node.parent;
        for (var k = 0; k < 5 && p; k++) {
          if (p.name === "CommonRewardPop") {
            var popComp = p.getComponent("CommonRewardPop");
            if (popComp && popComp.__zhLabTipPending) restoreRewardPopTip(popComp);
            break;
          }
          p = p.parent;
        }
      } catch (e) {}
      return origContentOpen.apply(this, arguments);
    };
  }
  function patchCommonRewardPop() {
    if (rewardPopPatched) return;
    var cc = window.cc;
    if (!cc || !cc.js) return;
    var C = cc.js.getClassByName("CommonRewardPop");
    if (!C || !C.prototype || C.prototype.__zhRewardWarmPatched) return;
    rewardPopPatched = true;
    C.prototype.__zhRewardWarmPatched = true;
    hookCommonRewardContentOpen(cc);
    var orig = C.prototype.OnOpen;
    if (typeof orig !== "function") return;
    var origRelease = C.prototype.OnRelease;
    if (typeof origRelease === "function") {
      C.prototype.OnRelease = function () {
        abortRewardPopWarm(this);
        return origRelease.apply(this, arguments);
      };
    }
    var origClose = C.prototype.OnClose;
    if (typeof origClose === "function") {
      C.prototype.OnClose = function () {
        abortRewardPopWarm(this);
        return origClose.apply(this, arguments);
      };
    }
    C.prototype.OnOpen = function (data) {
      var self = this;
      var list = (data && data.RewardList) || [];
      if (!self.node || !self.node.isValid || typeof self.SetItemSprite !== "function") {
        return orig.apply(this, arguments);
      }
      abortRewardPopWarm(self);
      hookCommonRewardContentOpen(cc);
      if (!list.length) return orig.apply(this, arguments);
      try {
        var tip = self.node.getChildByName("LabTip@");
        if (tip && tip.isValid) {
          self.__zhLabTip = tip;
          self.__zhLabTipWasActive = !!tip.active;
          self.__zhLabTipPending = true;
          tip.active = false;
        }
      } catch (e) {}
      var started = nowMs();
      var doneCount = 0;
      var nodes = [];
      var state = { aborted: false, proceeded: false, nodes: nodes, timer: 0 };
      self.__zhWarmState = state;
      var proceed = function (reason) {
        if (state.aborted || state.proceeded) return;
        state.proceeded = true;
        if (self.__zhWarmState === state) self.__zhWarmState = null;
        try { if (state.timer) nativeClearTimeout(state.timer); } catch (e) {}
        state.timer = 0;
        for (var j = 0; j < nodes.length; j++) {
          try {
            if (nodes[j] && nodes[j].isValid) {
              nodes[j].active = false;
              nodes[j].destroy();
            }
          } catch (e) {}
        }
        console.log("@@ CommonRewardPop warm: " + doneCount + "/" + self.__zhWarmTotal +
          " icons in " + (nowMs() - started) + "ms (" + reason + ")");
        if (!self.isValid || !self.node || !self.node.isValid) {
          restoreRewardPopTip(self);
          return;
        }
        try {
          orig.call(self, data);
          // Safety fallback: restore the close tip if CommonRewardContent never
          // mounts (e.g. cancelled/failed prefab load).
          if (self.__zhLabTipPending) {
            if (self.__zhTipFallbackTimer) nativeClearTimeout(self.__zhTipFallbackTimer);
            self.__zhTipFallbackTimer = nativeSetTimeout(function () {
              self.__zhTipFallbackTimer = 0;
              if (self.__zhLabTipPending) restoreRewardPopTip(self);
            }, 1500);
          }
        } catch (e) {
          restoreRewardPopTip(self);
        }
      };
      var one = function () {
        doneCount++;
        if (self.__zhWarmState === state) self.__zhWarmDone = doneCount;
        if (self.__zhWarmState === state && !state.aborted && !state.proceeded && doneCount >= self.__zhWarmTotal) {
          proceed("ready");
        }
      };
      self.__zhWarmDone = 0;
      self.__zhWarmTotal = list.length;
      // Short safety timeout only as fallback when a texture request never
      // invokes its callback; normal cache hits proceed immediately on ready.
      state.timer = nativeSetTimeout(function () { proceed("timeout"); }, 400);
      if (self.__zhWarmTotal <= 0) { proceed("empty"); return; }
      var UIOpacity = getRewardUIOpacityClass(cc);
      for (var i = 0; i < list.length; i++) {
        (function (item, idx) {
          var itemId = item && (item.ItemId || item.itemId);
          if (!itemId) { one(); return; }
          var itemDone = false;
          var itemOne = function () {
            if (itemDone) return;
            itemDone = true;
            one();
          };
          try {
            var n = new cc.Node("__zhRewardWarm" + idx);
            n.parent = self.node;
            var sp = n.addComponent(cc.Sprite);
            var hidden = false;
            if (UIOpacity) {
              try {
                var op = n.addComponent(UIOpacity);
                if (op) { op.opacity = 0; hidden = true; }
              } catch (e) {}
            }
            if (!hidden) {
              // Last-resort fallback when UIOpacity is unavailable: keep the
              // warm sprite off-screen while still rendering it for upload.
              try { n.setPosition(-99999, -99999, 0); } catch (e) {}
            } else {
              n.setPosition(0, 0);
            }
            nodes.push(n);
            self.SetItemSprite(sp, itemId, 0, null, itemOne);
          } catch (e) { itemOne(); }
        })(list[i], i);
      }
    };
  }

  // Original LoginPanel.UpdateSelectedServer builds its label from local
  // TbServer rows + GetServerName (id-1000+"服"), which shows "先遣测试服-999服"
  // for the standalone server ids 1/2. Prefer the ServerGroupName sent in
  // SCServerListResp (e.g. "造化初开" / "仙途问道"), while keeping the rest of
  // the original method (online dot, fallback when no ServerInfo matches).
  var loginPanelLabelPatched = false;
  var loginPanelLabelInFlight = false;
  function patchLoginPanelServerLabel() {
    if (loginPanelLabelPatched || loginPanelLabelInFlight) return;
    try {
      var cc = window.cc;
      if (!cc || !cc.js || !cc.js.getClassByName || !window.System || !System.import) return;
      var L = cc.js.getClassByName("LoginPanel");
      if (!L || !L.prototype) return;
      if (L.prototype.__zhServerLabelPatched) { loginPanelLabelPatched = true; return; }
      loginPanelLabelInFlight = true;
      System.import("chunks:///_virtual/LoginData.ts").then(function (m) {
        loginPanelLabelInFlight = false;
        var LD = m && m.LoginData;
        if (!L.prototype.__zhServerLabelPatched) {
          L.prototype.__zhServerLabelPatched = true;
          var origUpdate = L.prototype.UpdateSelectedServer;
          if (typeof origUpdate === "function") {
            L.prototype.UpdateSelectedServer = function () {
              var ret = origUpdate.apply(this, arguments);
              try {
                var inst = LD && LD.Instance;
                var list = (inst && inst.ServerInfoList) || [];
                var sid = this.mServerId;
                var chosen = null;
                for (var i = 0; i < list.length; i++) {
                  var it = list[i];
                  if (it && Number(it.ServerId) === Number(sid) && it.ServerGroupName) { chosen = it; break; }
                }
                if (chosen && this.m_Lab_LabCurServer) {
                  var label = String(chosen.ServerGroupName);
                  try {
                    var originId = inst && typeof inst.getOriginServerIdByRoleId === "function" ?
                      inst.getOriginServerIdByRoleId(this.mRoleId) : 0;
                    if (originId > 0 && Number(originId) !== Number(sid)) {
                      var oe = null;
                      for (var j = 0; j < list.length; j++) {
                        var oit = list[j];
                        if (oit && Number(oit.ServerId) === Number(originId) && oit.ServerGroupName) { oe = oit; break; }
                      }
                      if (oe && oe.ServerGroupName) label += "(" + oe.ServerGroupName + ")";
                    }
                  } catch (e2) {}
                  this.m_Lab_LabCurServer.string = label;
                }
              } catch (e) {}
              return ret;
            };
            console.log("@@ patched LoginPanel.UpdateSelectedServer (server group name from SCServerListResp)");
          }
        }
        loginPanelLabelPatched = true;
      }).catch(function (e) {
        loginPanelLabelInFlight = false;
        console.log("@@ LoginPanel server label patch failed: " + ((e && e.message) || e));
      });
    } catch (e) {}
  }

  var guildUIRefs = null;
  function loadGuildUIRefs() {
    return Promise.all([
      System.import("chunks:///_virtual/CommonUIInterface.ts"),
      System.import("chunks:///_virtual/FrameworkManager.ts"),
      System.import("chunks:///_virtual/PREFABS.ts"),
      System.import("chunks:///_virtual/GuildData.ts")
    ]).then(function (a) {
      guildUIRefs = {
        C: a[0] && a[0].CommonUIInterface,
        U: a[1] && a[1].FrameworkManager && a[1].FrameworkManager.GetManager("IUIManager"),
        P: a[2] && a[2].PREFABS,
        D: a[3] && a[3].GuildData && a[3].GuildData.Instance
      };
      return guildUIRefs;
    });
  }

  function showGuildWindowFallback(reason) {
    if (!guildUIRefs) return;
    var U = guildUIRefs.U, P = guildUIRefs.P, D = guildUIRefs.D;
    if (!U || !P || !D) return;
    var shown = null;
    try {
      shown = U.GetWindow(P.GuildIntroPop.PackageName, P.GuildIntroPop.AssetName, "Pop") ||
        U.GetWindow(P.GuildMainInfoView.PackageName, P.GuildMainInfoView.AssetName, "Pop");
    } catch (e) {}
    if (!shown) {
      console.log("@@ guild window missing (" + reason + "); opening official UI directly");
      U.ShowWindow(D.IsHaveGuild() ? P.GuildMainInfoView : P.GuildIntroPop, "Pop", null);
    }
  }

  function patchGuildOpen(attempt) {
    attempt = attempt || 0;
    if (window.__zhGuildPatched) return;
    if (!window.__zhMainGameReady) {
      if (attempt < 40) nativeSetTimeout(function () { patchGuildOpen(attempt + 1); }, 500);
      return;
    }
    if (!window.System || !System.import) return;
    System.import("chunks:///_virtual/GuildData.ts").then(function (m) {
      var D = m && m.GuildData && m.GuildData.Instance;
      if (!D || typeof D.OpenGuildWindow !== "function" || D.OpenGuildWindow.__zhPatched) {
        // GuildData may not be constructed yet during the very first lobby
        // frames; retry briefly so the guide's first guild click is covered.
        if (attempt < 40) nativeSetTimeout(function () { patchGuildOpen(attempt + 1); }, 500);
        return;
      }
      var orig = D.OpenGuildWindow;
      D.OpenGuildWindow = function () {
        var self = this, args = arguments;
        var refs = guildUIRefs;
        if (refs && refs.C) {
          try { refs.C.CheckAndloadScriptBundle("MainBundleScript"); } catch (e) {}
          try { refs.C.CheckAndloadScriptBundle("GuildBundleScript"); } catch (e) {}
          var ret = orig.apply(self, args);
          nativeSetTimeout(function () { showGuildWindowFallback("sync"); }, 220);
          nativeSetTimeout(function () { showGuildWindowFallback("sync-late"); }, 900);
          return ret;
        }
        return System.import("chunks:///_virtual/CommonUIInterface.ts").then(function (cm) {
          var C = cm && cm.CommonUIInterface;
          if (!C || !C.CheckAndloadScriptBundle) throw new Error("CommonUIInterface missing");
          return C.CheckAndloadScriptBundle("MainBundleScript").then(function () {
            return C.CheckAndloadScriptBundle("GuildBundleScript");
          });
        }).then(function () {
          return loadGuildUIRefs();
        }).then(function () {
          var ret = orig.apply(self, args);
          nativeSetTimeout(function () { showGuildWindowFallback("async"); }, 220);
          return ret;
        }).catch(function (e) {
          var msg = String((e && e.message) || e);
          console.log("@@ guild open failed: " + msg);
          if (window.__lpToast) window.__lpToast("仙门打开失败：" + msg);
        });
      };
      D.OpenGuildWindow.__zhPatched = true;
      window.__zhGuildPatched = true;
      ensureAssetBundle("GuildBundle");
      // Preload the script and all UI manager refs so the first click opens the
      // real guild window synchronously instead of waiting for bundle loads.
      loadGuildUIRefs().then(function (refs) {
        if (!refs || !refs.C) return;
        return refs.C.CheckAndloadScriptBundle("MainBundleScript").then(function () {
          return refs.C.CheckAndloadScriptBundle("GuildBundleScript");
        });
      }).catch(function (e) {
        console.log("@@ guild preload failed: " + ((e && e.message) || e));
      });
      console.log("@@ patched GuildData.OpenGuildWindow");
    }).catch(function (e) {
      console.log("@@ guild patch skipped: " + ((e && e.message) || e));
      if (attempt < 40) nativeSetTimeout(function () { patchGuildOpen(attempt + 1); }, 500);
    });
  }

  // ---------------------------------------------------------------
  // Arena bootstrap. SLGArenaData.CanShowEntrance() only looks at the
  // server list, but the official SLGArenaMainPop is the only place that
  // sends CSGVGDouFaListReq. That is a chicken-and-egg: the building click
  // sees CanShowEntrance() === false and only shows "斗法活动暂未开启".
  // Request the list once after the lobby is live and let the entrance
  // check fall back to the client's arena config/unlock state.
  function patchArenaData(attempt) {
    attempt = attempt || 0;
    if (window.__zhArenaPatched) return;
    if (!window.__zhMainGameReady) {
      if (attempt < 40) nativeSetTimeout(function () { patchArenaData(attempt + 1); }, 500);
      return;
    }
    Promise.all([
      System.import("chunks:///_virtual/SLGArenaData.ts"),
      System.import("chunks:///_virtual/ConfigManager2.ts")
    ]).then(function (a) {
      var mod = a[0], CM = a[1];
      var D = mod && mod.SLGArenaData && mod.SLGArenaData.Instance;
      var tables = CM && CM.ConfigManager && CM.ConfigManager.Instance && CM.ConfigManager.Instance.Tables;
      if (!D || typeof D.CanShowEntrance !== "function" || !tables || !tables.TbGvgDoufa) {
        if (attempt < 40) nativeSetTimeout(function () { patchArenaData(attempt + 1); }, 500);
        return;
      }
      var all = tables.TbGvgDoufa.getDataList();
      var orig = D.CanShowEntrance;
      if (!orig.__zhArenaPatched) {
        D.CanShowEntrance = function () {
          if (orig.apply(this, arguments)) return true;
          // Do not advertise peak-arena configs; SLGArenaMainPop filters them.
          for (var i = 0; i < all.length; i++) {
            var id = all[i].id;
            try {
              if (mod.SLGArenaData.FilterArenaType(id)) continue;
              if (this.IsUnlock(id)) return true;
            } catch (e) {}
          }
          return false;
        };
        D.CanShowEntrance.__zhArenaPatched = true;
        orig.__zhArenaPatched = true;
      }
      var arenaUnlocked = false;
      for (var j = 0; j < all.length; j++) {
        var aid = all[j].id;
        try {
          if (mod.SLGArenaData.FilterArenaType(aid)) continue;
          if (D.IsUnlock(aid)) { arenaUnlocked = true; break; }
        } catch (e) {}
      }
      window.__zhArenaPatched = true;
      var loginDone = !!(zhGameConst && zhGameConst.IsLoginComplete);
      var canReqArena = query.nosocket !== "1" && !window.__zhArenaReqSent &&
        typeof D.CSGVGDouFaListReq === "function" &&
        window.__zhSocketOpen && loginDone && arenaUnlocked &&
        !isGuideSystemActive() && !isLoginPanelActive();
      if (canReqArena) {
        ensureAssetBundle("SLGArenaBundle");
        ensureAssetBundle("BattlePassBundle");
        window.__zhArenaReqSent = true;
        try {
          console.log("@@ SLGArena: request arena list (unlocked & post-tutorial)");
          D.CSGVGDouFaListReq();
        } catch (e) {
          console.log("@@ SLGArena list request failed: " + ((e && e.message) || e));
        }
      }
    }).catch(function (e) {
      console.log("@@ arena patch skipped: " + ((e && e.message) || e));
      if (attempt < 40) nativeSetTimeout(function () { patchArenaData(attempt + 1); }, 500);
    });
  }

  // ---------- gentle guide blocker recovery + post-boot cleanup ----------
  var gentleBlockedSince = 0;
  var gentleReleaseCount = 0;
  var bootCleanupDone = false;
  var skipGuideGuard = String(query.skipGuideGuard || "") === "1";

  function guideHasVisibleStep(guide) {
    if (!guide || !guide.active) return false;
    var kids = guide.children || [];
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].active && nodeShowsContent(kids[i], 0)) return true;
    }
    return false;
  }

  function hasActiveTimelineOrSkillGuide() {
    try {
      var cc = window.cc;
      var scene = cc && cc.director && cc.director.getScene();
      if (!scene) return false;
      var found = false;
      function walk(n) {
        if (found || !n || !n.activeInHierarchy) return;
        var nm = String(n.name || "");
        if (/GuideTimeLinePlay1|GuideSelectSkillPop|GuideTimeline|GuideSelectSkill/i.test(nm)) {
          found = true;
          return;
        }
        var ch = n.children || [];
        for (var i = 0; i < ch.length; i++) walk(ch[i]);
      }
      walk(scene);
      return found;
    } catch (e) { return false; }
  }

  function manualReleaseGuideMask() {
    // Debug helper: release input blockers WITHOUT clearing the Guide's
    // mGuide/mCallback state, so popup callbacks that read mGuide.params keep
    // working; also close any half-open guide cost popup.
    var did = false;
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      var disableBlocks = function (node) {
        if (!node) return;
        var comps = node.components || [];
        for (var i = 0; i < comps.length; i++) {
          var c = comps[i];
          var cls = c && (c.__classname__ || (c.constructor && c.constructor.name));
          if (cls === "cc.BlockInputEvents" && c.enabled) { c.enabled = false; did = true; }
        }
        var ch = node.children || [];
        for (var j = 0; j < ch.length; j++) disableBlocks(ch[j]);
      };
      var guide = cc.find("Canvas/Groups/Group-Guide/Guide");
      var blockLayer = cc.find("Canvas/Groups/Group-Guide/GuideBlockInputLayer");
      var lobbyBlock = cc.find("Canvas/Groups/Group-Status/LobbyBlockInput");
      disableBlocks(guide);
      if (blockLayer) {
        disableBlocks(blockLayer);
        if (blockLayer.active) { blockLayer.active = false; did = true; }
      }
      if (lobbyBlock) {
        disableBlocks(lobbyBlock);
        if (lobbyBlock.active) { lobbyBlock.active = false; did = true; }
      }
      if (guide) {
        var kids = guide.children || [];
        for (var k = 0; k < kids.length; k++) {
          var nm = String(kids[k].name || "");
          if (kids[k].active && (/Finger|BlockEvent|Mask|Touch/.test(nm))) {
            kids[k].active = false; did = true;
          }
        }
      }
      var costPop = cc.find("Canvas/Groups/Group-Pop/GuideSelectCostPop");
      if (costPop && costPop.active) { costPop.active = false; did = true; }
    } catch (e) {}
    console.log("@@ guide manual release (debug) did=" + did);
    return did;
  }
  window.__zhManualReleaseGuideMask = manualReleaseGuideMask;

  var postTutorialPreloadDone = false;
  var postTutorialPreloadScheduled = false;
  function schedulePostTutorialPreload(delayMs) {
    if (postTutorialPreloadDone || postTutorialPreloadScheduled) return;
    postTutorialPreloadScheduled = true;
    nativeSetTimeout(function () {
      postTutorialPreloadScheduled = false;
      if (postTutorialPreloadDone) return;
      if (isGuideSystemActive() || isLoginPanelActive()) {
        schedulePostTutorialPreload(3000);
        return;
      }
      postTutorialPreloadDone = true;
      evictLargeTextCache();
      releaseBootOnlyAssets();
      console.log("@@ preload core script bundles (guild/arena, post-tutorial)");
      loadScriptBundle("GuildBundleScript", {});
      loadScriptBundle("SLGArenaBundleScript", {});
      patchGuildOpen();
      patchArenaData();
      ensureAssetBundle("GuildBundle");
      ensureAssetBundle("SLGArenaBundle");
      ensureAssetBundle("BattlePassBundle");
    }, delayMs || 3500);
  }

  // Browser runtime has no WeChat/Tuyoo native pay bridge: the SDK's pay()
  // never calls back, so paid gifts silently do nothing.  Simulate a local
  // payment success by sending the same CSGMRecharge the client itself sends
  // in its GM-pay mode, then invoke the client's pay callback.
  function patchLocalPay() {
    if (window.__zhLocalPayPatched || window.__zhLocalPayPending) return;
    if (typeof System === "undefined" || !System || typeof System.import !== "function") return;
    // Wait for the lobby: importing PlatformInstance.ts before the framework
    // subpackage has finished registering it poisons the module for the Start
    // scene and breaks the whole boot ("Unable to instantiate PlatformInstance").
    try {
      var cc0 = window.cc;
      if (!cc0 || !cc0.find || !cc0.find("Canvas/Groups/Group-Panel/LobbyPanel")) return;
    } catch (e) { return; }
    window.__zhLocalPayPending = true;
    System.import("chunks:///_virtual/PlatformInstance.ts").then(function (m) {
      window.__zhLocalPayPending = false;
      var pl = m && m.PlatformInstance && m.PlatformInstance.ins();
      if (!pl || typeof pl.pay !== "function" || pl.__zhLocalPayPatched) return;
      var orig = pl.pay;
      pl.pay = function (payType, prodId, prodPrice, prodName, prodCount, prodOrderId, appInfo, extraParams, cb) {
        try {
          var info = null;
          try { info = JSON.parse(String(appInfo || "")); } catch (e) {}
          var commodityId = info && Number(info.rechargeId) > 0 ? Number(info.rechargeId) : 0;
          System.import("chunks:///_virtual/GameNet.ts").then(function (gm) {
            var GN = gm && (gm.GameNet || gm.default);
            var inst = GN && (GN.Instance || GN.instance || (GN.ins && GN.ins()));
            try { if (GN && GN.prototype) installGameNetPatches(GN); } catch (e) {}
            try { rememberGameNetInstance(inst); } catch (e) {}
            var pb = window.pb;
            if (inst && typeof inst.Send === "function" && pb && pb.CSGMRecharge) {
              inst.Send(pb.CSGMRecharge.create({
                GoodsID: String(prodId || ""),
                Args: String(appInfo || ""),
                CommodityId: commodityId
              }));
            }
          }).catch(function (e) {
            console.log("@@ local pay reject fail " + ((e && e.message) || e));
          });
          nativeSetTimeout(function () {
            try { if (typeof cb === "function") cb({ event: "SDK_WX_PAY_SUCCESS" }); } catch (e) {}
          }, 250);
        } catch (e) {
          console.log("@@ local pay bridge failed " + ((e && e.message) || e));
          try { orig.call(pl, payType, prodId, prodPrice, prodName, prodCount, prodOrderId, appInfo, extraParams, cb); } catch (e2) {}
        }
      };
      pl.__zhLocalPayPatched = true;
      window.__zhLocalPayPatched = true;
      console.log("@@ patched PlatformInstance.pay (local simulated recharge)");
    }).catch(function () {
      window.__zhLocalPayPending = false;
    });
  }

  function isLobbyBlockInputBlocking(blkLobby) {
    if (!blkLobby || !blkLobby.activeInHierarchy) return false;
    var comp = null;
    try { comp = blkLobby.getComponent("LobbyBlockInput"); } catch (e) {}
    if (comp) {
      return !!(
        (comp.m_Node_BlockInput && comp.m_Node_BlockInput.activeInHierarchy) ||
        (comp.m_Node_touchMask && comp.m_Node_touchMask.activeInHierarchy)
      );
    }
    return isComponentBlocking(blkLobby);
  }

  function isWaitingBlocking() {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return false;
      var w = cc.find("Canvas/Groups/Group-System/Waiting");
      if (!w || !w.activeInHierarchy) return false;
      var comp = null;
      try { comp = w.getComponent("WaitingWindow"); } catch (e) {}
      if (comp && comp.mBlockInputEvents) return !!comp.mBlockInputEvents.enabled;
      return isComponentBlocking(w);
    } catch (e) { return false; }
  }

  // ---------------------------------------------------------------
  // opt17: building view sync / mIsSending safety / redundant refresh
  // guard, and stuck tutorial guide recovery (guides 50051/50052/1085).
  // ---------------------------------------------------------------
  var buildingState = {
    patched: false,
    pending: false,
    BD: null,
    BCProto: null,
    cmpProto: null,
    cdMgr: null,
    commonUIFacade: null,
    eventsBound: false,
    resumed50052: false,
    repairGuideId: 0,
    repairGuideSince: 0
  };
  function buildingViewKey(comp) {
    try {
      var BD = buildingState.BD;
      if (!BD || !comp || !comp.mBuildId) return "";
      var id = comp.mBuildId;
      var st = BD.GetBuildingStatus(id);
      var lv = BD.GetBuildingLv(id);
      var info = typeof BD.GetBuildingData === "function" ? BD.GetBuildingData(id) : null;
      var end = (info && info.UpgradeEndTime) || 0;
      var show = typeof BD.IsShowBuilding === "function" ? (BD.IsShowBuilding(id) ? 1 : 0) : 1;
      return show + "|" + st + "|" + lv + "|" + end;
    } catch (e) { return ""; }
  }
  function findBuildingCommonById(buildId) {
    try {
      var cc = window.cc;
      var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
      if (!scene || !buildId) return null;
      var target = "building_" + buildId;
      var BC = buildingState.BCProto && buildingState.BCProto.constructor;
      var found = null;
      function walk(n) {
        if (found || !n || !n.active) return;
        if (n.name === target) {
          var c = null;
          try {
            if (BC) c = n.getComponent(BC);
            if (!c) c = n.getComponent("BuildingCommon");
          } catch (e) {}
          if (c && (!c.mBuildId || c.mBuildId === buildId)) { found = c; return; }
        }
        var kids = n.children || [];
        for (var i = 0; i < kids.length; i++) walk(kids[i]);
      }
      walk(scene);
      return found;
    } catch (e) { return null; }
  }
  function syncBuildingViewNow(comp, force) {
    try {
      var BD = buildingState.BD;
      if (!comp || !BD || !comp.mBuildId || typeof comp.UpdateBuilding !== "function") return;
      if (typeof BD.IsShowBuilding === "function" && !BD.IsShowBuilding(comp.mBuildId)) return;
      var st = BD.GetBuildingStatus(comp.mBuildId);
      var key = buildingViewKey(comp);
      var outOfSync = force || comp.mStatus !== st || !comp.__zhViewSynced || (key && comp.__zhViewKey !== key);
      if (!outOfSync) return;
      if (comp.__zhSyncing) return;
      comp.__zhSyncing = true;
      try {
        comp.UpdateBuilding();
      } finally {
        comp.__zhSyncing = false;
      }
      if (comp.mStatus === st) {
        comp.__zhViewSynced = true;
        comp.__zhViewKey = buildingViewKey(comp);
      }
    } catch (e) {}
  }
  function onBuildingDataUpdate(ev) {
    try {
      var list = ev && ev.list;
      if (!list || !list.length) return;
      for (var i = 0; i < list.length; i++) {
        var c = findBuildingCommonById(list[i]);
        if (c) syncBuildingViewNow(c, false);
      }
    } catch (e) {}
  }
  function onBuildingGrown(ev) {
    try {
      var id = ev && ev.value;
      if (!id) return;
      var c = findBuildingCommonById(id);
      if (c && c.mBuildingDiffusionCmp) {
        c.mBuildingDiffusionCmp.mIsSending = false;
        if (typeof c.mBuildingDiffusionCmp.UpdateExpandButton === "function") {
          try { c.mBuildingDiffusionCmp.UpdateExpandButton(); } catch (e) {}
        }
      }
    } catch (e) {}
  }
  function patchBuildingSync() {
    if (buildingState.patched || buildingState.pending) return;
    try {
      var cc = window.cc;
      if (!cc || !cc.find || !window.System || !System.import) return;
      // Wait until the lobby panel (MainBundleScript) exists so its virtual chunks are registered.
      if (!cc.find("Canvas/Groups/Group-Panel/LobbyPanel")) return;
      buildingState.pending = true;
      Promise.all([
        System.import("chunks:///_virtual/BuildingData.ts"),
        System.import("chunks:///_virtual/BuildingCommon.ts"),
        System.import("chunks:///_virtual/BuildingDiffusionCmp.ts"),
        System.import("chunks:///_virtual/BuildingCDMgr.ts"),
        System.import("chunks:///_virtual/EventDefine.ts"),
        System.import("chunks:///_virtual/EventManager2.ts")
      ]).then(function (a) {
        buildingState.pending = false;
        var BD = a[0] && a[0].BuildingData && a[0].BuildingData.Instance;
        var BC = a[1] && a[1].BuildingCommon;
        var DC = a[2] && a[2].BuildingDiffusionCmp;
        var CDM = a[3] && a[3].BuildingCDMgr;
        var ED = a[4] && a[4].EventDefine;
        var EM = a[5] && a[5].EventManager && a[5].EventManager.Instance;
        if (!BD || !BC || !BC.prototype || !ED || !EM) return;
        buildingState.BD = BD;
        buildingState.BCProto = BC.prototype;
        if (DC && DC.prototype) buildingState.cmpProto = DC.prototype;
        if (CDM && CDM.prototype) buildingState.cdMgr = CDM;

        // 1) BuildingCommon.UpdateBuilding bookkeeping + onEnable view reconciliation.
        if (!BC.prototype.__zhViewSyncPatched) {
          BC.prototype.__zhViewSyncPatched = true;
          var origUpdate = BC.prototype.UpdateBuilding;
          if (typeof origUpdate === "function") {
            BC.prototype.UpdateBuilding = function () {
              var r = origUpdate.apply(this, arguments);
              try {
                if (this.mBuildId) {
                  var st = BD.GetBuildingStatus(this.mBuildId);
                  if (this.mStatus === st) {
                    this.__zhViewSynced = true;
                    this.__zhViewKey = buildingViewKey(this);
                  }
                }
              } catch (e) {}
              return r;
            };
          }
          var origOnEnable = BC.prototype.onEnable;
          BC.prototype.onEnable = function () {
            var r = typeof origOnEnable === "function" ? origOnEnable.apply(this, arguments) : undefined;
            try {
              if (this.mBuildId && this.__zhViewSynced && !this.__zhSyncing) {
                if (!(typeof BD.IsShowBuilding === "function" && !BD.IsShowBuilding(this.mBuildId))) {
                  var st = BD.GetBuildingStatus(this.mBuildId);
                  var key = buildingViewKey(this);
                  if (this.mStatus !== st || (key && this.__zhViewKey && key !== this.__zhViewKey)) {
                    this.__zhSyncing = true;
                    try { this.UpdateBuilding(); } finally { this.__zhSyncing = false; }
                  }
                }
              }
            } catch (e) {}
            return r;
          };
        }

        // 2) BuildingCDMgr: skip redundant immediate level-up refresh when not upgrading.
        if (CDM && CDM.prototype && !CDM.prototype.__zhCdGuardPatched) {
          CDM.prototype.__zhCdGuardPatched = true;
          var origProcessCD = CDM.prototype.ProcessCD;
          if (typeof origProcessCD === "function") {
            CDM.prototype.ProcessCD = function (id) {
              try {
                if (id) {
                  var up = typeof BD.GetIsUpgrading === "function" ? BD.GetIsUpgrading(id) : !!BD.GetBuildingUpgradeEndTime(id);
                  if (!up) {
                    try { if (typeof this.CleanLvUpTimer === "function") this.CleanLvUpTimer(id); } catch (e) {}
                    return;
                  }
                }
              } catch (e) {}
              return origProcessCD.apply(this, arguments);
            };
          }
        }

        // 3) Global listeners: DATA_UPDATE -> refresh view only if status/level/end changed;
        //    GROWN (SCSpiritBuildingExpand) -> clear diffusion mIsSending guard.
        if (!buildingState.eventsBound) {
          buildingState.eventsBound = true;
          try { EM.on(ED.BUILD_INFO.DATA_UPDATE, onBuildingDataUpdate, null); } catch (e) {}
          try { EM.on(ED.BUILD_INFO.GROWN, onBuildingGrown, null); } catch (e) {}
        }
        buildingState.patched = true;
        console.log("@@ patched building view sync (DATA_UPDATE/onEnable), mIsSending GROWN reset, BuildingCDMgr guard");
      }).catch(function (e) {
        buildingState.pending = false;
      });
    } catch (e) { buildingState.pending = false; }
  }

  function loadCommonUIFacade(cb) {
    if (buildingState.commonUIFacade) {
      try { cb(buildingState.commonUIFacade); } catch (e) {}
      return;
    }
    try {
      if (!window.System || !System.import) return;
      System.import("chunks:///_virtual/CommonUIInterface.ts").then(function (m) {
        var C = (m && m.CommonUIInterface) || null;
        if (C) buildingState.commonUIFacade = C;
        if (C) { try { cb(C); } catch (e) {} }
      }).catch(function () {});
    } catch (e) {}
  }
  function getGuideComponent(g) {
    if (!g) return null;
    var cc = window.cc;
    try {
      var C = cc && cc.js && cc.js.getClassByName && cc.js.getClassByName("Guide");
      if (C) { var c = g.getComponent(C); if (c) return c; }
    } catch (e) {}
    try { var c2 = g.getComponent("Guide"); if (c2) return c2; } catch (e) {}
    try {
      var comps = g.components || g._components || [];
      for (var i = 0; i < comps.length; i++) {
        var c3 = comps[i];
        if (c3 && "mIsGuide" in c3 && typeof c3.CloseGuide === "function") return c3;
      }
    } catch (e) {}
    return null;
  }
  function isAnyPopupWindowOpen() {
    try {
      var cc = window.cc;
      var pop = cc && cc.find && cc.find("Canvas/Groups/Group-Pop");
      if (!pop || !pop.activeInHierarchy) return false;
      var kids = pop.children || [];
      for (var i = 0; i < kids.length; i++) {
        if (kids[i] && kids[i].active && kids[i].activeInHierarchy) return true;
      }
    } catch (e) {}
    return false;
  }
  function isPopupWindowOpen(namePart) {
    try {
      var cc = window.cc;
      var pop = cc && cc.find && cc.find("Canvas/Groups/Group-Pop");
      if (!pop || !pop.activeInHierarchy) return false;
      var stack = [pop];
      while (stack.length) {
        var n = stack.pop();
        if (!n || !n.active) continue;
        if (String(n.name || "").indexOf(namePart) >= 0) return true;
        var kids = n.children || [];
        for (var i = 0; i < kids.length; i++) stack.push(kids[i]);
      }
    } catch (e) {}
    return false;
  }
  function forceCloseGuideState(g, gc, reason) {
    var did = false;
    try {
      if (gc && typeof gc.CloseGuide === "function" && gc.mIsGuide) { gc.CloseGuide(); did = true; }
    } catch (e) {}
    try {
      if (gc && gc.mIsGuide) { gc.mIsGuide = false; did = true; }
      if (gc) {
        if (gc.mBlockCount > 0) { gc.mBlockCount = 0; did = true; }
        if (gc.mBlockWithGuideCount > 0) { gc.mBlockWithGuideCount = 0; did = true; }
        gc.mCallback = null;
        gc.mCallbackTimeline = null;
      }
    } catch (e) {}
    if (!did) {
      loadCommonUIFacade(function (C) { try { if (C && C.CloseGuide) C.CloseGuide(); } catch (e) {} });
    }
    try {
      var root = window.cc.find("Canvas/Groups/Group-Guide");
      if (root && root.active) root.active = false;
      if (g && g.children) {
        for (var i = 0; i < g.children.length; i++) if (g.children[i].active) g.children[i].active = false;
      }
    } catch (e) {}
    console.log("@@ " + reason + " -> cleared stuck guide state (IsGuiding=false)");
  }
  function readGuideGuiding(facade, cb) {
    try {
      if (zhGuideClass && typeof zhGuideClass.IsGuiding === "function") {
        cb(!!zhGuideClass.IsGuiding());
        return;
      }
    } catch (e) {}
    try {
      var cc = window.cc;
      var g = cc && cc.find && cc.find("Canvas/Groups/Group-Guide/Guide");
      var gc = getGuideComponent(g);
      if (gc) { cb(!!gc.mIsGuide); return; }
    } catch (e) {}
    try {
      if (facade && typeof facade.IsGuiding === "function") {
        var called = false;
        var res = facade.IsGuiding(function (v) { called = true; cb(!!v); });
        if (!called) cb(typeof res === "boolean" ? res : false);
        return;
      }
    } catch (e) {}
    cb(false);
  }
  function resumeGuide50052(attempt) {
    attempt = attempt || 0;
    nativeSetTimeout(function () {
      loadCommonUIFacade(function (C) {
        readGuideGuiding(C, function (still) {
          if (still) {
            if (attempt < 4) resumeGuide50052(attempt + 1);
            return;
          }
          try {
            if (C && typeof C.ShowCommonGuide === "function") {
              C.ShowCommonGuide(50052);
              console.log("@@ resumed tutorial guide 50052 after clearing stuck 5005114");
              // Verify it actually started (ShowCommonGuide silently skips while the
              // guide window is still loading); guide 50052 cannot finish in 900ms
              // without the player's finger clicks, so !IsGuiding() means it was skipped.
              if (attempt < 4) {
                nativeSetTimeout(function () {
                  readGuideGuiding(C, function (started) {
                    if (!started) resumeGuide50052(attempt + 1);
                  });
                }, 900);
              }
            }
          } catch (e) {}
        });
      });
    }, 250);
  }
  function repairStuckGuideState() {
    try {
      var cc = window.cc;
      if (!cc || !cc.find) return;
      var g = cc.find("Canvas/Groups/Group-Guide/Guide");
      if (!g || !g.active) { buildingState.repairGuideId = 0; buildingState.repairGuideSince = 0; return; }
      var gc = getGuideComponent(g);
      var isGuiding = false, guideId = 0, group = 0;
      if (gc) {
        isGuiding = !!gc.mIsGuide;
        guideId = (gc.mGuide && Number(gc.mGuide.id)) || 0;
        group = Number(gc.mGroupId) || 0;
      } else if (zhGuideClass && typeof zhGuideClass.IsGuiding === "function") {
        try { isGuiding = !!zhGuideClass.IsGuiding(); } catch (e) {}
      } else if (buildingState.commonUIFacade && typeof buildingState.commonUIFacade.IsGuiding === "function") {
        try {
          var syncGot = false;
          buildingState.commonUIFacade.IsGuiding(function (v) { syncGot = true; isGuiding = !!v; });
          if (!syncGot) isGuiding = false;
        } catch (e) { isGuiding = false; }
      } else {
        loadCommonUIFacade(function () {});
      }
      if (!isGuiding) { buildingState.repairGuideId = 0; buildingState.repairGuideSince = 0; return; }
      if (guideHasVisibleStep(g)) { buildingState.repairGuideId = 0; buildingState.repairGuideSince = 0; return; }
      if (isLoginPanelActive() || hasActiveTimelineOrSkillGuide()) return;
      var t = nowMs();
      var key = guideId || group;
      if (buildingState.repairGuideId !== key) {
        buildingState.repairGuideId = key;
        buildingState.repairGuideSince = t;
      }
      var waited = t - buildingState.repairGuideSince;
      if (guideId === 5005114) {
        if (isPopupWindowOpen("GuideSelectFangYuTa")) return;
        if (isAnyPopupWindowOpen()) return;
        var hasBD = !!(buildingState.BD && typeof buildingState.BD.GetBuildingLv === "function");
        var lv = 0;
        if (hasBD) {
          try { lv = buildingState.BD.GetBuildingLv(74001) || 0; } catch (e) {}
        } else if (waited < 6000) {
          return;
        }
        // At Lv>=1 OpenBuilding case 129 can never open GuideSelectFangYuTa, so the
        // view-wait can never resolve; at Lv0 give slow prefab/window loads a long
        // grace period before touching the legitimate 50051 flow.
        var limitMs = lv >= 1 ? 2000 : 10000;
        if (waited < limitMs) return;
        forceCloseGuideState(g, gc, "stuck guide 5005114 waiting pop_GuideSelectFangYuTa (74001 Lv" + lv + ")");
        buildingState.repairGuideId = 0;
        buildingState.repairGuideSince = 0;
        if (lv >= 1 && !buildingState.resumed50052) {
          buildingState.resumed50052 = true;
          resumeGuide50052(0);
        }
        return;
      }
      // Other view-wait guides may legitimately wait for the player to open a view;
      // do not auto-close them here (dismissStuckGuide still handles real blockers).
    } catch (e) {}
  }
  function guideGuardTick() {
    if (skipGuideGuard) return;
    if (!pageHidden) {
      try {
        if (!isLoginPanelActive() && !hasActiveTimelineOrSkillGuide()) {
          // Do NOT call guideIdleGuard() here: toggling Group-Guide.active off
          // mid-guide pauses scheduleOnce/tweens on the Guide window (model 70
          // ShowWorldMapSimpleParent, model 8/42/66 etc.) and deadlocks the tutorial.
          repairStuckGuideState();
        }
      } catch (e) {}
    }
    nativeSetTimeout(guideGuardTick, 400);
  }

  // Runs post-lobby setup/preloads and (unless ?skipGuideGuard=1) a gentle
  // recovery that NEVER touches LoginPanel, active GuideTimeLinePlay1 /
  // GuideSelectSkillPop, or real visible guide steps; it only releases
  // genuinely blocking invisible masks after 15s.
  function maintenanceTick() {
    if (!pageHidden) {
      try {
        var cc = window.cc;
        if (cc && cc.find) {
          releaseLeakedTowerPreEnterBlocker();
          try { patchGuideBlockInput(); } catch (e) {}
          try { patchBuildingSync(); } catch (e) {}
          prepareBuildInfo();
          patchRewardItemIcons();
          patchCommonRewardPop();
          patchLoginPanelServerLabel();
          patchLocalPay();
          patchGameNetHeartbeat();
          dismissStaleDisconnect();
          cleanupLingeringAlertScreen();

          if (!bootCleanupDone) {
            var lobbyBlock = cc.find("Canvas/Groups/Group-Status/LobbyBlockInput");
            if (lobbyBlock && window.__zhMainGameReady) {
              bootCleanupDone = true;
              patchGuildOpen();
              patchArenaData();
              markUserInput();
              try {
                var dl = cc.assetManager && cc.assetManager.downloader;
                if (dl) {
                  dl.maxConcurrency = profile.maxConcurrency;
                  dl.maxRequestsPerFrame = profile.maxRequestsPerFrame;
                }
              } catch (e) {}
              schedulePostTutorialPreload(3500);
            }
          }

          if (!skipGuideGuard) {
            if (isLoginPanelActive() || hasActiveTimelineOrSkillGuide()) {
              gentleBlockedSince = 0;
            } else {
              var blkLayer = cc.find("Canvas/Groups/Group-Guide/GuideBlockInputLayer");
              var blkLobby = cc.find("Canvas/Groups/Group-Status/LobbyBlockInput");
              var blkEvent = cc.find("Canvas/Groups/Group-Guide/Guide/BlockEvent@");
              var guide = cc.find("Canvas/Groups/Group-Guide/Guide");
              var blocked = isComponentBlocking(blkLayer) ||
                isLobbyBlockInputBlocking(blkLobby) ||
                (blkEvent && blkEvent.activeInHierarchy) ||
                isWaitingBlocking();
              var visible = guideHasVisibleStep(guide);
              if (blocked && !visible) {
                if (!gentleBlockedSince) gentleBlockedSince = nowMs();
                if (nowMs() - gentleBlockedSince > 15000) {
                  gentleReleaseCount++;
                  console.log("@@ gentle guide recovery: invisible blocker held " +
                    Math.round((nowMs() - gentleBlockedSince) / 1000) + "s, releasing #" + gentleReleaseCount);
                  dismissStuckGuide("gentle invisible blocker >15s");
                  gentleBlockedSince = 0;
                }
              } else {
                gentleBlockedSince = 0;
              }
            }
          }
        }
      } catch (e) {}
    }
    nativeSetTimeout(maintenanceTick, 1500);
  }
  nativeSetTimeout(maintenanceTick, 900);
  nativeSetTimeout(guideGuardTick, 700);

  console.log("[harness] ready quality=" + qualityTier + " dpr=" + DPR + " aa=" + profile.antialias + " fps=" + (RAF_FPS || "auto"));
})();
