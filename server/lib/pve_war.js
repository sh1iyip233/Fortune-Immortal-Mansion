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

  // ================= 跨服战场 =================
  function bfState(s) {
    const st = C.stateFor(s, "battleField", function () {
      return {
        groupId: 1,
        signupStatus: 0,
        joinStatus: 0,
        joinStatusMap: {},
        signupStatusMap: {},
        entered: false,
        autoSoldiers: 0,
        clearedAt: 0,
        history: [],
        logs: [],
        viewedRecords: {},
        streak: { count: 0, rewarded: [] }
      };
    });
    if (!st.joinStatusMap || typeof st.joinStatusMap !== "object") st.joinStatusMap = {};
    if (!st.signupStatusMap || typeof st.signupStatusMap !== "object") st.signupStatusMap = {};
    if (!Array.isArray(st.history)) st.history = [];
    if (!Array.isArray(st.logs)) st.logs = [];
    if (!st.streak || typeof st.streak !== "object") st.streak = { count: 0, rewarded: [] };
    if (!Array.isArray(st.streak.rewarded)) st.streak.rewarded = [];
    if (!st.viewedRecords || typeof st.viewedRecords !== "object") st.viewedRecords = {};
    return st;
  }

  function bfGuild(s, extra) {
    const guild = s && s.guild;
    return Object.assign({
      GuildId: guild ? num(guild.id) : 0,
      ServerId: s && s.player ? num(s.player.serverId, 1) : 1,
      Flag: guild ? num(guild.flagId || guild.flag) : 0,
      FlagColor: guild ? num(guild.flagColor) : 0,
      GuildName: guild ? (guild.name || "") : "",
      Score: 0,
      AttackNum: 0,
      SignupNum: 0,
      GuildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
      GuildSect: guild ? num(guild.sect) : 0,
      GuildBannerColor: guild ? num(guild.bannerColor) : 0
    }, extra || {});
  }

  function bfRoleInfo(s, extra) {
    const st = bfState(s);
    const rid = num(s.player.roleId);
    return Object.assign({
      RoleSimple: C.roleSimple(s),
      JoinStatus: num(st.joinStatusMap[String(rid)], num(st.joinStatus)),
      SignupStatus: num(st.signupStatusMap[String(rid)], num(st.signupStatus)),
      JoinGuildTimeMs: num(s.guild && s.guild.joinTime) || num(s.createdAt, C.now()),
      JoinStatusMap: Object.assign({}, st.joinStatusMap),
      SignupStatusMap: Object.assign({}, st.signupStatusMap)
    }, extra || {});
  }

  function bfRecord(s, idx) {
    const st = bfState(s);
    const selfGuild = bfGuild(s, { SignupNum: num(st.signupStatus) > 0 ? 1 : 0 });
    return {
      BattleTimeSec: Math.floor((num(s.lastLogin) || C.now()) / 1000),
      SelfGuildInfo: selfGuild,
      EnemyGuildInfo: bfGuild(s, { GuildId: 0, GuildName: "" }),
      WinGuildId: num(s.guild && s.guild.id) || 0,
      RecordId: num(idx, 1) || 1,
      RecordIdStr: "bf-" + (num(idx, 1) || 1),
      GroupId: num(st.groupId, 1)
    };
  }

  function bfActInfo(s, groupId) {
    const st = bfState(s);
    const now = C.now();
    const selfGuildId = num(s.guild && s.guild.id);
    const mainIds = Object.keys(st.signupStatusMap).map(num).filter(function (n) { return n > 0; });
    return {
      Status: 1,
      CurGuildRank: 1,
      NextPhaseSec: Math.floor((now + 3600 * 1000) / 1000),
      CanPlay: true,
      CurSignupNum: num(st.signupStatus) > 0 ? 1 : 0,
      CurAttackNum: num(st.joinStatus) > 0 ? 1 : 0,
      SelfGuildSimple: bfGuild(s, { SignupNum: num(st.signupStatus) > 0 ? 1 : 0, AttackNum: num(st.joinStatus) > 0 ? 1 : 0 }),
      EnemyGuildSimple: bfGuild(s, { GuildId: 0, GuildName: "" }),
      MvpInfo: { RoleSimple: C.roleSimple(s), Score: combatOf(s), Rank: 1 },
      WinGuildId: 0,
      GuildCount: s.guild ? 1 : 0,
      CanJoinBattle: true,
      JoinStatus: num(st.joinStatus),
      BFAttackStartMs: now,
      BFAttackEndMs: now + 3600 * 1000,
      EnemySignupNum: 0,
      CurBackUpNum: 0,
      CurScore: combatOf(s),
      CurEnemyAttackNum: 0,
      CurEnemyScore: 0,
      BFUniqueId: "bf-" + num(groupId, num(st.groupId, 1)),
      GroupId: num(groupId, num(st.groupId, 1)),
      MainForceIds: mainIds.length ? mainIds : (selfGuildId ? [selfGuildId] : []),
      BackUpIds: []
    };
  }

  function bfRankItems(s) {
    const states = C.rankedStates(combatOf, 50);
    return states.map(function (x, i) {
      return {
        RoleInfo: C.roleSimple(x.state, { Score: x.score }),
        TeamId: 1,
        PersonalScore: x.score,
        OccupyTimeMs: 0,
        KillCount: 0,
        BreakCityValue: 0
      };
    });
  }

  function bfGuildRanks(s) {
    const states = C.allStates(50);
    const guilds = [];
    states.forEach(function (x) {
      if (!x.guild) return;
      const gid = num(x.guild.id);
      const cur = guilds.find(function (g) { return num(g.GuildId) === gid; });
      const score = combatOf(x);
      if (cur) cur.Score += score;
      else guilds.push(C.guildSimple(x, { Score: score }));
    });
    guilds.sort(function (a, b) { return num(b.Score) - num(a.Score); });
    return guilds;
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

      // ================= 跨服战场 =================
      CSQueryBattleFieldActInfoReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        const gid = num(b.GroupId, num(st.groupId, 1)) || 1;
        st.groupId = gid;
        C.save(s);
        return [{ name: "SCQueryBattleFieldActInfoResp", obj: bfActInfo(s, gid) }];
      },

      CSQueryAllBattleFieldActInfoReq: function () {
        const s = store.get();
        const infos = [1, 2, 3].map(function (gid) { return bfActInfo(s, gid); });
        return [{ name: "SCQueryAllBattleFieldActInfoResp", obj: { ActInfos: infos } }];
      },

      CSQueryBattleFieldSignupListReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        const gid = num(b.GroupId, num(st.groupId, 1)) || 1;
        const self = bfRoleInfo(s);
        const main = num(self.SignupStatus) === 1 || num(st.signupStatus) === 1 ? [self] : [];
        return [{
          name: "SCQueryBattleFieldSignupListResp",
          obj: { MainForceList: main, BackUpList: [] }
        }];
      },

      CSQueryBattleFieldSettingInfoReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        return [{
          name: "SCQueryBattleFieldSettingInfoResp",
          obj: { RoleList: [bfRoleInfo(s)] }
        }];
      },

      CSBattleFieldSignupReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        const rid = num(s.player.roleId);
        st.signupStatus = num(b.SignupStatus, 1);
        st.joinStatus = st.signupStatus > 0 ? 1 : 0;
        st.groupId = num(b.GroupId, num(st.groupId, 1)) || 1;
        st.signupStatusMap[String(rid)] = st.signupStatus;
        st.joinStatusMap[String(rid)] = st.joinStatus;
        if (st.signupStatus > 0 && !st.history.length) {
          st.history.unshift(bfRecord(s, 1));
        }
        C.save(s);
        return [{ name: "SCBattleFieldSignupResp", obj: { SelfInfo: bfRoleInfo(s) } }];
      },

      CSBattleFieldChangeSettingReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        const targetRoleId = num(b.RoleId) || num(s.player.roleId);
        st.signupStatusMap[String(targetRoleId)] = num(b.SetStatus);
        st.joinStatusMap[String(targetRoleId)] = num(b.SetStatus);
        if (num(b.GroupId) > 0) st.groupId = num(b.GroupId);
        if (targetRoleId === num(s.player.roleId)) st.signupStatus = num(b.SetStatus);
        C.save(s);
        return [{
          name: "SCBattlFieldChangeSettingResp",
          obj: { RoleInfo: bfRoleInfo(s, { SignupStatus: num(b.SetStatus), JoinStatus: num(b.SetStatus) }) }
        }];
      },

      CSQueryBattleFieldHistoryRecordReq: function () {
        const s = store.get();
        const st = bfState(s);
        const records = st.history.length ? st.history : [bfRecord(s, 1)];
        return [{
          name: "SCQueryBattleFieldHistoryRecordResp",
          obj: {
            RecordList: records,
            HistoryBattleCount: records.length,
            WinCount: Math.min(1, records.length)
          }
        }];
      },

      CSQueryBattleFieldRecordDetailReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        const recordId = num(b.RecordId) || 1;
        const rec = st.history.find(function (r) { return num(r.RecordId) === recordId; }) || bfRecord(s, recordId);
        const self = C.roleSimple(s);
        return [{
          name: "SCQueryBattlFieldRecordDetailResp",
          obj: {
            RecordSimple: rec,
            SelfRankList: [{ RoleSimple: self, Score: combatOf(s), Rank: 1 }],
            EnemyRankList: []
          }
        }];
      },

      CSBattleFieldPlayerEnterReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        st.entered = true;
        if (num(b.GroupId) > 0) st.groupId = num(b.GroupId);
        st.logs.push({ LogType: 1, TimestampMs: C.now(), Args: [s.player.name || "道友"] });
        if (st.logs.length > 50) st.logs.length = 50;
        C.save(s);
        return [{ name: "SCBattleFieldPlayerEnterResp", obj: {} }];
      },

      CSBattleFieldPlayerQuitReq: function () {
        const s = store.get();
        const st = bfState(s);
        st.entered = false;
        C.save(s);
        return [{ name: "SCBattleFieldPlayerQuitResp", obj: {} }];
      },

      CSBattleFieldClearBFInfoReq: function () {
        const s = store.get();
        const fresh = {
          groupId: 1,
          signupStatus: 0,
          joinStatus: 0,
          joinStatusMap: {},
          signupStatusMap: {},
          entered: false,
          autoSoldiers: 0,
          clearedAt: C.now(),
          history: [],
          logs: [],
          viewedRecords: {},
          streak: { count: 0, rewarded: [] }
        };
        C.ensurePve(s).battleField = fresh;
        C.save(s);
        return [{ name: "SCBattleFieldPlayerQuitResp", obj: {} }];
      },

      CSBattleFieldPlayerCollectAutoSoldiersReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        const gain = 1000;
        st.autoSoldiers = num(st.autoSoldiers) + gain;
        C.save(s);
        return [{ name: "SCBattleFieldPlayerCollectAutoSoldiersResp", obj: { CollectNum: num(st.autoSoldiers) } }];
      },

      CSBattleFieldQueryBuildingDetailReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const id = num(b.BuildingId) || 1;
        const rows = C.table("battlefield_tbbattlefieldbuilding");
        const cfg = rows.find(function (r) { return num(r.id) === id; }) || rows[0] || {};
        const coord = Array.isArray(cfg.coordinate) ? cfg.coordinate : [id * 10, id * 5];
        const guild = s.guild;
        return [{
          name: "SCBattleFieldQueryBuildingDetailResp",
          obj: {
            BuildingId: id,
            PosX: num(coord[0], id * 10),
            PosY: num(coord[1], id * 5),
            GuildId: guild ? num(guild.id) : 0,
            GuildName: guild ? (guild.name || "") : "",
            ArmyInfos: [],
            PlayerInfos: [C.roleSimple(s)],
            TeamInfos: [1],
            BuildingBelongTeamId: 1,
            GuildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
            TmpOccupyTeamId: 0
          }
        }];
      },

      CSBattleFieldQueryBuildingGarrisonReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        const id = num(b.BuildingId) || 1;
        return [{
          name: "SCBattleFieldQueryBuildingGarrisonResp",
          obj: {
            Vwid: num(s.player.roleId),
            BuildingId: id,
            PosX: 102,
            PosY: 102,
            TeamId: 1,
            ArmyInfos: [],
            PlayerInfos: [C.roleSimple(s)]
          }
        }];
      },

      CSQueryBattleFieldRankReq: function (ctx, body) {
        const s = store.get();
        const b = body || {};
        return [{
          name: "SCQueryBattleFieldRankResp",
          obj: { Vwid: num(b.Vwid) || num(s.player.roleId), RankList: bfRankItems(s) }
        }];
      },

      CSBattleFieldQueryBattleLogReq: function () {
        const s = store.get();
        const st = bfState(s);
        const logs = st.logs.length ? st.logs.slice(-20) : [{ LogType: 1, TimestampMs: C.now(), Args: [s.player.name || "道友"] }];
        return [{ name: "SCBattleFieldQueryBattleLogResp", obj: { Logs: logs } }];
      },

      CSQueryBattleFieldStreakRankListReq: function () {
        const s = store.get();
        const st = bfState(s);
        const guilds = bfGuildRanks(s);
        const selfGuild = s.guild ? C.guildSimple(s, { Score: combatOf(s) }) : {};
        return [{
          name: "SCQueryBattleFieldStreakRankListResp",
          obj: {
            RankList: guilds,
            SelfRank: selfGuild,
            RewardedList: st.streak.rewarded.map(num),
            MaxStreak: Math.max(0, num(st.streak.count))
          }
        }];
      },

      CSGetBattleFieldStreakRewardReq: function (ctx, body) {
        const s = store.get();
        const st = bfState(s);
        const b = body || {};
        const ids = Array.isArray(b.RewardIdList) ? b.RewardIdList.map(num).filter(function (n) { return n > 0; }) : [];
        const rows = C.table("battlefield_tbbattlefieldsuccessreward");
        const rewarded = [];
        const rewards = [];
        ids.forEach(function (rid) {
          if (st.streak.rewarded.indexOf(rid) >= 0) return;
          const row = rows.find(function (r) { return num(r.id) === rid; }) || rows[Math.max(0, (rid - 1) % Math.max(1, rows.length))];
          const items = row ? C.pairsToItems(row.reward) : [{ ItemId: 3, ItemNum: 500 }];
          C.grantItems(s, items).forEach(function (it) { rewards.push(it); });
          st.streak.rewarded.push(rid);
          rewarded.push(rid);
        });
        const out = [];
        if (rewards.length) C.pushItems(s, out);
        C.save(s);
        out.unshift({
          name: "SCGetBattleFieldStreakRewardResp",
          obj: { RewardedList: rewarded, Rewards: rewards }
        });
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
      CSDispatchBarrenZoneWarRewardReq: "SCDistpatchBarrenZoneWarRewardResp",
      CSBattleFieldChangeSettingReq: "SCBattlFieldChangeSettingResp",
      CSQueryBattleFieldRecordDetailReq: "SCQueryBattlFieldRecordDetailResp",
      CSBattleFieldClearBFInfoReq: "SCBattleFieldPlayerQuitResp"
    }
  };
};
