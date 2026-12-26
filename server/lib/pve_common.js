"use strict";
/*
 * Shared helpers for the PVE / exploration / cross-server war handler modules.
 * All persistent state lives under s.pve.<system> inside the role save so the
 * existing save/reload pipeline keeps working without extra files.
 */

const progressTrack = require("./progress_track");

function createCommon(api) {
  const config = api.config || require("./config");
  const store = api.store;

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : (fallback || 0);
  }

  function now() { return Date.now(); }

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
    return table(name).find(function (r) { return num(r && (r.id !== undefined ? r.id : r.key)) === num(id); }) || null;
  }

  function firstRow(name) {
    const rows = table(name);
    return rows.length ? rows[0] : null;
  }

  function pairsToItems(list) {
    if (!Array.isArray(list)) return [];
    if (list.length && Array.isArray(list[0])) {
      return list.map(function (p) { return { ItemId: num(p[0]), ItemNum: num(p[1]) }; })
        .filter(function (x) { return x.ItemId > 0 && x.ItemNum > 0; });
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

  function grantItems(s, items) {
    const list = pairsToItems(items);
    const granted = [];
    list.forEach(function (it) {
      if (typeof api.addItem === "function") api.addItem(s, it.ItemId, it.ItemNum);
      else s.items[String(it.ItemId)] = num(s.items[String(it.ItemId)]) + it.ItemNum;
      granted.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
    });
    return granted;
  }

  function pushItems(s, out) {
    if (out && typeof api.itemListPush === "function") out.push(api.itemListPush(s));
  }

  function hasItem(s, itemId, count) {
    return num(s.items && s.items[String(itemId)]) >= num(count);
  }

  function consumeItem(s, itemId, count) {
    const id = num(itemId);
    const n = num(count);
    if (!(id > 0) || !(n > 0)) return false;
    const have = num(s.items && s.items[String(id)]);
    if (have < n) return false;
    const left = have - n;
    if (left > 0) s.items[String(id)] = left; else delete s.items[String(id)];
    progressTrack.trackItemSpent(s, id, n);
    return true;
  }

  function ensurePve(s) {
    if (!s.pve || typeof s.pve !== "object") s.pve = {};
    return s.pve;
  }

  function stateFor(s, key, init) {
    const pve = ensurePve(s);
    if (!pve[key] || typeof pve[key] !== "object") pve[key] = init ? init() : {};
    return pve[key];
  }

  function roleSimple(s, extra) {
    const p = (s && s.player) || {};
    const guild = s && s.guild;
    const combat = Math.max(1, Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(s) : 1));
    return Object.assign({
      RoleId: num(p.roleId),
      Name: p.name || "道友",
      Icon: "",
      CombatScore: combat,
      ProfessionId: num(p.professionId),
      GuildId: guild ? num(guild.id) : 0,
      GuildName: guild ? (guild.name || "") : "",
      GuildPos: 0,
      Realm: num(p.realm, 1),
      SkinList: [],
      Sex: num(p.sex),
      JuLingZhenLevel: typeof api.buildingLevel === "function" ? num(api.buildingLevel(s, 1001), 1) : 1,
      ServerId: num(p.serverId, 1),
      GuildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
      OrgServerId: num(p.serverId, 1),
      LastLoginTimeSec: Math.floor(num(s.lastLogin || now()) / 1000),
      Age: num(p.age, 18),
      Score: num(p.score, 0),
      Rank: num(p.rank, 0)
    }, extra || {});
  }

  function playerSimple(s, extra) {
    const p = (s && s.player) || {};
    const climb = s && s.pve && s.pve.climbing;
    const combat = Math.max(1, Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(s) : 1));
    return Object.assign({
      RoleID: num(p.roleId),
      Name: p.name || "道友",
      Icon: "",
      CombatScore: combat,
      ClimbingLevel: climb && num(climb.level) > 0 ? num(climb.level) : 10001,
      Realm: num(p.realm, 1),
      ProfessionId: num(p.professionId),
      GVEScore: s && s.pve && s.pve.gveBoss ? num(s.pve.gveBoss.totalDamage) : 0,
      VipLevel: 0,
      SkinList: [],
      Sex: num(p.sex),
      JuLingZhenLevel: typeof api.buildingLevel === "function" ? num(api.buildingLevel(s, 1001), 1) : 1,
      FairyCurrentSkin: {},
      PbRoleLookStruct: {}
    }, extra || {});
  }

  function guildSimple(s, extra) {
    const guild = s && s.guild;
    return Object.assign({
      GuildId: guild ? num(guild.id) : 0,
      GuildName: guild ? (guild.name || "") : "",
      GuildFlagId: guild ? num(guild.flagId || guild.flag) : 0,
      GuildFlagColor: guild ? num(guild.flagColor) : 0,
      GuildRegionColor: guild ? num(guild.regionColor) : 0,
      ServerId: s && s.player ? num(s.player.serverId, 1) : 1,
      OrgServerId: s && s.player ? num(s.player.serverId, 1) : 1,
      GuildSimpleName: guild ? (guild.simpleName || guild.name || "") : "",
      GuildLevel: guild ? num(guild.level, 1) : 1,
      GuildSect: guild ? num(guild.sect) : 0,
      GuildBannerColor: guild ? num(guild.bannerColor) : 0
    }, extra || {});
  }

  function allStates(limit) {
    const out = [];
    const seen = new Set();
    function pushState(st) {
      if (!st || !st.player) return;
      const rid = num(st.player.roleId);
      if (!rid || seen.has(rid)) return;
      seen.add(rid);
      out.push(st);
    }
    const cur = store && typeof store.get === "function" ? store.get() : null;
    if (cur) pushState(cur);
    try {
      const keys = store && typeof store.listSaveKeys === "function" ? store.listSaveKeys() : [];
      for (let i = 0; i < keys.length && out.length < (limit || 30); i++) {
        let key = keys[i];
        if (typeof key !== "string") key = (key && key.key) || "";
        if (!key) continue;
        const st = store.peekSave ? store.peekSave(key) : null;
        if (st) pushState(st);
      }
    } catch (e) {}
    return out;
  }

  function rankedStates(scoreFn, limit) {
    const list = allStates(limit || 30).map(function (st) {
      return { state: st, score: Math.max(0, Math.round(scoreFn(st))) };
    });
    list.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return num(b.state.player.roleId) - num(a.state.player.roleId);
    });
    return list;
  }

  function dayKey(ts) {
    const d = new Date(ts || now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function pushTasks(s, out) {
    if (typeof api.evaluateTasks !== "function" || typeof api.taskChangedPush !== "function") return;
    const changed = api.evaluateTasks(s);
    const p = api.taskChangedPush(s, changed);
    if (p) out.push(p);
  }

  function formationObj(s, type) {
    const list = Array.isArray(s.fairies) ? s.fairies : [];
    const all = typeof api.fairyListObj === "function" ? api.fairyListObj(s) : [];
    const positions = {};
    list.slice(0, 5).forEach(function (f, i) {
      const found = all.find(function (x) { return num(x.CfgId) === num(f.cfgId); });
      positions[i + 1] = found || {};
    });
    return {
      BattleFormationType: num(type, 1) || 1,
      Positions: positions,
      SlgCombatPowerWithSoldiers: Math.round(typeof api.playerCombatScore === "function" ? api.playerCombatScore(s) : 1),
      MaxSoldiers: { 1: 1000 },
      ArmyStatus: 0,
      BestSoldiers: { 1: 1000 },
      Artifacts: {},
      FaBaoSkinId: 0,
      AutoBarrenZoneWar: false
    };
  }

  function save(s) {
    if (store && typeof store.save === "function") store.save();
  }

  return {
    api: api,
    config: config,
    store: store,
    num: num,
    now: now,
    table: table,
    rowById: rowById,
    firstRow: firstRow,
    pairsToItems: pairsToItems,
    grantItems: grantItems,
    pushItems: pushItems,
    hasItem: hasItem,
    consumeItem: consumeItem,
    ensurePve: ensurePve,
    stateFor: stateFor,
    roleSimple: roleSimple,
    playerSimple: playerSimple,
    guildSimple: guildSimple,
    allStates: allStates,
    rankedStates: rankedStates,
    dayKey: dayKey,
    pushTasks: pushTasks,
    formationObj: formationObj,
    save: save
  };
}

module.exports = createCommon;
