#!/usr/bin/env node
/* Force season-server check to pass and mark the post-config step. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");
let src = fs.readFileSync(TARGET, "utf8");
let failed = false;

const A_OLD = 'case 4:if(!A.Instance.checkSeasonServerNotOpen(i,!0))';
const A_NEW = 'case 4:console.log("@@ cfgAwaited"),if(!A.Instance.checkSeasonServerNotOpen(i,!0))';
const B_OLD = 'return s&&t&&u.ShowUIWindow(c.SeasonWarNoticePop,a.Pop.Name,{timestamp:r.SeasonOpenTime,seasonId:d.GetSeasonIdByServerId(r.ServerId)}),s';
const B_NEW = 'return !1';

for (const [tag, o, n] of [["cfgAwaited", A_OLD, A_NEW], ["season", B_OLD, B_NEW]]) {
  const c = src.split(o).length - 1;
  if (c !== 1) { console.log("[FAIL] " + tag + " matches=" + c); failed = true; continue; }
  src = src.split(o).join(n);
  console.log("[ok] " + tag);
}
if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done]");
