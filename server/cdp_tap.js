"use strict";
/*
 * Tap the newest game page over CDP at CSS pixel coordinates.
 * Usage: node cdp_tap.js <x> <y> [waitMs]
 * The harness converts mouse events into wx touch events, so a trusted CDP
 * mouse press/release is enough to drive the real game UI.
 */
const http = require("http");
const WebSocket = require("ws");

function httpJson(path) {
  return new Promise(function (resolve, reject) {
    http.get({ host: (process.env.CDP_HOST === "::1" ? "::1" : "127.0.0.1"), port: 9223, path: path }, function (res) {
      let d = "";
      res.on("data", function (c) { d += c; });
      res.on("end", function () {
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error(d.slice(0, 200))); }
      });
    }).on("error", reject);
  });
}

(async function () {
  const x = Number(process.argv[2]);
  const y = Number(process.argv[3]);
  const waitMs = Number(process.argv[4]) || 400;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    console.log("usage: node cdp_tap.js <x> <y> [waitMs]");
    process.exit(1);
  }
  const targets = await httpJson("/json/list");
  const pages = targets.filter(function (t) {
    return t.type === "page" && t.url.indexOf("127.0.0.1:8088") >= 0;
  });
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
  const base = { x: x, y: y, button: "left", clickCount: 1, pointerType: "mouse" };
  await send("Input.dispatchMouseEvent", Object.assign({ type: "mouseMoved" }, base));
  await send("Input.dispatchMouseEvent", Object.assign({ type: "mousePressed" }, base));
  await new Promise(function (r) { setTimeout(r, 60); });
  await send("Input.dispatchMouseEvent", Object.assign({ type: "mouseReleased" }, base));
  await new Promise(function (r) { setTimeout(r, waitMs); });
  console.log("tapped " + x + "," + y);
  ws.close();
  process.exit(0);
})();
