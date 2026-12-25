#!/usr/bin/env node
/* Instrument ConfigManager completion points in the web copy. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");

const PAIRS = [
  ["configDoneA", 'this.mIsDone=!0,c.Info(this.TAG,', 'this.mIsDone=!0,console.log("@@ configDoneA"),c.Info(this.TAG,'],
  ["configDoneB", 's.mIsDone=!0,b.LocalizationManager.setOtherChannelTextMap', 's.mIsDone=!0,console.log("@@ configDoneB"),b.LocalizationManager.setOtherChannelTextMap']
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
