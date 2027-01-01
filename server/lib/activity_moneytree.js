"use strict";
/*
 * 元宝树 / 聚宝盆（限时活动 act_type=80）。
 *
 * 协议：
 *   CSActMoneyTreeCommitReq            -> SCActMoneyTreeCommitResp
 *   CSActMoneyTreeCheckRewardHistoryReq -> SCActMoneyTreeCheckRewardHistoryResp
 *   CSActCheckRewardHistoryReq         -> SCActCheckRewardHistoryResp
 *   CSActTakeMoneyTreeDailyRewardReq   -> SCActTakeMoneyTreeDailyRewardResp
 *   CSQeuryJuBaoPenReq                 -> SCQeuryJuBaoPenResp
 *
 * 配置表：act_fortune_tree_tbtreeset / tbtreetype / tbtreereward / tbdailyreward。
 */

const ACTIVITY_TYPE = 80;
const MAX_REWARD_HISTORY = 60;
const TREE_PROGRESS_MAX = 10;

function createMoneyTree(api, C) {
  function setRow(activityId) {
    return C.raw("act_fortune_tree_tbtreeset").find(function (r) {
      return Number(r.activity_id) === Number(activityId);
    }) || null;
  }

  function typeRows(activityId) {
    return C.raw("act_fortune_tree_tbtreetype").filter(function (r) {
      return Number(r.activity_id) === Number(activityId);
    }).sort(function (a, b) { return Number(a.tree_id) - Number(b.tree_id); });
  }

  function typeRow(treeId) {
    return C.raw("act_fortune_tree_tbtreetype").find(function (r) {
      return Number(r.tree_id) === Number(treeId);
    }) || null;
  }

  function rewardRow(boxId) {
    return C.raw("act_fortune_tree_tbtreereward").find(function (r) {
      return Number(r.box_id) === Number(boxId);
    }) || null;
  }

  function dailyRow(activityId, day) {
    const rows = C.raw("act_fortune_tree_tbdailyreward").filter(function (r) {
      return Number(r.activity_id) === Number(activityId);
    });
    const target = Math.max(1, Math.min(7, Number(day) || 1));
    return rows.find(function (r) { return Number(r.day) === target; }) ||
      rows.find(function (r) { return Number(r.day) === 1; }) ||
      rows[0] || null;
  }

  function maxDayOf(activityId) {
    const rows = C.raw("act_fortune_tree_tbdailyreward").filter(function (r) {
      return Number(r.activity_id) === Number(activityId);
    });
    let max = 1;
    rows.forEach(function (r) { max = Math.max(max, Number(r.day) || 1); });
    return Math.max(1, Math.min(7, max));
  }

  function treeProgressCap(set) {
    if (set && Number(set.progress_max) > 0) return Math.max(1, Number(set.progress_max));
    if (set && Array.isArray(set.progress_pool) && set.progress_pool.length) {
      // progress_pool 的第二项为配置的进度上限（若有）；否则回落到客户端进度条 10。
      const num = Number(set.progress_pool[1]);
      if (num > 0) return Math.max(1, Math.min(10, Math.floor(num)));
    }
    return TREE_PROGRESS_MAX;
  }

  function poolThresholds(set) {
    const out = [];
    const base = set ? Number(set.base_pool) || 0 : 0;
    if (base > 0) out.push(base);
    const list = set && Array.isArray(set.progress_pool) ? set.progress_pool : [];
    list.forEach(function (v) {
      const n = Number(v) || 0;
      if (n > 0 && out.indexOf(n) < 0) out.push(n);
    });
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function treeState(s, activityId) {
    const ctx = C.stateOf(s, activityId);
    const st = C.ensureObj(ctx.d, "moneyTree");
    const rows = typeRows(activityId);
    let dirty = false;
    if (!Number(st.cfgId)) {
      st.cfgId = rows.length ? Number(rows[0].tree_id) : 0;
      st.progress = 0;
      st.lastCfgId = 0;
      dirty = true;
    }
    if (!Number.isFinite(Number(st.progress))) st.progress = 0;
    if (!Number.isFinite(Number(st.lastCfgId))) st.lastCfgId = 0;
    if (!Number.isFinite(Number(st.dailyScore))) st.dailyScore = 0;
    if (!Number.isFinite(Number(st.dailyScoreRewardTaken))) st.dailyScoreRewardTaken = 0;
    if (!Number.isFinite(Number(st.drawItemUsedCnt))) st.drawItemUsedCnt = 0;
    if (!Number.isFinite(Number(st.bowlScore))) st.bowlScore = 0;
    if (!Number.isFinite(Number(st.poolProgress))) st.poolProgress = 0;
    if (!Number.isFinite(Number(st.cumulativeDay))) st.cumulativeDay = 1;
    if (!Array.isArray(st.poolClaimed)) st.poolClaimed = [];
    if (!Array.isArray(st.rewardHistory)) st.rewardHistory = [];
    if (!st.rewardHistoryRead || typeof st.rewardHistoryRead !== "object") st.rewardHistoryRead = {};
    if (!st.rewardHistoryUnRead || typeof st.rewardHistoryUnRead !== "object") st.rewardHistoryUnRead = {};
    // 累计参与天数：随日历天递增（day1-7 每日奖励按累计天数生效）。
    const todayKey = C.todayKey();
    if (st.moneyTreeDayKey && st.moneyTreeDayKey !== todayKey) {
      st.cumulativeDay = Math.min(maxDayOf(activityId), (Number(st.cumulativeDay) || 1) + 1);
      dirty = true;
    }
    if (st.moneyTreeDayKey !== todayKey) {
      st.moneyTreeDayKey = todayKey;
      dirty = true;
    }
    if (C.rollDaily(st, ["dailyScore", "dailyScoreRewardTaken"], "dayKey")) dirty = true;
    if (dirty) api.store.save();
    return { ast: ctx.ast, d: ctx.d, st: st, rows: rows, set: setRow(activityId) };
  }

  function info(s, activityId, actType, ast) {
    if (actType !== ACTIVITY_TYPE && actType !== 83) return null;
    const t = treeState(s, activityId);
    const history = (t.st.rewardHistory || []).slice(-MAX_REWARD_HISTORY).map(function (h) {
      return {
        Timestamp: Number(h.time) || 0,
        Items: { ItemId: Number(h.itemId) || 0, ItemNum: Number(h.itemNum) || 0 }
      };
    });
    return {
      MTreeActInfo: {
        MTreeList: [{
          CfgId: Number(t.st.cfgId) || 0,
          Progress: Number(t.st.progress) || 0,
          LastTreeCfgId: Number(t.st.lastCfgId) || 0
        }],
        DailyScore: Number(t.st.dailyScore) || 0,
        DailyScoreRewardTaken: Number(t.st.dailyScoreRewardTaken) || 0,
        RewardHistory: history,
        DrawItemUsedCnt: Number(t.st.drawItemUsedCnt) || 0,
        RewardHistoryRead: C.countMapObj(t.st.rewardHistoryRead),
        RewardHistoryUnRead: C.countMapObj(t.st.rewardHistoryUnRead)
      }
    };
  }

  function scoreOf(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE && actType !== 83) return null;
    const t = treeState(s, activityId);
    return Number(t.st.dailyScore) || 0;
  }

  function grantIdsFor(activityId) {
    const row = setRow(activityId);
    return row && Array.isArray(row.gift_id) ? row.gift_id.map(Number) : [];
  }

  function recordReward(st, items, now) {
    items.forEach(function (it) {
      if (!(it.ItemId > 0) || !(it.ItemNum > 0)) return;
      C.addToCountMap(st.rewardHistoryUnRead, it.ItemId, it.ItemNum);
      st.rewardHistory.push({ time: now, itemId: it.ItemId, itemNum: it.ItemNum });
    });
    if (st.rewardHistory.length > MAX_REWARD_HISTORY) {
      st.rewardHistory = st.rewardHistory.slice(-MAX_REWARD_HISTORY);
    }
  }

  function markHistoryRead(s, activityId) {
    const t = treeState(s, activityId);
    const unread = t.st.rewardHistoryUnRead || {};
    let changed = false;
    Object.keys(unread).forEach(function (k) {
      const n = Number(unread[k]) || 0;
      if (n <= 0) return;
      C.addToCountMap(t.st.rewardHistoryRead, Number(k), n);
      changed = true;
    });
    if (Object.keys(unread).length) {
      t.st.rewardHistoryUnRead = {};
      changed = true;
    }
    if (changed) api.store.save();
  }

  const handlers = {
    CSActMoneyTreeCommitReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = treeState(s, activityId);
      const items = [];
      const juItems = [];
      let hit = false;
      const set = t.set;
      if (set) {
        const costItem = Number(set.cost_item) || 0;
        const costNum = Math.max(1, Number(set.use_times) || 1);
        if (costItem <= 0 || api.consumeItems(s, costItem, costNum)) {
          // 客户端以 Progress / 10 渲染进度条；切树动画仅在下一次提交前保留一次，
          // 后续普通提交把 lastCfgId 对齐当前树，避免重复播放 Upgrade/Downgrade。
          if (Number(t.st.lastCfgId) && Number(t.st.lastCfgId) !== Number(t.st.cfgId)) {
            t.st.lastCfgId = Number(t.st.cfgId);
          }
          const curType = typeRow(t.st.cfgId) || t.rows[0] || null;
          const reqType = Number(body && body.Type) || 0;
          // 请求 Type=1/2 时固定到对应树型的奖励箱；type=2 使用 tree_Fruit 配置。
          let boxType = curType;
          if ((reqType === 1 || reqType === 2)) {
            const matched = t.rows.find(function (r) { return Number(r.type) === reqType; });
            if (matched) boxType = matched;
          }
          const useFruit = boxType && Number(boxType.type) === 2 && Number(boxType.tree_Fruit) > 0;
          const boxId = boxType ? Number(useFruit ? boxType.tree_Fruit : boxType.tree_bloom) : 0;
          const rew = rewardRow(boxId);
          const got = rew ? C.pickFlatPair(rew.reward_id, rew.random) : null;
          const now = Date.now();
          if (got && got.ItemId > 0 && got.ItemNum > 0) {
            C.grantItems(s, [got], items);
            recordReward(t.st, [got], now);
          }
          t.st.progress = (Number(t.st.progress) || 0) + 1;
          t.st.drawItemUsedCnt = (Number(t.st.drawItemUsedCnt) || 0) + costNum;
          t.st.dailyScore = (Number(t.st.dailyScore) || 0) + costNum;
          t.st.bowlScore = (Number(t.st.bowlScore) || 0) + costNum;

          // 聚宝盆进度池：按 reward_increase[0] 累积进度，达到 base_pool / progress_pool
          // 阈值时发放 base_reward 个 pool_reward_item（每个阈值仅一次）。
          const incCfg = Array.isArray(set.reward_increase) ? Number(set.reward_increase[0]) || 1 : 1;
          const poolInc = Math.max(1, costNum) * Math.max(1, incCfg);
          t.st.poolProgress = (Number(t.st.poolProgress) || 0) + poolInc;
          const poolItem = Number(set.pool_reward_item) || 0;
          const baseReward = Math.max(1, Number(set.base_reward) || 0);
          if (poolItem > 0 && baseReward > 0) {
            poolThresholds(set).forEach(function (th) {
              if (t.st.poolProgress >= th && t.st.poolClaimed.indexOf(th) < 0) {
                const poolItems = [{ ItemId: poolItem, ItemNum: baseReward }];
                C.grantItems(s, poolItems, items);
                recordReward(t.st, poolItems, now);
                t.st.poolClaimed.push(th);
              }
            });
          }

          // 聚宝盆保底：积分达到 hard_pity 时必出大奖并清空聚宝盆。
          const hardPity = Number(set.hard_pity) || 0;
          if (hardPity > 0 && t.st.bowlScore >= hardPity) {
            hit = true;
            const big = configPairs(set.big_prize);
            if (big.length) {
              C.grantItems(s, big, juItems);
              recordReward(t.st, big, now);
            }
            t.st.bowlScore = 0;
          }

          // 树形态推进：达到配置的进度上限切换到下一棵树。
          const progressCap = treeProgressCap(set);
          if (t.st.progress >= progressCap) {
            const curId = curType ? Number(curType.tree_id) : 0;
            const idx = t.rows.findIndex(function (r) { return Number(r.tree_id) === curId; });
            const next = t.rows.length > 1 ? t.rows[(idx + 1 + t.rows.length) % t.rows.length] : null;
            t.st.lastCfgId = curId;
            if (next) t.st.cfgId = Number(next.tree_id);
            t.st.progress = 0;
          }
          api.store.save();
        }
      }
      // 先推活动信息（更新客户端 GetTreeData），再回响应触发 ON_COMMIT_TREASURE_BOWL
      // 回调，确保回调内同步读取到切树后的最新 CfgId/LastTreeCfgId/Progress。
      const out = [];
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      out.push({
        name: "SCActMoneyTreeCommitResp",
        obj: { Items: items, IsJuBaoPenHit: hit, JuBaoPenReward: hit ? juItems : [] }
      });
      if (items.length || juItems.length) out.push(api.itemListPush(s));
      return out;
    },

    CSActMoneyTreeCheckRewardHistoryReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      markHistoryRead(s, activityId);
      const out = [{ name: "SCActMoneyTreeCheckRewardHistoryResp", obj: {} }];
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    // 客户端当前实际发送的是通用 CSActCheckRewardHistoryReq，也要把元宝树
    // 未读奖励记录标记为已读，避免红点永远清不掉。
    CSActCheckRewardHistoryReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      if (C.actTypeOf(activityId) === ACTIVITY_TYPE) markHistoryRead(s, activityId);
      const out = [{ name: "SCActCheckRewardHistoryResp", obj: {} }];
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSActTakeMoneyTreeDailyRewardReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = treeState(s, activityId);
      const items = [];
      const day = Math.max(1, Math.min(maxDayOf(activityId), Number(t.st.cumulativeDay) || 1));
      const row = dailyRow(activityId, day);
      if (row) {
        const thresholds = (Array.isArray(row.point_requirement) ? row.point_requirement : [])
          .map(Number).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
        const taken = Number(t.st.dailyScoreRewardTaken) || 0;
        let target = 0;
        for (let i = 0; i < thresholds.length; i++) {
          if (thresholds[i] > taken) { target = thresholds[i]; break; }
        }
        if (!target && thresholds.length) target = thresholds[thresholds.length - 1];
        if (target > 0 && (Number(t.st.dailyScore) || 0) >= target && taken < target) {
          let pairs = null;
          const list = Array.isArray(row.reward_id) ? row.reward_id : [];
          list.forEach(function (entry) {
            if (Array.isArray(entry) && Number(entry[0]) === target) pairs = entry[1];
          });
          if (pairs) {
            C.grantPairs(s, pairs, items);
            t.st.dailyScoreRewardTaken = target;
            api.store.save();
          }
        }
      }
      const out = [{ name: "SCActTakeMoneyTreeDailyRewardResp", obj: { Items: items } }];
      if (items.length) out.push(api.itemListPush(s));
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSQeuryJuBaoPenReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = treeState(s, activityId);
      return [{
        name: "SCQeuryJuBaoPenResp",
        obj: { Points: Number(t.st.bowlScore) || 0 }
      }];
    }
  };

  function configPairs(pairs) {
    return api.config.pairsToItems(pairs || []);
  }

  return {
    handlers: handlers,
    info: info,
    scoreOf: scoreOf,
    grantIdsFor: grantIdsFor,
    responseNames: {
      CSActMoneyTreeCheckRewardHistoryReq: "SCActMoneyTreeCheckRewardHistoryResp",
      CSActCheckRewardHistoryReq: "SCActCheckRewardHistoryResp",
      CSQeuryJuBaoPenReq: "SCQeuryJuBaoPenResp"
    }
  };
}

module.exports = createMoneyTree;
