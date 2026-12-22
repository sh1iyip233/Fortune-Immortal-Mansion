"use strict";
/* Probe the game page over CDP: collect console, exceptions, crashes, and page state. */
const http = require("http");
const WebSocket = require("ws");

const CDP_PORT = 9223;
const PAGE = "http://127.0.0.1:8088/?t=" + Date.now();

function httpJson(method, path) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: (process.env.CDP_HOST === "::1" ? "::1" : "127.0.0.1"), port: CDP_PORT, path: path, method: method }, function (res) {
      let d = "";
      res.on("data", function (c) { d += c; });
      res.on("end", function () {
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error("bad json: " + d.slice(0, 200))); }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

(async function () {
  let target;
  try {
    target = await httpJson("PUT", "/json/new?" + encodeURIComponent(PAGE));
  } catch (e) {
    target = await httpJson("GET", "/json/new?" + encodeURIComponent(PAGE));
  }
  const wsUrl = target.webSocketDebuggerUrl;
  console.log("WS " + wsUrl);
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  function send(method, params) {
    return new Promise(function (resolve) {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method: method, params: params || {} }));
    });
  }
  const events = [];
  ws.on("message", function (raw) {
    let m;
    try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (!m.method) return;
    const p = m.params || {};
    if (m.method === "Runtime.consoleAPICalled") {
      const args = (p.args || []).map(function (a) {
        return a.value !== undefined ? a.value : (a.description || a.type);
      });
      events.push("console." + p.type + ": " + args.join(" ").slice(0, 2500));
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = p.exceptionDetails || {};
      const frames = ((d.stackTrace && d.stackTrace.callFrames) || []).map(function (f) {
        return f.url + ":" + f.lineNumber + ":" + f.columnNumber;
      }).join(" | ");
      events.push("EXCEPTION: " + ((d.exception && (d.exception.description || d.exception.value)) || d.text || "") + " @ " + frames);
      events.push("EXCJSON: " + JSON.stringify(d).slice(0, 2000));
    } else if (m.method === "Log.entryAdded") {
      events.push("LOG." + p.entry.level + ": " + String(p.entry.text).slice(0, 400));
    } else if (m.method === "Inspector.targetCrashed") {
      events.push("TARGET CRASHED");
    } else if (m.method === "Page.loadEventFired") {
      events.push("load fired");
    }
  });
  await new Promise(function (r) { ws.on("open", r); });
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  try { await send("Inspector.enable"); } catch (e) {}
  await new Promise(function (r) { setTimeout(r, 40000); });
  const ping = await send("Runtime.evaluate", { expression: "1+1", returnByValue: true });
  events.push("ping=" + JSON.stringify(ping.result && ping.result.result));
  let evalRes = null;
  try {
    evalRes = await send("Runtime.evaluate", {
      expression: "JSON.stringify({href:location.href,ready:document.readyState,logs:(window.__logs||[]).slice(-40),errs:(window.__errs||[]).slice(-6),hasCC:typeof cc,hasSystem:typeof System,canvas:document.querySelectorAll('canvas').length,scripts:[].map.call(document.scripts,function(s){return s.src||'inline'})})",
      returnByValue: true
    });
  } catch (e) { evalRes = { error: String(e) }; }
  console.log("EVENTS:\n" + events.join("\n"));
  let value = null;
  try { value = evalRes.result.result.value; } catch (e) { value = undefined; }
  if (value === undefined) value = "RAW:" + JSON.stringify(evalRes).slice(0, 1000);
  console.log("EVAL: " + value);
  try { ws.close(); } catch (e) {}
  process.exit(0);
})();
