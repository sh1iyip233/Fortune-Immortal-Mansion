"use strict";
/*
 * 活动开箱 / 造化莲台（限时活动 act_type=61，配置 openbox_tbopenbox）。
 *
 * 协议：
 *   CSActivityOpenBoxOpenReq    -> SCActivityOpenBoxOpenResp
 *   CSActivityOpenBoxRefreshReq -> SCActivityOpenBoxRefreshResp
 *
 * activity_control.parameter: [costItem, singleOpenCost, groupId,
 *                              refreshCostItem, refreshCostCount, freeFreshLimit]
 * parameter2: 进度档位三元组 [threshold, itemId, itemNum, ...]
 * parameter3: 活动礼包 id 列表
 */

const ACTIVITY_TYPE = 61;
const SLOT_COUNT = 9;

function createOpenBox(api, C) {
  function openParams(activityId) {
    const row = C.rowOf(activityId);
    const p = row && Array.isArray(row.parameter) ? row.parameter.map(Number) : [];
    return {
      costItem: Number(p[0]) || 0,
      openCost: Math.max(1, Number(p[1]) || 1),
      groupId: Number(p[2]) || 0,
      refreshItem: Number(p[3]) || 0,
      refreshCost: Math.max(1, Number(p[4]) || 1),
      freeLimit: Math.max(1, Number(p[5]) || SLOT_COUNT),
      progress: C.triples(row && row.parameter2),
      giftIds: row && Array.isArray(row.parameter3) ? row.parameter3.map(Number).filter(function (n) { return n > 0; }) : []
    };
  }

  function groupBoxes(groupId) {
    return C.raw("openbox_tbopenbox").filter(function (r) {
      return Number(r.group) === Number(groupId);
    });
  }

  function boxRow(boxId) {
    return C.raw("openbox_tbopenbox").find(function (r) {
      return Number(r.id) === Number(boxId);
    }) || null;
  }

  function pickSlotBox(boxes) {
    return C.pairsWeightedPick(boxes, function (r) { return Number(r.refresh_weight) || 0; }) || boxes[0] || null;
  }

  function makeSlots(boxes) {
    const slots = [];
    for (let i = 0; i < SLOT_COUNT; i++) {
      const box = pickSlotBox(boxes);
      slots.push({
        Index: i + 1,
        RewardConfigId: box ? Number(box.id) || 0 : 0,
        ItemId: 0,
        ItemCount: 0
      });
    }
    return slots;
  }

  function configCounts(slots) {
    const map = {};
    slots.forEach(function (s) {
      const id = Number(s.RewardConfigId) || 0;
      if (id > 0) map[id] = (map[id] || 0) + 1;
    });
    return map;
  }

  function openBoxState(s, activityId) {
    const ctx = C.stateOf(s, activityId);
    const st = C.ensureObj(ctx.d, "openBox");
    const params = openParams(activityId);
    const boxes = groupBoxes(params.groupId);
    if (!Array.isArray(st.items) || st.items.length !== SLOT_COUNT) {
      st.items = makeSlots(boxes);
      st.freeRefreshTime = Math.floor(Date.now() / 1000);
      st.configCount = configCounts(st.items);
    }
    // 客户端宝莲 _index 为 1..9（Lotus1..Lotus9），按位置统一归一化为 1 基索引。
    st.items = st.items.map(function (it, i) {
      return {
        Index: i + 1,
        RewardConfigId: Number(it && it.RewardConfigId) || 0,
        ItemId: Number(it && it.ItemId) || 0,
        ItemCount: Number(it && it.ItemCount) || 0
      };
    });
    if (!Number.isFinite(Number(st.freeRefreshTime))) st.freeRefreshTime = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(Number(st.openBoxCount))) st.openBoxCount = 0;
    if (!st.count || typeof st.count !== "object") st.count = {};
    if (!st.configCount || typeof st.configCount !== "object") st.configCount = configCounts(st.items);
    return { ast: ctx.ast, d: ctx.d, st: st, params: params, boxes: boxes };
  }

  function info(s, activityId, actType, ast) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = openBoxState(s, activityId);
    const countMap = {};
    Object.keys(t.st.count).forEach(function (k) { countMap[String(Number(k))] = Number(t.st.count[k]) || 0; });
    const configMap = {};
    Object.keys(t.st.configCount).forEach(function (k) { configMap[String(Number(k))] = Number(t.st.configCount[k]) || 0; });
    return {
      OpenBoxInfo: {
        Items: t.st.items.map(function (it) {
          return { Index: it.Index, RewardConfigId: it.RewardConfigId, ItemId: it.ItemId, ItemCount: it.ItemCount };
        }),
        FreeRefreshTime: Number(t.st.freeRefreshTime) || 0,
        OpenBoxCount: Number(t.st.openBoxCount) || 0,
        Count: countMap,
        ConfigCount: configMap
      }
    };
  }

  function scoreOf(s, activityId, actType) {
    if (actType !== ACTIVITY_TYPE) return null;
    const t = openBoxState(s, activityId);
    return Number(t.st.openBoxCount) || 0;
  }

  function reward(s, activityId, actType, rewardId, ast, grantAndMark) {
    if (actType !== ACTIVITY_TYPE) return false;
    const t = openBoxState(s, activityId);
    const score = Number(t.st.openBoxCount) || 0;
    t.params.progress.forEach(function (tr) {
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
    return openParams(activityId).giftIds;
  }

  function findSlotIndex(st, idx) {
    return st.items.findIndex(function (it) { return Number(it.Index) === Number(idx); });
  }

  const handlers = {
    CSActivityOpenBoxOpenReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const index = Number(body && body.Index);
      const openAll = index < 0;
      const t = openBoxState(s, activityId);
      const items = [];
      let ok = t.boxes.length > 0;
      let slots = [];
      if (ok) {
        if (openAll) {
          // 客户端「一键全开」传 Index=-1：开启所有未开宝莲。
          slots = t.st.items.filter(function (it) { return Number(it.ItemId) === 0; });
          if (!slots.length) ok = false;
        } else {
          const slotIdx = findSlotIndex(t.st, index);
          if (slotIdx < 0) ok = false;
          else {
            const slot = t.st.items[slotIdx];
            if (!slot || Number(slot.ItemId) !== 0) ok = false;
            else slots = [slot];
          }
        }
      }
      if (ok && slots.some(function (slot) { return !boxRow(slot.RewardConfigId); })) ok = false;
      if (ok && t.params.costItem > 0 && !api.consumeItems(s, t.params.costItem, slots.length * t.params.openCost)) ok = false;
      if (ok) {
        slots.forEach(function (slot) {
          const box = boxRow(slot.RewardConfigId);
          if (!box) return;
          const got = C.pickFlatPair(box.reward_id, box.random);
          if (got && got.ItemId > 0 && got.ItemNum > 0) {
            C.grantItems(s, [got], items);
            slot.ItemId = got.ItemId;
            slot.ItemCount = got.ItemNum;
          } else {
            slot.ItemId = -1;
            slot.ItemCount = 1;
          }
          t.st.openBoxCount = (Number(t.st.openBoxCount) || 0) + 1;
          const boxId = Number(box.id) || 0;
          t.st.count[boxId] = (Number(t.st.count[boxId]) || 0) + 1;
        });
        api.store.save();
      }
      const out = [{
        name: "SCActivityOpenBoxOpenResp",
        obj: { ActivityId: activityId, Items: items }
      }];
      if (items.length) out.push(api.itemListPush(s));
      const push = api.activityInfoPush(s, activityId);
      if (push) out.push(push);
      return out;
    },

    CSActivityOpenBoxRefreshReq: function (ctx, body) {
      const s = api.store.get();
      const activityId = Number(body && body.ActivityId) || 0;
      const t = openBoxState(s, activityId);
      const nowSec = Math.floor(Date.now() / 1000);
      const dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);
      const dayStartSec = Math.floor(dayStart.getTime() / 1000);
      const opened = t.st.items.filter(function (it) { return Number(it.ItemId) !== 0; }).length;
      const free = dayStartSec > (Number(t.st.freeRefreshTime) || 0) || opened >= t.params.freeLimit;
      let ok = t.boxes.length > 0;
      if (ok && !free) {
        ok = t.params.refreshItem > 0 && api.consumeItems(s, t.params.refreshItem, t.params.refreshCost);
      }
      if (ok) {
        t.st.items = makeSlots(t.boxes);
        t.st.freeRefreshTime = nowSec;
        t.st.configCount = configCounts(t.st.items);
        api.store.save();
      }
      const out = [{ name: "SCActivityOpenBoxRefreshResp", obj: { ActivityId: activityId } }];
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
      CSActivityOpenBoxOpenReq: "SCActivityOpenBoxOpenResp",
      CSActivityOpenBoxRefreshReq: "SCActivityOpenBoxRefreshResp"
    }
  };
}

module.exports = createOpenBox;
