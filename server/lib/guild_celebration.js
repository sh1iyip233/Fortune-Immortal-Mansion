"use strict";
/*
 * 仙门庆典（Guild Celebration）：气运证道 / 诏书贺表 / 同庆宝箱。
 * 只依赖官方配置表（guild_fest_* 与 constant_tbconstant 的 guild_fest_* 常量）。
 */

function createGuildCelebration(api, C) {
  const store = api.store;
  const table = C.table;
  const cval = C.cval;

  function nowSec() { return Math.floor(Date.now() / 1000); }

  function persist(g) {
    if (typeof api.persistGuildRegistry === "function") api.persistGuildRegistry();
  }

  function qiyunRows() {
    return table("guild_fest_tbguildfestqiyun")
      .slice()
      .sort(function (a, b) { return Number(a.id) - Number(b.id); });
  }

  function stageLevelFor(progress) {
    const p = Math.max(0, Number(progress) || 0);
    let lvl = 0;
    qiyunRows().forEach(function (r) {
      const range = r.contribution || [];
      const min = Number(range[0]) || 0;
      if (p >= min && p > 0) lvl = Number(r.id) || 0;
    });
    return lvl;
  }

  function stageRewardId(level) {
    const row = qiyunRows().find(function (r) { return Number(r.id) === Number(level); });
    return row ? Number(row.reward) || 0 : 0;
  }

  function festDurationSec() {
    const rows = table("guild_fest_tbguildfestactivity");
    let maxHours = 0;
    (rows || []).forEach(function (r) {
      const t = Number(r && r.time) || 0;
      if (t > maxHours) maxHours = t;
    });
    if (!(maxHours > 0)) maxHours = Math.max(1, Number(cval("guildFestCelebrateTime", 96)) || 96);
    return maxHours * C.HOUR_SEC;
  }

  function ensureCelebration(g) {
    if (!g) return null;
    if (!g.celebration || typeof g.celebration !== "object") g.celebration = {};
    const c = g.celebration;
    const now = nowSec();
    const review = Math.max(0, Number(cval("guildFestReviewTime", 86400)) || 0);
    if (!Number(c.startTimeSec) || Number(c.startTimeSec) <= 0) {
      // Open in the active phase immediately so local single-player guilds can
      // join the festival instead of waiting a full review day.
      c.startTimeSec = now - review - 3600;
    }
    if (!Number(c.endTimeSec) || Number(c.endTimeSec) <= Number(c.startTimeSec)) {
      c.endTimeSec = Number(c.startTimeSec) + review + festDurationSec();
    }
    if (now >= Number(c.endTimeSec)) {
      // Start a fresh window while preserving accumulated progress.
      const shift = now + 72 * C.HOUR_SEC - Number(c.endTimeSec);
      c.startTimeSec = Number(c.startTimeSec) + shift;
      c.endTimeSec = Number(c.endTimeSec) + shift;
    }
    if (!Number.isFinite(Number(c.progress)) || Number(c.progress) < 0) c.progress = 0;
    if (!c.personal || typeof c.personal !== "object") c.personal = {};
    if (!c.claimedStages || typeof c.claimedStages !== "object") c.claimedStages = {};
    if (!Array.isArray(c.logs)) c.logs = [];
    if (!Array.isArray(c.messages)) c.messages = [];
    if (!c.announcement || typeof c.announcement !== "object") {
      c.announcement = { Content: "", AuthorRoleId: 0, AuthorName: "", UpdateTimeSec: 0, LikeCount: 0, likedBy: {} };
    }
    if (!c.announcement.likedBy || typeof c.announcement.likedBy !== "object") c.announcement.likedBy = {};
    if (!Array.isArray(c.memorials)) c.memorials = [];
    c.memorials.forEach(function (m) {
      if (!m.likedBy || typeof m.likedBy !== "object") m.likedBy = {};
    });
    if (!c.chest || typeof c.chest !== "object") c.chest = {};
    const ch = c.chest;
    if (!Array.isArray(ch.chests)) ch.chests = [];
    if (!Array.isArray(ch.claims)) ch.claims = [];
    if (!Array.isArray(ch.generatedWaves)) ch.generatedWaves = [];
    if (!ch.likes || typeof ch.likes !== "object") ch.likes = {};
    if (!ch.likedBy || typeof ch.likedBy !== "object") ch.likedBy = {};
    if (!Number(ch.nextChestId)) ch.nextChestId = 1;
    if (!Number(ch.status)) ch.status = 0;
    if (!Number(ch.lifetimeClaimCount)) ch.lifetimeClaimCount = 0;
    if (!Number(ch.bookedOpenSec)) ch.bookedOpenSec = 0;
    if (!Number(ch.startTimeSec)) ch.startTimeSec = 0;
    if (!Number(ch.endTimeSec)) ch.endTimeSec = 0;
    if (!Number(ch.nextLogId)) ch.nextLogId = 1;
    if (!Number(ch.nextMessageId)) ch.nextMessageId = 1;
    return c;
  }

  function personalOf(c, roleId) {
    const key = String(Number(roleId) || 0);
    if (!c.personal[key]) c.personal[key] = { contribution: 0, donateTimes: 0, lastRewardDay: "" };
    return c.personal[key];
  }

  function participantCount(c) {
    let n = 0;
    Object.keys(c.personal).forEach(function (k) {
      if (Number(c.personal[k].contribution) > 0) n++;
    });
    return n;
  }

  function briefObj(g, c, viewerState) {
    return {
      GuildId: Number(g.id) || 0,
      ServerId: Number(viewerState && viewerState.player && viewerState.player.serverId) || 1,
      GuildName: g.name || "",
      GuildFlag: Number(g.flag) || 1,
      GuildFlagColor: Number(g.flagColor) || 0,
      StartTimeSec: Number(c.startTimeSec) || 0,
      EndTimeSec: Number(c.endTimeSec) || 0,
      Progress: Number(c.progress) || 0,
      StageLevel: stageLevelFor(c.progress),
      SectId: Number(g.sectId) || 0,
      GuildBannerColor: Number(g.bannerColor) || 0,
      GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
      HasNoticePeriod: true
    };
  }

  function announcementObj(g, c, viewerState, viewerRoleId) {
    const a = c.announcement;
    return {
      Content: a.Content || "",
      AuthorRoleId: Number(a.AuthorRoleId) || 0,
      AuthorName: a.AuthorName || "",
      UpdateTimeSec: Number(a.UpdateTimeSec) || 0,
      LikeCount: Number(a.LikeCount) || 0,
      IsLiked: !!a.likedBy[String(viewerRoleId)],
      Role: Number(a.AuthorRoleId) > 0
        ? C.memberSimple(g, a.AuthorRoleId, viewerState)
        : { RoleId: 0, Name: "", GuildId: Number(g.id) || 0, GuildName: g.name || "" }
    };
  }

  function memorialObj(g, m, viewerState, viewerRoleId) {
    return {
      MemorialId: Number(m.MemorialId) || 0,
      Role: C.memberSimple(g, m.roleId, viewerState),
      Content: m.Content || "",
      CreateTimeSec: Number(m.CreateTimeSec) || 0,
      UpdateTimeSec: Number(m.UpdateTimeSec) || 0,
      LikeCount: Number(m.LikeCount) || 0,
      IsLiked: !!m.likedBy[String(viewerRoleId)]
    };
  }

  function messageObj(g, msg, viewerState) {
    return {
      MessageId: Number(msg.MessageId) || 0,
      GuildId: Number(g.id) || 0,
      Role: C.memberSimple(g, msg.roleId, viewerState),
      Content: msg.Content || "",
      CreateTimeSec: Number(msg.CreateTimeSec) || 0
    };
  }

  function logObj(g, log, viewerState) {
    return {
      LogId: Number(log.LogId) || 0,
      Role: C.memberSimple(g, log.roleId, viewerState),
      ItemId: Number(log.ItemId) || 0,
      ItemCount: Number(log.ItemCount) || 0,
      Contribution: Number(log.Contribution) || 0,
      CreateTimeSec: Number(log.CreateTimeSec) || 0
    };
  }

  function findTargetGuild(s, body) {
    const gid = Number(body && body.GuildId) || 0;
    if (gid > 0) {
      const g = typeof api.guildById === "function" ? api.guildById(gid) : null;
      if (g) {
        if (typeof api.guildState === "function") api.guildState({ player: s.player, guild: g });
        return g;
      }
    }
    return C.ensureGuild(s);
  }

  // ---------------- 同庆宝箱（红装/红包） ----------------
  function chestLimit() {
    const v = Number(cval("guildFestRedpocketLimit", 50));
    return v > 0 ? v : 50;
  }

  function chestDurationSec() {
    const v = Number(cval("guildFestChestTime", 1800));
    return v > 0 ? v : 1800;
  }

  function chestStatus(c, now) {
    const ch = c.chest;
    if (Number(ch.status) === 1 && Number(ch.bookedOpenSec) > 0 && now >= Number(ch.bookedOpenSec)) {
      ch.status = 2;
      ch.startTimeSec = Number(ch.bookedOpenSec);
      ch.endTimeSec = Number(ch.bookedOpenSec) + chestDurationSec();
    }
    if (Number(ch.status) === 2 && Number(ch.endTimeSec) > 0 && now >= Number(ch.endTimeSec)) {
      ch.status = 3;
    }
    return Number(ch.status) || 0;
  }

  function generateWaves(g, c, s, now) {
    const ch = c.chest;
    if (Number(ch.status) !== 2) return false;
    const elapsed = now - Number(ch.startTimeSec);
    const waves = table("guild_fest_tbguildfestchestwave")
      .slice()
      .sort(function (a, b) { return Number(a.trigger_offset_sec) - Number(b.trigger_offset_sec); });
    const members = typeof api.guildMembers === "function"
      ? api.guildMembers(g, s)
      : (Array.isArray(g.members) ? g.members : []);
    let changed = false;
    waves.forEach(function (w, idx) {
      const wid = Number(w.id) || (idx + 1);
      if (ch.generatedWaves.indexOf(wid) >= 0) return;
      const offset = Number(w.trigger_offset_sec) || 0;
      if (offset > elapsed) return;
      ch.generatedWaves.push(wid);
      const target = Number(w.target) || 0;
      let owner = 0;
      if (target === 1 && members.length) {
        const pick = members[(Number(ch.nextChestId) - 1) % members.length];
        owner = Number(pick.roleId) || 0;
      }
      const chestId = Number(ch.nextChestId) || 1;
      ch.nextChestId = chestId + 1;
      const posX = (chestId * 7) % 100;
      const posY = (chestId * 13) % 100;
      ch.chests.push({
        ChestId: chestId,
        OwnerRoleId: owner,
        CfgId: Number(w.chest) || 1,
        GrantTimeMs: (Number(ch.startTimeSec) + offset) * 1000,
        LikeCount: 0,
        IsPaid: false,
        Target: target,
        MapPosX: posX,
        MapPosY: posY
      });
      changed = true;
    });
    return changed;
  }

  function clockChest(g, c, s, now) {
    const before = Number(c.chest.status) || 0;
    const status = chestStatus(c, now);
    const opened = before < 2 && status === 2;
    let changed = status !== before || opened;
    let newChests = [];
    if (status === 2) {
      const beforeLen = c.chest.chests.length;
      if (generateWaves(g, c, s, now)) {
        changed = true;
        newChests = c.chest.chests.slice(beforeLen);
      }
    }
    return { changed: changed, opened: opened, status: status, newChests: newChests };
  }

  function chestOpenNtfObj(g, c) {
    return {
      GuildId: Number(g.id) || 0,
      StartTimeSec: Number(c.chest.startTimeSec) || 0,
      EndTimeSec: Number(c.chest.endTimeSec) || 0
    };
  }

  function chestChangedNtfObj(upserted, removed) {
    return {
      UpsertedChests: (upserted || []).map(chestObj),
      RemovedChestIds: (removed || []).map(function (n) { return Number(n) || 0; }).filter(function (n) { return n > 0; })
    };
  }

  function appendClockChestFrames(out, g, c, clock) {
    if (!clock) return;
    if (clock.opened) {
      out.push({ name: "SCGuildCelebrationChestActOpenNtf", obj: chestOpenNtfObj(g, c) });
    }
    if (clock.newChests && clock.newChests.length) {
      out.push({
        name: "SCGuildCelebrationChestActChestChangedNtf",
        obj: chestChangedNtfObj(clock.newChests, [])
      });
    }
  }

  function chestObj(chest) {
    return {
      ChestId: Number(chest.ChestId) || 0,
      OwnerRoleId: Number(chest.OwnerRoleId) || 0,
      CfgId: Number(chest.CfgId) || 1,
      GrantTimeMs: Number(chest.GrantTimeMs) || 0,
      LikeCount: Number(chest.LikeCount) || 0,
      IsPaid: !!chest.IsPaid,
      Target: Number(chest.Target) || 0,
      MapPosX: Number(chest.MapPosX) || 0,
      MapPosY: Number(chest.MapPosY) || 0
    };
  }

  function snapshotObj(g, c, roleId) {
    const ch = c.chest;
    const myLiked = [];
    Object.keys(ch.likedBy || {}).forEach(function (cid) {
      const list = ch.likedBy[cid];
      if (Array.isArray(list) && list.some(function (x) { return Number(x && x.roleId) === Number(roleId); })) {
        const id = Number(cid) || 0;
        if (id > 0) myLiked.push(id);
      }
    });
    myLiked.sort(function (a, b) { return a - b; });
    return {
      GuildId: Number(g.id) || 0,
      StartTimeSec: Number(ch.startTimeSec) || 0,
      EndTimeSec: Number(ch.endTimeSec) || 0,
      Chests: ch.chests.map(chestObj),
      Claims: ch.claims.map(function (x) { return { ChestId: Number(x.ChestId) || 0, ClaimTimeMs: Number(x.ClaimTimeMs) || 0 }; }),
      LifetimeClaimCount: Number(ch.lifetimeClaimCount) || 0,
      LifetimeClaimLimit: chestLimit(),
      MyLikedChestIds: myLiked
    };
  }

  function likeChest(ch, chest, roleId, roleName) {
    const key = String(chest.ChestId);
    if (!Array.isArray(ch.likedBy[key])) ch.likedBy[key] = [];
    if (ch.likedBy[key].some(function (x) { return Number(x.roleId) === Number(roleId); })) return false;
    ch.likedBy[key].push({ roleId: Number(roleId), name: roleName || "道友" });
    ch.likes[key] = (Number(ch.likes[key]) || Number(chest.LikeCount) || 0) + 1;
    chest.LikeCount = Number(ch.likes[key]) || 0;
    return true;
  }

  const handlers = {
    // ---- 庆典主信息 ----
    CSGuildCelebrationInfoReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = findTargetGuild(s, body);
      if (!g) {
        return [{
          name: "SCGuildCelebrationInfoResp",
          obj: {
            Celebration: { GuildId: 0, StageLevel: 0, Progress: 0, StartTimeSec: 0, EndTimeSec: 0 },
            PersonalContribution: 0,
            ClaimedStageLevels: [],
            CanLeaveMessage: false,
            Messages: [],
            ContributionLogs: [],
            AppointedOpenSec: 0,
            ChestActStatus: 0,
            PersonalDonateTimes: 0,
            DonateParticipantCount: 0
          }
        }];
      }
      const c = ensureCelebration(g);
      const now = nowSec();
      const clock = clockChest(g, c, s, now);
      const changed = clock.changed;
      const p = personalOf(c, roleId);
      const claimed = (c.claimedStages[String(roleId)] || []).map(Number);
      const status = chestStatus(c, now);
      const out = [{
        name: "SCGuildCelebrationInfoResp",
        obj: {
          Celebration: briefObj(g, c, s),
          PersonalContribution: Number(p.contribution) || 0,
          ClaimedStageLevels: claimed,
          CanLeaveMessage: Number(p.contribution) > 0,
          Messages: c.messages.slice(-50).map(function (m) { return messageObj(g, m, s); }),
          ContributionLogs: c.logs.slice(0, 50).map(function (l) { return logObj(g, l, s); }),
          AppointedOpenSec: Number(c.chest.bookedOpenSec) || 0,
          ChestActStatus: status,
          PersonalDonateTimes: Number(p.donateTimes) || 0,
          DonateParticipantCount: participantCount(c)
        }
      }];
      if (changed) persist(g);
      appendClockChestFrames(out, g, c, clock);
      if (status === 2) {
        out.push({ name: "SCGuildCelebrationChestActSnapshotNtf", obj: snapshotObj(g, c, roleId) });
      }
      store.save();
      return out;
    },

    CSGuildCelebrationWritingsReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = findTargetGuild(s, body);
      if (!g) {
        return [{ name: "SCGuildCelebrationWritingsResp", obj: { GuildId: 0, Announcement: {}, Memorials: [] } }];
      }
      const c = ensureCelebration(g);
      return [{
        name: "SCGuildCelebrationWritingsResp",
        obj: {
          GuildId: Number(g.id) || 0,
          Announcement: announcementObj(g, c, s, roleId),
          Memorials: c.memorials.map(function (m) { return memorialObj(g, m, s, roleId); })
        }
      }];
    },

    CSGuildCelebrationListReq: function (ctx, body) {
      const s = store.get();
      const guilds = typeof api.allGuilds === "function" ? api.allGuilds() : [];
      const list = [];
      guilds.forEach(function (g) {
        if (!g) return;
        const c = ensureCelebration(g);
        list.push(briefObj(g, c, s));
      });
      if (typeof api.persistGuildRegistry === "function") api.persistGuildRegistry();
      return [{ name: "SCGuildCelebrationListResp", obj: { Celebrations: list } }];
    },

    CSGuildCelebrationContributionRankReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = findTargetGuild(s, body);
      if (!g) {
        return [{
          name: "SCGuildCelebrationContributionRankResp",
          obj: { GuildId: 0, Rankings: [], SelfRank: 0, SelfContribution: 0 }
        }];
      }
      const c = ensureCelebration(g);
      const rows = Object.keys(c.personal).map(function (k) {
        return { roleId: Number(k), contribution: Number(c.personal[k].contribution) || 0 };
      }).filter(function (r) { return r.contribution > 0; });
      rows.sort(function (a, b) { return b.contribution - a.contribution; });
      const rankings = rows.map(function (r, i) {
        return {
          Rank: i + 1,
          Role: C.memberSimple(g, r.roleId, s),
          Contribution: r.contribution
        };
      });
      const selfIdx = rows.findIndex(function (r) { return r.roleId === roleId; });
      return [{
        name: "SCGuildCelebrationContributionRankResp",
        obj: {
          GuildId: Number(g.id) || 0,
          Rankings: rankings,
          SelfRank: selfIdx >= 0 ? selfIdx + 1 : 0,
          SelfContribution: selfIdx >= 0 ? rows[selfIdx].contribution : 0
        }
      }];
    },

    CSGuildCelebrationDonateReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = findTargetGuild(s, body);
      const cfg = cval("guildFestItemContribution", [804, 1, 0]) || [];
      const wantItem = Number(cfg[0]) || 0;
      const perUnit = Number(cfg[1]) || 1;
      const rewardId = Number(cfg[2]) || 0;
      const itemId = Number(body && body.ItemId) || 0;
      let count = Math.floor(Number(body && body.ItemCount) || 0);
      if (count > 100) count = 100;
      const now = nowSec();
      if (!g) {
        return [{ name: "SCGuildCelebrationDonateResp", obj: { GuildProgress: 0, StageLevel: 0, PersonalContribution: 0, AddedContribution: 0, Items: [], DonateTimes: 0, MaxDonateTimes: 0, DonateParticipantCount: 0 } }];
      }
      const c = ensureCelebration(g);
      const p = personalOf(c, roleId);
      let added = 0;
      let items = [];
      let valid = itemId > 0 && (!wantItem || itemId === wantItem) && count > 0 && C.hasItems(s, itemId, count);
      if (valid) {
        C.consumeItems(s, itemId, count);
        added = count * Math.max(1, perUnit);
        c.progress = (Number(c.progress) || 0) + added;
        p.contribution = (Number(p.contribution) || 0) + added;
        p.donateTimes = (Number(p.donateTimes) || 0) + 1;
        const day = C.dayKey(now);
        if (rewardId > 0 && p.lastRewardDay !== day) {
          p.lastRewardDay = day;
          items = C.grantRewardId(s, rewardId);
        }
        c.logs.unshift({
          LogId: Number(c.chest.nextLogId) || 1,
          roleId: roleId,
          ItemId: itemId,
          ItemCount: count,
          Contribution: added,
          CreateTimeSec: now
        });
        c.chest.nextLogId = (Number(c.chest.nextLogId) || 1) + 1;
        if (c.logs.length > 100) c.logs.length = 100;
      }
      persist(g);
      store.save();
      const out = [{
        name: "SCGuildCelebrationDonateResp",
        obj: {
          GuildProgress: Number(c.progress) || 0,
          StageLevel: stageLevelFor(c.progress),
          PersonalContribution: Number(p.contribution) || 0,
          AddedContribution: added,
          Items: items,
          DonateTimes: Number(p.donateTimes) || 0,
          MaxDonateTimes: 0,
          DonateParticipantCount: participantCount(c)
        }
      }];
      if (api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildCelebrationClaimStageRewardReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = C.ensureGuild(s);
      const level = Number(body && body.StageLevel) || 0;
      let items = [];
      if (g) {
        const c = ensureCelebration(g);
        const key = String(roleId);
        if (!Array.isArray(c.claimedStages[key])) c.claimedStages[key] = [];
        const cur = stageLevelFor(c.progress);
        if (level > 0 && level <= cur && c.claimedStages[key].indexOf(level) < 0) {
          const rid = stageRewardId(level);
          if (rid > 0) items = C.grantRewardId(s, rid);
          c.claimedStages[key].push(level);
          persist(g);
          store.save();
        }
      }
      const out = [{ name: "SCGuildCelebrationClaimStageRewardResp", obj: { StageLevel: level, Items: items } }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildCelebrationLeaveMessageReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = findTargetGuild(s, body);
      const content = String((body && body.Content) || "").trim();
      const limit = Math.max(1, Number(cval("guildFestLiuyanLimit", 7)) || 7);
      if (!g) return [{ name: "SCGuildCelebrationLeaveMessageResp", obj: {} }];
      const c = ensureCelebration(g);
      const p = personalOf(c, roleId);
      if (!content || content.length > limit || Number(p.contribution) <= 0) {
        return [{ name: "SCGuildCelebrationLeaveMessageResp", obj: {} }];
      }
      const msg = {
        MessageId: Number(c.chest.nextMessageId) || 1,
        roleId: roleId,
        Content: content,
        CreateTimeSec: nowSec()
      };
      c.chest.nextMessageId = (Number(c.chest.nextMessageId) || 1) + 1;
      c.messages.push(msg);
      if (c.messages.length > 100) c.messages.shift();
      persist(g);
      store.save();
      return [{
        name: "SCGuildCelebrationLeaveMessageResp",
        obj: { Message: messageObj(g, msg, s) }
      }];
    },

    CSGuildCelebrationEditAnnouncementReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = C.ensureGuild(s);
      const content = String((body && body.Content) || "").trim();
      const limit = Math.max(1, Number(cval("guildFestZhaoshuLimit", 50)) || 50);
      if (!g) return [{ name: "SCGuildCelebrationEditAnnouncementResp", obj: { Announcement: {} } }];
      const c = ensureCelebration(g);
      const me = (typeof api.guildMembers === "function" ? api.guildMembers(g, s) : g.members || [])
        .find(function (m) { return Number(m.roleId) === roleId; });
      const isLeader = !!me && Number(me.position) === 1;
      if (isLeader && content && content.length <= limit) {
        const nowS = nowSec();
        c.announcement = {
          Content: content,
          AuthorRoleId: roleId,
          AuthorName: (me && me.name) || s.player.name || "道友",
          UpdateTimeSec: nowS,
          LikeCount: 0,
          likedBy: {}
        };
        persist(g);
        store.save();
      }
      return [{
        name: "SCGuildCelebrationEditAnnouncementResp",
        obj: { Announcement: announcementObj(g, c, s, roleId) }
      }];
    },

    CSGuildCelebrationEditMemorialReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = C.ensureGuild(s);
      const content = String((body && body.Content) || "").trim();
      const limit = Math.max(1, Number(cval("guildFestHebiaoLimit", 200)) || 200);
      if (!g) return [{ name: "SCGuildCelebrationEditMemorialResp", obj: { ConsumedItems: [] } }];
      const c = ensureCelebration(g);
      const cost = cval("guildFestHebiaoCost", [2, 100]) || [];
      const costItem = Number(cost[0]) || 0;
      const costCount = Number(cost[1]) || 0;
      const canPay = costItem <= 0 || costCount <= 0 || C.hasItems(s, costItem, costCount);
      if (!content || content.length > limit || !canPay) {
        return [{ name: "SCGuildCelebrationEditMemorialResp", obj: { ConsumedItems: [] } }];
      }
      const consumed = [];
      if (costItem > 0 && costCount > 0) {
        C.consumeItems(s, costItem, costCount);
        consumed.push({ ItemId: costItem, ItemNum: costCount });
      }
      const nowS = nowSec();
      let m = c.memorials.find(function (x) { return Number(x.roleId) === roleId; });
      if (m) {
        m.Content = content;
        m.UpdateTimeSec = nowS;
      } else {
        m = {
          MemorialId: roleId || (c.memorials.length + 1),
          roleId: roleId,
          Content: content,
          CreateTimeSec: nowS,
          UpdateTimeSec: nowS,
          LikeCount: 0,
          likedBy: {}
        };
        c.memorials.push(m);
      }
      persist(g);
      store.save();
      const out = [{
        name: "SCGuildCelebrationEditMemorialResp",
        obj: { Memorial: memorialObj(g, m, s, roleId), ConsumedItems: consumed }
      }];
      if (api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildCelebrationDeleteMemorialReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = C.ensureGuild(s);
      const memorialId = Number(body && body.MemorialId) || 0;
      if (g) {
        const c = ensureCelebration(g);
        const me = (typeof api.guildMembers === "function" ? api.guildMembers(g, s) : g.members || [])
          .find(function (m) { return Number(m.roleId) === roleId; });
        const isLeader = !!me && Number(me.position) === 1;
        const target = c.memorials.find(function (m) { return Number(m.MemorialId) === memorialId; });
        if (target && (isLeader || Number(target.roleId) === roleId)) {
          c.memorials = c.memorials.filter(function (m) { return Number(m.MemorialId) !== memorialId; });
          persist(g);
          store.save();
        }
      }
      return [{ name: "SCGuildCelebrationDeleteMemorialResp", obj: { MemorialId: memorialId } }];
    },

    CSGuildCelebrationLikeReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = findTargetGuild(s, body);
      const target = Number(body && body.Target) || 0;
      const memorialId = Number(body && body.MemorialId) || 0;
      if (!g) {
        return [{
          name: "SCGuildCelebrationLikeResp",
          obj: { Target: target, MemorialId: memorialId, IsLiked: false, LikeCount: 0 }
        }];
      }
      const c = ensureCelebration(g);
      const roleName = (s.player && s.player.name) || "道友";
      let isLiked = false;
      let likeCount = 0;
      if (target === 1) {
        const a = c.announcement;
        if (Number(a.AuthorRoleId) > 0 && Number(a.AuthorRoleId) !== roleId && a.Content) {
          if (!a.likedBy[String(roleId)]) {
            a.likedBy[String(roleId)] = true;
            a.LikeCount = (Number(a.LikeCount) || 0) + 1;
            persist(g);
            store.save();
          }
          isLiked = !!a.likedBy[String(roleId)];
          likeCount = Number(a.LikeCount) || 0;
        }
      } else if (target === 2) {
        const m = c.memorials.find(function (x) { return Number(x.MemorialId) === memorialId; });
        if (m && Number(m.roleId) !== roleId) {
          if (!m.likedBy[String(roleId)]) {
            m.likedBy[String(roleId)] = true;
            m.LikeCount = (Number(m.LikeCount) || 0) + 1;
            persist(g);
            store.save();
          }
          isLiked = !!m.likedBy[String(roleId)];
          likeCount = Number(m.LikeCount) || 0;
        }
      }
      return [{
        name: "SCGuildCelebrationLikeResp",
        obj: { Target: target, MemorialId: memorialId, IsLiked: isLiked, LikeCount: likeCount }
      }];
    },

    // ---- 同庆宝箱 ----
    CSGuildCelebrationChestActBookReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const openTimeSec = Number(body && body.OpenTimeSec) || 0;
      const now = nowSec();
      if (!g) {
        return [{ name: "SCGuildCelebrationChestActBookResp", obj: { AppointedOpenSec: 0, ChestActStatus: 0 } }];
      }
      const c = ensureCelebration(g);
      const ch = c.chest;
      const curStatus = chestStatus(c, now);
      // 预约必须在当前时间之后；已开场的宝箱不能改约。
      if (openTimeSec > now && curStatus < 2) {
        const needReset = Number(ch.status) === 3 || (Number(ch.bookedOpenSec) > 0 && Number(ch.bookedOpenSec) !== openTimeSec && curStatus !== 1);
        if (needReset || Number(ch.status) === 0) {
          ch.chests = [];
          ch.claims = [];
          ch.generatedWaves = [];
          ch.likes = {};
          ch.likedBy = {};
          ch.lifetimeClaimCount = 0;
          ch.startTimeSec = 0;
          ch.endTimeSec = 0;
          ch.nextChestId = 1;
        }
        ch.bookedOpenSec = openTimeSec;
        ch.status = 1;
        persist(g);
        store.save();
      }
      return [{
        name: "SCGuildCelebrationChestActBookResp",
        obj: { AppointedOpenSec: Number(ch.bookedOpenSec) || 0, ChestActStatus: chestStatus(c, now) }
      }];
    },

    CSGuildCelebrationChestActClaimReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = C.ensureGuild(s);
      const chestId = Number(body && body.ChestId) || 0;
      const nowMs = Date.now();
      const now = Math.floor(nowMs / 1000);
      if (!g) {
        return [{
          name: "SCGuildCelebrationChestActClaimResp",
          obj: { ChestId: chestId, ClaimTimeMs: 0, Items: [], LifetimeClaimCount: 0, LifetimeClaimLimit: chestLimit() }
        }];
      }
      const c = ensureCelebration(g);
      const clock = clockChest(g, c, s, now);
      const ch = c.chest;
      const chest = ch.chests.find(function (x) { return Number(x.ChestId) === chestId; });
      const limit = chestLimit();
      let items = [];
      let claimTimeMs = 0;
      let claimedNow = false;
      if (chest && Number(ch.status) === 2 &&
        nowMs >= Number(chest.GrantTimeMs) &&
        !ch.claims.some(function (x) { return Number(x.ChestId) === chestId; }) &&
        Number(ch.lifetimeClaimCount) < limit) {
        const row = table("guild_fest_tbguildfestchest").find(function (r) { return Number(r.id) === Number(chest.CfgId); });
        const rewardId = row ? Number(row.reward) || 0 : 0;
        if (rewardId > 0) items = C.grantRewardId(s, rewardId);
        claimTimeMs = nowMs;
        ch.claims.push({ ChestId: chestId, ClaimTimeMs: claimTimeMs, roleId: roleId, items: items });
        ch.lifetimeClaimCount = (Number(ch.lifetimeClaimCount) || 0) + 1;
        claimedNow = true;
        persist(g);
        store.save();
      } else {
        const prev = ch.claims.find(function (x) { return Number(x.ChestId) === chestId; });
        if (prev) {
          claimTimeMs = Number(prev.ClaimTimeMs) || 0;
          items = prev.items || [];
        }
      }
      const out = [{
        name: "SCGuildCelebrationChestActClaimResp",
        obj: {
          ChestId: chestId,
          ClaimTimeMs: claimTimeMs,
          Items: items,
          LifetimeClaimCount: Number(ch.lifetimeClaimCount) || 0,
          LifetimeClaimLimit: limit
        }
      }];
      appendClockChestFrames(out, g, c, clock);
      if (claimedNow && chest) {
        out.push({
          name: "SCGuildCelebrationChestActChestChangedNtf",
          obj: chestChangedNtfObj([chest], [])
        });
      }
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildCelebrationChestActDetailReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const chestId = Number(body && body.ChestId) || 0;
      if (!g) {
        return [{ name: "SCGuildCelebrationChestActDetailResp", obj: { ChestId: chestId } }];
      }
      const c = ensureCelebration(g);
      const clock = clockChest(g, c, s, nowSec());
      const chest = c.chest.chests.find(function (x) { return Number(x.ChestId) === chestId; });
      const out = [];
      appendClockChestFrames(out, g, c, clock);
      if (!chest) {
        out.unshift({ name: "SCGuildCelebrationChestActDetailResp", obj: { ChestId: chestId } });
        return out;
      }
      const claims = c.chest.claims
        .filter(function (x) { return Number(x.ChestId) === chestId; })
        .map(function (x) {
          return {
            Role: C.memberSimple(g, x.roleId, s),
            Items: x.items || [],
            ClaimTimeMs: Number(x.ClaimTimeMs) || 0
          };
        });
      const ownerRole = Number(chest.OwnerRoleId) > 0
        ? C.memberSimple(g, chest.OwnerRoleId, s)
        : { RoleId: 0, Name: g.name || "", GuildId: Number(g.id) || 0, GuildName: g.name || "" };
      out.unshift({
        name: "SCGuildCelebrationChestActDetailResp",
        obj: {
          ChestId: chestId,
          CfgId: Number(chest.CfgId) || 0,
          OwnerRole: ownerRole,
          GrantTimeMs: Number(chest.GrantTimeMs) || 0,
          Claims: claims,
          LikeCount: Number(chest.LikeCount) || 0
        }
      });
      return out;
    },

    CSGuildCelebrationChestActLikeReq: function (ctx, body) {
      const s = store.get();
      const roleId = C.roleIdOf(s);
      const g = findTargetGuild(s, body);
      const chestId = Number(body && body.ChestId) || 0;
      if (!g) {
        return [{ name: "SCGuildCelebrationChestActLikeResp", obj: { ChestId: chestId, LikeCount: 0, GuildId: 0 } }];
      }
      const c = ensureCelebration(g);
      const clock = clockChest(g, c, s, nowSec());
      const chest = c.chest.chests.find(function (x) { return Number(x.ChestId) === chestId; });
      let likeCount = 0;
      let liked = false;
      if (chest) {
        liked = likeChest(c.chest, chest, roleId, (s.player && s.player.name) || "道友");
        likeCount = Number(chest.LikeCount) || 0;
        persist(g);
        store.save();
      }
      const out = [];
      appendClockChestFrames(out, g, c, clock);
      out.push({
        name: "SCGuildCelebrationChestActLikeInfoNtf",
        obj: { ChestId: chestId }
      }, {
        name: "SCGuildCelebrationChestActLikeResp",
        obj: { ChestId: chestId, LikeCount: likeCount, GuildId: Number(g.id) || 0 }
      });
      if (chest && liked) {
        out.push({
          name: "SCGuildCelebrationChestActChestChangedNtf",
          obj: chestChangedNtfObj([chest], [])
        });
      }
      return out;
    },

    CSGuildCelebrationChestActLikeInfoQueryReq: function (ctx, body) {
      const s = store.get();
      const g = findTargetGuild(s, body);
      const guildId = Number(body && body.GuildId) || (g ? Number(g.id) : 0) || 0;
      if (!g) {
        return [{ name: "SCGuildCelebrationChestActLikeInfoQueryResp", obj: { GuildId: guildId, LikeInfos: [] } }];
      }
      const c = ensureCelebration(g);
      const clock = clockChest(g, c, s, nowSec());
      const ids = ((body && body.ChestIds) || []).map(Number).filter(function (n) { return n > 0; });
      const infos = ids.map(function (cid) {
        const chest = c.chest.chests.find(function (x) { return Number(x.ChestId) === cid; });
        const likers = c.chest.likedBy[String(cid)] || [];
        return {
          ChestId: cid,
          LikeCount: chest ? (Number(chest.LikeCount) || 0) : (Number(c.chest.likes[String(cid)]) || 0),
          EarliestLikeRoles: likers.slice(0, 3).map(function (x) {
            return { RoleId: Number(x.roleId) || 0, RoleName: x.name || "道友" };
          })
        };
      });
      const out = [{
        name: "SCGuildCelebrationChestActLikeInfoQueryResp",
        obj: { GuildId: Number(g.id) || 0, LikeInfos: infos }
      }];
      appendClockChestFrames(out, g, c, clock);
      return out;
    }
  };

  return { handlers: handlers };
}

module.exports = createGuildCelebration;
