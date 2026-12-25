#!/usr/bin/env node
/* Patch web/subpackages/main_game/game.js to use window.__zhAuthSession for the
 * local login payload, WebSocket URL routing, and trigger the auth gate if the
 * session is missing. Idempotent; saves a one-time game.js.bak_pre_auth backup.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const TARGET = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");
const BACKUP = TARGET + ".bak_pre_auth";

const PATCHES = [
  {
    name: "GameStart.login",
    marker: 'window.__zhGetAuthLoginData("GameStart.login")',
    old: 'if(z.ALIPAY&&(null==(r=window.my)||null==(r=r.gameBiz)||null==r.reportGamePlay||r.reportGamePlay()),!e.mStart.mLoginData){t.next=9;break}return t.next=7,e.FinishSDKLogin(e.mStart.mLoginData,i);case 7:t.next=11;break;case 9:return t.next=11,e.FinishSDKLogin((function(){var u=123456;try{if("undefined"!=typeof wx&&wx.getStorageSync){var a=wx.getStorageSync("~uid")||wx.getStorageSync("uid");a&&Number(a)>0&&(u=Number(a))}}catch(a){}try{if("undefined"!=typeof localStorage){var b=localStorage.getItem("~uid")||localStorage.getItem("uid");b&&Number(b)>0&&(u=Number(b))}}catch(a){}return{userId:u,userName:"local",authorCode:"authorCode",purl:"",token:"local_token",wxgame_openid:"",wxgame_session_key:"",tcpsrv:{ip:"127.0.0.1",wsport:5300}}})(),i);case 11:',
    neu: 'if(z.ALIPAY&&(null==(r=window.my)||null==(r=r.gameBiz)||null==r.reportGamePlay||r.reportGamePlay()),r=window.__zhGetAuthLoginData?window.__zhGetAuthLoginData("GameStart.login"):null,!r){console.error("@@ auth session missing in GameStart.login"),"function"==typeof window.__zhShowAuthGate&&window.__zhShowAuthGate({message:"请先登录账号"});return t.stop()}return t.next=7,e.FinishSDKLogin(r,i);case 7:t.next=11;break;case 9:return t.next=11,e.FinishSDKLogin(r,i);case 11:'
  },
  {
    name: "LoginMgr.OnSDKLogined",
    marker: 'window.__zhGetAuthLoginData("OnSDKLogined")',
    old: 'r.OnSDKLogined=function(e){e=e||{userId:123456,userName:"local",authorCode:"authorCode",purl:"",token:"local_token",wxgame_openid:"",wxgame_session_key:"",tcpsrv:{ip:"127.0.0.1",wsport:5300}};',
    neu: 'r.OnSDKLogined=function(e){e=e||(window.__zhGetAuthLoginData?window.__zhGetAuthLoginData("OnSDKLogined"):null),e||(console.error("@@ auth session missing in OnSDKLogined"),"function"==typeof window.__zhShowAuthGate&&window.__zhShowAuthGate({message:"请先登录账号"}),e={userId:0,userName:"",authorCode:"",purl:"",token:"",wxgame_openid:"",wxgame_session_key:"",tcpsrv:{ip:(typeof location!=="undefined"&&location.hostname)||"127.0.0.1",wsport:5300}});'
  },
  {
    name: "LoginData.GetGameServerUrl",
    marker: 'var u=f.LocalStorageManager.GetString(p.ServerWss,"");if(u)return u',
    old: 'n.GetGameServerUrl=function(){var t=e.Instance.WsUrl;return d.IsAwaitingMode()&&(t=s.NATIVE&&s.IOS?"wss://gateserver-iostishen-zaohua-tishen.bjxuejing.cn/ws":"wss://172-zhxf-game-tishen01.bjxuejing.cn/ws"),t=f.LocalStorageManager.GetString(p.ServerWss,"ws://127.0.0.1:5300/ws"),t},',
    neu: 'n.GetGameServerUrl=function(){var t=e.Instance.WsUrl;if(t)return t;var u=f.LocalStorageManager.GetString(p.ServerWss,"");if(u)return u;var h=(typeof location!=="undefined"&&location.hostname)||"127.0.0.1";return"ws://"+h+":5300/ws"},'
  }
];

const NEED_STAY_ANCHOR = 'r.NeedStayInLoginPanel=function(){return W.Instance.GetInt(H.ServerIdKey,0)<0}';

let src = fs.readFileSync(TARGET, "utf8");
const original = src;

let failed = false;
for (const p of PATCHES) {
  if (src.includes(p.marker)) {
    console.log("[skip] " + p.name + " already patched");
    continue;
  }
  const count = src.split(p.old).length - 1;
  if (count !== 1) {
    console.log("[FAIL] " + p.name + " expected 1 match, found " + count);
    failed = true;
    continue;
  }
  src = src.split(p.old).join(p.neu);
  console.log("[ok] " + p.name + " patched");
}

if (!src.includes(NEED_STAY_ANCHOR)) {
  console.log("[FAIL] NeedStayInLoginPanel anchor not found; check LocalStorageManager ServerIdKey logic");
  failed = true;
} else {
  console.log("[ok] NeedStayInLoginPanel verified: reads LocalStorageManager.GetInt(ServerIdKey,0)<0; harness sets wx storage key \"~ServerIdKey\" = \"-1\"");
}

if (failed) {
  console.log("[abort] no changes written");
  process.exit(1);
}

if (src !== original) {
  if (!fs.existsSync(BACKUP)) {
    fs.writeFileSync(BACKUP, original, "utf8");
    console.log("[backup] created " + BACKUP);
  } else {
    console.log("[backup] exists " + BACKUP);
  }
  fs.writeFileSync(TARGET, src, "utf8");
  console.log("[done] patched " + TARGET);
} else {
  console.log("[done] already up to date; no write needed");
}
