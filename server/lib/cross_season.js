"use strict";
/*
 * S0 / S2 / 终赛季预演 阶段的赛季玩法补齐：
 *   - S0 飞升：CS S0AscensionRecordReq / CSS0FreeAscensionReq
 *   - S2 资源与势力：CSS2OccupyResAbandon/CancelAbandon、CSS2ResourceOverview、
 *     CSS2GetNearestResourceZone、CSS2ResourcePowerActivity/Rank/Reward、
 *     CSS2NoviceExploreInfo
 *   - 终赛季预演：CSFinalSeasonPreActInfo/RankList/RobBoatRankList/
 *     ScoreBriefList/ScoreDetails/ServerVol/ServerVolUpdate、冷抗信息与追赶丹药预览
 *
 * 跨账号共享状态（飞升名单、S2 资源田占领、终赛季初始地选择）保存在
 * world_state.json 的 s0 / s2 / finalPreAct 区；角色级奖励领取与新手探索状态
 * 保存在存档 s.cross.s2 / s.cross.finalPreAct。
 */

function createSeason(api, C) {
  const store = api.store;

  function seasonWorld() {
    const w = C.world.data();
    if (!w.s0 || typeof w.s0 !== "object") w.s0 = { ascended: {} };
    if (!w.s0.ascended || typeof w.s0.ascended !== "object") w.s0.ascended = {};
    if (!w.s2 || typeof w.s2 !== "object") w.s2 = { periodAnchorMs: 0, occupy: {}, nextNodeId: 880001 };
    if (!w.s2.occupy || typeof w.s2.occupy !== "object") w.s2.occupy = {};
    if (!Number.isFinite(Number(w.s2.periodAnchorMs))) w.s2.periodAnchorMs = 0;
    if (!Number.isFinite(Number(w.s2.nextNodeId))) w.s2.nextNodeId = 880001;
    if (!w.finalPreAct || typeof w.finalPreAct !== "object") w.finalPreAct = { serverVol: {}, serverVolResult: {} };
    if (!w.finalPreAct.serverVol || typeof w.finalPreAct.serverVol !== "object") w.finalPreAct.serverVol = {};
    if (!w.finalPreAct.serverVolResult || typeof w.finalPreAct.serverVolResult !== "object") w.finalPreAct.serverVolResult = {};
    return w;
  }

  // =====================================================================
  // S0 飞升
  // =====================================================================
  function s0State(s) {
    const st = C.ensureCross(s, "s0", function () {
      return { freeAscensionUsed: false, ascended: false, timeMs: 0, x: 0, y: 0 };
    });
    if (st.freeAscensionUsed === undefined) st.freeAscensionUsed = !!st.ascended;
    if (st.ascended === undefined) st.ascended = !!st.freeAscensionUsed;
    return st;
  }

  function ascensionRecordList() {
    const w = seasonWorld();
    const map = w.s0.ascended;
    const list = Object.keys(map).map(function (rid) {
      const rec = map[rid] || {};
      return {
        roleId: C.num(rec.roleId || rid),
        timeMs: C.num(rec.timeMs),
        serverId: C.num(rec.serverId, 1) || 1
      };
    }).filter(function (x) { return x.roleId > 0; });
    list.sort(function (a, b) { return (a.timeMs - b.timeMs) || (a.roleId - b.roleId); });
    return list;
  }

  function ascensionPlayers() {
    const w = seasonWorld();
    const list = ascensionRecordList();
    return list.map(function (rec, i) {
      let simple = null;
      const entry = C.realRoleEntry(rec.roleId);
      if (entry && entry.state) simple = C.roleSimpleOfState(entry.state, false);
      else {
        const stored = w.s0.ascended[String(rec.roleId)] || {};
        simple = C.placeholderSimple(rec.roleId, stored.name || ("飞升仙尊" + rec.roleId), {
          ServerId: rec.serverId,
          OrgServerId: rec.serverId
        });
      }
      return { simple: simple, rank: i + 1, roleId: rec.roleId };
    });
  }

  // =====================================================================
  // S2 资源田 / 势力值
  // =====================================================================
  function s2GeneralConfig() {
    const rows = C.table("season_tbs2seasongeneralconfig");
    return rows[0] || {};
  }

  function s2FieldRows() {
    const rows = C.table("s2_gvg_resource_tbs2gvgresourcefield");
    return rows.filter(function (r) { return C.num(r.season_id) === 2; });
  }

  function fieldRow(cfgId) {
    const id = C.num(cfgId);
    const rows = s2FieldRows();
    return rows.find(function (r) {
      return C.num(r.id) === id || C.num(r.resource_field_id) === id;
    }) || null;
  }

  function fieldPower(cfgId) {
    const row = fieldRow(cfgId);
    return row ? C.num(row.power, 10) : 0;
  }

  function s2State() {
    return seasonWorld().s2;
  }

  function normalizeOccupy(now) {
    const st = s2State();
    const cfg = s2GeneralConfig();
    const occupyDurMs = Math.max(1, C.num(cfg.capture_resource_area_occupation_duration, 60)) * 1000;
    let changed = false;
    Object.keys(st.occupy).forEach(function (key) {
      const e = st.occupy[key];
      if (!e || typeof e !== "object") { delete st.occupy[key]; changed = true; return; }
      if (C.num(e.state) === 1) {
        const start = C.num(e.occupyStartMs);
        if (start > 0 && now >= start + occupyDurMs) {
          e.state = 2;
          e.occupySuccessTimeMs = start + occupyDurMs;
          changed = true;
        }
      }
      if (C.num(e.state) === 3) {
        const end = C.num(e.abandonSuccessTimeMs);
        if (end > 0 && now >= end) {
          delete st.occupy[key];
          changed = true;
        }
      }
    });
    if (changed) C.saveWorld();
  }

  function occupiedByRole(roleId) {
    const st = s2State();
    const rid = C.num(roleId);
    return Object.keys(st.occupy).map(function (k) { return st.occupy[k]; }).filter(function (e) {
      return e && C.num(e.ownerRoleId) === rid && C.num(e.state) > 0;
    });
  }

  function resourcePowerOf(roleId) {
    return occupiedByRole(roleId).reduce(function (sum, e) {
      const s = C.num(e.state);
      if (s === 2 || s === 3) return sum + fieldPower(e.cfgId);
      return sum;
    }, 0);
  }

  function resourcePowerBoard() {
    const map = {};
    C.realRoles().forEach(function (r) {
      map[String(r.roleId)] = {
        roleId: r.roleId,
        RoleSimple: C.roleSimpleOfState(r.state, false),
        Power: resourcePowerOf(r.roleId)
      };
    });
    const st = s2State();
    Object.keys(st.occupy).forEach(function (k) {
      const e = st.occupy[k];
      const rid = C.num(e.ownerRoleId);
      if (!rid || map[String(rid)]) return;
      map[String(rid)] = { roleId: rid, RoleSimple: C.realRoleSimple(rid), Power: resourcePowerOf(rid) };
    });
    const list = Object.keys(map).map(function (k) { return map[k]; });
    list.sort(function (a, b) { return (b.Power - a.Power) || (a.roleId - b.roleId); });
    list.forEach(function (x, i) { x.Rank = i + 1; });
    return list;
  }

  function parseDayTimeMs(str, fallback) {
    const txt = String(str || "");
    const m = /^(\d+)\s*;\s*(\d+):(\d+)/.exec(txt);
    if (!m) return C.num(fallback);
    return C.num(m[1]) * 86400000 + C.num(m[2]) * 3600000 + C.num(m[3]) * 60000;
  }

  function resourcePowerPeriod() {
    const rows = C.table("s2_gvg_resource_tbs2gvgresourcepowerperiod")
      .filter(function (r) { return C.num(r.season_id) === 2; })
      .slice()
      .sort(function (a, b) { return C.num(a.period_id) - C.num(b.period_id); });
    const now = C.nowMs();
    const s2 = s2State();
    if (!rows.length) {
      const start = now - 86400000;
      return {
        PeriodId: 1, StartTimeMs: start, EndTimeMs: now + 4 * 86400000,
        NextPeriodId: 2, NextStartTimeMs: now + 5 * 86400000, NextEndTimeMs: now + 10 * 86400000
      };
    }
    const parsed = rows.map(function (r) {
      return {
        periodId: C.num(r.period_id, 1) || 1,
        startOff: parseDayTimeMs(r.start_time, 0),
        endOff: parseDayTimeMs(r.settle_time, 86400000)
      };
    });
    const cycleLen = Math.max(parsed[parsed.length - 1].endOff + 86400000, 86400000);
    let anchorChanged = false;
    if (!s2.periodAnchorMs || s2.periodAnchorMs <= 0) {
      // 让当前时间落在第 1 个周期中段。
      s2.periodAnchorMs = now - 3 * 86400000;
      anchorChanged = true;
    }
    while (now >= s2.periodAnchorMs + cycleLen) { s2.periodAnchorMs += cycleLen; anchorChanged = true; }
    while (now < s2.periodAnchorMs - cycleLen) { s2.periodAnchorMs -= cycleLen; anchorChanged = true; }
    if (anchorChanged) C.saveWorld();
    const anchor = s2.periodAnchorMs;
    let curIdx = parsed.length - 1;
    for (let i = 0; i < parsed.length; i++) {
      if (now < anchor + parsed[i].endOff) { curIdx = i; break; }
    }
    const cur = parsed[curIdx];
    let next = parsed[curIdx + 1] || null;
    let nextStart, nextEnd, nextId;
    if (next) {
      nextId = next.periodId;
      nextStart = anchor + next.startOff;
      nextEnd = anchor + next.endOff;
    } else {
      nextId = parsed[0].periodId;
      nextStart = anchor + cycleLen + parsed[0].startOff;
      nextEnd = anchor + cycleLen + parsed[0].endOff;
    }
    return {
      PeriodId: cur.periodId,
      StartTimeMs: anchor + cur.startOff,
      EndTimeMs: anchor + cur.endOff,
      NextPeriodId: nextId,
      NextStartTimeMs: nextStart,
      NextEndTimeMs: nextEnd
    };
  }

  function s2RoleState(s) {
    const st = C.ensureCross(s, "s2", function () {
      return { powerRewarded: {}, novice: null };
    });
    if (!st.powerRewarded || typeof st.powerRewarded !== "object") st.powerRewarded = {};
    return st;
  }

  function rewardedIdsFor(s, periodId) {
    const st = s2RoleState(s);
    const arr = st.powerRewarded[String(periodId)];
    return Array.isArray(arr) ? arr.map(C.num) : [];
  }

  function noviceState(s) {
    const st = s2RoleState(s);
    const cfg = s2GeneralConfig();
    const now = C.nowMs();
    const cap = Math.max(1, C.num(cfg.free_city_relocation_limit, 5) || 5);
    if (!st.novice || typeof st.novice !== "object") {
      st.novice = {
        day: C.todayKey(now),
        remainingToday: Math.max(0, C.num(cfg.daily_defeat_return_count, 8) || 8),
        freeMoveRemaining: cap,
        lastRecoverMs: now,
        instanceStartMs: now - 3600 * 1000
      };
    }
    const nv = st.novice;
    const day = C.todayKey(now);
    if (nv.day !== day) {
      nv.day = day;
      nv.remainingToday = Math.max(0, C.num(cfg.daily_defeat_return_count, 8) || 8);
    }
    if (!Number.isFinite(Number(nv.freeMoveRemaining))) nv.freeMoveRemaining = cap;
    nv.freeMoveRemaining = Math.max(0, Math.min(cap, C.num(nv.freeMoveRemaining)));
    const recoverMs = 10 * 60 * 1000;
    if (!Number.isFinite(Number(nv.lastRecoverMs))) nv.lastRecoverMs = now;
    if (nv.freeMoveRemaining < cap && now >= C.num(nv.lastRecoverMs) + recoverMs) {
      const gain = Math.floor((now - C.num(nv.lastRecoverMs)) / recoverMs);
      nv.freeMoveRemaining = Math.min(cap, nv.freeMoveRemaining + gain);
      nv.lastRecoverMs = nv.freeMoveRemaining >= cap ? now : C.num(nv.lastRecoverMs) + gain * recoverMs;
    }
    if (!Number.isFinite(Number(nv.instanceStartMs))) nv.instanceStartMs = now - 3600 * 1000;
    return { nv: nv, cap: cap, cfg: cfg, now: now, recoverMs: recoverMs };
  }

  function noviceInfoObj(s) {
    const x = noviceState(s);
    const nv = x.nv;
    const cfg = x.cfg;
    const endMs = C.num(nv.instanceStartMs) + 7 * 86400 * 1000;
    const nextReset = Math.floor((Math.floor(x.now / 86400000) + 1) * 86400000 / 1000);
    const nextRecoverSec = nv.freeMoveRemaining >= x.cap ? 0 : Math.floor((C.num(nv.lastRecoverMs) + x.recoverMs) / 1000);
    const dailyLimit = Math.max(0, C.num(cfg.daily_defeat_return_count, 8) || 8);
    return {
      IsActive: x.now < endMs,
      ActivityId: 9001,
      InstanceStartTimeSec: Math.floor(C.num(nv.instanceStartMs) / 1000),
      EndTimeSec: Math.floor(endMs / 1000),
      ServerTimeSec: Math.floor(x.now / 1000),
      RefundDailyLimit: dailyLimit,
      RefundRemainingToday: Math.max(0, dailyLimit - (dailyLimit - C.num(nv.remainingToday))),
      RefundNextResetTimeSec: nextReset,
      FreeMoveCap: x.cap,
      FreeMoveRemaining: C.num(nv.freeMoveRemaining),
      NextFreeMoveRecoverTimeSec: nextRecoverSec
    };
  }

  function nearestResourcePoint(s) {
    const rows = C.table("s2_gvg_resource_tbs2gvgresourcearearefresh").filter(function (r) {
      return C.num(r.season_id) === 2;
    });
    const slg = s.slg || {};
    const hx = C.num(slg.homeX, 15) || 15;
    const hy = C.num(slg.homeY, 15) || 15;
    let best = null;
    rows.forEach(function (r) {
      const parts = String(r.position || "").split(";");
      const x = C.num(parts[0]);
      const y = C.num(parts[1]);
      if (!(x > 0) || !(y > 0)) return;
      const d = (x - hx) * (x - hx) + (y - hy) * (y - hy);
      if (!best || d < best.d) best = { x: x, y: y, d: d, areaId: C.num(r.resource_area_id) };
    });
    if (!best) {
      const fields = s2FieldRows();
      best = { x: 1184, y: 914, d: 0, areaId: fields.length ? C.num(fields[0].id) : 0 };
    }
    return { Pos: { X: best.x, Y: best.y, Vwid: C.serverIdOf(s) }, AreaId: best.areaId };
  }

  function occupyBriefObj(e) {
    const pos = e.pos || {};
    return {
      PersistId: C.num(e.persistId),
      CfgId: C.num(e.cfgId),
      Position: { X: C.num(pos.X), Y: C.num(pos.Y), Vwid: C.num(pos.Vwid, C.num(e.serverId, 1)) || 1 },
      State: C.num(e.state),
      OccupySuccessTimeMs: C.num(e.occupySuccessTimeMs),
      AbandonSuccessTimeMs: C.num(e.abandonSuccessTimeMs),
      LastOccupyStartTimeMs: C.num(e.occupyStartMs),
      LastAbandonStartTimeMs: C.num(e.abandonStartMs)
    };
  }

  // =====================================================================
  // 终赛季预演
  // =====================================================================
  function preActTimes() {
    const w = seasonWorld().finalPreAct;
    const seasonId = C.num(C.seasonState().seasonId, 2) || 2;
    let t = w.times;
    if (!t || typeof t !== "object" ||
        !(C.num(t.EndTime) > 0) ||
        C.num(t.SeasonId, seasonId) !== seasonId) {
      const nowSec = C.nowSec();
      t = {
        ActStartTime: nowSec - 86400,
        EndTime: nowSec + 7 * 86400,
        MigrateEndTime: nowSec + 2 * 86400,
        SeasonId: seasonId
      };
      w.times = t;
      C.saveWorld();
    }
    return {
      ActStartTime: C.num(t.ActStartTime),
      EndTime: C.num(t.EndTime),
      MigrateEndTime: C.num(t.MigrateEndTime),
      SeasonId: C.num(t.SeasonId, seasonId) || seasonId
    };
  }

  function preActServerRankList() {
    const totals = C.serverTotals();
    const list = [1, 2].map(function (sid) {
      const info = totals.byServer[sid] || {};
      return { ServerId: sid, Score: C.num(info.totalScore), Rank: 0 };
    });
    list.sort(function (a, b) { return (b.Score - a.Score) || (a.ServerId - b.ServerId); });
    list.forEach(function (x, i) { x.Rank = i + 1; });
    return list;
  }

  function preActPlayerRankList(serverIdFilter) {
    const filterSid = C.num(serverIdFilter);
    const totals = C.serverTotals();
    let roles = totals.roles.slice();
    if (filterSid > 0) roles = roles.filter(function (r) { return C.num(r.serverId, 1) === filterSid; });
    roles.sort(function (a, b) { return (b.combat - a.combat) || (a.roleId - b.roleId); });
    return roles.map(function (r, i) {
      return {
        PlayerInfo: C.roleSimpleOfState(r.state, false),
        Score: C.num(r.combat),
        Rank: i + 1
      };
    });
  }

  function preActGuildRankList(serverIdFilter) {
    const filterSid = C.num(serverIdFilter);
    const totals = C.serverTotals();
    let guilds = (totals.guilds || []).slice();
    if (filterSid > 0) guilds = guilds.filter(function (g) { return C.num(g.serverId, 1) === filterSid; });
    guilds.sort(function (a, b) { return (C.num(b.combat) - C.num(a.combat)) || (C.num(a.guildId) - C.num(b.guildId)); });
    return guilds.map(function (g, i) {
      return {
        GuildInfo: C.guildSimple(g, g.serverId),
        Score: C.num(g.combat),
        Rank: i + 1
      };
    });
  }

  function preActSelfPlayerStruct(s, serverIdFilter) {
    const rid = C.roleIdOf(s);
    const list = preActPlayerRankList(serverIdFilter);
    const hit = list.find(function (x) { return C.num(x.PlayerInfo && x.PlayerInfo.RoleId) === rid; });
    if (hit) return hit;
    const all = preActPlayerRankList(0);
    const globalHit = all.find(function (x) { return C.num(x.PlayerInfo && x.PlayerInfo.RoleId) === rid; });
    return globalHit || {
      PlayerInfo: C.roleSimple(s),
      Score: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1)),
      Rank: 0
    };
  }

  function preActScoreBriefs(s, serverSid) {
    const totals = C.serverTotals();
    const sid = C.num(serverSid, C.serverIdOf(s)) || C.serverIdOf(s);
    const nowSec = C.nowSec();
    const briefs = [];
    const roles = preActPlayerRankList(sid);
    const guilds = preActGuildRankList(sid);
    const serverList = preActServerRankList();
    const selfServer = serverList.find(function (x) { return x.ServerId === sid; }) || { ServerId: sid, Score: 0, Rank: 1 };
    const other = serverList.find(function (x) { return x.ServerId !== sid; }) || { ServerId: sid === 1 ? 2 : 1, Score: 0, Rank: 2 };
    briefs.push({
      ScoreAdd: Math.max(1, Math.floor(selfServer.Score / 100)),
      RankType: 1,
      ServerId: sid,
      GuildId: 0,
      RoleId: 0,
      TaskType: 1,
      Time: nowSec,
      GuildInfo: null,
      PlayerInfo: null,
      ServerInfo: {
        Attacker: sid,
        Defender: other.ServerId,
        AttackerDmg: selfServer.Score,
        DefenderDmg: other.Score,
        Result: selfServer.Score >= other.Score ? 1 : 2
      }
    });
    if (guilds.length) {
      const g0 = guilds[0].GuildInfo;
      const g1 = (guilds[1] && guilds[1].GuildInfo) || g0;
      briefs.push({
        ScoreAdd: Math.max(1, Math.floor(C.num(guilds[0].Score) / 100)),
        RankType: 2,
        ServerId: sid,
        GuildId: C.num(g0 && g0.GuildId),
        RoleId: 0,
        TaskType: 2,
        Time: nowSec - 30,
        GuildInfo: { Attacker: g0, Defender: g1, Result: 1 },
        PlayerInfo: null,
        ServerInfo: null
      });
    }
    roles.slice(0, 8).forEach(function (p, i) {
      const next = roles[(i + 1) % roles.length] || p;
      briefs.push({
        ScoreAdd: Math.max(1, Math.floor(C.num(p.Score) / 100)),
        RankType: 3,
        ServerId: sid,
        GuildId: C.num(p.PlayerInfo && p.PlayerInfo.GuildId),
        RoleId: C.num(p.PlayerInfo && p.PlayerInfo.RoleId),
        TaskType: 3,
        Time: nowSec - 60 - i * 45,
        GuildInfo: null,
        PlayerInfo: { Attacker: p.PlayerInfo, Defender: next.PlayerInfo, Result: 1 },
        ServerInfo: null
      });
    });
    return briefs;
  }

  function initialAreaIds() {
    const rows = C.table("season_tbs1seasonarea").filter(function (r) {
      return C.num(r.season_id) === 2 && !!(r.is_initial_area || r.isInitialArea);
    });
    const ids = rows.map(function (r) { return C.num(r.area_id || r.areaId); }).filter(function (n) { return n > 0; });
    return ids.length ? Array.from(new Set(ids)) : [101, 102, 103, 104];
  }

  function sanitizeVol(rawVol) {
    const allowed = initialAreaIds();
    const arr = Array.isArray(rawVol) ? rawVol.map(C.num).filter(function (n) { return n > 0; }) : [];
    const valid = arr.filter(function (n) { return allowed.indexOf(n) >= 0; });
    return Array.from(new Set(valid));
  }

  function serverVolListObj(s, useRoleSelection) {
    const w = seasonWorld().finalPreAct;
    const mySid = C.serverIdOf(s);
    let changed = false;
    if (useRoleSelection) {
      const cs = C.ensureCross(s, "finalPreAct", function () { return {}; });
      const legacyVol = sanitizeVol(cs.serverVol);
      if (legacyVol.length && !(Array.isArray(w.serverVol[String(mySid)]) && w.serverVol[String(mySid)].length)) {
        w.serverVol[String(mySid)] = legacyVol;
        w.serverVolResult[String(mySid)] = 1;
        changed = true;
      }
    }
    const list = [1, 2].map(function (sid) {
      const stored = sanitizeVol(w.serverVol[String(sid)]);
      const hasStored = stored.length > 0;
      return {
        ServerId: sid,
        Vol: hasStored ? stored : initialAreaIds(),
        VolResult: hasStored ? (C.num(w.serverVolResult[String(sid)], 1) || 1) : 0
      };
    });
    if (changed) C.saveWorld();
    return list;
  }

  function coldResistLevelRows() {
    return C.table("s2_season_cold_tbs2seasoncoldresistlevel").slice().sort(function (a, b) {
      return C.num(a.level) - C.num(b.level);
    });
  }

  function ensureColdResistExp(s) {
    const st = C.ensureCross(s, "finalPreAct", function () { return {}; });
    if (Number.isFinite(Number(st.coldResistExp))) {
      return { exp: Math.max(0, C.num(st.coldResistExp)), changed: false };
    }
    const exp = Math.max(10, C.num(s.counters && s.counters.loginDays, 1) * 10);
    st.coldResistExp = exp;
    return { exp: exp, changed: true };
  }

  function coldResistLevelInfo(exp) {
    const rows = coldResistLevelRows();
    let best = { level: 1, total_exp: 0, cold_resist: 100 };
    rows.forEach(function (r) {
      if (exp >= C.num(r.total_exp)) best = { level: C.num(r.level, 1) || 1, total_exp: C.num(r.total_exp), cold_resist: C.num(r.cold_resist, 100) };
    });
    return best;
  }

  // =====================================================================
  // handlers
  // =====================================================================
  const handlers = {
    // ---- S0 ----
    CSS0AscensionRecordReq: function (ctx, body) {
      const s = store.get();
      const state = s0State(s);
      const w = seasonWorld();
      const rid = C.roleIdOf(s);
      if (state.ascended && !w.s0.ascended[String(rid)]) {
        w.s0.ascended[String(rid)] = {
          roleId: rid, serverId: C.serverIdOf(s), timeMs: C.num(state.timeMs) || C.nowMs(),
          x: C.num(state.x), y: C.num(state.y), name: s.player.name || ""
        };
        C.saveWorld();
      }
      const all = ascensionPlayers();
      const offset = Math.max(0, C.num(body && body.Offset));
      const limit = Math.max(1, Math.min(100, C.num(body && body.Limit, 10) || 10));
      const self = all.find(function (x) { return x.roleId === rid; });
      return [C.buildResponse("SCS0AscensionRecordResp", {
        SelfRank: self ? self.rank : 0,
        Total: all.length,
        Players: all.slice(offset, offset + limit).map(function (x) { return x.simple; })
      })];
    },

    CSS0FreeAscensionReq: function (ctx, body) {
      const s = store.get();
      const st = s0State(s);
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      let x = C.num(st.x);
      let y = C.num(st.y);
      if (!(x > 0) || !(y > 0)) {
        const size = typeof api.config.slgMapSize === "function" ? api.config.slgMapSize(2) : { width: 300, height: 300 };
        const w = C.num(size.width, 300) || 300;
        const h = C.num(size.height, 300) || 300;
        x = Math.max(1, Math.min(w - 1, 150 + (rid % 21) - 10));
        y = Math.max(1, Math.min(h - 1, 150 + (rid % 17) - 8));
      }
      st.freeAscensionUsed = true;
      st.ascended = true;
      st.timeMs = C.num(st.timeMs) || now;
      st.x = x;
      st.y = y;
      const w = seasonWorld();
      if (!w.s0.ascended[String(rid)]) {
        w.s0.ascended[String(rid)] = {
          roleId: rid, serverId: C.serverIdOf(s), timeMs: C.num(st.timeMs), x: x, y: y,
          name: s.player.name || ""
        };
      }
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCS0FreeAscensionResp", { X: x, Y: y })];
    },

    // ---- S2 资源田 ----
    CSS2OccupyResAbandonReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      normalizeOccupy(now);
      const st = s2State();
      const nodeId = C.num(body && body.NodeId);
      let entry = st.occupy[String(nodeId)] || null;
      if (!entry) {
        entry = Object.keys(st.occupy).map(function (k) { return st.occupy[k]; })
          .find(function (e) { return C.num(e.persistId) === nodeId; }) || null;
      }
      if (entry && C.num(entry.ownerRoleId) === rid) {
        const cfg = s2GeneralConfig();
        const durMs = Math.max(1, C.num(cfg.resource_field_abandon_duration, 120) || 120) * 1000;
        if (C.num(entry.state) === 2) {
          entry.state = 3;
          entry.abandonStartMs = now;
          entry.abandonSuccessTimeMs = now + durMs;
          C.saveWorld();
        }
      }
      return [C.buildResponse("SCS2OccupyResAbandonResp", {})];
    },

    CSS2OccupyResCancelAbandonReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const now = C.nowMs();
      normalizeOccupy(now);
      const st = s2State();
      const nodeId = C.num(body && body.NodeId);
      let entry = st.occupy[String(nodeId)] || null;
      if (!entry) {
        entry = Object.keys(st.occupy).map(function (k) { return st.occupy[k]; })
          .find(function (e) { return C.num(e.persistId) === nodeId; }) || null;
      }
      if (entry && C.num(entry.ownerRoleId) === rid && C.num(entry.state) === 3) {
        entry.state = 2;
        entry.abandonStartMs = 0;
        entry.abandonSuccessTimeMs = 0;
        C.saveWorld();
      }
      return [C.buildResponse("SCS2OccupyResCancelAbandonResp", {})];
    },

    CSS2ResourceOverviewReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      normalizeOccupy(now);
      const list = occupiedByRole(C.roleIdOf(s)).map(occupyBriefObj);
      return [C.buildResponse("SCS2ResourceOverviewResp", { OccupyResList: list })];
    },

    CSS2GetNearestResourceZoneReq: function (ctx, body) {
      const s = store.get();
      return [C.buildResponse("SCS2GetNearestResourceZoneResp", { Pos: nearestResourcePoint(s).Pos })];
    },

    CSS2ResourcePowerActivityReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      normalizeOccupy(now);
      const period = resourcePowerPeriod();
      const rid = C.roleIdOf(s);
      const power = resourcePowerOf(rid);
      const board = resourcePowerBoard();
      const selfEntry = board.find(function (x) { return x.roleId === rid; });
      const rank = power > 0 && selfEntry ? selfEntry.Rank : 0;
      return [C.buildResponse("SCS2ResourcePowerActivityResp", {
        Power: power,
        Rank: rank,
        RewardedIds: rewardedIdsFor(s, period.PeriodId),
        PeriodId: period.PeriodId,
        StartTimeMs: period.StartTimeMs,
        EndTimeMs: period.EndTimeMs,
        NextPeriodId: period.NextPeriodId,
        NextStartTimeMs: period.NextStartTimeMs,
        NextEndTimeMs: period.NextEndTimeMs
      })];
    },

    CSS2ResourcePowerRankReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      normalizeOccupy(now);
      const period = resourcePowerPeriod();
      const rid = C.roleIdOf(s);
      const limit = Math.max(1, Math.min(200, C.num(body && body.Limit, 50) || 50));
      const board = resourcePowerBoard().filter(function (x) { return x.Power > 0 || x.roleId === rid; });
      const selfEntry = board.find(function (x) { return x.roleId === rid; }) || {
        roleId: rid, Rank: 0, Power: resourcePowerOf(rid), RoleSimple: C.roleSimple(s)
      };
      return [C.buildResponse("SCS2ResourcePowerRankResp", {
        RankList: board.slice(0, limit).map(function (x) {
          return { RoleId: x.roleId, Rank: x.Rank, Power: x.Power, RoleSimple: x.RoleSimple };
        }),
        SelfRank: { RoleId: rid, Rank: C.num(selfEntry.Rank), Power: selfEntry.Power, RoleSimple: selfEntry.RoleSimple },
        PeriodId: period.PeriodId,
        StartTimeMs: period.StartTimeMs,
        EndTimeMs: period.EndTimeMs
      })];
    },

    CSS2ResourcePowerRewardReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      normalizeOccupy(now);
      const period = resourcePowerPeriod();
      const rid = C.roleIdOf(s);
      const st = s2RoleState(s);
      const power = resourcePowerOf(rid);
      const rewarded = rewardedIdsFor(s, period.PeriodId);
      const ids = Array.isArray(body && body.RewardIds) ? body.RewardIds.map(C.num).filter(function (n) { return n > 0; }) : [];
      const rows = C.table("s2_gvg_resource_tbs2gvgresourcepowerreward").filter(function (r) { return C.num(r.season_id) === 2; });
      const rewards = {};
      const grantedItems = [];
      ids.forEach(function (ridCfg) {
        if (rewarded.indexOf(ridCfg) >= 0) return;
        const row = rows.find(function (r) { return C.num(r.reward_id) === ridCfg; });
        if (!row) return;
        if (power < C.num(row.power_need)) return;
        C.pairsToItems(row.reward).forEach(function (it) {
          rewards[String(it.ItemId)] = C.num(rewards[String(it.ItemId)]) + it.ItemNum;
          grantedItems.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
        });
        rewarded.push(ridCfg);
      });
      if (grantedItems.length) {
        C.grantItems(s, grantedItems);
        st.powerRewarded[String(period.PeriodId)] = rewarded;
        C.save(s);
        C.saveWorld();
      }
      const out = [C.buildResponse("SCS2ResourcePowerRewardResp", {
        Rewards: rewards,
        RewardedIds: rewarded
      })];
      if (grantedItems.length) C.pushItems(s, out);
      return out;
    },

    CSS2NoviceExploreInfoReq: function (ctx, body) {
      const s = store.get();
      const info = noviceInfoObj(s);
      C.save(s);
      return [C.buildResponse("SCS2NoviceExploreInfoResp", info)];
    },

    // ---- 终赛季预演 ----
    CSFinalSeasonPreActInfoReq: function (ctx, body) {
      const t = preActTimes();
      return [C.buildResponse("SCFinalSeasonPreActInfoResp", {
        EndTime: t.EndTime,
        PartServerIds: [1, 2],
        ServerRankList: preActServerRankList(),
        ActStartTime: t.ActStartTime,
        MigrateEndTime: t.MigrateEndTime,
        SeasonId: t.SeasonId
      })];
    },

    CSFinalSeasonPreActRankListReq: function (ctx, body) {
      const type = C.num(body && body.Type, 1) || 1;
      return [C.buildResponse("SCFinalSeasonPreActRankListResp", {
        Type: type,
        ServerRankList: preActServerRankList(),
        PlayerRankList: preActPlayerRankList(0),
        GuildRankList: preActGuildRankList(0)
      })];
    },

    CSFinalSeasonPreActRobBoatRankListReq: function (ctx, body) {
      const s = store.get();
      const sid = C.num(body && body.ServerId, C.serverIdOf(s)) || C.serverIdOf(s);
      const list = preActPlayerRankList(sid);
      const rid = C.roleIdOf(s);
      const self = list.find(function (x) { return C.num(x.PlayerInfo && x.PlayerInfo.RoleId) === rid; }) ||
        preActSelfPlayerStruct(s, sid);
      return [C.buildResponse("SCFinalSeasonPreActRobBoatRankListResp", {
        PlayerRankList: list,
        SelfScore: self
      })];
    },

    CSFinalSeasonPreActScoreBriefListReq: function (ctx, body) {
      const s = store.get();
      const sid = C.num(body && body.ServerId, C.serverIdOf(s)) || C.serverIdOf(s);
      return [C.buildResponse("SCFinalSeasonPreActScoreBriefListResp", {
        ServerInfoList: [{ ServerId: sid, ScoreBriefList: preActScoreBriefs(s, sid) }]
      })];
    },

    CSFinalSeasonPreActScoreDetailsReq: function (ctx, body) {
      const s = store.get();
      const sid = C.num(body && body.ServerId, C.serverIdOf(s)) || C.serverIdOf(s);
      const serverList = preActServerRankList();
      const target = serverList.find(function (x) { return x.ServerId === sid; }) || { ServerId: sid, Score: 0, Rank: serverList.length + 1 };
      const players = preActPlayerRankList(sid);
      const guilds = preActGuildRankList(sid);
      const topPlayer = players.length ? players[0].PlayerInfo : C.roleSimple(s);
      const topGuild = guilds.length ? guilds[0].GuildInfo : null;
      return [C.buildResponse("SCFinalSeasonPreActScoreDetailsResp", {
        ServerId: sid,
        Score: target.Score,
        Rank: target.Rank,
        TopPlayer: topPlayer,
        TopGuild: topGuild,
        SelfPlayer: preActSelfPlayerStruct(s, sid)
      })];
    },

    CSFinalSeasonPreActServerVolReq: function (ctx, body) {
      const s = store.get();
      const mySid = String(C.serverIdOf(s));
      const w = seasonWorld().finalPreAct;
      if (C.isPresident(s)) {
        const cs = C.ensureCross(s, "finalPreAct", function () { return {}; });
        const legacyVol = sanitizeVol(cs.serverVol);
        if (legacyVol.length && !(Array.isArray(w.serverVol[mySid]) && w.serverVol[mySid].length)) {
          w.serverVol[mySid] = legacyVol;
          w.serverVolResult[mySid] = 1;
          C.saveWorld();
        }
      }
      return [C.buildResponse("SCFinalSeasonPreActServerVolResp", { ServerVolList: serverVolListObj(s, false) })];
    },

    CSFinalSeasonPreActServerVolUpdateReq: function (ctx, body) {
      const s = store.get();
      if (!C.isPresident(s)) {
        return [C.buildResponse("SCError", { ErrCode: 403, ErrMessage: "仅本服天尊可修改初始地选择", DebugMessage: "" })];
      }
      const mySid = C.serverIdOf(s);
      const vol = Array.isArray(body && body.Vol) ? body.Vol.map(C.num).filter(function (n) { return n > 0; }) : [];
      const finalVol = sanitizeVol(vol);
      if (!finalVol.length) {
        return [C.buildResponse("SCError", { ErrCode: 1, ErrMessage: "初始地选择无效", DebugMessage: "" })];
      }
      const w = seasonWorld().finalPreAct;
      w.serverVol[String(mySid)] = finalVol;
      w.serverVolResult[String(mySid)] = 1;
      const cs = C.ensureCross(s, "finalPreAct", function () { return {}; });
      cs.serverVol = finalVol;
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCFinalSeasonPreActServerVolResp", { ServerVolList: serverVolListObj(s, false) })];
    },

    CSFinalSeasonColdResistInfoReq: function (ctx, body) {
      const s = store.get();
      const res = ensureColdResistExp(s);
      if (res.changed) C.save(s);
      const lvl = coldResistLevelInfo(res.exp);
      return [C.buildResponse("SCFinalSeasonColdResistInfoResp", {
        TotalExp: res.exp,
        Level: lvl.level,
        ColdResist: lvl.cold_resist
      })];
    },

    CSFinalSeasonColdResistCatchupPillPreviewReq: function (ctx, body) {
      const s = store.get();
      const itemId = C.num(body && body.ItemId);
      const row = C.table("item_tbitems").find(function (r) { return C.num(r.id) === itemId; }) || null;
      const funcType = row ? C.num(row.func_type) : 0;
      const params = row && Array.isArray(row.func_params) ? row.func_params : [];
      const gainExp = funcType === 112 ? Math.max(0, C.num(params[0])) : 0;
      const curRes = ensureColdResistExp(s);
      if (curRes.changed) C.save(s);
      const curExp = curRes.exp;
      const cur = coldResistLevelInfo(curExp);
      const targetExp = curExp + gainExp;
      const target = coldResistLevelInfo(targetExp);
      return [C.buildResponse("SCFinalSeasonColdResistCatchupPillPreviewResp", {
        ItemId: itemId,
        CanUse: !!row && gainExp > 0,
        GainExp: gainExp,
        TargetLevel: target.level,
        TargetTotalExp: targetExp,
        CurrentLevel: cur.level,
        CurrentTotalExp: curExp
      })];
    }
  };

  return { handlers: handlers, responseNames: {} };
}

module.exports = createSeason;
