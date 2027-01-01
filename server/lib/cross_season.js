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
    if (!Number.isFinite(Number(w.s2.nextNodeId)) || Number(w.s2.nextNodeId) < 880001) w.s2.nextNodeId = 880001;
    if (!w.s2.notices || typeof w.s2.notices !== "object") w.s2.notices = {};
    if (!w.finalPreAct || typeof w.finalPreAct !== "object") w.finalPreAct = { serverVol: {}, serverVolResult: {} };
    if (!w.finalPreAct.serverVol || typeof w.finalPreAct.serverVol !== "object") w.finalPreAct.serverVol = {};
    if (!w.finalPreAct.serverVolResult || typeof w.finalPreAct.serverVolResult !== "object") w.finalPreAct.serverVolResult = {};
    const se = (w.season && typeof w.season === "object") ? w.season : (w.season = {});
    if (!se.deduction || typeof se.deduction !== "object") {
      se.deduction = { nodes: {}, nextNodeId: 910001, bookStartSec: 0, bookEndSec: 0 };
    }
    const dd = se.deduction;
    if (!dd.nodes || typeof dd.nodes !== "object") dd.nodes = {};
    if (!Number.isFinite(Number(dd.nextNodeId)) || Number(dd.nextNodeId) < 910001) dd.nextNodeId = 910001;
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
    const defaultOccupyDurMs = Math.max(1, C.num(cfg.resource_field_neutral_occupy_duration, C.num(cfg.capture_resource_area_occupation_duration, 60)) || 60) * 1000;
    let changed = false;
    Object.keys(st.occupy).forEach(function (key) {
      const e = st.occupy[key];
      if (!e || typeof e !== "object") { delete st.occupy[key]; changed = true; return; }
      if (C.num(e.state) === 1) {
        const start = C.num(e.occupyStartMs);
        const dur = Math.max(1000, C.num(e.occupyDurationMs, defaultOccupyDurMs) || defaultOccupyDurMs);
        const end = C.num(e.occupyEndMs) > start ? C.num(e.occupyEndMs) : (start + dur);
        if (start > 0 && now >= end) {
          e.state = 2;
          e.occupySuccessTimeMs = end;
          if (!C.num(e.lastCollectMs)) e.lastCollectMs = end;
          e.updatedAtMs = now;
          changed = true;
          pushS2Notice(st, C.num(e.ownerRoleId), {
            NodeId: C.num(e.persistId),
            CfgId: C.num(e.cfgId),
            IsFirstOccupy: !e.firstRewardGranted
          });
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
    return changed;
  }

  function pushS2Notice(st, roleId, notice) {
    const rid = C.num(roleId);
    if (!(rid > 0)) return;
    if (!st.notices || typeof st.notices !== "object") st.notices = {};
    const key = String(rid);
    if (!Array.isArray(st.notices[key])) st.notices[key] = [];
    st.notices[key].push(notice);
    if (st.notices[key].length > 30) st.notices[key] = st.notices[key].slice(-30);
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
  // S2 资源田占领完整闭环（占领创建 / 升级 / 驻守 / 产出收取 / 放弃 / 转移）
  // =====================================================================
  const S2_NODE_ID_BASE = 88000000;
  const S2_DEFAULT_MAX_OCCUPY = 10;
  const S2_PRODUCE_MAX_MS = 24 * 3600 * 1000;

  function fieldByTypeLevel(type, level) {
    const t = C.num(type);
    const lv = C.num(level);
    if (!(t > 0) || !(lv > 0)) return null;
    return s2FieldRows().find(function (r) {
      return C.num(r.type) === t && C.num(r.level) === lv;
    }) || null;
  }

  function s2AreaIdForField(field) {
    if (!field) return 101;
    const weights = C.table("s2_gvg_resource_tbs2gvgresourcefieldweight");
    const hit = weights.find(function (w) { return C.num(w.resource_field_id) === C.num(field.resource_field_id); });
    if (hit && C.num(hit.resource_area_id) > 0) return C.num(hit.resource_area_id);
    const areas = C.table("s2_gvg_resource_tbs2gvgresourcearea").filter(function (r) { return C.num(r.season_id) === 2; });
    return areas.length ? C.num(areas[0].resource_area_id, 101) : 101;
  }

  function s2RefreshPositions() {
    return C.table("s2_gvg_resource_tbs2gvgresourcearearefresh").filter(function (r) {
      return C.num(r.season_id) === 2;
    }).map(function (r) {
      const parts = String(r.position || "").split(";");
      return {
        id: C.num(r.id),
        areaId: C.num(r.resource_area_id),
        x: C.num(parts[0]),
        y: C.num(parts[1])
      };
    }).filter(function (p) { return p.x > 0 && p.y > 0; });
  }

  function s2FindFreePosition(areaId, occupyMap) {
    const list = s2RefreshPositions();
    const preferArea = C.num(areaId);
    const used = {};
    Object.keys(occupyMap || {}).forEach(function (k) {
      const e = occupyMap[k];
      if (e && e.pos) used[C.num(e.pos.X) + ";" + C.num(e.pos.Y)] = true;
    });
    let pick = list.find(function (p) {
      return (!preferArea || p.areaId === preferArea) && !used[p.x + ";" + p.y];
    });
    if (!pick) pick = list.find(function (p) { return !used[p.x + ";" + p.y]; });
    if (!pick && list.length) pick = list[0];
    return pick ? { X: pick.x, Y: pick.y, areaId: pick.areaId } : { X: 1184, Y: 914, areaId: preferArea || 101 };
  }

  function ensureS2MapNodes(s) {
    if (!s) return [];
    if (!s.slg || typeof s.slg !== "object") s.slg = { worldId: 1, seasonId: 2, x: 15, y: 15, hp: 100, nodes: [], armies: [] };
    if (!Array.isArray(s.slg.nodes)) s.slg.nodes = [];
    const fields = s2FieldRows();
    const positions = s2RefreshPositions();
    if (!fields.length || !positions.length) return [];
    const added = [];
    for (let i = 0; i < fields.length && i < positions.length; i++) {
      const field = fields[i];
      const pos = positions[i];
      const nodeId = S2_NODE_ID_BASE + C.num(field.id);
      let node = s.slg.nodes.find(function (n) { return C.num(n.id) === nodeId; });
      if (!node) {
        node = {
          id: nodeId,
          type: 53,
          x: pos.x,
          y: pos.y,
          metaId: C.num(field.id),
          cfgId: C.num(field.id),
          resourceFieldId: C.num(field.resource_field_id),
          level: C.num(field.level, 1) || 1,
          areaId: pos.areaId,
          s2Node: true,
          ownerId: 0
        };
        s.slg.nodes.push(node);
        added.push(node);
      }
    }
    return added;
  }

  function s2NodeFieldId(node) {
    if (!node) return 0;
    if (C.num(node.cfgId) > 0) return C.num(node.cfgId);
    if (C.num(node.metaId) > 0) return C.num(node.metaId);
    const nid = C.num(node.id);
    if (nid >= S2_NODE_ID_BASE && nid < S2_NODE_ID_BASE + 100000) return nid - S2_NODE_ID_BASE;
    return 0;
  }

  function s2CountForRole(roleId, excludePersistId) {
    const st = s2State();
    const rid = C.num(roleId);
    const exclude = C.num(excludePersistId);
    return Object.keys(st.occupy).filter(function (k) {
      const e = st.occupy[k];
      if (!e || typeof e !== "object") return false;
      if (C.num(e.ownerRoleId) !== rid) return false;
      if (exclude && C.num(e.persistId) === exclude) return false;
      return C.num(e.state) >= 1 && C.num(e.state) <= 3;
    }).length;
  }

  function startOccupy(s, opts) {
    const o = opts || {};
    const now = C.num(o.now, C.nowMs());
    const rid = C.roleIdOf(s);
    if (!(rid > 0)) return { ok: false, error: "invalid_role" };
    const cfgRow = fieldRow(o.cfgId);
    if (!cfgRow) return { ok: false, error: "invalid_field" };
    const st = s2State();
    const gen = s2GeneralConfig();
    normalizeOccupy(now);
    const maxCount = Math.max(1, C.num(gen.resource_field_base_max_count, S2_DEFAULT_MAX_OCCUPY) || S2_DEFAULT_MAX_OCCUPY);
    let persistId = C.num(o.persistId);
    if (persistId > 0) {
      const existing = st.occupy[String(persistId)] || Object.keys(st.occupy).map(function (k) { return st.occupy[k]; })
        .find(function (e) { return e && C.num(e.persistId) === persistId; }) || null;
      if (existing) {
        if (C.num(existing.ownerRoleId) === rid && (C.num(existing.state) === 1 || C.num(existing.state) === 2)) {
          return { ok: true, entry: existing, alreadyOwned: true, firstRewards: [] };
        }
        if (C.num(existing.ownerRoleId) !== rid) {
          if (C.num(existing.state) === 1 || C.num(existing.state) === 2) return { ok: false, error: "occupied" };
          if (C.num(existing.state) === 3 && now < C.num(existing.abandonSuccessTimeMs)) return { ok: false, error: "abandoning" };
        }
      }
    }
    if (s2CountForRole(rid, persistId) >= maxCount) return { ok: false, error: "limit" };
    if (!(persistId > 0)) {
      persistId = Math.max(880001, C.num(st.nextNodeId, 880001));
      while (st.occupy[String(persistId)]) persistId++;
      st.nextNodeId = persistId + 1;
    }
    const areaId = C.num(o.areaId) || s2AreaIdForField(cfgRow);
    let pos = null;
    if (o.pos && C.num(o.pos.X) > 0 && C.num(o.pos.Y) > 0) {
      pos = { X: C.num(o.pos.X), Y: C.num(o.pos.Y), Vwid: C.serverIdOf(s) };
    } else {
      const free = s2FindFreePosition(areaId, st.occupy);
      pos = { X: free.X, Y: free.Y, Vwid: C.serverIdOf(s) };
    }
    const durSec = Math.max(1, C.num(gen.resource_field_neutral_occupy_duration, C.num(gen.capture_resource_area_occupation_duration, 120)) || 120);
    const durMs = durSec * 1000;
    const entry = {
      persistId: persistId,
      cfgId: C.num(cfgRow.id),
      ownerRoleId: rid,
      ownerName: s.player && s.player.name ? s.player.name : ("道友" + rid),
      serverId: C.serverIdOf(s),
      guildId: s.guild ? C.num(s.guild.id) : 0,
      areaId: areaId,
      state: 1,
      pos: pos,
      level: C.num(cfgRow.level, 1) || 1,
      garrisonRoleIds: [],
      occupyStartMs: now,
      occupyDurationMs: durMs,
      occupyEndMs: now + durMs,
      occupySuccessTimeMs: 0,
      abandonStartMs: 0,
      abandonSuccessTimeMs: 0,
      lastCollectMs: 0,
      produceCollectedTotal: 0,
      firstRewardGranted: false,
      createdAtMs: now,
      updatedAtMs: now
    };
    let firstRewards = [];
    if (Array.isArray(cfgRow.first_reward) && cfgRow.first_reward.length) {
      const items = C.pairsToItems(cfgRow.first_reward);
      if (items.length) {
        firstRewards = C.grantItems(s, items);
        entry.firstRewardGranted = true;
      }
    }
    st.occupy[String(persistId)] = entry;
    C.saveWorld();
    if (!o.skipSaveRole) C.save(s);
    return { ok: true, entry: entry, firstRewards: firstRewards };
  }

  function fieldProduceRatePerHour(e) {
    const row = fieldRow(e && e.cfgId);
    return row ? Math.max(0, C.num(row.produce_per_hour, 0)) : 0;
  }

  function collectProduceInternal(s, now) {
    const t = C.num(now, C.nowMs());
    normalizeOccupy(t);
    const st = s2State();
    const rid = C.roleIdOf(s);
    const byItem = {};
    const granted = [];
    Object.keys(st.occupy).forEach(function (k) {
      const e = st.occupy[k];
      if (!e || C.num(e.ownerRoleId) !== rid || C.num(e.state) !== 2) return;
      const rate = fieldProduceRatePerHour(e);
      if (!(rate > 0)) return;
      const row = fieldRow(e.cfgId);
      const itemId = row ? C.num(row.produce_item_id) : 0;
      if (!(itemId > 0)) return;
      const last = C.num(e.lastCollectMs, C.num(e.occupySuccessTimeMs, t));
      let elapsed = Math.max(0, Math.min(S2_PRODUCE_MAX_MS, t - last));
      if (elapsed <= 0) return;
      const amount = Math.floor(rate * elapsed / 3600000);
      if (amount > 0) {
        byItem[String(itemId)] = C.num(byItem[String(itemId)]) + amount;
        // 只推进真正产出整数单位的时长，保留余数
        const consumedMs = Math.ceil(amount * 3600000 / rate);
        e.lastCollectMs = Math.min(t, last + consumedMs);
        e.produceCollectedTotal = C.num(e.produceCollectedTotal) + amount;
        e.updatedAtMs = t;
      } else if (t - last > S2_PRODUCE_MAX_MS) {
        e.lastCollectMs = t - S2_PRODUCE_MAX_MS;
      }
    });
    const items = Object.keys(byItem).map(function (id) { return { ItemId: C.num(id), ItemNum: C.num(byItem[id]) }; })
      .filter(function (it) { return it.ItemId > 0 && it.ItemNum > 0; });
    if (items.length) {
      C.grantItems(s, items).forEach(function (it) { granted.push(it); });
      C.saveWorld();
      C.save(s);
    }
    return granted;
  }

  function upgradeOccupy(s, persistId) {
    const now = C.nowMs();
    normalizeOccupy(now);
    const st = s2State();
    const rid = C.roleIdOf(s);
    const pid = C.num(persistId);
    const e = st.occupy[String(pid)] || Object.keys(st.occupy).map(function (k) { return st.occupy[k]; })
      .find(function (x) { return x && C.num(x.persistId) === pid; }) || null;
    if (!e) return { ok: false, error: "not_found" };
    if (C.num(e.ownerRoleId) !== rid) return { ok: false, error: "not_owner" };
    if (C.num(e.state) !== 2) return { ok: false, error: "not_occupied" };
    const curRow = fieldRow(e.cfgId);
    if (!curRow) return { ok: false, error: "invalid_field" };
    const nextRow = fieldByTypeLevel(curRow.type, C.num(curRow.level, 1) + 1);
    if (!nextRow) return { ok: false, error: "max_level" };
    const fromCfgId = C.num(e.cfgId);
    e.cfgId = C.num(nextRow.id);
    e.level = C.num(nextRow.level, C.num(curRow.level, 1) + 1);
    e.updatedAtMs = now;
    C.saveWorld();
    C.save(s);
    return { ok: true, entry: e, fromCfgId: fromCfgId, toCfgId: C.num(e.cfgId) };
  }

  function garrisonOccupy(s, persistId, opts) {
    const o = opts || {};
    const now = C.nowMs();
    normalizeOccupy(now);
    const st = s2State();
    const rid = C.roleIdOf(s);
    const pid = C.num(persistId);
    const e = st.occupy[String(pid)] || Object.keys(st.occupy).map(function (k) { return st.occupy[k]; })
      .find(function (x) { return x && C.num(x.persistId) === pid; }) || null;
    if (!e) return { ok: false, error: "not_found" };
    if (C.num(e.state) !== 2 && C.num(e.state) !== 1) return { ok: false, error: "invalid_state" };
    if (C.num(e.ownerRoleId) !== rid) return { ok: false, error: "not_owner" };
    if (!Array.isArray(e.garrisonRoleIds)) e.garrisonRoleIds = [];
    const gen = s2GeneralConfig();
    const maxGarrison = Math.max(1, C.num(gen.resource_field_max_garrison_count, 5) || 5);
    const action = String(o.action || "add");
    const targetRid = C.num(o.targetRoleId, rid) || rid;
    if (action === "remove" || action === "leave") {
      if (o.targetRoleId && targetRid !== rid && C.num(e.ownerRoleId) !== rid) return { ok: false, error: "not_owner" };
      e.garrisonRoleIds = e.garrisonRoleIds.filter(function (x) { return C.num(x) !== targetRid; });
      e.updatedAtMs = now;
      C.saveWorld();
      return { ok: true, entry: e };
    }
    if (action === "set" && Array.isArray(o.roleIds)) {
      const clean = [];
      for (let i = 0; i < o.roleIds.length; i++) {
        const tr = C.num(o.roleIds[i]);
        if (!(tr > 0) || clean.indexOf(tr) >= 0) continue;
        if (!C.realRoleEntry(tr)) return { ok: false, error: "target_not_found" };
        clean.push(tr);
        if (clean.length >= maxGarrison) break;
      }
      e.garrisonRoleIds = clean;
      e.updatedAtMs = now;
      C.saveWorld();
      return { ok: true, entry: e };
    }
    if (targetRid !== rid) {
      const targetEntry = C.realRoleEntry(targetRid);
      if (!targetEntry) return { ok: false, error: "target_not_found" };
    }
    if (e.garrisonRoleIds.indexOf(targetRid) >= 0) return { ok: true, entry: e, alreadyGarrisoned: true };
    if (e.garrisonRoleIds.length >= maxGarrison) return { ok: false, error: "garrison_full" };
    e.garrisonRoleIds.push(targetRid);
    e.updatedAtMs = now;
    C.saveWorld();
    return { ok: true, entry: e };
  }

  function transferOccupy(s, persistId, targetRoleId) {
    const now = C.nowMs();
    normalizeOccupy(now);
    const st = s2State();
    const rid = C.roleIdOf(s);
    const pid = C.num(persistId);
    const targetRid = C.num(targetRoleId);
    const e = st.occupy[String(pid)] || Object.keys(st.occupy).map(function (k) { return st.occupy[k]; })
      .find(function (x) { return x && C.num(x.persistId) === pid; }) || null;
    if (!e) return { ok: false, error: "not_found" };
    if (C.num(e.ownerRoleId) !== rid) return { ok: false, error: "not_owner" };
    if (C.num(e.state) !== 2) return { ok: false, error: "not_occupied" };
    if (!(targetRid > 0) || targetRid === rid) return { ok: false, error: "invalid_target" };
    const entry = C.realRoleEntry(targetRid);
    if (!entry) return { ok: false, error: "target_not_found" };
    const gen = s2GeneralConfig();
    const maxCount = Math.max(1, C.num(gen.resource_field_base_max_count, S2_DEFAULT_MAX_OCCUPY) || S2_DEFAULT_MAX_OCCUPY);
    if (s2CountForRole(targetRid, 0) >= maxCount) return { ok: false, error: "target_limit" };
    const history = Array.isArray(e.transferHistory) ? e.transferHistory : (e.transferHistory = []);
    history.push({ fromRoleId: rid, toRoleId: targetRid, timeMs: now });
    if (history.length > 20) history.splice(0, history.length - 20);
    e.ownerRoleId = targetRid;
    e.ownerName = (entry.state && entry.state.player && entry.state.player.name) || e.ownerName || ("道友" + targetRid);
    e.serverId = C.num(entry.serverId, 1) || C.num(e.serverId, 1) || 1;
    e.guildId = entry.state && entry.state.guild ? C.num(entry.state.guild.id) : 0;
    e.garrisonRoleIds = [];
    e.lastCollectMs = now;
    e.updatedAtMs = now;
    pushS2Notice(st, targetRid, { NodeId: C.num(e.persistId), CfgId: C.num(e.cfgId), IsFirstOccupy: true });
    C.saveWorld();
    C.save(s);
    return { ok: true, entry: e, targetRoleId: targetRid };
  }

  function flushS2NoticesAndProduce(s, out, now) {
    const st = s2State();
    const rid = String(C.roleIdOf(s));
    const notices = Array.isArray(st.notices[rid]) ? st.notices[rid].slice() : [];
    if (notices.length) {
      delete st.notices[rid];
      notices.forEach(function (n) {
        out.push(C.buildResponse("SCS2OccupyResTakenNtf", {
          NodeId: C.num(n.NodeId),
          CfgId: C.num(n.CfgId),
          IsFirstOccupy: !!n.IsFirstOccupy
        }));
      });
      C.saveWorld();
    }
    const produced = collectProduceInternal(s, now);
    if (produced.length) {
      // collectProduceInternal 已发放并落盘；这里补推当前道具列表
      C.pushItems(s, out);
    }
    return { notices: notices, produced: produced };
  }

  function s2TickWorld(s, now) {
    if (!s || !s.slg || !Array.isArray(s.slg.armies) || !s.slg.armies.length) return false;
    let changed = false;
    const keep = [];
    s.slg.armies.forEach(function (a) {
      const isS2March = a && (C.num(a.nodeType) === 53 || (C.num(a.nodeId) >= S2_NODE_ID_BASE && C.num(a.nodeId) < S2_NODE_ID_BASE + 100000));
      if (!isS2March) { keep.push(a); return; }
      if (a.state !== "march") { keep.push(a); return; }
      if (now < C.num(a.arriveAt)) { keep.push(a); return; }
      let cfgId = C.num(a.cfgId) || C.num(a.metaId);
      if (!(cfgId > 0)) {
        const node = (s.slg.nodes || []).find(function (n) { return C.num(n.id) === C.num(a.nodeId); });
        cfgId = s2NodeFieldId(node);
        if (!(cfgId > 0) && C.num(a.nodeId) >= S2_NODE_ID_BASE) cfgId = C.num(a.nodeId) - S2_NODE_ID_BASE;
      }
      const res = startOccupy(s, {
        cfgId: cfgId,
        persistId: C.num(a.persistId) || 0,
        areaId: C.num(a.areaId) || 0,
        pos: { X: C.num(a.toX), Y: C.num(a.toY) },
        now: now,
        skipSaveRole: true
      });
      if (res.ok && res.entry) {
        pushS2Notice(s2State(), C.roleIdOf(s), {
          NodeId: C.num(res.entry.persistId),
          CfgId: C.num(res.entry.cfgId),
          IsFirstOccupy: true
        });
      }
      changed = true;
    });
    if (changed) {
      s.slg.armies = keep;
      C.saveWorld();
      C.save(s);
    }
    return changed;
  }

  // =====================================================================
  // 赛季悟道推演（Dao Deduction）
  // =====================================================================
  const DEDUCTION_ENLIGHTEN_SEC = 600;
  const DEDUCTION_REWARD_CD_MS = 5 * 60 * 1000;
  const DEDUCTION_MAX_COORD = 2000;

  function deductionState() {
    seasonWorld();
    return C.seasonState().deduction;
  }

  function deductionRoleState(s) {
    return C.ensureCross(s, "daoDeduction", function () {
      return { completed: {}, lastRewardMs: {}, weeklyCount: 0 };
    });
  }

  function ensureDeductionBookWindow(st, nowSec) {
    let changed = false;
    if (!(C.num(st.bookStartSec) > 0) || !(C.num(st.bookEndSec) > C.num(st.bookStartSec)) || nowSec >= C.num(st.bookEndSec)) {
      const dayStart = Math.floor(nowSec / 86400) * 86400;
      st.bookStartSec = dayStart;
      st.bookEndSec = dayStart + 86400;
      // 清理超过 24 小时且未在冥想的过期推演台
      Object.keys(st.nodes).forEach(function (k) {
        const n = st.nodes[k];
        if (!n || typeof n !== "object") { delete st.nodes[k]; changed = true; return; }
        if (C.num(n.enlightenEndTimeSec, 0) <= nowSec && nowSec - C.num(n.startTimeSec, nowSec) > 86400) {
          delete st.nodes[k];
          changed = true;
        }
      });
      changed = true;
    }
    if (changed) C.saveWorld();
  }

  function deductionNodeStruct(n) {
    const p = n.pos || {};
    const host = C.realRoleEntry(n.hostRoleId);
    const hostInfo = host && host.state ? C.roleSimpleOfState(host.state, false) : C.roleSimpleFrom({
      roleId: C.num(n.hostRoleId),
      name: n.hostName || ("道友" + C.num(n.hostRoleId)),
      serverId: C.num(n.serverId, 1) || 1
    });
    return {
      DaoId: C.num(n.daoId, 1) || 1,
      VenueNodeId: C.num(n.venueNodeId),
      HostInfo: hostInfo,
      Position: { X: C.num(p.X), Y: C.num(p.Y) },
      StartTimeSec: C.num(n.startTimeSec),
      EnlightenEndTimeSec: C.num(n.enlightenEndTimeSec),
      TotalCompletedCount: C.num(n.totalCompletedCount)
    };
  }

  function findDeductionNode(nodeId) {
    const st = deductionState();
    const id = C.num(nodeId);
    if (id > 0 && st.nodes[String(id)]) return st.nodes[String(id)];
    return Object.keys(st.nodes).map(function (k) { return st.nodes[k]; }).find(function (n) {
      return n && C.num(n.venueNodeId) === id;
    }) || null;
  }

  function findDeductionNodeByHost(roleId) {
    const st = deductionState();
    const rid = C.num(roleId);
    return Object.keys(st.nodes).map(function (k) { return st.nodes[k]; }).find(function (n) {
      return n && C.num(n.hostRoleId) === rid;
    }) || null;
  }

  function deductionRewardRow(completedCount) {
    const rows = C.table("season_tbseasonrewards");
    if (!rows.length) return null;
    const idx = Math.max(0, Math.min(rows.length - 1, Math.max(0, C.num(completedCount, 1) - 1)));
    return rows[idx] || rows[0];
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
    CSResourceZoneAttackInfoReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      normalizeOccupy(now);
      ensureS2MapNodes(s);
      const b = body || {};
      const action = String(b.Action || b.Op || "");
      const out = [];
      const s2Role = s2RoleState(s);
      if (action === "occupy" || action === "startOccupy" || action === "create") {
        const res = startOccupy(s, {
          cfgId: C.num(b.CfgId || b.MetaId || b.ResourceFieldId),
          persistId: C.num(b.NodeId || b.PersistId),
          areaId: C.num(b.AreaId),
          pos: (b.X > 0 && b.Y > 0) ? { X: C.num(b.X), Y: C.num(b.Y) } : null,
          now: now
        });
        if (res.ok) {
          pushS2Notice(s2State(), C.roleIdOf(s), {
            NodeId: C.num(res.entry.persistId),
            CfgId: C.num(res.entry.cfgId),
            IsFirstOccupy: true
          });
        }
        out.push(C.buildResponse("SCResourceZoneAttackInfoResp", {
          WeekChallengeCount: C.num(s2Role.weekChallengeCount, 0)
        }));
        if (res.ok) {
          out.push(C.buildResponse("SCS2OccupyResTakenNtf", {
            NodeId: C.num(res.entry.persistId),
            CfgId: C.num(res.entry.cfgId),
            IsFirstOccupy: true
          }));
          C.saveWorld();
          C.save(s);
        }
        if (res.ok && res.firstRewards && res.firstRewards.length) C.pushItems(s, out);
        return out;
      }
      if (action === "upgrade") {
        const res = upgradeOccupy(s, C.num(b.NodeId || b.PersistId));
        out.push(C.buildResponse("SCResourceZoneAttackInfoResp", { WeekChallengeCount: C.num(s2Role.weekChallengeCount, 0) }));
        if (!res.ok) out.push(C.buildResponse("SCError", { ErrCode: 1, ErrMessage: res.error, DebugMessage: "" }));
        return out;
      }
      if (action === "garrison") {
        const res = garrisonOccupy(s, C.num(b.NodeId || b.PersistId), {
          action: b.GarrisonAction || b.SubAction || "add",
          targetRoleId: C.num(b.TargetRoleId || b.RoleId),
          roleIds: Array.isArray(b.RoleIds) ? b.RoleIds : null
        });
        out.push(C.buildResponse("SCResourceZoneAttackInfoResp", { WeekChallengeCount: C.num(s2Role.weekChallengeCount, 0) }));
        if (!res.ok) out.push(C.buildResponse("SCError", { ErrCode: 1, ErrMessage: res.error, DebugMessage: "" }));
        return out;
      }
      if (action === "collect") {
        const produced = collectProduceInternal(s, now);
        out.push(C.buildResponse("SCResourceZoneAttackInfoResp", { WeekChallengeCount: C.num(s2Role.weekChallengeCount, 0) }));
        if (produced.length) C.pushItems(s, out);
        return out;
      }
      if (action === "transfer") {
        const res = transferOccupy(s, C.num(b.NodeId || b.PersistId), C.num(b.TargetRoleId));
        out.push(C.buildResponse("SCResourceZoneAttackInfoResp", { WeekChallengeCount: C.num(s2Role.weekChallengeCount, 0) }));
        if (!res.ok) out.push(C.buildResponse("SCError", { ErrCode: 1, ErrMessage: res.error, DebugMessage: "" }));
        return out;
      }
      out.push(C.buildResponse("SCResourceZoneAttackInfoResp", {
        WeekChallengeCount: C.num(s2Role.weekChallengeCount, 0)
      }));
      return out;
    },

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
          entry.updatedAtMs = now;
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
        entry.updatedAtMs = now;
        C.saveWorld();
      }
      return [C.buildResponse("SCS2OccupyResCancelAbandonResp", {})];
    },

    CSS2ResourceOverviewReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      normalizeOccupy(now);
      ensureS2MapNodes(s);
      const list = occupiedByRole(C.roleIdOf(s)).map(occupyBriefObj);
      const out = [C.buildResponse("SCS2ResourceOverviewResp", { OccupyResList: list })];
      flushS2NoticesAndProduce(s, out, now);
      return out;
    },

    CSS2GetNearestResourceZoneReq: function (ctx, body) {
      const s = store.get();
      ensureS2MapNodes(s);
      normalizeOccupy(C.nowMs());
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

    // ---- 赛季悟道推演 ----
    CSSeasonDaoDeductionInfoReq: function (ctx, body) {
      const s = store.get();
      const nowSec = C.nowSec();
      const st = deductionState();
      ensureDeductionBookWindow(st, nowSec);
      const roleSt = deductionRoleState(s);
      const infos = Object.keys(st.nodes).map(function (k) { return st.nodes[k]; })
        .filter(function (n) { return n && typeof n === "object"; })
        .map(deductionNodeStruct);
      const counts = {};
      Object.keys(roleSt.completed || {}).forEach(function (k) {
        if (C.num(roleSt.completed[k]) > 0) counts[String(k)] = C.num(roleSt.completed[k]);
      });
      C.save(s);
      return [C.buildResponse("SCSeasonDaoDeductionInfoResp", {
        Vwid: C.serverIdOf(s),
        BookStartTimeSec: C.num(st.bookStartSec),
        BookEndTimeSec: C.num(st.bookEndSec),
        Infos: infos.slice(0, 50),
        MyCompletedCounts: counts
      })];
    },

    CSSeasonDaoDeductionCheckPositionReq: function (ctx, body) {
      const pos = (body && body.Position) || {};
      const x = C.num(pos.X, C.num(body && body.X, 0));
      const y = C.num(pos.Y, C.num(body && body.Y, 0));
      const valid = x >= 0 && y >= 0 && x <= DEDUCTION_MAX_COORD && y <= DEDUCTION_MAX_COORD;
      return [C.buildResponse("SCSeasonDaoDeductionCheckPositionResp", {
        Position: valid ? { X: x, Y: y } : { X: 0, Y: 0 }
      })];
    },

    CSSeasonDaoDeductionBookReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      const st = deductionState();
      ensureDeductionBookWindow(st, nowSec);
      const daoId = C.num(body && body.DaoId);
      if (!(daoId >= 1 && daoId <= 9)) {
        return [C.buildResponse("SCSeasonDaoDeductionBookResp", {})];
      }
      const pos = (body && body.Position) || {};
      const x = C.num(pos.X, C.num(body && body.X, -1));
      const y = C.num(pos.Y, C.num(body && body.Y, -1));
      if (!(x >= 0 && y >= 0 && x <= DEDUCTION_MAX_COORD && y <= DEDUCTION_MAX_COORD)) {
        return [C.buildResponse("SCSeasonDaoDeductionBookResp", {})];
      }
      let startSec = C.num(body && body.StartTimeSec);
      if (!(startSec > 0)) startSec = nowSec;
      if (startSec > nowSec + 86400 || startSec < nowSec - 86400) {
        return [C.buildResponse("SCSeasonDaoDeductionBookResp", {})];
      }
      const rid = C.roleIdOf(s);
      const roleSt = deductionRoleState(s);
      // 同一角色只允许拥有一个进行中的推演台（幂等返回已有台）
      const own = findDeductionNodeByHost(rid);
      if (own) {
        return [
          C.buildResponse("SCSeasonDaoDeductionBookResp", { Info: deductionNodeStruct(own) }),
          C.buildResponse("SCSeasonDaoDeductionChangedNtf", { Vwid: C.serverIdOf(s), Info: deductionNodeStruct(own) })
        ];
      }
      // 同一坐标不允许重叠占位
      const overlap = Object.keys(st.nodes).map(function (k) { return st.nodes[k]; }).find(function (n) {
        return n && C.num(n.pos && n.pos.X) === x && C.num(n.pos && n.pos.Y) === y;
      });
      if (overlap) {
        return [C.buildResponse("SCSeasonDaoDeductionBookResp", {})];
      }
      let venueNodeId = Math.max(910001, C.num(st.nextNodeId, 910001));
      while (st.nodes[String(venueNodeId)]) venueNodeId++;
      st.nextNodeId = venueNodeId + 1;
      const node = {
        venueNodeId: venueNodeId,
        hostRoleId: rid,
        hostName: (s.player && s.player.name) || ("道友" + rid),
        serverId: C.serverIdOf(s),
        daoId: daoId,
        pos: { X: x, Y: y },
        startTimeSec: startSec,
        enlightenEndTimeSec: 0,
        totalCompletedCount: 0,
        members: {},
        createdAtMs: nowMs
      };
      node.members[String(rid)] = { roleId: rid, joinedAtMs: nowMs };
      st.nodes[String(venueNodeId)] = node;
      if (!roleSt.completed) roleSt.completed = {};
      if (!roleSt.lastRewardMs) roleSt.lastRewardMs = {};
      if (roleSt.completed[String(venueNodeId)] === undefined) roleSt.completed[String(venueNodeId)] = 0;
      C.saveWorld();
      C.save(s);
      const info = deductionNodeStruct(node);
      return [
        C.buildResponse("SCSeasonDaoDeductionBookResp", { Info: info }),
        C.buildResponse("SCSeasonDaoDeductionChangedNtf", { Vwid: C.serverIdOf(s), Info: info })
      ];
    },

    CSSeasonDaoDeductionCancelReq: function (ctx, body) {
      const s = store.get();
      const nodeId = C.num(body && body.VenueNodeId);
      const st = deductionState();
      const node = findDeductionNode(nodeId);
      if (!node) return [C.buildResponse("SCSeasonDaoDeductionCancelResp", {})];
      const rid = C.roleIdOf(s);
      const info = deductionNodeStruct(node);
      if (C.num(node.hostRoleId) === rid) {
        delete st.nodes[String(node.venueNodeId)];
        C.saveWorld();
        return [
          C.buildResponse("SCSeasonDaoDeductionCancelResp", { Info: info }),
          C.buildResponse("SCSeasonDaoDeductionChangedNtf", { Vwid: C.serverIdOf(s), Info: {} })
        ];
      }
      if (node.members && node.members[String(rid)]) {
        delete node.members[String(rid)];
        C.saveWorld();
      }
      return [
        C.buildResponse("SCSeasonDaoDeductionCancelResp", { Info: info }),
        C.buildResponse("SCSeasonDaoDeductionChangedNtf", { Vwid: C.serverIdOf(s), Info: info })
      ];
    },

    CSSeasonDaoDeductionEnlightenReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const nowSec = Math.floor(nowMs / 1000);
      const nodeId = C.num(body && body.VenueNodeId);
      const node = findDeductionNode(nodeId);
      if (!node) return [C.buildResponse("SCSeasonDaoDeductionEnlightenResp", {})];
      const rid = C.roleIdOf(s);
      if (!node.members || typeof node.members !== "object") node.members = {};
      if (!node.members[String(rid)]) node.members[String(rid)] = { roleId: rid, joinedAtMs: nowMs };
      const key = String(node.venueNodeId);
      const roleSt = deductionRoleState(s);
      if (!roleSt.completed) roleSt.completed = {};
      if (!roleSt.lastRewardMs) roleSt.lastRewardMs = {};
      const lastMs = C.num(roleSt.lastRewardMs[key], 0);
      const onCooldown = lastMs > 0 && (nowMs - lastMs) < DEDUCTION_REWARD_CD_MS;
      let count = C.num(roleSt.completed[key], 0);
      const rewardList = [];
      if (!onCooldown) {
        count += 1;
        roleSt.completed[key] = count;
        node.totalCompletedCount = C.num(node.totalCompletedCount, 0) + 1;
        node.enlightenEndTimeSec = nowSec + DEDUCTION_ENLIGHTEN_SEC;
        roleSt.lastRewardMs[key] = nowMs;
        const row = deductionRewardRow(count);
        const pairs = row && Array.isArray(row.reward) ? row.reward : [[2, 200]];
        C.pairsToItems(pairs).forEach(function (it) {
          rewardList.push(it);
        });
        if (rewardList.length) C.grantItems(s, rewardList);
        C.saveWorld();
        C.save(s);
      }
      const info = deductionNodeStruct(node);
      const out = [C.buildResponse("SCSeasonDaoDeductionEnlightenResp", { Info: info })];
      if (rewardList.length) {
        out.push(C.buildResponse("SCSeasonDaoDeductionRewardNtf", {
          Vwid: C.serverIdOf(s),
          VenueNodeId: C.num(node.venueNodeId),
          CompletedCount: count,
          Rewards: rewardList
        }));
        C.pushItems(s, out);
      }
      return out;
    },

    CSSeasonDaoDeductionPlatformInfoReq: function (ctx, body) {
      const s = store.get();
      const nowSec = C.nowSec();
      const nodeId = C.num(body && body.NodeId);
      const node = findDeductionNode(nodeId);
      const members = [];
      if (node && node.members && typeof node.members === "object") {
        const meditating = C.num(node.enlightenEndTimeSec) > nowSec;
        Object.keys(node.members).forEach(function (ridKey) {
          const rid = C.num(ridKey);
          if (!(rid > 0)) return;
          const entry = C.realRoleEntry(rid);
          const name = entry && entry.state && entry.state.player ? (entry.state.player.name || "") : (C.num(node.hostRoleId) === rid ? (node.hostName || "") : ("道友" + rid));
          members.push({
            RoleInfo: { RoleId: rid, Name: name, Icon: "", Skins: [] },
            IsMeditating: meditating
          });
        });
      }
      return [C.buildResponse("SCSeasonDaoDeductionPlatformInfoResp", {
        NodeId: node ? C.num(node.venueNodeId) : nodeId,
        Members: members
      })];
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

  function tickWorld(s, now) {
    if (!s) return false;
    const t = C.num(now, C.nowMs());
    let changed = s2TickWorld(s, t);
    normalizeOccupy(t);
    return changed;
  }

  function loginPushes(s) {
    const out = [];
    try {
      const now = C.nowMs();
      normalizeOccupy(now);
      ensureS2MapNodes(s);
      const list = occupiedByRole(C.roleIdOf(s)).map(occupyBriefObj);
      out.push(C.buildResponse("SCS2ResourceOverviewResp", { OccupyResList: list }));
      out.push(C.buildResponse("SCS2NoviceExploreInfoNtf", noviceInfoObj(s)));
      const coldRes = ensureColdResistExp(s);
      const lvl = coldResistLevelInfo(coldRes.exp);
      out.push(C.buildResponse("SCFinalSeasonColdResistInfoResp", {
        TotalExp: coldRes.exp,
        Level: lvl.level,
        ColdResist: lvl.cold_resist
      }));
      const t = preActTimes();
      out.push(C.buildResponse("SCFinalSeasonPreActInfoResp", {
        EndTime: t.EndTime,
        PartServerIds: [1, 2],
        ServerRankList: preActServerRankList(),
        ActStartTime: t.ActStartTime,
        MigrateEndTime: t.MigrateEndTime,
        SeasonId: t.SeasonId
      }));
      const st = deductionState();
      ensureDeductionBookWindow(st, C.nowSec());
      const roleSt = deductionRoleState(s);
      const counts = {};
      Object.keys(roleSt.completed || {}).forEach(function (k) {
        if (C.num(roleSt.completed[k]) > 0) counts[String(k)] = C.num(roleSt.completed[k]);
      });
      out.push(C.buildResponse("SCSeasonDaoDeductionInfoResp", {
        Vwid: C.serverIdOf(s),
        BookStartTimeSec: C.num(st.bookStartSec),
        BookEndTimeSec: C.num(st.bookEndSec),
        Infos: Object.keys(st.nodes).map(function (k) { return st.nodes[k]; }).filter(Boolean).slice(0, 50).map(deductionNodeStruct),
        MyCompletedCounts: counts
      }));
    } catch (e) {
      console.warn("[cross_season] loginPushes failed:", e && e.message ? e.message : e);
    }
    return out;
  }

  return {
    handlers: handlers,
    responseNames: {
      CSResourceZoneAttackInfoReq: "SCResourceZoneAttackInfoResp"
    },
    tickWorld: tickWorld,
    loginPushes: loginPushes,
    s2: {
      startOccupy: startOccupy,
      upgradeOccupy: upgradeOccupy,
      garrisonOccupy: garrisonOccupy,
      collectProduce: collectProduceInternal,
      transferOccupy: transferOccupy,
      ensureS2MapNodes: ensureS2MapNodes,
      normalizeOccupy: normalizeOccupy
    }
  };
}

module.exports = createSeason;
