"use strict";
/*
 * Shared helpers for the 仙门 (guild) deep-gameplay subsystems.
 */

const HOUR_SEC = 3600;
const progressTrack = require("./progress_track");

function createGuildCommon(api) {
  const store = api.store;
  const config = api.config;

  function table(name) {
    try { return config.rawTable(name) || []; } catch (e) { return []; }
  }

  function constRow() {
    const rows = table("constant_tbconstant");
    return (Array.isArray(rows) ? rows[0] : rows) || {};
  }

  function constVal(key, fallback) {
    const row = constRow();
    const v = row[key];
    return v === undefined || v === null ? fallback : v;
  }

  // Server constants are snake_case, while the client exports them in
  // camelCase. Map both spellings so either export shape keeps working.
  const CONST_ALIASES = {
    guildFestItemContribution: "guild_fest_item_contribution",
    guildFestRedpocketLimit: "guild_fest_redpocket_limit",
    guildFestCommonGift: "guild_fest_common_gift",
    guildFestMaxTime: "guild_fest_max_time",
    guildFestMaxOpenTime: "guild_fest_max_open_time",
    guildFestHebiaoCost: "guild_fest_hebiao_cost",
    guildFestHebiaoLimit: "guild_fest_hebiao_limit",
    guildFestLiuyanLimit: "guild_fest_liuyan_limit",
    guildFestZhaoshuLimit: "guild_fest_zhaoshu_limit",
    guildFestCelebrateTime: "guild_fest_celebrate_time",
    guildFestDeclarationTime: "guild_fest_declaration_time",
    guildFestDonateTime: "guild_fest_donate_time",
    guildFestQingheTime: "guild_fest_qinghe_time",
    guildFestTaskTime: "guild_fest_task_time",
    guildFestChestTime: "guild_fest_chest_time",
    guildFestChestContinueTime: "guild_fest_chest_continue_time",
    guildFestReviewTime: "guild_fest_review_time",
    guildFestRewardReview: "guild_fest_reward_review"
  };

  function cval(camel, fallback) {
    const snake = CONST_ALIASES[camel] || camel;
    const v = constVal(snake, undefined);
    if (v !== undefined) return v;
    return constVal(camel, fallback);
  }

  function roleIdOf(s) {
    return Number(s && s.player && s.player.roleId) || 0;
  }

  function roleSimpleFromMember(g, m, viewerState) {
    const roleId = Number(m.roleId) || 0;
    const isSelf = viewerState && roleId === roleIdOf(viewerState);
    return {
      RoleId: roleId,
      Name: m.name || (isSelf ? viewerState.player.name : "道友"),
      Icon: "",
      CombatScore: Number(m.battleScore) || (isSelf ? api.playerCombatScore(viewerState) : 1),
      ProfessionId: Number(m.professionId) || 1,
      GuildId: Number(g.id) || 0,
      GuildName: g.name || "",
      GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
      GuildPos: Number(m.position) === 1 ? 10 : (Number(m.position) || 12),
      Realm: Number(m.realm) || 1,
      SkinList: [],
      Sex: Number(m.sex) === 0 ? 0 : 1,
      JulingZhenLevel: 1,
      ServerId: Number(m.serverId) || 1,
      OrgServerId: Number(m.serverId) || 1,
      LikeCount: 0,
      Age: 18,
      LastLoginTimeSec: 0,
      IsOnline: isSelf
    };
  }

  function memberSimple(g, roleId, viewerState) {
    const list = api.guildMembers ? api.guildMembers(g, viewerState) : (g.members || []);
    let m = list.find(function (x) { return Number(x.roleId) === Number(roleId); });
    if (!m) {
      m = { roleId: roleId, name: "道友", position: 12, professionId: 1, sex: 1, battleScore: 1 };
    }
    return roleSimpleFromMember(g, m, viewerState);
  }

  function ensureGuild(s) {
    if (!s.guild) return null;
    return api.guildState ? api.guildState(s) : s.guild;
  }

  function consumeItems(s, itemId, count) {
    const key = String(itemId);
    const have = Number(s.items[key]) || 0;
    if (!(count > 0) || have < count) return false;
    const left = have - count;
    if (left > 0) s.items[key] = left; else delete s.items[key];
    progressTrack.trackItemSpent(s, itemId, count);
    return true;
  }

  function hasItems(s, itemId, count) {
    return (Number(s.items[String(itemId)]) || 0) >= count;
  }

  function grantRewardId(s, rewardId) {
    const items = config.rewardItems ? config.rewardItems(rewardId) : [];
    const granted = [];
    items.forEach(function (it) {
      const iid = Number(it.ItemId);
      const num = Number(it.ItemNum);
      if (!(iid > 0) || !(num > 0)) return;
      if (api.addItem) api.addItem(s, iid, num);
      granted.push({ ItemId: iid, ItemNum: num });
    });
    return granted;
  }

  function pairsToItems(pairs) {
    if (!Array.isArray(pairs)) return [];
    const out = [];
    // 支持两种写法：扁平 [id,num,id,num] 与嵌套 [[id,num],...]
    if (pairs.length && Array.isArray(pairs[0])) {
      pairs.forEach(function (p) {
        const id = Number(p && p[0]);
        const n = Number(p && p[1]);
        if (id > 0 && n > 0) out.push({ ItemId: id, ItemNum: n });
      });
      return out;
    }
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const id = Number(pairs[i]);
      const n = Number(pairs[i + 1]);
      if (id > 0 && n > 0) out.push({ ItemId: id, ItemNum: n });
    }
    return out;
  }

  function weekStartSec(nowSec) {
    const d = new Date((Number(nowSec) || Math.floor(Date.now() / 1000)) * 1000);
    d.setUTCHours(0, 0, 0, 0);
    const dow = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - dow);
    return Math.floor(d.getTime() / 1000);
  }

  function dayKey(sec) {
    return new Date((Number(sec) || Math.floor(Date.now() / 1000)) * 1000).toISOString().slice(0, 10);
  }

  return {
    store: store,
    config: config,
    table: table,
    constRow: constRow,
    constVal: constVal,
    cval: cval,
    roleIdOf: roleIdOf,
    roleSimpleFromMember: roleSimpleFromMember,
    memberSimple: memberSimple,
    ensureGuild: ensureGuild,
    consumeItems: consumeItems,
    hasItems: hasItems,
    grantRewardId: grantRewardId,
    pairsToItems: pairsToItems,
    weekStartSec: weekStartSec,
    dayKey: dayKey,
    HOUR_SEC: HOUR_SEC
  };
}

module.exports = createGuildCommon;
