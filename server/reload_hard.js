"use strict";
/* Hard-reload the newest game page, bypassing the HTTP cache. */
const http = require("http");
const WebSocket = require("ws");

function json(path) {
  return new Promise(function (resolve, reject) {
    http.get({ host: (process.env.CDP_HOST === "::1" ? "::1" : "127.0.0.1"), port: 9223, path: path }, function (r) {
      let d = "";
      r.on("data", function (c) { d += c; });
      r.on("end", function () { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on("error", reject);
  });
}

(async function () {
  const ts = await json("/json/list");
  const ps = ts.filter(function (t) { return t.type === "page" && t.url.indexOf("127.0.0.1:8088") >= 0; });
  if (!ps.length) { console.log("no page"); process.exit(1); }
  const p = ps.sort(function (a, b) { return a.url.length - b.url.length; })[0];
  const ws = new WebSocket(p.webSocketDebuggerUrl);
  let id = 0;
  const pend = new Map();
  function send(m, pa) {
    return new Promise(function (r) {
      const i = ++id;
      pend.set(i, r);
      ws.send(JSON.stringify({ id: i, method: m, params: pa || {} }));
    });
  }
  ws.on("message", function (raw) {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  await new Promise(function (r) { ws.on("open", r); });
  await send("Page.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Page.reload", { ignoreCache: true });
  console.log("hard reload");
  setTimeout(function () { try { ws.close(); } catch (e) {} process.exit(0); }, 20000);
})();
