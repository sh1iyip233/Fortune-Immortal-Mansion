#!/usr/bin/env node
/* Client hardening for passed battle reward popup (anti-reentrancy, in-flight dedup, cache bust).
 * - web/subpackages/main_game/game.js:
 *   1) SCBattleStageGetPassedBattleRewardResp: record pending state, clear inHookStopCache + in-flight
 *      lock BEFORE SCUpdataPassIds (which synchronously emits UPDATE_HOOK_DATA), guard synchronous
 *      reentrancy during the emit, and skip ShowUIWindow when no rewards, no PassedStageIds, and no
 *      prior pending state.
 *   2) CSBattleStageGetPassedBattleRewardReq: per-battleType in-flight lock (5s timeout) to debounce
 *      duplicate same-frame requests.
 * - web/harness.js + web/index.html: bump 4.6.3.0-opt20 -> 4.6.3.0-opt21 so mobile/browser reload
 *   fetches the updated subpackage game.js past Cache-Control max-age=3600.
 * Idempotent. Does not touch server/.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const MAIN_GAME = path.resolve(__dirname, "..", "web/subpackages/main_game/game.js");
const HARNESS = path.resolve(__dirname, "..", "web/harness.js");
const INDEX = path.resolve(__dirname, "..", "web/index.html");

const RESP_OLD = 't.SCBattleStageGetPassedBattleRewardResp=function(e){function t(t){return e.apply(this,arguments)}return t.toString=function(){return e.toString()},t}((function(e){var t=r.Instance.GetMinMainLevelTitle(e.BattleTypeId);r.Instance.SCUpdataPassIds(e&&e.BattleStageInfo&&e.BattleStageInfo.PassedIds);var a=e.TotalFightTime;if(a<=0){var o=r.Instance.inHooStartTime.get(e.BattleTypeId)||0;o>0&&(a=Date.now()-o)}n.ShowUIWindow(s.BattleHookRewardPop,i.Pop.Name,{mRewardList:e.Rewards,battleType:e.BattleTypeId,min:t.min,max:t.max,totalTime:a}),r.Instance.inHookStopCache.delete(e.BattleTypeId)}))';

const RESP_NEW = 't.SCBattleStageGetPassedBattleRewardResp=function(e){function t(t){return e.apply(this,arguments)}return t.toString=function(){return e.toString()},t}((function(e){var bt=e.BattleTypeId,oldP=r.Instance.PassedIds&&r.Instance.PassedIds.get(bt),hadPend=r.Instance.inHookStopCache.has(bt)||!!(oldP&&oldP.BattleStageId&&oldP.BattleStageId.length>0),t=r.Instance.GetMinMainLevelTitle(bt);r.Instance.inHookStopCache.delete(bt),r.Instance._passedRewardReqLock&&r.Instance._passedRewardReqLock.delete(bt),r.Instance._isProcessingPassedRewardResp=!0;try{r.Instance.SCUpdataPassIds(e&&e.BattleStageInfo&&e.BattleStageInfo.PassedIds)}finally{r.Instance._isProcessingPassedRewardResp=!1}var hasRw=e.Rewards&&e.Rewards.length>0,hasPass=e.PassedStageIds&&e.PassedStageIds.BattleStageId&&e.PassedStageIds.BattleStageId.length>0;if(!hasRw&&!hasPass&&!hadPend)return;var a=e.TotalFightTime;if(a<=0){var o=r.Instance.inHooStartTime.get(bt)||0;o>0&&(a=Date.now()-o)}n.ShowUIWindow(s.BattleHookRewardPop,i.Pop.Name,{mRewardList:e.Rewards,battleType:bt,min:t.min,max:t.max,totalTime:a})}))';

const REQ_OLD = 'a.CSBattleStageGetPassedBattleRewardReq=function(e){var t=e;d.Instance().IsClimbingLadderRoundBattleType(t)&&(t=r.EBattleTypeId.climbing);var i=pb.CSBattleStageGetPassedBattleRewardReq.create();i.BattleTypeId=t,s.Instance.Send(i)}';

const REQ_NEW = 'a.CSBattleStageGetPassedBattleRewardReq=function(e){var t=e;if(d.Instance().IsClimbingLadderRoundBattleType(t)&&(t=r.EBattleTypeId.climbing),this._isProcessingPassedRewardResp)return;var h=this._passedRewardReqLock||(this._passedRewardReqLock=new Map),n=Date.now();if(h.has(t)&&n-(h.get(t)||0)<5e3)return;h.set(t,n);var i=pb.CSBattleStageGetPassedBattleRewardReq.create();i.BattleTypeId=t,s.Instance.Send(i)}';

const TAG_OLD = "4.6.3.0-opt20";
const TAG_NEW = "4.6.3.0-opt21";

// All edits are staged in memory; nothing is written unless every target succeeds.
const staged = new Map();
function readTarget(file) {
  if (!staged.has(file)) staged.set(file, fs.readFileSync(file, "utf8"));
  return staged.get(file);
}
let failed = false;

function patchExact(file, name, oldStr, newStr, marker) {
  let src = readTarget(file);
  if (src.includes(marker)) {
    console.log("[skip] " + name + " already patched");
    return;
  }
  const count = src.split(oldStr).length - 1;
  if (count !== 1) {
    console.log("[FAIL] " + name + " expected 1 match, found " + count);
    failed = true;
    return;
  }
  staged.set(file, src.split(oldStr).join(newStr));
  console.log("[ok] " + name + " staged");
}

patchExact(MAIN_GAME, "SCBattleStageGetPassedBattleRewardResp", RESP_OLD, RESP_NEW, "_isProcessingPassedRewardResp");
patchExact(MAIN_GAME, "CSBattleStageGetPassedBattleRewardReq", REQ_OLD, REQ_NEW, "this._passedRewardReqLock");
patchExact(HARNESS, "harness.js BUILD_TAG", 'var BUILD_TAG = "' + TAG_OLD + '";', 'var BUILD_TAG = "' + TAG_NEW + '";', 'var BUILD_TAG = "' + TAG_NEW + '";');
patchExact(INDEX, "index.html harness.js version", 'harness.js?v=' + TAG_OLD, 'harness.js?v=' + TAG_NEW, 'harness.js?v=' + TAG_NEW);

if (failed) {
  console.log("[abort] one or more patches failed; no files written");
  process.exit(1);
}

let written = 0;
for (const [file, content] of staged) {
  const prev = fs.readFileSync(file, "utf8");
  if (prev !== content) {
    fs.writeFileSync(file, content, "utf8");
    console.log("[write] " + file);
    written++;
  }
}
console.log("[done] client battle-hook hardening applied/verified (" + written + " files written)");
