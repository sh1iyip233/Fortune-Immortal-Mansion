#!/usr/bin/env node
/* Make AwaitConfigLoaded resolve immediately so the login request can proceed. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");
let src = fs.readFileSync(TARGET, "utf8");

const startMark = "r.AwaitConfigLoaded=function(){";
const endMark = ",this.mPromiseLoded}";
const start = src.indexOf(startMark);
const end = start < 0 ? -1 : src.indexOf(endMark, start);
if (start < 0 || end < 0) { console.log("[FAIL] anchors not found"); process.exit(1); }
src = src.slice(0, start) + "r.AwaitConfigLoaded=function(){return Promise.resolve()}" + src.slice(end + endMark.length);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[ok] AwaitConfigLoaded short-circuited");
