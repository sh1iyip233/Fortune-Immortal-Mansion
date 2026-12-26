"use strict";
/*
 * 宾果 / 活动拼图（限时活动 act_type=81，配置 bingo_task_tbbingotaskgroup /
 * bingo_task_tbbingoactivityreward）。
 *
 * 协议：
 *   CSActGetBingoTaskReawrdReq -> SCActGetBingoTaskReawrdResp
 *   以及通用 CSGetActivityRewardReq 的连线/灯笼奖励（reward_id 为
 *   tbbingoactivityreward.reward_id，需对应 bingo_count 里的格子任务全部已领取）。
 */

const ACTIVITY_TYPE = 81;

function createBingo(api, C) {
  function groupRows(activityId) {
    return C.raw("bingo_task_tbbingotaskgroup").filter(function (r) {
      return Number(r.activity_id) === Number(activityId);
    });
  }

  function groupRow(activityId, groupId) {
    return groupRows(activityId).find(function (r) {
      return Number(r.group_id) === Number(groupId);
    }) || null;
  }

  function rewardRows(activityId) {
    return C.raw("bingo_task_tbbingoactivityreward").filter(function (r) {
      return Number(r.activity_id) === Number(activityId);
    });
  }

  function bingoState(s, activityId) {
    const ctx = C.stateOf(s, activityId);
    const st = C.ensureObj(ctx.d, "bingo");
    if (!Array.isArray(st.claimedGroups)) st.claimedGroups = [];
    st.claimedGroups = st.claimedGroups.map(Number);
    return { ast: ctx.ast, d: ctx.d, st: st };
  }

  function info(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    return null;
  }

  function isGroupReceived(s, activityId, groupId, ast) {
    const gr = groupRow(activityId, groupId);
    if (!gr) return false;
    const taskId = Number(gr.bingo_task) || 0;
    const t = (s.tasks || []).find(function (x) { return Number(x.taskId) === taskId; });
    if (t && Number(t.status) === 2) return true;
    const b = ast && ast.data && ast.data.bingo;
    return !!(b && Array.isArray(b.claimedGroups) && b.claimedGroups.map(Number).indexOf(Number(groupId)) >= 0);
  }

  function reward(s, activityId, actType, rewardId, ast, grantAndMark) {
    if (actType !== ACTIVITY_TYPE) return false;
    const bingo = bingoState(s, activityId);
    const id = Number(rewardId) || 0;
    if (id <= 0) return true;
    const row = rewardRows(activityId).find(function (r) { return Number(r.reward_id) === id; });
    if (!row) return true;
    const counts = Array.isArray(row.bingo_count) ? row.bingo_count.map(Number) : [];
    const allDone = counts.length > 0 && counts.every(function (gid) {
      return isGroupReceived(s, activityId, gid, bingo.ast);
    });
    if (!allDone) return true;
    if (bingo.ast.rewarded.indexOf(id) < 0) grantAndMark(id, row.reward || []);
    return true;
  }

  const handlers = {
    CSActGetBingoTaskReawrdReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const groupIds = Array.isArray(body && body.GroupIds) ? body.GroupIds.map(Number) : [];
      const bingo = bingoState(s, activityId);
      const items = [];
      const claimed = [];
      const changed = [];
      if (!Array.isArray(s.tasks)) s.tasks = [];
      groupIds.forEach(function (gid) {
        const gr = groupRow(activityId, gid);
        if (!gr) return;
        if (bingo.st.claimedGroups.indexOf(gid) >= 0) return;
        const taskId = Number(gr.bingo_task) || 0;
        if (taskId <= 0) return;
        const row = api.config.taskRow(taskId);
        const param = row && Array.isArray(row.parameter) ? row.parameter : [];
        const target = param.length ? Math.max(1, Number(param[param.length - 1]) || 1) : 1;
        let task = s.tasks.find(function (x) { return Number(x.taskId) === taskId; });
        if (task && Number(task.status) === 2) return;
        let completed = false;
        if (task && Number(task.status) === 1) completed = true;
        else if (row && typeof api.taskConditionMet === "function") {
          completed = !!api.taskConditionMet(s, row);
        }
        if (!completed) return;
        if (!task) {
          task = {
            taskId: taskId,
            progress: target,
            status: 2,
            createTime: Date.now(),
            expiredTime: 0,
            order: 400 + s.tasks.length
          };
          s.tasks.push(task);
        } else {
          task.status = 2;
          task.progress = Math.max(target, Number(task.progress) || 0);
        }
        changed.push({
          TaskId: taskId,
          Progress: Number(task.progress) || 1,
          Status: 2,
          CreateTime: Number(task.createTime) || Date.now(),
          ExpiredTime: Number(task.expiredTime) || 0
        });
        const rewards = api.config.taskRewards(taskId);
        rewards.forEach(function (it) {
          api.addItem(s, it.ItemId, it.ItemNum);
          items.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
        });
        bingo.st.claimedGroups.push(gid);
        claimed.push(gid);
      });
      if (claimed.length) api.store.save();
      const out = [{
        name: "SCActGetBingoTaskReawrdResp",
        obj: { Items: items, ActivityId: activityId, GroupIds: claimed }
      }];
      if (items.length) out.push(api.itemListPush(s));
      if (changed.length) {
        const push = api.taskChangedPush(s, changed);
        if (push) out.push(push);
      }
      const infoPush = api.activityInfoPush(s, activityId);
      if (infoPush) out.push(infoPush);
      return out;
    }
  };

  return {
    handlers: handlers,
    info: info,
    reward: reward,
    responseNames: {
      CSActGetBingoTaskReawrdReq: "SCActGetBingoTaskReawrdResp"
    }
  };
}

module.exports = createBingo;
