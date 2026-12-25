"use strict";
/* Capture a screenshot of the most recent game page over CDP. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");

function httpJson(path) {
  return new Promise(function (resolve, reject) {
    http.get({ host: (process.env.CDP_HOST === "::1" ? "::1" : "127.0.0.1"), port: 9223, path: path }, function (res) {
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
  await send("Page.enable");
  const r = await send("Page.captureScreenshot", { format: "png" });
  const b64 = r.result && r.result.data;
  if (!b64) { console.log("no screenshot"); process.exit(1); }
  const out = process.argv[2] || path.resolve(__dirname, "..", "web-run.png");
  fs.writeFileSync(out, Buffer.from(b64, "base64"));
  console.log("saved " + out);
  ws.close();
  process.exit(0);
})();
