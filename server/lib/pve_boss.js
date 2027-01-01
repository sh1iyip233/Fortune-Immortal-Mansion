"use strict";
/* 世界 Boss 扩展：金 Boss / GVE Boss / HD Boss / 扫荡 */

module.exports = function createBossHandlers(api, C) {
  const store = C.store;
  const num = C.num;
  const SWEEP_STAMINA_ITEM_ID = 15;
  const SWEEP_STAMINA_COST = 5;
  const SWEEP_DAILY_LIMIT = 3;

  function rangeMet(range, value) {
    if (!Array.isArray(range) || !range.length) return false;
    const min = num(range[0]);
    const max = range.length > 1 ? num(range[1]) : -1;
    if (value < min) return false;
    if (max > 0 && value > max) return false;
    return true;
  }

  function bossCfgRow(idx) {
    const rows = C.table("slg_boss_tbslgboss");
    if (!rows.length) return null;
    return rows[Math.abs(num(idx)) % rows.length];
  }

  function goldenState(s) {
    const now = C.now();
    const st = C.stateFor(s, "goldenBoss", function () {
      const rows = C.table("slg_boss_tbslgboss");
      const bosses = [];
      const src = rows.length ? rows.slice(0, 3) : [{ boss_id: 10101 }];
      src.forEach(function (row, i) {
        bosses.push({
          Vwid: num(s.player.roleId) * 10 + i + 1,
          NodeId: 810000 + i + 1,
          BossId: num(row.boss_id, 10101 + i),
          SpawnPosX: 40 + i * 7,
          SpawnPosY: 60 + i * 5,
          AttackedMark: false,
          FinderRoleId: num(s.player.roleId),
          DisappearTimeMs: now + 6 * 3600 * 1000,
          FindTimeMs: now,
          FinderName: s.player.name || "道友"
        });
      });
      return { bosses: bosses, actRecords: [], damage: {}, selfScore: 0, rewardedIds: [] };
    });
    if (!Array.isArray(st.bosses)) st.bosses = [];
    if (!Array.isArray(st.actRecords)) st.actRecords = [];
    if (!st.damage || typeof st.damage !== "object") st.damage = {};
    if (!Array.isArray(st.rewardedIds)) st.rewardedIds = [];
    return st;
  }

  function goldenSnapshot(st, s) {
    return st.bosses.map(function (b) {
      return {
        Vwid: num(b.Vwid),
        NodeId: num(b.NodeId),
        BossId: num(b.BossId),
        SpawnPosX: num(b.SpawnPosX),
        SpawnPosY: num(b.SpawnPosY),
        AttackedMark: !!b.AttackedMark,
        FinderRoleId: num(b.FinderRoleId),
        DisappearTimeMs: num(b.DisappearTimeMs),
        FindTimeMs: num(b.FindTimeMs),
        FinderName: b.FinderName || (s.player.name || "道友")
      };
    });
  }

  function goldenActRecords(st, s) {
    if (!st.actRecords.length) {
      return [{
        BossLevel: 1,
        FinderRoleId: num(s.player.roleId),
        FinderRoleName: s.player.name || "道友",
        FindTimeMs: num(st.bosses[0] && st.bosses[0].FindTimeMs) || C.now(),
        BeforeKillCnt: 0,
        RecordType: 1,
        FinderRoleInfo: C.roleSimple(s)
      }];
    }
    return st.actRecords.slice(0, 30);
  }

  function hdState(s) {
    const st = C.stateFor(s, "hdBoss", function () {
      return { score: 0, contriScore: 0, damageScore: 0, dynamic: {}, attacks: 0 };
    });
    if (!st.dynamic || typeof st.dynamic !== "object") st.dynamic = {};
    return st;
  }

  function gveState(s) {
    const now = C.now();
    const cfg = C.firstRow("slg_boss_tbslgboss") || {};
    const st = C.stateFor(s, "gveBoss", function () {
      return {
        status: 1,
        bossId: num(cfg.boss_id, 10101) || 10101,
        hp: 1000000000,
        maxHp: 1000000000,
        totalDamage: 0,
        attackCount: 0,
        remainAttackCount: 5,
        expectedInterval: 3600,
        posX: 30,
        posY: 30,
        guildRewardRecord: 0,
        playerRewardRecords: [],
        lastUpdateMs: now,
        isInBattle: false,
        battleStartMs: 0,
        maxSoldierCount: 1000,
        currSoldierCount: 1000,
        armyId: 0,
        recallCount: 0,
        lastRecallAt: 0
      };
    });
    if (!Array.isArray(st.playerRewardRecords)) st.playerRewardRecords = [];
    if (!(num(st.maxSoldierCount) > 0)) st.maxSoldierCount = 1000;
    if (!(num(st.currSoldierCount) >= 0)) st.currSoldierCount = num(st.maxSoldierCount, 1000);
    return st;
  }

  function gveAttackerInfos(s, st) {
    const list = [];
    const seen = new Set();
    function addFrom(x, xst) {
      const rid = num(x && x.player && x.player.roleId);
      if (!(rid > 0) || seen.has(rid)) return;
      seen.add(rid);
      const maxSol = Math.max(1, num(xst.maxSoldierCount, 1000));
      list.push({
        RoleId: rid,
        ArmyId: num(xst.armyId) || rid,
        RoleName: (x.player && x.player.name) || "道友",
        ArmyCombatScore: Math.max(1, Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(x) : 1)),
        IsInBattle: !!xst.isInBattle,
        BattleStartTimeMillis: num(xst.battleStartMs),
        MaxSoldierCount: maxSol,
        CurrSoldierCount: Math.max(0, Math.min(maxSol, num(xst.currSoldierCount, maxSol))),
        HeadIcon: String((x.player && x.player.icon) || ""),
        ProfessionId: num(x.player && x.player.professionId, 1)
      });
    }
    addFrom(s, st);
    if (s && s.guild && num(s.guild.id) > 0) {
      C.allStates(30).forEach(function (other) {
        if (other === s) return;
        if (!other.guild || num(other.guild.id) !== num(s.guild.id)) return;
        if (other.pve && other.pve.gveBoss && typeof other.pve.gveBoss === "object") {
          addFrom(other, other.pve.gveBoss);
        }
      });
    }
    return list.slice(0, 20);
  }

  function gveDamageInfo(s, st) {
    let personal = num(st.totalDamage);
    let alliance = personal;
    const gb = s && s.gvgBoss;
    if (gb && typeof gb === "object") {
      let recDamage = 0;
      if (Array.isArray(gb.records)) {
        gb.records.forEach(function (r) {
          if (num(r && r.roleId) === num(s.player && s.player.roleId)) recDamage += num(r && r.damage);
        });
      }
      personal = Math.max(personal, recDamage, num(gb.totalDamage));
    }
    alliance = personal;
    if (s && s.guild && num(s.guild.id) > 0) {
      C.allStates(30).forEach(function (other) {
        if (other === s) return;
        if (!other.guild || num(other.guild.id) !== num(s.guild.id)) return;
        let otherDmg = 0;
        if (other.pve && other.pve.gveBoss) otherDmg = num(other.pve.gveBoss.totalDamage);
        if (other.gvgBoss) {
          let otherRec = 0;
          if (Array.isArray(other.gvgBoss.records)) {
            other.gvgBoss.records.forEach(function (r) {
              if (num(r && r.roleId) === num(other.player && other.player.roleId)) otherRec += num(r && r.damage);
            });
          }
          otherDmg = Math.max(otherDmg, otherRec, num(other.gvgBoss.totalDamage));
        }
        alliance += otherDmg;
      });
    }
    return { personal: personal, alliance: alliance };
  }

  function gveRankRows(r, cnt) {
    const list = [];
    if (r) {
      list.push({
        CurRank: 1,
        CurDamage: Math.max(0, num(r.totalDamage)),
        RoleSimple: C.roleSimple(r, { Score: num(r.totalDamage) })
      });
    }
    const limit = Math.max(1, Math.min(50, cnt || 20));
    return list.slice(0, limit);
  }

  return {
    handlers: {
      // ================= 金 Boss =================
      CSFetchSelfFindGoldenBossReq: function () {
        const s = store.get();
        const st = goldenState(s);
        return [{ name: "SCFetchSelfFindGoldenBossResp", obj: { BossInfos: goldenSnapshot(st, s) } }];
      },

      CSFetchGuildFindGoldenBossReq: function () {
        const s = store.get();
        const st = goldenState(s);
        const all = goldenSnapshot(st, s);
        // 若玩家处于仙盟中，把同仙盟成员的发现按 Boss 汇总
        C.allStates(30).forEach(function (other) {
          if (!s.guild || !other.guild || num(other.guild.id) !== num(s.guild.id)) return;
          if (num(other.player.roleId) === num(s.player.roleId)) return;
          const ost = goldenState(other);
          goldenSnapshot(ost, other).forEach(function (b) {
            if (!all.some(function (x) { return num(x.NodeId) === num(b.NodeId); })) all.push(b);
          });
        });
        return [{ name: "SCFetchGuildFindGoldenBossResp", obj: { BossInfos: all } }];
      },

      CSFetchGuildGoldenBossEventReq: function () {
        const s = store.get();
        const st = goldenState(s);
        const events = goldenActRecords(st, s);
        return [{ name: "SCFetchGuildGoldenBossEventResp", obj: { ActEventInfos: events } }];
      },

      CSFetchGoldenBossDamageRankReq: function () {
        const s = store.get();
        const ranked = C.rankedStates(function (x) {
          const xs = goldenState(x);
          const rid = num(x.player.roleId);
          return num(xs.damage[String(rid)]) || num(xs.selfScore) || 0;
        }, 50);
        return [{
          name: "SCFetchGoldenBossDamageRankResp",
          obj: {
            ScoreList: ranked.map(function (x) { return x.score; }),
            RoleRankInfoList: ranked.map(function (x) { return C.roleSimple(x.state, { Score: x.score }); })
          }
        }];
      },

      // ================= HD Boss =================
      CSFetchHDBossRankReq: function () {
        const s = store.get();
        const st = hdState(s);
        const ranked = C.rankedStates(function (x) { return hdState(x).score; }, 50);
        const selfIdx = ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
        return [{
          name: "SCFetchHDBossRankResp",
          obj: {
            ScoreList: ranked.map(function (x) { return x.score; }),
            RoleRankInfoList: ranked.map(function (x) { return C.roleSimple(x.state, { Score: x.score }); }),
            SelfRoleInfo: C.roleSimple(s, { Score: num(st.score), Rank: selfIdx >= 0 ? selfIdx + 1 : 1 }),
            SelfScore: num(st.score)
          }
        }];
      },

      CSGetHDBossDynamicRankReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const type = num(b.Type, 1);
        const ranked = C.rankedStates(function (x) {
          const xs = hdState(x);
          return type === 2 ? num(xs.contriScore) : (type === 3 ? num(xs.damageScore) : num(xs.score));
        }, 50);
        const selfIdx = ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
        return [{
          name: "SCGetHDBossDynamicRankResp",
          obj: {
            Type: type,
            RankList: ranked.map(function (x) { return C.roleSimple(x.state, { Score: x.score }); }),
            SelfRank: C.roleSimple(s, { Score: ranked[selfIdx >= 0 ? selfIdx : 0] ? ranked[selfIdx >= 0 ? selfIdx : 0].score : 0, Rank: selfIdx >= 0 ? selfIdx + 1 : 1 })
          }
        }];
      },

      CSGetHDBossDynamicSelfRankReq: function () {
        const s = store.get();
        const st = hdState(s);
        return [{
          name: "SCGetHDBossDynamicSelfRankResp",
          obj: {
            SelfContriRank: 1,
            SelfContriScore: num(st.contriScore),
            SelfDamageRank: 1,
            SelfDamageScore: num(st.damageScore)
          }
        }];
      },

      CSMonsterBossSweepReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const roleId = num(s.player.roleId);
        const reqRoleId = num(b.RoleId);
        const rows = C.table("slg_boss_tbslgbossreward");
        const lvlId = num(b.BattleLvlId);
        const out = [];
        if ((reqRoleId > 0 && reqRoleId !== roleId) || !(lvlId > 0) || !rows.length || lvlId > rows.length) {
          return [{ name: "SCMonsterBossSweepResp", obj: { RoleId: roleId, Items: [] } }];
        }
        const st = C.stateFor(s, "monsterBossSweep", function () {
          return { dayKey: C.dayKey(), count: 0, sweptLevels: {} };
        });
        if (!st.sweptLevels || typeof st.sweptLevels !== "object") st.sweptLevels = {};
        const today = C.dayKey();
        if (st.dayKey !== today) {
          st.dayKey = today;
          st.count = 0;
          st.sweptLevels = {};
        }
        if (num(st.count) >= SWEEP_DAILY_LIMIT || st.sweptLevels[String(lvlId)]) {
          return [{ name: "SCMonsterBossSweepResp", obj: { RoleId: roleId, Items: [] } }];
        }
        if (!C.consumeItem(s, SWEEP_STAMINA_ITEM_ID, SWEEP_STAMINA_COST)) {
          return [{ name: "SCMonsterBossSweepResp", obj: { RoleId: roleId, Items: [] } }];
        }
        const row = rows[lvlId - 1] || null;
        let rewards = [];
        if (row) {
          rewards = C.pairsToItems(row.reward || row.reward_list || []);
        }
        if (!rewards.length) rewards = [{ ItemId: 3, ItemNum: 500 }, { ItemId: 4, ItemNum: 100 }];
        const items = C.grantItems(s, rewards);
        st.count = num(st.count) + 1;
        st.sweptLevels[String(lvlId)] = true;
        if (items.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({
          name: "SCMonsterBossSweepResp",
          obj: { RoleId: roleId, Items: items }
        });
        return out;
      },

      // ================= GVE Boss =================
      CSGveBossInfoReq: function () {
        const s = store.get();
        const st = gveState(s);
        return [{
          name: "SCNotifyClientGveBossMessage",
          obj: {
            Status: num(st.status, 1),
            BossId: num(st.bossId, 10101),
            Postion: { X: num(st.posX, 30), Y: num(st.posY, 30), Vwid: num(s.player.roleId) },
            nextTimeInterval: num(st.expectedInterval, 3600),
            RemainAttackCount: num(st.remainAttackCount),
            CanJoin: num(st.remainAttackCount) > 0 && num(st.status, 1) === 1
          }
        }];
      },

      CSGveBossRankListReq: function (ctx, body) {
        const s = store.get();
        const st = gveState(s);
        const b = body || {};
        const specs = C.allStates(30).map(function (x) {
          const xs = gveState(x);
          return { state: x, damage: num(xs.totalDamage) };
        }).sort(function (a, bb) { return bb.damage - a.damage; });
        const selfIdx = specs.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
        const rankList = specs.map(function (x, i) {
          return {
            CurRank: i + 1,
            CurDamage: x.damage,
            RoleSimple: C.roleSimple(x.state, { Score: x.damage })
          };
        });
        const limit = Math.max(1, Math.min(50, num(b.Cnt, 20)));
        const selfRank = selfIdx >= 0 ? {
          CurRank: selfIdx + 1,
          CurDamage: num(st.totalDamage),
          RoleSimple: C.roleSimple(s, { Score: num(st.totalDamage) })
        } : gveRankRows(s, 1)[0];
        return [{
          name: "SCGveBossRankListResp",
          obj: {
            RoleId: num(b.RoleId) || num(s.player.roleId),
            TotalDamage: num(st.totalDamage),
            RankList: rankList.slice(0, limit),
            SelfRank: selfRank
          }
        }];
      },

      CSGveBossGetGuildRewardReq: function (ctx, body) {
        const s = store.get();
        const st = gveState(s);
        const b = body || {};
        const ids = Array.isArray(b.RewardIdList) ? b.RewardIdList.map(num).filter(function (n) { return n > 0; }) : [];
        const rows = C.table("gvg_alliance_boss_tbguildbossrank");
        const dmg = gveDamageInfo(s, st);
        const grant = [];
        const list = ids.length ? ids : [num(rows[0] && rows[0].id) || 10001];
        let claimedAny = false;
        list.forEach(function (rid) {
          if (st.playerRewardRecords.indexOf(rid) >= 0) return;
          const row = rows.find(function (r) { return num(r.id) === rid; }) || null;
          if (!row) return;
          const singleOk = rangeMet(row.single_damage, dmg.personal);
          const allianceOk = rangeMet(row.alliance_damage, dmg.alliance);
          if (!singleOk && !allianceOk) return;
          const items = [];
          if (singleOk) C.pairsToItems(row.single_damage_reward).forEach(function (it) { items.push(it); });
          if (allianceOk) C.pairsToItems(row.alliance_damage_reward).forEach(function (it) { items.push(it); });
          if (!items.length) return;
          C.grantItems(s, items).forEach(function (it) { grant.push(it); });
          st.playerRewardRecords.push(rid);
          claimedAny = true;
        });
        if (claimedAny) st.guildRewardRecord = 1;
        const out = [];
        if (grant.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({
          name: "SCGveBossGetGuildRewardResp",
          obj: { Items: grant }
        });
        return out;
      },

      CSGveBossRewardRecordReq: function (ctx, body) {
        const s = store.get();
        const st = gveState(s);
        return [{
          name: "SCGveBossRewardRecordResp",
          obj: {
            GuildRewardRecord: num(st.guildRewardRecord),
            PlayerRewardRecords: st.playerRewardRecords.map(num)
          }
        }];
      },

      CSQueryGveBossNodeInfoReq: function () {
        const s = store.get();
        const st = gveState(s);
        return [{
          name: "SCQueryGveBossNodeInfoResp",
          obj: {
            Result: 1,
            Position: { X: num(st.posX, 30), Y: num(st.posY, 30), Vwid: num(s.player.roleId) },
            BossNodeDetailInfo: {
              AttackerInfos: gveAttackerInfos(s, st),
              LastUpdateTimeMillies: num(st.lastUpdateMs, C.now()),
              BossId: num(st.bossId, 10101)
            }
          }
        }];
      },

      CSSlgFetchGveBossNodeInfoReq: function () {
        const s = store.get();
        const st = gveState(s);
        return [{
          name: "SCSlgFetchGveBossNodeInfoResp",
          obj: { AttackerInfos: gveAttackerInfos(s, st) }
        }];
      },

      CSSlgGveBossRecallAllReq: function () {
        const s = store.get();
        const st = gveState(s);
        const now = C.now();
        st.isInBattle = false;
        st.battleStartMs = 0;
        st.currSoldierCount = num(st.maxSoldierCount, 1000);
        st.recallCount = num(st.recallCount) + 1;
        st.lastRecallAt = now;
        st.lastUpdateMs = now;
        C.save(s);
        return [{ name: "SCSlgGveBossRecallAllResp", obj: {} }];
      }
    },
    responseNames: {
      CSGveBossInfoReq: "SCNotifyClientGveBossMessage"
    }
  };
};
