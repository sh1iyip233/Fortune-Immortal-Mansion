"use strict";
/*
 * 炸弹寻宝（限时活动 act_type=100，配置 act_bomb_tbactbomb / tbactbombboxshow）。
 *
 * 协议：
 *   CSActBombBlockV2Req        -> SCActBombBlockV2Resp
 *   CSActBombCombineChestReq   -> SCActBombCombineChestResp
 *
 * 6x6 棋盘每次点击消耗 cost_item，按 tbactbombboxshow 权重揭晓格子奖励；
 * 揭到 bomb_item 会连锁引爆相邻格子；36 格全部揭晓后 FinishedCount + 1。
 */

const ACTIVITY_TYPE = 100;
const TILE_COUNT = 36;
const MERGE_RATIO = 3;

function createBomb(api, C) {
  function bombRow(activityId) {
    return C.raw("act_bomb_tbactbomb").find(function (r) {
      return Number(r.activity_id) === Number(activityId);
    }) || null;
  }

  function showRows(activityId) {
    return C.raw("act_bomb_tbactbombboxshow").filter(function (r) {
      return Number(r.activity_id) === Number(activityId);
    });
  }

  function combineMap(row) {
    const map = {};
    const list = row && Array.isArray(row.treasure_combine) ? row.treasure_combine : [];
    list.forEach(function (entry) {
      const nums = String(entry || "").split(";").map(Number).filter(function (n) { return Number.isFinite(n); });
      if (nums.length < 3) return;
      const out = [];
      for (let i = 1; i + 1 < nums.length; i += 2) out.push({ ItemId: nums[i], Weight: nums[i + 1] });
      if (out.length) map[nums[0]] = out;
    });
    return map;
  }

  function treasureIds(activityId) {
    const row = C.rowOf(activityId);
    if (row && Array.isArray(row.parameter2) && row.parameter2.length) {
      return row.parameter2.map(Number).filter(function (n) { return n > 0; });
    }
    const constRows = C.raw("constant_tbconstant");
    const constRow = (Array.isArray(constRows) ? constRows[0] : constRows) || {};
    return Array.isArray(constRow.bomb_treasure_id_list) ? constRow.bomb_treasure_id_list.map(Number) : [];
  }

  function bombState(s, activityId) {
    const ctx = C.stateOf(s, activityId);
    const st = C.ensureObj(ctx.d, "bomb");
    if (!Array.isArray(st.board)) st.board = [];
    st.board = st.board.filter(function (b) {
      return b && Number(b.Pos) >= 1 && Number(b.Pos) <= TILE_COUNT && b.Item;
    }).map(function (b) {
      return {
        Pos: Number(b.Pos) || 0,
        Item: { ItemId: Number(b.Item.ItemId) || 0, ItemNum: Number(b.Item.ItemNum) || 0 },
        IsBigReward: !!b.IsBigReward
      };
    });
    // 一整盘 36 格结果由处理器结算后再清盘；查询/推送不得丢弃未结算棋盘。
    if (!Number.isFinite(Number(st.consumed))) st.consumed = 0;
    if (!Number.isFinite(Number(st.finishedCount))) st.finishedCount = 0;
    if (!Number.isFinite(Number(st.score))) st.score = 0;
    return { ast: ctx.ast, d: ctx.d, st: st, row: bombRow(activityId), shows: showRows(activityId) };
  }

  function info(s, activityId, actType, ast) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = bombState(s, activityId);
    return {
      BombInfo: {
        BlockItems: t.st.board.map(function (b) {
          return {
            Pos: b.Pos,
            Item: { ItemId: b.Item.ItemId, ItemNum: b.Item.ItemNum },
            IsBigReward: !!b.IsBigReward
          };
        }),
        ConsumedItemCount: Number(t.st.consumed) || 0,
        FinishedCount: Number(t.st.finishedCount) || 0
      }
    };
  }

  function scoreOf(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = bombState(s, activityId);
    return Number(t.st.score) || 0;
  }

  function reward(s, activityId, actType, rewardId, ast, grantAndMark) {
    if (actType !== ACTIVITY_TYPE) return false;
    const t = bombState(s, activityId);
    const row = t.row;
    if (!row) return true;
    const score = Number(t.st.score) || 0;
    C.triples(row.score_award_group).forEach(function (tr) {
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
    const row = C.rowOf(activityId);
    return row && Array.isArray(row.parameter) ? row.parameter.map(Number).filter(function (n) { return n > 0; }) : [];
  }

  function treasureGroup(activityId, row) {
    const list = row && Array.isArray(row.treasure_group) ? row.treasure_group : [];
    const out = [];
    for (let i = 0; i + 1 < list.length; i += 2) {
      const id = Number(list[i]) || 0;
      const w = Number(list[i + 1]) || 0;
      if (id > 0 && w > 0) out.push({ ItemId: id, Weight: w });
    }
    return out;
  }

  function rollShow(shows, group) {
    const picked = C.pairsWeightedPick(shows, function (r) { return Number(r.reward_random) || 0; });
    if (!picked) return null;
    const rew = Array.isArray(picked.reward_id) ? picked.reward_id : [];
    let itemId = Number(rew[0]) || 0;
    let itemNum = Number(rew[1]) || 0;
    if (itemId <= 0 || itemNum <= 0) return null;
    // 命中宝藏时按 act_bomb_tbactbomb.treasure_group 权重决定具体宝藏。
    if (Array.isArray(group) && group.length && group.some(function (g) { return g.ItemId === itemId; })) {
      const idx = C.weightedIndex(group.map(function (g) { return g.Weight; }), group.length);
      const hit = group[idx >= 0 ? idx : 0];
      if (hit) {
        itemId = hit.ItemId;
        const src = shows.find(function (r) {
          return Array.isArray(r.reward_id) && Number(r.reward_id[0]) === itemId;
        });
        itemNum = src && Number(src.reward_id[1]) > 0 ? Number(src.reward_id[1]) : 1;
      }
    }
    return { ItemId: itemId, ItemNum: itemNum };
  }

  function mergeRewards(list) {
    const map = {};
    list.forEach(function (it) {
      if (!(it.ItemId > 0) || !(it.ItemNum > 0)) return;
      map[it.ItemId] = (map[it.ItemId] || 0) + it.ItemNum;
    });
    return Object.keys(map).map(function (k) { return { ItemId: Number(k), ItemNum: map[k] }; });
  }

  const handlers = {
    CSActBombBlockV2Req: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const quick = !!(body && body.Quick);
      const t = bombState(s, activityId);
      const items = [];
      const rounds = [];
      let isEnd = false;
      let finalBoard = null;
      const out = [];
      if (t.row && t.shows.length) {
        // 上一轮 36 格已揭开：本次请求自动开新盘并补计完成次数。
        if (t.st.board.length >= TILE_COUNT) {
          t.st.finishedCount = (Number(t.st.finishedCount) || 0) + 1;
          t.st.board = [];
        }
        const revealed = {};
        t.st.board.forEach(function (b) { revealed[Number(b.Pos)] = true; });
        let pos = Number(body && body.Pos) || 0;
        if (quick && (pos <= 0 || pos > TILE_COUNT || revealed[pos])) {
          for (let p = 1; p <= TILE_COUNT; p++) { if (!revealed[p]) { pos = p; break; } }
        }
        if (pos >= 1 && pos <= TILE_COUNT && !revealed[pos]) {
          const cost = Array.isArray(t.row.cost_item) ? t.row.cost_item.map(Number) : [];
          const costItem = Number(cost[0]) || 0;
          const costNum = Math.max(1, Number(cost[1]) || 1);
          if (costItem <= 0 || api.consumeItems(s, costItem, costNum)) {
            const bombItemId = Number(t.row.bomb_item) || 0;
            const treasures = treasureIds(activityId);
            const tGroup = treasureGroup(activityId, t.row);
            const revealOne = function (p) {
              const item = rollShow(t.shows, tGroup) || { ItemId: 0, ItemNum: 0 };
              const tile = {
                Pos: p,
                Item: item,
                IsBigReward: item.ItemId > 0 && treasures.indexOf(item.ItemId) >= 0
              };
              t.st.board.push(tile);
              revealed[p] = true;
              if (item.ItemId > 0 && item.ItemNum > 0) {
                api.addItem(s, item.ItemId, item.ItemNum);
                items.push({ ItemId: item.ItemId, ItemNum: item.ItemNum });
              }
              t.st.score = (Number(t.st.score) || 0) + 1;
              return { Pos: p, Item: { ItemId: item.ItemId, ItemNum: item.ItemNum } };
            };
            let grid = revealOne(pos);
            rounds.push({ Grids: [grid] });
            // 命中炸弹时连锁引爆：揭开下一格，若仍是炸弹继续连锁。
            let chainGuard = 0;
            while (grid.Item.ItemId === bombItemId && chainGuard++ < TILE_COUNT) {
              let next = 0;
              for (let p = 1; p <= TILE_COUNT; p++) { if (!revealed[p]) { next = p; break; } }
              if (!next) break;
              grid = revealOne(next);
              rounds.push({ Grids: [grid] });
            }
            t.st.consumed = (Number(t.st.consumed) || 0) + costNum;
            if (t.st.board.length >= TILE_COUNT) {
              // 保留本轮完整棋盘用于本次响应（客户端据此结算总奖励），
              // 落档与活动信息推送改为空盘，客户端下一次点击可开启新盘。
              finalBoard = t.st.board.slice();
              t.st.finishedCount = (Number(t.st.finishedCount) || 0) + 1;
              t.st.board = [];
              isEnd = true;
            }
            api.store.save();
          }
        }
        const cur = bombState(s, activityId);
        const respBoard = isEnd && finalBoard ? finalBoard : cur.st.board;
        out.push({
          name: "SCActBombBlockV2Resp",
          obj: {
            ActivityId: activityId,
            RoundResult: rounds,
            BombInfo: {
              BlockItems: respBoard.map(function (b) {
                return { Pos: b.Pos, Item: { ItemId: b.Item.ItemId, ItemNum: b.Item.ItemNum }, IsBigReward: !!b.IsBigReward };
              }),
              ConsumedItemCount: Number(cur.st.consumed) || 0,
              FinishedCount: Number(cur.st.finishedCount) || 0
            },
            Quick: quick,
            IsEnd: isEnd
          }
        });
        if (items.length) out.push(api.itemListPush(s));
        const push = api.activityInfoPush(s, activityId);
        if (push) out.push(push);
        return out;
      }
      // 无配置时仍返回结构完整的空响应，避免客户端回调挂死。
      out.push({
        name: "SCActBombBlockV2Resp",
        obj: {
          ActivityId: activityId,
          RoundResult: [],
          BombInfo: { BlockItems: [], ConsumedItemCount: 0, FinishedCount: 0 },
          Quick: quick,
          IsEnd: false
        }
      });
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSActBombCombineChestReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const itemId = Number(body && body.ItemId) || 0;
      const inputCount = Math.max(0, Number(body && body.ItemCount) || 0);
      // 客户端 ItemCount 为投入的宝箱总数（已按 3 的倍数发起）；每 3 个低级宝箱合成 1 个高级宝箱。
      const merges = Math.floor(inputCount / MERGE_RATIO);
      const t = bombState(s, activityId);
      const got = [];
      const map = combineMap(t.row);
      const outputs = map[itemId];
      let consumed = false;
      if (t.row && outputs && outputs.length && merges > 0 && api.consumeItems(s, itemId, merges * MERGE_RATIO)) {
        consumed = true;
        for (let i = 0; i < merges; i++) {
          const idx = C.weightedIndex(outputs.map(function (o) { return o.Weight; }), outputs.length);
          const pick = outputs[idx >= 0 ? idx : 0];
          if (!pick || pick.ItemId <= 0) continue;
          api.addItem(s, pick.ItemId, 1);
          got.push({ ItemId: pick.ItemId, ItemNum: 1 });
        }
      }
      if (consumed) api.store.save();
      const out = [{
        name: "SCActBombCombineChestResp",
        obj: { ActivityId: activityId, Items: mergeRewards(got) }
      }];
      if (got.length) out.push(api.itemListPush(s));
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
      CSActBombBlockV2Req: "SCActBombBlockV2Resp",
      CSActBombCombineChestReq: "SCActBombCombineChestResp"
    }
  };
}

module.exports = createBomb;
