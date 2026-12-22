"use strict";
/* Evaluate diagnostics in the existing game page over CDP. */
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
  const page = targets.find(function (t) { return t.type === "page" && t.url.indexOf("127.0.0.1:8088") >= 0; });
  if (!page) { console.log("no page target"); process.exit(1); }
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
  const expr = [
    "(function(){",
    "  function probe(url, mime){",
    "    try {",
    "      var x=new XMLHttpRequest();",
    "      x.open('GET',url,false);",
    "      if(mime) x.overrideMimeType('text/plain; charset=x-user-defined');",
    "      x.send(null);",
    "      return {status:x.status, len:(x.responseText||'').length, head:(x.responseText||'').slice(0,30)};",
    "    } catch(e){ return {error:String(e)}; }",
    "  }",
    "  return {",
    "    withMime: probe('/src/settings.ac0b4.json', true),",
    "    noMime: probe('/src/settings.ac0b4.json', false),",
    "    plainText: probe('/game.js', false)",
    "  };",
    "})()"
  ].join("\n");
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
  console.log(JSON.stringify(r.result && r.result.result && r.result.result.value || r, null, 1));
  ws.close();
  process.exit(0);
})();
