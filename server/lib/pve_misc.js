"use strict";
/* 心魔清理 / 宗门灵气 / 自动挂机与自动讨伐 */

module.exports = function createMiscHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  // ================= 心魔 =================
  function xinmoState(s) {
    const st = C.stateFor(s, "xinmo", function () {
      return { monsters: [], clearedCount: 0, lastClearDay: "", totalRewardCount: 0 };
    });
    if (!Array.isArray(st.monsters)) st.monsters = [];
    return st;
  }

  function xinmoReward() {
    const rows = C.table("buildingv2_tbbuildingv2monster");
    const row = rows[0] || null;
    if (row) {
      const items = C.pairsToItems(row.rewardsList || row.rewardsList_b || []);
      if (items.length) return items;
    }
    return [{ ItemId: 3, ItemNum: 500 }, { ItemId: 2, ItemNum: 5 }];
  }

  // ================= 宗门灵气 =================
  function lingqiState(s) {
    const nowSec = Math.floor(C.now() / 1000);
    const st = C.stateFor(s, "lingqi", function () {
      return {
        unlocked: [],
        gained: 100,
        used: 0,
        lingqiPoint: 100,
        lastTick: nowSec,
        effectMap: {}
      };
    });
    if (!Array.isArray(st.unlocked)) st.unlocked = [];
    if (!st.effectMap || typeof st.effectMap !== "object") st.effectMap = {};
    const now = Math.floor(C.now() / 1000);
    const elapsed = Math.max(0, now - num(st.lastTick, now));
    if (elapsed > 0) {
      const gain = Math.floor(elapsed / 60);
      if (gain > 0) {
        st.lingqiPoint = num(st.lingqiPoint) + gain;
        st.gained = num(st.gained) + gain;
      }
      st.lastTick = now;
    }
    return st;
  }

  function lingqiInfoObj(s) {
    const st = lingqiState(s);
    const effect = {};
    Object.keys(st.effectMap).forEach(function (k) { effect[num(k)] = num(st.effectMap[k]); });
    st.unlocked.forEach(function (id) {
      if (!Object.prototype.hasOwnProperty.call(effect, num(id))) effect[num(id)] = 1;
    });
    return {
      UnLockBookIds: st.unlocked.map(num),
      GainedBookPoints: num(st.gained),
      UsedBookPoints: num(st.used),
      EffectMap: effect,
      LastTickTimeStampSecond: num(st.lastTick),
      CurrentLingQiPoint: num(st.lingqiPoint)
    };
  }

  // ================= 自动挂机 =================
  function autoHuntState(s) {
    const st = C.stateFor(s, "autoHunting", function () {
      return {
        minLevel: 1,
        maxLevel: 9,
        stamina: 0,
        index: 1,
        active: false,
        stopped: false,
        search: {},
        history: []
      };
    });
    if (!st.search || typeof st.search !== "object") st.search = {};
    if (!Array.isArray(st.history)) st.history = [];
    return st;
  }

  return {
    handlers: {
      // ================= 心魔 =================
      CSTryClearXinMoMonstersReq: function () {
        const s = store.get();
        const st = xinmoState(s);
        const cleared = st.monsters.length;
        const hadBuildingMonsters = (s.buildings || []).some(function (b) {
          return Array.isArray(b.monsters) && b.monsters.length > 0;
        });
        (s.buildings || []).forEach(function (b) {
          if (Array.isArray(b.monsters)) b.monsters = [];
          if (b.xinmoMonsters) b.xinmoMonsters = [];
        });
        st.monsters = [];
        st.clearedCount = num(st.clearedCount) + (cleared || 1);
        const day = C.dayKey();
        let items = [];
        if (st.lastClearDay !== day || cleared > 0 || hadBuildingMonsters) {
          items = C.grantItems(s, xinmoReward());
          st.lastClearDay = day;
          st.totalRewardCount = num(st.totalRewardCount) + items.length;
        }
        const out = [{ name: "SCTryClearXinMoMonstersResp", obj: {} }];
        if (items.length) C.pushItems(s, out);
        if (typeof api.evaluateTasks === "function") C.pushTasks(s, out);
        C.save(s);
        return out;
      },

      // ================= 宗门灵气 =================
      CSZongMenLingQiQuery: function () {
        const s = store.get();
        const info = lingqiInfoObj(s);
        C.save(s);
        return [
          { name: "SCZongMenLingQiQuery", obj: {} },
          { name: "SCZongMenLingQiInfo", obj: info }
        ];
      },

      CSZongMenLingQiUnLockBook: function (ctx, body) {
        const s = store.get();
        const st = lingqiState(s);
        const b = body || {};
        const bookId = num(b.BookId);
        const out = [];
        let items = [];
        if (bookId > 0 && st.unlocked.indexOf(bookId) < 0) {
          st.unlocked.push(bookId);
          const cost = Math.min(num(st.lingqiPoint), 10);
          st.used = num(st.used) + cost;
          st.lingqiPoint = num(st.lingqiPoint) - cost;
          st.effectMap[String(bookId)] = 1;
          st.lastTick = Math.floor(C.now() / 1000);
          // 解锁宗门灵气书后给予少量修行奖励，保证面板有可感知反馈
          items = C.grantItems(s, [{ ItemId: 2, ItemNum: 5 }, { ItemId: 3, ItemNum: 200 }]);
          if (items.length) C.pushItems(s, out);
        }
        C.save(s);
        out.unshift({
          name: "SCZongMenLingQiUnLockBook",
          obj: { Items: items }
        });
        out.push({ name: "SCZongMenLingQiInfo", obj: lingqiInfoObj(s) });
        return out;
      },

      // ================= 自动挂机 / 自动讨伐 =================
      CSAutoHuntingSet: function (ctx, body) {
        const s = store.get();
        const st = autoHuntState(s);
        const b = body || {};
        let minLevel = num(b.MinLevel, num(st.minLevel, 1));
        let maxLevel = num(b.MaxLevel, num(st.maxLevel, 9));
        if (minLevel > maxLevel) {
          const tmp = minLevel; minLevel = maxLevel; maxLevel = tmp;
        }
        st.minLevel = Math.max(1, minLevel);
        st.maxLevel = Math.max(st.minLevel, maxLevel);
        st.stamina = Math.max(0, num(b.Stamina, num(st.stamina)));
        st.active = true;
        st.stopped = false;
        st.index = num(st.index, 1) || 1;
        C.save(s);
        return [{ name: "SCAutoHuntingSet", obj: { Result: true } }];
      },

      CSAutoHuntingStop: function (ctx, body) {
        const s = store.get();
        const st = autoHuntState(s);
        const b = body || {};
        const idx = num(b.AutoHuntingIndex, num(st.index, 1)) || 1;
        if (b.StopAll || num(b.AutoHuntingIndex) === num(st.index) || !num(b.AutoHuntingIndex)) {
          st.active = false;
          st.stopped = true;
        }
        C.save(s);
        return [{ name: "SCAutoHuntingArmyReturn", obj: { AutoHuntingIndex: idx } }];
      },

      CSAutoSearchKillReq: function (ctx, body) {
        const s = store.get();
        const st = autoHuntState(s);
        const b = body || {};
        st.search = {
          BattleFormationId: num(b.BattleFormationId),
          AutoUseEnergy: !!b.AutoUseEnergy,
          MinSoldierPercent: num(b.MinSoldierPercent),
          KillType: num(b.KillType),
          SearchId: num(b.SearchId),
          SearchLevel: num(b.SearchLevel),
          TargetAttackTimes: num(b.TargetAttackTimes),
          IsFirstSearchKill: !!b.IsFirstSearchKill,
          updatedAt: C.now()
        };
        st.active = true;
        st.stopped = false;
        st.history.unshift({
          SearchId: num(b.SearchId),
          SearchLevel: num(b.SearchLevel),
          TargetAttackTimes: num(b.TargetAttackTimes),
          Time: C.now()
        });
        if (st.history.length > 30) st.history.length = 30;
        C.save(s);
        return [{ name: "SCAutoSearchKillResp", obj: { Result: 1 } }];
      }
    },
    responseNames: {
      CSAutoHuntingStop: "SCAutoHuntingArmyReturn",
      CSZongMenLingQiQuery: "SCZongMenLingQiQuery"
    }
  };
};
