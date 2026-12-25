#!/usr/bin/env node
/* Patch oF so an ArrayBuffer wasm payload is instantiated directly. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/engine/game.js");
const OLD = 'function oF(t,e){return(i=t,new Promise((function(t){t("cocos-js/"+i)}))).then((function(t){return WebAssembly.instantiate(t,e)}));var i}';
const NEW = 'function oF(t,e){if(t&&(t instanceof ArrayBuffer||ArrayBuffer.isView(t)))return WebAssembly.instantiate(t,e);var i=t;return new Promise((function(t){t("cocos-js/"+i)})).then((function(t){return WebAssembly.instantiate(t,e)}))}';

let src = fs.readFileSync(TARGET, "utf8");
const n = src.split(OLD).length - 1;
if (n !== 1) { console.log("[FAIL] matches=" + n); process.exit(1); }
src = src.split(OLD).join(NEW);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[ok] oF patched");
