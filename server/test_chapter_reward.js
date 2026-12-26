"use strict";
/*
 * Regression test for chapter reward claim / popup payload.
 *
 * Bug: CSTaskGetChapterRewardReq returned taskListObj(s) (ALL tasks in the
 * save) in SCTaskGetChapterRewardResp.Tasks. The client builds the
 * "恭喜获得!" popup via GetRewardContent(n.Tasks, n.ChapterId), which expands
 * every task in Tasks into its configured reward, so claiming a chapter
 * reward displayed dozens of repeated task rewards from past/current/next
 * chapters even though the server only granted the chapter reward.
 *
 * Usage: node test_chapter_reward.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-chapter-reward-"));
process.env.ZH_DATA_DIR = tmpDir;
delete process.env.ZH_SANDBOX_MODE;

const store = require("./lib/store");
const handlers = require("./lib/handlers");
const config = require("./lib/config");

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}

function ok(msg) {
  console.log("  [ok] " + msg);
}

function call(saveKey, reqName, body) {
  const ctx = {
    log: function () {},
    journal: function () {}
  };
  return store.runWithSave(saveKey, function () {
    return handlers.handle(ctx, { name: reqName, body: body || {}, msgId: 0, cSerialId: 0 });
  });
}

function setUpTask(s, id, status, progress) {
  let t = s.tasks.find(function (x) { return Number(x.taskId) === Number(id); });
  if (!t) {
    t = { taskId: Number(id), progress: 0, status: 0, createTime: Date.now(), expiredTime: 0, order: 0 };
    s.tasks.push(t);
  }
  t.status = status;
  t.progress = progress == null ? status : progress;
  return t;
}

function itemsById(frame) {
  const out = {};
  ((frame && frame.obj && frame.obj.ItemList) || []).forEach(function (it) {
    out[Number(it.ItemId)] = Number(it.Count);
  });
  return out;
}

function rewardMap(list) {
  const out = {};
  config.pairsToItems(list).forEach(function (it) {
    out[it.ItemId] = (out[it.ItemId] || 0) + it.ItemNum;
  });
  return out;
}

function itemDelta(before, after, expected) {
  const ids = new Set(Object.keys(before).concat(Object.keys(after), Object.keys(expected)));
  ids.forEach(function (k) {
    const b = before[k] || 0;
    const a = after[k] || 0;
    const e = expected[k] || 0;
    assert(a - b === e, "item " + k + " delta expected " + e + " got " + (a - b));
  });
}

// Mirrors the client's TaskData.GetRewardContent(tasks, chapterId), which
// drives the "恭喜获得!" CommonRewardPop list.
function clientPopupItems(tasks, chapterId) {
  const out = [];
  const ch = config.taskChapter(chapterId);
  if (ch) config.pairsToItems(ch.reward).forEach(function (it) { out.push(it); });
  (tasks || []).forEach(function (t) {
    config.taskRewards(t.TaskId).forEach(function (it) { out.push(it); });
  });
  return out;
}

function lastItemList(frames) {
  let found = null;
  frames.forEach(function (f) {
    if (f.name === "SCItemListResp") found = f;
  });
  return found;
}

function findFrame(frames, name) {
  return frames.find(function (f) { return f.name === name; }) || null;
}

const SAVE = "u_99001_s_1";

try {
  // ---------------------------------------------------------------------
  // Case 1 (user repro): all chapter 102 tasks already Received (status 2),
  // chapter 102 reward claimed. Popup payload must contain NO tasks, so
  // client GetRewardContent([], 102) yields ONLY the chapter 102 reward.
  // ---------------------------------------------------------------------
  const s1 = store.runWithSave(SAVE, function () {
    const st = store.loadSave(SAVE, { userId: 99001, serverId: 1, roleId: 19001 });
    st.chapterId = 102;
    st.chapterReceived = { "101": true };
    st.tasks = [];
    // Past chapter tasks + current chapter 102 tasks (all claimed) + unrelated tasks.
    [32101, 32102, 32103, 32105, 32107, 32108].forEach(function (id) { setUpTask(st, id, 2, 1); });
    [32201, 32202, 32203, 32204, 32205, 32206, 32208, 32209].forEach(function (id) { setUpTask(st, id, 2, 1); });
    [1201, 1204, 20501, 2300001].forEach(function (id) { setUpTask(st, id, 1, 1); });
    st.items = { "2": 278, "3": 2680, "4": 495 };
    return st;
  });

  const before1 = { "2": s1.items["2"], "3": s1.items["3"], "4": s1.items["4"] };
  const res1 = call(SAVE, "CSTaskGetChapterRewardReq", { RoleId: 19001, ChapterId: 102 });
  const resp1 = findFrame(res1, "SCTaskGetChapterRewardResp");
  const sync1 = findFrame(res1, "SCTaskChangedNotifyResp");
  const items1 = lastItemList(res1);
  assert(resp1, "case1: missing SCTaskGetChapterRewardResp");
  assert(Number(resp1.obj.ChapterId) === 102, "case1: wrong ChapterId " + resp1.obj.ChapterId);
  assert(Number(resp1.obj.CurChapterId) === 103, "case1: chapter did not advance to 103: " + resp1.obj.CurChapterId);
  assert(resp1.obj.CurChapterReceived === false, "case1: new chapter 103 must not be marked received");
  assert(Array.isArray(resp1.obj.Tasks) && resp1.obj.Tasks.length === 0,
    "case1: Tasks must be empty when every task was already claimed, got " + JSON.stringify(resp1.obj.Tasks));
  const popup1 = clientPopupItems(resp1.obj.Tasks, resp1.obj.ChapterId);
  assert(popup1.length === 3, "case1: popup should contain only chapter 102's 3 reward items, got " + JSON.stringify(popup1));
  assert(popup1.every(function (it) { return (it.ItemId === 2 && it.ItemNum === 20) || (it.ItemId === 3 && it.ItemNum === 200) || (it.ItemId === 4 && it.ItemNum === 100); }),
    "case1: popup items must match chapter 102 reward exactly, got " + JSON.stringify(popup1));
  itemDelta(before1, itemsById(items1), rewardMap(config.taskChapter(102).reward));
  ok("case1: SCTaskGetChapterRewardResp.Tasks=[] (popup shows only chapter 102's 3 rewards), items + chapter 102 reward only");

  assert(sync1, "case1: missing SCTaskChangedNotifyResp for next chapter tasks");
  const sync1Ids = (sync1.obj.Tasks || []).map(function (t) { return Number(t.TaskId); });
  config.taskChapter(103).task_group.forEach(function (id) {
    assert(sync1Ids.indexOf(Number(id)) >= 0, "case1: next chapter task " + id + " missing from SCTaskChangedNotifyResp");
  });
  ok("case1: next chapter 103 tasks delivered via SCTaskChangedNotifyResp (" + sync1Ids.join(",") + ")");

  // Repeat claim (double click / replay) must not grant again and must not
  // emit a bogus chapter reward response.
  const res1Repeat = call(SAVE, "CSTaskGetChapterRewardReq", { RoleId: 19001, ChapterId: 102 });
  assert(res1Repeat.length === 0, "case1: repeat claim should be a no-op, got " + JSON.stringify(res1Repeat.map(function (f) { return f.name; })));
  const stAfter1 = store.runWithSave(SAVE, function () { return store.get(); });
  assert(Number(stAfter1.items["2"]) === before1["2"] + 20, "case1: repeat claim changed item 2");
  assert(Number(stAfter1.items["3"]) === before1["3"] + 200, "case1: repeat claim changed item 3");
  assert(Number(stAfter1.items["4"]) === before1["4"] + 100, "case1: repeat claim changed item 4");
  ok("case1: duplicate chapter claim is idempotent (no response, no extra items)");

  // ---------------------------------------------------------------------
  // Case 2: Finished-but-unclaimed tasks (status 1) are auto-claimed with
  // the chapter reward, returned in Tasks (so popup matches granted items),
  // and NOT all other tasks in the save.
  // ---------------------------------------------------------------------
  const before2 = { "2": Number(stAfter1.items["2"]), "3": Number(stAfter1.items["3"]), "4": Number(stAfter1.items["4"]) };
  store.runWithSave(SAVE, function () {
    const st = store.get();
    // Chapter 103 tasks become Finished (unclaimed) while unrelated tasks stay untouched.
    config.taskChapter(103).task_group.forEach(function (id) {
      const t = st.tasks.find(function (x) { return Number(x.taskId) === Number(id); });
      assert(t, "case2: chapter 103 task " + id + " missing");
      t.status = 1;
      t.progress = 1;
    });
  });
  const res2 = call(SAVE, "CSTaskGetChapterRewardReq", { RoleId: 19001, ChapterId: 103 });
  const resp2 = findFrame(res2, "SCTaskGetChapterRewardResp");
  const sync2 = findFrame(res2, "SCTaskChangedNotifyResp");
  const items2 = lastItemList(res2);
  assert(resp2, "case2: missing SCTaskGetChapterRewardResp");
  assert(Number(resp2.obj.ChapterId) === 103 && Number(resp2.obj.CurChapterId) === 104, "case2: wrong chapter transition");
  const claimed2Ids = (resp2.obj.Tasks || []).map(function (t) { return Number(t.TaskId); }).sort(function (a, b) { return a - b; });
  const group103 = config.taskChapter(103).task_group.map(Number).sort(function (a, b) { return a - b; });
  assert(JSON.stringify(claimed2Ids) === JSON.stringify(group103),
    "case2: Tasks should be exactly chapter 103 auto-claimed tasks " + group103 + ", got " + claimed2Ids);
  assert((resp2.obj.Tasks || []).every(function (t) { return Number(t.Status) === 2; }), "case2: claimed tasks must be Received");
  const expected2 = {};
  group103.forEach(function (id) {
    config.taskRewards(id).forEach(function (it) { expected2[it.ItemId] = (expected2[it.ItemId] || 0) + it.ItemNum; });
  });
  Object.keys(rewardMap(config.taskChapter(103).reward)).forEach(function (k) {
    expected2[k] = (expected2[k] || 0) + rewardMap(config.taskChapter(103).reward)[k];
  });
  itemDelta(before2, itemsById(items2), expected2);
  const popup2 = clientPopupItems(resp2.obj.Tasks, resp2.obj.ChapterId);
  const expectedPopupLen = config.pairsToItems(config.taskChapter(103).reward).length +
    group103.reduce(function (n, id) { return n + config.taskRewards(id).length; }, 0);
  assert(popup2.length === expectedPopupLen, "case2: popup should contain chapter reward + only auto-claimed chapter tasks, got " + popup2.length);
  const popup2Map = {};
  popup2.forEach(function (it) { popup2Map[it.ItemId] = (popup2Map[it.ItemId] || 0) + it.ItemNum; });
  const expectedKeys = Object.keys(expected2).sort();
  const popupKeys = Object.keys(popup2Map).sort();
  assert(JSON.stringify(popupKeys) === JSON.stringify(expectedKeys), "case2: popup item ids mismatch: " + popupKeys + " vs " + expectedKeys);
  expectedKeys.forEach(function (k) {
    assert(popup2Map[k] === expected2[k], "case2: popup item " + k + " expected " + expected2[k] + " got " + popup2Map[k]);
  });
  assert(sync2, "case2: missing SCTaskChangedNotifyResp");
  const sync2Ids = (sync2.obj.Tasks || []).map(function (t) { return Number(t.TaskId); });
  config.taskChapter(104).task_group.forEach(function (id) {
    assert(sync2Ids.indexOf(Number(id)) >= 0, "case2: next chapter 104 task " + id + " missing from sync");
  });
  ok("case2: finished-unclaimed chapter tasks auto-claimed, popup Tasks=" + claimed2Ids.length + " chapter tasks, items match, next chapter synced");

  // ---------------------------------------------------------------------
  // Case 3: Unfinished current chapter / future chapter / old chapter -> no-op.
  // ---------------------------------------------------------------------
  const before3 = { "2": Number(store.runWithSave(SAVE, function () { return store.get(); }).items["2"]) };
  const res3a = call(SAVE, "CSTaskGetChapterRewardReq", { RoleId: 19001, ChapterId: 104 });
  assert(res3a.length === 0, "case3: unfinished chapter 104 must not respond with reward popup data");
  const res3b = call(SAVE, "CSTaskGetChapterRewardReq", { RoleId: 19001, ChapterId: 101 });
  assert(res3b.length === 0, "case3: old chapter 101 replay must be rejected");
  const res3c = call(SAVE, "CSTaskGetChapterRewardReq", { RoleId: 19001, ChapterId: 105 });
  assert(res3c.length === 0, "case3: non-current chapter 105 must be rejected");
  const after3 = store.runWithSave(SAVE, function () { return store.get(); });
  assert(Number(after3.items["2"]) === before3["2"], "case3: rejected claims must not change items");
  assert(Number(after3.chapterId) === 104, "case3: rejected claims must not change chapterId");
  ok("case3: unfinished/old/future chapter claims are rejected with no side effects");

  // ---------------------------------------------------------------------
  // Case 4: CSTaskGetRewardReq Tasks payload contains only claimed tasks.
  // ---------------------------------------------------------------------
  store.runWithSave(SAVE, function () {
    const st = store.get();
    setUpTask(st, 10401, 1, 1);
    setUpTask(st, 10402, 1, 1);
    setUpTask(st, 10403, 0, 0);
    st.items["2"] = 100;
    st.items["3"] = 100;
  });
  const res4a = call(SAVE, "CSTaskGetRewardReq", { RoleId: 19001, TaskIds: [10401] });
  const resp4a = findFrame(res4a, "SCTaskGetRewardResp");
  assert(resp4a, "case4: missing SCTaskGetRewardResp");
  const tasks4a = resp4a.obj.Tasks || [];
  assert(tasks4a.length === 1 && Number(tasks4a[0].TaskId) === 10401 && Number(tasks4a[0].Status) === 2,
    "case4: SCTaskGetRewardResp.Tasks must contain only claimed task 10401, got " + JSON.stringify(tasks4a));
  // Repeat claim of 10401 must return empty Tasks and grant nothing.
  const res4b = call(SAVE, "CSTaskGetRewardReq", { RoleId: 19001, TaskIds: [10401] });
  const resp4b = findFrame(res4b, "SCTaskGetRewardResp");
  assert(resp4b && (resp4b.obj.Tasks || []).length === 0, "case4: repeat task claim must return empty Tasks");
  ok("case4: CSTaskGetRewardReq returns only newly claimed tasks (no full task snapshot)");

  // ---------------------------------------------------------------------
  // Case 5: Daily reward claim Tasks payload contains only claimed daily tasks.
  // ---------------------------------------------------------------------
  store.runWithSave(SAVE, function () {
    const st = store.get();
    setUpTask(st, 1201, 1, 1);
    setUpTask(st, 1204, 1, 1);
  });
  const res5 = call(SAVE, "CSTaskGetDailyRewardReq", { RoleId: 19001, TaskIds: [1201] });
  const resp5 = findFrame(res5, "SCTaskGetDailyRewardResp");
  assert(resp5, "case5: missing SCTaskGetDailyRewardResp");
  const tasks5 = resp5.obj.Tasks || [];
  assert(tasks5.length === 1 && Number(tasks5[0].TaskId) === 1201 && Number(tasks5[0].Status) === 2,
    "case5: daily Tasks must contain only claimed daily task 1201, got " + JSON.stringify(tasks5));
  ok("case5: CSTaskGetDailyRewardReq returns only claimed daily tasks");

  console.log("\nALL CHAPTER REWARD REGRESSION CHECKS PASSED");
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
}
