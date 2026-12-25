#!/usr/bin/env node
/* Add tywx / import-map markers to the web engine entry. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/engine/game.js");

const PAIRS = [
  [
    "tywx",
    'var e=require("./tywx.js").tywx;',
    'console.log("@@ before tywx");var e=require("./tywx.js").tywx;console.log("@@ after tywx");'
  ],
  [
    "importmap",
    'var r=require("src/import-map.d6aca.js").default;',
    'console.log("@@ before importmap");var r=require("src/import-map.d6aca.js").default;console.log("@@ after importmap");'
  ]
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
