#!/usr/bin/env node
/* Force ConfigManager to mark done right after tables are created. */
"use strict";
const fs = require("fs");
const path = require("path");
const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");

const OLD = 'this.mTables=this.CreateTables(p,this.mConfigMap.has("config_variants")),f=this.RegisterLanguageLoad(t,a),e.t2=f,!e.t2){e.next=40;break}return e.next=40,f;';
const NEW = 'this.mTables=this.CreateTables(p,this.mConfigMap.has("config_variants")),this.mIsDone=!0,console.log("@@ configForceDone"),e.t2=null,!e.t2){e.next=40;break}return e.next=40,f;';

let src = fs.readFileSync(TARGET, "utf8");
const n = src.split(OLD).length - 1;
if (n !== 1) { console.log("[FAIL] matches=" + n); process.exit(1); }
src = src.split(OLD).join(NEW);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[ok] forced config done");
