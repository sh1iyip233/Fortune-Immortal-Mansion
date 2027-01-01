"use strict";
/*
 * 赐福 / 福袋（限时活动 act_type=90，配置 act_ancestor_tbancestor）。
 *
 * 协议：
 *   CSActivityCiFuLotteryReq          -> SCActivityCiFuLotteryResp
 *   CSActivityCifuBuyCifuReq          -> SCActivityCifuBuyCifuResp
 *   CSActivityCifuBuyFuDaiReq         -> SCActivityCiFuBuyFuDaiResp
 *   CSActivityCiFuCancelCiFuReq       -> SCActivityCifuCancelCiFuResp
 *   CSActivityCiFuCancelFuDaiReq      -> SCActivityCiFuCancelFuDaiResp
 *
 * 玩法：消耗抽奖道具抽取赐福，抽到的赐福进入 4 个赐福槽（CiFuConfigIds），
 * 可再次花费赐福币购买槽内赐福奖励或取消；抽奖同时按概率掉落福袋
 * （FuDaiConfigId），可购买/取消。抽奖累计 CiFuScore 用于进度档位奖励。
 */

const ACTIVITY_TYPE = 90;
const SLOT_COUNT = 4;
const rawConfig = require("./config");

function rankRowsFromConfig(activityId) {
  const ancestors = rawConfig.rawTable("act_ancestor_tbancestor") || [];
  const row = ancestors.find(function (r) { return Number(r && r.id) === Number(activityId); });
  if (!row) return [];
  const rankId = Number(row.rank_id) || 0;
  if (!(rankId > 0)) return [];
  const rows = rawConfig.rawTable("act_ancestor_tbancestorrank") || [];
  return rows.filter(function (r) { return Number(r && r.rank_id) === rankId; })
    .sort(function (a, b) {
      const ai = Array.isArray(a.interval) ? Number(a.interval[0]) || 0 : 0;
      const bi = Array.isArray(b.interval) ? Number(b.interval[0]) || 0 : 0;
      return ai - bi;
    });
}

function createCiFu(api, C) {
  function ancestorRow(activityId) {
    return C.raw("act_ancestor_tbancestor").find(function (r) {
      return Number(r.id) === Number(activityId);
    }) || null;
  }

  function boxById(boxConfigId) {
    return C.raw("act_ancestor_tbancestorbox").find(function (r) {
      return Number(r.id) === Number(boxConfigId);
    }) || null;
  }

  function boxesByBoxId(boxId) {
    return C.raw("act_ancestor_tbancestorbox").filter(function (r) {
      return Number(r.box_id) === Number(boxId);
    });
  }

  function luckyById(id) {
    return C.raw("act_ancestor_tbancestorluckydraw").find(function (r) {
      return Number(r.luckydraw_id) === Number(id);
    }) || null;
  }

  // 排行表基础查询：按活动配置的 rank_id 返回区间与名次奖励。
  function rankRows(activityId) {
    return rankRowsFromConfig(activityId);
  }

  function ciFuState(s, activityId) {
    const ctx = C.stateOf(s, activityId);
    const st = C.ensureObj(ctx.d, "ciFu");
    if (!Array.isArray(st.ciFuConfigIds)) st.ciFuConfigIds = [];
    while (st.ciFuConfigIds.length < SLOT_COUNT) st.ciFuConfigIds.push(0);
    if (st.ciFuConfigIds.length > SLOT_COUNT) st.ciFuConfigIds.length = SLOT_COUNT;
    st.ciFuConfigIds = st.ciFuConfigIds.map(function (v) { return Number(v) || 0; });
    if (!Number.isFinite(Number(st.usedFree))) st.usedFree = 0;
    if (!Number.isFinite(Number(st.lotteryCount))) st.lotteryCount = 0;
    if (!Number.isFinite(Number(st.fuDaiConfigId))) st.fuDaiConfigId = 0;
    if (!Number.isFinite(Number(st.score))) st.score = 0;
    if (!Number.isFinite(Number(st.dayDrawCount))) st.dayDrawCount = 0;
    C.rollDaily(st, ["usedFree", "dayDrawCount"], "dayKey");
    return { ast: ctx.ast, d: ctx.d, st: st, row: ancestorRow(activityId) };
  }

  function info(s, activityId, actType, ast) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = ciFuState(s, activityId);
    const row = t.row;
    const freeTotal = row ? (Number(row.free_draw_day) || 0) : 0;
    const used = Number(t.st.usedFree) || 0;
    return {
      CiFuInfo: {
        FreeCount: Math.max(0, freeTotal - used),
        UsedFreeCount: used,
        LotteryCount: Number(t.st.lotteryCount) || 0,
        CiFuConfigIds: t.st.ciFuConfigIds.slice(),
        FuDaiConfigId: Number(t.st.fuDaiConfigId) || 0
      }
    };
  }

  function scoreOf(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = ciFuState(s, activityId);
    return Number(t.st.score) || 0;
  }

  function progressExtra(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = ciFuState(s, activityId);
    return { CiFuScore: Number(t.st.score) || 0 };
  }

  function grantIdsFor(activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return [];
    const row = ancestorRow(activityId);
    const open = C.rowOf(activityId);
    if (row && open && Array.isArray(open.parameter)) return open.parameter.map(Number).filter(function (n) { return n > 0; });
    return [];
  }

  function reward(s, activityId, actType, rewardId, ast, grantAndMark) {
    if (actType !== ACTIVITY_TYPE) return false;
    const t = ciFuState(s, activityId);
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

  function pickBoxConfig(row) {
    const list = boxesByBoxId(row.box_id);
    const picked = C.pairsWeightedPick(list, function (r) { return Number(r.weight) || 0; });
    return picked || list[0] || null;
  }

  function rollLuckyBag(row) {
    const weights = Array.isArray(row.luckydraw_weight) ? row.luckydraw_weight.map(Number) : [];
    const chance = weights.length >= 2 && weights[1] > 0 ? weights[0] / weights[1] : 0;
    if (!(chance > 0) || Math.random() >= chance) return 0;
    const group = Array.isArray(row.luckydraw_group) ? row.luckydraw_group.map(Number) : [];
    const ids = [];
    const ws = [];
    for (let i = 0; i + 1 < group.length; i += 2) {
      ids.push(group[i]);
      ws.push(group[i + 1]);
    }
    if (!ids.length) return 0;
    const idx = C.weightedIndex(ws, ids.length);
    return idx >= 0 ? Number(ids[idx]) || 0 : 0;
  }

  function luckyRewardItems(lucky) {
    if (!lucky) return [];
    const gift = Array.isArray(lucky.gift) ? lucky.gift.map(Number) : [];
    if (Number(lucky.type) === 1) {
      return api.config.pairsToItems(gift);
    }
    if (Number(lucky.type) === 2) {
      const giftId = Number(gift[0]) || 0;
      const common = C.raw("common_gift_tbcommongift").find(function (r) { return Number(r.id) === giftId; });
      return common ? api.config.pairsToItems(common.rewards || []) : [];
    }
    return [];
  }

  function emptyLotteryResp(activityId) {
    return {
      name: "SCActivityCiFuLotteryResp",
      obj: { ConfigId: activityId, Items: [], CiFuConfigIds: {}, FuDaiConfigId: 0, LotteryCount: 0 }
    };
  }

  function pushAll(out, s, activityId, items) {
    if (items && items.length) out.push(api.itemListPush(s));
    const push = api.activityInfoPush(s, activityId);
    if (push) out.push(push);
  }

  const handlers = {
    CSActivityCiFuLotteryReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ConfigId) || 0;
      const isFree = !!(body && body.IsFree);
      const reqCount = Math.max(1, Math.min(10, Number(body && body.LotteryCount) || 1));
      const t = ciFuState(s, activityId);
      const row = t.row;
      const items = [];
      const slotMap = {};
      if (!row) {
        const out = [emptyLotteryResp(activityId)];
        pushAll(out, s, activityId, items);
        return out;
      }
      const limit = Number(row.limit_draw_day) || 0;
      const remaining = limit > 0 ? Math.max(0, limit - (Number(t.st.dayDrawCount) || 0)) : reqCount;
      const count = isFree ? 1 : Math.min(reqCount, remaining);
      let ok = count > 0;
      let costItem = 0;
      let costNum = 0;
      if (ok && isFree) {
        ok = (Number(t.st.usedFree) || 0) < (Number(row.free_draw_day) || 0);
      } else if (ok) {
        costItem = Number(row.draw_item) || 0;
        costNum = count >= 5
          ? Math.ceil((Number(row.draw_cost_5) || 0) * (count / 5))
          : (Number(row.draw_cost_1) || 0) * count;
        ok = costItem > 0 && costNum > 0 && api.consumeItems(s, costItem, costNum);
      }
      if (!ok) {
        const out = [emptyLotteryResp(activityId)];
        pushAll(out, s, activityId, items);
        return out;
      }
      const scoreGroup = Array.isArray(row.score_group) ? row.score_group.map(Number) : [0, 0];
      let newlyFuDai = 0;
      const luckyHits = [];
      for (let i = 0; i < count; i++) {
        const box = pickBoxConfig(row);
        if (!box) continue;
        const boxCfgId = Number(box.id) || 0;
        C.grantPairs(s, box.reward || [], items);
        let slot = t.st.ciFuConfigIds.indexOf(0);
        if (slot < 0) slot = (Number(t.st.lotteryCount) + i) % SLOT_COUNT;
        t.st.ciFuConfigIds[slot] = boxCfgId;
        slotMap[String(slot + 1)] = boxCfgId;
        const lucky = rollLuckyBag(row);
        if (lucky > 0) {
          luckyHits.push(lucky);
          if (!Number(t.st.fuDaiConfigId)) {
            t.st.fuDaiConfigId = lucky;
            newlyFuDai = lucky;
          } else {
            // 多连抽第二次及以后的福袋自动折算为奖励发放，不再覆盖丢失。
            const extraLucky = luckyById(lucky);
            const extraItems = luckyRewardItems(extraLucky);
            if (extraItems.length) C.grantItems(s, extraItems, items);
          }
        }
        t.st.score = (Number(t.st.score) || 0) + (isFree ? (scoreGroup[1] || 0) : (scoreGroup[0] || 0));
      }
      if (isFree) t.st.usedFree = (Number(t.st.usedFree) || 0) + 1;
      t.st.lotteryCount = (Number(t.st.lotteryCount) || 0) + count;
      t.st.dayDrawCount = (Number(t.st.dayDrawCount) || 0) + count;
      api.store.save();
      const out = [{
        name: "SCActivityCiFuLotteryResp",
        obj: {
          ConfigId: activityId,
          Items: items,
          CiFuConfigIds: slotMap,
          FuDaiConfigId: newlyFuDai,
          LotteryCount: count
        }
      }];
      pushAll(out, s, activityId, items);
      return out;
    },

    CSActivityCifuBuyCifuReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ConfigId) || 0;
      const idx = Number(body && body.CifuIndex) || 0;
      const t = ciFuState(s, activityId);
      const row = t.row;
      const items = [];
      let ok = !!row && idx >= 0 && idx < SLOT_COUNT;
      let boxId = 0;
      if (ok) {
        boxId = Number(t.st.ciFuConfigIds[idx]) || 0;
        const box = boxId > 0 ? boxById(boxId) : null;
        if (!box) { ok = false; boxId = 0; }
        else {
          const price = Number(box.price) || 0;
          const currency = Number(row.cifu_coin) || 0;
          if (price > 0 && (currency <= 0 || !api.consumeItems(s, currency, price))) ok = false;
          if (ok) {
            C.grantPairs(s, box.reward || [], items);
            t.st.ciFuConfigIds[idx] = 0;
          }
        }
      }
      if (ok) api.store.save();
      const out = [{
        name: "SCActivityCifuBuyCifuResp",
        obj: { ConfigID: activityId, CiFuIndex: idx, CiFuConfigID: ok ? boxId : 0, Items: items }
      }];
      pushAll(out, s, activityId, items);
      return out;
    },

    CSActivityCifuBuyFuDaiReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ConfigId) || 0;
      const t = ciFuState(s, activityId);
      const row = t.row;
      const items = [];
      const fuDaiId = Number(t.st.fuDaiConfigId) || 0;
      let ok = !!row && fuDaiId > 0;
      if (ok) {
        const lucky = luckyById(fuDaiId);
        if (!lucky) ok = false;
        else {
          const price = Number(lucky.price) || 0;
          const currency = Number(row.cifu_coin) || 0;
          if (price > 0 && (currency <= 0 || !api.consumeItems(s, currency, price))) ok = false;
          if (ok) {
            C.grantItems(s, luckyRewardItems(lucky), items);
            t.st.fuDaiConfigId = 0;
          }
        }
      }
      if (ok) api.store.save();
      const out = [{
        name: "SCActivityCiFuBuyFuDaiResp",
        obj: { ConfigId: activityId, FuDaiConfigID: ok ? fuDaiId : 0, Items: items }
      }];
      pushAll(out, s, activityId, items);
      return out;
    },

    CSActivityCiFuCancelCiFuReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ConfigId) || 0;
      const idx = Number(body && body.CifuIndex) || 0;
      const t = ciFuState(s, activityId);
      if (t.row && idx >= 0 && idx < SLOT_COUNT && Number(t.st.ciFuConfigIds[idx]) > 0) {
        t.st.ciFuConfigIds[idx] = 0;
        api.store.save();
      }
      const out = [{
        name: "SCActivityCifuCancelCiFuResp",
        obj: { ConfigId: activityId, CifuIndex: idx }
      }];
      pushAll(out, s, activityId, []);
      return out;
    },

    CSActivityCiFuCancelFuDaiReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ConfigId) || 0;
      const t = ciFuState(s, activityId);
      if (t.row && (Number(t.st.fuDaiConfigId) || 0) > 0) {
        t.st.fuDaiConfigId = 0;
        api.store.save();
      }
      const out = [{
        name: "SCActivityCiFuCancelFuDaiResp",
        obj: { ConfigId: activityId }
      }];
      pushAll(out, s, activityId, []);
      return out;
    }
  };

  return {
    handlers: handlers,
    info: info,
    scoreOf: scoreOf,
    progressExtra: progressExtra,
    reward: reward,
    grantIdsFor: grantIdsFor,
    rankRows: rankRows,
    responseNames: {
      CSActivityCiFuCancelCiFuReq: "SCActivityCifuCancelCiFuResp",
      CSActivityCifuBuyFuDaiReq: "SCActivityCiFuBuyFuDaiResp",
      CSActivityCifuBuyCifuReq: "SCActivityCifuBuyCifuResp",
      CSActivityCiFuLotteryReq: "SCActivityCiFuLotteryResp",
      CSActivityCiFuCancelFuDaiReq: "SCActivityCiFuCancelFuDaiResp"
    }
  };
}

module.exports = createCiFu;
module.exports.rankRows = rankRowsFromConfig;
