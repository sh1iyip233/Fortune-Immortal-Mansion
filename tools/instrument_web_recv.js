#!/usr/bin/env node
/* Instrument socket receive/decode and SCServerListResp dispatch in the web copy. */
"use strict";
const fs = require("fs");
const path = require("path");

const FW = path.resolve(__dirname, "..", "web/subpackages/framework/game.js");
const MG = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");

const FW_PAIRS = [
  [
    "recv",
    'v.SocketOnMessage=function(e){if(null!=this.mDecoderHandler){',
    'v.SocketOnMessage=function(e){console.log("@@ recv bytes="+(e.data&&e.data.byteLength));if(null!=this.mDecoderHandler){'
  ],
  [
    "decoded",
    'var t=this.mDecoderHandler.Decode(this.mReceiveStreamReader),n=!0;',
    'var t=this.mDecoderHandler.Decode(this.mReceiveStreamReader);console.log("@@ decoded "+(t&&t.MessageName));var n=!0;'
  ]
];
const MG_PAIRS = [
  [
    "serverList",
    '(function(e){this.mServerListResp=e,',
    '(function(e){console.log("@@ SCServerListResp start"),this.mServerListResp=e,'
  ]
];

function apply(path, pairs) {
  let src = fs.readFileSync(path, "utf8");
  let failed = false;
  for (const [tag, oldStr, newStr] of pairs) {
    const n = src.split(oldStr).length - 1;
    if (n !== 1) { console.log("[FAIL] " + path + " " + tag + " matches=" + n); failed = true; continue; }
    src = src.split(oldStr).join(newStr);
    console.log("[ok] " + tag);
  }
  if (failed) return false;
  fs.writeFileSync(path, src, "utf8");
  return true;
}

const ok1 = apply(FW, FW_PAIRS);
const ok2 = apply(MG, MG_PAIRS);
if (!ok1 || !ok2) process.exit(1);
console.log("[done]");
