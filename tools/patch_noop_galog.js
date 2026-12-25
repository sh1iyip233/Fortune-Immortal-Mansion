#!/usr/bin/env node
/* Neutralize the blocking analytics call in the web engine entry. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/engine/game.js");
const OLD = 'e.GALog.track("loading_1")';
const NEW = 'void 0';

let src = fs.readFileSync(TARGET, "utf8");
const n = src.split(OLD).length - 1;
if (n !== 1) { console.log("[FAIL] matches=" + n); process.exit(1); }
src = src.split(OLD).join(NEW);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[ok] GALog.track neutralized");
