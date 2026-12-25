#!/usr/bin/env node
/* Instrument the web engine entry with sync-log markers to locate the startup hang. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/engine/game.js");

const A_OLD = 'function e(){globalThis.__wxRequire=require,require("./web-adapter"),require("src/polyfills.bundle.43263.js"),require("src/system.bundle.800e9.js");';
const A_NEW = 'function e(){console.log("@@ entry start"),globalThis.__wxRequire=require,require("./web-adapter"),console.log("@@ after adapter"),require("src/polyfills.bundle.43263.js"),console.log("@@ after polyfills"),require("src/system.bundle.800e9.js"),console.log("@@ after system");';
const C_OLD = 'return System.import("./application.9eb19.js")';
const C_NEW = 'return(console.log("@@ import app"),System.import("./application.9eb19.js"))';
const D_OLD = 'function(e){return System.import("cc")';
const D_NEW = 'function(e){console.log("@@ import cc");return System.import("cc")';

let src = fs.readFileSync(TARGET, "utf8");
let failed = false;

function repl(tag, oldStr, newStr) {
  const n = src.split(oldStr).length - 1;
  if (n !== 1) { console.log("[FAIL] " + tag + " matches=" + n); failed = true; return; }
  src = src.split(oldStr).join(newStr);
  console.log("[ok] " + tag);
}

repl("entry", A_OLD, A_NEW);

const w = src.indexOf("System.warmup({");
if (w < 0) { console.log("[FAIL] warmup anchor missing"); failed = true; }
else {
  src = src.slice(0, w) + 'console.log("@@ before warmup"),' + src.slice(w);
  const after = src.indexOf("Promise.resolve().then(", w + 40);
  if (after < 0) { console.log("[FAIL] after-warmup anchor missing"); failed = true; }
  else {
    src = src.slice(0, after) + 'console.log("@@ after warmup"),' + src.slice(after);
    console.log("[ok] warmup");
  }
}

repl("importApp", C_OLD, C_NEW);
repl("importCc", D_OLD, D_NEW);

if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done] instrumented");
