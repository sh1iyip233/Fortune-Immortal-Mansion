"use strict";
/* List active Buttons (and Label texts) in the newest game page with CSS coords. */
const http = require("http");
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

  const expr = "JSON.stringify((function(){" +
    "var cam=cc.find('Canvas/Camera').getComponent(cc.Camera);" +
    "var scale=cc.view.getFrameSize().width/cc.view.getVisibleSize().width;" +
    "var offX=Math.max(0,(window.visualViewport.width-274)/2);" +
    "function css(w){var s=cam.worldToScreen(w);return [+(s.x*scale+offX).toFixed(1), +((1280-s.y)*scale).toFixed(1)];}" +
    "function txt(n){var l=n.getComponent(cc.Label);if(l&&l.string)return l.string;var t=n.getComponent(cc.RichText);if(t&&t.string)return t.string;return '';}" +
    "var out=[];" +
    "function walk(n,p){if(!n.activeInHierarchy)return;" +
      "var b=n.getComponent(cc.Button);" +
      "if(b){var ui=n.getComponent(cc.UITransformComponent);var c=css(n.getWorldPosition());" +
        "if(c[0]>=-5&&c[0]<=280&&c[1]>=-5&&c[1]<=492)out.push({k:'btn',css:c,name:n.name,path:p,txt:txt(n.find&&n.find('Label')||n),size:ui?[+ui.width.toFixed(0),+ui.height.toFixed(0)]:null});}" +
      "var l=n.getComponent(cc.Label);if(l&&l.string){var c2=css(n.getWorldPosition());if(c2[0]>=0&&c2[0]<=274&&c2[1]>=0&&c2[1]<=487&&l.string.length<24)out.push({k:'label',css:c2,t:l.string,path:p});}" +
      "for(var i=0;i<n.children.length;i++)walk(n.children[i],p+'/'+n.name);}" +
    "walk(cc.director.getScene(),'');" +
    "return {scene:cc.director.getScene().name,canvasScale:scale,items:out.slice(0,200)};})())";
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
  const v = r.result && r.result.result && r.result.result.value;
  console.log(v || JSON.stringify(r.result).slice(0, 1000));
  ws.close();
  process.exit(0);
})();
