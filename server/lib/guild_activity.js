"use strict";
/*
 * 仙门日常活动与战斗玩法：
 *  - 仙门周星（周榜/点赞/阶段奖励/历史/提醒标记）
 *  - 仙门单 Boss（挑战/进度奖励/排行）
 *  - 仙门周 Boss（查询/排行/战报/伤害奖励）
 *  - 讨价还价商店
 *  - 仙门宝库（取宝/大宝库/刷新列表）
 */

function createGuildActivity(api, C) {
  const store = api.store;
  const constVal = C.constVal;
  const progressTrack = require("./progress_track");

  function nowSec() { return Math.floor(Date.now() / 1000); }
  function persist() {
    if (typeof api.persistGuildRegistry === "function") api.persistGuildRegistry();
  }
  function saveAll() {
    persist();
    store.save();
  }
  function roleIdOf(s) { return C.roleIdOf(s); }
  function combatOf(s) {
    return Math.max(1, (api.playerCombatScore ? api.playerCombatScore(s) : 100) || 100);
  }
  function guildMembersOf(g, s) {
    return typeof api.guildMembers === "function" ? api.guildMembers(g, s) : (g.members || []);
  }

  // ======================= 仙门周星 =======================
  function weekStartMsOf(now) {
    const d = new Date(Number(now) || Date.now());
    d.setHours(0, 0, 0, 0);
    const dow = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dow);
    return d.getTime();
  }

  function likeStageRows() {
    const rows = constVal("guild_news_reward", [[1, 924200], [2, 924201], [3, 924202]]);
    const thresholds = [1, 3, 5];
    if (!Array.isArray(rows)) return [];
    return rows.map(function (r, i) {
      return {
        StageId: Number(Array.isArray(r) ? r[0] : (r.id || (i + 1))) || (i + 1),
        RequiredLikeCount: thresholds[i] || (i + 1),
        RewardId: Number(Array.isArray(r) ? r[1] : (r.reward || 0)) || 0
      };
    });
  }

  function ensureWeeklyStar(g) {
    if (!g.weeklyStar || typeof g.weeklyStar !== "object") g.weeklyStar = {};
    const st = g.weeklyStar;
    if (!st.weeks || typeof st.weeks !== "object") st.weeks = {};
    if (!Array.isArray(st.history)) st.history = [];
    return st;
  }

  function weekState(g, weekMs) {
    const st = ensureWeeklyStar(g);
    const key = String(Number(weekMs) || 0);
    if (!st.weeks[key]) {
      st.weeks[key] = {
        likes: {},
        totalLikeCount: 0,
        personalLikeCount: {},
        claimedStages: {},
        noticeShown: {},
        resultViewed: {}
      };
    }
    const w = st.weeks[key];
    if (!w.likes || typeof w.likes !== "object") w.likes = {};
    if (!w.personalLikeCount || typeof w.personalLikeCount !== "object") w.personalLikeCount = {};
    if (!w.claimedStages || typeof w.claimedStages !== "object") w.claimedStages = {};
    if (!w.noticeShown || typeof w.noticeShown !== "object") w.noticeShown = {};
    if (!w.resultViewed || typeof w.resultViewed !== "object") w.resultViewed = {};
    return w;
  }

  function weeklyStarPhase(weekMs, now) {
    const ceremonyStart = weekMs + 7 * 86400 * 1000;
    const ceremonyEnd = ceremonyStart + 86400 * 1000;
    const expire = ceremonyEnd + 86400 * 1000;
    let phase = 1; // Accumulating
    if (now >= expire) phase = 4; // Expired
    else if (now >= ceremonyEnd) phase = 3; // Replay
    else if (now >= ceremonyStart) phase = 2; // Ceremony
    return { phase: phase, ceremonyStartMs: ceremonyStart, ceremonyEndMs: ceremonyEnd, expireMs: expire };
  }

  function memberRankOrder(g, s, weekMs) {
    // 以仙门当前成员的真实战力 + 本周活跃度构造候选排名
    const na = typeof api.guildNewActiveState === "function" ? api.guildNewActiveState(g) : null;
    const activity = na ? (Number(na.weekly) || 0) : 0;
    const members = guildMembersOf(g, s);
    const rows = members.map(function (m) {
      const rid = Number(m.roleId) || 0;
      const isSelf = rid === roleIdOf(s);
      const combat = Number(m.battleScore) || (isSelf ? combatOf(s) : 1);
      const score = Math.max(1, Math.round(combat + activity));
      return {
        roleId: rid,
        name: m.name || (isSelf ? s.player.name : "道友"),
        score: score,
        simple: C.memberSimple(g, rid, s)
      };
    });
    rows.sort(function (a, b) { return (b.score - a.score) || (a.roleId - b.roleId); });
    return rows;
  }

  function weeklyStarAwards(g, s, weekMs, w) {
    const rows = memberRankOrder(g, s, weekMs);
    if (!rows.length) return [];
    const newsRows = C.table("guild_news_tbguildnews");
    const awardTypes = [];
    if (newsRows.length) newsRows.forEach(function (r) { awardTypes.push(Number(r.id) || 0); });
    else for (let i = 1; i <= 3; i++) awardTypes.push(i);
    return awardTypes.filter(function (t) { return t > 0; }).map(function (awardType) {
      const ranking = rows.map(function (row, idx) {
        const likeInfo = (w.likes[awardType] && w.likes[awardType][String(row.roleId)]) || null;
        const simple = Object.assign({}, row.simple);
        return {
          Rank: idx + 1,
          Role: simple,
          Value: row.score,
          Score: row.score,
          LikeCount: likeInfo ? Number(likeInfo.count) || 0 : 0,
          IsLiked: !!(likeInfo && likeInfo.likedBy && likeInfo.likedBy[String(roleIdOf(s))]),
          LikedEmojiId: (likeInfo && likeInfo.likedBy && Number(likeInfo.likedBy[String(roleIdOf(s))])) || 0
        };
      });
      const winner = ranking[0] || null;
      const emojiDetails = [];
      const bucket = w.likes[awardType] || {};
      const emojiCounts = {};
      Object.keys(bucket).forEach(function (rid) {
        const info = bucket[rid];
        if (!info || !info.emojiCounts) return;
        Object.keys(info.emojiCounts).forEach(function (eid) {
          emojiCounts[eid] = (emojiCounts[eid] || 0) + (Number(info.emojiCounts[eid]) || 0);
        });
      });
      Object.keys(emojiCounts).forEach(function (eid) {
        emojiDetails.push({ EmojiId: Number(eid) || 0, Count: Number(emojiCounts[eid]) || 0 });
      });
      return {
        AwardType: awardType,
        Ranking: ranking,
        Winner: winner,
        IsOmitted: false,
        EmojiDetails: emojiDetails
      };
    });
  }

  function editionNoFor(weekMs) {
    const baseWeek = Date.UTC(2024, 0, 1); // 周一
    return Math.max(1, Math.floor((Number(weekMs) - baseWeek) / (7 * 86400 * 1000)) + 1);
  }

  // ======================= 单 Boss =======================
  function ensureSingleBoss(g) {
    if (!g.singleBoss || typeof g.singleBoss !== "object") g.singleBoss = {};
    const b = g.singleBoss;
    const day = C.dayKey(nowSec());
    if (b.day !== day) {
      b.day = day;
      b.damageByRole = {};
      b.challengeCount = {};
      b.totalDamage = 0;
    }
    if (!b.damageByRole || typeof b.damageByRole !== "object") b.damageByRole = {};
    if (!b.challengeCount || typeof b.challengeCount !== "object") b.challengeCount = {};
    if (!b.claimed || typeof b.claimed !== "object") b.claimed = {};
    if (!Array.isArray(b.rankList)) b.rankList = [];
    return b;
  }

  function singleBossThresholds() {
    return [10000, 100000, 1000000, 5000000, 20000000];
  }

  // ======================= 周 Boss =======================
  function weekBossConst(key, fallback) {
    const rows = C.table("guildweekboss_tbguildweekbossconstant");
    if (rows && rows[0] && rows[0][key] !== undefined && rows[0][key] !== null) return rows[0][key];
    return constVal(key, fallback);
  }

  function weekDayBossId() {
    const rows = C.table("guildweekboss_tbguildweekbossday");
    if (!rows.length) return 0;
    // 以第 1 周配置为周期循环
    const row = rows[0];
    const names = ["Boss_Sunday", "Boss_Monday", "Boss_Tuesday", "Boss_Wednesday", "Boss_Thursday", "Boss_Friday", "Boss_Saturday"];
    const key = names[new Date().getDay()];
    return Number(row[key]) || 0;
  }

  function ensureWeekBoss(g) {
    const weekMs = weekStartMsOf(Date.now());
    const day = C.dayKey(nowSec());
    if (!g.weekBoss || typeof g.weekBoss !== "object") g.weekBoss = {};
    const wb = g.weekBoss;
    if (wb.weekStartMs !== weekMs) {
      wb.weekStartMs = weekMs;
      wb.bossId = 0;
      wb.damageByRole = {};
      wb.attackCountByRole = {};
      wb.totalDamage = 0;
      wb.claimedByRole = {};
      wb.records = [];
      wb.maxRoleId = 0;
      wb.maxDamage = 0;
    }
    wb.day = day;
    // 配置 guildweekboss_tbguildweekbossday 里周六/周日的 Boss_* 为 0（休息日）。
    // 若当天配置为 0 而本周已有进行中的 Boss，不能用 0 覆盖 wb.bossId，否则周末
    // 查询周 Boss 会被判成 Status=0，已有伤害与奖励也领不到。
    const dayBossId = weekDayBossId();
    if (dayBossId > 0) wb.bossId = dayBossId;
    else if (!(Number(wb.bossId) > 0)) wb.bossId = 0;
    if (!wb.damageByRole || typeof wb.damageByRole !== "object") wb.damageByRole = {};
    if (!wb.attackCountByRole || typeof wb.attackCountByRole !== "object") wb.attackCountByRole = {};
    if (!wb.claimedByRole || typeof wb.claimedByRole !== "object") wb.claimedByRole = {};
    if (!Array.isArray(wb.records)) wb.records = [];
    wb.totalDamage = Object.keys(wb.damageByRole).reduce(function (a, k) { return a + (Number(wb.damageByRole[k]) || 0); }, 0);
    return wb;
  }

  function weekBossRank(g, s, wb) {
    const members = guildMembersOf(g, s);
    const rows = members.map(function (m) {
      const rid = Number(m.roleId) || 0;
      return {
        roleId: rid,
        damage: Number(wb.damageByRole[String(rid)]) || 0,
        simple: C.memberSimple(g, rid, s)
      };
    });
    rows.sort(function (a, b) { return (b.damage - a.damage) || (a.roleId - b.roleId); });
    rows.forEach(function (r, i) {
      r.simple.Score = r.damage;
      r.simple.Rank = i + 1;
    });
    return rows;
  }

  function guildSimple(g, viewerState) {
    return {
      GuildId: Number(g.id) || 0,
      GuildName: g.name || "",
      GuildFlagId: Number(g.flag) || 1,
      GuildFlagColor: Number(g.flagColor) || 0,
      GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
      ServerId: Number(viewerState && viewerState.player && viewerState.player.serverId) || 1,
      OrgServerId: Number(viewerState && viewerState.player && viewerState.player.serverId) || 1,
      GuildLevel: Number(g.level) || 1,
      GuildSect: Number(g.sectId) || 0,
      GuildBannerColor: Number(g.bannerColor) || 0,
      CombatScore: Number(g.combat) || 0
    };
  }

  function weekBossPos(wb) {
    const bossId = Number(wb.bossId) || 0;
    return { X: 400 + (bossId % 100), Y: 400 + (bossId % 70), Vwid: 1 };
  }

  function weekBossRewardEligible(row, wb, roleId, rank) {
    const type = Number(row.rewards_type) || 0;
    const p1 = Number(row.param1) || 0;
    const p2 = Number(row.param2) || 0;
    const rid = Number(roleId) || 0;
    const attacks = Number((wb && wb.attackCountByRole && wb.attackCountByRole[String(rid)]) || 0);
    const damage = Number((wb && wb.damageByRole && wb.damageByRole[String(rid)]) || 0);
    const hasParticipated = attacks > 0 && damage > 0;
    const actualRank = hasParticipated ? (Number(rank) || 0) : 0;
    const bossIds = Array.isArray(row.boss_id) ? row.boss_id.map(Number) : [];
    if (bossIds.length && bossIds.indexOf(Number(wb && wb.bossId)) < 0) return false;
    if (!hasParticipated) return false;
    if (type === 1) return p1 > 0 ? attacks >= p1 : true;
    if (type === 2 || type === 5 || type === 6) return p1 > 0 && damage >= p1;
    if (type === 3 || type === 4) return actualRank > 0 && actualRank >= p1 && actualRank <= p2;
    return false;
  }

  function weekBossSelfRank(rows, roleId) {
    const active = (rows || []).filter(function (r) { return Number(r && r.damage) > 0; });
    const idx = active.findIndex(function (r) { return Number(r.roleId) === Number(roleId); });
    return idx >= 0 ? idx + 1 : 0;
  }

  function armyDetail(fairys, combat, formationType) {
    return {
      Fairys: fairys,
      Sutras: [],
      Combat: Math.max(1, Number(combat) || 1),
      FormationType: Number(formationType) || 0,
      FaBaoId: 0,
      FaBaoSkinInUse: 0,
      FabaoInfo: {}
    };
  }

  function fairyListFor(s) {
    const owned = Array.isArray(s.fairies) ? s.fairies : [];
    const out = owned.slice(0, 5).map(function (f) {
      return {
        Id: Number(f.cfgId) || 0, Lvl: Number(f.level) || 1,
        StarSmallLvl: Number(f.starStage) || 0, StarBigLvl: Number(f.star) || 0,
        Gears: [], HonorLvl: Number(f.honorLvl) || 0,
        FightPower: Math.max(1, Math.round(combatOf(s) / Math.max(1, owned.length || 1))),
        FairyRealm: Number(f.realm) || 1, FairyTalent: Number(f.talentTree) || 0, CurrentCamp: Number(f.camp) || 0
      };
    });
    if (!out.length) out.push({ Id: 81000, Lvl: 1, StarSmallLvl: 0, StarBigLvl: 0, Gears: [], HonorLvl: 0, FightPower: 100, FairyRealm: 1, FairyTalent: 0, CurrentCamp: 0 });
    return out;
  }

  function armyListFor(s) {
    const fairys = fairyListFor(s);
    const power = combatOf(s);
    return [
      armyDetail(fairys, power, 120001),
      armyDetail(fairys, Math.round(power * 0.8), 120002),
      armyDetail(fairys, Math.round(power * 0.6), 120003)
    ];
  }

  // ======================= 讨价还价商店 =======================
  function ensureBargain(g) {
    const day = C.dayKey(nowSec());
    if (!g.bargainStore || typeof g.bargainStore !== "object") g.bargainStore = {};
    const bs = g.bargainStore;
    if (bs.day !== day) {
      bs.day = day;
      bs.originPrice = 1000;
      bs.currPrice = 1000;
      bs.records = [];
      bs.buyers = {};
      bs.fakeTimes = 0;
      bs.buyItems = [{ ItemId: 62, Count: 500, DeadTime: 0 }];
    }
    if (!Array.isArray(bs.records)) bs.records = [];
    if (!bs.buyers || typeof bs.buyers !== "object") bs.buyers = {};
    if (!Array.isArray(bs.buyItems)) bs.buyItems = [{ ItemId: 62, Count: 500, DeadTime: 0 }];
    if (!Number(bs.originPrice)) bs.originPrice = 1000;
    if (!Number(bs.currPrice)) bs.currPrice = Number(bs.originPrice) || 1000;
    return bs;
  }

  function bargainRecordsObj(bs) {
    return (bs.records || []).map(function (r) {
      return {
        RoleId: Number(r.roleId) || 0,
        BargainCount: Number(r.bargainCount) || 1,
        HasBought: !!r.hasBought,
        RoleName: r.roleName || "道友"
      };
    });
  }

  // ======================= 仙门宝库 =======================
  function ensureTreasure(g) {
    if (!g.guildTreasure || typeof g.guildTreasure !== "object") g.guildTreasure = {};
    const t = g.guildTreasure;
    if (!Array.isArray(t.fetchList)) t.fetchList = [];
    if (!t.bigClaimDay || typeof t.bigClaimDay !== "object") t.bigClaimDay = {};
    if (typeof t.fetchDay !== "string") t.fetchDay = "";
    if (typeof t.claimDay !== "string") t.claimDay = "";
    if (!Number(t.version)) t.version = 0;
    return t;
  }

  function defaultTreasureItems(g) {
    const lv = Math.max(1, Number(g.level) || 1);
    return [
      { ItemId: 2, ItemNum: 200 * lv },
      { ItemId: 62, ItemNum: 100 * lv }
    ];
  }

  const handlers = {
    // ---------------- 仙门周星 ----------------
    CSGuildWeeklyStarInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      const weekMs = Number(body && body.WeekStartMs) || weekStartMsOf(Date.now());
      const now = Date.now();
      const base = {
        Error: 0,
        WeekStartMs: weekMs,
        CeremonyStartMs: 0,
        CeremonyEndMs: 0,
        ExpireTimeMs: weekMs + 9 * 86400 * 1000,
        Phase: 4,
        Awards: [],
        TotalLikeCount: 0,
        LikeStages: [],
        HasValidData: false,
        IsEligible: false,
        ShouldShowNotice: false,
        HasUnviewedResult: false,
        RecordExists: false,
        EditionNo: editionNoFor(weekMs),
        PromptType: 0,
        PersonalLikeCount: 0
      };
      if (!g) return [{ name: "SCGuildWeeklyStarInfoResp", obj: base }];
      const w = weekState(g, weekMs);
      const timing = weeklyStarPhase(weekMs, now);
      const awards = weeklyStarAwards(g, s, weekMs, w);
      const stages = likeStageRows().map(function (st) {
        const claimed = (w.claimedStages[String(roleId)] || []);
        return {
          StageId: st.StageId,
          RequiredLikeCount: st.RequiredLikeCount,
          Claimed: claimed.indexOf(st.StageId) >= 0
        };
      });
      const hasData = awards.length > 0;
      const personalLike = Number(w.personalLikeCount[String(roleId)]) || 0;
      const noticeShown = !!w.noticeShown[String(roleId)];
      const resultViewed = !!w.resultViewed[String(roleId)];
      saveAll();
      return [{
        name: "SCGuildWeeklyStarInfoResp",
        obj: {
          Error: 0,
          WeekStartMs: weekMs,
          CeremonyStartMs: timing.ceremonyStartMs,
          CeremonyEndMs: timing.ceremonyEndMs,
          ExpireTimeMs: timing.expireMs,
          Phase: timing.phase,
          Awards: awards,
          TotalLikeCount: Number(w.totalLikeCount) || 0,
          LikeStages: stages,
          HasValidData: hasData,
          IsEligible: true,
          ShouldShowNotice: hasData && !noticeShown,
          HasUnviewedResult: hasData && timing.phase >= 3 && !resultViewed,
          RecordExists: true,
          EditionNo: editionNoFor(weekMs),
          PromptType: 0,
          PersonalLikeCount: personalLike
        }
      }];
    },

    CSGuildWeeklyStarHistoryReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const cursor = Number(body && body.CursorWeekStartMs) || 0;
      const limit = Math.max(1, Math.min(50, Number(body && body.Limit) || 10));
      if (!g) return [{ name: "SCGuildWeeklyStarHistoryResp", obj: { Error: 1, Records: [], NextCursorWeekStartMs: 0, HasMore: false } }];
      const st = ensureWeeklyStar(g);
      const currentWeek = weekStartMsOf(Date.now());
      const top = memberRankOrder(g, s, currentWeek)[0] || null;
      // 为过去 8 周补齐历史记录（真实成员第一名作为 MVP）
      const records = [];
      for (let i = 1; i <= 8; i++) {
        const wm = currentWeek - i * 7 * 86400 * 1000;
        const key = String(wm);
        if (!st.history.some(function (h) { return Number(h.weekMs) === wm; })) {
          st.history.push({
            weekMs: wm,
            editionNo: editionNoFor(wm),
            ceremonyStartMs: wm + 7 * 86400 * 1000,
            mvpRoleId: top ? top.roleId : 0
          });
        }
      }
      const allRecords = st.history.slice()
        .sort(function (a, b) { return Number(b.weekMs) - Number(a.weekMs); })
        .map(function (h) {
          return {
            EditionNo: Number(h.editionNo) || editionNoFor(h.weekMs),
            WeekStartMs: Number(h.weekMs) || 0,
            CeremonyStartMs: Number(h.ceremonyStartMs) || (Number(h.weekMs) + 7 * 86400 * 1000),
            HasValidData: !!top,
            Mvp: top ? C.memberSimple(g, h.mvpRoleId || top.roleId, s) : {}
          };
        });
      let filtered = allRecords;
      if (cursor > 0) filtered = filtered.filter(function (r) { return Number(r.WeekStartMs) < cursor; });
      const page = filtered.slice(0, limit);
      const hasMore = filtered.length > page.length;
      saveAll();
      return [{
        name: "SCGuildWeeklyStarHistoryResp",
        obj: {
          Error: 0,
          Records: page,
          NextCursorWeekStartMs: page.length ? Number(page[page.length - 1].WeekStartMs) : 0,
          HasMore: hasMore
        }
      }];
    },

    CSGuildWeeklyStarLikeReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      const weekMs = Number(body && body.WeekStartMs) || weekStartMsOf(Date.now());
      const awardType = Number(body && body.AwardType) || 0;
      const targetRoleId = Number(body && body.TargetRoleId) || 0;
      const emojiId = Number(body && body.EmojiId) || 0;
      const fail = {
        Error: 1, WeekStartMs: weekMs, AwardType: awardType, TargetRoleId: targetRoleId,
        LikeCount: 0, TotalLikeCount: 0, IsLiked: false, EmojiId: emojiId, EmojiDetails: [], PersonalLikeCount: 0
      };
      if (!g || !awardType || !targetRoleId) {
        return [{ name: "SCGuildWeeklyStarLikeResp", obj: fail }];
      }
      const w = weekState(g, weekMs);
      if (!w.likes[awardType]) w.likes[awardType] = {};
      const key = String(targetRoleId);
      if (!w.likes[awardType][key]) {
        w.likes[awardType][key] = { count: 0, likedBy: {}, emojiCounts: {} };
      }
      const bucket = w.likes[awardType][key];
      if (!bucket.likedBy) bucket.likedBy = {};
      if (!bucket.emojiCounts) bucket.emojiCounts = {};
      const already = Object.prototype.hasOwnProperty.call(bucket.likedBy, String(roleId));
      if (!already && roleId !== targetRoleId) {
        bucket.likedBy[String(roleId)] = emojiId;
        bucket.count = (Number(bucket.count) || 0) + 1;
        if (emojiId > 0) bucket.emojiCounts[String(emojiId)] = (Number(bucket.emojiCounts[String(emojiId)]) || 0) + 1;
        w.totalLikeCount = (Number(w.totalLikeCount) || 0) + 1;
        w.personalLikeCount[String(roleId)] = (Number(w.personalLikeCount[String(roleId)]) || 0) + 1;
        saveAll();
      }
      const emojiDetails = Object.keys(bucket.emojiCounts).map(function (eid) {
        return { EmojiId: Number(eid) || 0, Count: Number(bucket.emojiCounts[eid]) || 0 };
      });
      const awards = weeklyStarAwards(g, s, weekMs, w).filter(function (a) { return a.AwardType === awardType; });
      const award = awards[0] || { EmojiDetails: emojiDetails };
      const resp = {
        Error: 0,
        WeekStartMs: weekMs,
        AwardType: awardType,
        TargetRoleId: targetRoleId,
        LikeCount: Number(bucket.count) || 0,
        TotalLikeCount: Number(w.totalLikeCount) || 0,
        IsLiked: true,
        EmojiId: emojiId,
        EmojiDetails: award.EmojiDetails || emojiDetails,
        PersonalLikeCount: Number(w.personalLikeCount[String(roleId)]) || 0
      };
      const out = [{ name: "SCGuildWeeklyStarLikeResp", obj: resp }];
      out.push({
        name: "SCGuildWeeklyStarLikeChangedNtf",
        obj: {
          WeekStartMs: weekMs,
          AwardType: awardType,
          TargetRoleId: targetRoleId,
          LikeCount: resp.LikeCount,
          TotalLikeCount: resp.TotalLikeCount,
          SenderRoleId: roleId,
          EmojiId: emojiId,
          EmojiDetails: resp.EmojiDetails
        }
      });
      return out;
    },

    CSGuildWeeklyStarClaimStageRewardReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      const weekMs = Number(body && body.WeekStartMs) || weekStartMsOf(Date.now());
      const stageId = Number(body && body.StageId) || 0;
      const fail = { Error: 1, WeekStartMs: weekMs, StageId: stageId, Items: [] };
      if (!g) return [{ name: "SCGuildWeeklyStarClaimStageRewardResp", obj: fail }];
      const w = weekState(g, weekMs);
      const stageRow = likeStageRows().find(function (st) { return st.StageId === stageId; });
      const personalLike = Number(w.personalLikeCount[String(roleId)]) || 0;
      if (!stageRow || personalLike < stageRow.RequiredLikeCount) {
        return [{ name: "SCGuildWeeklyStarClaimStageRewardResp", obj: fail }];
      }
      const key = String(roleId);
      if (!Array.isArray(w.claimedStages[key])) w.claimedStages[key] = [];
      if (w.claimedStages[key].indexOf(stageId) >= 0) {
        return [{ name: "SCGuildWeeklyStarClaimStageRewardResp", obj: fail }];
      }
      let items = [];
      if (stageRow.RewardId > 0) items = C.grantRewardId(s, stageRow.RewardId);
      w.claimedStages[key].push(stageId);
      saveAll();
      const out = [{
        name: "SCGuildWeeklyStarClaimStageRewardResp",
        obj: { Error: 0, WeekStartMs: weekMs, StageId: stageId, Items: items }
      }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildWeeklyStarMarkNoticeShownReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      const weekMs = Number(body && body.WeekStartMs) || weekStartMsOf(Date.now());
      if (g) {
        const w = weekState(g, weekMs);
        w.noticeShown[String(roleId)] = true;
        saveAll();
      }
      return [{ name: "SCGuildWeeklyStarMarkNoticeShownResp", obj: { Error: 0, WeekStartMs: weekMs } }];
    },

    CSGuildWeeklyStarMarkResultViewedReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      const weekMs = Number(body && body.WeekStartMs) || weekStartMsOf(Date.now());
      if (g) {
        const w = weekState(g, weekMs);
        w.resultViewed[String(roleId)] = true;
        saveAll();
      }
      return [{ name: "SCGuildWeeklyStarMarkResultViewedResp", obj: { Error: 0, WeekStartMs: weekMs } }];
    },

    // ---------------- 单 Boss（无专属 SC 回包：以真实状态驱动的有效 SC 帧反馈） ----------------
    CSGuildSingleBossChallengeReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [api.itemListPush(s)];
      const b = ensureSingleBoss(g);
      const roleId = roleIdOf(s);
      const dayCount = Number(b.challengeCount[String(roleId)]) || 0;
      if (dayCount >= 3) return [api.itemListPush(s)];
      const damage = Math.max(1000, Math.round(combatOf(s) * 10));
      b.challengeCount[String(roleId)] = dayCount + 1;
      progressTrack.bump(s, "bossBattleCount", 1);
      b.damageByRole[String(roleId)] = (Number(b.damageByRole[String(roleId)]) || 0) + damage;
      b.totalDamage = Object.keys(b.damageByRole).reduce(function (a, k) { return a + (Number(b.damageByRole[k]) || 0); }, 0);
      b.rankList = Object.keys(b.damageByRole).map(function (k) {
        return { roleId: Number(k), damage: Number(b.damageByRole[k]) || 0 };
      }).sort(function (a, c) { return c.damage - a.damage; }).map(function (r, i) {
        return { Rank: i + 1, RoleId: r.roleId, Damage: r.damage };
      });
      saveAll();
      const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
      if (changed.length) saveAll();
      const out = [api.itemListPush(s)];
      const push = changed.length && typeof api.taskChangedPush === "function" ? api.taskChangedPush(s, changed) : null;
      if (push) out.push(push);
      return out;
    },

    CSGuildSingleBossProgressRewardReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [api.itemListPush(s)];
      const b = ensureSingleBoss(g);
      const roleId = roleIdOf(s);
      const key = String(roleId);
      if (!Array.isArray(b.claimed[key])) b.claimed[key] = [];
      const personalDamage = Number(b.damageByRole[key]) || 0;
      const personalChallenges = Number(b.challengeCount[key]) || 0;
      const thresholds = singleBossThresholds();
      const rewards = [];
      if (personalChallenges > 0 && personalDamage > 0) {
        thresholds.forEach(function (th, i) {
          const stage = i + 1;
          if (personalDamage >= th && b.claimed[key].indexOf(stage) < 0) {
            const items = [
              { ItemId: 2, ItemNum: 100 * stage },
              { ItemId: 62, ItemNum: 50 * stage }
            ];
            items.forEach(function (it) {
              if (api.addItem) api.addItem(s, it.ItemId, it.ItemNum);
              rewards.push(it);
            });
            b.claimed[key].push(stage);
          }
        });
      }
      if (rewards.length) saveAll();
      const out = [api.itemListPush(s)];
      if (rewards.length && api.taskChangedPush) {
        const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
        if (changed.length) {
          saveAll();
          const push = api.taskChangedPush(s, changed);
          if (push) out.push(push);
        }
      }
      return out;
    },

    CSGuildSingleBossRankListReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      if (!g) {
        const selfSimple = { RoleId: roleId, Name: (s.player && s.player.name) || "道友", Score: 0, Rank: 0 };
        return [{ name: "SCQueryGuildWeekBossRankListResp", obj: { RankList: [], SelfRank: selfSimple } }];
      }
      const b = ensureSingleBoss(g);
      const rows = Object.keys(b.damageByRole).map(function (k) {
        return { roleId: Number(k) || 0, damage: Number(b.damageByRole[k]) || 0 };
      }).filter(function (r) { return r.roleId > 0 && r.damage > 0; })
        .sort(function (a, c) { return (c.damage - a.damage) || (a.roleId - c.roleId); });
      b.rankList = rows.map(function (r, i) {
        return { Rank: i + 1, RoleId: r.roleId, Damage: r.damage };
      });
      const rankList = rows.map(function (r, i) {
        const simple = C.memberSimple(g, r.roleId, s);
        simple.Score = r.damage;
        simple.Rank = i + 1;
        return simple;
      });
      const selfRow = rows.find(function (r) { return r.roleId === roleId; });
      const selfRank = selfRow ? rows.indexOf(selfRow) + 1 : 0;
      const selfSimple = selfRow ? C.memberSimple(g, roleId, s) : C.memberSimple(g, roleId, s);
      selfSimple.Score = selfRow ? selfRow.damage : 0;
      selfSimple.Rank = selfRank;
      saveAll();
      return [{
        name: "SCQueryGuildWeekBossRankListResp",
        obj: { RankList: rankList, SelfRank: selfSimple }
      }];
    },

    // ---------------- 仙门周 Boss ----------------
    CSQueryGuildWeekBossActInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{
          name: "SCQueryGuildWeekBossActInfoResp",
          obj: {
            Status: 0, BossIdMap: {}, AttackCount: 0, NextTimeMs: 0, TotalGuildDamage: 0,
            BossPos: { X: 0, Y: 0, Vwid: 1 }, MaxDamage: 0, RewardIdList: [], Rank: 0, Damage: 0,
            BestGuildInfo: {}, BestRoleInfo: {}
          }
        }];
      }
      const wb = ensureWeekBoss(g);
      const roleId = roleIdOf(s);
      const rows = weekBossRank(g, s, wb);
      const selfRank = weekBossSelfRank(rows, roleId);
      const selfDamage = Number(wb.damageByRole[String(roleId)]) || 0;
      const selfAttacks = Number(wb.attackCountByRole[String(roleId)]) || 0;
      const bestRole = rows[0] || null;
      const bestStep = bestRole ? bestRole.simple : C.memberSimple(g, roleId, s);
      const claimed = wb.claimedByRole[String(roleId)] || [];
      const eligible = [];
      C.table("guildweekboss_tbguildweekbossreward").forEach(function (row) {
        const rid = Number(row.id) || 0;
        if (rid <= 0 || claimed.indexOf(rid) >= 0) return;
        if (weekBossRewardEligible(row, wb, roleId, selfRank)) eligible.push(rid);
      });
      const maxChallenge = Math.max(1, Number(weekBossConst("weekboss_max_challenge_num", 3)) || 3);
      saveAll();
      return [{
        name: "SCQueryGuildWeekBossActInfoResp",
        obj: {
          Status: wb.bossId ? 1 : 0,
          BossIdMap: wb.bossId ? { [String(wb.bossId)]: 1 } : {},
          AttackCount: Math.min(maxChallenge, selfAttacks),
          NextTimeMs: nextResetMs(),
          TotalGuildDamage: Number(wb.totalDamage) || 0,
          BossPos: weekBossPos(wb),
          MaxDamage: Number(wb.maxDamage) || 0,
          RewardIdList: eligible,
          Rank: selfRank,
          Damage: selfDamage,
          BestGuildInfo: { RoleSimple: bestStep, GuildSimple: guildSimple(g, s), Damage: Number(wb.totalDamage) || 0 },
          BestRoleInfo: { RoleSimple: bestStep, GuildSimple: guildSimple(g, s), Damage: bestRole ? bestRole.damage : 0 }
        }
      }];
    },

    CSQueryGuildWeekBossStatusReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildWeekBossStatusResp", obj: { Status: 0, AttackCount: 0, BossPos: { X: 0, Y: 0, Vwid: 1 } } }];
      const wb = ensureWeekBoss(g);
      const roleId = roleIdOf(s);
      saveAll();
      return [{
        name: "SCQueryGuildWeekBossStatusResp",
        obj: {
          Status: wb.bossId ? 1 : 0,
          AttackCount: Number(wb.attackCountByRole[String(roleId)]) || 0,
          BossPos: weekBossPos(wb)
        }
      }];
    },

    CSQueryGuildWeekBossAttackRecordsReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCQueryGuildWeekBossAttackRecordResp", obj: { RecordList: [] } }];
      const wb = ensureWeekBoss(g);
      const roleId = roleIdOf(s);
      const rows = weekBossRank(g, s, wb);
      const maxRow = rows[0] || null;
      const record = {
        BossId: Number(wb.bossId) || 0,
        MaxRecord: maxRow ? {
          RoleSimple: maxRow.simple,
          ArmyCombat: Math.max(1, maxRow.damage),
          FairyList: fairyListFor(s),
          ReplayUrl: "",
          Damage: maxRow.damage,
          AttackTimeMs: Date.now()
        } : {
          RoleSimple: C.memberSimple(g, roleId, s),
          ArmyCombat: 1, FairyList: fairyListFor(s), ReplayUrl: "", Damage: 0, AttackTimeMs: Date.now()
        },
        RecordList: rows.map(function (r) {
          return {
            RoleSimple: r.simple,
            ArmyCombat: Math.max(1, r.damage),
            FairyList: fairyListFor(s),
            ReplayUrl: "",
            Damage: r.damage,
            AttackTimeMs: Date.now()
          };
        })
      };
      return [{ name: "SCQueryGuildWeekBossAttackRecordResp", obj: { RecordList: [record] } }];
    },

    CSQueryGuildWeekBossRankListReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      if (!g) return [{ name: "SCQueryGuildWeekBossRankListResp", obj: { RankList: [], SelfRank: {} } }];
      const wb = ensureWeekBoss(g);
      const rows = weekBossRank(g, s, wb);
      const list = rows.map(function (r) { return r.simple; });
      const self = rows.find(function (r) { return r.roleId === roleId; });
      return [{
        name: "SCQueryGuildWeekBossRankListResp",
        obj: {
          RankList: list,
          SelfRank: self ? self.simple : C.memberSimple(g, roleId, s)
        }
      }];
    },

    CSQueryGuildWeekBossRankDetailReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const targetRoleId = Number(body && body.RoleId) || roleIdOf(s);
      if (!g) return [{ name: "SCQueryGuildWeekBossRankDetailResp", obj: { ArmyInfoStruct: {} } }];
      const wb = ensureWeekBoss(g);
      const rows = weekBossRank(g, s, wb);
      const target = rows.find(function (r) { return r.roleId === targetRoleId; }) || rows[0];
      return [{
        name: "SCQueryGuildWeekBossRankDetailResp",
        obj: {
          ArmyInfoStruct: {
            RoleSimple: target ? target.simple : C.memberSimple(g, targetRoleId, s),
            ArmyCombat: target ? Math.max(1, target.damage) : 1,
            FairyList: fairyListFor(s),
            ReplayUrl: "",
            Damage: target ? target.damage : 0,
            AttackTimeMs: Date.now()
          }
        }
      }];
    },

    CSGetGuildWeekBossDamageRewardReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      if (!g) return [{ name: "SCGetGuildWeekBossDamageRewardResp", obj: { Rewards: [], RewardIdList: [] } }];
      const wb = ensureWeekBoss(g);
      const rows = weekBossRank(g, s, wb);
      const selfRank = weekBossSelfRank(rows, roleId);
      const key = String(roleId);
      if (!Array.isArray(wb.claimedByRole[key])) wb.claimedByRole[key] = [];
      const requested = Array.isArray(body && body.RewardIdList) ? body.RewardIdList.map(Number).filter(function (n) { return n > 0; }) : [];
      const table = C.table("guildweekboss_tbguildweekbossreward");
      const candidates = requested.length ? requested : table.map(function (r) { return Number(r.id) || 0; });
      const rewards = [];
      const grantedIds = [];
      candidates.forEach(function (rid) {
        if (!rid || wb.claimedByRole[key].indexOf(rid) >= 0) return;
        const row = table.find(function (r) { return Number(r.id) === rid; });
        if (!row || !weekBossRewardEligible(row, wb, roleId, selfRank)) return;
        C.pairsToItems(row.rewards).forEach(function (it) {
          if (api.addItem) api.addItem(s, it.ItemId, it.ItemNum);
          rewards.push(it);
        });
        wb.claimedByRole[key].push(rid);
        grantedIds.push(rid);
      });
      if (grantedIds.length) saveAll();
      const out = [{
        name: "SCGetGuildWeekBossDamageRewardResp",
        obj: { Rewards: rewards, RewardIdList: grantedIds }
      }];
      if (rewards.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    // ---------------- 讨价还价商店 ----------------
    CSGuildFetchBargainStoreInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{
          name: "SCGuildFetchBargainStoreInfoResp",
          obj: { BuyItems: [], BargainRecords: [], CanBargainMemberCount: 0, OriginPrice: 0, CurrPrice: 0 }
        }];
      }
      const bs = ensureBargain(g);
      const members = guildMembersOf(g, s);
      const canBargain = Math.max(0, members.length - bs.records.length);
      saveAll();
      return [{
        name: "SCGuildFetchBargainStoreInfoResp",
        obj: {
          BuyItems: bs.buyItems.map(function (it) {
            return { ItemId: Number(it.ItemId) || 0, Count: Number(it.Count) || 0, DeadTime: Number(it.DeadTime) || 0 };
          }),
          BargainRecords: bargainRecordsObj(bs),
          CanBargainMemberCount: canBargain,
          OriginPrice: Number(bs.originPrice) || 0,
          CurrPrice: Number(bs.currPrice) || 0
        }
      }];
    },

    CSGuildBargainStoreBargainReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      if (!g) return [{ name: "SCGuildBargainStoreBargainResp", obj: { Result: 2700, BargainRecords: [] } }];
      const bs = ensureBargain(g);
      const already = bs.records.find(function (r) { return Number(r.roleId) === roleId; });
      if (already) {
        return [{ name: "SCGuildBargainStoreBargainResp", obj: { Result: 2702, BargainRecords: bargainRecordsObj(bs) } }];
      }
      const discount = Math.max(1, Math.floor((Number(bs.originPrice) || 1000) * 0.1));
      bs.currPrice = Math.max(1, (Number(bs.currPrice) || 1000) - discount);
      bs.records.push({
        roleId: roleId,
        bargainCount: 1,
        hasBought: false,
        roleName: (s.player && s.player.name) || "道友",
        timeMs: Date.now()
      });
      saveAll();
      const out = [{
        name: "SCGuildBargainStoreBargainResp",
        obj: { Result: 0, BargainRecords: bargainRecordsObj(bs) }
      }, { name: "SCGuildBargainNewPriceNtf", obj: {} }];
      return out;
    },

    CSGuildBargainStoreBuyReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const roleId = roleIdOf(s);
      if (!g) return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2700, BuyItems: [] } }];
      const bs = ensureBargain(g);
      if (bs.buyers[String(roleId)]) {
        return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2703, BuyItems: [] } }];
      }
      if ((Number(bs.currPrice) || 0) >= (Number(bs.originPrice) || 0) || !bs.records.length) {
        return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2701, BuyItems: [] } }];
      }
      // 仅允许购买服务端每天配置的商品（ItemId 必须匹配且数量不超过配置上限），
      // 禁止客户端传入任意道具或超大数量低价套利。
      const serverItems = (bs.buyItems || []).map(function (it) {
        return {
          ItemId: Number(it && (it.ItemId || it.itemId)) || 0,
          Count: Math.max(1, Number(it && (it.Count || it.count)) || 1),
          DeadTime: Number(it && it.DeadTime) || 0
        };
      }).filter(function (it) { return it.ItemId > 0; });
      if (!serverItems.length) {
        return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2700, BuyItems: [] } }];
      }
      const reqItems = Array.isArray(body && body.BuyItems) ? body.BuyItems : [];
      const buyMap = {};
      if (!reqItems.length) {
        serverItems.forEach(function (it) { buyMap[String(it.ItemId)] = it.Count; });
      } else {
        for (let i = 0; i < reqItems.length; i++) {
          const raw = reqItems[i] || {};
          const iid = Number(raw.ItemId || raw.itemId) || 0;
          const cnt = Number(raw.Count || raw.count) || 0;
          const conf = serverItems.find(function (si) { return si.ItemId === iid; });
          if (!conf || !(iid > 0) || !(cnt > 0) || cnt > conf.Count) {
            return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2700, BuyItems: [] } }];
          }
          buyMap[String(iid)] = (Number(buyMap[String(iid)]) || 0) + cnt;
          if (buyMap[String(iid)] > conf.Count) {
            return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2700, BuyItems: [] } }];
          }
        }
      }
      const buyItems = Object.keys(buyMap).map(function (k) {
        return { ItemId: Number(k) || 0, Count: Number(buyMap[k]) || 0, DeadTime: 0 };
      }).filter(function (it) { return it.ItemId > 0 && it.Count > 0; });
      if (!buyItems.length) {
        return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2700, BuyItems: [] } }];
      }
      const price = Number(bs.currPrice) || 0;
      if (!(price > 0) || price >= (Number(bs.originPrice) || 0)) {
        return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2701, BuyItems: [] } }];
      }
      if ((Number(s.items["2"]) || 0) < price || !C.consumeItems(s, 2, price)) {
        return [{ name: "SCGuildBargainStoreBuyResp", obj: { Result: 2703, BuyItems: [] } }];
      }
      const granted = [];
      buyItems.forEach(function (it) {
        if (api.addItem) api.addItem(s, it.ItemId, it.Count);
        granted.push({ ItemId: it.ItemId, Count: it.Count, DeadTime: 0 });
      });
      bs.buyers[String(roleId)] = true;
      let rec = bs.records.find(function (r) { return Number(r.roleId) === roleId; });
      if (rec) rec.hasBought = true;
      else bs.records.push({ roleId: roleId, bargainCount: 0, hasBought: true, roleName: (s.player && s.player.name) || "道友", timeMs: Date.now() });
      saveAll();
      const out = [{
        name: "SCGuildBargainStoreBuyResp",
        obj: { Result: 0, BuyItems: granted }
      }];
      if (api.itemListPush) out.push(api.itemListPush(s));
      const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
      if (changed.length) saveAll();
      const push = changed.length && typeof api.taskChangedPush === "function" ? api.taskChangedPush(s, changed) : null;
      if (push) out.push(push);
      return out;
    },

    CSGuildBargainStoreFakeTimesReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const times = Math.max(0, Math.min(10, Number(body && body.FakeTimes) || 0));
      if (g) {
        const bs = ensureBargain(g);
        if (times > 0) {
          bs.fakeTimes = (Number(bs.fakeTimes) || 0) + times;
          const discount = Math.max(1, Math.floor((Number(bs.originPrice) || 1000) * 0.05));
          bs.currPrice = Math.max(1, (Number(bs.currPrice) || 1000) - discount * times);
          saveAll();
        }
      }
      return [{ name: "SCGuildBargainStoreFakeTimesResp", obj: { Result: 0 } }];
    },

    // ---------------- 仙门宝库（无专属 SC 回包：以真实背包状态 SC 帧反馈） ----------------
    CSGuildTreasureFetchListReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [api.itemListPush(s)];
      const t = ensureTreasure(g);
      const day = C.dayKey(nowSec());
      if (t.claimDay === day) {
        // 今日已领取过，禁止再次刷新列表刷道具。
        t.fetchList = [];
      } else if (t.fetchDay !== day || !t.fetchList.length) {
        t.fetchList = defaultTreasureItems(g);
        t.fetchDay = day;
        t.version = (Number(t.version) || 0) + 1;
        saveAll();
      }
      return [api.itemListPush(s)];
    },

    CSGuildTakeTreasureAllReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [api.itemListPush(s)];
      const t = ensureTreasure(g);
      const day = C.dayKey(nowSec());
      if (t.claimDay === day) return [api.itemListPush(s)];
      const list = (t.fetchList || []).slice();
      if (!list.length) return [api.itemListPush(s)];
      const items = [];
      list.forEach(function (it) {
        const iid = Number(it.ItemId) || 0;
        const num = Number(it.ItemNum) || 0;
        if (iid > 0 && num > 0) {
          if (api.addItem) api.addItem(s, iid, num);
          items.push({ ItemId: iid, ItemNum: num });
        }
      });
      t.fetchList = [];
      t.claimDay = day;
      saveAll();
      const out = [api.itemListPush(s)];
      return out;
    },

    CSGuildTakeBigTreasureReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [api.itemListPush(s)];
      const t = ensureTreasure(g);
      const roleId = roleIdOf(s);
      const day = C.dayKey(nowSec());
      if (t.bigClaimDay[String(roleId)] === day) return [api.itemListPush(s)];
      const lv = Math.max(1, Number(g.level) || 1);
      const items = [
        { ItemId: 2, ItemNum: 500 * lv },
        { ItemId: 80007, ItemNum: 1 },
        { ItemId: 62, ItemNum: 300 * lv }
      ];
      items.forEach(function (it) { if (api.addItem) api.addItem(s, it.ItemId, it.ItemNum); });
      t.bigClaimDay[String(roleId)] = day;
      saveAll();
      const out = [api.itemListPush(s)];
      return out;
    }
  };

  return { handlers: handlers };
}

function nextResetMs() {
  const d = new Date();
  d.setHours(6, 0, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}

module.exports = createGuildActivity;
