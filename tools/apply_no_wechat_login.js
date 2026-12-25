#!/usr/bin/env node
/* Apply the WeChat-login bypass patches to the client copy (client_nologin). */
"use strict";
const fs = require("fs");
const path = require("path");

const TARGET = path.resolve(__dirname, "..", "client_nologin/_subpackages_main_game_/subpackages/main_game/game.js");

const A_OLD = 'new Promise((function(t){x.Instance().Login(a(n().mark((function a(r){var s;return n().wrap((function(n){for(;;)switch(n.prev=n.next){case 0:if(s=e.mStart.mLoginData||r,n.t0=s,!n.t0){n.next=5;break}return n.next=5,e.FinishSDKLogin(s,i);case 5:t();case 6:case"end":return n.stop()}}),a)}))),(function(){return t()}))}))';
const A_NEW = 'e.FinishSDKLogin((function(){var u=123456;try{if("undefined"!=typeof wx&&wx.getStorageSync){var a=wx.getStorageSync("~uid")||wx.getStorageSync("uid");a&&Number(a)>0&&(u=Number(a))}}catch(a){}try{if("undefined"!=typeof localStorage){var b=localStorage.getItem("~uid")||localStorage.getItem("uid");b&&Number(b)>0&&(u=Number(b))}}catch(a){}return{userId:u,userName:"local",authorCode:"authorCode",purl:"",token:"local_token",wxgame_openid:"",wxgame_session_key:"",tcpsrv:{ip:"127.0.0.1",wsport:5300}}})(),i)';

const B_OLD = 'r.OnSDKLogined=function(e){';
const B_NEW = 'r.OnSDKLogined=function(e){e=e||{userId:123456,userName:"local",authorCode:"authorCode",purl:"",token:"local_token",wxgame_openid:"",wxgame_session_key:"",tcpsrv:{ip:"127.0.0.1",wsport:5300}};';

const C_OLD = 'A.Instance.WsUrl="wss://"+t.tcpsrv.ip+":"+t.tcpsrv.wsport+"/ws"';
const C_NEW = 'A.Instance.WsUrl="ws://"+t.tcpsrv.ip+":"+t.tcpsrv.wsport+"/ws"';

const D_OLD = 'r.DEBUG&&(t=f.LocalStorageManager.GetString(p.ServerWss,h.Inst.DefaultServerWSS))';
const D_NEW = 't=f.LocalStorageManager.GetString(p.ServerWss,"ws://127.0.0.1:5300/ws")';

const PAIRS = [
  ["A", A_OLD, A_NEW],
  ["B", B_OLD, B_NEW],
  ["C", C_OLD, C_NEW],
  ["D", D_OLD, D_NEW]
];

let src = fs.readFileSync(TARGET, "utf8");
let failed = false;
for (const [tag, oldStr, newStr] of PAIRS) {
  const n = src.split(oldStr).length - 1;
  if (n !== 1) {
    console.log("[FAIL] patch " + tag + " expected 1 match, found " + n);
    failed = true;
    continue;
  }
  src = src.split(oldStr).join(newStr);
  console.log("[ok] patch " + tag + " applied");
}
if (failed) process.exit(1);
fs.writeFileSync(TARGET, src, "utf8");
console.log("[done] patched " + TARGET);
