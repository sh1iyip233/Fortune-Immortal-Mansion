"use strict";
/*
 * 物品交换（CSItemExchangeListReq / CSItemExchangeReq）。
 * 兑换配方来自官方 compensate_tbexchange（old_item -> transform_item），
 * 玩家兑换记录保存在 s.itemExchange。
 *
 * RoleId 为自己时执行单向配方兑换；RoleId 为其他真实角色时执行双端原子交换：
 * 发起方按 old_item 支付并获得 transform_item，对端按 transform_item 支付并
 * 获得 old_item，双方库存不足或对端不存在时整体拒绝且不改动任何一方存档。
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

  function hasAll(s, items, mult) {
    return (items || []).every(function (it) {
      return C.itemCount(s, it.ItemId) >= it.ItemNum * mult;
    });
  }

  function addItemAmount(s, itemId, amount) {
    if (num(itemId) > 0 && num(amount) > 0) C.addItemRaw(s, itemId, amount);
  }

  function bumpRecord(st, exchangeId, cnt, now) {
    const prev = st[String(exchangeId)] || { itemExchangeId: exchangeId, createUpdateTime: 0, num: 0 };
    const rec = {
      itemExchangeId: exchangeId,
      createUpdateTime: now,
      num: num(prev.num) + cnt
    };
    st[String(exchangeId)] = rec;
    return rec;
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
        const cost = recipeCost(row);
        const gain = recipeGain(row);
        if (!cost.length || !gain.length) return fail();

        if (requestedId === selfId) {
          // 自己兑换：按配方扣 old_item 并发 transform_item。
          if (!hasAll(s, cost, cnt)) return fail();
          cost.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum * cnt); });
          const granted = [];
          gain.forEach(function (it) {
            const amount = it.ItemNum * cnt;
            addItemAmount(s, it.ItemId, amount);
            granted.push({ ItemId: it.ItemId, ItemNum: amount });
          });
          const now = Date.now();
          const rec = bumpRecord(st, exchangeId, cnt, now);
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

        // 双端交换：校验对端角色真实存在且双方库存均满足。
        const entry = C.findRoleEntry(requestedId);
        const targetSt = entry && entry.state ? entry.state : null;
        if (!targetSt || requestedId === selfId) return fail();
        if (!hasAll(s, cost, cnt)) return fail();
        if (!hasAll(targetSt, gain, cnt)) return fail();

        // 预检查通过后原子修改：先扣发起方，再通过 mutateRole 修改对端；
        // 对端写入失败则回滚本地并拒绝。
        const selfRecordBefore = JSON.parse(JSON.stringify(prev));
        cost.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum * cnt); });
        gain.forEach(function (it) { addItemAmount(s, it.ItemId, it.ItemNum * cnt); });
        const now = Date.now();
        const selfRec = bumpRecord(st, exchangeId, cnt, now);

        const targetOk = C.mutateRole(requestedId, function (ts) {
          const tst = exchangeState(ts);
          gain.forEach(function (it) {
            C.consumeItem(ts, it.ItemId, it.ItemNum * cnt);
          });
          cost.forEach(function (it) {
            addItemAmount(ts, it.ItemId, it.ItemNum * cnt);
          });
          bumpRecord(tst, exchangeId, cnt, now);
        });

        if (!targetOk) {
          // 回滚发起方库存与记录。
          gain.forEach(function (it) {
            C.consumeItem(s, it.ItemId, it.ItemNum * cnt);
          });
          cost.forEach(function (it) {
            addItemAmount(s, it.ItemId, it.ItemNum * cnt);
          });
          if (num(selfRecordBefore.num) > 0) st[String(exchangeId)] = selfRecordBefore;
          else delete st[String(exchangeId)];
          return fail();
        }

        C.save(s);
        const out = [C.build("SCItemExchangeResp", {
          RoleId: requestedId,
          ItemExchangeId: exchangeId,
          Cnt: cnt,
          ItemExchange: recordObj(selfRec)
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
