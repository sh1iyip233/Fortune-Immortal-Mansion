#!/usr/bin/env node
/* Locate where ConfigManager stalls. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");
let src = fs.readFileSync(TARGET, "utf8");

const k = src.indexOf("InitConfig start");
if (k > 0) {
  const pre = src.lastIndexOf("c.Info(this.TAG,", k);
  if (pre > 0) {
    src = src.slice(0, pre) + 'console.log("@@ InitConfigStart"),' + src.slice(pre);
    console.log("[ok] start");
  }
}

const PAIRS = [
  ["local", 'c.Error(this.TAG,"======= 当前使用【本地配置】', 'console.log("@@ localConfig"),c.Error(this.TAG,"======= 当前使用【本地配置】'],
  ["cdn", 'c.Info(this.TAG,"======= 当前使用【CDN配置】', 'console.log("@@ cdnConfig"),c.Info(this.TAG,"======= 当前使用【CDN配置】'],
  ["loadAll", "case 28:e.next=33;break;", 'case 28:console.log("@@ loadAllDone"),e.next=33;break;'],
  ["bundleEditor", "l=e.sent,e.next=18;break;", 'l=e.sent,console.log("@@ bundleEditorDone"),e.next=18;break;']
];
let failed = false;
for (const [tag, o, n] of PAIRS) {
  const c = src.split(o).length - 1;
  if (c !== 1) { console.log("[FAIL] " + tag + " matches=" + c); failed = true; continue; }
  src = src.split(o).join(n);
  console.log("[ok] " + tag);
}
if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done]");
