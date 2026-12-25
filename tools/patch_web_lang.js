#!/usr/bin/env node
/* Make RegisterLanguageLoad complete synchronously instead of waiting on localization assets. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");

const OLD1 = 'b.LocalizationManager.LoadBasicConfigAsync(T.main_game.BundleName,p.LOCALIZATION_PRE,(function(){';
const NEW1 = '(function(){';
const OLD2 = 'a=void 0,r=void 0}))}catch(e){if(!o)throw e;u(e)}';
const NEW2 = 'a=void 0,r=void 0})()}catch(e){if(!o)throw e;u(e)}';

let src = fs.readFileSync(TARGET, "utf8");
let failed = false;
for (const [tag, o, n] of [["head", OLD1, NEW1], ["tail", OLD2, NEW2]]) {
  const c = src.split(o).length - 1;
  if (c !== 1) { console.log("[FAIL] " + tag + " matches=" + c); failed = true; continue; }
  src = src.split(o).join(n);
  console.log("[ok] " + tag);
}
if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done]");
