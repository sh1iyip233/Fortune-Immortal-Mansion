#!/usr/bin/env node
/* Instrument the client auto-login chain in the web copy. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");

const PAIRS = [
  ["tryAutoLogin", "r.TryAutoLogin=function(){", 'r.TryAutoLogin=function(){console.log("@@ TryAutoLogin auto="+this.NeedAutoLogin()+" int="+this.mAutoLoginInterrupted);'],
  ["getLoginInfo", "GetLoginInfo=function(){", 'GetLoginInfo=function(){console.log("@@ GetLoginInfo roleLen="+(A.Instance.RoleList&&A.Instance.RoleList.length));'],
  ["sendLoginServer", "SendLoginServer=function(){", 'SendLoginServer=function(){console.log("@@ SendLoginServer");'],
  ["serverList", "I.Instance.RoleList=e.RoleList,", 'I.Instance.RoleList=e.RoleList,console.log("@@ serverList roleLen="+(e.RoleList&&e.RoleList.length)+" nonce="+e.Nonce),']
];

let src = fs.readFileSync(TARGET, "utf8");
let failed = false;
for (const [tag, oldStr, newStr] of PAIRS) {
  const n = src.split(oldStr).length - 1;
  if (n !== 1) { console.log("[FAIL] " + tag + " matches=" + n); failed = true; continue; }
  src = src.split(oldStr).join(newStr);
  console.log("[ok] " + tag);
}
if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done]");
