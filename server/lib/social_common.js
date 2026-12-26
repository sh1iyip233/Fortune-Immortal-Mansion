"use strict";
/*
 * Shared helpers for the 交易 / 社交扩展 subsystem handler modules.
 * Cross-account records live in data/world_state.json; per-role bookkeeping
 * stays inside the role save so reloads keep working unchanged.
 */

const progressTrack = require("./progress_track");

function createSocialCommon(api) {
  const config = api.config || require("./config");
  const store = api.store;
  const world = api.world || require("./world_state");
  const proto = api.proto || require("./proto");

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : (fallback || 0);
  }

  function nowMs() { return Date.now(); }
  function nowSec() { return Math.floor(Date.now() / 1000); }

  function table(name) {
    try {
      const rows = api.config && typeof config.rawTable === "function" ? config.rawTable(name) : config.table(name);
      if (Array.isArray(rows)) return rows;
      if (rows && typeof rows === "object") return Object.keys(rows).map(function (k) { return rows[k]; });
      return [];
    } catch (e) {
      return [];
    }
  }

  function rowByField(name, field, value) {
    const target = String(value);
    return table(name).find(function (r) {
      return r && String(r[field] !== undefined ? r[field] : "") === target;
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
        return { ItemId: num(it.ItemId !== undefined ? it.ItemId : it.id), ItemNum: num(it.ItemNum !== undefined ? it.ItemNum : it.count) };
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

  function addItemRaw(s, itemId, count) {
    if (!(num(itemId) > 0) || !(num(count) > 0)) return;
    if (typeof api.addItem === "function") {
      api.addItem(s, num(itemId), num(count));
    } else {
      if (!s.items || typeof s.items !== "object") s.items = {};
      const key = String(itemId);
      s.items[key] = num(s.items[key]) + num(count);
    }
  }

  function grantItems(s, list) {
    const items = pairsToItems(list);
    const granted = [];
    items.forEach(function (it) {
      addItemRaw(s, it.ItemId, it.ItemNum);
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

  function roleIdOf(s) {
    return num(s && s.player && s.player.roleId);
  }

  function serverIdOf(s) {
    return num(s && s.player && s.player.serverId, 1) || 1;
  }

  function roleSimpleOfState(st, online) {
    if (st && typeof api.roleSimpleStruct === "function") return api.roleSimpleStruct(st, !!online);
    const p = (st && st.player) || {};
    return {
      RoleId: num(p.roleId),
      Name: p.name || "道友",
      Icon: "",
      CombatScore: Math.max(1, num(api.playerCombatScore ? api.playerCombatScore(st) : 1)),
      ProfessionId: num(p.professionId, 1) || 1,
      GuildId: st && st.guild ? num(st.guild.id) : 0,
      GuildName: st && st.guild ? (st.guild.name || "") : "",
      GuildSimpleName: st && st.guild ? (st.guild.simpleName || String(st.guild.name || "").slice(0, 2)) : "",
      GuildPos: 0,
      Realm: num(p.realm, 1) || 1,
      SkinList: [],
      Sex: num(p.sex, 1),
      JuLingZhenLevel: (st && st.radar && st.radar.level) || 1,
      ServerId: serverIdOf(st),
      OrgServerId: serverIdOf(st),
      LikeCount: num(st && st.social && st.social.likeCount),
      Age: 18,
      LastLoginTimeSec: Math.floor(num(st && st.lastLogin) / 1000),
      IsOnline: !!online,
      CoupleRoleId: num(st && st.couple && st.couple.partnerRoleId)
    };
  }

  function placeholderSimple(roleId, name, serverId) {
    const sid = num(serverId, 1) || 1;
    return {
      RoleId: num(roleId),
      Name: name || ("道友" + num(roleId)),
      Icon: "",
      CombatScore: 1,
      ProfessionId: 1,
      GuildId: 0,
      GuildName: "",
      GuildSimpleName: "",
      GuildPos: 0,
      Realm: 1,
      SkinList: [],
      Sex: 1,
      JulingZhenLevel: 1,
      ServerId: sid,
      OrgServerId: sid,
      LikeCount: 0,
      Age: 18,
      LastLoginTimeSec: 0,
      IsOnline: false,
      CoupleRoleId: 0
    };
  }

  function allRoleEntries() {
    if (typeof api.realRoleEntries === "function") {
      const out = api.realRoleEntries();
      if (Array.isArray(out) && out.length) return out;
    }
    const list = [];
    const seen = new Set();
    (store.listSaveKeys ? store.listSaveKeys() : []).forEach(function (key) {
      const st = store.peekSave ? store.peekSave(key) : null;
      if (!st || !st.player) return;
      const rid = num(st.player.roleId);
      if (!rid || seen.has(rid)) return;
      seen.add(rid);
      list.push({
        key: key,
        state: st,
        roleId: rid,
        name: st.player.name || ("道友" + rid),
        serverId: num(st.player.serverId, 1) || 1
      });
    });
    return list;
  }

  function findRoleEntry(roleId) {
    const rid = num(roleId);
    if (!rid) return null;
    return allRoleEntries().find(function (e) { return num(e.roleId) === rid; }) || null;
  }

  function findRoleState(roleId) {
    const entry = findRoleEntry(roleId);
    return entry ? entry.state : null;
  }

  function findSaveKeyByRoleId(roleId) {
    const entry = findRoleEntry(roleId);
    if (entry && entry.key) return entry.key;
    const rid = num(roleId);
    if (!rid) return null;
    const keys = store.listSaveKeys ? store.listSaveKeys() : [];
    for (let i = 0; i < keys.length; i++) {
      const st = store.peekSave(keys[i]);
      if (st && st.player && num(st.player.roleId) === rid) return keys[i];
    }
    return null;
  }

  // Mutate another role's save. Prefers the server-provided helper so nested
  // save contexts behave the same way as the rest of the codebase.
  function mutateRole(roleId, mutator) {
    const rid = num(roleId);
    if (!rid) return false;
    if (typeof api.applyToOtherPlayer === "function") {
      return !!api.applyToOtherPlayer(rid, mutator);
    }
    const key = findSaveKeyByRoleId(rid);
    if (!key) return false;
    if (typeof api.withOtherState === "function") {
      return !!api.withOtherState(rid, mutator);
    }
    if (typeof store.runWithSave !== "function") return false;
    return !!store.runWithSave(key, function () {
      const st = store.get();
      if (!st) return false;
      mutator(st);
      store.save();
      return true;
    });
  }

  function worldData() {
    return world.data();
  }

  function save(s) {
    try { if (s !== false && typeof store.save === "function") store.save(); } catch (e) {}
  }

  function saveWorld() {
    try {
      if (world && typeof world.save === "function") world.save();
      else if (world && typeof world.saveNow === "function") world.saveNow();
    } catch (e) {}
  }

  function todayKey(ts) {
    const d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function build(name, obj) {
    return { name: name, obj: obj || {} };
  }

  function roleState(s, key) {
    if (!s[key] || typeof s[key] !== "object") s[key] = {};
    return s[key];
  }

  return {
    api: api,
    config: config,
    store: store,
    world: world,
    proto: proto,
    num: num,
    nowMs: nowMs,
    nowSec: nowSec,
    table: table,
    rowByField: rowByField,
    pairsToItems: pairsToItems,
    addItemRaw: addItemRaw,
    grantItems: grantItems,
    itemCount: itemCount,
    consumeItem: consumeItem,
    pushItems: pushItems,
    roleIdOf: roleIdOf,
    serverIdOf: serverIdOf,
    roleSimpleOfState: roleSimpleOfState,
    placeholderSimple: placeholderSimple,
    allRoleEntries: allRoleEntries,
    findRoleEntry: findRoleEntry,
    findRoleState: findRoleState,
    findSaveKeyByRoleId: findSaveKeyByRoleId,
    mutateRole: mutateRole,
    worldData: worldData,
    save: save,
    saveWorld: saveWorld,
    todayKey: todayKey,
    build: build,
    roleState: roleState
  };
}

module.exports = createSocialCommon;
