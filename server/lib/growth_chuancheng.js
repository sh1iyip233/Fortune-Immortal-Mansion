"use strict";
/* 传承系统：chuancheng_tbchuanchenglv / tbchuanchengcolor / tbchuanchenggongming */

module.exports = function createChuanChengHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function ccRows() { return C.table("chuancheng_tbchuanchenglv"); }
  function ccColorRows() { return C.table("chuancheng_tbchuanchengcolor"); }
  function ccGongMingRows() { return C.table("chuancheng_tbchuanchenggongming"); }

  function ccRowById(id) {
    const cid = num(id);
    return ccRows().find(function (r) { return num(r.id) === cid; }) || null;
  }
  function ccGroup(type, color) {
    return ccRows().filter(function (r) {
      return num(r.type) === num(type) && num(r.color) === num(color);
    }).sort(function (a, b) { return num(a.lv) - num(b.lv); });
  }
  function ccMaxColor() {
    return ccRows().reduce(function (m, r) { return Math.max(m, num(r.color, 0)); }, 0) || 6;
  }
  function ccMinColor() {
    let m = 0;
    ccRows().forEach(function (r) {
      const c = num(r.color, 0);
      if (c > 0 && (!m || c < m)) m = c;
    });
    return m || 3;
  }
  function ccDefaultRow(type) {
    const group = ccGroup(type, ccMinColor());
    return group.find(function (r) { return num(r.lv) === 1; }) || group[0] || null;
  }
  function ccNextRow(row) {
    if (!row) return null;
    const type = num(row.type);
    const color = num(row.color);
    const lv = num(row.lv);
    const sameGroup = ccGroup(type, color);
    const maxLv = sameGroup.reduce(function (m, r) { return Math.max(m, num(r.lv, 0)); }, 0);
    if (lv >= maxLv) {
      const nextColor = color + 1;
      if (nextColor > ccMaxColor()) return null;
      const nextGroup = ccGroup(type, nextColor);
      return nextGroup.find(function (r) { return num(r.lv) === 1; }) || nextGroup[0] || null;
    }
    return sameGroup.find(function (r) { return num(r.lv) === lv + 1; }) || null;
  }

  function ccState(s) {
    if (!s.chuanChengData || typeof s.chuanChengData !== "object") s.chuanChengData = {};
    const c = s.chuanChengData;
    if (!c.byType || typeof c.byType !== "object") c.byType = {};
    if (typeof c.isShow !== "boolean") c.isShow = false;
    return c;
  }

  function ccCurrentRow(s, type) {
    const st = ccState(s);
    const rec = st.byType[String(num(type))];
    if (rec && num(rec.id) > 0) {
      const row = ccRowById(rec.id);
      if (row) return row;
    }
    return ccDefaultRow(type);
  }

  function ccCurrentRows(s) {
    const seenTypes = {};
    const out = [];
    ccRows().forEach(function (r) {
      const t = num(r.type);
      if (t > 0 && !seenTypes[String(t)]) {
        seenTypes[String(t)] = true;
        const cur = ccCurrentRow(s, t);
        if (cur) out.push(cur);
      }
    });
    return out;
  }

  function ccGongMingBonus(s) {
    const owned = ccCurrentRows(s);
    const attrs = {};
    let cp = 0;
    ccGongMingRows().forEach(function (g) {
      const needColor = num(g.con_color, 0);
      const needLv = num(g.con_lv, 0);
      const needNum = Math.max(1, num(g.num, 1));
      const matched = owned.filter(function (cur) {
        const c = num(cur.color, 0);
        const lv = num(cur.lv, 0);
        return c > needColor || (c === needColor && lv >= needLv);
      }).length;
      if (matched >= needNum) {
        (Array.isArray(g.attr_add) ? g.attr_add : []).forEach(function (pair) {
          if (!Array.isArray(pair)) return;
          const aid = num(pair[0]);
          const val = num(pair[1]);
          if (aid > 0 && val) {
            attrs[aid] = num(attrs[aid]) + val;
            cp += Math.abs(val);
          }
        });
      }
    });
    return { attrs: attrs, cp: cp };
  }

  function ccCombatPower(s, row) {
    if (!row) return 0;
    const gm = ccGongMingBonus(s);
    return Math.max(0, num(row.combat_power, 0)) + gm.cp;
  }

  function ccShowObj(s) {
    const st = ccState(s);
    return { IsShow: !!st.isShow };
  }

  function chuanChengListObj(s) {
    return ccCurrentRows(s).map(function (row) {
      return { CfgId: num(row.id), Cp: ccCombatPower(s, row) };
    });
  }

  return {
    ccState: ccState,
    ccShowObj: ccShowObj,
    chuanChengListObj: chuanChengListObj,
    handlers: {
      CSShowChuanChengReq: function (ctx, body) {
        const s = store.get();
        const st = ccState(s);
        const isShow = !!(body && body.IsShow);
        st.isShow = isShow;
        if (s.player) s.player.isShowChuanCheng = isShow;
        store.save();
        return [{ name: "SCShowChuanChengResp", obj: { IsShow: isShow } }];
      },

      CSChuanChengUpgradeReq: function (ctx, body) {
        const s = store.get();
        const st = ccState(s);
        const target = ccRowById(num(body && body.ChuanChengId));
        if (!target) {
          return [{ name: "SCChuanChengUpgradeResp", obj: { ChuanChengId: 0, CombatPower: 0 } }];
        }
        const cur = ccCurrentRow(s, target.type);
        const fail = function () {
          return [{
            name: "SCChuanChengUpgradeResp",
            obj: {
              ChuanChengId: cur ? num(cur.id) : 0,
              CombatPower: cur ? ccCombatPower(s, cur) : 0
            }
          }];
        };
        const next = ccNextRow(cur);
        if (!next || num(next.id) !== num(target.id)) return fail();
        const costs = C.pairListToItems(target.cost || []);
        if (!costs.length || !costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
          return fail();
        }
        costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        const totalCp = ccCombatPower(s, target);
        st.byType[String(num(target.type))] = {
          id: num(target.id),
          color: num(target.color),
          lv: num(target.lv),
          cp: totalCp
        };
        api.evaluateTasks(s);
        store.save();
        return [
          { name: "SCChuanChengUpgradeResp", obj: { ChuanChengId: num(target.id), CombatPower: totalCp } },
          api.itemListPush(s)
        ];
      }
    },
    responseNames: {
      CSShowChuanChengReq: "SCShowChuanChengResp",
      CSChuanChengUpgradeReq: "SCChuanChengUpgradeResp"
    }
  };
};
