#!/usr/bin/env node
/* Fix the TryAutoLogin instrumentation to avoid an unbound `this`. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");
const OLD = 'r.TryAutoLogin=function(){console.log("@@ TryAutoLogin auto="+this.NeedAutoLogin()+" int="+this.mAutoLoginInterrupted);';
const NEW = 'r.TryAutoLogin=function(){console.log("@@ TryAutoLogin");';

let src = fs.readFileSync(TARGET, "utf8");
const n = src.split(OLD).length - 1;
if (n !== 1) { console.log("[FAIL] matches=" + n); process.exit(1); }
src = src.split(OLD).join(NEW);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[ok] fixed TryAutoLogin log");
