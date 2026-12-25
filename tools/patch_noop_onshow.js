#!/usr/bin/env node
/* Skip the blocking tywx on-show handler in the web entry. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/engine/game.js");
const OLD = 'console.log("@@ wxOnshowAction"),e.wxOnshowAction&&e.wxOnshowAction(n),console.log("@@ afterWxOnshowAction")';
const NEW = 'console.log("@@ wxOnshowAction"),void 0,console.log("@@ afterWxOnshowAction")';

let src = fs.readFileSync(TARGET, "utf8");
const n = src.split(OLD).length - 1;
if (n !== 1) { console.log("[FAIL] matches=" + n); process.exit(1); }
src = src.split(OLD).join(NEW);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[ok] onShowAction skipped");
