"use strict";
/*
 * 方块探宝（限时活动 act_type=51，配置 act_block_tbact_block /
 * act_block_tbact_block_para）。
 *
 * 协议：
 *   CSActivityBlockSetBigRewardReq    -> SCActivityBlockSetBigRewardResp
 *   CSActivityBlockStartReq           -> SCActivityBlockStartResp
 *   CSActivityBlockBlockReq           -> SCActivityBlockBlockResp
 *   CSActivityBlockNextLevelReq       -> SCActivityBlockNextLevelResp
 *   CSActivityBlockGetStoreReward1Req -> SCActivityBlockGetStoreReward1Resp
 *
 * 每次开层消耗 block.cost 点击一块方块：pos=1 为选定大奖，pos>=2 为当前层
 * 普通奖励（block_para.reward 三元组 itemId/count/weight）。奖励先进入
 * StoreItems，通过 GetStoreReward1 一次性领取；揭示大奖后可通过 NextLevel
 * 进入下一层，CurrentLevel 用于 goal 进度档位奖励。
 */

const ACTIVITY_TYPE = 51;
const BIG_REWARD_POS = 1;

function createBlock(api, C) {
  function blockIdOf(activityId) {
    const p = C.paramsOf(activityId);
    return Number(p[0]) || Number(activityId) || 0;
  }

  function blockRow(activityId) {
    const id = blockIdOf(activityId);
    return C.raw("act_block_tbact_block").find(function (r) {
      return Number(r.id) === id;
    }) || null;
  }

  function paraRows(activityId) {
    const id = blockIdOf(activityId);
    return C.raw("act_block_tbact_block_para").filter(function (r) {
      return Number(r.block_id) === id;
    }).sort(function (a, b) { return Number(a.level) - Number(b.level); });
  }

  function maxLevelOf(activityId) {
    const rows = paraRows(activityId);
    let max = 1;
    rows.forEach(function (r) { max = Math.max(max, Number(r.level) || 1); });
    return max;
  }

  function levelRewards(activityId, level) {
    const rows = paraRows(activityId);
    const row = rows.find(function (r) { return Number(r.level) === Number(level); }) || rows[0] || null;
    const src = row && Array.isArray(row.reward) ? row.reward : [];
    const out = [];
    for (let i = 0; i + 2 < src.length; i += 3) {
      out.push({
        itemId: Number(src[i]) || 0,
        itemNum: Number(src[i + 1]) || 0,
        weight: Number(src[i + 2]) || 0
      });
    }
    return out;
  }

  function weightedShuffleRewards(list) {
    const pool = (list || []).filter(function (x) { return x.itemId > 0 && x.itemNum > 0; });
    const out = [];
    while (pool.length) {
      let idx = C.weightedIndex(pool.map(function (x) { return x.weight; }), pool.length);
      if (idx < 0) idx = 0;
      out.push(pool.splice(idx, 1)[0]);
    }
    return out;
  }

  function buildLayout(activityId, level) {
    return weightedShuffleRewards(levelRewards(activityId, level)).map(function (x) {
      return { itemId: x.itemId, itemNum: x.itemNum };
    });
  }

  function ensureLayout(t, activityId) {
    if (!Array.isArray(t.st.layout) || !t.st.layout.length) {
      t.st.layout = buildLayout(activityId, Number(t.st.currentLevel) || 1);
    }
    return t.st.layout;
  }

  function activityTaskIds(activityId) {
    const row = blockRow(activityId);
    return row && Array.isArray(row.activity_task)
      ? row.activity_task.map(Number).filter(function (n) { return n > 0; })
      : [];
  }

  // 将 act_block_tbact_block.activity_task 接入任务系统：同步进 s.tasks 并按配置条件推进。
  function syncActivityTasks(s, activityId) {
    const ids = activityTaskIds(activityId);
    const changed = [];
    if (!ids.length || !s) return changed;
    if (!Array.isArray(s.tasks)) s.tasks = [];
    const now = Date.now();
    ids.forEach(function (tid) {
      let task = s.tasks.find(function (x) { return Number(x && x.taskId) === tid; });
      let touched = false;
      if (!task) {
        task = { taskId: tid, progress: 0, status: 0, createTime: now, expiredTime: 0, order: 600 + s.tasks.length };
        s.tasks.push(task);
        touched = true;
      }
      if (Number(task.status) === 0) {
        let row = null;
        try {
          row = api.config && typeof api.config.taskRow === "function" ? api.config.taskRow(tid) : null;
        } catch (e) { row = null; }
        let met = false;
        if (row && typeof api.taskConditionMet === "function") {
          try { met = !!api.taskConditionMet(s, row); } catch (e) { met = false; }
        }
        if (met) {
          task.status = 1;
          task.progress = Math.max(1, Number(task.progress) || 0);
          touched = true;
        }
      }
      if (touched) changed.push(task);
    });
    if (changed.length) {
      try { api.store.save(); } catch (e) {}
    }
    return changed;
  }

  function pushTaskChanges(s, out, activityId) {
    const changed = syncActivityTasks(s, activityId);
    if (changed.length && typeof api.taskChangedPush === "function") {
      try {
        const push = api.taskChangedPush(s, changed);
        if (push) out.push(push);
      } catch (e) {}
    }
  }

  function treasureMap(activityId) {
    const row = blockRow(activityId);
    const items = api.config.pairsToItems(row && row.treasure ? row.treasure : []);
    const map = {};
    items.forEach(function (it) { map[it.ItemId] = it.ItemNum; });
    return map;
  }

  function blockState(s, activityId) {
    const ctx = C.stateOf(s, activityId);
    const st = C.ensureObj(ctx.d, "block");
    const row = blockRow(activityId);
    const treasure = treasureMap(activityId);
    if (!Number.isFinite(Number(st.currentLevel)) || Number(st.currentLevel) < 1) st.currentLevel = 1;
    if (!Number.isFinite(Number(st.levelReward))) st.levelReward = 0;
    if (!treasure[Number(st.levelReward)]) {
      const keys = Object.keys(treasure);
      st.levelReward = keys.length ? Number(keys[0]) : 0;
    }
    if (typeof st.defaultLevelReward !== "boolean") st.defaultLevelReward = false;
    if (!Array.isArray(st.blockItems)) st.blockItems = [];
    if (!Array.isArray(st.storeItems)) st.storeItems = [];
    if (!Array.isArray(st.rewardedItems)) st.rewardedItems = [];
    if (!Array.isArray(st.layout)) st.layout = [];
    if (!Number.isFinite(Number(st.consumedItemCount))) st.consumedItemCount = 0;
    st.start = !!st.start;
    return { ast: ctx.ast, d: ctx.d, st: st, row: row, treasure: treasure };
  }

  function itemsObjList(list) {
    return (list || []).map(function (it) {
      return { ItemId: Number(it.ItemId) || 0, ItemNum: Number(it.ItemNum) || 0 };
    }).filter(function (it) { return it.ItemId > 0 && it.ItemNum > 0; });
  }

  function addStoreItem(list, item) {
    const id = Number(item.ItemId) || 0;
    const num = Number(item.ItemNum) || 0;
    if (id <= 0 || num <= 0) return;
    const hit = list.find(function (x) { return Number(x.ItemId) === id; });
    if (hit) hit.ItemNum = (Number(hit.ItemNum) || 0) + num;
    else list.push({ ItemId: id, ItemNum: num });
  }

  function info(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = blockState(s, activityId);
    const extra = {
      BlockInfo: {
        CurrentLevel: Number(t.st.currentLevel) || 1,
        LevelReward: Number(t.st.levelReward) || 0,
        DefaultLevelReward: !!t.st.defaultLevelReward,
        BlockItems: t.st.blockItems.map(function (b) {
          return {
            Pos: Number(b.Pos) || 0,
            Item: { ItemId: Number(b.Item && b.Item.ItemId) || 0, ItemNum: Number(b.Item && b.Item.ItemNum) || 0 },
            IsBigReward: !!b.IsBigReward
          };
        }),
        StoreItems: itemsObjList(t.st.storeItems),
        RewardedItems: itemsObjList(t.st.rewardedItems),
        ConsumedItemCount: Number(t.st.consumedItemCount) || 0,
        Start: !!t.st.start
      }
    };
    const taskIds = activityTaskIds(activityId);
    if (taskIds.length) {
      extra.RewardedTaskIds = taskIds.filter(function (tid) {
        return (s.tasks || []).some(function (x) { return Number(x.taskId) === tid && Number(x.status) === 2; });
      });
    }
    return extra;
  }

  function scoreOf(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = blockState(s, activityId);
    return Number(t.st.currentLevel) || 1;
  }

  function reward(s, activityId, actType, rewardId, ast, grantAndMark) {
    if (actType !== ACTIVITY_TYPE) return false;
    const t = blockState(s, activityId);
    if (!t.row) return true;
    const level = Number(t.st.currentLevel) || 1;
    C.triples(t.row.goal).forEach(function (tr) {
      if (tr.threshold <= 0 || tr.itemId <= 0 || tr.itemNum <= 0) return;
      if (rewardId > 0 && tr.threshold !== rewardId) return;
      if (level < tr.threshold) return;
      if (t.ast.rewarded.indexOf(tr.threshold) >= 0) return;
      grantAndMark(tr.threshold, [tr.itemId, tr.itemNum]);
    });
    return true;
  }

  function grantIdsFor(activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return [];
    const row = blockRow(activityId);
    return row && Array.isArray(row.gift) ? row.gift.map(Number) : [];
  }

  function hasBigRevealed(st) {
    return (st.blockItems || []).some(function (b) { return !!b.IsBigReward; });
  }

  const handlers = {
    CSActivityBlockSetBigRewardReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = blockState(s, activityId);
      const wanted = Number(body && body.LevelReward) || 0;
      // 已开局的回合中禁止更换大奖（避免重置/刷奖）。
      const roundActive = !!t.st.start || (Array.isArray(t.st.blockItems) && t.st.blockItems.length > 0);
      if (t.row && !roundActive && wanted > 0 && t.treasure[wanted]) {
        t.st.levelReward = wanted;
        t.st.defaultLevelReward = !!(body && body.DefaultLevelReward);
        api.store.save();
      } else if (t.row && !roundActive && body && body.DefaultLevelReward) {
        t.st.defaultLevelReward = true;
        api.store.save();
      }
      const out = [{ name: "SCActivityBlockSetBigRewardResp", obj: { ActivityId: activityId } }];
      pushTaskChanges(s, out, activityId);
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSActivityBlockStartReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = blockState(s, activityId);
      if (t.row && !t.st.start) {
        t.st.start = true;
        t.st.blockItems = [];
        t.st.layout = buildLayout(activityId, Number(t.st.currentLevel) || 1);
        api.store.save();
      }
      const out = [{ name: "SCActivityBlockStartResp", obj: { ActivityId: activityId } }];
      pushTaskChanges(s, out, activityId);
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSActivityBlockBlockReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const pos = Number(body && body.Pos) || 0;
      const t = blockState(s, activityId);
      let item = null;
      let isBig = false;
      let ok = !!t.row && !!t.st.start && pos >= 1;
      if (ok && t.st.blockItems.some(function (b) { return Number(b.Pos) === pos; })) ok = false;
      if (ok) {
        if (pos === BIG_REWARD_POS) {
          const rewardId = Number(t.st.levelReward) || 0;
          const num = Number(t.treasure[rewardId]) || 0;
          if (rewardId <= 0 || num <= 0) ok = false;
          else { item = { ItemId: rewardId, ItemNum: num }; isBig = true; }
        } else {
          const layout = ensureLayout(t, activityId);
          const cell = layout[pos - 2];
          if (!cell || !(Number(cell.itemId) > 0) || !(Number(cell.itemNum) > 0)) ok = false;
          else item = { ItemId: Number(cell.itemId), ItemNum: Number(cell.itemNum) };
        }
      }
      if (ok) {
        const costItem = Number(t.row.cost) || 0;
        if (costItem > 0 && !api.consumeItems(s, costItem, 1)) ok = false;
      }
      if (ok) {
        t.st.blockItems.push({
          Pos: pos,
          Item: { ItemId: item.ItemId, ItemNum: item.ItemNum },
          IsBigReward: isBig
        });
        addStoreItem(t.st.storeItems, item);
        t.st.consumedItemCount = (Number(t.st.consumedItemCount) || 0) + 1;
        api.store.save();
      }
      const out = [{
        name: "SCActivityBlockBlockResp",
        obj: {
          Pos: pos,
          Item: ok && item ? { ItemId: item.ItemId, ItemNum: item.ItemNum } : { ItemId: 0, ItemNum: 0 },
          IsBigReward: ok && isBig,
          ActivityId: activityId
        }
      }];
      pushTaskChanges(s, out, activityId);
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSActivityBlockNextLevelReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = blockState(s, activityId);
      const maxLevel = maxLevelOf(activityId);
      if (t.row && t.st.start && hasBigRevealed(t.st) && Number(t.st.currentLevel) < maxLevel) {
        t.st.currentLevel = (Number(t.st.currentLevel) || 1) + 1;
        t.st.start = false;
        t.st.blockItems = [];
        t.st.layout = [];
        api.store.save();
      }
      const out = [{ name: "SCActivityBlockNextLevelResp", obj: { ActivityId: activityId } }];
      pushTaskChanges(s, out, activityId);
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSActivityBlockGetStoreReward1Req: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = blockState(s, activityId);
      const items = [];
      if (t.row && t.st.storeItems.length) {
        t.st.storeItems.forEach(function (raw) {
          const id = Number(raw.ItemId) || 0;
          const num = Number(raw.ItemNum) || 0;
          if (id <= 0 || num <= 0) return;
          api.addItem(s, id, num);
          items.push({ ItemId: id, ItemNum: num });
          addStoreItem(t.st.rewardedItems, { ItemId: id, ItemNum: num });
        });
        t.st.storeItems = [];
        api.store.save();
      }
      const out = [{
        name: "SCActivityBlockGetStoreReward1Resp",
        obj: { ActivityId: activityId, Items: items }
      }];
      if (items.length) out.push(api.itemListPush(s));
      pushTaskChanges(s, out, activityId);
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    }
  };

  return {
    handlers: handlers,
    info: info,
    scoreOf: scoreOf,
    reward: reward,
    grantIdsFor: grantIdsFor,
    responseNames: {
      CSActivityBlockSetBigRewardReq: "SCActivityBlockSetBigRewardResp",
      CSActivityBlockStartReq: "SCActivityBlockStartResp",
      CSActivityBlockBlockReq: "SCActivityBlockBlockResp",
      CSActivityBlockNextLevelReq: "SCActivityBlockNextLevelResp",
      CSActivityBlockGetStoreReward1Req: "SCActivityBlockGetStoreReward1Resp"
    }
  };
}

module.exports = createBlock;
