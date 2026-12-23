"use strict";
/*
 * 限时运营小游戏 / 灵池祝福子系统的共享辅助函数。
 *
 * 所有需要持久化的状态都放在角色存档的 s.activities[activityId].data.* 下
 * （仙门灵池除外，位于共享仙门状态 s.guild.spiritPool*），与既有活动数值
 * 生成器 (handlers.js) 使用同一份 ast/astData 存储。
 */

function createActivityCommon(api) {
  const config = api.config;

  function raw(name) {
    return config.rawTable(name) || [];
  }

  function rowOf(activityId) {
    return api.activityRowById(Number(activityId) || 0);
  }

  function actTypeOf(activityId) {
    return api.activityTypeOf(Number(activityId) || 0);
  }

  function paramsOf(activityId) {
    const row = rowOf(activityId);
    return row && Array.isArray(row.parameter) ? row.parameter.map(Number) : [];
  }

  function paramAt(activityId, index) {
    const list = paramsOf(activityId);
    return Number(list[index]) || 0;
  }

  function stateOf(s, activityId) {
    const ast = api.activityState(s, activityId);
    const d = api.astData(ast);
    return { ast: ast, d: d };
  }

  function ensureObj(parent, key) {
    if (!parent[key] || typeof parent[key] !== "object" || Array.isArray(parent[key])) parent[key] = {};
    return parent[key];
  }

  function ensureArray(parent, key) {
    if (!Array.isArray(parent[key])) parent[key] = [];
    return parent[key];
  }

  function todayKey() {
    return api.todayKey(Date.now());
  }

  // Reset per-day fields when the local calendar day changes.
  function rollDaily(d, keys, dayField) {
    const field = dayField || "dayKey";
    const today = todayKey();
    if (d[field] === today) return false;
    d[field] = today;
    (keys || []).forEach(function (k) {
      if (Number.isFinite(Number(d[k]))) d[k] = 0;
      else if (Array.isArray(d[k])) d[k] = [];
      else if (d[k] && typeof d[k] === "object") d[k] = {};
    });
    return true;
  }

  // Add a list of {ItemId, ItemNum} to the player's inventory and an optional
  // response item list, returning the response entries.
  function grantItems(s, list, outItems) {
    const target = outItems || [];
    (list || []).forEach(function (it) {
      const id = Number(it && it.ItemId) || 0;
      const num = Number(it && it.ItemNum) || 0;
      if (id <= 0 || num <= 0) return;
      api.addItem(s, id, num);
      target.push({ ItemId: id, ItemNum: num });
    });
    return target;
  }

  function grantPairs(s, pairs, outItems) {
    const list = config.pairsToItems(pairs || []);
    return grantItems(s, list, outItems);
  }

  // Flat pairs [itemId, count, ...] -> array of {ItemId, ItemNum}.
  function flatPairs(list) {
    return config.pairsToItems(list || []);
  }

  // Weighted index selection over an array of numeric weights.
  function weightedIndex(weights, count) {
    const n = Math.max(0, Number(count) || 0);
    if (n <= 0) return -1;
    const list = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.max(0, Number(Array.isArray(weights) ? weights[i] : 0) || 0);
      if (w > 0) { list.push({ i: i, w: w }); total += w; }
    }
    if (!list.length) return Math.floor(Math.random() * n);
    let roll = Math.random() * total;
    for (let j = 0; j < list.length; j++) {
      roll -= list[j].w;
      if (roll <= 0) return list[j].i;
    }
    return list[list.length - 1].i;
  }

  // Pick one flat pair from a pairs list with optional parallel weights.
  function pickFlatPair(pairs, weights) {
    const count = Math.floor((Array.isArray(pairs) ? pairs.length : 0) / 2);
    if (count <= 0) return null;
    const idx = weightedIndex(weights, count);
    if (idx < 0) return null;
    return {
      ItemId: Number(pairs[idx * 2]) || 0,
      ItemNum: Number(pairs[idx * 2 + 1]) || 0
    };
  }

  // Parse a flat triple list [threshold, valueA, valueB, ...].
  function triples(list) {
    const src = Array.isArray(list) ? list : [];
    const out = [];
    for (let i = 0; i + 2 < src.length; i += 3) {
      out.push({
        threshold: Number(src[i]) || 0,
        itemId: Number(src[i + 1]) || 0,
        itemNum: Number(src[i + 2]) || 0
      });
    }
    return out;
  }

  function pairsWeightedPick(rows, weightFn) {
    return api.pickWeighted(rows, weightFn);
  }

  // Accumulate a map<int32,int64> from a list of pairs.
  function addToCountMap(map, itemId, num) {
    const id = Number(itemId) || 0;
    const n = Number(num) || 0;
    if (id <= 0 || n <= 0) return;
    map[id] = (Number(map[id]) || 0) + n;
  }

  function normalizeCountMap(map) {
    const out = {};
    Object.keys(map || {}).forEach(function (k) {
      const n = Number(map[k]) || 0;
      if (n !== 0) out[String(Number(k))] = n;
    });
    return out;
  }

  // Common int64 map result compatible with protobuf.js map fields.
  function countMapObj(map) {
    const out = {};
    Object.keys(map || {}).forEach(function (k) {
      const n = Number(map[k]) || 0;
      if (n !== 0) out[String(k)] = n;
    });
    return out;
  }

  return {
    api: api,
    config: config,
    raw: raw,
    rowOf: rowOf,
    actTypeOf: actTypeOf,
    paramsOf: paramsOf,
    paramAt: paramAt,
    stateOf: stateOf,
    ensureObj: ensureObj,
    ensureArray: ensureArray,
    todayKey: todayKey,
    rollDaily: rollDaily,
    grantItems: grantItems,
    grantPairs: grantPairs,
    flatPairs: flatPairs,
    weightedIndex: weightedIndex,
    pickFlatPair: pickFlatPair,
    triples: triples,
    pairsWeightedPick: pairsWeightedPick,
    addToCountMap: addToCountMap,
    normalizeCountMap: normalizeCountMap,
    countMapObj: countMapObj
  };
}

module.exports = createActivityCommon;
