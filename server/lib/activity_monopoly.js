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
 * 越过起点触发 end_reward）。TotalMoved 用于进度档位奖励。
 */

const ACTIVITY_TYPE = 63;
const TILE_COUNT = 26;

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
        const maxCount = Math.max(1, Math.min(10, Number(row.num) || 5));
        const rollCount = Math.max(1, Math.min(maxCount, Number(body && body.RollCount) || 1));
        const fixed = Math.max(0, Math.min(6, Number(body && body.DicePoint) || 0));
        const costItem = Number(fixed > 0 ? row.cost2 : row.cost1) || 0;
        ok = costItem > 0 && api.consumeItems(s, costItem, rollCount);
        if (ok) {
          for (let i = 0; i < rollCount; i++) {
            const fromPos = Number(t.st.currentPos) || 1;
            const dice = fixed > 0 ? fixed : 1 + Math.floor(Math.random() * 6);
            const raw = (fromPos - 1) + dice;
            const passingGo = raw >= TILE_COUNT;
            const toPos = (raw % TILE_COUNT) + 1;
            const rewards = [];
            const rows = tileRows(activityId, toPos);
            const expBefore = Number(t.st.blockExp[String(toPos)]) || 0;
            let expAfter = expBefore;
            let isRandomEvent = false;
            const base = rows.length ? tileRowForExp(rows, expBefore) : null;
            const tileType = base ? Number(base.type) || 0 : -1;
            if (base && tileType === 1) {
              const granted = C.grantPairs(s, base.reward || [], allItems);
              expAfter = expBefore + 1;
              t.st.blockExp[String(toPos)] = expAfter;
              rewards.push({
                RewardPos: toPos,
                RewardPosOriginExp: expBefore,
                RewardPosExp: expAfter,
                Items: granted,
                RandomRewardIndex: 0,
                LotteyNumber: 0,
                RandomEvent: 0,
                PassingGo: false,
                Lottery: false
              });
            } else if (base && tileType === 2) {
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
                t.st.randomRewardIndex = idx + 1;
              }
              rewards.push({
                RewardPos: toPos,
                RewardPosOriginExp: expBefore,
                RewardPosExp: expAfter,
                Items: granted,
                RandomRewardIndex: idx + 1,
                LotteyNumber: idx + 1,
                RandomEvent: 0,
                PassingGo: false,
                Lottery: true
              });
            } else if (base && tileType === 3) {
              const events = Array.isArray(base.event) ? base.event.map(Number) : [];
              const weights = Array.isArray(base.random_2) ? base.random_2.map(Number) : [];
              const idx = events.length > 0 ? C.weightedIndex(weights, events.length) : -1;
              const eventId = idx >= 0 ? Number(events[idx]) || 0 : 0;
              isRandomEvent = true;
              const granted = [];
              const ev = eventId > 0 ? eventRow(eventId) : null;
              const rewId = Number(ev && ev.reward) || 0;
              if (rewId > 0) {
                const items = api.config.rewardItems(rewId);
                items.forEach(function (it) {
                  api.addItem(s, it.ItemId, it.ItemNum);
                  granted.push(it);
                  allItems.push(it);
                });
              }
              rewards.push({
                RewardPos: toPos,
                RewardPosOriginExp: expBefore,
                RewardPosExp: expBefore,
                Items: granted,
                RandomRewardIndex: 0,
                LotteyNumber: 0,
                RandomEvent: eventId,
                PassingGo: false,
                Lottery: false
              });
            } else if (base && tileType === 4) {
              const granted = C.grantPairs(s, base.reward || [], allItems);
              if (granted.length) {
                rewards.push({
                  RewardPos: toPos,
                  RewardPosOriginExp: expBefore,
                  RewardPosExp: expAfter,
                  Items: granted,
                  RandomRewardIndex: 0,
                  LotteyNumber: 0,
                  RandomEvent: 0,
                  PassingGo: false,
                  Lottery: false
                });
              }
            }
            if (passingGo) {
              const endItems = C.grantPairs(s, row.end_reward || [], allItems);
              rewards.push({
                RewardPos: 1,
                RewardPosOriginExp: 0,
                RewardPosExp: 0,
                Items: endItems,
                RandomRewardIndex: 0,
                LotteyNumber: 0,
                RandomEvent: 0,
                PassingGo: true,
                Lottery: false
              });
            }
            collectMap(t.st, rewards.reduce(function (acc, rw) { return acc.concat(rw.Items || []); }, []));
            t.st.currentPos = toPos;
            t.st.totalMoved = (Number(t.st.totalMoved) || 0) + dice;
            t.st.totalDiceCount = (Number(t.st.totalDiceCount) || 0) + 1;
            logs.push({
              DicePoint: dice,
              Rewards: rewards,
              TotalMoved: Number(t.st.totalMoved) || 0,
              FinalPos: toPos,
              FromPos: fromPos,
              IsRandomEvent: isRandomEvent
            });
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
