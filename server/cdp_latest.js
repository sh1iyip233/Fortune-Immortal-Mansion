"use strict";
/* Read logs from the most recent game page over CDP. */
const http = require("http");
const WebSocket = require("ws");

function httpJson(path) {
  return new Promise(function (resolve, reject) {
    http.get({ host: "127.0.0.1", port: 9223, path: path }, function (res) {
      let d = "";
      res.on("data", function (c) { d += c; });
      res.on("end", function () { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error(d.slice(0, 200))); } });
    }).on("error", reject);
  });
}

(async function () {
  const targets = await httpJson("/json/list");
  const pages = targets.filter(function (t) { return t.type === "page" && t.url.indexOf("127.0.0.1:8088") >= 0; });
  if (!pages.length) { console.log("no page"); process.exit(1); }
  function tOf(u) { const m = /[?&]t=(\d+)/.exec(u); return m ? Number(m[1]) : 0; }
  pages.sort(function (a, b) { return tOf(a.url) - tOf(b.url); });
  const page = pages[pages.length - 1];
  console.log("PAGE " + page.url);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  function send(method, params) {
    return new Promise(function (resolve) {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method: method, params: params || {} }));
    });
  }
  ws.on("message", function (raw) {
    let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  await new Promise(function (r) { ws.on("open", r); });
  await send("Runtime.enable");
  const r = await send("Runtime.evaluate", {
    expression: "JSON.stringify({href:location.href,ready:document.readyState,logs:(window.__logs||[]).slice(-35),errs:(window.__errs||[]).slice(-6),hasCC:typeof cc,hasPB:typeof window.pb,hasCSLogin:!!(window.pb&&window.pb.CSLogin),canvas:document.querySelectorAll('canvas').length})",
    returnByValue: true
  });
  const v = r.result && r.result.result && r.result.result.value;
  console.log("EVAL " + (v === undefined ? JSON.stringify(r).slice(0, 600) : v));
  ws.close();
  process.exit(0);
})();
