#!/usr/bin/env node
/* Patch web/subpackages/engine/game.js: skip copying the adapter "location" onto window. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/engine/game.js");

const A_OLD = 'for(var c in i){var l=Object.getOwnPropertyDescriptor(u,c);l&&!0!==l.configurable||Object.defineProperty(window,c,{value:i[c]})}';
const A_NEW = 'for(var c in i){if("location"===c)continue;var l=Object.getOwnPropertyDescriptor(u,c);l&&!0!==l.configurable||Object.defineProperty(window,c,{value:i[c]})}';
const B_OLD = 'for(var d in i)u[d]=i[d];';
const B_NEW = 'for(var d in i)if("location"!==d)u[d]=i[d];';

let src = fs.readFileSync(TARGET, "utf8");
const pairs = [["A", A_OLD, A_NEW], ["B", B_OLD, B_NEW]];
let failed = false;
for (const [tag, oldStr, newStr] of pairs) {
  const n = src.split(oldStr).length - 1;
  if (n !== 1) { console.log("[FAIL] " + tag + " matches=" + n); failed = true; continue; }
  src = src.split(oldStr).join(newStr);
  console.log("[ok] " + tag);
}
if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done] patched engine adapter");
