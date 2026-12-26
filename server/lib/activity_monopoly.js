"use strict";
/*
 * 大富翁（限时活动 act_type=63，配置 monopoly_tbactmonopoly /
 * monopoly_tbmonopolyreward / monopoly_tbmonopolyrandomevent）。
 *
 * 协议：
 *   CSActivityMonopolyRollDiceReq -> SCActivityMonopolyRollDiceResp
 *
 * 26 格环形棋盘：每次掷骰按点数前进，落在不同格子类型上获得对应奖励
 * （type1 地产：按格子等级发奖并累计格子经验；type2 抽奖格；type3 随机事件格；
 * type4 福签格；越过起点触发 end_reward）。TotalMoved 用于进度档位奖励。
 *
 * 随机事件（monopoly_tbmonopolyrandomevent）：
 *   type 1 / 2：前进 / 后退 parameter 格（追加一条 IsRandomEvent=true 的移动日志，
 *               落到新格继续按格子类型结算，递归层数受 MAX_EVENT_CHAIN 限制）；
 *   type 3 / 4 / 5：直接发放 reward 道具 × parameter 个。
 */

const ACTIVITY_TYPE = 63;
const TILE_COUNT = 26;
const MAX_EVENT_CHAIN = 6;

function createMonopoly(api, C) {
  function monopolyRow(activityId) {
    return C.raw("monopoly_tbactmonopoly").find(function (r) {
      return Number(r.id) === Number(activityId);
    }) || null;
  }

  function tileRows(activityId, order) {
    return C.raw("monopoly_tbmonopolyreward").filter(function (r) {
      return Array.isArray(r.act_id2) && r.act_id2.map(Number).indexOf(Number(activityId)) >= 0 &&
        Number(r.order) === Number(order);
    }).sort(function (a, b) {
      return Number(a.exp) - Number(b.exp) || Number(a.level) - Number(b.level);
    });
  }

  function eventRow(eventId) {
    return C.raw("monopoly_tbmonopolyrandomevent").find(function (r) {
      return Number(r.id) === Number(eventId);
    }) || null;
  }

  function monopolyState(s, activityId) {
    const ctx = C.stateOf(s, activityId);
    const st = C.ensureObj(ctx.d, "monopoly");
    if (!st.blockExp || typeof st.blockExp !== "object") st.blockExp = {};
    if (!st.recentReward || typeof st.recentReward !== "object") st.recentReward = {};
    if (!st.historyReward || typeof st.historyReward !== "object") st.historyReward = {};
    if (!Number.isFinite(Number(st.randomRewardIndex))) st.randomRewardIndex = 0;
    if (!Number.isFinite(Number(st.totalMoved))) st.totalMoved = 0;
    if (!Number.isFinite(Number(st.totalDiceCount))) st.totalDiceCount = 0;
    if (!Number.isFinite(Number(st.currentPos)) || Number(st.currentPos) < 1) st.currentPos = 1;
    if (Number(st.currentPos) > TILE_COUNT) st.currentPos = ((Number(st.currentPos) - 1) % TILE_COUNT) + 1;
    return { ast: ctx.ast, d: ctx.d, st: st, row: monopolyRow(activityId) };
  }

  function mapToItems(map) {
    return Object.keys(map || {}).map(function (k) {
      return { ItemId: Number(k) || 0, ItemNum: Number(map[k]) || 0 };
    }).filter(function (it) { return it.ItemId > 0 && it.ItemNum > 0; });
  }

  function blockExpArray(st) {
    const arr = [];
    for (let i = 0; i <= TILE_COUNT; i++) arr.push(Number(st.blockExp[String(i)]) || 0);
    return arr;
  }

  function info(s, activityId, actType, ast) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = monopolyState(s, activityId);
    return {
      MonopolyInfo: {
        BlockExp: blockExpArray(t.st),
        RecentReward: mapToItems(t.st.recentReward),
        HistoryReward: mapToItems(t.st.historyReward),
        RandomRewardIndex: Number(t.st.randomRewardIndex) || 0,
        TotalMoved: Number(t.st.totalMoved) || 0,
        TotalDiceCount: Number(t.st.totalDiceCount) || 0,
        CurrentPos: Number(t.st.currentPos) || 1
      }
    };
  }

  function scoreOf(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = monopolyState(s, activityId);
    return Number(t.st.totalMoved) || 0;
  }

  function reward(s, activityId, actType, rewardId, ast, grantAndMark) {
    if (actType !== ACTIVITY_TYPE) return false;
    const t = monopolyState(s, activityId);
    const score = Number(t.st.totalMoved) || 0;
    C.triples(C.paramsOf(activityId)).forEach(function (tr) {
      if (tr.threshold <= 0 || tr.itemId <= 0 || tr.itemNum <= 0) return;
      if (rewardId > 0 && tr.threshold !== rewardId) return;
      if (score < tr.threshold) return;
      if (t.ast.rewarded.indexOf(tr.threshold) >= 0) return;
      grantAndMark(tr.threshold, [tr.itemId, tr.itemNum]);
    });
    return true;
  }

  function grantIdsFor(activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return [];
    const row = monopolyRow(activityId);
    return row && Array.isArray(row.gift) ? row.gift.map(Number) : [];
  }

  function tileRowForExp(rows, exp) {
    if (!rows.length) return null;
    let hit = null;
    rows.forEach(function (r) {
      if (Number(r.exp) <= exp) hit = r;
    });
    return hit || rows[0];
  }

  function collectMap(st, list) {
    list.forEach(function (it) {
      if (!(it.ItemId > 0) || !(it.ItemNum > 0)) return;
      st.recentReward[it.ItemId] = (Number(st.recentReward[it.ItemId]) || 0) + it.ItemNum;
      st.historyReward[it.ItemId] = (Number(st.historyReward[it.ItemId]) || 0) + it.ItemNum;
    });
  }

  // 发放 pairs 并把本次新获得的道具作为独立快照返回（不复用共享 allItems 引用，
  // 避免多连掷骰时各日志 Reward.Items 互相串入后续奖励）。
  function grantNewPairs(s, pairs, allItems) {
    const before = allItems.length;
    C.grantPairs(s, pairs || [], allItems);
    return allItems.slice(before);
  }

  function passingGoEntry(items) {
    return {
      RewardPos: 1,
      RewardPosOriginExp: 0,
      RewardPosExp: 0,
      Items: items,
      RandomRewardIndex: 0,
      LotteyNumber: 0,
      RandomEvent: 0,
      PassingGo: true,
      Lottery: false
    };
  }

  // 结算落在 pos 格的全部效果（不顺带处理普通掷骰的 FromPos 过起点；事件移动
  // 自身过起点在移动日志的 Rewards 中追加 PassingGo 条目）。
  // 返回 { rewards, extraLogs, finalPos, isRandomEvent }。
  function settleTile(s, st, activityId, rowObj, pos, allItems, depth) {
    const result = { rewards: [], extraLogs: [], finalPos: pos, isRandomEvent: false };
    const rows = tileRows(activityId, pos);
    const expBefore = Number(st.blockExp[String(pos)]) || 0;
    const base = rows.length ? tileRowForExp(rows, expBefore) : null;
    if (!base) return result;
    const tileType = Number(base.type) || 0;

    if (tileType === 1) {
      const granted = grantNewPairs(s, base.reward || [], allItems);
      const expAfter = expBefore + 1;
      st.blockExp[String(pos)] = expAfter;
      result.rewards.push({
        RewardPos: pos,
        RewardPosOriginExp: expBefore,
        RewardPosExp: expAfter,
        Items: granted,
        RandomRewardIndex: 0,
        LotteyNumber: 0,
        RandomEvent: 0,
        PassingGo: false,
        Lottery: false
      });
      return result;
    }

    if (tileType === 2) {
      const points = Array.isArray(base.point) ? base.point.map(Number) : [];
      const weights = Array.isArray(base.random_1) ? base.random_1.map(Number) : [];
      const pairCount = Math.floor(points.length / 2);
      const idx = pairCount > 0 ? C.weightedIndex(weights, pairCount) : -1;
      const granted = [];
      if (idx >= 0) {
        const it = { ItemId: Number(points[idx * 2]) || 0, ItemNum: Number(points[idx * 2 + 1]) || 0 };
        if (it.ItemId > 0 && it.ItemNum > 0) {
          api.addItem(s, it.ItemId, it.ItemNum);
          granted.push(it);
          allItems.push(it);
        }
        st.randomRewardIndex = idx + 1;
      }
      result.rewards.push({
        RewardPos: pos,
        RewardPosOriginExp: expBefore,
        RewardPosExp: expBefore,
        Items: granted,
        RandomRewardIndex: idx + 1,
        LotteyNumber: idx + 1,
        RandomEvent: 0,
        PassingGo: false,
        Lottery: true
      });
      return result;
    }

    if (tileType === 3) {
      const events = Array.isArray(base.event) ? base.event.map(Number) : [];
      const weights = Array.isArray(base.random_2) ? base.random_2.map(Number) : [];
      const idx = events.length > 0 ? C.weightedIndex(weights, events.length) : -1;
      const eventId = idx >= 0 ? Number(events[idx]) || 0 : 0;
      result.isRandomEvent = true;
      const ev = eventId > 0 ? eventRow(eventId) : null;
      const evType = ev ? Number(ev.type) || 0 : 0;
      const evParam = ev ? Number(ev.parameter) || 0 : 0;
      const evReward = ev ? Number(ev.reward) || 0 : 0;

      if (evType === 1 || evType === 2) {
        const step = Math.max(0, evParam);
        let finalPos = pos;
        if (step > 0 && depth < MAX_EVENT_CHAIN) {
          const from2 = pos;
          let to2 = pos;
          let pass2 = false;
          let dice2 = 0;
          if (evType === 1) {
            const raw2 = (from2 - 1) + step;
            pass2 = raw2 >= TILE_COUNT;
            to2 = (raw2 % TILE_COUNT) + 1;
            dice2 = step;
            st.totalMoved = (Number(st.totalMoved) || 0) + step;
          } else {
            const raw2 = (from2 - 1) - step;
            to2 = ((raw2 % TILE_COUNT) + TILE_COUNT) % TILE_COUNT + 1;
            dice2 = -step;
          }
          const totalAfterMove = Number(st.totalMoved) || 0;
          // 先记录移动项事件本身（无道具），随后追加移动日志与递归落点结算。
          result.rewards.push({
            RewardPos: pos,
            RewardPosOriginExp: expBefore,
            RewardPosExp: expBefore,
            Items: [],
            RandomRewardIndex: 0,
            LotteyNumber: 0,
            RandomEvent: eventId,
            PassingGo: false,
            Lottery: false
          });
          const sub = settleTile(s, st, activityId, rowObj, to2, allItems, depth + 1);
          const moveRewards = sub.rewards.slice();
          if (pass2 && rowObj) {
            const endItems = grantNewPairs(s, rowObj.end_reward || [], allItems);
            moveRewards.push(passingGoEntry(endItems));
          }
          const moveLog = {
            DicePoint: dice2,
            Rewards: moveRewards,
            TotalMoved: totalAfterMove,
            FinalPos: to2,
            FromPos: from2,
            IsRandomEvent: true
          };
          result.extraLogs = [moveLog].concat(sub.extraLogs);
          finalPos = sub.finalPos;
        } else {
          result.rewards.push({
            RewardPos: pos,
            RewardPosOriginExp: expBefore,
            RewardPosExp: expBefore,
            Items: [],
            RandomRewardIndex: 0,
            LotteyNumber: 0,
            RandomEvent: eventId,
            PassingGo: false,
            Lottery: false
          });
        }
        result.finalPos = finalPos;
        return result;
      }

      // type 3/4/5：reward 为道具 id，parameter 为数量（直接发奖，不走 reward_tbnewreward）。
      const granted = [];
      if (evReward > 0 && evParam > 0) {
        api.addItem(s, evReward, evParam);
        const it = { ItemId: evReward, ItemNum: evParam };
        granted.push(it);
        allItems.push(it);
      }
      result.rewards.push({
        RewardPos: pos,
        RewardPosOriginExp: expBefore,
        RewardPosExp: expBefore,
        Items: granted,
        RandomRewardIndex: 0,
        LotteyNumber: 0,
        RandomEvent: eventId,
        PassingGo: false,
        Lottery: false
      });
      return result;
    }

    if (tileType === 4) {
      const granted = grantNewPairs(s, base.reward || [], allItems);
      if (granted.length) {
        result.rewards.push({
          RewardPos: pos,
          RewardPosOriginExp: expBefore,
          RewardPosExp: expBefore,
          Items: granted,
          RandomRewardIndex: 0,
          LotteyNumber: 0,
          RandomEvent: 0,
          PassingGo: false,
          Lottery: false
        });
      }
      return result;
    }

    return result;
  }

  const handlers = {
    CSActivityMonopolyRollDiceReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = monopolyState(s, activityId);
      const row = t.row;
      const logs = [];
      const allItems = [];
      let ok = !!row;
      if (ok) {
        const multiBase = Math.max(1, Number(row.num) || 5);
        const maxCount = multiBase * 10;
        const fixed = Math.max(0, Math.min(6, Number(body && body.DicePoint) || 0));
        const rollCount = fixed > 0
          ? 1
          : Math.max(1, Math.min(maxCount, Number(body && body.RollCount) || 1));
        const costItem = Number(fixed > 0 ? row.cost2 : row.cost1) || 0;
        ok = costItem > 0 && api.consumeItems(s, costItem, rollCount);
        if (ok) {
          for (let i = 0; i < rollCount; i++) {
            const itemsBeforeRoll = allItems.length;
            const fromPos = Number(t.st.currentPos) || 1;
            const dice = fixed > 0 ? fixed : 1 + Math.floor(Math.random() * 6);
            const raw = (fromPos - 1) + dice;
            const passingGo = raw >= TILE_COUNT;
            const toPos = (raw % TILE_COUNT) + 1;
            t.st.totalMoved = (Number(t.st.totalMoved) || 0) + dice;
            t.st.totalDiceCount = (Number(t.st.totalDiceCount) || 0) + 1;
            const totalAfterDice = Number(t.st.totalMoved) || 0;
            const landed = settleTile(s, t.st, activityId, row, toPos, allItems, 0);
            const rewards = landed.rewards.slice();
            if (passingGo) {
              const endItems = grantNewPairs(s, row.end_reward || [], allItems);
              rewards.push(passingGoEntry(endItems));
            }
            const logObj = {
              DicePoint: dice,
              Rewards: rewards,
              TotalMoved: totalAfterDice,
              FinalPos: toPos,
              FromPos: fromPos,
              IsRandomEvent: !!landed.isRandomEvent
            };
            logs.push(logObj);
            (landed.extraLogs || []).forEach(function (extra) { logs.push(extra); });
            t.st.currentPos = landed.finalPos;
            collectMap(t.st, allItems.slice(itemsBeforeRoll));
          }
          api.store.save();
        }
      }
      const out = [{
        name: "SCActivityMonopolyRollDiceResp",
        obj: { Logs: logs, ActivityId: activityId }
      }];
      if (allItems.length) out.push(api.itemListPush(s));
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
      CSActivityMonopolyRollDiceReq: "SCActivityMonopolyRollDiceResp"
    }
  };
}

module.exports = createMonopoly;
