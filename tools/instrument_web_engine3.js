#!/usr/bin/env node
/* Add fine-grained markers around the tywx init block. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/engine/game.js");

let src = fs.readFileSync(TARGET, "utf8");
let failed = false;
function repl(tag, oldStr, newStr) {
  const n = src.split(oldStr).length - 1;
  if (n !== 1) { console.log("[FAIL] " + tag + " matches=" + n); failed = true; return; }
  src = src.split(oldStr).join(newStr);
  console.log("[ok] " + tag);
}

repl("txAdSetId", 'e.SystemInfo.txAdSetId=1213610943', 'console.log("@@ txAdSetId");e.SystemInfo.txAdSetId=1213610943');
repl("gaTrack", 'e.GALog.track("loading_1")', 'console.log("@@ gaTrack");e.GALog.track("loading_1");console.log("@@ afterGaTrack")');
repl("launchOpts", 'var n=wx.getLaunchOptionsSync();', 'console.log("@@ launchOpts");var n=wx.getLaunchOptionsSync();console.log("@@ afterLaunchOpts");');

const p = src.indexOf('console.log("@@ afterLaunchOpts");');
const q = p < 0 ? -1 : src.indexOf('e.wxOnshowAction&&e.wxOnshowAction(n)', p);
if (q < 0) { console.log("[FAIL] wxOnshowAction anchor"); failed = true; }
else {
  const oldStr = 'e.wxOnshowAction&&e.wxOnshowAction(n)';
  src = src.slice(0, q) + 'console.log("@@ wxOnshowAction"),e.wxOnshowAction&&e.wxOnshowAction(n),console.log("@@ afterWxOnshowAction")' + src.slice(q + oldStr.length);
  console.log("[ok] wxOnshowAction");
}

repl("onShow", 'wx.onShow((function(n){', 'console.log("@@ onShow");wx.onShow((function(n){');

if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done]");
