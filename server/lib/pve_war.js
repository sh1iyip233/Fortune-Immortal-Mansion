"use strict";
/* 荒原战争 / 跨服战场 / 区域战争 */

module.exports = function createWarHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function combatOf(s) {
    return Math.max(1, Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(s) : 1));
  }

  // ================= 荒原战争 =================
  function barrenState(s) {
    const now = C.now();
    const st = C.stateFor(s, "barrenZoneWar", function () {
      return {
        selectRegionId: 0,
        selectTimePhase: 0,
        isInBattle: false,
        rewardAllocated: false,
        rewardRecords: [],
        personalEvents: [],
        auto: {
          enabled: false,
          formationId: 1,
          nodeId: 0,
          worldId: 1,
          periodId: 1,
          cdEndTsMillis: 0,
          exploreEndTsMillis: now + 3600 * 1000,
          periodEndTsMillis: now + 3 * 86400 * 1000,
          records: [],
          targetX: 20,
          targetY: 20
        },
        dispatchRewards: {}
      };
    });
    if (!Array.isArray(st.rewardRecords)) st.rewardRecords = [];
    if (!Array.isArray(st.personalEvents)) st.personalEvents = [];
    if (!st.auto || typeof st.auto !== "object") st.auto = {};
    if (!Array.isArray(st.auto.records)) st.auto.records = [];
    if (!st.dispatchRewards || typeof st.dispatchRewards !== "object") st.dispatchRewards = {};
    return st;
  }

  function barrenNodes(s) {
    const guilds = [];
    const selfGuild = C.guildSimple(s);
    if (s.guild) guilds.push({ GuildInfo: selfGuild, SelectTimePhase: 0 });
    C.allStates(20).forEach(function (x) {
      if (!x.guild || (s.guild && num(x.guild.id) === num(s.guild.id))) return;
      const gs = C.guildSimple(x);
      if (!guilds.some(function (g) { return num(g.GuildInfo.GuildId) === num(gs.GuildId); })) {
        guilds.push({ GuildInfo: gs, SelectTimePhase: 0 });
      }
    });
    const nodes = [];
    for (let i = 1; i <= 5; i++) {
      nodes.push({
        RegionId: i,
        GuildInfoList: guilds.slice(0, 3).map(function (g) { return { GuildInfo: g.GuildInfo, SelectTimePhase: num(g.SelectTimePhase) }; }),
        CfgId: 100 + i,
        TreasureObtainers: []
      });
    }
    return nodes;
  }

  function barrenRank(s, type) {
    const ranked = C.rankedStates(function (x) {
      const xs = barrenState(x);
      return xs.selectRegionId > 0 ? combatOf(x) + xs.selectRegionId * 100 : (x.guild ? combatOf(x) : 0);
    }, 50);
    if (type === 2) {
      const guilds = [];
      ranked.forEach(function (x) {
        if (!x.state.guild) return;
        const gs = C.guildSimple(x.state, { Score: x.score });
        if (!guilds.some(function (g) { return num(g.GuildId) === num(gs.GuildId); })) guilds.push(gs);
      });
      const selfGuild = s.guild ? C.guildSimple(s, { Score: combatOf(s) }) : {};
      return {
        RoleRankList: ranked.map(function (x) { return C.roleSimple(x.state, { Score: x.score }); }),
        SelfRoleRank: C.roleSimple(s, { Score: combatOf(s) }),
        GuildRankList: guilds,
        SelfGuildRank: selfGuild
      };
    }
    const selfIdx = ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
    return {
      RoleRankList: ranked.map(function (x) { return C.roleSimple(x.state, { Score: x.score, Rank: 0 }); }),
      SelfRoleRank: C.roleSimple(s, { Score: combatOf(s), Rank: selfIdx >= 0 ? selfIdx + 1 : 1 }),
      GuildRankList: [],
      SelfGuildRank: {}
    };
  }

  function autoInfoObj(s) {
    const st = barrenState(s);
    const a = st.auto;
    return {
      Enabled: !!a.enabled,
      FormationId: num(a.formationId, 1),
      NodeId: num(a.nodeId),
      WorldId: num(a.worldId, 1),
      PeriodId: num(a.periodId, 1),
      CdEndTsMillis: num(a.cdEndTsMillis),
      ExploreEndTsMillis: num(a.exploreEndTsMillis),
      PeriodEndTsMillis: num(a.periodEndTsMillis),
      Records: (a.records || []).slice(0, 20),
      IsOpen: true,
      TargetX: num(a.targetX, 20),
      TargetY: num(a.targetY, 20)
    };
  }

  // ================= 区域战争 =================
  function regionState(s) {
    const st = C.stateFor(s, "regionWar", function () {
      return { declared: {}, abandoned: {}, attackRecords: [], occupied: {} };
    });
    if (!st.declared || typeof st.declared !== "object") st.declared = {};
    if (!st.abandoned || typeof st.abandoned !== "object") st.abandoned = {};
    if (!st.occupied || typeof st.occupied !== "object") st.occupied = {};
    if (!Array.isArray(st.attackRecords)) st.attackRecords = [];
    return st;
  }

  function regionBuildingObj(regionId, idx) {
    return {
      RegionId: num(regionId, idx || 1),
      Position: { X: 30 + num(regionId) * 5, Y: 40 + (idx || 0) * 4, Vwid: 0 },
      MetaId: 200 + num(regionId),
      AbandonMs: 0,
      TimeIndex: 0,
      FirstOccupyMs: 0,
      GuildId: 0
    };
  }

  function regionDeclaredBuildings(s) {
    const st = regionState(s);
    const list = [];
    Object.keys(st.declared).forEach(function (rid) {
      list.push(regionBuildingObj(num(rid), list.length));
    });
    Object.keys(st.occupied).forEach(function (rid) {
      const b = regionBuildingObj(num(rid), list.length);
      b.GuildId = num(s.guild && s.guild.id);
      b.AbandonMs = num(st.abandoned[rid]);
      b.TimeIndex = num(st.declared[rid]);
      list.push(b);
    });
    if (!list.length) {
      const count = Math.max(1, Math.min(3, Object.keys(st.declared).length || 1));
      for (let i = 0; i < count; i++) list.push(regionBuildingObj(i + 1, i));
    }
    return list;
  }

  function forceRankInfo(s, rank, score) {
    const guild = s.guild;
    return {
      Rank: rank,
      Flag: 0,
      Name: s.player.name || "道友",
      Level: num(s.player.level, 1),
      Force: score,
      GuildId: guild ? num(guild.id) : 0,
      FlagColorId: 0,
      BuildingIdList: [],
      RegionColor: 0,
      SimpleName: guild ? (guild.simpleName || guild.name || "") : "",
      GuildSect: guild ? num(guild.sect) : 0,
      GuildBannerColor: guild ? num(guild.bannerColor) : 0
    };
  }

  return {
    handlers: {
      // ================= 荒原战争 =================
      CSQueryBarrenZoneWarActInfoReq: function () {
        const s = store.get();
        const st = barrenState(s);
        const now = C.now();
        const ranked = C.rankedStates(combatOf, 20);
        const bestGuild = s.guild ? C.guildSimple(s) : {};
        return [{
          name: "SCQueryBarrenZoneWarActInfoResp",
          obj: {
            Status: 1,
            NextPhaseTimeSec: Math.floor((now + 3600 * 1000) / 1000),
            InfoList: barrenNodes(s),
            CurGuildRank: 1,
            CurSelfRank: Math.max(1, ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); }) + 1),
            CurSelfScore: combatOf(s),
            BestGuildInfo: bestGuild,
            BestPlayerInfo: ranked.length ? C.roleSimple(ranked[0].state) : C.roleSimple(s),
            IsRewardAllocated: !!st.rewardAllocated,
            SelectTimePhase: num(st.selectTimePhase),
            IsInBattle: !!st.isInBattle
          }
        }];
      },

      CSQueryBarrenZoneWarRankReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const type = num(b.Type, 1);
        const r = barrenRank(s, type === 2 ? 2 : 1);
        return [{
          name: "SCQueryBarrenZoneWarRankResp",
          obj: {
            RoleRankList: r.RoleRankList,
            SelfRoleRank: r.SelfRoleRank,
            GuildRankList: r.GuildRankList,
            SelfGuildRank: r.SelfGuildRank,
            Type: type,
            LimitedCount: !!b.LimitedCount
          }
        }];
      },

      CSQueryBarrenZoneWarRewardRecordReq: function () {
        const s = store.get();
        const st = barrenState(s);
        return [{ name: "SCQueryBarrenZoneWarRewardRecordResp", obj: { records: st.rewardRecords } }];
      },

      CSSelctBarrenZoneWarReq: function (ctx, body) {
        const s = store.get();
        const st = barrenState(s);
        const b = body || {};
        const regionId = num(b.RegionId);
        const timePhase = num(b.TimePhase);
        // 合法区域 1..5，阶段 0/1；战斗中或同阶段已选择不可重复切换
        if (regionId < 1 || regionId > 5) {
          return [{ name: "SCSelectBarrenZoneWarResp", obj: {} }];
        }
        if (timePhase !== 0 && timePhase !== 1) {
          return [{ name: "SCSelectBarrenZoneWarResp", obj: {} }];
        }
        if (st.isInBattle) {
          return [{ name: "SCSelectBarrenZoneWarResp", obj: {} }];
        }
        if (num(st.selectRegionId) > 0 && num(st.selectTimePhase) === timePhase) {
          return [{ name: "SCSelectBarrenZoneWarResp", obj: {} }];
        }
        st.selectRegionId = regionId;
        st.selectTimePhase = timePhase;
        C.save(s);
        return [{ name: "SCSelectBarrenZoneWarResp", obj: {} }];
      },

      CSBarrenZoneWarAutoQueryReq: function (ctx, body) {
        const s = store.get();
        const st = barrenState(s);
        const b = body || {};
        if (num(b.NodeId) > 0) st.auto.nodeId = num(b.NodeId);
        C.save(s);
        return [{ name: "SCBarrenZoneWarAutoQueryResp", obj: { Info: autoInfoObj(s) } }];
      },

      CSBarrenZoneWarAutoStopReq: function () {
        const s = store.get();
        const st = barrenState(s);
        st.auto.enabled = false;
        st.isInBattle = false;
        C.save(s);
        return [{ name: "SCBarrenZoneWarAutoStopResp", obj: {} }];
      },

      CSBarrenZoneWarPersonalEventRecordReq: function () {
        const s = store.get();
        const st = barrenState(s);
        return [{
          name: "SCBarrenZoneWarPersonalEventRecordResp",
          obj: {
            RegionId: num(st.selectRegionId) || 1,
            MetaId: 100,
            ArmyId: 1,
            Round: 1,
            Score: combatOf(s),
            Rewards: [],
            EventInfos: st.personalEvents.slice(-20),
            ShareId: num(s.player.roleId)
          }
        }];
      },

      CSDispatchBarrenZoneWarRewardPreviewReq: function () {
        const s = store.get();
        const states = C.allStates(20);
        return [{
          name: "SCDispatchBarrenZoneWarRewardPreviewResp",
          obj: {
            Reward: { ItemId: 3, ItemNum: 1000 },
            roleInfos: states.map(function (x) {
              return { roleSimple: C.roleSimple(x), RewardedCount: 0 };
            })
          }
        }];
      },

      CSDispatchBarrenZoneWarRewardReq: function (ctx, body) {
        const s = store.get();
        const st = barrenState(s);
        const b = body || {};
        const out = [];
        // 必须先选定荒原区域，且同一期奖励分配仅允许一次
        if (st.rewardAllocated || num(st.selectRegionId) <= 0) {
          out.unshift({ name: "SCDistpatchBarrenZoneWarRewardResp", obj: {} });
          return out;
        }
        const dict = b.displatchDict && typeof b.displatchDict === "object" && !Array.isArray(b.displatchDict) ? b.displatchDict : null;
        if (!dict) {
          out.unshift({ name: "SCDistpatchBarrenZoneWarRewardResp", obj: {} });
          return out;
        }
        const selfId = num(s.player.roleId);
        const eligible = {};
        if (selfId > 0) eligible[String(selfId)] = true;
        if (s.guild && num(s.guild.id) > 0) {
          C.allStates(30).forEach(function (other) {
            if (other !== s && other.guild && num(other.guild.id) === num(s.guild.id)) {
              eligible[String(num(other.player.roleId))] = true;
            }
          });
        }
        const entries = Object.keys(dict).map(function (k) {
          return { rid: num(k), count: num(dict[k]) };
        }).filter(function (e) { return e.rid > 0 && e.count > 0; });
        const MAX_PER_RECIPIENT = 5;
        const MAX_TOTAL = 5;
        let total = 0;
        let valid = entries.length > 0;
        entries.forEach(function (e) {
          if (!eligible[String(e.rid)]) valid = false;
          if (!Number.isFinite(e.count) || Math.floor(e.count) !== e.count || e.count < 1 || e.count > MAX_PER_RECIPIENT) valid = false;
          total += e.count;
        });
        if (!valid || total > MAX_TOTAL) {
          out.unshift({ name: "SCDistpatchBarrenZoneWarRewardResp", obj: {} });
          return out;
        }
        entries.forEach(function (e) {
          const key = String(e.rid);
          st.dispatchRewards[key] = num(st.dispatchRewards[key]) + e.count;
          if (e.rid === selfId) {
            const items = C.grantItems(s, [{ ItemId: 3, ItemNum: 500 * e.count }]);
            st.rewardRecords.unshift({
              AssignPlayerInfo: C.roleSimple(s),
              RewardedPlayerInfo: C.roleSimple(s),
              Rewards: items,
              RewardTimeSec: Math.floor(C.now() / 1000)
            });
          }
        });
        st.rewardAllocated = true;
        st.rewardAllocatedAt = C.now();
        if (st.rewardRecords.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({ name: "SCDistpatchBarrenZoneWarRewardResp", obj: {} });
        return out;
      },

      // ================= 区域战争 =================
      CSRegionWar_DeclareWar: function (ctx, body) {
        const s = store.get();
        const st = regionState(s);
        const b = body || {};
        const rid = num(b.RegionId);
        if (rid > 0) st.declared[String(rid)] = num(b.TimeIdx);
        C.save(s);
        return [{ name: "SCRegionWar_DeclareWar", obj: {} }];
      },

      CSRegionWar_CancelDeclareWar: function (ctx, body) {
        const s = store.get();
        const st = regionState(s);
        const b = body || {};
        const rid = num(b.RegionId);
        if (rid > 0) delete st.declared[String(rid)];
        C.save(s);
        return [{ name: "SCRegionWar_CancelDeclareWar", obj: {} }];
      },

      CSRegionWar_AbandonBuilding: function (ctx, body) {
        const s = store.get();
        const st = regionState(s);
        const b = body || {};
        const rid = num(b.RegionId);
        if (rid > 0) {
          st.abandoned[String(rid)] = C.now();
          st.occupied[String(rid)] = 1;
        }
        C.save(s);
        return [{ name: "SCRegionWar_AbandonBuilding", obj: {} }];
      },

      CSRegionWar_CancelAbandonBuilding: function (ctx, body) {
        const s = store.get();
        const st = regionState(s);
        const b = body || {};
        const rid = num(b.RegionId);
        if (rid > 0) delete st.abandoned[String(rid)];
        C.save(s);
        return [{ name: "SCRegionWar_CancelAbandonBuilding", obj: {} }];
      },

      CSRegionWar_DeclareWarInfoReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const rid = num(b.RegionId);
        const occupied = regionDeclaredBuildings(s).filter(function (x) { return !rid || num(x.RegionId) === rid; });
        return [{
          name: "SCRegionWar_DeclareWarInfoReq",
          obj: {
            HasNeibour: false,
            OccupiedList: occupied,
            Level: s.guild ? num(s.guild.level, 1) : 1,
            MemberCount: s.guild && Array.isArray(s.guild.members) ? s.guild.members.length : 1
          }
        }];
      },

      CSRegionWar_QueryForceListReq: function () {
        const s = store.get();
        const ranked = C.rankedStates(combatOf, 50);
        const rankList = ranked.map(function (x, i) { return forceRankInfo(x.state, i + 1, x.score); });
        const selfIdx = ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
        return [{
          name: "SCRegionWar_QueryForceListReq",
          obj: {
            RankList: rankList,
            SelfRankInfo: forceRankInfo(s, selfIdx >= 0 ? selfIdx + 1 : 1, combatOf(s))
          }
        }];
      },

      CSRegionWar_QueryRegionBuildingReq: function () {
        const s = store.get();
        const st = regionState(s);
        const occupied = [];
        Object.keys(st.occupied).forEach(function (rid) {
          const b = regionBuildingObj(num(rid));
          b.GuildId = num(s.guild && s.guild.id);
          b.AbandonMs = num(st.abandoned[rid]);
          occupied.push(b);
        });
        const occupiable = [1, 2, 3, 4, 5, 6].filter(function (rid) {
          return !Object.prototype.hasOwnProperty.call(st.occupied, String(rid));
        }).map(function (rid) { return regionBuildingObj(rid); });
        return [{
          name: "SCRegionWar_QueryRegionBuildingReq",
          obj: {
            OccupiedList: occupied,
            OccupiableList: occupiable,
            AllianceOccupiedList: [],
            AllianceDeclaredRegionIds: Object.keys(st.declared).map(num)
          }
        }];
      },

      CSRegionWar_QueryScoreListReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const ranked = C.rankedStates(function (x) { return combatOf(x); }, 50);
        const rankList = ranked.map(function (x, i) {
          const guild = x.state.guild;
          return {
            Rank: i + 1,
            Flag: 0,
            Name: x.state.player.name || "道友",
            Level: num(x.state.player.level, 1),
            Score: x.score,
            GuildId: guild ? num(guild.id) : 0,
            FlagColorId: 0,
            GuildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
            GuildSect: guild ? num(guild.sect) : 0,
            GuildBannerColor: guild ? num(guild.bannerColor) : 0
          };
        });
        const selfIdx = ranked.findIndex(function (x) { return num(x.state.player.roleId) === num(s.player.roleId); });
        const guild = s.guild;
        const selfInfo = {
          Rank: selfIdx >= 0 ? selfIdx + 1 : 1,
          Flag: 0,
          Name: s.player.name || "道友",
          Level: num(s.player.level, 1),
          Score: combatOf(s),
          GuildId: guild ? num(guild.id) : 0,
          FlagColorId: 0,
          GuildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
          GuildSect: guild ? num(guild.sect) : 0,
          GuildBannerColor: guild ? num(guild.bannerColor) : 0
        };
        return [{
          name: "SCRegionWar_QueryScoreListReq",
          obj: { RankList: rankList, SelfRankInfo: selfInfo }
        }];
      },

      CSRegionWar_AttackRecordListReq: function () {
        const s = store.get();
        const st = regionState(s);
        return [{
          name: "SCRegionWar_AttackRecordListReq",
          obj: { RecordList: st.attackRecords.slice(0, 50) }
        }];
      }
    },
    responseNames: {
      CSSelctBarrenZoneWarReq: "SCSelectBarrenZoneWarResp",
      CSDispatchBarrenZoneWarRewardReq: "SCDistpatchBarrenZoneWarRewardResp"
    }
  };
};
