"use strict";
/*
 * 仙门对决（GvGDuel）、宗门悬赏委托（Delegation）、GvG 宝藏、
 * 仙门修缮/护盾/捐献/功法标记/飞升扩展。
 */

function createGuildDuelDelegation(api, C) {
  const store = api.store;

  function nowMs() { return Date.now(); }
  function roleIdOf(s) { return C.roleIdOf(s); }
  function todayKey() { return C.dayKey(Math.floor(nowMs() / 1000)); }
  function membersOf(g, s) {
    return typeof api.guildMembers === "function" ? api.guildMembers(g, s) : (g.members || []);
  }
  function combatOfState(st) {
    return Math.max(1, (api.playerCombatScore ? api.playerCombatScore(st || {}) : 100) || 100);
  }
  function guildMembersForScore(g, s) {
    return membersOf(g, s);
  }
  function memberState(rid, s) {
    const r = Number(rid) || 0;
    if (r === roleIdOf(s)) return s;
    if (typeof api.offlinePlayerInfo === "function") {
      const info = api.offlinePlayerInfo(r);
      if (info && info.state) return info.state;
    }
    return null;
  }
  function roleSimpleOf(rid, s, guildFallback) {
    const id = Number(rid) || 0;
    if (!id) return {};
    if (id === roleIdOf(s)) return api.roleSimpleStruct ? api.roleSimpleStruct(s, true) : C.memberSimple(guildFallback, id, s);
    const st = memberState(id, s);
    if (st) return api.roleSimpleStruct ? api.roleSimpleStruct(st, false) : C.memberSimple(guildFallback, id, s);
    if (guildFallback) return C.memberSimple(guildFallback, id, s);
    return { RoleId: id, Name: "道友" + id, CombatScore: 1 };
  }
  function saveAll() {
    if (typeof api.persistGuildRegistry === "function") api.persistGuildRegistry();
    store.save();
  }
  function saveWorld() {
    if (!api.world) return;
    if (typeof api.world.saveNow === "function") api.world.saveNow();
    else if (typeof api.world.save === "function") api.world.save();
  }
  function worldData() {
    if (!api.world || typeof api.world.data !== "function") return null;
    const wd = api.world.data();
    if (!wd.gvg || typeof wd.gvg !== "object") wd.gvg = { tasks: {}, digNodes: {}, digs: {}, alerts: {} };
    if (!wd.gvg.delegations || typeof wd.gvg.delegations !== "object") wd.gvg.delegations = {};
    if (!wd.gvg.guideDelegations || typeof wd.gvg.guideDelegations !== "object") wd.gvg.guideDelegations = {};
    if (!Number.isFinite(Number(wd.gvg.delegationNextId)) || Number(wd.gvg.delegationNextId) < 1) wd.gvg.delegationNextId = 910001;
    return wd.gvg;
  }

  function weekdayOf(ms) {
    const d = new Date(Number(ms) || nowMs());
    return ((d.getDay() + 6) % 7) + 1; // 1=Mon .. 7=Sun
  }
  function weekStartMs(ms) {
    const d = new Date(Number(ms) || nowMs());
    d.setHours(0, 0, 0, 0);
    const dow = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dow);
    return d.getTime();
  }
  function nextLocalMidnightMs(ms) {
    const d = new Date(Number(ms) || nowMs());
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }

  // ======================= 仙门对决 GvGDuel =======================
  function duelConfigRow() {
    const rows = C.table("gvgduel_tbgvgduel") || [];
    const day = weekdayOf(nowMs());
    const hit = rows.find(function (r) {
      const open = Array.isArray(r.open_time) ? r.open_time : [];
      return open.some(function (pair) {
        if (!Array.isArray(pair)) return false;
        const a = Number(pair[0]) || 0;
        const b = Number(pair[1]) || 0;
        return day >= a && day <= b;
      });
    });
    return hit || rows[0] || { id: 500, chest_id: 101, alliance_chest_id: 101, rank_reward: 1001, duel_reward: 1002, duel_theme: [[1, 1001]] };
  }

  function duelThemeId(row, dayNumber) {
    const themes = Array.isArray(row.duel_theme) ? row.duel_theme : [];
    const hit = themes.find(function (p) { return Array.isArray(p) && Number(p[0]) === Number(dayNumber); }) ||
      themes[0];
    return hit && Number(hit[1]) ? Number(hit[1]) : 1001;
  }

  function ensureDuel(g, s) {
    if (!g) return null;
    if (!g.gvGDuel || typeof g.gvGDuel !== "object") g.gvGDuel = {};
    const gd = g.gvGDuel;
    const row = duelConfigRow();
    const day = weekdayOf(nowMs());
    if (!gd.personal || typeof gd.personal !== "object") gd.personal = {};
    if (!Array.isArray(gd.claimedAllianceChests)) gd.claimedAllianceChests = [];
    if (!Array.isArray(gd.dailyResults)) gd.dailyResults = [];
    if (!Number(gd.dayNumber) || Number(gd.dayNumber) !== Math.min(6, Math.max(1, day))) {
      gd.dayNumber = Math.min(6, Math.max(1, day));
    }
    gd.actId = Number(row.id) || 500;
    gd.themeId = duelThemeId(row, gd.dayNumber);
    gd.duelUniqueId = String(Number(g.id) || 0) + "_" + Math.floor(weekStartMs() / 86400000) + "_" + gd.actId;
    gd.startTimeMs = weekStartMs();
    gd.endTimeMs = nextLocalMidnightMs() + 2 * 86400000;
    gd.chestGroup = Number(row.chest_id) || 101;
    gd.allianceChestGroup = Number(row.alliance_chest_id) || 101;
    if (!Number.isFinite(Number(gd.score)) || Number(gd.score) < 0) gd.score = 0;
    return gd;
  }

  function personalDuelState(gd, s) {
    const key = String(roleIdOf(s));
    if (!gd.personal[key] || typeof gd.personal[key] !== "object") {
      gd.personal[key] = { curScore: 0, rewardIds: [], day: "" };
    }
    const p = gd.personal[key];
    if (!Array.isArray(p.rewardIds)) p.rewardIds = [];
    const day = todayKey();
    // 由玩家真实养成战力与仙门活跃/捐献计数驱动，不凭空写死固定分
    const combat = combatOfState(s);
    const donate = Number((s.counters && s.counters.guildDonate) || 0);
    const active = Number((s.guild && s.guild.newActive && s.guild.newActive.weekly) || 0);
    const derived = Math.round(combat * 3000) + donate * 50000 + active * 1000;
    if (p.day !== day) {
      p.day = day;
      p.curScore = derived;
    } else {
      p.curScore = Math.max(Number(p.curScore) || 0, derived);
    }
    return p;
  }

  function personalScoreOf(g, s, rid) {
    const gd = ensureDuel(g, s);
    const key = String(Number(rid) || 0);
    if (gd.personal[key] && Number(gd.personal[key].curScore) > 0) return Number(gd.personal[key].curScore);
    const st = memberState(rid, s);
    if (st) {
      const p = personalDuelState(gd, st);
      return Number(p.curScore) || 0;
    }
    const m = membersOf(g, s).find(function (x) { return Number(x.roleId) === Number(rid); });
    return m ? Math.round((Number(m.battleScore) || 100) * 3000) : 0;
  }

  function guildDuelScore(g, s) {
    const gd = ensureDuel(g, s);
    let total = 0;
    membersOf(g, s).forEach(function (m) {
      total += personalScoreOf(g, s, m.roleId);
    });
    gd.score = total;
    gd.weekScore = total;
    return total;
  }

  function topMemberOfGuild(g, s) {
    const members = membersOf(g, s);
    if (!members.length) return roleSimpleOf(roleIdOf(s), s, g);
    let best = members[0];
    let bestScore = -1;
    members.forEach(function (m) {
      const st = memberState(m.roleId, s);
      const sc = st ? combatOfState(st) : (Number(m.battleScore) || 0);
      if (sc > bestScore) { bestScore = sc; best = m; }
    });
    return roleSimpleOf(best.roleId, s, g);
  }

  function guildBasicInfoForDuel(g, s, scoreOverride) {
    if (!g) return {};
    const isSelfGuild = s && s.guild && Number(s.guild.id) === Number(g.id);
    const score = Number.isFinite(Number(scoreOverride)) ? Number(scoreOverride) : guildDuelScore(g, isSelfGuild ? s : (memberState(roleIdOf(s), s) || s));
    return {
      GuildId: Number(g.id) || 0,
      GuildName: g.name || "",
      Flag: Number(g.flag) || 1,
      FlagColor: Number(g.flagColor) || 0,
      Score: score,
      MvpRoleInfo: topMemberOfGuild(g, s),
      WeekScore: score,
      ServerId: Number(s && s.player && s.player.serverId) || 1,
      GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
      GuildSect: Number(g.sectId || g.sect) || 0,
      GuildBannerColor: Number(g.bannerColor) || 0,
      BambooScore: Number(g.bambooScore) || 0,
      BambooPos: { X: 0, Y: 0, Vwid: 1 }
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
      members: [],
      _placeholder: true
    };
  }
  function enemyDuelScore(g, s) {
    const enemy = enemyGuildFor(g, s);
    if (enemy._placeholder) return 0;
    let total = 0;
    (enemy.members || []).forEach(function (m) {
      const st = memberState(m.roleId, s);
      total += st ? Math.round(combatOfState(st) * 3000) : Math.round((Number(m.battleScore) || 100) * 3000);
    });
    return total;
  }

  function chestRowsFor(groupId) {
    return (C.table("gvgduel_tbgvgduelchest") || []).filter(function (r) {
      return Number(r.group_id) === Number(groupId);
    }).sort(function (a, b) { return Number(a.score) - Number(b.score); });
  }
  function allianceChestRowsFor(groupId) {
    return (C.table("gvgduel_tbgvgduelalliancechest") || []).filter(function (r) {
      return Number(r.group_id) === Number(groupId);
    }).sort(function (a, b) { return Number(a.score) - Number(b.score); });
  }

  function grantPairs(s, pairs, out) {
    const granted = [];
    C.pairsToItems(pairs || []).forEach(function (it) {
      if (it.ItemId > 0 && it.ItemNum > 0) {
        if (api.addItem) api.addItem(s, it.ItemId, it.ItemNum);
        const item = { ItemId: it.ItemId, ItemNum: it.ItemNum };
        granted.push(item);
        if (out) out.push(item);
      }
    });
    return granted;
  }

  function dailyResultFor(gd, g, s, dayNumber) {
    const row = duelConfigRow();
    const scoreSelf = guildDuelScore(g, s);
    const scoreEnemy = enemyDuelScore(g, s);
    const winGuildId = scoreSelf >= scoreEnemy ? Number(g.id) || 0 : Number(enemyGuildFor(g, s).id) || 0;
    const result = {
      WinGuildId: winGuildId,
      DayNumber: Number(dayNumber) || 1,
      Score: Math.abs(scoreSelf - scoreEnemy) || Math.max(1, Math.round(scoreSelf / 1000)),
      MvpRoleInfo: topMemberOfGuild(g, s)
    };
    const idx = gd.dailyResults.findIndex(function (r) { return Number(r.DayNumber) === result.DayNumber; });
    if (idx >= 0) gd.dailyResults[idx] = result;
    else gd.dailyResults.push(result);
    if (gd.dailyResults.length > 14) gd.dailyResults = gd.dailyResults.slice(-14);
    return result;
  }

  // ======================= 宗门悬赏 Delegation =======================
  function delegationConfig(taskId) {
    const id = Number(taskId) || 0;
    if (!id) return null;
    return (C.table("gvg_delegation_tbgvgdelegationtask") || []).find(function (r) { return Number(r.id) === id; }) || null;
  }

  function newDelegationRecord(s, taskId, instanceId) {
    const cfg = delegationConfig(taskId);
    const id = Number(instanceId) || 0;
    const slg = s.slg || {};
    const posX = Number(slg.x) > 0 ? Math.max(1, Math.round(Number(slg.x))) : 10 + (id % 30);
    const posY = Number(slg.y) > 0 ? Math.max(1, Math.round(Number(slg.y))) : 10 + ((id * 7) % 30);
    return {
      Id: id,
      TaskId: Number(taskId) || 0,
      Status: 0,
      Fairys: [],
      StartTsMs: 0,
      EndTsMs: 0,
      HasAssisted: false,
      RobCount: 0,
      IsSpecial: !!(cfg && cfg.bool_special),
      pos: { X: posX, Y: posY, Vwid: Number(slg.worldId) || 1 },
      OwnerId: roleIdOf(s),
      ProfessionId: Number(s.player && s.player.professionId) || 1,
      Skins: [],
      OwnerName: (s.player && s.player.name) || "道友",
      GuildRank: 0,
      HeadUrl: "",
      Vwid: Number(slg.worldId) || 1,
      Apprentices: [],
      Lucky: 0,
      assistedBy: [],
      robbedBy: [],
      OwnerGuildId: s.guild ? Number(s.guild.id) || 0 : 0
    };
  }

  function ensurePlayerDelegation(s) {
    if (!s.delegation || typeof s.delegation !== "object") {
      s.delegation = { infos: [], logs: [], nextId: 900001, refreshDay: "", refreshCount: 0 };
    }
    const d = s.delegation;
    if (!Array.isArray(d.infos)) d.infos = [];
    if (!Array.isArray(d.logs)) d.logs = [];
    if (!Number.isFinite(Number(d.nextId)) || Number(d.nextId) < 1) d.nextId = 900001;
    if (!Array.isArray(d.infos) || !d.infos.length) {
      // 使用配置当前卡池中的真实任务 ID
      const poolRows = C.table("gvg_delegation_tbgvgdelegationpool") || [];
      const pool = poolRows[0] || {};
      const poolIds = [];
      ["task1_pool", "task3_pool"].forEach(function (k) {
        (Array.isArray(pool[k]) ? pool[k] : []).forEach(function (p) {
          const tid = Number(p && p[0]) || 0;
          if (tid > 0 && poolIds.indexOf(tid) < 0) poolIds.push(tid);
        });
      });
      const pickIds = poolIds.slice(0, Math.max(2, Number(pool.task1_count) || 3));
      if (!pickIds.length) pickIds.push(300101, 300102, 300103);
      d.infos = pickIds.map(function (tid) {
        const id = Number(d.nextId) || 900001;
        d.nextId = id + 1;
        const rec = newDelegationRecord(s, tid, id);
        delete rec.assistedBy; delete rec.robbedBy; delete rec.OwnerGuildId;
        return rec;
      });
    }
    return d;
  }

  function delegationWorldKey(rec) {
    return String(Number(rec.OwnerId) || 0) + ":" + String(Number(rec.Id) || 0);
  }

  function lookupWorldDelegation(gvg, id, ownerId) {
    if (!gvg || !gvg.delegations || !(id > 0)) return null;
    const explicitOwner = Number(ownerId) || 0;
    if (explicitOwner > 0) {
      const keyed = gvg.delegations[String(explicitOwner) + ":" + String(id)];
      if (keyed) return keyed;
    }
    const vals = Object.values(gvg.delegations);
    const hits = vals.filter(function (rec) {
      return rec && Number(rec.Id) === Number(id) && (explicitOwner <= 0 || Number(rec.OwnerId) === explicitOwner);
    });
    if (hits.length) return hits[0];
    return null;
  }

  function syncWorldDelegation(s, g, st) {
    const gvg = worldData();
    if (!gvg) return [];
    const out = [];
    const ownerGuildId = g ? Number(g.id) || 0 : 0;
    (st.infos || []).forEach(function (t) {
      const id = Number(t.Id) || 0;
      if (!(id > 0)) return;
      const key = delegationWorldKey(t);
      const prev = gvg.delegations[key];
      if (!prev || typeof prev !== "object") {
        gvg.delegations[key] = Object.assign({}, t, {
          assistedBy: Array.isArray(t.assistedBy) ? t.assistedBy : [],
          robbedBy: Array.isArray(t.robbedBy) ? t.robbedBy : [],
          OwnerGuildId: t.OwnerGuildId !== undefined ? t.OwnerGuildId : ownerGuildId
        });
      } else {
        // 以玩家侧的最新进度更新世界任务状态，但保留协助/掠夺记录
        const keepAssist = prev.assistedBy || [];
        const keepRob = prev.robbedBy || [];
        gvg.delegations[key] = Object.assign({}, t, {
          assistedBy: keepAssist, robbedBy: keepRob,
          OwnerGuildId: ownerGuildId || prev.OwnerGuildId || 0
        });
      }
      out.push(gvg.delegations[key]);
    });
    return out;
  }

  function registerGuildDelegations(g, s) {
    const gvg = worldData();
    if (!gvg) return [];
    const list = [];
    const members = g ? membersOf(g, s) : [];
    const states = [];
    states.push(s);
    members.forEach(function (m) {
      const rid = Number(m.roleId) || 0;
      if (!rid || rid === roleIdOf(s)) return;
      const st = memberState(rid, s);
      if (st) states.push(st);
    });
    states.forEach(function (st) {
      const d = ensurePlayerDelegation(st);
      syncWorldDelegation(st, g, d).forEach(function (rec) {
        if (list.indexOf(rec) < 0) list.push(rec);
      });
    });
    return list;
  }

  function guildDelegationRecords(g, s) {
    const gvg = worldData();
    const all = registerGuildDelegations(g, s);
    if (!gvg) return all;
    const ownerIds = new Set(membersOf(g, s).map(function (m) { return Number(m.roleId); }));
    ownerIds.add(roleIdOf(s));
    return all.filter(function (rec) {
      return ownerIds.has(Number(rec.OwnerId)) || Number(rec.OwnerGuildId) === Number(g && g.id);
    });
  }

  function delegationObj(rec, viewerRoleId) {
    const assistedBy = Array.isArray(rec.assistedBy) ? rec.assistedBy.map(Number) : [];
    return {
      Id: Number(rec.Id) || 0,
      TaskId: Number(rec.TaskId) || 0,
      Status: Number(rec.Status) || 0,
      Fairys: Array.isArray(rec.Fairys) ? rec.Fairys.map(Number) : [],
      StartTsMs: Number(rec.StartTsMs) || 0,
      EndTsMs: Number(rec.EndTsMs) || 0,
      HasAssisted: assistedBy.indexOf(Number(viewerRoleId)) >= 0 || !!rec.HasAssisted,
      RobCount: Number(rec.RobCount) || 0,
      IsSpecial: !!rec.IsSpecial,
      pos: {
        X: Number(rec.pos && rec.pos.X) || 0,
        Y: Number(rec.pos && rec.pos.Y) || 0,
        Vwid: Number(rec.pos && rec.pos.Vwid) || Number(rec.Vwid) || 1
      },
      OwnerId: Number(rec.OwnerId) || 0,
      ProfessionId: Number(rec.ProfessionId) || 1,
      Skins: Array.isArray(rec.Skins) ? rec.Skins.map(Number) : [],
      OwnerName: rec.OwnerName || "道友",
      GuildRank: Number(rec.GuildRank) || 0,
      HeadUrl: rec.HeadUrl || "",
      Vwid: Number(rec.Vwid) || Number(rec.pos && rec.pos.Vwid) || 1,
      Apprentices: Array.isArray(rec.Apprentices) ? rec.Apprentices.map(Number) : [],
      Lucky: Number(rec.Lucky) || 0
    };
  }

  // ======================= GvG 宝藏 =======================
  function ensureTreasureBag(s) {
    if (!Array.isArray(s.gvgTreasures)) s.gvgTreasures = [];
    if (!Number.isFinite(Number(s.gvgTreasureNextId)) || Number(s.gvgTreasureNextId) < 1) s.gvgTreasureNextId = 960001;
    return s.gvgTreasures;
  }
  function treasureEntityOut(ent) {
    return {
      UniqueId: Number(ent.UniqueId) || 0,
      CfgId: Number(ent.CfgId) || 0,
      SellMs: Number(ent.SellMs) || 0,
      GvgTreasureSlots: Array.isArray(ent.GvgTreasureSlots) ? ent.GvgTreasureSlots : [],
      Score: Number(ent.Score) || 0,
      BidEnityStatus: Number(ent.BidEnityStatus) || 0,
      IsPutOn: !!ent.IsPutOn,
      Cp: Number(ent.Cp) || 0,
      LockStatus: !!ent.LockStatus
    };
  }
  function weightedPickPair(pairs, randFn) {
    const list = (Array.isArray(pairs) ? pairs : []).filter(function (p) {
      return Array.isArray(p) && Number(p[0]) > 0 && Number(p[1]) > 0;
    });
    if (!list.length) return 0;
    let total = 0;
    list.forEach(function (p) { total += Number(p[1]); });
    let roll = (randFn ? randFn() : Math.random()) * total;
    for (let i = 0; i < list.length; i++) {
      roll -= Number(list[i][1]);
      if (roll <= 0) return Number(list[i][0]);
    }
    return Number(list[list.length - 1][0]);
  }
  function buildTreasureSlots(cfg) {
    const perksRows = C.table("gvg_delegation_tbtreasureperks") || [];
    const attrRows = C.table("gvg_delegation_tbtreasureattr") || [];
    const perksNum = Math.max(0, Number(cfg && cfg.perks_num) || 0);
    const slots = [];
    for (let i = 0; i < perksNum; i++) {
      const perkKey = weightedPickPair((cfg && cfg.perks_rate) || [], null);
      const perk = perksRows.find(function (p) { return Number(p.key) === Number(perkKey); }) || perksRows[0] || null;
      if (!perk) break;
      const attrKey = weightedPickPair(perk.attr_pool || [], null);
      const attr = attrRows.find(function (a) { return Number(a.key) === Number(attrKey); }) || attrRows[0] || null;
      const range = attr && Array.isArray(attr.attr_range) ? attr.attr_range : [10, 20];
      const lo = Number(range[0]) || 10;
      const hi = Number(range[1]) || lo;
      const val = lo + Math.floor(Math.random() * Math.max(1, (hi - lo + 1)));
      const attrs = {};
      if (attr && Number(attr.attr) > 0) attrs[String(Number(attr.attr))] = val;
      slots.push({
        No: i + 1,
        SlotCfgId: Number(perk.key) || 0,
        AttrCfgId: Number(attr && attr.key) || 0,
        Attrs: attrs
      });
    }
    return slots;
  }

  // ======================= 仙门修缮 / 护盾 =======================
  function shieldRows() { return C.table("slg_guild_shield_tbguildshield") || []; }
  function ensureShield(g) {
    if (!g) return null;
    if (!g.guildShield || typeof g.guildShield !== "object") {
      g.guildShield = { lv: Math.max(1, Number(g.shieldLv) || 1), hp: 0, lastUpdateMs: nowMs(), taskRewarded: [] };
    }
    const sh = g.guildShield;
    if (!Array.isArray(sh.taskRewarded)) sh.taskRewarded = [];
    const rows = shieldRows();
    const lv = Math.max(1, Math.min(rows.length || 1, Number(sh.lv) || Number(g.shieldLv) || 1));
    const row = rows.find(function (r) { return Number(r.lv) === lv; }) || rows[0] || { lv: 1, shield_hp: 10000, recovery_speed: 100, lvup_task: [] };
    const maxHp = Math.max(1, Number(row.shield_hp) || 10000);
    if (!Number.isFinite(Number(sh.hp)) || Number(sh.hp) <= 0) sh.hp = maxHp;
    sh.hp = Math.min(maxHp, Math.max(0, Number(sh.hp) || 0));
    sh.maxHp = maxHp;
    sh.lv = lv;
    sh.lastUpdateMs = nowMs();
    g.shieldLv = lv;
    g.shieldHp = sh.hp;
    return { g: g, sh: sh, rows: rows, row: row, maxHp: maxHp };
  }
  function repairProgressOf(g) {
    if (!g) return 0;
    const info = ensureShield(g);
    const target = Math.max(1, (Number(info.sh.lv) || 1) * 1000);
    const exp = Math.max(0, Number(g.repairExp) || 0);
    if (g.feiSheng) return 100;
    return Math.min(100, Math.floor(exp * 100 / target));
  }

  // ======================= handlers =======================
  const handlers = {
    // ---------------- GvGDuel ----------------
    CSQueryGvGDuelPersonalInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{
          name: "SCQueryGvGDuelPersonalInfoResp",
          obj: { CurScore: 0, RewardIdList: [], EndTimeMs: 0, ActId: 0, ThemeId: 0, Status: 0, EnemyGuildId: 0, EndDisplayerMs: 0, DayNumber: 0, DuelUniqueId: "", AllianceChestIdList: [], GuildScore: 0 }
        }];
      }
      const gd = ensureDuel(g, s);
      const p = personalDuelState(gd, s);
      const guildScore = guildDuelScore(g, s);
      const curScore = Number(p.curScore) || 0;
      const chests = chestRowsFor(gd.chestGroup);
      const eligible = chests.filter(function (r) {
        return curScore >= Number(r.score) && p.rewardIds.indexOf(Number(r.id)) < 0;
      }).map(function (r) { return Number(r.id); });
      const acRows = allianceChestRowsFor(gd.allianceChestGroup);
      const acEligible = acRows.filter(function (r) {
        return guildScore >= Number(r.score) && gd.claimedAllianceChests.indexOf(Number(r.id)) < 0;
      }).map(function (r) { return Number(r.id); });
      const enemy = enemyGuildFor(g, s);
      saveAll();
      return [{
        name: "SCQueryGvGDuelPersonalInfoResp",
        obj: {
          CurScore: curScore,
          RewardIdList: eligible,
          EndTimeMs: Number(gd.endTimeMs) || 0,
          ActId: Number(gd.actId) || 0,
          ThemeId: Number(gd.themeId) || 0,
          Status: 1,
          EnemyGuildId: Number(enemy.id) || 0,
          EndDisplayerMs: Number(gd.endTimeMs) || 0,
          DayNumber: Number(gd.dayNumber) || 1,
          DuelUniqueId: String(gd.duelUniqueId || ""),
          AllianceChestIdList: acEligible,
          GuildScore: guildScore
        }
      }];
    },

    CSGetGvGDuelChestRewardReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGetGvGDuelChestRewardResp", obj: { Items: [], ChestIdList: [] } }];
      const gd = ensureDuel(g, s);
      const p = personalDuelState(gd, s);
      const rows = chestRowsFor(gd.chestGroup);
      const requested = Array.isArray(body && body.ChestIdList) ? body.ChestIdList.map(Number).filter(function (n) { return n > 0; }) : [];
      const items = [];
      const grantedIds = [];
      const seen = new Set();
      requested.forEach(function (cid) {
        if (seen.has(cid) || p.rewardIds.indexOf(cid) >= 0) return;
        seen.add(cid);
        const row = rows.find(function (r) { return Number(r.id) === cid; });
        if (!row) return;
        if ((Number(p.curScore) || 0) < Number(row.score)) return;
        grantPairs(s, row.rewards, items);
        p.rewardIds.push(cid);
        grantedIds.push(cid);
      });
      if (grantedIds.length) {
        saveAll();
        const chg = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
        if (chg.length) saveAll();
      }
      const out = [{ name: "SCGetGvGDuelChestRewardResp", obj: { Items: items, ChestIdList: grantedIds } }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGetGvGDuelAllianceChestRewardReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGetGvGDuelAllianceChestRewardResp", obj: { Items: [], ChestIdList: [], GuildScore: 0 } }];
      const gd = ensureDuel(g, s);
      const guildScore = guildDuelScore(g, s);
      const chestId = Number(body && body.ChestId) || 0;
      const rows = allianceChestRowsFor(gd.allianceChestGroup);
      const items = [];
      const granted = [];
      const row = chestId > 0 ? rows.find(function (r) { return Number(r.id) === chestId; }) : null;
      if (row && gd.claimedAllianceChests.indexOf(chestId) < 0 && guildScore >= Number(row.score)) {
        grantPairs(s, row.rewards, items);
        gd.claimedAllianceChests.push(chestId);
        granted.push(chestId);
        saveAll();
      }
      const out = [{ name: "SCGetGvGDuelAllianceChestRewardResp", obj: { Items: items, ChestIdList: granted, GuildScore: guildScore } }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSQueryGvGDuelGuildInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{
          name: "SCQueryGvGDuelGuildInfoResp",
          obj: { AttackGuildInfo: {}, DefendGuildInfo: {}, Status: 0, EndTimeMs: 0, ResultList: [], CanContribute: false, AllianceChestIdList: [], GuildScore: 0 }
        }];
      }
      const gd = ensureDuel(g, s);
      const enemy = enemyGuildFor(g, s);
      const guildScore = guildDuelScore(g, s);
      const acRows = allianceChestRowsFor(gd.allianceChestGroup);
      const acEligible = acRows.filter(function (r) {
        return guildScore >= Number(r.score) && gd.claimedAllianceChests.indexOf(Number(r.id)) < 0;
      }).map(function (r) { return Number(r.id); });
      // 结果列表按已进行天数生成（基于真实成员贡献分）
      for (let d = 1; d <= Number(gd.dayNumber || 1); d++) dailyResultFor(gd, g, s, d);
      const results = gd.dailyResults.slice().sort(function (a, b) { return Number(a.DayNumber) - Number(b.DayNumber); });
      saveAll();
      return [{
        name: "SCQueryGvGDuelGuildInfoResp",
        obj: {
          AttackGuildInfo: guildBasicInfoForDuel(g, s, guildScore),
          DefendGuildInfo: guildBasicInfoForDuel(enemy, s, enemyDuelScore(g, s)),
          Status: 1,
          EndTimeMs: Number(gd.endTimeMs) || 0,
          ResultList: results,
          CanContribute: true,
          AllianceChestIdList: acEligible,
          GuildScore: guildScore
        }
      }];
    },

    CSQueryGvGDuelDailyResultReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const dayNumber = Number(body && body.DayNumber) || 1;
      if (!g) return [{ name: "SCQueryGvGDuelDailyResultResp", obj: { AttackGuildInfo: {}, DefendGuildInfo: {} } }];
      const gd = ensureDuel(g, s);
      const enemy = enemyGuildFor(g, s);
      dailyResultFor(gd, g, s, dayNumber);
      saveAll();
      return [{
        name: "SCQueryGvGDuelDailyResultResp",
        obj: {
          AttackGuildInfo: guildBasicInfoForDuel(g, s, guildDuelScore(g, s)),
          DefendGuildInfo: guildBasicInfoForDuel(enemy, s, enemyDuelScore(g, s))
        }
      }];
    },

    CSQueryGvGDuelWeeklyRankListReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGvGDuelWeeklyRankListResp", obj: { RankList: [], SelfRank: {} } }];
      const gd = ensureDuel(g, s);
      const selfId = roleIdOf(s);
      const rows = membersOf(g, s).map(function (m) {
        const rid = Number(m.roleId) || 0;
        const st = memberState(rid, s);
        const score = personalScoreOf(g, s, rid);
        return {
          roleId: rid,
          RoleSimple: st ? roleSimpleOf(rid, s, g) : C.memberSimple(g, rid, s),
          CurScore: score,
          GuildId: Number(g.id) || 0,
          CurRank: 0
        };
      });
      if (!rows.some(function (r) { return r.roleId === selfId; })) {
        rows.push({
          roleId: selfId,
          RoleSimple: roleSimpleOf(selfId, s, g),
          CurScore: Number(personalDuelState(gd, s).curScore) || 0,
          GuildId: Number(g.id) || 0,
          CurRank: 0
        });
      }
      rows.sort(function (a, b) { return (Number(b.CurScore) - Number(a.CurScore)) || (Number(a.roleId) - Number(b.roleId)); });
      rows.forEach(function (r, i) { r.CurRank = i + 1; });
      const selfRow = rows.find(function (r) { return r.roleId === selfId; }) || rows[0];
      const outRows = rows.map(function (r) { return { RoleSimple: r.RoleSimple, CurRank: r.CurRank, CurScore: r.CurScore, GuildId: r.GuildId }; });
      const outSelf = { RoleSimple: selfRow.RoleSimple, CurRank: selfRow.CurRank, CurScore: selfRow.CurScore, GuildId: selfRow.GuildId };
      saveAll();
      return [{ name: "SCQueryGvGDuelWeeklyRankListResp", obj: { RankList: outRows, SelfRank: outSelf } }];
    },

    CSQueryEnemyGuildPositionReq: function (ctx, body) {
      const s = store.get();
      const gid = Number(body && body.GuildId) || 0;
      if (!gid && s.guild) {
        const enemy = enemyGuildFor(C.ensureGuild(s), s);
        const eid = Number(enemy && enemy.id) || 0;
        return [{ name: "SCQueryEnemyGuildPositionResp", obj: { Position: posOfGuild(eid, s), Vwid: 1, ServerId: Number(s.player && s.player.serverId) || 1 } }];
      }
      return [{
        name: "SCQueryEnemyGuildPositionResp",
        obj: { Position: posOfGuild(gid, s), Vwid: 1, ServerId: Number(s.player && s.player.serverId) || 1 }
      }];
    },

    // ---------------- Delegation ----------------
    CSDelegationGuildInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const list = g ? guildDelegationRecords(g, s) : registerGuildDelegations(null, s);
      const viewer = roleIdOf(s);
      const infos = list.map(function (rec) { return delegationObj(rec, viewer); });
      saveWorld();
      store.save();
      return [{ name: "SCDelegationGuildInfoResp", obj: { DelegationInfos: infos } }];
    },

    CSAssistDelegationReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const viewer = roleIdOf(s);
      const id = Number(body && body.Id) || 0;
      const ownerId = Number(body && body.OwnerId) || 0;
      const gvg = worldData();
      const recs = g ? guildDelegationRecords(g, s) : registerGuildDelegations(null, s);
      let rec = lookupWorldDelegation(gvg, id, ownerId);
      if (!rec) rec = recs.find(function (x) { return Number(x.Id) === id && (ownerId <= 0 || Number(x.OwnerId) === ownerId); }) || null;
      const fail = function () {
        return [{
          name: "SCAssistDelegationResp",
          obj: { Items: [], isSuccess: false, Name: "", GuildName: "", Skins: [], ProfessionId: 0, HeadUrl: "", AssistRoleId: viewer, FairyCurrentSkin: {}, PbRoleLookStruct: {} }
        }];
      };
      if (!rec || Number(rec.OwnerId) === viewer || (ownerId > 0 && Number(rec.OwnerId) !== ownerId)) return fail();
      if (Number(rec.Status) === 2) return fail();
      if (!Array.isArray(rec.assistedBy)) rec.assistedBy = [];
      if (rec.assistedBy.indexOf(viewer) >= 0) return fail();
      // 每日协助上限 10 次
      ensurePlayerDelegation(s);
      const day = todayKey();
      if (s.delegation.assistDay !== day) { s.delegation.assistDay = day; s.delegation.assistCount = 0; }
      if ((Number(s.delegation.assistCount) || 0) >= 10) return fail();
      const cfg = delegationConfig(rec.TaskId) || {};
      const items = grantPairs(s, cfg.help_reward || [], []);
      rec.assistedBy.push(viewer);
      rec.assistedCount = (Number(rec.assistedCount) || 0) + 1;
      s.delegation.assistCount = (Number(s.delegation.assistCount) || 0) + 1;
      s.delegation.assistTotal = (Number(s.delegation.assistTotal) || 0) + 1;
      // 同步到任务所有者存档，减少剩余等待时间
      const ownerState = memberState(rec.OwnerId, s);
      const reduceMs = 5 * 60 * 1000;
      if (ownerState && ownerState !== s) {
        const od = ensurePlayerDelegation(ownerState);
        const ot = (od.infos || []).find(function (x) { return Number(x.Id) === Number(rec.Id); });
        if (ot && Number(ot.EndTsMs) > 0) {
          ot.EndTsMs = Math.max(Number(ot.StartTsMs) || 0, Number(ot.EndTsMs) - reduceMs);
          rec.EndTsMs = Number(ot.EndTsMs);
        }
      } else if (ownerState === s) {
        const ot = (s.delegation.infos || []).find(function (x) { return Number(x.Id) === Number(rec.Id); });
        if (ot && Number(ot.EndTsMs) > 0) ot.EndTsMs = Math.max(Number(ot.StartTsMs) || 0, Number(ot.EndTsMs) - reduceMs);
      }
      // 记录日志
      if (!Array.isArray(s.delegation.logs)) s.delegation.logs = [];
      s.delegation.logs.unshift({
        Type: 2, TaskId: Number(rec.TaskId) || 0, DelegationId: Number(rec.Id) || 0,
        ProfessionId: Number(s.player && s.player.professionId) || 1, Name: cfg.name || "",
        GuildName: g ? (g.name || "") : "", TimestampMs: nowMs(), Skins: [], Items: items,
        RoleId: viewer, HeadUrl: "", ServerId: Number(s.player && s.player.serverId) || 1,
        GuildSimpleName: g ? (g.simpleName || String(g.name || "").slice(0, 2)) : "",
        EmojiId: 0
      });
      if (s.delegation.logs.length > 50) s.delegation.logs.length = 50;
      saveWorld();
      saveAll();
      const ownerSt = memberState(rec.OwnerId, s);
      if (ownerSt && ownerSt !== s && typeof api.applyToOtherPlayer === "function") {
        api.applyToOtherPlayer(Number(rec.OwnerId), function (other) {
          const od2 = ensurePlayerDelegation(other);
          const ot = (od2.infos || []).find(function (x) { return Number(x.Id) === Number(rec.Id); });
          if (ot && Number(ot.EndTsMs) > 0) ot.EndTsMs = Math.max(Number(ot.StartTsMs) || 0, Number(ot.EndTsMs) - reduceMs);
        });
      }
      const out = [{
        name: "SCAssistDelegationResp",
        obj: {
          Items: items,
          isSuccess: true,
          Name: rec.OwnerName || "道友",
          GuildName: (g && Number(rec.OwnerGuildId) === Number(g.id)) ? (g.name || "") : "",
          Skins: [],
          ProfessionId: Number(rec.ProfessionId) || 1,
          HeadUrl: "",
          AssistRoleId: viewer,
          FairyCurrentSkin: {},
          PbRoleLookStruct: {}
        }
      }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSRobDelegationReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const viewer = roleIdOf(s);
      const id = Number(body && body.Id) || 0;
      const ownerId = Number(body && body.OwnerId) || 0;
      const gvg = worldData();
      const recs = g ? guildDelegationRecords(g, s) : registerGuildDelegations(null, s);
      // 若任务不在当前仙门列表，仍允许按世界池中的真实任务 ID 查找
      let rec = lookupWorldDelegation(gvg, id, ownerId);
      if (!rec) rec = recs.find(function (x) { return Number(x.Id) === id && (ownerId <= 0 || Number(x.OwnerId) === ownerId); }) || null;
      const fail = function () {
        return [{
          name: "SCRobDelegationResp",
          obj: { Items: [], Name: "", GuildName: "", Skins: [], ProfessionId: 0, HeadUrl: "", RobberRoleId: viewer, NodeId: id }
        }];
      };
      if (!rec || Number(rec.OwnerId) === viewer || (ownerId > 0 && Number(rec.OwnerId) !== ownerId)) return fail();
      if (Number(rec.Status) !== 1) return fail();
      if (!Array.isArray(rec.robbedBy)) rec.robbedBy = [];
      if (rec.robbedBy.indexOf(viewer) >= 0) return fail();
      const cfg = delegationConfig(rec.TaskId) || {};
      const items = grantPairs(s, cfg.steal_reward || [], []);
      rec.robbedBy.push(viewer);
      rec.RobCount = (Number(rec.RobCount) || 0) + 1;
      ensurePlayerDelegation(s);
      if (!Array.isArray(s.delegation.logs)) s.delegation.logs = [];
      s.delegation.logs.unshift({
        Type: 3, TaskId: Number(rec.TaskId) || 0, DelegationId: Number(rec.Id) || 0,
        ProfessionId: Number(s.player && s.player.professionId) || 1, Name: cfg.name || "",
        GuildName: g ? (g.name || "") : "", TimestampMs: nowMs(), Skins: [], Items: items,
        RoleId: viewer, HeadUrl: "", ServerId: Number(s.player && s.player.serverId) || 1,
        GuildSimpleName: g ? (g.simpleName || String(g.name || "").slice(0, 2)) : "", EmojiId: 0
      });
      if (s.delegation.logs.length > 50) s.delegation.logs.length = 50;
      saveWorld();
      saveAll();
      const out = [{
        name: "SCRobDelegationResp",
        obj: {
          Items: items,
          Name: rec.OwnerName || "道友",
          GuildName: (g && Number(rec.OwnerGuildId) === Number(g.id)) ? (g.name || "") : "",
          Skins: [],
          ProfessionId: Number(rec.ProfessionId) || 1,
          HeadUrl: "",
          RobberRoleId: viewer,
          NodeId: Number(rec.Id) || id
        }
      }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSSearchRandomDelegationPosReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const list = g ? guildDelegationRecords(g, s) : registerGuildDelegations(null, s);
      const active = list.filter(function (r) { return Number(r.Status) !== 2; });
      const pick = active.length ? active[Math.floor(Math.random() * active.length)] : null;
      const pos = pick && pick.pos ? { X: Number(pick.pos.X) || 0, Y: Number(pick.pos.Y) || 0, Vwid: Number(pick.pos.Vwid) || 1 } : { X: 0, Y: 0, Vwid: 1 };
      saveWorld();
      return [{ name: "SCSearchRandomDelegationPosResp", obj: { Pos: pos } }];
    },

    CSGenGuideDelegationReq: function (ctx, body) {
      const s = store.get();
      const gvg = worldData();
      const slg = s.slg || {};
      const baseX = Number(slg.x) > 0 ? Math.round(Number(slg.x)) : 16;
      const baseY = Number(slg.y) > 0 ? Math.round(Number(slg.y)) : 16;
      const key = "guide_" + roleIdOf(s);
      let rec = gvg ? gvg.guideDelegations[key] : null;
      if (!rec) {
        const pool = C.table("gvg_delegation_tbgvgdelegationpool") || [];
        const firstPool = pool[0] || {};
        let taskId = 0;
        ["task1_pool", "task3_pool", "spe_task_pool"].some(function (k) {
          const arr = Array.isArray(firstPool[k]) ? firstPool[k] : [];
          if (arr.length) { taskId = Number(arr[0] && arr[0][0]) || 0; return taskId > 0; }
          return false;
        });
        if (!taskId) taskId = 300101;
        const nodeId = gvg ? Number(gvg.delegationNextId) || 910001 : 910001;
        if (gvg) gvg.delegationNextId = nodeId + 1;
        rec = {
          NodeId: nodeId,
          TaskId: taskId,
          IsGuide: true,
          OwnerId: 0,
          pos: { X: baseX + 3, Y: baseY + 3, Vwid: Number(slg.worldId) || 1 },
          CreatedAtMs: nowMs()
        };
        if (gvg) gvg.guideDelegations[key] = rec;
      }
      saveWorld();
      return [{ name: "SCGenGuideDelegationResp", obj: { pos: rec.pos, NodeId: Number(rec.NodeId) || 0 } }];
    },

    CSGetDelegationPosReq: function (ctx, body) {
      const s = store.get();
      const id = Number(body && body.Id) || 0;
      const g = C.ensureGuild(s);
      const gvg = worldData();
      let rec = gvg ? (lookupWorldDelegation(gvg, id, 0) || gvg.guideDelegations["guide_" + id]) : null;
      if (!rec) {
        const list = g ? guildDelegationRecords(g, s) : registerGuildDelegations(null, s);
        rec = list.find(function (x) { return Number(x.Id) === id || Number(x.NodeId) === id; }) || null;
      }
      ensurePlayerDelegation(s);
      const own = (s.delegation.infos || []).find(function (x) { return Number(x.Id) === id; });
      if (!rec && own) rec = own;
      const pos = rec && rec.pos ? { X: Number(rec.pos.X) || 0, Y: Number(rec.pos.Y) || 0, Vwid: Number(rec.pos.Vwid) || 1 } : { X: 0, Y: 0, Vwid: 1 };
      return [{ name: "SCGetDelegationPosResp", obj: { pos: pos } }];
    },

    CSAddDelegationLogEmojiReq: function (ctx, body) {
      const s = store.get();
      ensurePlayerDelegation(s);
      const id = Number(body && body.Id) || 0;
      const emojiId = Number(body && body.EmojiId) || 0;
      const targetRoleId = Number(body && body.TargetRoleId) || 0;
      let changed = false;
      if (id > 0 && emojiId > 0) {
        const logs = s.delegation.logs || [];
        let hit = logs.find(function (l) {
          return Number(l.DelegationId) === id || Number(l.TaskId) === id;
        }) || (logs[id - 1] || null);
        if (!hit && logs.length) hit = logs[0];
        if (hit) {
          hit.EmojiId = emojiId;
          hit.TargetRoleId = targetRoleId;
          changed = true;
        }
      }
      if (changed) saveAll();
      return [{ name: "SCAddDelegationLogEmojiResp", obj: {} }];
    },

    // ---------------- GvG Treasure ----------------
    CSOpenGvgTreasure: function (ctx, body) {
      const s = store.get();
      const bag = ensureTreasureBag(s);
      const identifyCfgId = Number(body && body.IdentifyCfgId) || 0;
      const rows = C.table("gvg_delegation_tbidentifytreasure") || [];
      let idRow = rows.find(function (r) { return Number(r.color) === identifyCfgId; }) || null;
      if (!idRow && identifyCfgId >= 1 && identifyCfgId <= rows.length) idRow = rows[identifyCfgId - 1];
      const costItem = idRow ? Number(idRow.color) : 0;
      const fail = [{ name: "SCOpenGvgTreasure", obj: { GvgTreasureEntity: {} } }];
      if (!idRow || !(costItem > 0) || !C.hasItems(s, costItem, 1)) return fail;
      if (!C.consumeItems(s, costItem, 1)) return fail;
      const treasureKey = weightedPickPair(idRow.treasure_pool || [], null);
      const tRows = C.table("gvg_delegation_tbgvgtreasure") || [];
      const tCfg = tRows.find(function (r) { return Number(r.key) === Number(treasureKey); }) || tRows[0] || { key: 1, perks_num: 4, price: [[739, 30]] };
      const uniqueId = Number(s.gvgTreasureNextId) || 960001;
      s.gvgTreasureNextId = uniqueId + 1;
      const slots = buildTreasureSlots(tCfg);
      let cp = 0;
      slots.forEach(function (sl) {
        Object.keys(sl.Attrs || {}).forEach(function (k) { cp += Number(sl.Attrs[k]) || 0; });
      });
      const entity = {
        UniqueId: uniqueId,
        CfgId: Number(tCfg.key) || 1,
        SellMs: nowMs(),
        GvgTreasureSlots: slots,
        Score: Number(idRow.basic_point) || 10000,
        BidEnityStatus: 0,
        IsPutOn: false,
        Cp: cp,
        LockStatus: false
      };
      bag.push(entity);
      saveAll();
      const out = [{ name: "SCOpenGvgTreasure", obj: { GvgTreasureEntity: treasureEntityOut(entity) } }];
      if (api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSPutOnGvgTreasure: function (ctx, body) {
      const s = store.get();
      const bag = ensureTreasureBag(s);
      const uid = Number(body && body.UniqueId) || 0;
      const ent = bag.find(function (e) { return Number(e.UniqueId) === uid; });
      if (ent && !ent.LockStatus) { ent.IsPutOn = true; saveAll(); }
      return [{
        name: "SCPutOnGvgTreasure",
        obj: { GvgTreasureEntities: bag.filter(function (e) { return !!e.IsPutOn; }).map(treasureEntityOut) }
      }];
    },

    CSTakeOffGvgTreasure: function (ctx, body) {
      const s = store.get();
      const bag = ensureTreasureBag(s);
      const uid = Number(body && body.UniqueId) || 0;
      const ent = bag.find(function (e) { return Number(e.UniqueId) === uid; });
      if (ent) { ent.IsPutOn = false; saveAll(); }
      return [{ name: "SCTakeOffGvgTreasure", obj: { GvgTreasureEntity: ent ? treasureEntityOut(ent) : {} } }];
    },

    CSSellGvgTreasure: function (ctx, body) {
      const s = store.get();
      const bag = ensureTreasureBag(s);
      const ids = Array.isArray(body && body.UniqueIds) ? body.UniqueIds.map(Number).filter(function (n) { return n > 0; }) : [];
      const tRows = C.table("gvg_delegation_tbgvgtreasure") || [];
      const sold = [];
      const rewards = [];
      const seen = new Set();
      ids.forEach(function (uid) {
        if (seen.has(uid)) return;
        seen.add(uid);
        const idx = bag.findIndex(function (e) { return Number(e.UniqueId) === uid; });
        if (idx < 0) return;
        const ent = bag[idx];
        if (ent.LockStatus) return;
        const cfg = tRows.find(function (r) { return Number(r.key) === Number(ent.CfgId); }) || {};
        const pricePairs = Array.isArray(cfg.price) && cfg.price.length ? cfg.price : [[739, 10]];
        grantPairs(s, pricePairs, rewards);
        sold.push(uid);
        bag.splice(idx, 1);
      });
      if (sold.length) saveAll();
      const out = [{ name: "SCSellGvgTreasure", obj: { UniqueIds: sold, Rewards: rewards } }];
      if (rewards.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSLockGvgTreasure: function (ctx, body) {
      const s = store.get();
      const bag = ensureTreasureBag(s);
      const ids = Array.isArray(body && body.UniqueIds) ? body.UniqueIds.map(Number).filter(function (n) { return n > 0; }) : [];
      const opType = Number(body && body.OpType) || 0;
      let changed = false;
      ids.forEach(function (uid) {
        const ent = bag.find(function (e) { return Number(e.UniqueId) === uid; });
        if (!ent) return;
        ent.LockStatus = opType === 1 ? true : false;
        changed = true;
      });
      if (changed) saveAll();
      return [{ name: "SCLockGvgTreasure", obj: { GvgTreasureEntities: bag.map(treasureEntityOut) } }];
    },

    // ---------------- 仙门修缮 / 护盾 / 捐献 / 功法标记 / 飞升 ----------------
    CSGetGuildRepairRankInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{ name: "SCGetGuildRepairRankInfoResp", obj: { GuildInfo: {}, RepairProgress: 0, FeiShengTime: 0 } }];
      }
      ensureShield(g);
      const info = api.guildBasicObj ? api.guildBasicObj(s) : {};
      saveAll();
      return [{
        name: "SCGetGuildRepairRankInfoResp",
        obj: {
          GuildInfo: info,
          RepairProgress: repairProgressOf(g),
          FeiShengTime: Number(g.feiShengTime) || 0
        }
      }];
    },

    CSGetGuildRepairRankListReq: function (ctx, body) {
      const s = store.get();
      const all = typeof api.allGuilds === "function" ? api.allGuilds() : [];
      const rows = all.slice().sort(function (a, b) { return (Number(b.repairExp) || 0) - (Number(a.repairExp) || 0); }).map(function (g) {
        const members = Array.isArray(g.members) ? g.members : [];
        const pres = members.find(function (m) { return Number(m.position) === 1; }) || members[0] || {};
        return {
          GuildID: Number(g.id) || 0,
          ServerID: Number(s.player && s.player.serverId) || 1,
          GuildName: g.name || "",
          GuildFlag: Number(g.flag) || 1,
          CombatScore: Number(g.combat) || 0,
          MemberCount: members.length,
          PresidentRoleId: Number(pres.roleId) || 0,
          PresidentName: pres.name || "",
          Exp: Number(g.exp) || 0,
          Level: Number(g.level) || 1,
          GuildFlagColor: Number(g.flagColor) || 0,
          RepairExp: Number(g.repairExp) || 0,
          RepairTime: Number(g.repairTime) || 0,
          SpiritPoolExp: Number(g.spiritPoolExp) || 0,
          GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
          GuildSect: Number(g.sectId || g.sect) || 0,
          GuildBannerColor: Number(g.bannerColor) || 0,
          WeChatInfo: g.wechatInfo || ""
        };
      });
      return [{ name: "SCGetGuildRepaireRankListResp", obj: { Infos: rows.slice(0, 50) } }];
    },

    CSGuildRepairAddExpReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{ name: "SCGuildRepairAddExpResp", obj: { ReduceItemCount: 0, AddExp: 0, GuildInfo: {}, Items: [], RepairProgress: 0, FeiShengTime: 0 } }];
      }
      ensureShield(g);
      const cost = C.constVal("donate_resource_item", [3, 500]) || [3, 500];
      const costItem = Number(cost[0]) || 3;
      const costCount = Math.max(1, Number(cost[1]) || 500);
      const reward = C.constVal("donate_reward", [30, 100]) || [30, 100];
      const rewardItem = Number(reward[0]) || 30;
      const rewardCount = Math.max(1, Number(reward[1]) || 100);
      let added = 0;
      let reduceCount = 0;
      const items = [];
      if (C.hasItems(s, costItem, costCount) && C.consumeItems(s, costItem, costCount)) {
        added = Math.max(1, rewardCount);
        reduceCount = costCount;
        g.repairExp = Math.max(0, (Number(g.repairExp) || 0) + added);
        g.repairTime = nowMs();
        g.donateCount = (Number(g.donateCount) || 0) + 1;
        if (rewardItem > 0) {
          // 发放捐赠奖励（如为真实道具则入包）
          if (api.addItem) api.addItem(s, rewardItem, rewardCount);
          items.push({ ItemId: rewardItem, ItemNum: rewardCount });
        }
        if (typeof api.guildLogPush === "function") api.guildLogPush(g, s, 2, (s.player && s.player.name) || "道友", String(added));
        const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
        if (changed.length && typeof api.taskChangedPush === "function") s._guildRepairTaskChanged = changed;
      }
      saveAll();
      const out = [{
        name: "SCGuildRepairAddExpResp",
        obj: {
          ReduceItemCount: reduceCount,
          AddExp: added,
          GuildInfo: api.guildBasicObj ? api.guildBasicObj(s) : {},
          Items: items,
          RepairProgress: repairProgressOf(g),
          FeiShengTime: Number(g.feiShengTime) || 0
        }
      }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      if (Array.isArray(s._guildRepairTaskChanged) && s._guildRepairTaskChanged.length && api.taskChangedPush) {
        const push = api.taskChangedPush(s, s._guildRepairTaskChanged);
        if (push) out.push(push);
      }
      delete s._guildRepairTaskChanged;
      return out;
    },

    CSGuildDonateReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGuildDonateResp", obj: {} }];
      ensureShield(g);
      const cost = C.constVal("donate_resource_item", [3, 500]) || [3, 500];
      const costItem = Number(cost[0]) || 3;
      const costCount = Math.max(1, Number(cost[1]) || 500);
      const reward = C.constVal("donate_reward", [30, 100]) || [30, 100];
      const rewardItem = Number(reward[0]) || 30;
      const rewardCount = Math.max(1, Number(reward[1]) || 100);
      const items = [];
      if (C.hasItems(s, costItem, costCount) && C.consumeItems(s, costItem, costCount)) {
        const added = Math.max(1, rewardCount);
        g.repairExp = Math.max(0, (Number(g.repairExp) || 0) + added);
        g.repairTime = nowMs();
        g.donateCount = (Number(g.donateCount) || 0) + 1;
        if (api.addItem) api.addItem(s, rewardItem, rewardCount);
        items.push({ ItemId: rewardItem, ItemNum: rewardCount });
        if (typeof api.guildLogPush === "function") api.guildLogPush(g, s, 2, (s.player && s.player.name) || "道友", String(added));
        const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
        if (changed.length && typeof api.taskChangedPush === "function") s._guildDonateTaskChanged = changed;
      }
      saveAll();
      const out = [{ name: "SCGuildDonateResp", obj: {} }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      if (Array.isArray(s._guildDonateTaskChanged) && s._guildDonateTaskChanged.length && api.taskChangedPush) {
        const push = api.taskChangedPush(s, s._guildDonateTaskChanged);
        if (push) out.push(push);
      }
      delete s._guildDonateTaskChanged;
      return out;
    },

    CSUpdateGuildShieldLv: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCUpdateGuildShieldLv", obj: { SCError: { ErrCode: 1, ErrMessage: "not in guild", DebugMessage: "" } } }];
      const info = ensureShield(g);
      const next = info.rows.find(function (r) { return Number(r.lv) === Number(info.sh.lv) + 1; });
      if (!next) {
        return [{ name: "SCUpdateGuildShieldLv", obj: { SCError: { ErrCode: 1, ErrMessage: "max shield level", DebugMessage: "" } } }];
      }
      const tasks = Array.isArray(info.row.lvup_task) ? info.row.lvup_task.map(Number).filter(function (n) { return n > 0; }) : [];
      const tasksOk = tasks.length === 0 || tasks.every(function (tid) { return info.sh.taskRewarded.indexOf(tid) >= 0; });
      const expOk = Number(g.repairExp) >= Number(next.lv) * 1000;
      if (!tasksOk && !expOk) {
        return [{ name: "SCUpdateGuildShieldLv", obj: { SCError: { ErrCode: 2, ErrMessage: "shield upgrade tasks or repair exp not enough", DebugMessage: "" } } }];
      }
      info.sh.lv = Number(next.lv) || info.sh.lv + 1;
      info.sh.hp = Number(next.shield_hp) || info.sh.hp;
      info.sh.maxHp = Number(next.shield_hp) || info.sh.maxHp;
      info.sh.lastUpdateMs = nowMs();
      g.shieldLv = info.sh.lv;
      g.shieldHp = info.sh.hp;
      saveAll();
      return [{ name: "SCUpdateGuildShieldLv", obj: { SCError: { ErrCode: 0, ErrMessage: "", DebugMessage: "" } } }];
    },

    CSGuildTechMarkReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const nodeId = Number(body && body.TechNodeId) || 0;
      const nodeType = Number(body && body.TechNodeType) || 0;
      if (g) {
        if (!g.tech || typeof g.tech !== "object") g.tech = { nodes: {}, freeDonateAt: 0, freeUsed: 0, payUsed: 0, day: "" };
        g.tech.markNodeId = nodeId;
        g.tech.markNodeType = nodeType;
        saveAll();
      }
      return [{ name: "SCGuildTechMarkResp", obj: { TechNodeId: nodeId, TechNodeType: nodeType } }];
    },

    CSGuildFeiSheng: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGMForceGuildFeiShengResp", obj: {} }];
      ensureShield(g);
      const progress = repairProgressOf(g);
      if (progress >= 100 && !g.feiSheng) {
        g.feiSheng = true;
        g.feiShengTime = nowMs();
        saveAll();
      }
      return [
        { name: "SCGMForceGuildFeiShengResp", obj: {} },
        {
          name: "SCGetGuildRepairRankInfoResp",
          obj: {
            GuildInfo: api.guildBasicObj ? api.guildBasicObj(s) : {},
            RepairProgress: repairProgressOf(g),
            FeiShengTime: Number(g.feiShengTime) || 0
          }
        }
      ];
    }
  };

  function posOfGuild(gid, s) {
    const id = Number(gid) || 0;
    const g = id > 0 && typeof api.guildById === "function" ? api.guildById(id) : null;
    if (g) {
      if (g.hall && (Number(g.hall.posX) > 0 || Number(g.hall.posY) > 0)) {
        return { X: Number(g.hall.posX) || 0, Y: Number(g.hall.posY) || 0, Vwid: 1 };
      }
      const members = Array.isArray(g.members) ? g.members : [];
      const pres = members.find(function (m) { return Number(m.position) === 1; }) || members[0];
      if (pres) {
        const st = memberState(pres.roleId, s);
        if (st && st.slg && (Number(st.slg.x) > 0 || Number(st.slg.y) > 0)) {
          return { X: Number(st.slg.x) || 0, Y: Number(st.slg.y) || 0, Vwid: Number(st.slg.worldId) || 1 };
        }
      }
    }
    return { X: 400 + (id % 100), Y: 400 + (id % 70), Vwid: 1 };
  }

  const responseNames = {
    CSQueryGvGDuelPersonalInfoReq: "SCQueryGvGDuelPersonalInfoResp",
    CSGetGvGDuelChestRewardReq: "SCGetGvGDuelChestRewardResp",
    CSGetGvGDuelAllianceChestRewardReq: "SCGetGvGDuelAllianceChestRewardResp",
    CSQueryGvGDuelGuildInfoReq: "SCQueryGvGDuelGuildInfoResp",
    CSQueryGvGDuelDailyResultReq: "SCQueryGvGDuelDailyResultResp",
    CSQueryGvGDuelWeeklyRankListReq: "SCQueryGvGDuelWeeklyRankListResp",
    CSQueryEnemyGuildPositionReq: "SCQueryEnemyGuildPositionResp",
    CSDelegationGuildInfoReq: "SCDelegationGuildInfoResp",
    CSAssistDelegationReq: "SCAssistDelegationResp",
    CSRobDelegationReq: "SCRobDelegationResp",
    CSSearchRandomDelegationPosReq: "SCSearchRandomDelegationPosResp",
    CSGenGuideDelegationReq: "SCGenGuideDelegationResp",
    CSGetDelegationPosReq: "SCGetDelegationPosResp",
    CSAddDelegationLogEmojiReq: "SCAddDelegationLogEmojiResp",
    CSOpenGvgTreasure: "SCOpenGvgTreasure",
    CSPutOnGvgTreasure: "SCPutOnGvgTreasure",
    CSTakeOffGvgTreasure: "SCTakeOffGvgTreasure",
    CSSellGvgTreasure: "SCSellGvgTreasure",
    CSLockGvgTreasure: "SCLockGvgTreasure",
    CSGetGuildRepairRankInfoReq: "SCGetGuildRepairRankInfoResp",
    CSGetGuildRepairRankListReq: "SCGetGuildRepaireRankListResp",
    CSGuildRepairAddExpReq: "SCGuildRepairAddExpResp",
    CSGuildDonateReq: "SCGuildDonateResp",
    CSUpdateGuildShieldLv: "SCUpdateGuildShieldLv",
    CSGuildTechMarkReq: "SCGuildTechMarkResp",
    CSGuildFeiSheng: "SCGMForceGuildFeiShengResp"
  };

  return { handlers: handlers, responseNames: responseNames };
}

module.exports = createGuildDuelDelegation;
