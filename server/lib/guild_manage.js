"use strict";
/*
 * 仙门管理：投票/弹劾、世界树捐献、改名/解散、门派与旗帜设置、
 * 职位自定义名称、自定义权限、定时公告、邀请与批量审核、分享/微信信息。
 */

function createGuildManage(api, C) {
  const store = api.store;

  function nowSec() { return Math.floor(Date.now() / 1000); }
  function persist() {
    if (typeof api.persistGuildRegistry === "function") api.persistGuildRegistry();
  }
  function saveAll() {
    persist();
    store.save();
  }
  function roleIdOf(s) { return C.roleIdOf(s); }
  function membersOf(g, s) {
    return typeof api.guildMembers === "function" ? api.guildMembers(g, s) : (g.members || []);
  }
  function meOf(g, s) {
    return membersOf(g, s).find(function (m) { return Number(m.roleId) === roleIdOf(s); }) || null;
  }
  function isLeader(g, s) {
    const me = meOf(g, s);
    if (!me) return false;
    return Number(me.position) === 1 || Number(g.presidentRoleId) === roleIdOf(s);
  }

  function ensureManage(g) {
    if (!g) return null;
    if (!Array.isArray(g.votings)) g.votings = [];
    if (!Number(g.nextVotingId)) g.nextVotingId = 1;
    if (!g.impeach || typeof g.impeach !== "object") g.impeach = { votes: {}, count: 0 };
    if (!g.impeach.votes || typeof g.impeach.votes !== "object") g.impeach.votes = {};
    if (!Array.isArray(g.scheduledNotices)) g.scheduledNotices = [];
    if (!Number(g.nextScheduleTag)) g.nextScheduleTag = 1;
    if (!g.customAuth || typeof g.customAuth !== "object") g.customAuth = {};
    if (!Array.isArray(g.positionCustomNames)) g.positionCustomNames = [];
    if (!g.invites || typeof g.invites !== "object") g.invites = {};
    return g;
  }

  // ======================= 世界树 =======================
  const WORLD_TREE_ITEM_ID = 990042;

  function worldTreeState() {
    if (!api.world || typeof api.world.data !== "function") return { serverTotalValue: 0, rank: {} };
    const wd = api.world.data();
    if (!wd.worldTree || typeof wd.worldTree !== "object") wd.worldTree = { serverTotalValue: 0, rank: {} };
    const wt = wd.worldTree;
    if (!Number.isFinite(Number(wt.serverTotalValue))) wt.serverTotalValue = 0;
    if (!wt.rank || typeof wt.rank !== "object") wt.rank = {};
    return wt;
  }

  function saveWorld() {
    if (api.world && typeof api.world.saveNow === "function") api.world.saveNow();
    else if (api.world && typeof api.world.save === "function") api.world.save();
  }

  function worldTreeActivityId() {
    const rows = C.table("activity_control_tbactivityopen");
    const row = rows.find(function (r) { return Number(r.act_type) === 88; });
    return row ? Number(row.activy_id) || 6100 : 6100;
  }

  function worldTreeLevel(totalValue) {
    const rows = C.table("act_world_root_tbactworldroot")
      .slice()
      .sort(function (a, b) { return Number(a.level) - Number(b.level); });
    let level = 0;
    let acc = 0;
    rows.forEach(function (r) {
      acc += Number(r.need_exp) || 0;
      if (Number(totalValue) >= acc) level = Number(r.level) || level;
    });
    return level;
  }

  function worldTreeRankObj(g, s, roleId) {
    if (roleId === roleIdOf(s) && g) return C.memberSimple(g, roleId, s);
    const wt = worldTreeState();
    const rec = wt.rank[String(roleId)] || {};
    return {
      RoleId: Number(roleId) || 0,
      Name: rec.name || "道友",
      GuildId: Number(rec.guildId) || 0,
      GuildName: rec.guildName || "",
      GuildSimpleName: String(rec.guildName || "").slice(0, 2),
      CombatScore: 1,
      ProfessionId: 1,
      Realm: 1, Sex: 1, ServerId: 1, IsOnline: false
    };
  }

  // ======================= 投票 =======================
  function votingObj(g, v, viewerRoleId) {
    const counts = {};
    const votedBy = v.votes || {};
    const voterMap = {};
    Object.keys(votedBy).forEach(function (rid) {
      (votedBy[rid] || []).forEach(function (opt) {
        counts[String(opt)] = (counts[String(opt)] || 0) + 1;
        voterMap[String(opt)] = (voterMap[String(opt)] || 0) + 1;
      });
    });
    // 兼容服务端保存的显式计票
    if (v.votingCount && typeof v.votingCount === "object") {
      Object.keys(v.votingCount).forEach(function (k) {
        counts[String(k)] = Number(v.votingCount[k]) || counts[String(k)] || 0;
      });
    }
    const myVoted = (votedBy[String(viewerRoleId)] || []).map(Number);
    return {
      VotingId: Number(v.votingId) || 0,
      Title: v.title || "",
      Options: v.options || {},
      EndTime: Number(v.endTime) || 0,
      Multi: Number(v.multi) || 0,
      VotingCount: counts,
      BeginTime: Number(v.beginTime) || 0,
      VotedPlayerCount: Object.keys(votedBy).length,
      RoleId: Number(v.createRoleId) || 0,
      RoleName: v.createRoleName || "",
      Voted: myVoted
    };
  }

  // ======================= 定时公告 =======================
  function noticeObj(n) {
    return {
      InnerNotice: n.innerNotice || "",
      PublishTimeSec: Number(n.publishTimeSec) || 0,
      OptRoleId: Number(n.optRoleId) || 0,
      ScheduleTag: Number(n.scheduleTag) || 0
    };
  }

  const handlers = {
    // ---------------- 投票 / 弹劾 ----------------
    CSCreateGuildVotingReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const title = String((body && body.Title) || "").trim();
      const optionsRaw = (body && body.Options) || {};
      const options = {};
      Object.keys(optionsRaw).forEach(function (k) {
        const key = Number(k);
        const val = String(optionsRaw[k] || "").trim();
        if (key > 0 && val) options[String(key)] = val.slice(0, 50);
      });
      const endTime = Number(body && body.EndTime) || 0;
      const multi = Number(body && body.Multi) || 0;
      if (!g || !title || Object.keys(options).length < 2 || endTime <= nowSec()) {
        return [{ name: "SCCreateGuildVotingResp", obj: { Info: {} } }];
      }
      ensureManage(g);
      const v = {
        votingId: Number(g.nextVotingId) || 1,
        title: title.slice(0, 60),
        options: options,
        endTime: endTime,
        multi: multi ? 1 : 0,
        votes: {},
        beginTime: nowSec(),
        createRoleId: roleIdOf(s),
        createRoleName: (s.player && s.player.name) || "道友"
      };
      g.nextVotingId = v.votingId + 1;
      g.votings.push(v);
      saveAll();
      return [{ name: "SCCreateGuildVotingResp", obj: { Info: votingObj(g, v, roleIdOf(s)) } }];
    },

    CSGuildVoteReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const votingId = Number(body && body.VotingId) || 0;
      const options = Array.isArray(body && body.Options) ? body.Options.map(Number).filter(function (n) { return n > 0; }) : [];
      if (!g) return [{ name: "SCGuildVoteResp", obj: { Info: {} } }];
      ensureManage(g);
      const v = g.votings.find(function (x) { return Number(x.votingId) === votingId; });
      if (!v) return [{ name: "SCGuildVoteResp", obj: { Info: {} } }];
      if (nowSec() > Number(v.endTime)) {
        return [{ name: "SCGuildVoteResp", obj: { Info: votingObj(g, v, roleIdOf(s)) } }];
      }
      let chosen = options.filter(function (n) { return Object.prototype.hasOwnProperty.call(v.options, String(n)); });
      if (!v.multi && chosen.length > 1) chosen = [chosen[0]];
      if (chosen.length) {
        v.votes[String(roleIdOf(s))] = chosen;
        saveAll();
      }
      return [{ name: "SCGuildVoteResp", obj: { Info: votingObj(g, v, roleIdOf(s)) } }];
    },

    CSQueryGuildVotingsInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildVotingsInfoResp", obj: { Votings: [] } }];
      ensureManage(g);
      return [{
        name: "SCQueryGuildVotingsInfoResp",
        obj: { Votings: g.votings.map(function (v) { return votingObj(g, v, roleIdOf(s)); }) }
      }];
    },

    CSDeleteGuildVotingReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const votingId = Number(body && body.VotingId) || 0;
      if (!g) return [{ name: "SCDeleteGuildVotingResp", obj: { Votings: [] } }];
      ensureManage(g);
      const v = g.votings.find(function (x) { return Number(x.votingId) === votingId; });
      if (v && (isLeader(g, s) || Number(v.createRoleId) === roleIdOf(s))) {
        g.votings = g.votings.filter(function (x) { return Number(x.votingId) !== votingId; });
        saveAll();
      }
      return [{
        name: "SCDeleteGuildVotingResp",
        obj: { Votings: g.votings.map(function (x) { return votingObj(g, x, roleIdOf(s)); }) }
      }];
    },

    CSGuildImpeachReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      if (!g) return [{ name: "SCGuildImpeachResp", obj: { Result: 1 } }];
      ensureManage(g);
      const members = membersOf(g, s);
      const me = meOf(g, s);
      const presidentId = Number(g.presidentRoleId) || 0;
      if (!me || roleId === presidentId) {
        return [{ name: "SCGuildImpeachResp", obj: { Result: 1 } }];
      }
      if (!g.impeach.votes[String(roleId)]) {
        g.impeach.votes[String(roleId)] = true;
        g.impeach.count = Object.keys(g.impeach.votes).length;
      }
      const threshold = Math.max(1, Math.floor(members.length / 2));
      if (Object.keys(g.impeach.votes).length >= threshold) {
        // 弹劾通过：把门主转交给第一位发起弹劾的非原门主成员
        const candidates = Object.keys(g.impeach.votes).map(Number).filter(function (rid) {
          return rid > 0 && rid !== presidentId;
        });
        const newPresidentId = candidates[0] || roleId;
        members.forEach(function (m) {
          const rid = Number(m.roleId);
          if (rid === newPresidentId) m.position = 1;
          else if (rid === presidentId) m.position = 5;
        });
        g.presidentRoleId = newPresidentId;
        g.impeach = { votes: {}, count: 0 };
      }
      saveAll();
      return [{ name: "SCGuildImpeachResp", obj: { Result: 0 } }];
    },

    // ---------------- 世界树 ----------------
    CSQueryCurrentWorldTreeInfoReq: function (ctx, body) {
      const wt = worldTreeState();
      return [{
        name: "SCQueryCurrentWorldTreeInfoResp",
        obj: {
          ActivityId: worldTreeActivityId(),
          ServerTotalValue: Number(wt.serverTotalValue) || 0,
          ServerLevel: worldTreeLevel(wt.serverTotalValue)
        }
      }];
    },

    CSWorldTreeDonateReq: function (ctx, body) {
      const s = store.get();
      const roleId = roleIdOf(s);
      let count = Math.floor(Number(body && body.Count) || 0);
      const itemId = Number(body && body.DonateItemId) || WORLD_TREE_ITEM_ID;
      if (count <= 0 || count > 99999) count = 0;
      if (itemId !== WORLD_TREE_ITEM_ID || !count || !C.hasItems(s, itemId, count)) {
        const wt0 = worldTreeState();
        return [{
          name: "SCWorldTreeDonateResp",
          obj: {
            ActivityId: worldTreeActivityId(),
            Count: 0,
            AddDonateExp: 0,
            SelfTotalDonate: 0,
            ServerTotalValue: Number(wt0.serverTotalValue) || 0,
            ServerLevel: worldTreeLevel(wt0.serverTotalValue)
          }
        }];
      }
      C.consumeItems(s, itemId, count);
      const wt = worldTreeState();
      wt.serverTotalValue = (Number(wt.serverTotalValue) || 0) + count;
      const key = String(roleId);
      if (!wt.rank[key]) wt.rank[key] = { total: 0, name: (s.player && s.player.name) || "道友", guildId: Number(s.guild && s.guild.id) || 0, guildName: s.guild ? s.guild.name : "" };
      wt.rank[key].total = (Number(wt.rank[key].total) || 0) + count;
      wt.rank[key].name = (s.player && s.player.name) || wt.rank[key].name;
      wt.rank[key].guildId = Number(s.guild && s.guild.id) || 0;
      wt.rank[key].guildName = s.guild ? s.guild.name : "";
      saveWorld();
      saveAll();
      const total = Number(wt.serverTotalValue) || 0;
      const out = [{
        name: "SCWorldTreeDonateResp",
        obj: {
          ActivityId: worldTreeActivityId(),
          Count: count,
          AddDonateExp: count,
          SelfTotalDonate: Number(wt.rank[key].total) || 0,
          ServerTotalValue: total,
          ServerLevel: worldTreeLevel(total)
        }
      }];
      if (api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSQueryWorldTreeDonateRankReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const wt = worldTreeState();
      const rows = Object.keys(wt.rank).map(function (rid) {
        return { roleId: Number(rid), total: Number(wt.rank[rid].total) || 0 };
      }).filter(function (r) { return r.total > 0; });
      rows.sort(function (a, b) { return b.total - a.total; });
      const list = rows.slice(0, 50).map(function (r, i) {
        const simple = worldTreeRankObj(g, s, r.roleId);
        simple.Score = r.total;
        simple.Rank = i + 1;
        return simple;
      });
      const selfIdx = rows.findIndex(function (r) { return r.roleId === roleIdOf(s); });
      let self = selfIdx >= 0 ? list[selfIdx] : null;
      if (!self) {
        self = g ? C.memberSimple(g, roleIdOf(s), s) : worldTreeRankObj(g, s, roleIdOf(s));
        self.Score = selfIdx >= 0 ? rows[selfIdx].total : 0;
        self.Rank = selfIdx >= 0 ? selfIdx + 1 : 0;
      }
      return [{
        name: "SCQueryWorldTreeDonateRankResp",
        obj: { SelfRole: self, RankList: list }
      }];
    },

    // ---------------- 改名 / 解散 / 门派 / 加入条件 ----------------
    CSChangeGuildNameReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const name = String((body && body.GuildName) || "").trim();
      const constRow = api.config.guildConstant ? api.config.guildConstant() : {};
      const wordLimit = Math.max(1, Number(constRow.name_word_limit) || 6);
      const cost = Number(constRow.change_name_cost) || 300;
      let ok = true;
      if (!g || !isLeader(g, s)) ok = false;
      if (!name || name.length < 2 || name.length > wordLimit || !/^[\u4e00-\u9fa5A-Za-z0-9]+$/.test(name)) ok = false;
      if (ok && typeof api.allGuilds === "function") {
        if (api.allGuilds().some(function (x) { return Number(x.id) !== Number(g.id) && String(x.name) === name; })) ok = false;
      }
      if (ok && cost > 0 && !C.hasItems(s, 2, cost)) ok = false;
      if (ok) {
        if (cost > 0) C.consumeItems(s, 2, cost);
        g.name = name;
        if (!g.simpleName || g.simpleName === g.name.slice(0, 2)) g.simpleName = name.slice(0, Math.max(1, Number(constRow.short_name_word_limit) || 2));
        if (typeof api.guildLogPush === "function") api.guildLogPush(g, s, 6, s.player.name, name);
        saveAll();
      }
      const out = [{
        name: "SCChangeGuildNameResp",
        obj: { GuildInfo: g && ok ? api.guildBasicObj(s) : (g ? api.guildBasicObj(s) : {}) }
      }];
      if (ok && cost > 0 && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildDisbandReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g || !isLeader(g, s)) {
        return [{ name: "SCGuildDisbandResp", obj: { Result: 1 } }];
      }
      const memberIds = membersOf(g, s).map(function (m) { return Number(m.roleId) || 0; });
      const gid = Number(g.id) || 0;
      memberIds.forEach(function (rid) {
        if (rid === roleIdOf(s)) return;
        if (typeof api.applyToOtherPlayer === "function") {
          api.applyToOtherPlayer(rid, function (st) {
            if (st.guild && Number(st.guild.id) === gid) st.guild = null;
            st.guildApply = null;
          });
        }
      });
      s.guild = null;
      s.guildApply = null;
      const reg = typeof api.loadGuildRegistry === "function" ? api.loadGuildRegistry() : null;
      if (reg && typeof reg.delete === "function") reg.delete(gid);
      persist();
      store.save();
      return [
        { name: "SCGuildDisbandResp", obj: { Result: 0 } },
        { name: "SCPlayerSelfGuildInfosResp", obj: api.selfGuildInfoObj ? api.selfGuildInfoObj(s) : { Result: 0, GuildId: 0, HasJoinedGuild: false } }
      ];
    },

    CSGuildSetInitialSectReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const sect = Number(body && body.GuildSect) || 0;
      if (!g) return [{ name: "SCGuildSetInitialSectResp", obj: { GuildSect: 0, GuildBannerColor: 0 } }];
      if (sect > 0) {
        g.sect = sect;
        g.sectId = sect;
        if (!Number(g.bannerColor)) g.bannerColor = ((sect - 1) % 5) + 1;
        saveAll();
      }
      return [{
        name: "SCGuildSetInitialSectResp",
        obj: { GuildSect: Number(g.sect || g.sectId) || 0, GuildBannerColor: Number(g.bannerColor) || 0 }
      }];
    },

    CSGuildChangeSectReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const sect = Number(body && body.GuildSect) || 0;
      if (!g || !isLeader(g, s) || !(sect > 0)) {
        return [{ name: "SCGuildChangeSectResp", obj: { Result: 1 } }];
      }
      g.sect = sect;
      g.sectId = sect;
      saveAll();
      return [{ name: "SCGuildChangeSectResp", obj: { Result: 0 } }];
    },

    CSGuildAlterJoinCondReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g || !isLeader(g, s)) {
        return [{ name: "SCGuildAlterJoinCondResp", obj: { Result: 1 } }];
      }
      g.needApprove = !!(body && body.NeedApprove);
      g.joinBattleScoreRequirement = Math.max(0, Number(body && body.BattleScoreRequirement) || 0);
      g.refuseApplyWhenFull = !!(body && body.RefuseApplyWhenFull);
      g.joinRoleJulingzhenRequirement = Math.max(0, Number(body && body.RoleJuLingZhenRequirement) || 0);
      saveAll();
      return [{ name: "SCGuildAlterJoinCondResp", obj: { Result: 0 } }];
    },

    // ---------------- 职位自定义名称 / 自定义权限 ----------------
    CSGuildCustomAuthQueryReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGuildCustomAuthQueryResp", obj: { RoleSimpleInfo: [], AuthInfoList: [] } }];
      ensureManage(g);
      const members = membersOf(g, s);
      const roles = [];
      const auths = [];
      members.forEach(function (m) {
        const rid = Number(m.roleId) || 0;
        roles.push(C.memberSimple(g, rid, s));
        const custom = g.customAuth[String(rid)];
        auths.push(custom ? { IsCustomEdit: !!custom.isCustomEdit, EnableAuthIds: (custom.enableAuthIds || []).map(Number) } : { IsCustomEdit: false, EnableAuthIds: [] });
      });
      return [{
        name: "SCGuildCustomAuthQueryResp",
        obj: { RoleSimpleInfo: roles, AuthInfoList: auths }
      }];
    },

    CSGuildEditCustomAuthReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g || !isLeader(g, s)) {
        return [{ name: "SCGuildEditCustomAuthResp", obj: {} }];
      }
      ensureManage(g);
      const roleIds = Array.isArray(body && body.EditRoleIds) ? body.EditRoleIds.map(Number) : [];
      const infos = Array.isArray(body && body.EditAuthInfos) ? body.EditAuthInfos : [];
      const members = membersOf(g, s);
      roleIds.forEach(function (rid, i) {
        const info = infos[i] || {};
        if (!members.some(function (m) { return Number(m.roleId) === rid; })) return;
        g.customAuth[String(rid)] = {
          isCustomEdit: !!info.IsCustomEdit,
          enableAuthIds: Array.isArray(info.EnableAuthIds) ? info.EnableAuthIds.map(Number).filter(function (n) { return n > 0; }) : []
        };
      });
      saveAll();
      return [{ name: "SCGuildEditCustomAuthResp", obj: {} }];
    },

    CSGuildEditPositionCustomNameReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const list = Array.isArray(body && body.PositionCustomNames) ? body.PositionCustomNames : [];
      if (!g || !isLeader(g, s)) {
        return [{
          name: "SCGuildEditPositionCustomNameResp",
          obj: { Error: 1, PositionCustomNames: g ? (g.positionCustomNames || []).map(function (x) { return { Position: Number(x.position) || 0, CustomName: x.customName || "" }; }) : [] }
        }];
      }
      ensureManage(g);
      const limit = Math.max(1, Number(api.config.guildConstant().name_word_limit) || 6);
      const valid = list.filter(function (x) {
        return x && Number(x.Position) > 0 && String(x.CustomName || "").trim().length > 0;
      }).map(function (x) {
        return { position: Number(x.Position), customName: String(x.CustomName).trim().slice(0, limit) };
      });
      if (valid.length) g.positionCustomNames = valid;
      saveAll();
      return [{
        name: "SCGuildEditPositionCustomNameResp",
        obj: {
          Error: 0,
          PositionCustomNames: (g.positionCustomNames || []).map(function (x) {
            return { Position: Number(x.position) || 0, CustomName: x.customName || "" };
          })
        }
      }];
    },

    // ---------------- 定时公告 ----------------
    CSGuildScheduledInnerNoticeQueryReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGuildScheduledInnerNoticeQueryResp", obj: { Items: [] } }];
      ensureManage(g);
      return [{
        name: "SCGuildScheduledInnerNoticeQueryResp",
        obj: { Items: g.scheduledNotices.map(noticeObj) }
      }];
    },

    CSGuildModifyScheduledInnerNoticeReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const scheduleTag = Number(body && body.ScheduleTag) || 0;
      const content = String((body && body.InnerNotice) || "").trim();
      const sendTimeSec = Number(body && body.SendTimeSec) || 0;
      const limit = Number(api.config.guildConstant().rule_word_limit) || 300;
      if (!g || !isLeader(g, s) || !content || content.length > limit) {
        return [{ name: "SCGuildModifyScheduledInnerNoticeResp", obj: { Error: 1 } }];
      }
      ensureManage(g);
      let item = scheduleTag > 0 ? g.scheduledNotices.find(function (x) { return Number(x.scheduleTag) === scheduleTag; }) : null;
      if (item) {
        item.innerNotice = content;
        item.publishTimeSec = sendTimeSec;
        item.optRoleId = roleIdOf(s);
      } else {
        const tag = Number(g.nextScheduleTag) || 1;
        g.nextScheduleTag = tag + 1;
        g.scheduledNotices.push({
          scheduleTag: tag,
          innerNotice: content,
          publishTimeSec: sendTimeSec,
          optRoleId: roleIdOf(s)
        });
      }
      saveAll();
      return [{ name: "SCGuildModifyScheduledInnerNoticeResp", obj: { Error: 0 } }];
    },

    CSGuildCancelScheduledInnerNoticeReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const scheduleTag = Number(body && body.ScheduleTag) || 0;
      if (!g || !isLeader(g, s) || !(scheduleTag > 0)) {
        return [{ name: "SCGuildCancelScheduledInnerNoticeResp", obj: { Error: 1 } }];
      }
      ensureManage(g);
      const before = g.scheduledNotices.length;
      g.scheduledNotices = g.scheduledNotices.filter(function (x) { return Number(x.scheduleTag) !== scheduleTag; });
      if (g.scheduledNotices.length !== before) saveAll();
      return [{ name: "SCGuildCancelScheduledInnerNoticeResp", obj: { Error: 0 } }];
    },

    // ---------------- 邀请 / 审核扩展 ----------------
    CSGuildInvitePlayerReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const target = Number(body && body.TargetRoleId) || 0;
      if (!g || !(target > 0) || target === roleIdOf(s) || membersOf(g, s).some(function (m) { return Number(m.roleId) === target; })) {
        return [{ name: "SCGuildInvitePlayerResp", obj: { Result: 1, TargetRoleId: target } }];
      }
      ensureManage(g);
      g.invites[String(target)] = {
        roleId: target,
        inviteRoleId: roleIdOf(s),
        guildId: Number(g.id) || 0,
        ts: Date.now()
      };
      if (typeof api.applyToOtherPlayer === "function") {
        api.applyToOtherPlayer(target, function (st) {
          if (!st.guild) st.guildInvite = { guildId: Number(g.id) || 0, inviteRoleId: roleIdOf(s), ts: Date.now() };
        });
      }
      saveAll();
      return [{ name: "SCGuildInvitePlayerResp", obj: { Result: 0, TargetRoleId: target } }];
    },

    CSGuildViewInviteReq: function (ctx, body) {
      const s = store.get();
      const gid = Number(body && body.GuildId) || 0;
      const g = gid > 0 && typeof api.guildById === "function" ? api.guildById(gid) : null;
      let result = g ? 0 : 1;
      if (g) {
        ensureManage(g);
        const inv = g.invites[String(roleIdOf(s))];
        if (inv) inv.viewed = true;
        saveAll();
      }
      return [{ name: "SCGuildViewInviteResp", obj: { Result: result, GuildId: g ? gid : 0 } }];
    },

    CSGuildAcceptInviteReq: function (ctx, body) {
      const s = store.get();
      const gid = Number(body && body.TargetGuildId) || 0;
      if (s.guild) return [{ name: "SCGuildAcceptInviteResp", obj: { Result: 1 } }];
      const g = gid > 0 && typeof api.guildById === "function" ? api.guildById(gid) : null;
      if (!g) return [{ name: "SCGuildAcceptInviteResp", obj: { Result: 2 } }];
      if (typeof api.guildState === "function") api.guildState({ player: s.player, guild: g });
      const maxRow = api.config.guildLevelRow(Math.max(0, (Number(g.level) || 1) - 1)) || {};
      const maxMember = Number(maxRow.member) || 50;
      if (membersOf(g, s).length >= maxMember && !g.invites[String(roleIdOf(s))]) {
        return [{ name: "SCGuildAcceptInviteResp", obj: { Result: 3 } }];
      }
      ensureManage(g);
      if (!membersOf(g, s).some(function (m) { return Number(m.roleId) === roleIdOf(s); })) {
        membersOf(g, s).push({
          roleId: roleIdOf(s), position: 12, joinTimestamp: Date.now(),
          name: (s.player && s.player.name) || "道友",
          professionId: s.player && s.player.professionId,
          sex: s.player && s.player.sex,
          battleScore: api.playerCombatScore ? api.playerCombatScore(s) : 1
        });
      }
      delete g.invites[String(roleIdOf(s))];
      s.guild = g;
      s.guildApply = null;
      s.guildInvite = null;
      if (typeof api.guildLogPush === "function") api.guildLogPush(g, s, 10, (s.player && s.player.name) || "道友", "加入");
      persist();
      store.save();
      return [
        { name: "SCGuildAcceptInviteResp", obj: { Result: 0 } },
        { name: "SCPlayerSelfGuildInfosResp", obj: api.selfGuildInfoObj ? api.selfGuildInfoObj(s) : { Result: 0, GuildId: gid, HasJoinedGuild: true } }
      ];
    },

    CSGuildRemKickedNoticeReq: function (ctx, body) {
      const s = store.get();
      s.kickedNoticeAckAt = Date.now();
      store.save();
      return [];
    },

    CSGuildHandleApplyPlayerBatchReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const accept = !!(body && body.IsAccept);
      if (!g) {
        return [{ name: "SCGuildHandleApplyPlayerBatchResp", obj: { Result: 1, ApplyInfos: [] } }];
      }
      ensureManage(g);
      const applies = typeof api.guildApplyList === "function" ? api.guildApplyList(s) : (g.applies || []);
      if (!isLeader(g, s)) {
        return [{
          name: "SCGuildHandleApplyPlayerBatchResp",
          obj: { Result: 1, ApplyInfos: (g.applies || []).map(function (a) { return api.guildApplyInfoObj ? api.guildApplyInfoObj(s, a) : {}; }) }
        }];
      }
      const maxRow = api.config.guildLevelRow(Math.max(0, (Number(g.level) || 1) - 1)) || {};
      const maxMember = Number(maxRow.member) || 50;
      const pending = (g.applies || []).slice();
      if (!accept) {
        g.applies = [];
      } else {
        g.applies = [];
        pending.forEach(function (a) {
          if (membersOf(g, s).length >= maxMember) {
            g.applies.push(a);
            return;
          }
          const rid = Number(a.roleId) || 0;
          if (!membersOf(g, s).some(function (m) { return Number(m.roleId) === rid; })) {
            membersOf(g, s).push({
              roleId: rid, position: 12, joinTimestamp: Date.now(),
              name: a.name, professionId: a.professionId, sex: a.sex, battleScore: a.battleScore
            });
          }
          if (a.userId > 0 && typeof api.applyToOtherPlayer === "function") {
            api.applyToOtherPlayer(rid, function (st) { st.guild = g; st.guildApply = null; });
          }
          if (typeof api.guildLogPush === "function") api.guildLogPush(g, s, 10, a.name || "道友", "加入");
        });
      }
      saveAll();
      return [{
        name: "SCGuildHandleApplyPlayerBatchResp",
        obj: {
          Result: 0,
          ApplyInfos: (g.applies || []).map(function (a) { return api.guildApplyInfoObj ? api.guildApplyInfoObj(s, a) : {}; })
        }
      }];
    },

    CSGuildShareReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (g) {
        ensureManage(g);
        g.shareCount = (Number(g.shareCount) || 0) + 1;
        g.lastShareAt = Date.now();
        saveAll();
      }
      return [{ name: "SCGuildShareResp", obj: { Result: g ? 0 : 1 } }];
    },

    CSGuildSetWechatInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const info = String((body && body.WeChatInfo) || "").trim();
      const limit = Math.max(1, Number(api.config.guildConstant().wechat_word_limit) || 20);
      if (!g || !isLeader(g, s) || info.length > limit) {
        return [{ name: "SCGuildSetWechatInfoResp", obj: { Result: 1 } }];
      }
      g.wechatInfo = info;
      saveAll();
      return [{ name: "SCGuildSetWechatInfoResp", obj: { Result: 0 } }];
    }
  };

  return { handlers: handlers };
}

module.exports = createGuildManage;
