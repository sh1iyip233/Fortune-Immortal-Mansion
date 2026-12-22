/* Account auth gate, bridge to game login, and in-game account/mute pill.
 * Loaded BEFORE game.js (see index.html); captures native localStorage before
 * the Cocos engine adapter swaps window.localStorage for the wx wrapper.
 */
(function () {
  "use strict";

  var nativeLS = window.localStorage;
  // The Cocos web adapter swaps window.document/localStorage method refs once
  // the game boots. Capture the real DOM handles while they are still native.
  var nativeDoc = window.document;
  var nativeBody = nativeDoc.body;
  var nativeHead = nativeDoc.head;
  var nativeDocEl = nativeDoc.documentElement;
  var nativeGetById = nativeDoc.getElementById.bind(nativeDoc);
  var nativeCreateElement = nativeDoc.createElement.bind(nativeDoc);
  var nativeAddDocListener = nativeDoc.addEventListener.bind(nativeDoc);
  var nativeQuerySelector = nativeDoc.querySelector.bind(nativeDoc);
  var nativeGetComputedStyle = window.getComputedStyle.bind(window);
  var TOKEN_KEY = "__zh_auth_token__";
  var API_BASE = "http://" + (location.hostname || "127.0.0.1") + ":5300";
  var nativeSetTimeout = window.setTimeout.bind(window);
  var nativeClearTimeout = window.clearTimeout.bind(window);
  var nativeWinAdd = window.addEventListener.bind(window);

  var readyResolve = null;
  var readyResolved = false;
  window.__zhAuthReady = new Promise(function (resolve) { readyResolve = resolve; });

  var session = null;
  var explicitLoginPending = false;
  var lastRetry = null;
  var busy = false;
  var activeTab = "login";

  // ---------- helpers ----------
  function $(id) { return nativeGetById(id); }

  function api(path, opts) {
    opts = opts || {};
    var headers = {};
    if (opts.token) headers["Authorization"] = "Bearer " + opts.token;
    var init = { method: opts.method || "GET", headers: headers };
    if (opts.body !== undefined && opts.body !== null) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    var timer = null;
    if (typeof AbortController === "function") {
      var ctrl = new AbortController();
      init.signal = ctrl.signal;
      timer = nativeSetTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 15000);
    }
    return fetch(API_BASE + path, init).then(function (resp) {
      if (timer) nativeClearTimeout(timer);
      return resp.text().then(function (txt) {
        var data = {};
        try { data = txt ? JSON.parse(txt) : {}; } catch (e) {
          data = { ok: false, error: "服务器返回格式异常" };
        }
        return { ok: resp.ok, status: resp.status, data: data || {} };
      });
    }, function (err) {
      if (timer) nativeClearTimeout(timer);
      throw err;
    });
  }

  function wsHost() {
    return (typeof location !== "undefined" && location.hostname) || "127.0.0.1";
  }

  // Used by patched web/subpackages/main_game/game.js.
  window.__zhGetAuthLoginData = function (source) {
    var a = window.__zhAuthSession;
    if (!a || !a.userId || !a.token) {
      console.error("[zh-auth] missing auth session in " + (source || "game"));
      if (typeof window.__zhShowAuthGate === "function") {
        window.__zhShowAuthGate({ message: "登录会话已失效，请重新登录" });
      }
      return null;
    }
    var port = Number(a.wsPort) > 0 ? Number(a.wsPort) : 5300;
    var uname = a.nickname || a.username || ("user" + a.userId);
    return {
      userId: Number(a.userId),
      userName: String(uname),
      authorCode: String(a.token),
      purl: "",
      token: String(a.token),
      wxgame_openid: "acc_" + a.userId,
      wxgame_session_key: String(a.token),
      tcpsrv: { ip: wsHost(), wsport: port }
    };
  };

  // ---------- styles ----------
  function injectStyles() {
    if ($("zh-auth-style")) return;
    var st = nativeCreateElement("style");
    st.id = "zh-auth-style";
    st.textContent = [
      "#zh-auth-overlay{position:fixed;inset:0;z-index:1000000;display:none;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:radial-gradient(1100px 700px at 18% 10%,rgba(72,158,142,.25),transparent 62%),radial-gradient(900px 600px at 82% 90%,rgba(214,178,106,.18),transparent 64%),linear-gradient(155deg,#061412 0%,#0b211e 48%,#071715 100%);font-family:system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;color:#eafffb;-webkit-tap-highlight-color:transparent}",
      "#zh-auth-overlay.zh-show{display:flex}",
      "#zh-auth-card{position:relative;width:min(410px,100%);max-height:92vh;overflow:auto;box-sizing:border-box;padding:26px 24px 22px;border-radius:20px;border:1px solid rgba(214,178,106,.58);background:linear-gradient(165deg,rgba(24,67,60,.96) 0%,rgba(12,36,33,.98) 55%,rgba(8,25,23,.99) 100%);box-shadow:0 26px 70px rgba(0,0,0,.58),0 0 0 1px rgba(111,224,207,.12) inset,0 0 42px rgba(111,224,207,.08);backdrop-filter:blur(10px)}",
      "#zh-auth-card:before{content:'';position:absolute;inset:7px;border-radius:14px;border:1px solid rgba(111,224,207,.14);pointer-events:none}",
      ".zh-auth-head{text-align:center;margin-bottom:16px;position:relative}",
      ".zh-auth-title{margin:0;font-size:28px;letter-spacing:5px;font-weight:800;background:linear-gradient(180deg,#fff7dd 0%,#e9cb87 48%,#bf9450 100%);-webkit-background-clip:text;background-clip:text;color:transparent;text-shadow:0 2px 18px rgba(214,178,106,.18)}",
      ".zh-auth-sub{margin:6px 0 0;font-size:12px;letter-spacing:2px;color:#9fded4;opacity:.9}",
      ".zh-auth-tabs{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:14px 0 16px;padding:4px;border-radius:12px;background:rgba(4,18,16,.55);border:1px solid rgba(111,224,207,.16)}",
      ".zh-auth-tab{appearance:none;border:0;border-radius:9px;padding:10px 6px;background:transparent;color:#9fded4;font-size:14px;font-weight:600;letter-spacing:2px;cursor:pointer;transition:all .18s ease}",
      ".zh-auth-tab.active{background:linear-gradient(160deg,rgba(214,178,106,.28),rgba(111,224,207,.16));color:#fff6d8;box-shadow:0 0 0 1px rgba(214,178,106,.42) inset,0 4px 14px rgba(0,0,0,.25)}",
      ".zh-auth-field{display:block;margin-bottom:12px}",
      ".zh-auth-label{display:block;margin:0 0 5px;font-size:12px;letter-spacing:1px;color:#a9e2d8}",
      ".zh-auth-input{display:block;width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(111,224,207,.28);background:rgba(4,18,16,.62);color:#f2fffc;font-size:15px;outline:none;transition:border-color .18s,box-shadow .18s;-webkit-user-select:text;user-select:text}",
      ".zh-auth-input:focus{border-color:#6fe0cf;box-shadow:0 0 0 3px rgba(111,224,207,.16)}",
      ".zh-auth-input::placeholder{color:rgba(159,222,212,.45)}",
      ".zh-auth-error{display:none;margin:8px 0 10px;padding:9px 11px;border-radius:10px;border:1px solid rgba(255,124,124,.48);background:rgba(92,20,20,.55);color:#ffd7d7;font-size:13px;line-height:1.4;word-break:break-word}",
      ".zh-auth-error.zh-show{display:block}",
      ".zh-auth-banner{display:none;margin:8px 0 10px;padding:10px 12px;border-radius:10px;border:1px solid rgba(214,178,106,.55);background:rgba(64,45,14,.58);color:#ffe9b8;font-size:13px;line-height:1.5}",
      ".zh-auth-banner.zh-show{display:flex;flex-direction:column;gap:8px}",
      ".zh-auth-retry{appearance:none;align-self:flex-start;border:1px solid rgba(255,222,150,.6);background:rgba(214,178,106,.22);color:#fff4d4;border-radius:8px;padding:6px 12px;font-size:12px;cursor:pointer;font-family:inherit}",
      ".zh-auth-submit{appearance:none;width:100%;margin-top:6px;padding:12px 10px;border:0;border-radius:12px;background:linear-gradient(170deg,#f3db9b 0%,#d2aa60 55%,#b58a45 100%);color:#17251d;font-size:16px;font-weight:800;letter-spacing:3px;cursor:pointer;box-shadow:0 10px 24px rgba(0,0,0,.32),0 1px 0 rgba(255,255,255,.38) inset;transition:transform .12s ease,filter .18s ease,opacity .18s}",
      ".zh-auth-submit:active{transform:translateY(1px)}",
      ".zh-auth-submit:disabled{opacity:.58;cursor:default}",
      ".zh-auth-foot{margin-top:13px;text-align:center;font-size:11px;color:#7db9ae;line-height:1.5;opacity:.85}",
      ".zh-auth-hide{display:none!important}",
      "#zh-account-pill{position:fixed;top:max(7px,env(safe-area-inset-top));left:8px;z-index:99990;display:none;align-items:center;gap:5px;max-width:220px;padding:4px 5px 4px 10px;border-radius:999px;border:1px solid rgba(111,224,207,.36);background:rgba(7,24,21,.72);color:#eafffb;box-shadow:0 4px 16px rgba(0,0,0,.38);backdrop-filter:blur(8px);font:12px/1.2 system-ui,-apple-system,'Microsoft YaHei',sans-serif;opacity:.86;transition:opacity .18s}",
      "#zh-account-pill.zh-show{display:flex}",
      "#zh-account-pill:hover{opacity:1}",
      "#zh-account-pill.zh-compact{left:auto;right:6px;padding:3px;gap:4px;max-width:none;opacity:.76}",
      "#zh-account-pill.zh-compact.zh-expanded{padding:4px 5px 4px 8px;opacity:.98}",
      "#zh-account-pill.zh-compact:not(.zh-expanded) #zh-account-name,#zh-account-pill.zh-compact:not(.zh-expanded) #zh-account-switch,#zh-account-pill.zh-compact:not(.zh-expanded) #zh-mute-toggle{display:none}",
      "#zh-account-toggle{display:none;min-width:26px;height:26px;padding:0 5px;font-size:13px;line-height:24px;text-align:center;border-color:rgba(111,224,207,.42);background:rgba(111,224,207,.14)}",
      "#zh-account-pill.zh-compact #zh-account-toggle{display:inline-flex;align-items:center;justify-content:center}",
      "#zh-account-name{max-width:112px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#fff4d8;font-weight:600;letter-spacing:.5px}",
      ".zh-pill-btn{appearance:none;border:1px solid rgba(111,224,207,.28);background:rgba(111,224,207,.10);color:#d9fff8;border-radius:999px;padding:4px 8px;font-size:11px;line-height:1.2;cursor:pointer;font-family:inherit;white-space:nowrap}",
      ".zh-pill-btn:hover{background:rgba(111,224,207,.20)}",
      ".zh-pill-btn:active{transform:scale(.97)}",
      "#zh-mute-toggle{min-width:30px;text-align:center;font-size:13px;padding:3px 6px;border-color:rgba(214,178,106,.4);background:rgba(214,178,106,.12)}",
      "#zh-mute-toggle.muted{border-color:rgba(255,130,130,.55);background:rgba(180,50,50,.24)}",
      "#zh-logout-modal{position:fixed;inset:0;z-index:1000010;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(0,0,0,.62)}",
      "#zh-logout-modal.zh-show{display:flex}",
      "#zh-logout-card{width:min(320px,100%);border-radius:16px;border:1px solid rgba(214,178,106,.55);background:linear-gradient(165deg,#184039,#0a211e);color:#eafffb;padding:20px 18px 16px;box-shadow:0 18px 46px rgba(0,0,0,.55);font-family:system-ui,-apple-system,'Microsoft YaHei',sans-serif}",
      "#zh-logout-title{font-size:17px;font-weight:700;color:#fff3d2;margin:0 0 8px;letter-spacing:1px}",
      "#zh-logout-text{font-size:13px;line-height:1.55;color:#b8e8df;margin:0 0 16px;word-break:break-word}",
      ".zh-logout-actions{display:flex;gap:10px;justify-content:flex-end}",
      ".zh-logout-btn{appearance:none;border-radius:10px;padding:9px 14px;font-size:13px;font-family:inherit;cursor:pointer}",
      "#zh-logout-cancel{border:1px solid rgba(111,224,207,.35);background:rgba(111,224,207,.08);color:#d9fff8}",
      "#zh-logout-confirm{border:1px solid rgba(214,178,106,.6);background:linear-gradient(165deg,#efd395,#c69a50);color:#17251d;font-weight:700}",
      "@media (max-width:420px){#zh-auth-card{padding:20px 16px 18px}#zh-auth-title,.zh-auth-title{font-size:24px}#zh-account-pill{max-width:190px}#zh-account-name{max-width:88px}}"
    ].join("\n");
    nativeHead.appendChild(st);
  }

  // ---------- overlay DOM ----------
  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    injectStyles();
    var wrap = nativeCreateElement("div");
    wrap.id = "zh-auth-overlay";
    wrap.innerHTML = [
      '<div id="zh-auth-card" role="dialog" aria-modal="true" aria-labelledby="zh-auth-title">',
      '  <div class="zh-auth-head">',
      '    <h1 id="zh-auth-title" class="zh-auth-title">造化仙府</h1>',
      '    <p class="zh-auth-sub">登临仙籍 · 开启仙途</p>',
      '  </div>',
      '  <div class="zh-auth-tabs" role="tablist">',
      '    <button type="button" class="zh-auth-tab active" data-zh-tab="login" role="tab" aria-selected="true">登录</button>',
      '    <button type="button" class="zh-auth-tab" data-zh-tab="register" role="tab" aria-selected="false">注册</button>',
      '  </div>',
      '  <div id="zh-auth-banner" class="zh-auth-banner"></div>',
      '  <form id="zh-auth-form" novalidate autocomplete="on">',
      '    <label class="zh-auth-field">',
      '      <span class="zh-auth-label">用户名</span>',
      '      <input id="zh-auth-username" class="zh-auth-input" name="username" type="text" maxlength="24" placeholder="3-24位中文、字母、数字或下划线" autocomplete="username" autocapitalize="off" spellcheck="false">',
      '    </label>',
      '    <label class="zh-auth-field">',
      '      <span class="zh-auth-label">密码</span>',
      '      <input id="zh-auth-password" class="zh-auth-input" name="password" type="password" maxlength="128" placeholder="请输入 6-128 位密码" autocomplete="current-password">',
      '    </label>',
      '    <label class="zh-auth-field zh-auth-hide" id="zh-auth-confirm-wrap">',
      '      <span class="zh-auth-label">确认密码</span>',
      '      <input id="zh-auth-confirm" class="zh-auth-input" name="confirm" type="password" maxlength="128" placeholder="请再次输入密码" autocomplete="new-password">',
      '    </label>',
      '    <label class="zh-auth-field zh-auth-hide" id="zh-auth-nick-wrap">',
      '      <span class="zh-auth-label">角色昵称（可选）</span>',
      '      <input id="zh-auth-nickname" class="zh-auth-input" name="nickname" type="text" maxlength="16" placeholder="不填默认使用用户名（最多16字）" autocomplete="nickname">',
      '    </label>',
      '    <div id="zh-auth-error" class="zh-auth-error" role="alert"></div>',
      '    <button id="zh-auth-submit" class="zh-auth-submit" type="submit">登录</button>',
      '  </form>',
      '  <div class="zh-auth-foot">账号仅用于区分本地仙途存档 · 登录后请选择服务器进入游戏</div>',
      '</div>'
    ].join("");
    nativeBody.appendChild(wrap);
    overlayEl = wrap;

    var tabs = wrap.querySelectorAll(".zh-auth-tab");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener("click", function (e) {
        switchTab(e.currentTarget.getAttribute("data-zh-tab"));
      });
    }
    var form = $("zh-auth-form");
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!busy) submitForm();
    });
    wrap.querySelector("#zh-auth-username").addEventListener("input", clearError);
    wrap.querySelector("#zh-auth-password").addEventListener("input", clearError);
    wrap.querySelector("#zh-auth-confirm").addEventListener("input", clearError);
    wrap.querySelector("#zh-auth-nickname").addEventListener("input", clearError);
    return wrap;
  }
  var overlayEl = null;

  function switchTab(tab) {
    if (tab !== "login" && tab !== "register") return;
    activeTab = tab;
    clearError();
    var wrap = ensureOverlay();
    var tabs = wrap.querySelectorAll(".zh-auth-tab");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute("data-zh-tab") === tab;
      tabs[i].classList.toggle("active", on);
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
    }
    $("zh-auth-confirm-wrap").classList.toggle("zh-auth-hide", tab !== "register");
    $("zh-auth-nick-wrap").classList.toggle("zh-auth-hide", tab !== "register");
    $("zh-auth-password").setAttribute("autocomplete", tab === "register" ? "new-password" : "current-password");
    $("zh-auth-submit").textContent = tab === "register" ? "创建仙籍" : "登入仙途";
  }

  function clearError() {
    var err = $("zh-auth-error");
    if (err) { err.textContent = ""; err.classList.remove("zh-show"); }
    hideBanner();
  }

  function setError(msg) {
    hideBanner();
    var err = $("zh-auth-error");
    if (!err) return;
    err.textContent = String(msg || "操作失败，请重试");
    err.classList.add("zh-show");
  }

  function hideBanner() {
    var b = $("zh-auth-banner");
    if (b) { b.classList.remove("zh-show"); b.innerHTML = ""; }
  }

  function showNetworkError(msg, retryFn) {
    lastRetry = retryFn || null;
    var err = $("zh-auth-error");
    if (err) { err.textContent = ""; err.classList.remove("zh-show"); }
    var b = $("zh-auth-banner");
    if (!b) return;
    b.innerHTML = "";
    var txt = nativeCreateElement("div");
    txt.textContent = String(msg || "无法连接认证服务器，请确认后端 5300 端口已启动");
    b.appendChild(txt);
    if (typeof lastRetry === "function") {
      var btn = nativeCreateElement("button");
      btn.type = "button";
      btn.className = "zh-auth-retry";
      btn.textContent = "重试";
      btn.addEventListener("click", function () {
        if (busy) return;
        var fn = lastRetry;
        hideBanner();
        if (fn) fn();
      });
      b.appendChild(btn);
    }
    b.classList.add("zh-show");
  }

  function showAuthOverlay(opts) {
    opts = opts || {};
    var wrap = ensureOverlay();
    switchTab(opts.tab || activeTab || "login");
    clearError();
    if (opts.message) setError(opts.message);
    wrap.classList.add("zh-show");
    if (opts.networkError) {
      showNetworkError(opts.networkError, opts.retry || null);
    } else {
      lastRetry = opts.retry || null;
    }
    setTimeout(function () {
      var input = $(opts.tab === "register" ? "zh-auth-username" : "zh-auth-username");
      if (input) { try { input.focus(); } catch (e) {} }
    }, 30);
  }

  function hideAuthOverlay() {
    if (overlayEl) overlayEl.classList.remove("zh-show");
  }

  function setBusy(flag) {
    busy = !!flag;
    var btn = $("zh-auth-submit");
    if (btn) {
      btn.disabled = !!flag;
      btn.textContent = flag ? "请稍候…" : (activeTab === "register" ? "创建仙籍" : "登入仙途");
    }
    var inputs = ["zh-auth-username", "zh-auth-password", "zh-auth-confirm", "zh-auth-nickname"];
    for (var i = 0; i < inputs.length; i++) {
      var el = $(inputs[i]);
      if (el) el.disabled = !!flag;
    }
  }

  function validate(tab) {
    var username = ($("zh-auth-username").value || "").trim();
    var password = $("zh-auth-password").value || "";
    var confirm = $("zh-auth-confirm").value || "";
    var nickname = ($("zh-auth-nickname").value || "").trim();
    if (!username) return { error: "请输入用户名" };
    if (username.length < 3 || username.length > 24) return { error: "用户名长度需为 3-24 个字符" };
    if (!/^[a-zA-Z0-9_\u4e00-\u9fa5]+$/.test(username)) return { error: "用户名仅支持中文、字母、数字和下划线" };
    if (!password) return { error: "请输入密码" };
    if (password.length < 6) return { error: "密码长度至少为 6 位" };
    if (password.length > 128) return { error: "密码长度不能超过 128 位" };
    if (tab === "register") {
      if (password !== confirm) return { error: "两次输入的密码不一致" };
      if (nickname && nickname.length > 16) return { error: "角色昵称最多 16 个字符" };
    }
    return { username: username, password: password, nickname: nickname };
  }

  function submitForm() {
    var tab = activeTab;
    var v = validate(tab);
    if (v.error) { setError(v.error); return; }
    clearError();
    setBusy(true);
    explicitLoginPending = true;
    var path = tab === "register" ? "/api/auth/register" : "/api/auth/login";
    var body = { username: v.username, password: v.password };
    if (tab === "register" && v.nickname) body.nickname = v.nickname;
    api(path, { method: "POST", body: body }).then(function (res) {
      if (res.ok && res.data && res.data.ok !== false && res.data.token && res.data.userId) {
        applySession(res.data, true);
      } else {
        setBusy(false);
        explicitLoginPending = false;
        setError((res.data && res.data.error) || ("请求失败（" + res.status + "）"));
      }
    }).catch(function () {
      setBusy(false);
      explicitLoginPending = false;
      showNetworkError("无法连接认证服务器，请确认后端 5300 端口已启动", function () {
        submitForm();
      });
    });
  }

  // ---------- session / auth flow ----------
  function flushBeforeReload() {
    try { if (typeof window.__zhFlushStorage === "function") window.__zhFlushStorage(); } catch (e) {}
  }

  function applySession(data, explicit) {
    var token = String(data.token || (session && session.token) || nativeLS.getItem(TOKEN_KEY) || "");
    session = {
      userId: Number(data.userId),
      username: String(data.username || ""),
      nickname: String(data.nickname || ""),
      token: token,
      wsPort: Number(data.wsPort) > 0 ? Number(data.wsPort) : 5300
    };
    try { if (token) nativeLS.setItem(TOKEN_KEY, token); } catch (e) {}
    window.__zhAuthSession = session;
    var forceLoginPanel = !!explicit;
    if (typeof window.__zhInitUserStorage === "function") {
      try { window.__zhInitUserStorage(session.userId, { forceLoginPanel: forceLoginPanel }); } catch (e) {
        console.error("[zh-auth] __zhInitUserStorage failed:", e);
      }
    }
    hideAuthOverlay();
    setBusy(false);
    renderAccountPill();
    if (!readyResolved) {
      readyResolved = true;
      readyResolve(session);
    } else if (window.__zhGameBooted) {
      flushBeforeReload();
      try { location.reload(); } catch (e) {}
    }
  }

  function tryAutoResume() {
    var savedToken = null;
    try { savedToken = nativeLS.getItem(TOKEN_KEY); } catch (e) {}
    if (!savedToken) {
      showAuthOverlay({ message: "" });
      return;
    }
    api("/api/auth/me", { method: "GET", token: savedToken }).then(function (res) {
      if (res.ok && res.data && res.data.ok !== false && res.data.userId) {
        res.data.token = savedToken;
        applySession(res.data, false);
      } else if (res.status === 401) {
        try { nativeLS.removeItem(TOKEN_KEY); } catch (e) {}
        showAuthOverlay({ message: "登录已过期，请重新登录" });
      } else {
        showAuthOverlay({
          message: (res.data && res.data.error) || ("认证失败（" + res.status + "）"),
          retry: tryAutoResume
        });
      }
    }).catch(function () {
      showAuthOverlay({
        networkError: "无法连接认证服务器，请确认后端 5300 端口已启动",
        retry: tryAutoResume
      });
    });
  }

  // Exposed for patched game code if session is missing.
  window.__zhShowAuthGate = function (opts) {
    opts = typeof opts === "string" ? { message: opts } : (opts || {});
    showAuthOverlay({
      message: opts.message || "请先登录账号",
      retry: opts.retry || null,
      networkError: opts.networkError || null
    });
  };

  // ---------- in-game account pill & logout modal ----------
  var pillEl = null;
  var logoutModalEl = null;

  function ensurePill() {
    if (pillEl) return pillEl;
    injectStyles();
    var pill = nativeCreateElement("div");
    pill.id = "zh-account-pill";
    pill.innerHTML = [
      '<span id="zh-account-name" title="当前账号"></span>',
      '<button type="button" id="zh-account-switch" class="zh-pill-btn" title="切换账号">切换</button>',
      '<button type="button" id="zh-mute-toggle" class="zh-pill-btn" title="静音/取消静音">🔊</button>',
      '<button type="button" id="zh-account-toggle" class="zh-pill-btn" title="展开/收起账号栏" aria-expanded="false">☰</button>'
    ].join("");
    nativeBody.appendChild(pill);
    pillEl = pill;

    function syncPillLayout() {
      if (!pillEl) return;
      var canvasW = parseFloat(nativeGetComputedStyle(nativeDocEl).getPropertyValue("--game-css-width"));
      if (!canvasW || canvasW <= 0) {
        var c = nativeQuerySelector("body > canvas");
        canvasW = c ? c.getBoundingClientRect().width : window.innerWidth;
      }
      var vw = (nativeDocEl && nativeDocEl.clientWidth) || window.innerWidth;
      var leftMargin = (vw - canvasW) / 2;
      var compact = leftMargin < 228;
      pillEl.classList.toggle("zh-compact", compact);
      if (!compact) {
        pillEl.classList.remove("zh-expanded");
        var tb = pillEl.querySelector("#zh-account-toggle");
        if (tb) tb.setAttribute("aria-expanded", "false");
      }
    }
    syncPillLayout();
    nativeWinAdd("resize", syncPillLayout);

    pill.querySelector("#zh-account-toggle").addEventListener("click", function (e) {
      e.stopPropagation();
      var expanded = pill.classList.toggle("zh-expanded");
      this.setAttribute("aria-expanded", expanded ? "true" : "false");
    });
    nativeAddDocListener("click", function (e) {
      if (!pillEl || !pillEl.classList.contains("zh-expanded")) return;
      if (!pillEl.contains(e.target)) {
        pillEl.classList.remove("zh-expanded");
        var tb = pillEl.querySelector("#zh-account-toggle");
        if (tb) tb.setAttribute("aria-expanded", "false");
      }
    });
    pill.querySelector("#zh-account-switch").addEventListener("click", showLogoutModal);
    pill.querySelector("#zh-mute-toggle").addEventListener("click", function () {
      if (typeof window.__zhSetMuted !== "function") return;
      var next = !(typeof window.__zhIsMuted === "function" && window.__zhIsMuted());
      window.__zhSetMuted(next, { persist: true });
      syncMuteIcon();
    });

    var modal = nativeCreateElement("div");
    modal.id = "zh-logout-modal";
    modal.innerHTML = [
      '<div id="zh-logout-card" role="dialog" aria-modal="true" aria-labelledby="zh-logout-title">',
      '  <h3 id="zh-logout-title">切换账号</h3>',
      '  <p id="zh-logout-text">确认退出当前账号并返回登录界面？</p>',
      '  <div class="zh-logout-actions">',
      '    <button type="button" id="zh-logout-cancel" class="zh-logout-btn">取消</button>',
      '    <button type="button" id="zh-logout-confirm" class="zh-logout-btn">确认切换</button>',
      '  </div>',
      '</div>'
    ].join("");
    nativeBody.appendChild(modal);
    logoutModalEl = modal;

    modal.addEventListener("click", function (e) { if (e.target === modal) hideLogoutModal(); });
    modal.querySelector("#zh-logout-cancel").addEventListener("click", hideLogoutModal);
    modal.querySelector("#zh-logout-confirm").addEventListener("click", doLogout);
    // The Cocos canvas can swallow bubbling clicks in some browsers; handle
    // cancel/backdrop in the capture phase too so it always closes.
    nativeAddDocListener("click", function (e) {
      var t = e && e.target;
      if (!t || !logoutModalEl || !logoutModalEl.classList.contains("zh-show")) return;
      if (t === logoutModalEl) { hideLogoutModal(); return; }
      if (t.id === "zh-logout-cancel" || (t.closest && t.closest("#zh-logout-cancel"))) {
        try { e.preventDefault(); e.stopPropagation(); } catch (err) {}
        hideLogoutModal();
      }
    }, true);
    nativeAddDocListener("keydown", function (e) {
      if (e && e.key === "Escape" && logoutModalEl && logoutModalEl.classList.contains("zh-show")) {
        hideLogoutModal();
      }
    });
    return pill;
  }

  function renderAccountPill() {
    if (!session) return;
    var pill = ensurePill();
    var nameEl = pill.querySelector("#zh-account-name");
    var label = session.nickname || session.username || ("仙友 " + session.userId);
    nameEl.textContent = label;
    nameEl.title = "账号：" + (session.username || "") + (session.nickname ? "（" + session.nickname + "）" : "");
    pill.classList.add("zh-show");
    syncMuteIcon();
  }

  function syncMuteIcon() {
    var btn = $("zh-mute-toggle");
    if (!btn) return;
    var muted = typeof window.__zhIsMuted === "function" && !!window.__zhIsMuted();
    btn.textContent = muted ? "🔇" : "🔊";
    btn.title = muted ? "已静音（点击取消静音）" : "静音";
    btn.classList.toggle("muted", muted);
  }
  window.__zhAuthSyncMute = syncMuteIcon;

  function showLogoutModal() {
    var modal = ensurePill() && logoutModalEl;
    if (!modal) modal = $("zh-logout-modal");
    if (!modal) return;
    var txt = modal.querySelector("#zh-logout-text");
    if (txt) {
      var uname = session ? (session.nickname || session.username || ("仙友 " + session.userId)) : "";
      txt.textContent = "确认退出账号「" + uname + "」并返回登录界面？";
    }
    modal.classList.add("zh-show");
  }

  function hideLogoutModal() {
    var modal = $("zh-logout-modal");
    if (modal) modal.classList.remove("zh-show");
  }

  function forceLoginPanelInStorage(userId) {
    if (!userId) return;
    if (typeof window.__zhInitUserStorage === "function") {
      try { window.__zhInitUserStorage(userId, { forceLoginPanel: true }); } catch (e) {}
    }
    try {
      var key = "__wx_storage_u_" + String(userId) + "__";
      var raw = nativeLS.getItem(key);
      var obj = raw ? JSON.parse(raw) : {};
      if (!obj || typeof obj !== "object") obj = {};
      var toDelete = [];
      for (var k in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k) && /@~ServerIdKey$/.test(k)) toDelete.push(k);
      }
      for (var i = 0; i < toDelete.length; i++) delete obj[toDelete[i]];
      obj["~ServerIdKey"] = "-1";
      nativeLS.setItem(key, JSON.stringify(obj));
    } catch (e) {}
  }

  function doLogout() {
    var btn = $("zh-logout-confirm");
    if (btn && btn.disabled) return;
    if (btn) { btn.disabled = true; btn.textContent = "正在切换…"; }
    var old = session;
    var uid = old && old.userId;
    var token = old && old.token;
    forceLoginPanelInStorage(uid);
    var done = false;
    function finish() {
      if (done) return;
      done = true;
      try { nativeLS.removeItem(TOKEN_KEY); } catch (e) {}
      window.__zhAuthSession = null;
      session = null;
      flushBeforeReload();
      try { location.reload(); } catch (e) {}
    }
    if (token) {
      var finishTimer = setTimeout(finish, 1600);
      api("/api/auth/logout", { method: "POST", token: token }).then(function () {
        clearTimeout(finishTimer); finish();
      }, function () {
        clearTimeout(finishTimer); finish();
      });
    } else {
      finish();
    }
  }

  // ---------- init ----------
  function init() {
    injectStyles();
    ensureOverlay();
    // Start auth check immediately; __zhAuthReady resolves once authenticated.
    tryAutoResume();
  }

  if (nativeDoc.readyState === "loading") {
    nativeAddDocListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
