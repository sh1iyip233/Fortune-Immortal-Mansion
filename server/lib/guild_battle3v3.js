"use strict";
/*
 * 仙门 3V3 帮战（GuildBattle3V3）：报名/邀请、三路分路与回退、阵容查询、
 * 分组/阶段排行、轮次信息、战报回放、操作日志。
 */

function createGuildBattle3v3(api, C) {
  const store = api.store;

  const ROUTES = [0, 1, 2]; // Left / Middle / Right

  function nowMs() { return Date.now(); }
  function persist() {
    if (typeof api.persistGuildRegistry === "function") api.persistGuildRegistry();
  }
  function saveAll() {
    persist();
    store.save();
  }
  function roleIdOf(s) { return C.roleIdOf(s); }
  function combatOf(s) {
    return Math.max(1, (api.playerCombatScore ? api.playerCombatScore(s) : 100) || 100);
  }
  function membersOf(g, s) {
    return typeof api.guildMembers === "function" ? api.guildMembers(g, s) : (g.members || []);
  }

  function guildSimpleInfo(g, s, rank, star) {
    return {
      GuildId: Number(g && g.id) || 0,
      GuildName: (g && g.name) || "",
      GuildFlagId: Number(g && g.flag) || 1,
      GuildFlagColor: Number(g && g.flagColor) || 0,
      GuildSimpleName: (g && (g.simpleName || String(g.name || "").slice(0, 2))) || "",
      ServerId: Number(s && s.player && s.player.serverId) || 1,
      OrgServerId: Number(s && s.player && s.player.serverId) || 1,
      GuildLevel: Number(g && g.level) || 1,
      GuildSect: Number(g && g.sectId) || 0,
      GuildBannerColor: Number(g && g.bannerColor) || 0,
      CombatScore: Number(g && g.combat) || 0,
      Score: Number(star) || 0,
      Rank: Number(rank) || 1
    };
  }

  function enemyGuildFor(g, s) {
    const all = typeof api.allGuilds === "function" ? api.allGuilds() : [];
    const other = all.find(function (x) { return g && Number(x.id) !== Number(g.id); });
    if (other) return other;
    return {
      id: (Number(g && g.id) || 1) * 1000 + 7,
      name: "敌对仙门",
      simpleName: "敌对",
      flag: 2,
      flagColor: 1,
      level: 1,
      sectId: 0,
      combat: 0,
      members: [],
      _placeholder: true
    };
  }

  function stageRows() {
    return C.table("three_lane_arena_tbthreelanestage") || [];
  }
  function stageInfo(ts) {
    const rows = stageRows();
    if (!rows.length) {
      return { stageId: 1, bigStage: 1, smallStage: 1, star: 1, roundIdx: 1, nextPhaseTimeMs: nowMs() + 3600000 };
    }
    const d = new Date(Number(ts) || nowMs());
    const dow = ((d.getDay() + 6) % 7) + 1; // 1=Mon .. 7=Sun
    const slot = (dow - 1) * 1440 + d.getHours() * 60;
    const sorted = rows.slice().sort(function (a, b) {
      const oa = ((Number(a.open_weekday) || 1) - 1) * 1440 + (Number(a.open_hour) || 0) * 60;
      const ob = ((Number(b.open_weekday) || 1) - 1) * 1440 + (Number(b.open_hour) || 0) * 60;
      return oa - ob;
    });
    let cur = sorted[0];
    let curOffset = -1;
    let next = null;
    sorted.forEach(function (r) {
      const off = ((Number(r.open_weekday) || 1) - 1) * 1440 + (Number(r.open_hour) || 0) * 60;
      if (off <= slot) { cur = r; curOffset = off; }
      else if (!next) next = r;
    });
    let nextOffset = next ? ((Number(next.open_weekday) || 1) - 1) * 1440 + (Number(next.open_hour) || 0) * 60 : null;
    let nextPhaseTimeMs;
    if (nextOffset === null) {
      nextPhaseTimeMs = nowMs() + ((slot - curOffset) >= 0 ? (7 * 1440 - (slot - curOffset)) * 60000 : 3600000);
    } else {
      nextPhaseTimeMs = nowMs() + Math.max(1, nextOffset - slot) * 60000;
    }
    const stageId = Number(cur && cur.id) || 1;
    const bigStage = Math.max(1, Math.min(3, 1 + Math.floor((stageId - 1) / 4)));
    const smallStage = ((stageId - 1) % 4) + 1;
    const roundIdx = Math.max(1, Math.ceil(stageId / 2));
    return { stageId: stageId, bigStage: bigStage, smallStage: smallStage, star: 1, roundIdx: roundIdx, nextPhaseTimeMs: nextPhaseTimeMs };
  }

  function memberPower(m, s) {
    const rid = Number(m && m.roleId) || 0;
    if (!rid) return 0;
    if (rid === roleIdOf(s)) return combatOf(s);
    if (typeof api.offlinePlayerInfo === "function") {
      const info = api.offlinePlayerInfo(rid);
      if (info && info.state) return combatOf(info.state);
    }
    return Math.max(1, Number(m && m.battleScore) || 100);
  }

  function guildPower(g, s) {
    let total = 0;
    membersOf(g, s).forEach(function (m) { total += memberPower(m, s); });
    return Math.max(1, total);
  }

  function routePowers(g, s, st) {
    const out = [0, 0, 0];
    if (!g) return out;
    const members = membersOf(g, s);
    members.forEach(function (m, i) {
      const rid = Number(m.roleId) || 0;
      if (!rid) return;
      const route = st && st.routes && Object.prototype.hasOwnProperty.call(st.routes, String(rid))
        ? Number(st.routes[String(rid)]) % 3
        : ROUTES[i % 3];
      out[route] += memberPower(m, s);
    });
    return out;
  }

  function enemyRoutePowers(enemy, s) {
    const out = [0, 0, 0];
    if (!enemy) return out;
    const em = Array.isArray(enemy.members) ? enemy.members : [];
    if (em.length) {
      const est = ensureBattle3v3(enemy);
      em.forEach(function (m, i) {
        const rid = Number(m.roleId) || 0;
        if (!rid) return;
        const route = est && est.routes && Object.prototype.hasOwnProperty.call(est.routes, String(rid))
          ? Number(est.routes[String(rid)]) % 3
          : ROUTES[i % 3];
        out[route] += memberPower(m, s);
      });
      return out;
    }
    // 本地仅有单个仙门时，用其真实基础战力的一半作为可体验陪练（非写死固定比例胜负）
    const base = Math.max(1, Math.round(combatOf(s) * 0.5));
    return [base, base, 0];
  }

  function battleOutcome(g, s, st) {
    const enemy = enemyGuildFor(g, s);
    const selfRoutes = routePowers(g, s, st);
    const enemyRoutes = enemyRoutePowers(enemy, s);
    const selfTotal = selfRoutes.reduce(function (a, b) { return a + b; }, 0);
    const enemyTotal = enemyRoutes.reduce(function (a, b) { return a + b; }, 0);
    let selfWins = 0;
    for (let i = 0; i < 3; i++) {
      if (selfRoutes[i] > enemyRoutes[i]) selfWins++;
      else if (selfRoutes[i] === enemyRoutes[i]) {
        if (selfRoutes[i] > 0 && selfTotal >= enemyTotal) selfWins++;
      }
    }
    const isSelfWin = selfWins >= 2 || (selfWins === 1 && selfTotal > enemyTotal) || (selfWins === 0 && selfTotal > enemyTotal);
    const finalSelf = isSelfWin ? Math.max(selfWins, 2) : Math.min(selfWins, 1);
    return {
      enemy: enemy,
      selfRoutes: selfRoutes,
      enemyRoutes: enemyRoutes,
      selfWinRouteCount: finalSelf,
      enemyWinRouteCount: Math.max(0, 3 - finalSelf),
      isSelfWin: isSelfWin,
      selfTotal: selfTotal,
      enemyTotal: enemyTotal
    };
  }

  function rankEntries(g, s, st) {
    const all = typeof api.allGuilds === "function" ? (api.allGuilds() || []).slice() : [];
    if (g && !all.some(function (x) { return Number(x.id) === Number(g.id); })) all.push(g);
    if (all.length < 2 && g) {
      const enemy = enemyGuildFor(g, s);
      if (!all.some(function (x) { return Number(x.id) === Number(enemy.id); })) all.push(enemy);
    }
    const rows = all.map(function (gg) {
      const members = Array.isArray(gg.members) ? gg.members : [];
      const isSelf = g && Number(gg.id) === Number(g.id);
      const gst = isSelf ? (st || ensureBattle3v3(gg)) : ensureBattle3v3(gg);
      const localS = isSelf ? s : { player: { roleId: 0 }, guild: gg };
      const power = guildPower(gg, localS);
      const signupCount = gst && Array.isArray(gst.signupRoleIds) ? gst.signupRoleIds.length : 0;
      return {
        guild: gg,
        isSelf: isSelf,
        power: power,
        signupCount: signupCount,
        score: power + signupCount * 100
      };
    });
    rows.sort(function (a, b) { return (b.score - a.score) || (Number(a.guild.id) - Number(b.guild.id)); });
    return rows;
  }

  function ensureBattle3v3(g) {
    if (!g) return null;
    if (!g.battle3v3 || typeof g.battle3v3 !== "object") g.battle3v3 = {};
    const st = g.battle3v3;
    if (!Array.isArray(st.signupRoleIds)) st.signupRoleIds = [];
    if (!st.invitedTimeMap || typeof st.invitedTimeMap !== "object") st.invitedTimeMap = {};
    if (!st.routes || typeof st.routes !== "object") st.routes = {};
    if (!st.baseRoutes || typeof st.baseRoutes !== "object") st.baseRoutes = {};
    if (!Array.isArray(st.modifiedRoleIds)) st.modifiedRoleIds = [];
    if (!Array.isArray(st.operationLogs)) st.operationLogs = [];
    if (!Number(st.replayId)) st.replayId = 1;
    if (!st.uniqueId) st.uniqueId = String(Number(g.id) || 1) + "_" + Math.floor(nowMs() / (7 * 86400 * 1000));
    // 首次访问时建立默认三路部署
    if (!Object.keys(st.routes).length) {
      const members = membersOf(g, { player: { roleId: 0 } });
      members.forEach(function (m, i) {
        const rid = Number(m.roleId) || 0;
        if (!rid) return;
        const route = ROUTES[i % ROUTES.length];
        st.routes[String(rid)] = route;
        st.baseRoutes[String(rid)] = route;
      });
    }
    return st;
  }

  function memberOf(g, s, roleId) {
    return membersOf(g, s).find(function (m) { return Number(m.roleId) === Number(roleId); }) || null;
  }

  function routeRoleInfos(g, s, st, side) {
    // side: "self" | "enemy"
    const out = [];
    if (side === "self") {
      const members = membersOf(g, s);
      members.forEach(function (m, i) {
        const rid = Number(m.roleId) || 0;
        if (!rid) return;
        const route = Object.prototype.hasOwnProperty.call(st.routes, String(rid))
          ? Number(st.routes[String(rid)]) % 3
          : ROUTES[i % 3];
        out.push({ RoleSimple: C.memberSimple(g, rid, s), Route: route });
      });
      return out;
    }
    const enemy = enemyGuildFor(g, s);
    const enemyMembers = Array.isArray(enemy.members) && enemy.members.length ? enemy.members : null;
    if (enemyMembers) {
      const est = ensureBattle3v3(enemy);
      enemyMembers.forEach(function (m, i) {
        const rid = Number(m.roleId) || 0;
        const route = est && est.routes && Object.prototype.hasOwnProperty.call(est.routes, String(rid))
          ? Number(est.routes[String(rid)]) % 3
          : ROUTES[i % 3];
        out.push({ RoleSimple: C.memberSimple(enemy, rid, s), Route: route });
      });
    }
    if (!out.length) {
      for (let i = 0; i < 3; i++) {
        out.push({
          RoleSimple: {
            RoleId: (Number(enemy.id) || 1) * 10 + i + 1,
            Name: "敌盟弟子" + (i + 1),
            GuildId: Number(enemy.id) || 0,
            GuildName: enemy.name || "敌对仙门",
            GuildSimpleName: enemy.simpleName || "敌对",
            GuildPos: 12,
            CombatScore: Math.max(1, Math.round(combatOf(s) * 0.5)),
            ProfessionId: 1, Realm: 1, Sex: 1, ServerId: 1, IsOnline: false
          },
          Route: ROUTES[i]
        });
      }
    }
    return out;
  }

  function pushOpLog(g, st, s, type, targetRoleId, param) {
    const roleId = roleIdOf(s);
    st.operationLogs.unshift({
      roleId: roleId,
      targetRoleId: Number(targetRoleId) || 0,
      type: Number(type) || 1,
      param: Array.isArray(param) ? param.map(Number) : [],
      opTimeMs: nowMs(),
      roundIdx: 1
    });
    if (st.operationLogs.length > 100) st.operationLogs.length = 100;
  }

  function armyDetail(fairys, combat, formationType) {
    return {
      Fairys: fairys,
      Sutras: [],
      Combat: Math.max(1, Number(combat) || 1),
      FormationType: Number(formationType) || 0,
      FaBaoId: 0,
      FaBaoSkinInUse: 0,
      FabaoInfo: {}
    };
  }

  function fairyListFor(s) {
    const owned = Array.isArray(s.fairies) ? s.fairies : [];
    const out = owned.slice(0, 5).map(function (f) {
      return {
        Id: Number(f.cfgId) || 0, Lvl: Number(f.level) || 1,
        StarSmallLvl: Number(f.starStage) || 0, StarBigLvl: Number(f.star) || 0,
        Gears: [], HonorLvl: Number(f.honorLvl) || 0,
        FightPower: Math.max(1, Math.round(combatOf(s) / Math.max(1, owned.length || 1))),
        FairyRealm: Number(f.realm) || 1, FairyTalent: Number(f.talentTree) || 0, CurrentCamp: Number(f.camp) || 0
      };
    });
    if (!out.length) out.push({ Id: 81000, Lvl: 1, StarSmallLvl: 0, StarBigLvl: 0, Gears: [], HonorLvl: 0, FightPower: 100, FairyRealm: 1, FairyTalent: 0, CurrentCamp: 0 });
    return out;
  }

  function armyDetailsFor(s) {
    const fairys = fairyListFor(s);
    const power = combatOf(s);
    return [
      armyDetail(fairys, power, 140001),
      armyDetail(fairys, Math.round(power * 0.8), 140002),
      armyDetail(fairys, Math.round(power * 0.6), 140003)
    ];
  }

  function enemySimpleList(g, s) {
    const enemy = enemyGuildFor(g, s);
    if (Array.isArray(enemy.members) && enemy.members.length) {
      return enemy.members.map(function (m) { return C.memberSimple(enemy, Number(m.roleId), s); });
    }
    const topName = (membersOf(g, s)[0] && membersOf(g, s)[0].roleId) || 0;
    const out = [];
    for (let i = 0; i < 3; i++) {
      out.push({
        RoleId: (Number(enemy.id) || 1) * 10 + i + 1,
        Name: "敌盟弟子" + (i + 1),
        GuildId: Number(enemy.id) || 0,
        GuildName: enemy.name || "敌对仙门",
        GuildSimpleName: enemy.simpleName || "敌对",
        GuildPos: 12,
        CombatScore: Math.max(1, Math.round(combatOf(s) * 0.5)),
        ProfessionId: 1, Realm: 1, Sex: 1, ServerId: 1, IsOnline: false
      });
    }
    return out;
  }

  function topMemberSimple(g, s) {
    const members = membersOf(g, s);
    if (!members.length) return C.memberSimple(g, roleIdOf(s), s);
    const sorted = members.slice().sort(function (a, b) { return (Number(b.battleScore) || 0) - (Number(a.battleScore) || 0); });
    return C.memberSimple(g, sorted[0].roleId, s);
  }

  const handlers = {
    CSQueryGuildBattle3V3ActInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{
          name: "SCQueryGuildBattle3V3ActInfoResp",
          obj: {
            Status: 0, SignupRoleSimpleList: [], NextPhaseTimeMs: nowMs() + 3600000,
            BigStage: 1, SmallStage: 1, Star: 1, EnemyGuildInfo: {}, Result: { BigStage: 1, SmallStage: 1, Star: 1, Rank: 0 },
            RoundIdx: 1, InvitedTimeMap: {}, IsModified: false, ModifiedRoleList: [],
            ActMapRoleSimple: {}, SelfRoundInfos: [], UniqueId: ""
          }
        }];
      }
      const st = ensureBattle3v3(g);
      const enemy = enemyGuildFor(g, s);
      const stage = stageInfo(nowMs());
      const outcome = battleOutcome(g, s, st);
      const roleId = roleIdOf(s);
      const signup = st.signupRoleIds.map(function (rid) { return C.memberSimple(g, rid, s); });
      const selfSimple = C.memberSimple(g, roleId, s);
      let enemySimple;
      if (Array.isArray(enemy.members) && enemy.members.length) {
        const em = enemy.members.slice().sort(function (a, b) { return (Number(b.battleScore) || 0) - (Number(a.battleScore) || 0); })[0];
        enemySimple = C.memberSimple(enemy, Number(em.roleId), s);
        enemySimple.GuildPos = 10;
      } else {
        enemySimple = C.memberSimple(enemy, (Number(enemy.id) || 1) * 10 + 1, s);
        enemySimple.RoleId = (Number(enemy.id) || 1) * 10 + 1;
        enemySimple.Name = "敌盟统领";
        enemySimple.GuildId = Number(enemy.id) || 0;
        enemySimple.GuildName = enemy.name || "敌对仙门";
        enemySimple.CombatScore = Math.max(1, Math.round(combatOf(s) * 0.5));
      }
      saveAll();
      return [{
        name: "SCQueryGuildBattle3V3ActInfoResp",
        obj: {
          Status: 1, // 活动可参与/报名（具体阶段由配置表下发）
          SignupRoleSimpleList: signup,
          NextPhaseTimeMs: stage.nextPhaseTimeMs,
          BigStage: stage.bigStage,
          SmallStage: stage.smallStage,
          Star: stage.star,
          EnemyGuildInfo: guildSimpleInfo(enemy, s, 2, 1),
          Result: { BigStage: stage.bigStage, SmallStage: stage.smallStage, Star: stage.star, Rank: 1 },
          RoundIdx: stage.roundIdx,
          InvitedTimeMap: st.invitedTimeMap,
          IsModified: st.modifiedRoleIds.indexOf(roleId) >= 0,
          ModifiedRoleList: st.modifiedRoleIds.slice(),
          ActMapRoleSimple: topMemberSimple(g, s),
          SelfRoundInfos: [{
            GuildInfos: [
              {
                GuildSimple: guildSimpleInfo(g, s, 1, stage.star),
                WinRouteCount: outcome.selfWinRouteCount,
                IsWin: outcome.isSelfWin,
                IsFightEnd: true,
                MvpRoleSimple: topMemberSimple(g, s)
              },
              {
                GuildSimple: guildSimpleInfo(enemy, s, 2, stage.star),
                WinRouteCount: outcome.enemyWinRouteCount,
                IsWin: !outcome.isSelfWin,
                IsFightEnd: true,
                MvpRoleSimple: enemySimple
              }
            ],
            ReplayId: st.replayId
          }],
          UniqueId: st.uniqueId
        }
      }];
    },

    CSDoGuildBattle3V3SignupReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      if (!g) return [{ name: "SCDoGuildBattle3V3SignupResp", obj: { SignupRoleSimpleList: [] } }];
      const st = ensureBattle3v3(g);
      if (st.signupRoleIds.indexOf(roleId) < 0) st.signupRoleIds.push(roleId);
      saveAll();
      return [{
        name: "SCDoGuildBattle3V3SignupResp",
        obj: { SignupRoleSimpleList: st.signupRoleIds.map(function (rid) { return C.memberSimple(g, rid, s); }) }
      }];
    },

    CSInviteGuildBattle3V3SignupReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleList = Array.isArray(body && body.RoleList) ? body.RoleList.map(Number).filter(function (n) { return n > 0; }) : [];
      const uninvitable = Math.max(0, Number(body && body.UninvitableCount) || 0);
      if (!g) return [{ name: "SCInviteGuildBattle3V3SignupResp", obj: { InvitedTimeMap: {}, UninvitableCount: uninvitable } }];
      const st = ensureBattle3v3(g);
      const now = nowMs();
      roleList.forEach(function (rid) {
        const key = String(rid);
        const prev = Number(st.invitedTimeMap[key]) || 0;
        if (prev > 0 && now - prev < 24 * 3600 * 1000) return;
        st.invitedTimeMap[key] = now;
      });
      saveAll();
      return [{
        name: "SCInviteGuildBattle3V3SignupResp",
        obj: { InvitedTimeMap: st.invitedTimeMap, UninvitableCount: uninvitable }
      }];
    },

    CSQueryGuildBattle3V3RouteReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{ name: "SCQueryGuildBattle3V3RouteResp", obj: { SelfRouteRoleInfos: [], EnemyRouteRoleInfos: [], EnemyGuildSimple: {} } }];
      }
      const st = ensureBattle3v3(g);
      const enemy = enemyGuildFor(g, s);
      return [{
        name: "SCQueryGuildBattle3V3RouteResp",
        obj: {
          SelfRouteRoleInfos: routeRoleInfos(g, s, st, "self"),
          EnemyRouteRoleInfos: routeRoleInfos(g, s, st, "enemy"),
          EnemyGuildSimple: {
            GuildSimple: guildSimpleInfo(enemy, s, 2, 1),
            BigStage: 1, SmallStage: 1, Star: 1, Rank: 2
          }
        }
      }];
    },

    CSChangeGuildBattle3V3RouteReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      const route = Number(body && body.Route);
      if (g && route >= 0 && route <= 2) {
        const st = ensureBattle3v3(g);
        st.routes[String(roleId)] = route;
        if (st.modifiedRoleIds.indexOf(roleId) < 0) st.modifiedRoleIds.push(roleId);
        pushOpLog(g, st, s, 1, roleId, [route]);
        saveAll();
      }
      return [{ name: "SCChangeGuildBattle3V3RouteResp", obj: {} }];
    },

    CSChangeMemberGuildBattle3V3RouteReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const route = Number(body && body.Route);
      const roleIds = Array.isArray(body && body.MemberRoleIds) ? body.MemberRoleIds.map(Number).filter(function (n) { return n > 0; }) : [];
      if (!g) return [{ name: "SCChangeMemberGuildBattle3V3RouteResp", obj: { RouteRoleInfos: [] } }];
      const st = ensureBattle3v3(g);
      if (route >= 0 && route <= 2) {
        roleIds.forEach(function (rid) {
          if (!memberOf(g, s, rid)) return;
          st.routes[String(rid)] = route;
          if (st.modifiedRoleIds.indexOf(rid) < 0) st.modifiedRoleIds.push(rid);
        });
        if (roleIds.length) pushOpLog(g, st, s, 1, roleIds[0], [route]);
        saveAll();
      }
      return [{
        name: "SCChangeMemberGuildBattle3V3RouteResp",
        obj: { RouteRoleInfos: routeRoleInfos(g, s, st, "self") }
      }];
    },

    CSQueryGuildBattle3V3RollBackRouteReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildBattle3V3RollBackRouteResp", obj: { RouteRoleInfos: [] } }];
      const st = ensureBattle3v3(g);
      st.routes = {};
      Object.keys(st.baseRoutes).forEach(function (rid) { st.routes[rid] = Number(st.baseRoutes[rid]) || 0; });
      // 确保当前成员仍在默认部署里
      membersOf(g, s).forEach(function (m, i) {
        const rid = String(Number(m.roleId) || 0);
        if (rid !== "0" && !Object.prototype.hasOwnProperty.call(st.routes, rid)) st.routes[rid] = ROUTES[i % 3];
      });
      st.modifiedRoleIds = [];
      pushOpLog(g, st, s, 2, 0, []);
      saveAll();
      return [{
        name: "SCQueryGuildBattle3V3RollBackRouteResp",
        obj: { RouteRoleInfos: routeRoleInfos(g, s, st, "self") }
      }];
    },

    CSQueryGuildBattle3V3GroupRankReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildBattle3V3GroupRankResp", obj: { RankList: [], SelfRank: {} } }];
      const st = ensureBattle3v3(g);
      const stage = stageInfo(nowMs());
      const entries = rankEntries(g, s, st);
      const total = entries.length;
      const list = entries.map(function (e, i) {
        return {
          GuildSimple: guildSimpleInfo(e.guild, s, i + 1, stage.star),
          WinRouteCount: i === 0 ? stage.star + 1 : Math.max(0, stage.star - i),
          DefeatRoleCount: e.signupCount || (Array.isArray(e.guild.members) ? e.guild.members.length : 0),
          DefeatSoldierCount: e.signupCount * 5 + (e.isSelf ? 0 : 1),
          Rank: i + 1,
          Score: Math.round(e.score)
        };
      });
      const selfRow = list.find(function (x) { return Number(x.GuildSimple.GuildId) === Number(g.id); }) || list[0];
      return [{
        name: "SCQueryGuildBattle3V3GroupRankResp",
        obj: { RankList: list, SelfRank: selfRow }
      }];
    },

    CSQueryGuildBattle3V3StageRankReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildBattle3V3StageRankResp", obj: { RankList: [], SelfRank: {} } }];
      const st = ensureBattle3v3(g);
      const stage = stageInfo(nowMs());
      const entries = rankEntries(g, s, st);
      const list = entries.map(function (e, i) {
        return {
          GuildSimple: guildSimpleInfo(e.guild, s, i + 1, stage.star),
          BigStage: stage.bigStage,
          SmallStage: stage.smallStage,
          Star: stage.star,
          Rank: i + 1
        };
      });
      const selfRow = list.find(function (x) { return Number(x.GuildSimple.GuildId) === Number(g.id); }) || list[0];
      return [{
        name: "SCQueryGuildBattle3V3StageRankResp",
        obj: { RankList: list, SelfRank: selfRow }
      }];
    },

    CSQueryGuildBattle3V3OperationLogReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildBattle3V3OperationLogResp", obj: { LogList: [] } }];
      const st = ensureBattle3v3(g);
      const logs = st.operationLogs.map(function (l) {
        return {
          OpRoleSimple: C.memberSimple(g, l.roleId, s),
          TargetRoleSimple: Number(l.targetRoleId) > 0 ? C.memberSimple(g, l.targetRoleId, s) : {},
          Type: Number(l.type) || 1,
          Param: Array.isArray(l.param) ? l.param : [],
          OpTimeMs: Number(l.opTimeMs) || 0,
          RoundIdx: Number(l.roundIdx) || 1
        };
      });
      return [{ name: "SCQueryGuildBattle3V3OperationLogResp", obj: { LogList: logs } }];
    },

    CSQueryGuildBattle3V3RoleArmyInfoReq: function (ctx, body) {
      const s = store.get();
      const targetRoleId = Number(body && body.RoleId) || roleIdOf(s);
      let targetState = s;
      if (typeof api.offlinePlayerInfo === "function" && targetRoleId !== roleIdOf(s)) {
        const info = api.offlinePlayerInfo(targetRoleId);
        if (info && info.state) targetState = info.state;
      }
      const details = armyDetailsFor(targetState);
      return [{
        name: "SCQueryGuildBattle3V3RoleArmyInfoResp",
        obj: {
          ArmyDetails: details,
          FabaoInfo: { CfgId: 0, Schedule: 0, SkinInUse: 0, RefineCntLeft: 0 }
        }
      }];
    },

    CSQueryGuildBattle3V3RoundInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildBattle3V3RoundInfoResp", obj: { RoundInfos: [] } }];
      const st = ensureBattle3v3(g);
      const enemy = enemyGuildFor(g, s);
      const stage = stageInfo(nowMs());
      const outcome = battleOutcome(g, s, st);
      let enemySimple;
      if (Array.isArray(enemy.members) && enemy.members.length) {
        const em = enemy.members.slice().sort(function (a, b) { return (Number(b.battleScore) || 0) - (Number(a.battleScore) || 0); })[0];
        enemySimple = C.memberSimple(enemy, Number(em.roleId), s);
        enemySimple.GuildPos = 10;
      } else {
        enemySimple = C.memberSimple(enemy, (Number(enemy.id) || 1) * 10 + 1, s);
        enemySimple.RoleId = (Number(enemy.id) || 1) * 10 + 1;
        enemySimple.Name = "敌盟统领";
        enemySimple.GuildId = Number(enemy.id) || 0;
        enemySimple.GuildName = enemy.name || "敌对仙门";
      }
      const weekMs = Math.floor(nowMs() / (7 * 86400 * 1000)) * 7 * 86400;
      return [{
        name: "SCQueryGuildBattle3V3RoundInfoResp",
        obj: {
          RoundInfos: [{
            Idx: stage.roundIdx,
            StartTimeSec: Math.floor(weekMs / 1000),
            BattleGuilds: [{
              GuildInfos: [
                {
                  GuildSimple: guildSimpleInfo(g, s, 1, stage.star),
                  WinRouteCount: outcome.selfWinRouteCount,
                  IsWin: outcome.isSelfWin,
                  IsFightEnd: true,
                  MvpRoleSimple: topMemberSimple(g, s)
                },
                {
                  GuildSimple: guildSimpleInfo(enemy, s, 2, stage.star),
                  WinRouteCount: outcome.enemyWinRouteCount,
                  IsWin: !outcome.isSelfWin,
                  IsFightEnd: true,
                  MvpRoleSimple: enemySimple
                }
              ],
              ReplayId: st.replayId
            }]
          }]
        }
      }];
    },

    CSQueryGuildBattle3V3BattleReplay: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const replayId = Number(body && body.ReplayId) || 1;
      if (!g) return [{ name: "SCQueryGuildBattle3V3BattleReplay", obj: { Replay: { ReplayId: replayId } } }];
      const st = ensureBattle3v3(g);
      const enemy = enemyGuildFor(g, s);
      const stage = stageInfo(nowMs());
      const outcome = battleOutcome(g, s, st);
      const guildMap = {};
      guildMap[String(Number(g.id) || 0)] = guildSimpleInfo(g, s, 1, stage.star);
      guildMap[String(Number(enemy.id) || 0)] = guildSimpleInfo(enemy, s, 2, stage.star);
      const roleMap = {};
      membersOf(g, s).forEach(function (m) {
        const rid = Number(m.roleId) || 0;
        roleMap[String(rid)] = C.memberSimple(g, rid, s);
      });
      return [{
        name: "SCQueryGuildBattle3V3BattleReplay",
        obj: {
          Replay: {
            ReplayId: replayId,
            CreateMs: nowMs(),
            TopGuildId: Number(g.id) || 0,
            BottomGuildId: Number(enemy.id) || 0,
            WinGuildId: outcome.isSelfWin ? Number(g.id) || 0 : Number(enemy.id) || 0,
            BigStageId: stage.bigStage,
            RoundIdx: stage.roundIdx,
            BattleSeed: Number(st.replayId) || 1,
            MvpRoleId: outcome.isSelfWin ? roleIdOf(s) : 0,
            GuildSimpleInfoMap: guildMap,
            RoleSimpleInfoMap: roleMap,
            TopRoadReplays: [],
            MiddleRoadReplays: [],
            BottomRoadReplays: [],
            RoleArmyInfoMap: {},
            RoleArmyTotalHpMap: {},
            TopRoadTopRoleIds: [],
            TopRoadBottomRoleIds: [],
            MiddleRoadTopRoleIds: [],
            MiddleRoadBottomRoleIds: [],
            BottomRoadTopRoleIds: [],
            BottomRoadBottomRoleIds: []
          }
        }
      }];
    }
  };

  return { handlers: handlers };
}

module.exports = createGuildBattle3v3;
