"use strict";
/* 心魔清理 / 宗门灵气 / 自动挂机 / 训练场 / 斗法台 / 关卡剧情与通关奖励 / 科技阶段 */

const battleStage = require("./battle_stage");

module.exports = function createMiscHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function rawConstant() {
    try {
      const rows = C.table("constant_tbconstant");
      return rows[0] || {};
    } catch (e) {
      return {};
    }
  }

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

  // ================= 训练场 =================
  function trainingLevel(s) {
    let lv = 0;
    [31001, 31002, 31003, 31004].forEach(function (id) {
      try {
        const value = typeof api.buildingLevel === "function" ? num(api.buildingLevel(s, id)) : 0;
        if (value > lv) lv = value;
      } catch (e) {}
    });
    return lv;
  }

  function trainingState(s) {
    if (!s.trainingGround || typeof s.trainingGround !== "object") s.trainingGround = {};
    const st = s.trainingGround;
    const lv = trainingLevel(s);
    if (!Number.isFinite(Number(st.level)) || Number(st.level) < 0) st.level = lv;
    if (lv > num(st.level)) st.level = lv;
    if (!Number.isFinite(Number(st.count))) st.count = 0;
    if (!Number.isFinite(Number(st.offlineTime))) st.offlineTime = 0;
    if (!Number.isFinite(Number(st.lastUpdateOfflineTime))) {
      st.lastUpdateOfflineTime = num(st.lastOfflineAt, C.now());
    }
    if (typeof st.bossDead !== "boolean") st.bossDead = false;
    if (!st.fairyMadTime || typeof st.fairyMadTime !== "object") st.fairyMadTime = {};
    if (!st.sjdAttrs || typeof st.sjdAttrs !== "object") st.sjdAttrs = {};
    if (!st.drops || typeof st.drops !== "object") st.drops = {};
    if (!(num(st.nextUniqueId) > 0)) st.nextUniqueId = 1;
    if (!Number.isFinite(Number(st.addDayCount))) st.addDayCount = 0;
    const day = C.dayKey();
    if (st.addDayKey !== day) {
      st.addDayKey = day;
      st.addDayCount = 0;
    }
    const now = C.now();
    const last = num(st.lastUpdateOfflineTime, now);
    if (now > last) {
      const elapsed = now - last;
      st.offlineTime = num(st.offlineTime) + Math.floor(elapsed / 1000);
      const cycles = Math.floor(elapsed / 60000);
      const maxCount = Math.max(1, num(st.level, 0) * 5 || 10);
      if (cycles > 0 && num(st.count) < maxCount) {
        st.count = Math.min(maxCount, num(st.count) + cycles);
      }
      st.lastUpdateOfflineTime = now;
    }
    if (!Number.isFinite(Number(st.count))) st.count = 0;
    st.systemOpen = num(st.level) > 0;
    return st;
  }

  function trainingMapObj(map) {
    const out = {};
    Object.keys(map || {}).forEach(function (k) {
      const v = num(map[k]);
      if (v !== 0) out[Number(k)] = v;
    });
    return out;
  }

  function trainingInfoObj(st) {
    return {
      Level: num(st.level),
      CurrentCount: num(st.count),
      OfflineTime: num(st.offlineTime),
      BossDead: !!st.bossDead,
      FairyMadTime: trainingMapObj(st.fairyMadTime),
      LastUpdateOfflineTime: num(st.lastUpdateOfflineTime),
      SjdAttrs: trainingMapObj(st.sjdAttrs),
      SystemOpen: !!st.systemOpen
    };
  }

  function barrierRow(stageId) {
    const id = num(stageId);
    if (!(id > 0)) return null;
    try {
      if (api.config && typeof api.config.barrierRow === "function") {
        const row = api.config.barrierRow(id);
        if (row) return row;
      }
    } catch (e) {}
    return C.table("barrier_tbbarrier").find(function (r) { return num(r && r.id) === id; }) || null;
  }

  function trainingDropRewards(s, addCount) {
    const stageId = num(s.battle && s.battle.stage, 1001) || 1001;
    const row = barrierRow(stageId) || barrierRow(1001);
    if (!row) return [];
    let base = C.pairsToItems(row.offline_rewards || []);
    if (!base.length) base = C.pairsToItems(row.rewards || []);
    return base.map(function (it) {
      return { ItemId: it.ItemId, ItemNum: it.ItemNum * Math.max(1, addCount) };
    }).filter(function (it) { return it.ItemId > 0 && it.ItemNum > 0; });
  }

  // ================= 斗法台（Fight*） =================
  function arenaScore(s) {
    if (!s.arena || typeof s.arena !== "object") s.arena = { score: 1000, rank: 1, attacks: 5, wins: 0 };
    const sc = Number(s.arena.score);
    if (!Number.isFinite(sc) || sc <= 0) s.arena.score = 1000;
    return Number(s.arena.score);
  }

  function fightState(s) {
    if (!s.fight || typeof s.fight !== "object") s.fight = {};
    const st = s.fight;
    if (!Array.isArray(st.history)) st.history = [];
    if (!Array.isArray(st.claimedRewardIds)) st.claimedRewardIds = [];
    if (!Array.isArray(st.listIds)) st.listIds = [];
    if (!Number.isFinite(Number(st.maxScore))) st.maxScore = arenaScore(s);
    if (num(st.maxScore) < arenaScore(s)) st.maxScore = arenaScore(s);
    if (!Number.isFinite(Number(st.winCount))) st.winCount = 0;
    if (!Number.isFinite(Number(st.fightCount))) st.fightCount = 0;
    if (!Number.isFinite(Number(st.openedAt))) st.openedAt = 0;
    if (!Number.isFinite(Number(st.lastRefreshMs))) st.lastRefreshMs = 0;
    return st;
  }

  function fightInfoObj(s) {
    const st = fightState(s);
    let hasGetRewardId = 0;
    st.claimedRewardIds.forEach(function (id) { hasGetRewardId = Math.max(hasGetRewardId, num(id)); });
    return {
      SeasionId: 1,
      CurScore: arenaScore(s),
      MaxScore: Math.max(arenaScore(s), num(st.maxScore)),
      HasGetRewardId: hasGetRewardId
    };
  }

  function fightRankRows() {
    const states = C.allStates(50).filter(function (st) { return st && st.player; });
    const rows = states.map(function (st) {
      const sc = (() => {
        if (!st.arena || typeof st.arena !== "object") return 1000;
        const v = Number(st.arena.score);
        return Number.isFinite(v) && v > 0 ? v : 1000;
      })();
      const ldr = num(st.arena && st.arena.rank) || 0;
      return { state: st, roleId: num(st.player.roleId), score: sc, lastDayRank: ldr };
    }).sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.roleId - b.roleId;
    });
    return rows.map(function (r, i) {
      return {
        CurRank: i + 1,
        CurScore: r.score,
        LastDayRank: r.lastDayRank || (i + 1),
        RoleSimple: C.roleSimple(r.state, { Score: r.score })
      };
    });
  }

  function fightOpponents(s) {
    const selfId = num(s.player && s.player.roleId);
    const rows = fightRankRows().filter(function (r) {
      return num(r.RoleSimple && r.RoleSimple.RoleId) !== selfId;
    });
    return rows.map(function (r) {
      return {
        CurScore: r.CurScore,
        RoleSimple: r.RoleSimple,
        Rank: r.CurRank
      };
    });
  }

  function fightHistoryStore(s) {
    const st = fightState(s);
    return st.history;
  }

  function storeBattleRecord(s, recordId, payload) {
    if (!s.battleRecords || typeof s.battleRecords !== "object") s.battleRecords = {};
    const id = String(recordId || "");
    if (!id) return;
    if (Buffer.isBuffer(payload) || payload instanceof Uint8Array) {
      s.battleRecords[id] = {
        createdAt: C.now(),
        encoding: "proto",
        data: Buffer.from(payload).toString("base64")
      };
    } else {
      s.battleRecords[id] = {
        createdAt: C.now(),
        data: typeof payload === "string" ? payload : JSON.stringify(payload || {})
      };
    }
    const keys = Object.keys(s.battleRecords);
    if (keys.length > 50) {
      keys.sort(function (a, b) { return num(s.battleRecords[a].createdAt) - num(s.battleRecords[b].createdAt); });
      while (keys.length > 50) {
        const k = keys.shift();
        delete s.battleRecords[k];
      }
    }
  }

  function battleRecordBytes(rec) {
    if (!rec || rec.data === undefined || rec.data === null) return Buffer.alloc(0);
    if (rec.encoding === "proto") {
      try { return Buffer.from(String(rec.data || ""), "base64"); } catch (e) { return Buffer.alloc(0); }
    }
    if (Buffer.isBuffer(rec.data)) return Buffer.from(rec.data);
    if (rec.data && rec.data.type === "Buffer" && Array.isArray(rec.data.data)) return Buffer.from(rec.data.data);
    return Buffer.from(String(rec.data), "utf8");
  }

  function battleStageInfo(s) {
    // Delegate to the shared canonical serializer so pve_misc (boss story /
    // boss stage reward) and handlers.js never diverge on BattleStageStruct.
    return battleStage.buildInfo(s);
  }

  function techStageRows() {
    return C.table("gongfa_tbsection");
  }

  function ensureTech(s) {
    if (!s.technology || typeof s.technology !== "object") s.technology = { nodes: {}, stages: {} };
    if (!s.technology.nodes || typeof s.technology.nodes !== "object") s.technology.nodes = {};
    if (!s.technology.stages || typeof s.technology.stages !== "object") s.technology.stages = {};
    return s.technology;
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
      },

      // ================= 训练场 =================
      CSTraningGroundAddCountReq: function (ctx, body) {
        const s = store.get();
        const st = trainingState(s);
        const b = body || {};
        const add = Math.floor(num(b.AddCount));
        const info = trainingInfoObj(st);
        const emptyDrops = { UniqueId: 0, Rewards: [] };
        if (!st.systemOpen || !(add >= 1) || add > 10) {
          return [{ name: "SCTraningGroundAddCountResp", obj: { Info: info, Drops: emptyDrops } }];
        }
        if (num(st.addDayCount) + add > 50) {
          return [{ name: "SCTraningGroundAddCountResp", obj: { Info: info, Drops: emptyDrops } }];
        }
        const maxCount = Math.max(1, num(st.level, 1) * 5);
        if (num(st.count) + add > maxCount) {
          return [{ name: "SCTraningGroundAddCountResp", obj: { Info: info, Drops: emptyDrops } }];
        }
        // 真实消耗灵玉（item 2）：每次增加次数消耗 10 灵玉。
        const cost = add * 10;
        if (!C.consumeItem(s, 2, cost)) {
          return [{ name: "SCTraningGroundAddCountResp", obj: { Info: info, Drops: emptyDrops } }];
        }
        st.count = num(st.count) + add;
        st.addDayCount = num(st.addDayCount) + add;
        const rewards = trainingDropRewards(s, add);
        const uniqueId = num(st.nextUniqueId, 1);
        st.nextUniqueId = uniqueId + 1;
        st.drops[String(uniqueId)] = rewards;
        C.save(s);
        return [{
          name: "SCTraningGroundAddCountResp",
          obj: {
            Info: trainingInfoObj(st),
            Drops: { UniqueId: uniqueId, Rewards: rewards }
          }
        }];
      },

      CSGetTrainingGroundRewardReq: function (ctx, body) {
        const s = store.get();
        const st = trainingState(s);
        const uid = num(body && body.UniqueId);
        const rewardList = uid > 0 && st.drops ? st.drops[String(uid)] : null;
        if (!Array.isArray(rewardList) || !rewardList.length) {
          return [{ name: "SCGetTrainingGroundRewardResp", obj: { UniqueId: uid, Items: [] } }];
        }
        delete st.drops[String(uid)];
        const granted = C.grantItems(s, rewardList);
        const out = [{ name: "SCGetTrainingGroundRewardResp", obj: { UniqueId: uid, Items: granted } }];
        if (granted.length) C.pushItems(s, out);
        C.save(s);
        return out;
      },

      // ================= 斗法台（Fight） =================
      CSFightInfoReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const roleId = num(body && body.RoleId) || selfId;
        let info;
        if (roleId === selfId) {
          info = fightInfoObj(s);
        } else {
          const other = C.allStates(50).find(function (x) { return num(x.player && x.player.roleId) === roleId; });
          if (other) {
            const sc = arenaScoreOfState(C, roleId);
            const f = other.fight && typeof other.fight === "object" ? other.fight : {};
            let has = 0;
            if (Array.isArray(f.claimedRewardIds)) {
              f.claimedRewardIds.forEach(function (id) { has = Math.max(has, num(id)); });
            }
            info = {
              SeasionId: 1,
              CurScore: sc,
              MaxScore: Math.max(sc, num(f.maxScore)),
              HasGetRewardId: has
            };
          } else {
            info = { SeasionId: 1, CurScore: 0, MaxScore: 0, HasGetRewardId: 0 };
          }
        }
        return [{
          name: "SCFightInfoResp",
          obj: { RoleId: roleId, FightInfo: info, RankList: fightRankRows() }
        }];
      },

      CSOpenFightReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const roleId = num(body && body.RoleId) || selfId;
        const st = fightState(s);
        if (roleId !== selfId) {
          return [{
            name: "SCOpenFightResp",
            obj: { RoleId: roleId, FightInfo: fightInfoObj(s), RankList: fightRankRows() }
          }];
        }
        const opponents = fightOpponents(s);
        st.listIds = opponents.map(function (o) { return num(o.RoleSimple && o.RoleSimple.RoleId); }).filter(function (n) { return n > 0; });
        st.openedAt = C.now();
        st.lastRefreshMs = C.now();
        C.save(s);
        return [{
          name: "SCOpenFightResp",
          obj: { RoleId: selfId, FightInfo: fightInfoObj(s), RankList: fightRankRows() }
        }];
      },

      CSFightListReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const roleId = num(body && body.RoleId) || selfId;
        const st = fightState(s);
        let list = fightOpponents(s);
        if (body && body.IsRefresh) {
          st.lastRefreshMs = C.now();
          st.refreshCount = num(st.refreshCount) + 1;
          if (list.length > 1) {
            const shift = num(st.refreshCount) % list.length;
            list = list.slice(shift).concat(list.slice(0, shift));
          }
          C.save(s);
        }
        return [{
          name: "SCFightListResp",
          obj: { RoleId: roleId, FightListRoleInfo: list }
        }];
      },

      CSEndFightReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const b = body || {};
        const reqRoleId = num(b.RoleId);
        const targetId = num(b.TargetId);
        const result = num(b.Result);
        const st = fightState(s);
        const fail = function () {
          return [{
            name: "SCEndFightResp",
            obj: {
              RoleId: reqRoleId || selfId,
              TargetId: targetId,
              Result: 0,
              FightInfo: fightInfoObj(s),
              CurRank: 0,
              RewardList: [],
              TargetRank: 0,
              TargetScore: 0,
              TargetCombat: 0,
              BattleReportUrl: ""
            }
          }];
        };
        if (reqRoleId > 0 && reqRoleId !== selfId) return fail();
        if (result !== 1 && result !== 2) return fail();
        if (!(targetId > 0) || targetId === selfId) return fail();
        const now = C.now();
        if (!(num(st.openedAt) > 0) || now - num(st.openedAt) > 30 * 60 * 1000) return fail();
        if (st.listIds.length && st.listIds.indexOf(targetId) < 0) return fail();
        const targetEntry = C.allStates(50).find(function (x) {
          return num(x.player && x.player.roleId) === targetId;
        }) || null;
        if (!targetEntry) return fail();
        const constant = rawConstant();
        const ticketCfg = Array.isArray(constant.challenge_ticket_cost) && constant.challenge_ticket_cost.length
          ? constant.challenge_ticket_cost[0] : [20, 1];
        const ticketItem = num(Array.isArray(ticketCfg) ? ticketCfg[0] : ticketCfg, 20) || 20;
        const ticketCost = Math.max(1, num(Array.isArray(ticketCfg) ? ticketCfg[1] : 1, 1) || 1);
        if (!C.consumeItem(s, ticketItem, ticketCost)) return fail();
        const scoreBefore = arenaScore(s);
        const delta = result === 1 ? 10 : -5;
        const after = Math.max(0, scoreBefore + delta);
        s.arena.score = after;
        st.maxScore = Math.max(num(st.maxScore), after);
        st.fightCount = num(st.fightCount) + 1;
        if (result === 1) st.winCount = num(st.winCount) + 1;
        if (!s.counters || typeof s.counters !== "object") s.counters = {};
        s.counters.arenaBattles = num(s.counters.arenaBattles) + 1;
        const targetScore = arenaScoreOfState(C, targetId);
        const targetCombat = Math.max(1, Math.round(typeof api.playerCombatScore === "function" ? num(api.playerCombatScore(targetEntry)) : 1));
        const reportId = "fight-" + targetId + "-" + now;
        const selfName = (s.player && s.player.name) || "道友";
        const targetName = (targetEntry.player && targetEntry.player.name) || "道友";
        const record = {
          ChallengeTime: now,
          Result: result === 1 ? 1 : 0,
          RoleInfo: {
            RoleId: selfId,
            Name: selfName,
            Icon: "",
            CombatScore: Math.max(1, Math.round(typeof api.playerCombatScore === "function" ? num(api.playerCombatScore(s)) : 1)),
            ChangeScore: delta,
            ProfessionId: num(s.player.professionId, 1) || 1,
            SkinList: [],
            FairyCurrentSkin: {},
            PbRoleLookStruct: {}
          },
          TargetInfo: {
            RoleId: targetId,
            Name: targetName,
            Icon: "",
            CombatScore: targetCombat,
            ChangeScore: -delta,
            ProfessionId: num(targetEntry.player.professionId, 1) || 1,
            SkinList: [],
            FairyCurrentSkin: {},
            PbRoleLookStruct: {}
          },
          BattleReportUrl: reportId,
          RevengeCnt: 0
        };
        st.history.unshift(record);
        if (st.history.length > 50) st.history.length = 50;
        storeBattleRecord(s, reportId, {
          type: "fight",
          attacker: selfId,
          target: targetId,
          result: result === 1 ? 1 : 0,
          scoreBefore: scoreBefore,
          scoreAfter: after,
          history: String(b.Histroy || "").slice(0, 500),
          time: now
        });
        st.openedAt = 0;
        const rankRows = fightRankRows();
        const selfIdx = rankRows.findIndex(function (r) { return num(r.RoleSimple && r.RoleSimple.RoleId) === selfId; });
        const targetIdx = rankRows.findIndex(function (r) { return num(r.RoleSimple && r.RoleSimple.RoleId) === targetId; });
        const curRank = selfIdx >= 0 ? selfIdx + 1 : rankRows.length + 1;
        s.arena.rank = curRank;
        const out = [{
          name: "SCEndFightResp",
          obj: {
            RoleId: selfId,
            TargetId: targetId,
            Result: result,
            FightInfo: fightInfoObj(s),
            CurRank: curRank,
            RewardList: [],
            TargetRank: targetIdx >= 0 ? targetIdx + 1 : targetScore > 0 ? rankRows.length + 1 : 0,
            TargetScore: targetScore,
            TargetCombat: targetCombat,
            BattleReportUrl: reportId
          }
        }];
        if (typeof api.evaluateTasks === "function") {
          const changed = api.evaluateTasks(s);
          if (changed && changed.length && typeof api.taskChangedPush === "function") {
            const push = api.taskChangedPush(s, changed);
            if (push) out.push(push);
          }
        }
        C.save(s);
        return out;
      },

      CSGetFightRewardReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const b = body || {};
        const roleId = num(b.RoleId) || selfId;
        const rewardId = num(b.RewardId);
        const st = fightState(s);
        if (roleId !== selfId || !(rewardId > 0) || st.claimedRewardIds.indexOf(rewardId) >= 0) {
          return [{
            name: "SCGetFightRewardResp",
            obj: { RoleId: roleId, RewardId: rewardId, FightInfo: fightInfoObj(s) }
          }];
        }
        const rows = C.table("gvg_doufa_stage_reward_tbgvgdoufastagereward");
        let row = rows.find(function (r) { return num(r && r.id) === rewardId; }) || null;
        if (!row) {
          row = rows.find(function (r) { return r && num(r.attace_time) === rewardId; }) || null;
        }
        if (!row) {
          return [{
            name: "SCGetFightRewardResp",
            obj: { RoleId: roleId, RewardId: rewardId, FightInfo: fightInfoObj(s) }
          }];
        }
        const need = Math.max(1, num(row.attace_time, 1));
        if (num(st.fightCount) < need) {
          return [{
            name: "SCGetFightRewardResp",
            obj: { RoleId: roleId, RewardId: rewardId, FightInfo: fightInfoObj(s) }
          }];
        }
        const canonicalId = num(row.id) || rewardId;
        if (st.claimedRewardIds.indexOf(canonicalId) < 0) st.claimedRewardIds.push(canonicalId);
        const items = C.grantItems(s, row.reward);
        const out = [{
          name: "SCGetFightRewardResp",
          obj: { RoleId: roleId, RewardId: canonicalId, FightInfo: fightInfoObj(s) }
        }];
        if (items.length) C.pushItems(s, out);
        C.save(s);
        return out;
      },

      CSFightHistroyReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const b = body || {};
        const roleId = num(b.RoleId) || selfId;
        const cnt = Math.max(1, Math.min(50, num(b.Cnt, 20) || 20));
        let st = s;
        if (roleId !== selfId) {
          const other = C.allStates(50).find(function (x) { return num(x.player && x.player.roleId) === roleId; });
          if (!other) {
            return [{ name: "SCFightHistroyResp", obj: { RoleId: roleId, Records: [] } }];
          }
          st = other;
        }
        const history = fightHistoryStore(st).slice(0, cnt);
        return [{
          name: "SCFightHistroyResp",
          obj: { RoleId: roleId, Records: history }
        }];
      },

      // ================= 战斗录像 / 关卡剧情与通关奖励 / 科技阶段 =================
      CSGetBattleRecordReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const b = body || {};
        const roleId = num(b.RoleId) || selfId;
        const recordId = String(b.RecordId || "");
        let target = s;
        if (roleId !== selfId) {
          const other = C.allStates(50).find(function (x) { return num(x.player && x.player.roleId) === roleId; });
          if (other) target = other;
          else return [{ name: "SCGetBattleRecordResp", obj: { RoleId: roleId, RecordId: recordId, RecordData: Buffer.alloc(0) } }];
        }
        const rec = target.battleRecords && recordId ? target.battleRecords[recordId] : null;
        const data = battleRecordBytes(rec);
        return [{
          name: "SCGetBattleRecordResp",
          obj: { RoleId: roleId, RecordId: recordId, RecordData: data }
        }];
      },

      CSGetBattleRecordReqV2: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const b = body || {};
        const roleId = num(b.RoleId) || selfId;
        const ids = Array.isArray(b.MultiRecordIds) ? b.MultiRecordIds.map(String) : [];
        let target = s;
        if (roleId !== selfId) {
          const other = C.allStates(50).find(function (x) { return num(x.player && x.player.roleId) === roleId; });
          target = other || null;
        }
        const datas = ids.map(function (id) {
          const rec = target && target.battleRecords ? target.battleRecords[id] : null;
          return battleRecordBytes(rec);
        });
        return [{
          name: "SCGetBattleRecordRespV2",
          obj: { RoleId: roleId, MultiRecordIds: ids, MultiRecordDatas: datas }
        }];
      },

      CSWatchBossStoryReq: function (ctx, body) {
        const s = store.get();
        const stageId = num(body && body.StageId);
        const row = barrierRow(stageId);
        if (!s.battle || typeof s.battle !== "object") s.battle = { open: true, stage: 1001, pass: 0 };
        if (!Array.isArray(s.battle.bossStory)) s.battle.bossStory = [];
        if (row && s.battle.bossStory.indexOf(stageId) < 0) {
          s.battle.bossStory.push(stageId);
          C.save(s);
        }
        return [{
          name: "SCWatchBossStoryResp",
          obj: { StageId: stageId, BattleStageInfo: battleStageInfo(s) }
        }];
      },

      CSGetBossStageRewardReq: function (ctx, body) {
        const s = store.get();
        const stageId = num(body && body.StageId);
        const row = barrierRow(stageId);
        if (!s.battle || typeof s.battle !== "object") s.battle = { open: true, stage: 1001, pass: 0 };
        if (!Array.isArray(s.battle.rewardedBossStageIds)) s.battle.rewardedBossStageIds = [];
        let rewards = [];
        const passed = num(s.battle.pass) >= stageId && stageId > 0;
        if (row && passed && s.battle.rewardedBossStageIds.indexOf(stageId) < 0) {
          const planned = C.pairsToItems(row.rewards || []);
          if (planned.length) {
            rewards = C.grantItems(s, planned);
            s.battle.rewardedBossStageIds.push(stageId);
            C.save(s);
            const out = [{
              name: "SCGetBossStageRewardResp",
              obj: { StageId: stageId, Rewards: rewards, BattleStageInfo: battleStageInfo(s) }
            }];
            if (rewards.length) C.pushItems(s, out);
            return out;
          }
        }
        return [{
          name: "SCGetBossStageRewardResp",
          obj: { StageId: stageId, Rewards: rewards, BattleStageInfo: battleStageInfo(s) }
        }];
      },

      CSTechnologyStageActiveReq: function (ctx, body) {
        const s = store.get();
        const selfId = num(s.player.roleId);
        const b = body || {};
        const roleId = num(b.RoleId) || selfId;
        const cfgStageId = num(b.CfgStageId);
        const fail = function () {
          return [{
            name: "SCTechnologyStageActiveResp",
            obj: { RoleId: roleId, Technology: { CfgStageId: cfgStageId, IsActive: false } }
          }];
        };
        if (roleId !== selfId || !(cfgStageId > 0)) return fail();
        const sections = techStageRows();
        if (sections.length && !sections.some(function (r) { return num(r && r.section_id) === cfgStageId; })) {
          return fail();
        }
        const tech = ensureTech(s);
        Object.keys(tech.stages).forEach(function (k) {
          if (tech.stages[k] && typeof tech.stages[k] === "object") tech.stages[k].isActive = false;
        });
        tech.stages[String(cfgStageId)] = { cfgStageId: cfgStageId, isActive: true };
        C.save(s);
        return [{
          name: "SCTechnologyStageActiveResp",
          obj: { RoleId: selfId, Technology: { CfgStageId: cfgStageId, IsActive: true } }
        }];
      }
    },
    responseNames: {
      CSAutoHuntingStop: "SCAutoHuntingArmyReturn",
      CSZongMenLingQiQuery: "SCZongMenLingQiQuery",
      CSGetBattleRecordReqV2: "SCGetBattleRecordRespV2"
    }
  };
};

function arenaScoreOfState(C, roleId) {
  try {
    const st = C.allStates(50).find(function (x) {
      return Number(x && x.player && x.player.roleId) === Number(roleId);
    });
    if (!st) return 0;
    const v = Number(st.arena && st.arena.score);
    return Number.isFinite(v) && v > 0 ? v : 1000;
  } catch (e) {
    return 0;
  }
}
