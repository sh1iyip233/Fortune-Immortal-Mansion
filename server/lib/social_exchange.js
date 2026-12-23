"use strict";
/*
 * 物品交换（CSItemExchangeListReq / CSItemExchangeReq）。
 * 交换配方来自官方 compensate_tbexchange（old_item -> transform_item），
 * 玩家兑换记录保存在 s.itemExchange。
 */

module.exports = function createExchangeHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function recipes() {
    return C.table("compensate_tbexchange");
  }

  function recipeById(id) {
    const target = num(id);
    if (!(target > 0)) return null;
    return recipes().find(function (r) { return num(r && r.id) === target; }) || null;
  }

  function recipeCost(row) {
    return C.pairsToItems(row && row.old_item);
  }

  function recipeGain(row) {
    return C.pairsToItems(row && row.transform_item);
  }

  function exchangeState(s) {
    if (!s.itemExchange || typeof s.itemExchange !== "object") s.itemExchange = {};
    return s.itemExchange;
  }

  function recordObj(rec) {
    return {
      ItemExchangeId: num(rec && rec.itemExchangeId),
      CreateUpdateTime: num(rec && rec.createUpdateTime),
      Num: num(rec && rec.num)
    };
  }

  function listForRole(s, roleId) {
    const st = exchangeState(s);
    return Object.keys(st).map(function (k) { return recordObj(st[k]); })
      .filter(function (x) { return x.ItemExchangeId > 0; })
      .sort(function (a, b) { return num(b.CreateUpdateTime) - num(a.CreateUpdateTime); });
  }

  return {
    handlers: {
      CSItemExchangeListReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const requestedId = num(body && body.RoleId) || selfId;
        let target = s;
        if (requestedId !== selfId) {
          const entry = C.findRoleEntry(requestedId);
          if (entry && entry.state) target = entry.state;
          else return [C.build("CSItemExchangeListResp", { RoleId: requestedId, ItemExchanges: [] })];
        }
        return [C.build("CSItemExchangeListResp", { RoleId: requestedId, ItemExchanges: listForRole(target, requestedId) })];
      },

      CSItemExchangeReq: function (ctx, body) {
        const s = store.get();
        const selfId = C.roleIdOf(s);
        const requestedId = num(body && body.RoleId) || selfId;
        const exchangeId = num(body && body.ItemExchangeId);
        const cnt = Math.floor(num(body && body.Cnt));
        const st = exchangeState(s);
        const prev = st[String(exchangeId)] || { itemExchangeId: exchangeId, createUpdateTime: 0, num: 0 };
        const fail = function () {
          return [C.build("SCItemExchangeResp", {
            RoleId: requestedId,
            ItemExchangeId: exchangeId,
            Cnt: 0,
            ItemExchange: recordObj(prev)
          })];
        };
        const row = recipeById(exchangeId);
        if (!row || !(cnt > 0) || cnt > 9999) return fail();
        if (requestedId !== selfId) {
          // 允许查询/操作自己的兑换；对其他角色仅校验其存在。
          const entry = C.findRoleEntry(requestedId);
          if (!entry) return fail();
        }
        const cost = recipeCost(row);
        const gain = recipeGain(row);
        if (!cost.length || !gain.length) return fail();
        for (let i = 0; i < cost.length; i++) {
          if (C.itemCount(s, cost[i].ItemId) < cost[i].ItemNum * cnt) return fail();
        }
        cost.forEach(function (it) {
          C.consumeItem(s, it.ItemId, it.ItemNum * cnt);
        });
        const granted = [];
        gain.forEach(function (it) {
          const amount = it.ItemNum * cnt;
          C.addItemRaw(s, it.ItemId, amount);
          granted.push({ ItemId: it.ItemId, ItemNum: amount });
        });
        const now = Date.now();
        const rec = {
          itemExchangeId: exchangeId,
          createUpdateTime: now,
          num: num(prev.num) + cnt
        };
        st[String(exchangeId)] = rec;
        C.save(s);
        const out = [C.build("SCItemExchangeResp", {
          RoleId: requestedId,
          ItemExchangeId: exchangeId,
          Cnt: cnt,
          ItemExchange: recordObj(rec)
        })];
        C.pushItems(s, out);
        return out;
      }
    },
    responseNames: {
      CSItemExchangeListReq: "CSItemExchangeListResp",
      CSItemExchangeReq: "SCItemExchangeResp"
    }
  };
};
