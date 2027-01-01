"use strict";
/*
 * Shared helpers for the cross-server / arena / season handler modules.
 *
 * Cross-account state (registrations, wagers, transfer rosters, S2 resource
 * occupation, final-season pre-act scores, throne boss and battlefield
 * matching) lives in data/world_state.json so local multi-account setups can
 * interact the same way separate servers would.  Per-role bookkeeping stays
 * inside the role save under s.cross.* so reloads keep working unchanged.
 */

const progressTrack = require("./progress_track");

function createCrossCommon(api) {
  const config = api.config || require("./config");
  const store = api.store;
  const world = api.world || require("./world_state");

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : (fallback || 0);
  }

  function nowMs() { return Date.now(); }
  function nowSec() { return Math.floor(Date.now() / 1000); }

  function table(name) {
    try {
      const rows = config.rawTable(name);
      if (Array.isArray(rows)) return rows;
      if (rows && typeof rows === "object") return Object.keys(rows).map(function (k) { return rows[k]; });
      return [];
    } catch (e) {
      return [];
    }
  }

  function rowById(name, id) {
    const target = num(id);
    return table(name).find(function (r) {
      return num(r && (r.id !== undefined ? r.id : r.key)) === target;
    }) || null;
  }

  function pairsToItems(list) {
    if (!Array.isArray(list)) return [];
    if (list.length && Array.isArray(list[0])) {
      return list.map(function (p) {
        return { ItemId: num(p[0]), ItemNum: num(p[1]) };
      }).filter(function (x) { return x.ItemId > 0 && x.ItemNum > 0; });
    }
    if (list.length && list[0] && typeof list[0] === "object") {
      return list.map(function (it) {
        return { ItemId: num(it.ItemId), ItemNum: num(it.ItemNum !== undefined ? it.ItemNum : it.Count) };
      }).filter(function (x) { return x.ItemId > 0 && x.ItemNum > 0; });
    }
    const out = [];
    for (let i = 0; i + 1 < list.length; i += 2) {
      const id = num(list[i]);
      const n = num(list[i + 1]);
      if (id > 0 && n > 0) out.push({ ItemId: id, ItemNum: n });
    }
    return out;
  }

  function grantItems(s, list) {
    const items = pairsToItems(list);
    const granted = [];
    items.forEach(function (it) {
      if (typeof api.addItem === "function") api.addItem(s, it.ItemId, it.ItemNum);
      else {
        if (!s.items) s.items = {};
        s.items[String(it.ItemId)] = num(s.items[String(it.ItemId)]) + it.ItemNum;
      }
      granted.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
    });
    return granted;
  }

  function itemCount(s, itemId) {
    return num(s && s.items && s.items[String(itemId)]);
  }

  function consumeItem(s, itemId, count) {
    const id = num(itemId);
    const need = num(count);
    if (!(id > 0) || !(need > 0)) return false;
    const have = itemCount(s, id);
    if (have < need) return false;
    if (typeof api.consumeItems === "function" && api.consumeItems(s, id, need)) return true;
    const left = have - need;
    if (left > 0) s.items[String(id)] = left; else delete s.items[String(id)];
    progressTrack.trackItemSpent(s, id, need);
    return true;
  }

  function pushItems(s, out) {
    if (out && typeof api.itemListPush === "function") {
      try { out.push(api.itemListPush(s)); } catch (e) {}
    }
  }

  function ensureCross(s, key, init) {
    if (!s.cross || typeof s.cross !== "object") s.cross = {};
    if (!s.cross[key] || typeof s.cross[key] !== "object") s.cross[key] = init ? init() : {};
    return s.cross[key];
  }

  function roleIdOf(s) {
    return num(s && s.player && s.player.roleId);
  }

  function serverIdOf(s) {
    return num(s && s.player && s.player.serverId, 1) || 1;
  }

  function roleSimpleOfState(st, online) {
    if (st && typeof api.roleSimpleStruct === "function") return api.roleSimpleStruct(st, !!online);
    const p = (st && st.player) || {};
    return roleSimple(st, p.roleId, p.name, p.serverId, num(st && st.combat, 1));
  }

  function roleSimple(s) {
    const p = (s && s.player) || {};
    return roleSimpleFrom({
      roleId: num(p.roleId),
      name: p.name || "道友",
      serverId: num(p.serverId, 1) || 1,
      combat: Math.max(1, num(api.playerCombatScore ? api.playerCombatScore(s) : 1)),
      guildId: s && s.guild ? num(s.guild.id) : 0,
      guildName: s && s.guild ? (s.guild.name || "") : "",
      guildSimpleName: s && s.guild ? (s.guild.simpleName || String(s.guild.name || "").slice(0, 2)) : "",
      professionId: num(p.professionId, 1) || 1,
      realm: num(p.realm, 1) || 1,
      sex: (Number(p.sex) === 0 || Number(p.sex) === 1) ? Number(p.sex) : 1,
      juLingZhenLevel: (s && s.radar && s.radar.level) || 1,
      likeCount: num(s && s.social && s.social.likeCount),
      lastLoginSec: Math.floor(num(s && s.lastLogin ? s.lastLogin : nowMs()) / 1000),
      isOnline: true
    });
  }

  function roleSimpleFrom(info) {
    const d = info || {};
    const p = d.player || {};
    const roleId = num(d.roleId !== undefined ? d.roleId : p.roleId);
    const base = {
      RoleId: roleId,
      Name: d.name || p.name || "道友",
      Icon: "",
      CombatScore: Math.max(1, num(d.combat !== undefined ? d.combat : d.combatScore, 1)),
      ProfessionId: num(d.professionId || p.professionId, 1) || 1,
      GuildId: num(d.guildId, 0),
      GuildName: d.guildName || "",
      GuildSimpleName: d.guildSimpleName || "",
      GuildPos: 0,
      Realm: num(d.realm || p.realm, 1) || 1,
      SkinList: [],
      Sex: num(d.sex, 1),
      JuLingZhenLevel: num(d.juLingZhenLevel, 1) || 1,
      ServerId: num(d.serverId || p.serverId, 1) || 1,
      OrgServerId: num(d.serverId || p.serverId, 1) || 1,
      LikeCount: num(d.likeCount, 0),
      Age: 18,
      LastLoginTimeSec: num(d.lastLoginSec, 0),
      IsOnline: !!d.isOnline,
      CoupleRoleId: num(d.coupleRoleId, 0)
    };
    return base;
  }

  function placeholderSimple(roleId, name, extra) {
    return Object.assign(roleSimpleFrom({
      roleId: roleId, name: name, combat: 1, serverId: 1
    }), extra || {});
  }

  function realRoles() {
    if (typeof api.realRoleEntries === "function") return api.realRoleEntries();
    return [];
  }

  function realRoleEntry(roleId) {
    const rid = num(roleId);
    if (!rid) return null;
    if (typeof api.realRoleById === "function") return api.realRoleById(rid);
    return realRoles().find(function (r) { return num(r.roleId) === rid; }) || null;
  }

  function realRoleSimple(roleId) {
    const entry = realRoleEntry(roleId);
    if (!entry) return placeholderSimple(roleId, "道友" + num(roleId), { ServerId: num(roleId) % 2 + 1, OrgServerId: num(roleId) % 2 + 1 });
    return roleSimpleOfState(entry.state, false);
  }

  function allRoleEntries() {
    return realRoles();
  }

  function serverTotals() {
    if (typeof api.serverTotals === "function") return api.serverTotals();
    const out = { roles: realRoles(), guilds: [], byServer: {} };
    [1, 2].forEach(function (sid) {
      const list = out.roles.filter(function (r) { return num(r.serverId, 1) === sid; }).sort(function (a, b) { return b.combat - a.combat; });
      const gList = (typeof api.allGuilds === "function" ? api.allGuilds() : []).filter(function (g) { return num(g.serverId, 1) === sid; }).sort(function (a, b) { return num(b.combat) - num(a.combat); });
      out.byServer[sid] = {
        serverId: sid,
        roles: list,
        guilds: gList,
        topRole: list[0] || null,
        topGuild: gList[0] || null,
        totalScore: list.reduce(function (a, r) { return a + num(r.combat); }, 0),
        championCount: list.length
      };
    });
    return out;
  }

  function guildSimple(g, serverId) {
    if (typeof api.guildEntrySimple === "function") return api.guildEntrySimple(g, serverId);
    if (!g) return null;
    return {
      GuildId: num(g.guildId),
      GuildName: g.name || "",
      GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
      GuildFlagId: num(g.flagId, 1) || 1,
      GuildFlagColor: num(g.flagColor),
      ServerId: num(g.serverId || serverId, 1) || 1,
      OrgServerId: num(g.serverId || serverId, 1) || 1,
      GuildLevel: num(g.level, 1) || 1,
      CombatScore: num(g.combat),
      Score: num(g.combat),
      Rank: num(g.rank)
    };
  }

  function save(s) {
    try { if (typeof store.save === "function") store.save(); } catch (e) {}
  }

  function saveWorld() {
    try {
      if (world && typeof world.saveNow === "function") world.saveNow();
      else if (world && typeof world.save === "function") world.save();
    } catch (e) {}
  }

  function presidentRoleSimple(sid) {
    const sidN = num(sid, 1) || 1;
    const totals = serverTotals();
    const info = totals.byServer[sidN] || {};
    if (info.topRole && info.topRole.state) return roleSimpleOfState(info.topRole.state, false);
    if (info.topGuild && typeof api.guildById === "function") {
      const g = api.guildById(info.topGuild.guildId);
      const presId = g && num(g.presidentRoleId);
      if (presId) return realRoleSimple(presId);
      if (g && Array.isArray(g.members)) {
        const m = g.members.find(function (x) { return num(x.position) === 1; });
        if (m) return realRoleSimple(m.roleId);
      }
    }
    return placeholderSimple(0, "暂无天尊", { CombatScore: 1, ServerId: sidN, OrgServerId: sidN });
  }

  function isPresident(s) {
    const rid = roleIdOf(s);
    if (!(rid > 0)) return false;
    const pres = presidentRoleSimple(serverIdOf(s));
    return num(pres && pres.RoleId) === rid;
  }

  function todayKey(ts) {
    if (typeof api.todayKey === "function") return api.todayKey(ts);
    const d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function seasonState() {
    if (typeof api.seasonState === "function") return api.seasonState();
    const w = world.data();
    if (!w.season) w.season = { seasonId: 2 };
    return w.season;
  }

  function buildResponse(name, obj, extra) {
    return Object.assign({ name: name, obj: obj || {} }, extra || {});
  }

  return {
    config: config,
    store: store,
    world: world,
    num: num, nowMs: nowMs, nowSec: nowSec,
    table: table, rowById: rowById,
    pairsToItems: pairsToItems, grantItems: grantItems,
    itemCount: itemCount, consumeItem: consumeItem, pushItems: pushItems,
    ensureCross: ensureCross,
    roleIdOf: roleIdOf, serverIdOf: serverIdOf,
    roleSimple: roleSimple, roleSimpleFrom: roleSimpleFrom,
    roleSimpleOfState: roleSimpleOfState, placeholderSimple: placeholderSimple,
    realRoles: realRoles, realRoleEntry: realRoleEntry, realRoleSimple: realRoleSimple,
    allRoleEntries: allRoleEntries, serverTotals: serverTotals,
    guildSimple: guildSimple,
    save: save, saveWorld: saveWorld, todayKey: todayKey, seasonState: seasonState,
    presidentRoleSimple: presidentRoleSimple, isPresident: isPresident,
    buildResponse: buildResponse
  };
}

module.exports = createCrossCommon;
