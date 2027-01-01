"use strict";
/*
 * 跨服通信的服务端权威补全：
 *   1. 王座 Boss / 守军：HD Boss 能量层数据、邪恶守军驻防详情、占领点守军详情、
 *      跨服气泡红点信息，以及按 tick 推进的 Boss 掉血/阶段/击杀/守军驻防模拟。
 *   2. 跨服战场：基于 world_state.json 的本机多账号共享报名池与实时匹配；
 *      两个本地账号同时报名会匹配进同一场战斗，单人时先进入匹配队列并在超时后用镜像补位。
 *
 * 原有 pve_war.js 的跨服战场 handler 会被本模块覆盖（显式派发按挂载顺序后写覆盖先写），
 * 因此所有响应字段保持与 proto 契约一致，同时把数据源升级为跨存档共享状态。
 */

function createCrossWar(api, C) {
  const store = api.store;

  function warWorld() {
    const w = C.world.data();
    if (!w.battlefield || typeof w.battlefield !== "object") w.battlefield = { groups: {}, nextMatchId: 910001 };
    if (!w.battlefield.groups || typeof w.battlefield.groups !== "object") w.battlefield.groups = {};
    if (!Number.isFinite(Number(w.battlefield.nextMatchId))) w.battlefield.nextMatchId = 910001;
    if (!w.throneBoss || typeof w.throneBoss !== "object") {
      w.throneBoss = { bosses: {}, evilDefends: {}, capturePoints: {}, history: [], frames: [] };
    }
    const tb = w.throneBoss;
    ["bosses", "evilDefends", "capturePoints"].forEach(function (k) {
      if (!tb[k] || typeof tb[k] !== "object") tb[k] = {};
    });
    if (!Array.isArray(tb.history)) tb.history = [];
    if (!Array.isArray(tb.frames)) tb.frames = [];
    return w;
  }

  // =====================================================================
  // 跨服战场（跨存档实时匹配）
  // =====================================================================
  const BF_MATCH_TIMEOUT_MS = 60 * 1000;
  const BF_MATCH_DURATION_MS = 30 * 1000;
  const AUTO_SOLDIER_COOLDOWN_MS = 60 * 1000;

  function tempGroup(gid) {
    const id = C.num(gid, 1) || 1;
    return {
      groupId: id, phase: 1, phaseEndMs: C.nowMs() + 3600 * 1000,
      signups: {}, matches: [], logs: [], buildings: {}, autoSoldiers: {},
      autoSoldiersLastMs: {}, streaks: {}, nextMatchId: 0
    };
  }

  function peekGroup(gid) {
    const w = warWorld();
    const key = String(C.num(gid, 1) || 1);
    return w.battlefield.groups[key] || null;
  }

  function buildingLocation(row) {
    if (!row || typeof row !== "object") return null;
    if (Array.isArray(row.location) && row.location.length >= 2) return row.location;
    if (Array.isArray(row.coordinate) && row.coordinate.length >= 2) return row.coordinate;
    return null;
  }

  function ensureGroup(groupId) {
    const w = warWorld();
    const gid = C.num(groupId, 1) || 1;
    const key = String(gid);
    if (!w.battlefield.groups[key] || typeof w.battlefield.groups[key] !== "object") {
      w.battlefield.groups[key] = {
        groupId: gid, phase: 1, phaseEndMs: C.nowMs() + 3600 * 1000,
        signups: {}, matches: [], logs: [], buildings: {}, autoSoldiers: {},
        autoSoldiersLastMs: {}, streaks: {}, nextMatchId: 0
      };
    }
    const g = w.battlefield.groups[key];
    g.groupId = gid;
    if (!g.signups || typeof g.signups !== "object") g.signups = {};
    if (!Array.isArray(g.matches)) g.matches = [];
    if (!Array.isArray(g.logs)) g.logs = [];
    if (!g.buildings || typeof g.buildings !== "object") g.buildings = {};
    if (!g.autoSoldiers || typeof g.autoSoldiers !== "object") g.autoSoldiers = {};
    if (!g.autoSoldiersLastMs || typeof g.autoSoldiersLastMs !== "object") g.autoSoldiersLastMs = {};
    if (!g.streaks || typeof g.streaks !== "object") g.streaks = {};
    if (!Number.isFinite(Number(g.phaseEndMs)) || C.num(g.phaseEndMs) <= C.nowMs()) {
      g.phaseEndMs = C.nowMs() + 3600 * 1000;
    }
    return g;
  }

  function bfAddLog(g, logType, args, ts) {
    g.logs.push({ LogType: logType || 1, TimestampMs: ts || C.nowMs(), Args: (args || []).map(String) });
    if (g.logs.length > 100) g.logs = g.logs.slice(-100);
  }

  function bfGuildSimple(signup, extra) {
    const sn = signup || {};
    return Object.assign({
      GuildId: C.num(sn.guildId),
      ServerId: C.num(sn.serverId, 1) || 1,
      Flag: C.num(sn.flagId),
      FlagColor: C.num(sn.flagColor),
      GuildName: sn.guildName || "",
      Score: C.num(sn.score),
      AttackNum: sn.joined ? 1 : 0,
      SignupNum: C.num(sn.signupStatus) > 0 ? 1 : 0,
      GuildSimpleName: sn.guildSimpleName || "",
      GuildSect: 0,
      GuildBannerColor: 0
    }, extra || {});
  }

  function bfGuildFromState(s, extra) {
    const p = (s && s.player) || {};
    const guild = s && s.guild;
    return bfGuildSimple({
      guildId: guild ? C.num(guild.id) : 0,
      serverId: C.num(p.serverId, 1) || 1,
      flagId: guild ? C.num(guild.flagId || guild.flag) : 0,
      flagColor: guild ? C.num(guild.flagColor) : 0,
      guildName: guild ? (guild.name || "") : "",
      guildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
      score: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1)),
      joined: false,
      signupStatus: 0
    }, extra || {});
  }

  function snapshotForState(s) {
    const p = s.player || {};
    const guild = s.guild;
    return {
      roleId: C.num(p.roleId),
      roleName: p.name || "道友",
      serverId: C.num(p.serverId, 1) || 1,
      guildId: guild ? C.num(guild.id) : 0,
      guildName: guild ? (guild.name || "") : "",
      guildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
      flagId: guild ? C.num(guild.flagId || guild.flag) : 0,
      flagColor: guild ? C.num(guild.flagColor) : 0,
      combat: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1))
    };
  }

  function findRealRoleEntry(roleId) {
    return C.realRoleEntry(roleId);
  }

  function roleSimpleForSignup(sn) {
    if (!sn) return C.placeholderSimple(0, "跨服对手", { CombatScore: 1 });
    const entry = findRealRoleEntry(sn.roleId);
    if (entry && entry.state) return C.roleSimpleOfState(entry.state, false);
    return C.placeholderSimple(sn.roleId, sn.roleName || ("道友" + sn.roleId), {
      CombatScore: C.num(sn.combat, 1),
      ServerId: C.num(sn.serverId, 1) || 1,
      OrgServerId: C.num(sn.serverId, 1) || 1,
      GuildId: C.num(sn.guildId),
      GuildName: sn.guildName || "",
      GuildSimpleName: sn.guildSimpleName || ""
    });
  }

  function bfRoleInfoFor(g, roleId, extra) {
    const rid = C.num(roleId);
    const sn = g.signups[String(rid)] || null;
    const entry = findRealRoleEntry(rid);
    const st = entry && entry.state ? entry.state : null;
    const simple = sn ? roleSimpleForSignup(sn) : (st ? C.roleSimpleOfState(st, false) : C.placeholderSimple(rid, "道友" + rid, { CombatScore: 1 }));
    const joinStatusMap = {};
    const signupStatusMap = {};
    Object.keys(g.signups).forEach(function (k) {
      const x = g.signups[k];
      joinStatusMap[String(x.roleId)] = C.num(x.joined) ? 1 : 0;
      signupStatusMap[String(x.roleId)] = C.num(x.signupStatus);
    });
    const info = {
      RoleSimple: simple,
      JoinStatus: sn ? (C.num(sn.joined) ? 1 : 0) : 0,
      SignupStatus: sn ? C.num(sn.signupStatus) : 0,
      JoinGuildTimeMs: C.num(st && st.guild && st.guild.joinTime) || C.num(sn && sn.signupMs) || C.nowMs(),
      JoinStatusMap: joinStatusMap,
      SignupStatusMap: signupStatusMap
    };
    return Object.assign(info, extra || {});
  }

  function bfCreateMatch(g, leftSn, rightSn) {
    const w = warWorld();
    const id = Math.max(C.num(w.battlefield.nextMatchId), C.num(g.nextMatchId) + 910001);
    w.battlefield.nextMatchId = id + 1;
    g.nextMatchId = id;
    const now = C.nowMs();
    const status = rightSn ? 1 : 0; // 0 matching, 1 fighting
    const m = {
      id: id,
      groupId: g.groupId,
      leftRoleId: leftSn ? leftSn.roleId : 0,
      rightRoleId: rightSn ? rightSn.roleId : 0,
      status: status,
      startMs: now,
      endMs: now + (status === 1 ? BF_MATCH_DURATION_MS : BF_MATCH_TIMEOUT_MS),
      frames: [],
      winnerRoleId: 0,
      winnerGuildId: 0,
      leftScore: leftSn ? C.num(leftSn.combat, 1) : 0,
      rightScore: rightSn ? C.num(rightSn.combat, 1) : 0
    };
    if (leftSn) leftSn.matchId = id;
    if (rightSn) rightSn.matchId = id;
    g.matches.push(m);
    if (g.matches.length > 200) g.matches = g.matches.slice(-200);
    bfAddLog(g, 2, ["战场匹配", leftSn ? leftSn.roleName : "空", rightSn ? rightSn.roleName : "匹配中"], now);
    return m;
  }

  function bfBuildFrames(m) {
    const total = 5;
    const leftScore = Math.max(1, C.num(m.leftScore, 1));
    const rightScore = Math.max(1, C.num(m.rightScore, 1));
    const leftWin = leftScore >= rightScore;
    const frames = [];
    let leftHp = 100;
    let rightHp = 100;
    for (let i = 1; i <= total; i++) {
      const base = Math.round(100 / total);
      leftHp = Math.max(0, leftHp - (leftWin ? Math.round(base * 0.6) : base + Math.round(base * 0.25)));
      rightHp = Math.max(0, rightHp - (leftWin ? base + Math.round(base * 0.25) : Math.round(base * 0.6)));
      frames.push({
        frame: i,
        timeMs: C.num(m.startMs) + i * Math.floor(BF_MATCH_DURATION_MS / total),
        leftHp: leftHp,
        rightHp: rightHp
      });
    }
    m.frames = frames;
    m.winnerRoleId = leftWin ? C.num(m.leftRoleId) : C.num(m.rightRoleId);
    const winnerSn = winnerRoleIdSnapshot(m);
    m.winnerGuildId = winnerSn ? C.num(winnerSn.guildId) : 0;
    m.leftScore = leftScore + (leftWin ? 100 : 40);
    m.rightScore = rightScore + (leftWin ? 40 : 100);
  }

  function winnerRoleIdSnapshot(m) {
    const g = ensureGroup(m.groupId);
    return g.signups[String(m.winnerRoleId)] || null;
  }

  function bfEnsureBotOpponent(m) {
    const g = ensureGroup(m.groupId);
    if (m.rightRoleId > 0) return;
    m.botOpponent = true;
    m.rightRoleId = -900000 - m.id;
    m.rightScore = Math.max(1, Math.round(C.num(m.leftScore, 1) * (0.8 + ((m.id % 5) * 0.1))));
    m.status = 1;
    m.startMs = C.nowMs();
    m.endMs = m.startMs + BF_MATCH_DURATION_MS;
    bfBuildFrames(m);
    bfAddLog(g, 3, ["镜像对手加入", g.signups[String(m.leftRoleId)] ? g.signups[String(m.leftRoleId)].roleName : "", "镜像·跨服"], C.nowMs());
  }

  function bfFinalizeMatch(g, m) {
    if (m.status === 2) return false;
    if (!m.rightRoleId) bfEnsureBotOpponent(m);
    if (!m.frames || !m.frames.length) bfBuildFrames(m);
    m.status = 2;
    m.endedMs = C.nowMs();
    const leftSn = g.signups[String(m.leftRoleId)];
    const rightSn = g.signups[String(m.rightRoleId)];
    const winnerSn = winnerRoleIdSnapshot(m);
    if (leftSn) {
      leftSn.score = C.num(leftSn.score) + (m.winnerRoleId === leftSn.roleId ? 100 : 40);
      leftSn.streak = C.num(leftSn.streak) + (m.winnerRoleId === leftSn.roleId ? 1 : 0);
      leftSn.matched = false;
    }
    if (rightSn) {
      rightSn.score = C.num(rightSn.score) + (m.winnerRoleId === rightSn.roleId ? 100 : 40);
      rightSn.streak = C.num(rightSn.streak) + (m.winnerRoleId === rightSn.roleId ? 1 : 0);
      rightSn.matched = false;
    }
    if (winnerSn && C.num(winnerSn.guildId) > 0) {
      const key = String(C.num(winnerSn.guildId));
      g.streaks[key] = C.num(g.streaks[key]) + 1;
    }
    bfAddLog(g, 4, ["战斗结束", winnerSn ? winnerSn.roleName : "胜者", "积分" + Math.max(m.leftScore, m.rightScore)], C.nowMs());
    return true;
  }

  function advanceGroup(g, now) {
    let changed = false;
    // 1) 超时未匹配到对手，用镜像补位，保证单人也能完成匹配；
    g.matches.forEach(function (m) {
      if (m.status === 0 && now >= C.num(m.endMs)) {
        bfEnsureBotOpponent(m);
        changed = true;
      }
      if (m.status === 1 && now >= C.num(m.endMs)) {
        if (bfFinalizeMatch(g, m)) changed = true;
      }
    });
    // 2) 让等待中的真实玩家里能配对的进入同一场战斗
    const waiting = Object.keys(g.signups).map(function (k) { return g.signups[k]; }).filter(function (sn) {
      return sn && (C.num(sn.signupStatus) === 1 || C.num(sn.signupStatus) === 2) && !sn.matched;
    }).sort(function (a, b) { return C.num(a.signupMs) - C.num(b.signupMs); });
    while (waiting.length >= 2) {
      const a = waiting.shift();
      const b = waiting.shift();
      const mA = g.matches.find(function (m) { return m.status === 0 && C.num(m.leftRoleId) === a.roleId && !C.num(m.rightRoleId); });
      let m;
      if (mA) {
        m = mA;
        m.rightRoleId = b.roleId;
        m.rightScore = C.num(b.combat, 1);
        m.status = 1;
        m.startMs = now;
        m.endMs = now + BF_MATCH_DURATION_MS;
        b.matchId = m.id;
        bfBuildFrames(m);
        bfAddLog(g, 3, ["跨服匹配成功", a.roleName, b.roleName], now);
      } else {
        const mB = g.matches.find(function (m) { return m.status === 0 && C.num(m.leftRoleId) === b.roleId && !C.num(m.rightRoleId); });
        if (mB) {
          m = mB;
          m.rightRoleId = a.roleId;
          m.rightScore = C.num(a.combat, 1);
          m.status = 1;
          m.startMs = now;
          m.endMs = now + BF_MATCH_DURATION_MS;
          a.matchId = m.id;
          bfBuildFrames(m);
          bfAddLog(g, 3, ["跨服匹配成功", b.roleName, a.roleName], now);
        } else {
          a.matched = true;
          b.matched = true;
          m = bfCreateMatch(g, a, b);
          bfBuildFrames(m);
          bfAddLog(g, 3, ["跨服匹配成功", a.roleName, b.roleName], now);
        }
      }
      a.matched = true;
      b.matched = true;
      changed = true;
    }
    // 3) 单个等待玩家：优先补位到别人已开启的匹配队列，其次自己开一间
    waiting.forEach(function (sn) {
      if (sn.matched) return;
      const openOther = g.matches.find(function (m) {
        return m.status === 0 && !C.num(m.rightRoleId) && C.num(m.leftRoleId) !== C.num(sn.roleId) &&
          now - C.num(m.startMs) <= BF_MATCH_TIMEOUT_MS;
      });
      if (openOther) {
        openOther.rightRoleId = sn.roleId;
        openOther.rightScore = C.num(sn.combat, 1);
        openOther.status = 1;
        openOther.startMs = now;
        openOther.endMs = now + BF_MATCH_DURATION_MS;
        sn.matchId = openOther.id;
        sn.matched = true;
        bfBuildFrames(openOther);
        const leftSn = g.signups[String(openOther.leftRoleId)];
        bfAddLog(g, 3, ["跨服匹配成功", leftSn ? leftSn.roleName : "", sn.roleName], now);
        changed = true;
        return;
      }
      const ownOpen = g.matches.find(function (m) { return m.status === 0 && C.num(m.leftRoleId) === sn.roleId && !C.num(m.rightRoleId); });
      if (ownOpen) return;
      sn.matched = true;
      bfCreateMatch(g, sn, null);
      changed = true;
    });
    return changed;
  }

  function advanceAllBattlefields(now) {
    const w = warWorld();
    let changed = false;
    [1, 2, 3].forEach(function (gid) {
      const key = String(gid);
      if (!w.battlefield.groups[key]) return;
      if (advanceGroup(w.battlefield.groups[key], now)) changed = true;
    });
    if (changed) C.saveWorld();
    return changed;
  }

  function bfRecordsFor(g, roleId) {
    const rid = C.num(roleId);
    if (!(rid > 0)) return [];
    const list = g.matches.filter(function (m) {
      return C.num(m.leftRoleId) === rid || C.num(m.rightRoleId) === rid;
    }).slice().sort(function (a, b) { return C.num(b.startMs) - C.num(a.startMs); });
    return list.map(function (m) { return bfRecordFromMatch(g, m, roleId); });
  }

  function bfRecordFromMatch(g, m, viewerRoleId) {
    const leftSn = g.signups[String(m.leftRoleId)] || null;
    const rightSn = g.signups[String(m.rightRoleId)] || null;
    const viewerIsLeft = C.num(viewerRoleId) === C.num(m.leftRoleId);
    const selfSn = viewerIsLeft ? leftSn : (rightSn || leftSn);
    const enemySn = viewerIsLeft ? rightSn : leftSn;
    const winSn = g.signups[String(m.winnerRoleId)] || null;
    return {
      BattleTimeSec: Math.floor(C.num(m.startMs) / 1000),
      SelfGuildInfo: bfGuildSimple(selfSn, { SignupNum: 1 }),
      EnemyGuildInfo: bfGuildSimple(enemySn || { roleName: "镜像·跨服", serverId: 2, score: C.num(m.rightScore) }, { GuildId: 0, GuildName: "", GuildSimpleName: "" }),
      WinGuildId: winSn ? C.num(winSn.guildId) : C.num(m.winnerGuildId),
      RecordId: C.num(m.id),
      RecordIdStr: "bf-" + C.num(m.id),
      GroupId: g.groupId
    };
  }

  function bfRankEntry(sn, i) {
    return {
      RoleInfo: roleSimpleForSignup(sn),
      TeamId: 1,
      PersonalScore: C.num(sn.score, sn.combat),
      OccupyTimeMs: C.num(sn.joined) ? 600000 : 0,
      KillCount: C.num(sn.streak),
      BreakCityValue: C.num(sn.score, sn.combat)
    };
  }

  function bfGuildRankList(g) {
    const map = {};
    Object.keys(g.signups).forEach(function (k) {
      const sn = g.signups[k];
      const gid = C.num(sn.guildId) || 0;
      const key = String(gid);
      if (!map[key]) {
        map[key] = {
          GuildId: gid,
          ServerId: C.num(sn.serverId, 1) || 1,
          Flag: C.num(sn.flagId),
          FlagColor: C.num(sn.flagColor),
          GuildName: sn.guildName || "",
          Score: 0,
          AttackNum: 0,
          SignupNum: 0,
          GuildSimpleName: sn.guildSimpleName || "",
          GuildSect: 0,
          GuildBannerColor: 0
        };
      }
      map[key].Score += C.num(sn.score, sn.combat);
      if (C.num(sn.signupStatus) > 0) map[key].SignupNum += 1;
      if (C.num(sn.joined)) map[key].AttackNum += 1;
    });
    const list = Object.keys(map).map(function (k) { return map[k]; });
    list.sort(function (a, b) { return C.num(b.Score) - C.num(a.Score); });
    return list;
  }

  function armyEntriesForRoles(roleIds, targetX, targetY) {
    const out = [];
    const seen = new Set();
    (roleIds || []).forEach(function (rid) {
      const id = C.num(rid);
      if (!id || seen.has(id)) return;
      seen.add(id);
      const entry = findRealRoleEntry(id);
      if (!entry) return;
      const st = entry.state || {};
      const p = st.player || {};
      const slg = st.slg || {};
      const homeX = C.num(slg.homeX, 15) || 15;
      const homeY = C.num(slg.homeY, 15) || 15;
      const armies = Array.isArray(slg.armies) ? slg.armies.slice(0, 2) : [];
      if (armies.length) {
        armies.forEach(function (a, i) {
          out.push({
            Id: C.num(a.id, C.num(p.roleId) * 100 + i),
            CityId: C.num(p.roleId),
            OwnerId: C.num(p.roleId),
            StartTime: C.num(a.startTime, C.nowMs() - 60000),
            UpdateTime: C.nowMs(),
            RemainTime: C.num(a.remainMs, 60000),
            OriginalTotalTime: C.num(a.totalMs, 120000),
            Type: 1,
            WorkType: 1,
            StartX: C.num(a.startX, homeX),
            StartY: C.num(a.startY, homeY),
            EndX: C.num(a.endX, targetX),
            EndY: C.num(a.endY, targetY),
            Head: p.name || "",
            TargetName: "王座守军",
            TargetNodeType: 43,
            EndTsMillis: C.num(a.arriveAt, C.nowMs() + 30000),
            Vwid: C.num(p.serverId, 1) || 1
          });
        });
      } else {
        out.push({
          Id: C.num(p.roleId) * 100 + 1,
          CityId: C.num(p.roleId),
          OwnerId: C.num(p.roleId),
          StartTime: C.nowMs() - 60000,
          UpdateTime: C.nowMs(),
          RemainTime: 30000,
          OriginalTotalTime: 120000,
          Type: 1,
          WorkType: 1,
          StartX: homeX,
          StartY: homeY,
          EndX: targetX,
          EndY: targetY,
          Head: p.name || "",
          TargetName: "王座守军",
          TargetNodeType: 43,
          EndTsMillis: C.nowMs() + 30000,
          Vwid: C.num(p.serverId, 1) || 1
        });
      }
    });
    return out;
  }

  // =====================================================================
  // 王座 Boss / 守军服务端权威模拟
  // =====================================================================
  function bossConfigRows() {
    return C.table("slg_mapgameplay_s0_tbmgs0boss").filter(function (r) { return C.num(r.season_id) === 0; });
  }

  function mainBossConfig() {
    const rows = bossConfigRows();
    return rows.find(function (r) { return C.num(r.slg_monster_id) > 0; }) || rows[0] || {};
  }

  function ensureBoss(sid) {
    const w = warWorld();
    const serverId = C.num(sid, 1) || 1;
    const key = String(serverId);
    if (!w.throneBoss.bosses[key] || typeof w.throneBoss.bosses[key] !== "object") {
      const cfg = mainBossConfig();
      const oneHp = Math.max(1000, C.num(cfg.one_army_hp, 11850) || 11850);
      const lureCount = Math.max(1, C.num(cfg.lure_troop_count, 25) || 25);
      const maxHp = oneHp * lureCount;
      const now = C.nowMs();
      w.throneBoss.bosses[key] = {
        serverId: serverId,
        metaId: C.num(cfg.slg_monster_id, 40101) || 40101,
        bossId: C.num(cfg.boss_id, 1) || 1,
        maxHp: maxHp,
        currentHp: maxHp,
        phaseId: 1,
        alive: true,
        battleStartMs: now - 60 * 1000,
        battleEndMs: 0,
        lastUpdateMs: now - 10 * 1000,
        totalSoldierLoss: 0,
        participants: {},
        lastHitRoleId: 0,
        lastHitName: "",
        evilDefendNodeId: 880501 + serverId,
        frames: [],
        evilLayerInfo: {
          ArmyEvilLayers: {},
          LastReduceEvilTimeMs: now - 5000,
          ArmyLastRefreshMs: {}
        },
        tentacle: { IsShown: true, IsDefeated: false, HpLeftPercent: 100, ArmyHpLeft: maxHp, ArmyHpTotal: maxHp }
      };
    }
    const boss = w.throneBoss.bosses[key];
    if (!Array.isArray(boss.frames)) boss.frames = [];
    if (!boss.participants || typeof boss.participants !== "object") boss.participants = {};
    if (!boss.evilLayerInfo || typeof boss.evilLayerInfo !== "object") {
      boss.evilLayerInfo = { ArmyEvilLayers: {}, LastReduceEvilTimeMs: C.nowMs(), ArmyLastRefreshMs: {} };
    }
    if (!boss.evilLayerInfo.ArmyEvilLayers || typeof boss.evilLayerInfo.ArmyEvilLayers !== "object") boss.evilLayerInfo.ArmyEvilLayers = {};
    if (!boss.evilLayerInfo.ArmyLastRefreshMs || typeof boss.evilLayerInfo.ArmyLastRefreshMs !== "object") boss.evilLayerInfo.ArmyLastRefreshMs = {};
    if (!Number.isFinite(Number(boss.lastUpdateMs))) boss.lastUpdateMs = C.nowMs();
    if (!(Number(boss.maxHp) > 0)) boss.maxHp = Math.max(1000, C.num(boss.currentHp, 1000));
    if (!Number.isFinite(Number(boss.currentHp))) boss.currentHp = boss.maxHp;
    return boss;
  }

  function bossAttackers(serverId) {
    const map = {};
    const sid = C.num(serverId, 1) || 1;
    C.realRoles().forEach(function (r) {
      const st = r.state || {};
      if (C.num(st.player && st.player.serverId, 1) !== sid) return;
      const slg = st.slg || {};
      if (Array.isArray(slg.armies) && slg.armies.length) map[String(r.roleId)] = r;
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  function advanceThroneBoss(now) {
    const w = warWorld();
    let changed = false;
    [1, 2].forEach(function (sid) {
      const boss = ensureBoss(sid);
      const prev = C.num(boss.lastUpdateMs, now - 10000);
      const elapsed = Math.max(0, Math.min(60000, now - prev));
      const attackers = bossAttackers(sid);
      // 邪恶能量层：参战者按时间衰减，同时把当前名单刷进 EvilLayerInfo
      Object.keys(boss.evilLayerInfo.ArmyEvilLayers).forEach(function (rid) {
        const cur = C.num(boss.evilLayerInfo.ArmyEvilLayers[rid], 0);
        if (elapsed >= 1000 && cur > 0) {
          const reduce = Math.max(1, Math.floor(elapsed / 10000));
          boss.evilLayerInfo.ArmyEvilLayers[rid] = Math.max(0, cur - reduce);
          changed = true;
        }
      });
      attackers.forEach(function (r) {
        const rid = String(r.roleId);
        if (boss.evilLayerInfo.ArmyEvilLayers[rid] === undefined) {
          boss.evilLayerInfo.ArmyEvilLayers[rid] = Math.max(0, Math.min(100, Math.floor(C.num(r.combat, 1) / 1000) + (C.num(boss.bossId, 1) * 10)));
          changed = true;
        }
        boss.evilLayerInfo.ArmyLastRefreshMs[rid] = now;
      });
      if (elapsed >= 1000) {
        boss.evilLayerInfo.LastReduceEvilTimeMs = now;
      }
      // Boss 血量只能由真实参战玩家（已派出军队）扣减；无人攻打时不掉血、不自造伤害帧
      if (boss.alive && elapsed >= 1000 && attackers.length > 0) {
        const seconds = Math.floor(elapsed / 1000);
        let perSec = 0;
        attackers.forEach(function (r) {
          perSec += Math.min(20000, Math.max(200, Math.floor(C.num(r.combat, 1) * 0.05)));
        });
        if (perSec > 0) {
          const damage = Math.max(1, perSec * seconds);
          const before = C.num(boss.currentHp);
          const after = Math.max(0, before - damage);
          boss.currentHp = after;
          boss.totalSoldierLoss = C.num(boss.totalSoldierLoss) + Math.max(1, Math.floor(damage / 200));
          const pct = Math.round((after / Math.max(1, boss.maxHp)) * 100);
          const newPhase = pct > 66 ? 1 : (pct > 33 ? 2 : 3);
          if (newPhase !== C.num(boss.phaseId)) {
            boss.phaseId = newPhase;
            changed = true;
          }
          const actor = attackers[0] || null;
          const actorId = actor ? C.num(actor.roleId) : 0;
          const actorName = actor ? (actor.name || (actor.state && actor.state.player && actor.state.player.name) || "道友") : "";
          if (actorId) {
            const p = boss.participants[String(actorId)] || { roleId: actorId, name: actorName, damage: 0, lastHitMs: 0 };
            p.damage = C.num(p.damage) + damage;
            p.lastHitMs = now;
            boss.participants[String(actorId)] = p;
            boss.lastHitRoleId = actorId;
            boss.lastHitName = actorName;
          }
          const frame = {
            timeMs: now,
            damage: damage,
            hpLeft: after,
            hpPercent: pct,
            phaseId: C.num(boss.phaseId),
            actorRoleId: actorId
          };
          boss.frames.push(frame);
          if (boss.frames.length > 50) boss.frames = boss.frames.slice(-50);
          w.throneBoss.frames.push(frame);
          if (w.throneBoss.frames.length > 100) w.throneBoss.frames = w.throneBoss.frames.slice(-100);
          if (after <= 0 && boss.alive) {
            boss.alive = false;
            boss.battleEndMs = now;
            w.throneBoss.history.push({
              serverId: sid,
              metaId: boss.metaId,
              killedMs: now,
              lastHitRoleId: actorId,
              lastHitName: actorName,
              totalDamage: boss.maxHp
            });
            if (w.throneBoss.history.length > 50) w.throneBoss.history = w.throneBoss.history.slice(-50);
          }
          changed = true;
        }
      }
      boss.lastUpdateMs = now;
    });
    if (changed) C.saveWorld();
    return changed;
  }

  function bossStatusObj(boss) {
    return {
      Vwid: C.num(boss.serverId, 1) || 1,
      IsAlive: !!boss.alive,
      BattleStartTimeMs: C.num(boss.battleStartMs),
      TotalSoilderLoss: C.num(boss.totalSoldierLoss),
      ParticipateCount: Object.keys(boss.participants || {}).length,
      BattleEndTimeMs: C.num(boss.battleEndMs)
    };
  }

  function evilLayerData(sid) {
    const boss = ensureBoss(sid);
    const layers = {};
    const refresh = {};
    Object.keys(boss.evilLayerInfo.ArmyEvilLayers).forEach(function (k) {
      layers[k] = C.num(boss.evilLayerInfo.ArmyEvilLayers[k]);
    });
    Object.keys(boss.evilLayerInfo.ArmyLastRefreshMs).forEach(function (k) {
      refresh[k] = C.num(boss.evilLayerInfo.ArmyLastRefreshMs[k]);
    });
    return {
      Vwid: C.num(sid, 1) || 1,
      ArmyEvilLayers: layers,
      LastReduceEvilTimeMs: C.num(boss.evilLayerInfo.LastReduceEvilTimeMs),
      EvilLayerInfo: {
        ArmyEvilLayers: layers,
        LastReduceEvilTimeMs: C.num(boss.evilLayerInfo.LastReduceEvilTimeMs),
        ArmyLastRefreshMs: refresh
      }
    };
  }

  function buildEvilDefendNode(nodeId, s) {
    const w = warWorld();
    const id = C.num(nodeId) || (880501 + C.serverIdOf(s));
    const key = String(id);
    const existing = w.throneBoss.evilDefends[key];
    if (existing && typeof existing === "object") {
      if (!Array.isArray(existing.garrisonRoleIds)) existing.garrisonRoleIds = [];
      return existing;
    }
    const tentaclePos = String(C.table("slg_mapgameplay_s0_tbmgs0constant")[0] && C.table("slg_mapgameplay_s0_tbmgs0constant")[0].tentacle_position || "10;10|24;10|24;24|10;24")
      .split("|").map(function (p) { return p.split(";").map(C.num); });
    const idx = Math.abs(id) % Math.max(1, tentaclePos.length);
    const pos = tentaclePos[idx] || [12, 12];
    return {
      nodeId: id,
      serverId: C.serverIdOf(s),
      posX: C.num(pos[0], 12),
      posY: C.num(pos[1], 12),
      nodeType: 43,
      garrisonRoleIds: [],
      updateMs: C.nowMs()
    };
  }

  function buildCapturePointNode(nodeId, s) {
    const w = warWorld();
    const id = C.num(nodeId) || 980001;
    const key = String(id);
    const existing = w.throneBoss.capturePoints[key];
    if (existing && typeof existing === "object") {
      if (!Array.isArray(existing.garrisonRoleIds)) existing.garrisonRoleIds = [];
      return existing;
    }
    const row = C.table("gvg_gvg_building_tbgvgbuilding").find(function (r) {
      return C.num(r.id) === id;
    }) || null;
    const loc = buildingLocation(row);
    return {
      nodeId: id,
      serverId: C.serverIdOf(s),
      posX: loc ? C.num(loc[0], 100 + (Math.abs(id) % 60)) : (100 + (Math.abs(id) % 60)),
      posY: loc ? C.num(loc[1], 100 + (Math.abs(id) % 37)) : (100 + (Math.abs(id) % 37)),
      nodeType: 35,
      guildId: 0,
      guildName: "",
      guildSimpleName: "",
      garrisonRoleIds: [],
      updateMs: C.nowMs()
    };
  }

  function roleIdsForGarrison(node, s, preferGuild) {
    const ids = [];
    if (!node || !Array.isArray(node.garrisonRoleIds)) return ids;
    node.garrisonRoleIds.forEach(function (rid) {
      const n = C.num(rid);
      if (n > 0 && ids.indexOf(n) < 0 && ids.length < 12) ids.push(n);
    });
    return ids;
  }

  function successCountForRole(s) {
    const rid = C.roleIdOf(s);
    const guildId = s.guild ? C.num(s.guild.id) : 0;
    const w = warWorld();
    let best = 0;
    [1, 2, 3].forEach(function (gid) {
      const g = w.battlefield.groups[String(gid)];
      if (!g) return;
      const sn = g.signups && g.signups[String(rid)];
      if (sn) best = Math.max(best, C.num(sn.streak));
      if (guildId > 0 && g.streaks) best = Math.max(best, C.num(g.streaks[String(guildId)]));
      if (Array.isArray(g.matches)) {
        let wins = 0;
        g.matches.forEach(function (m) {
          if (C.num(m.status) === 2 && C.num(m.winnerRoleId) === rid) wins++;
        });
        best = Math.max(best, wins);
      }
    });
    return best;
  }

  // =====================================================================
  // handlers
  // =====================================================================
  const handlers = {
    // ---- 王座 Boss / 守军 ----
    CSHdThroneBossGameDataReq: function (ctx, body) {
      const s = store.get();
      const sid = C.num(body && body.Vwid) || C.serverIdOf(s);
      const now = C.nowMs();
      advanceThroneBoss(now);
      const boss = ensureBoss(sid);
      const data = evilLayerData(sid);
      const out = [C.buildResponse("SCHdThroneBossGameDataNtf", data)];
      out.push(C.buildResponse("SCThroneBossStatusNtf", bossStatusObj(boss)));
      const damage = {};
      (boss.frames || []).slice(-5).forEach(function (f) {
        if (f.actorRoleId) damage[String(f.actorRoleId)] = C.num(damage[String(f.actorRoleId)]) + C.num(f.damage);
      });
      if (Object.keys(damage).length) out.push(C.buildResponse("SCThroneBossBatchDamageNtf", { ArmyDamage: damage }));
      C.saveWorld();
      return out;
    },

    CSQueryHdBossDefenderDetailReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      advanceThroneBoss(now);
      const w = warWorld();
      const hdMap = (w.throneBoss.hdBossDefends && typeof w.throneBoss.hdBossDefends === "object") ? w.throneBoss.hdBossDefends : {};
      const id = C.num(body && body.NodeId) || (880601 + C.serverIdOf(s));
      const key = String(id);
      let node = hdMap[key];
      if (!node || typeof node !== "object") {
        const constRow = C.table("slg_mapgameplay_s0_tbmgs0constant")[0] || {};
        const positions = String(constRow.final_boss_battle_position || "12;12|22;12|22;22|12;22")
          .split("|").map(function (p) { return p.split(";").map(C.num); });
        const idx = Math.abs(id) % Math.max(1, positions.length);
        const pos = positions[idx] || [12, 12];
        node = {
          nodeId: id,
          serverId: C.serverIdOf(s),
          posX: C.num(pos[0], 12),
          posY: C.num(pos[1], 12),
          nodeType: 41,
          garrisonRoleIds: [],
          updateMs: now
        };
      }
      const roleIds = roleIdsForGarrison(node, s, false);
      const armies = armyEntriesForRoles(roleIds, node.posX, node.posY);
      const players = roleIds.map(function (rid) { return C.realRoleSimple(rid); });
      return [C.buildResponse("SCQueryHdBossDefenderDetailResp", {
        NodeId: node.nodeId,
        PosX: node.posX,
        PosY: node.posY,
        NodeType: node.nodeType,
        ArmyInfos: armies,
        PlayerInfos: players
      })];
    },

    CSQueryThroneBossEvilDefendDetailReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      advanceThroneBoss(now);
      const node = buildEvilDefendNode(C.num(body && body.NodeId), s);
      const roleIds = roleIdsForGarrison(node, s, false);
      const armies = armyEntriesForRoles(roleIds, node.posX, node.posY);
      const players = roleIds.map(function (rid) { return C.realRoleSimple(rid); });
      return [C.buildResponse("SCQueryThroneBossEvilDefendDetailResp", {
        NodeId: node.nodeId,
        PosX: node.posX,
        PosY: node.posY,
        NodeType: node.nodeType,
        ArmyInfos: armies,
        PlayerInfos: players
      })];
    },

    CSQueryCapturePointGarrisonDetailReq: function (ctx, body) {
      const s = store.get();
      const node = buildCapturePointNode(C.num(body && body.NodeId), s);
      const roleIds = roleIdsForGarrison(node, s, true);
      const armies = armyEntriesForRoles(roleIds, node.posX, node.posY);
      const players = roleIds.map(function (rid) { return C.realRoleSimple(rid); });
      return [C.buildResponse("SCQueryCapturePointGarrisonDetailResp", {
        NodeId: node.nodeId,
        PosX: node.posX,
        PosY: node.posY,
        NodeType: node.nodeType,
        ArmyInfos: armies,
        PlayerInfos: players,
        GuildId: C.num(node.guildId),
        GuildName: node.guildName || "",
        GuildSimpleName: node.guildSimpleName || ""
      })];
    },

    CSFetchGvGBubbleInfoReq: function (ctx, body) {
      const s = store.get();
      advanceThroneBoss(C.nowMs());
      const tb = warWorld().throneBoss;
      const aliveLines = [1, 2].filter(function (sid) {
        const b = tb.bosses[String(sid)];
        return b ? !!b.alive : true;
      }).length;
      const mingxiao = [1, 2].map(function (sid) {
        const roles = C.realRoles().filter(function (r) { return C.num(r.serverId, 1) === sid; });
        const defendNodes = Object.keys(tb.evilDefends).filter(function (k) {
          return C.num(tb.evilDefends[k].serverId, 1) === sid;
        }).length;
        return { RegionId: sid, TotalDefendCount: Math.max(1, roles.length + defendNodes) };
      });
      return [C.buildResponse("SCFetchGvGBubbleInfoResp", {
        MingxiaoInfos: mingxiao,
        ThroneBossInfo: { TotalLineCount: Math.max(1, aliveLines) }
      })];
    },

    // ---- 跨服战场（覆盖 pve_war 的本地单存档版本） ----
    CSQueryBattleFieldActInfoReq: function (ctx, body) {
      const s = store.get();
      const gid = C.num(body && body.GroupId, 1) || 1;
      const now = C.nowMs();
      const g = peekGroup(gid) || tempGroup(gid);
      const changed = advanceGroup(g, now);
      const selfSn = g.signups[String(C.roleIdOf(s))] || null;
      const signups = Object.keys(g.signups).map(function (k) { return g.signups[k]; });
      const mainIds = signups.filter(function (x) { return C.num(x.signupStatus) === 1; }).map(function (x) { return C.num(x.guildId) || C.num(x.roleId); });
      const backIds = signups.filter(function (x) { return C.num(x.signupStatus) === 2; }).map(function (x) { return C.num(x.guildId) || C.num(x.roleId); });
      const enemySignups = signups.filter(function (x) { return C.num(x.serverId, 1) !== C.serverIdOf(s); });
      const selfGuild = bfGuildFromState(s, {
        SignupNum: C.num(selfSn && selfSn.signupStatus) > 0 ? 1 : 0,
        AttackNum: selfSn && selfSn.joined ? 1 : 0,
        Score: C.num(selfSn && selfSn.score, Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1)))
      });
      const topSn = signups.slice().sort(function (a, b) { return C.num(b.score, b.combat) - C.num(a.score, a.combat); })[0] || null;
      if (changed) C.saveWorld();
      return [C.buildResponse("SCQueryBattleFieldActInfoResp", {
        Status: C.num(g.phase, 1) || 1,
        CurGuildRank: 1,
        NextPhaseSec: Math.floor(C.num(g.phaseEndMs) / 1000),
        CanPlay: true,
        CurSignupNum: mainIds.length,
        CurAttackNum: signups.filter(function (x) { return C.num(x.joined); }).length,
        SelfGuildSimple: selfGuild,
        EnemyGuildSimple: bfGuildSimple(enemySignups[0] || { guildId: 0, guildName: "", serverId: C.serverIdOf(s) === 1 ? 2 : 1 }, {}),
        MvpInfo: { RoleSimple: topSn ? roleSimpleForSignup(topSn) : C.roleSimple(s), Score: topSn ? C.num(topSn.score, topSn.combat) : Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1)), Rank: 1 },
        WinGuildId: C.num(topSn && topSn.guildId),
        GuildCount: new Set(signups.map(function (x) { return C.num(x.guildId); })).size,
        CanJoinBattle: true,
        JoinStatus: selfSn && selfSn.joined ? 1 : 0,
        BFAttackStartMs: now,
        BFAttackEndMs: now + 3600 * 1000,
        EnemySignupNum: enemySignups.length,
        CurBackUpNum: backIds.length,
        CurScore: C.num(selfSn && selfSn.score, Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1))),
        CurEnemyAttackNum: enemySignups.filter(function (x) { return C.num(x.joined); }).length,
        CurEnemyScore: enemySignups.reduce(function (a, x) { return a + C.num(x.score, x.combat); }, 0),
        BFUniqueId: "bf-" + gid,
        GroupId: gid,
        MainForceIds: mainIds.length ? mainIds : (s.guild ? [C.num(s.guild.id)] : []),
        BackUpIds: backIds
      })];
    },

    CSQueryAllBattleFieldActInfoReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      let changed = false;
      const infos = [1, 2, 3].map(function (gid) {
        const g = peekGroup(gid) || tempGroup(gid);
        if (advanceGroup(g, now)) changed = true;
        const signups = Object.keys(g.signups).map(function (k) { return g.signups[k]; });
        const selfSn = g.signups[String(C.roleIdOf(s))] || null;
        return {
          Status: C.num(g.phase, 1) || 1,
          CurGuildRank: 1,
          NextPhaseSec: Math.floor(C.num(g.phaseEndMs) / 1000),
          CanPlay: true,
          CurSignupNum: signups.length,
          CurAttackNum: signups.filter(function (x) { return C.num(x.joined); }).length,
          SelfGuildSimple: bfGuildFromState(s, { SignupNum: selfSn ? 1 : 0 }),
          EnemyGuildSimple: bfGuildSimple({ guildId: 0, guildName: "", serverId: C.serverIdOf(s) === 1 ? 2 : 1 }, {}),
          MvpInfo: { RoleSimple: C.roleSimple(s), Score: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1)), Rank: 1 },
          WinGuildId: 0,
          GuildCount: new Set(signups.map(function (x) { return C.num(x.guildId); })).size,
          CanJoinBattle: true,
          JoinStatus: selfSn && selfSn.joined ? 1 : 0,
          BFAttackStartMs: now,
          BFAttackEndMs: now + 3600 * 1000,
          EnemySignupNum: signups.filter(function (x) { return C.num(x.serverId, 1) !== C.serverIdOf(s); }).length,
          CurBackUpNum: signups.filter(function (x) { return C.num(x.signupStatus) === 2; }).length,
          CurScore: C.num(selfSn && selfSn.score, Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1))),
          CurEnemyAttackNum: 0,
          CurEnemyScore: 0,
          BFUniqueId: "bf-" + gid,
          GroupId: gid,
          MainForceIds: selfSn ? [C.num(selfSn.roleId)] : [],
          BackUpIds: [],
          BFVwid: C.serverIdOf(s)
        };
      });
      if (changed) C.saveWorld();
      return [C.buildResponse("SCQueryAllBattleFieldActInfoResp", { ActInfos: infos })];
    },

    CSQueryBattleFieldSignupListReq: function (ctx, body) {
      const s = store.get();
      const gid = C.num(body && body.GroupId, 1) || 1;
      const g = peekGroup(gid) || tempGroup(gid);
      if (advanceGroup(g, C.nowMs())) C.saveWorld();
      const all = Object.keys(g.signups).map(function (k) { return g.signups[k]; });
      const main = all.filter(function (x) { return C.num(x.signupStatus) === 1 && C.num(x.serverId, 1) === C.serverIdOf(s); });
      const back = all.filter(function (x) { return C.num(x.signupStatus) === 2 && C.num(x.serverId, 1) === C.serverIdOf(s); });
      const mapList = function (x) { return bfRoleInfoFor(g, x.roleId); };
      return [C.buildResponse("SCQueryBattleFieldSignupListResp", {
        MainForceList: main.length ? main.map(mapList) : all.filter(function (x) { return C.num(x.signupStatus) === 1; }).map(mapList),
        BackUpList: back.map(mapList)
      })];
    },

    CSQueryBattleFieldSettingInfoReq: function (ctx, body) {
      const s = store.get();
      const gid = C.num(body && body.GroupId, 1) || 1;
      const g = peekGroup(gid) || tempGroup(gid);
      if (advanceGroup(g, C.nowMs())) C.saveWorld();
      const all = Object.keys(g.signups).map(function (k) { return g.signups[k]; });
      const list = all.length ? all : [{ roleId: C.roleIdOf(s), signupStatus: 0 }];
      return [C.buildResponse("SCQueryBattleFieldSettingInfoResp", {
        RoleList: list.map(function (x) { return bfRoleInfoFor(g, x.roleId); })
      })];
    },

    CSBattleFieldSignupReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      const gid = C.num(body && body.GroupId, 1) || 1;
      const status = C.num(body && body.SignupStatus, 1);
      const g = ensureGroup(gid);
      let sn = g.signups[String(rid)];
      if (!sn) {
        sn = snapshotForState(s);
        sn.signupMs = now;
        sn.score = sn.combat;
        sn.streak = 0;
        g.signups[String(rid)] = sn;
      }
      sn.signupStatus = status;
      sn.joined = status > 0 ? 1 : 0;
      sn.serverId = C.serverIdOf(s);
      sn.combat = Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1));
      sn.matched = false;
      sn.groupId = gid;
      bfAddLog(g, 1, [status > 0 ? "报名跨服战场" : "取消报名", sn.roleName], now);
      advanceGroup(g, now);
      C.saveWorld();
      const legacy = C.ensureCross(s, "battleField", function () { return {}; });
      legacy.signupStatus = status;
      legacy.groupId = gid;
      C.save(s);
      return [C.buildResponse("SCBattleFieldSignupResp", { SelfInfo: bfRoleInfoFor(g, rid) })];
    },

    CSBattleFieldChangeSettingReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      const selfRid = C.roleIdOf(s);
      const requestedRid = C.num(body && body.RoleId);
      if (requestedRid > 0 && requestedRid !== selfRid) {
        return [C.buildResponse("SCError", { ErrCode: 1, ErrMessage: "无权修改他人跨服战场设置", DebugMessage: "" })];
      }
      const targetRoleId = selfRid;
      const groupId = C.num(body && body.GroupId, 1) || 1;
      const setStatus = C.num(body && body.SetStatus);
      if (setStatus < 0 || setStatus > 2) {
        return [C.buildResponse("SCError", { ErrCode: 2, ErrMessage: "无效的跨服战场设置状态", DebugMessage: "" })];
      }
      const g = ensureGroup(groupId);
      let sn = g.signups[String(targetRoleId)];
      if (!sn) {
        sn = snapshotForState(s);
        sn.roleId = targetRoleId;
        sn.signupMs = now;
        sn.score = sn.combat;
        sn.streak = 0;
        g.signups[String(targetRoleId)] = sn;
      }
      sn.signupStatus = setStatus;
      sn.joined = setStatus > 0 ? 1 : 0;
      sn.serverId = C.serverIdOf(s);
      sn.combat = Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1));
      bfAddLog(g, 1, ["战场设置变更", sn.roleName, "状态" + setStatus], now);
      advanceGroup(g, now);
      C.saveWorld();
      return [C.buildResponse("SCBattlFieldChangeSettingResp", { RoleInfo: bfRoleInfoFor(g, targetRoleId) })];
    },

    CSQueryBattleFieldHistoryRecordReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      let changed = false;
      const records = [];
      [1, 2, 3].forEach(function (gid) {
        const g = peekGroup(gid);
        if (!g) return;
        if (advanceGroup(g, now)) changed = true;
        bfRecordsFor(g, rid).forEach(function (r) { records.push(r); });
      });
      records.sort(function (a, b) { return C.num(b.BattleTimeSec) - C.num(a.BattleTimeSec); });
      const ownGuildId = s.guild ? C.num(s.guild.id) : 0;
      let winCount = 0;
      if (ownGuildId > 0) {
        winCount = records.filter(function (r) {
          return C.num(r.WinGuildId) > 0 && C.num(r.WinGuildId) === ownGuildId;
        }).length;
      } else {
        [1, 2, 3].forEach(function (gid) {
          const g = peekGroup(gid);
          if (!g || !Array.isArray(g.matches)) return;
          g.matches.forEach(function (m) {
            if (C.num(m.status) === 2 && C.num(m.winnerRoleId) === rid) winCount++;
          });
        });
      }
      if (changed) C.saveWorld();
      return [C.buildResponse("SCQueryBattleFieldHistoryRecordResp", {
        RecordList: records.slice(0, 50),
        HistoryBattleCount: records.length,
        WinCount: winCount
      })];
    },

    CSQueryBattleFieldRecordDetailReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      const wanted = C.num(body && body.RecordId) || 0;
      const wantedStr = String((body && body.RecordIdStr) || "");
      let foundG = null;
      let foundM = null;
      let changed = false;
      [1, 2, 3].forEach(function (gid) {
        const g = peekGroup(gid);
        if (!g) return;
        if (advanceGroup(g, now)) changed = true;
        if (foundM) return;
        const m = (g.matches || []).find(function (x) {
          return (wanted && C.num(x.id) === wanted) ||
            (wantedStr && wantedStr === "bf-" + C.num(x.id));
        });
        if (m) { foundG = g; foundM = m; }
      });
      if (changed) C.saveWorld();
      if (!foundM) {
        // 不存在的战报直接返回空结构，不回退他人战报/不新建对局
        return [C.buildResponse("SCQueryBattlFieldRecordDetailResp", {
          SelfRankList: [],
          EnemyRankList: []
        })];
      }
      const rec = bfRecordFromMatch(foundG, foundM, rid);
      const leftSn = foundG.signups[String(foundM.leftRoleId)] || null;
      const rightSn = foundG.signups[String(foundM.rightRoleId)] || null;
      const mkRank = function (sn, idx) {
        if (!sn) return null;
        return { RoleSimple: roleSimpleForSignup(sn), Score: C.num(sn.score, sn.combat), Rank: idx + 1 };
      };
      const selfList = [];
      if (leftSn) selfList.push(mkRank(leftSn, 0));
      if (rightSn) selfList.push(mkRank(rightSn, 1));
      const selfSorted = selfList.filter(Boolean);
      const enemyList = [];
      C.realRoles().forEach(function (r) {
        if (C.num(r.serverId, 1) === C.serverIdOf(s)) return;
        if (enemyList.length >= 5) return;
        enemyList.push({ RoleSimple: C.roleSimpleOfState(r.state, false), Score: C.num(r.combat), Rank: enemyList.length + 1 });
      });
      if (!enemyList.length && rightSn) enemyList.push(mkRank(rightSn, 0));
      return [C.buildResponse("SCQueryBattlFieldRecordDetailResp", {
        RecordSimple: rec,
        SelfRankList: selfSorted.length ? selfSorted : [{ RoleSimple: C.roleSimple(s), Score: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1)), Rank: 1 }],
        EnemyRankList: enemyList
      })];
    },

    CSBattleFieldPlayerEnterReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const gid = C.num(body && body.GroupId, 1) || 1;
      const now = C.nowMs();
      const g = ensureGroup(gid);
      let sn = g.signups[String(rid)];
      if (!sn) {
        sn = snapshotForState(s);
        sn.signupMs = now;
        sn.score = sn.combat;
        sn.streak = 0;
        sn.signupStatus = 1;
        g.signups[String(rid)] = sn;
      }
      sn.entered = true;
      sn.joined = 1;
      bfAddLog(g, 5, ["进入跨服战场", sn.roleName], now);
      advanceGroup(g, now);
      C.saveWorld();
      return [C.buildResponse("SCBattleFieldPlayerEnterResp", {})];
    },

    CSBattleFieldPlayerQuitReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      let changed = false;
      [1, 2, 3].forEach(function (gid) {
        const g = peekGroup(gid);
        if (!g) return;
        const sn = g.signups[String(rid)];
        if (sn && sn.entered) {
          sn.entered = false;
          bfAddLog(g, 5, ["离开跨服战场", sn.roleName], now);
          changed = true;
        }
      });
      if (changed) C.saveWorld();
      return [C.buildResponse("SCBattleFieldPlayerQuitResp", {})];
    },

    CSBattleFieldClearBFInfoReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      let changed = false;
      [1, 2, 3].forEach(function (gid) {
        const g = peekGroup(gid);
        if (!g) return;
        if (g.signups[String(rid)]) {
          g.signups[String(rid)].signupStatus = 0;
          g.signups[String(rid)].joined = 0;
          g.signups[String(rid)].entered = false;
          g.signups[String(rid)].matched = false;
          bfAddLog(g, 5, ["重置战场信息", g.signups[String(rid)].roleName], now);
          changed = true;
        }
      });
      const cs = C.ensureCross(s, "battleField", function () { return {}; });
      const prevRewarded = cs.streak && Array.isArray(cs.streak.rewarded) ? cs.streak.rewarded.slice() : [];
      cs.autoSoldiers = 0;
      cs.streak = { count: 0, rewarded: prevRewarded };
      if (changed) C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCBattleFieldPlayerQuitResp", {})];
    },

    CSBattleFieldPlayerCollectAutoSoldiersReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const gid = C.num(body && (body.GroupId || body.BattleFieldType), 1) || 1;
      const existingGroup = peekGroup(gid);
      const existingSn = existingGroup && existingGroup.signups ? existingGroup.signups[String(rid)] : null;
      if (!existingSn) {
        return [C.buildResponse("SCBattleFieldPlayerCollectAutoSoldiersResp", { CollectNum: existingGroup ? C.num(existingGroup.autoSoldiers[String(rid)]) : 0 })];
      }
      const g = ensureGroup(gid);
      const now = C.nowMs();
      const sn = g.signups[String(rid)] || existingSn;
      if (!g.autoSoldiersLastMs || typeof g.autoSoldiersLastMs !== "object") g.autoSoldiersLastMs = {};
      const cs = C.ensureCross(s, "battleField", function () { return {}; });
      const last = Math.max(C.num(g.autoSoldiersLastMs[String(rid)]), C.num(cs.lastAutoCollectMs));
      if (last > 0 && now - last < AUTO_SOLDIER_COOLDOWN_MS) {
        // 冷却期内重复征收不再发放，堵住无限刷兵力漏洞
        return [C.buildResponse("SCBattleFieldPlayerCollectAutoSoldiersResp", { CollectNum: C.num(g.autoSoldiers[String(rid)]) })];
      }
      const gain = 1000 + Math.max(0, Object.keys(g.signups).filter(function (k) {
        return C.num(g.signups[k].signupStatus) > 0 && C.num(g.signups[k].serverId, 1) === C.serverIdOf(s);
      }).length * 100);
      const total = C.num(g.autoSoldiers[String(rid)]) + gain;
      g.autoSoldiers[String(rid)] = total;
      g.autoSoldiersLastMs[String(rid)] = now;
      cs.autoSoldiers = total;
      cs.lastAutoCollectMs = now;
      bfAddLog(g, 6, ["征收自动兵力", sn.roleName || (s.player.name || ""), "+" + gain], now);
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCBattleFieldPlayerCollectAutoSoldiersResp", { CollectNum: total })];
    },

    CSBattleFieldQueryBuildingDetailReq: function (ctx, body) {
      const s = store.get();
      const id = C.num(body && body.BuildingId) || 1;
      const gid = C.num(body && body.GroupId, 1) || 1;
      const g = peekGroup(gid) || tempGroup(gid);
      const now = C.nowMs();
      const changed = advanceGroup(g, now);
      const rows = C.table("battlefield_tbbattlefieldbuilding");
      const cfg = rows.find(function (r) { return C.num(r.id) === id; }) || null;
      const loc = buildingLocation(cfg);
      const defPosX = loc ? C.num(loc[0], id * 10) : id * 10;
      const defPosY = loc ? C.num(loc[1], id * 5) : id * 5;
      const stored = (g.buildings && g.buildings[String(id)]) || null;
      // 查询只读取/展示配置与已有驻防，不自动创建建筑或塞入假驻防
      const b = stored || {
        buildingId: id,
        guildId: 0,
        guildName: "",
        guildSimpleName: "",
        posX: defPosX,
        posY: defPosY,
        teamId: 1,
        garrisonRoleIds: [],
        ownerServerId: C.serverIdOf(s),
        updateMs: now
      };
      const roleIds = roleIdsForGarrison({ garrisonRoleIds: b.garrisonRoleIds }, s, false);
      const players = roleIds.map(function (rid) { return C.realRoleSimple(rid); });
      const posX = C.num(b.posX, defPosX);
      const posY = C.num(b.posY, defPosY);
      const armies = armyEntriesForRoles(roleIds, posX, posY);
      if (changed) C.saveWorld();
      return [C.buildResponse("SCBattleFieldQueryBuildingDetailResp", {
        BuildingId: id,
        PosX: posX,
        PosY: posY,
        GuildId: C.num(b.guildId),
        GuildName: b.guildName || "",
        ArmyInfos: armies,
        PlayerInfos: players,
        TeamInfos: [1],
        BuildingBelongTeamId: 1,
        GuildSimpleName: b.guildSimpleName || "",
        TmpOccupyTeamId: 0
      })];
    },

    CSBattleFieldQueryBuildingGarrisonReq: function (ctx, body) {
      const s = store.get();
      const id = C.num(body && body.BuildingId) || 1;
      const gid = C.num(body && body.GroupId, 1) || 1;
      const g = peekGroup(gid) || tempGroup(gid);
      const changed = advanceGroup(g, C.nowMs());
      const b = (g.buildings && g.buildings[String(id)]) || null;
      const rows = C.table("battlefield_tbbattlefieldbuilding");
      const cfg = rows.find(function (r) { return C.num(r.id) === id; }) || null;
      const loc = buildingLocation(cfg);
      const defPosX = loc ? C.num(loc[0], 102) : 102;
      const defPosY = loc ? C.num(loc[1], 102) : 102;
      const roleIds = b ? roleIdsForGarrison({ garrisonRoleIds: b.garrisonRoleIds }, s, false) : [];
      const posX = b ? C.num(b.posX, defPosX) : defPosX;
      const posY = b ? C.num(b.posY, defPosY) : defPosY;
      const players = roleIds.map(function (rid) { return C.realRoleSimple(rid); });
      const armies = armyEntriesForRoles(roleIds, posX, posY);
      if (changed) C.saveWorld();
      return [C.buildResponse("SCBattleFieldQueryBuildingGarrisonResp", {
        Vwid: C.serverIdOf(s),
        BuildingId: id,
        PosX: posX,
        PosY: posY,
        TeamId: 1,
        ArmyInfos: armies,
        PlayerInfos: players
      })];
    },

    CSQueryBattleFieldRankReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      const map = {};
      let changed = false;
      [1, 2, 3].forEach(function (gid) {
        const g = peekGroup(gid);
        if (!g) return;
        if (advanceGroup(g, now)) changed = true;
        Object.keys(g.signups).forEach(function (k) {
          const sn = g.signups[k];
          if (C.num(sn.signupStatus) <= 0) return;
          const key = String(sn.roleId);
          if (!map[key] || C.num(sn.score, sn.combat) > C.num(map[key].score, map[key].combat)) {
            map[key] = Object.assign({ groupId: gid }, sn);
          }
        });
      });
      if (!map[String(rid)]) {
        const sn = snapshotForState(s);
        sn.signupMs = now;
        sn.score = sn.combat;
        sn.streak = 0;
        sn.signupStatus = 0;
        map[String(rid)] = Object.assign({ groupId: 1 }, sn);
      }
      const list = Object.keys(map).map(function (k) { return map[k]; });
      list.sort(function (a, b) { return C.num(b.score, b.combat) - C.num(a.score, a.combat); });
      const ranks = list.map(function (sn, i) { return bfRankEntry(sn, i); });
      if (changed) C.saveWorld();
      return [C.buildResponse("SCQueryBattleFieldRankResp", {
        Vwid: C.num(body && body.Vwid) || C.serverIdOf(s),
        RankList: ranks
      })];
    },

    CSBattleFieldQueryBattleLogReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      const logs = [];
      let changed = false;
      [1, 2, 3].forEach(function (gid) {
        const g = peekGroup(gid);
        if (!g) return;
        if (advanceGroup(g, now)) changed = true;
        (g.logs || []).slice(-20).forEach(function (l) { logs.push(l); });
      });
      // 无日志时返回空列表，不再现造“驻守跨服战场”假记录
      logs.sort(function (a, b) { return C.num(a.TimestampMs) - C.num(b.TimestampMs); });
      if (changed) C.saveWorld();
      return [C.buildResponse("SCBattleFieldQueryBattleLogResp", { Logs: logs.slice(-30) })];
    },

    CSQueryBattleFieldStreakRankListReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      // 汇总三个分组里所有报名仙门的积分，作为连胜榜
      const guildMap = {};
      let changed = false;
      [1, 2, 3].forEach(function (gid) {
        const gg = peekGroup(gid);
        if (!gg) return;
        if (advanceGroup(gg, now)) changed = true;
        bfGuildRankList(gg).forEach(function (gld) {
          const key = String(C.num(gld.GuildId));
          if (!guildMap[key]) guildMap[key] = Object.assign({}, gld, { Score: 0, SignupNum: 0, AttackNum: 0 });
          guildMap[key].Score += C.num(gld.Score);
          guildMap[key].SignupNum += C.num(gld.SignupNum);
          guildMap[key].AttackNum += C.num(gld.AttackNum);
        });
      });
      const guilds = Object.keys(guildMap).map(function (k) { return guildMap[k]; })
        .sort(function (a, b) { return C.num(b.Score) - C.num(a.Score); });
      const pbGuild = function (x, rank) {
        return {
          GuildId: C.num(x.GuildId),
          GuildName: x.GuildName || "",
          GuildFlagId: C.num(x.Flag, 1) || 1,
          GuildFlagColor: C.num(x.FlagColor),
          GuildRegionColor: 0,
          ServerId: C.num(x.ServerId, 1) || 1,
          OrgServerId: C.num(x.ServerId, 1) || 1,
          GuildSimpleName: x.GuildSimpleName || "",
          GuildLevel: 1,
          GuildSect: C.num(x.GuildSect),
          GuildBannerColor: C.num(x.GuildBannerColor),
          CombatScore: C.num(x.Score),
          Score: C.num(x.Score),
          Rank: rank || 0
        };
      };
      const pbList = guilds.map(function (x, i) { return pbGuild(x, i + 1); });
      const selfEntry = s.guild ? pbList.find(function (x) { return C.num(x.GuildId) === C.num(s.guild.id); }) : null;
      const selfGuild = selfEntry || (s.guild ? {
        GuildId: C.num(s.guild.id),
        GuildName: s.guild.name || "",
        GuildFlagId: C.num(s.guild.flagId || s.guild.flag, 1) || 1,
        GuildFlagColor: C.num(s.guild.flagColor),
        GuildRegionColor: 0,
        ServerId: C.serverIdOf(s),
        OrgServerId: C.serverIdOf(s),
        GuildSimpleName: s.guild.simpleName || String(s.guild.name || "").slice(0, 2),
        GuildLevel: C.num(s.guild.level, 1) || 1,
        GuildSect: C.num(s.guild.sect),
        GuildBannerColor: C.num(s.guild.bannerColor),
        CombatScore: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1)),
        Score: 0,
        Rank: 0
      } : null);
      const cs = C.ensureCross(s, "battleField", function () { return {}; });
      const rewarded = Array.isArray(cs.streak && cs.streak.rewarded) ? cs.streak.rewarded.map(C.num) : [];
      const maxStreak = successCountForRole(s);
      if (changed) C.saveWorld();
      return [C.buildResponse("SCQueryBattleFieldStreakRankListResp", {
        RankList: pbList,
        SelfRank: selfGuild || {},
        RewardedList: rewarded,
        MaxStreak: maxStreak
      })];
    },

    CSGetBattleFieldStreakRewardReq: function (ctx, body) {
      const s = store.get();
      const rawIds = Array.isArray(body && body.RewardIdList) ? body.RewardIdList.map(C.num).filter(function (n) { return n > 0; }) : [];
      const ids = Array.from(new Set(rawIds));
      const rows = C.table("battlefield_tbbattlefieldsuccessreward");
      const cs = C.ensureCross(s, "battleField", function () { return {}; });
      if (!cs.streak || typeof cs.streak !== "object") cs.streak = { count: 0, rewarded: [] };
      if (!Array.isArray(cs.streak.rewarded)) cs.streak.rewarded = [];
      const rewarded = cs.streak.rewarded.map(C.num).filter(function (n) { return n > 0; });
      const successCount = successCountForRole(s);
      const rewards = [];
      ids.forEach(function (rid) {
        if (rewarded.indexOf(rid) >= 0) return;
        const row = rows.find(function (r) { return C.num(r.id) === rid; });
        if (!row) return;
        const need = C.num(row.success_num, 0);
        if (!(need > 0) || successCount < need) return;
        const items = C.pairsToItems(row.reward);
        if (!items.length) return;
        C.grantItems(s, items).forEach(function (it) { rewards.push(it); });
        rewarded.push(rid);
      });
      if (rewards.length) {
        cs.streak.rewarded = rewarded;
        cs.streak.count = successCount;
        C.save(s);
      }
      const out = [C.buildResponse("SCGetBattleFieldStreakRewardResp", {
        RewardedList: rewarded,
        Rewards: rewards
      })];
      if (rewards.length) C.pushItems(s, out);
      return out;
    },

    // 新建领地建筑每周点数额度查询（客户端辅助弹窗使用，0 表示本周尚未累计）。
    CSNewRbPointLimitInfoReq: function (ctx, body) {
      const s = store.get();
      const raw = s && s.counters ? C.num(s.counters.gvgNewCoinWeekly) : 0;
      return [C.buildResponse("SCNewRbPointLimitInfoResp", { CurrentVal: Math.max(0, Math.floor(raw)) })];
    }
  };

  function tickWorld(now) {
    const t = now || C.nowMs();
    advanceThroneBoss(t);
    advanceAllBattlefields(t);
  }

  return {
    handlers: handlers,
    responseNames: {
      CSBattleFieldChangeSettingReq: "SCBattlFieldChangeSettingResp",
      CSQueryBattleFieldRecordDetailReq: "SCQueryBattlFieldRecordDetailResp",
      CSBattleFieldClearBFInfoReq: "SCBattleFieldPlayerQuitResp",
      CSHdThroneBossGameDataReq: "SCHdThroneBossGameDataNtf",
      CSNewRbPointLimitInfoReq: "SCNewRbPointLimitInfoResp"
    },
    tickWorld: tickWorld
  };
}

module.exports = createCrossWar;
