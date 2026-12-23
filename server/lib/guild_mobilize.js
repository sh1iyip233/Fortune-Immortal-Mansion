"use strict";
/*
 * 仙门动员（Guild Mobilize）：任务槽领取/放弃/刷新/加速/奖励、阶段奖励、
 * 个人/仙门排行、领取次数购买、赏赐宝库分配。
 */

function createGuildMobilize(api, C) {
  const store = api.store;
  const constVal = C.constVal;

  const OP_CLAIM = 1;
  const OP_ABANDON = 2;
  const OP_TASK_REWARD = 3;
  const OP_REFRESH = 4;
  const OP_SPEED_UP = 5;

  const SLOT_PENDING_CLAIM = 1;
  const SLOT_IN_PROGRESS = 2;
  const SLOT_COMPLETE_PENDING_REWARD = 3;
  const SLOT_EMPTY = 4;
  const SLOT_FINISHED = 5;

  function nowMs() { return Date.now(); }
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

  function commonTaskNum() {
    const n = Number(constVal("guild_mobilize_common_task", 24));
    return Number.isFinite(n) && n > 0 ? n : 24;
  }
  function personalTaskNum() {
    const n = Number(constVal("guild_mobilize_personal_task", 2));
    return Number.isFinite(n) && n > 0 ? n : 2;
  }
  function initialQuota() {
    const n = Number(constVal("guild_mobilize_initial_num", 8));
    return Number.isFinite(n) && n > 0 ? n : 8;
  }
  function dailyBuyLimit() {
    const n = Number(constVal("guild_cmobilize_daily_personal_limit", 4));
    return Number.isFinite(n) && n > 0 ? n : 4;
  }
  function refreshTimeMs() {
    const n = Number(constVal("guild_mobilize_refresh_time", 1800));
    return (Number.isFinite(n) && n > 0 ? n : 1800) * 1000;
  }
  function refreshCost() {
    return Math.max(0, Number(constVal("guild_cmobilize_refresh_cost", 100)) || 100);
  }
  function quickRefreshCost() {
    return Math.max(0, Number(constVal("guild_cmobilize_quickrefresh_cost", 100)) || 100);
  }
  function newMemberCdMs() {
    const n = Number(constVal("guild_mobilize_newmember_cd", 14400));
    return (Number.isFinite(n) && n > 0 ? n : 0) * 1000;
  }
  function buyCostByIndex(index) {
    // guild_cmobilize_daily_buy = [[1,0],[2,50],[3,100],[4,200]] -> 第 index 次购买的花费
    const raw = constVal("guild_cmobilize_daily_buy", []);
    if (Array.isArray(raw)) {
      const hit = raw.find(function (p) { return Array.isArray(p) && Number(p[0]) === Number(index); });
      if (hit) return Number(hit[1]) || 0;
    }
    return -1;
  }

  function taskCfg(taskCfgId) {
    const rows = C.table("guild_mobilize_tbguildmobilizetask");
    return rows.find(function (r) { return Number(r.id) === Number(taskCfgId); }) || null;
  }

  function poolRow(type, day) {
    const rows = C.table("guild_mobilize_tbguildmobilizetaskpool");
    return rows.find(function (r) { return Number(r.type) === Number(type) && Number(r.day) === Number(day); }) || null;
  }

  function activityDay() {
    // 活动持续 4 天（guild_mobilize_tbguildmobilizeactivity.time=4），按当日天数固定
    const d = new Date();
    const day = d.getDay();
    return (day >= 1 && day <= 4) ? day : 1;
  }

  function ensureMobilize(g) {
    if (!g) return null;
    if (!g.mobilize || typeof g.mobilize !== "object") g.mobilize = {};
    const m = g.mobilize;
    const day = activityDay();
    if (!m.commonTasks || !Array.isArray(m.commonTasks) || m.day !== day) {
      const prevCommon = m.commonTasks;
      m.day = day;
      m.commonTasks = [];
      const pr = poolRow(1, day) || poolRow(1, 1);
      const taskList = pr && Array.isArray(pr.guild_task) ? pr.guild_task : [];
      const limit = Math.min(commonTaskNum(), taskList.length || commonTaskNum());
      for (let i = 0; i < limit; i++) {
        const cfgId = Number(taskList[i]) || 0;
        const cfg = taskCfg(cfgId);
        if (!cfg) continue;
        // 保留上一天同槽位已领取任务进度
        let old = null;
        if (Array.isArray(prevCommon)) {
          old = prevCommon.find(function (x) { return Number(x.index) === i && Number(x.taskType) === 1; });
        }
        m.commonTasks.push({
          taskUid: (Number(g.id) || 1) * 100000 + i + 1,
          taskCfgId: cfgId,
          index: i,
          taskType: 1,
          state: old && old.taskCfgId === cfgId ? Number(old.state) : SLOT_PENDING_CLAIM,
          progress: old && old.taskCfgId === cfgId ? Number(old.progress) || 0 : 0,
          deadlineMs: old && old.taskCfgId === cfgId ? Number(old.deadlineMs) || 0 : 0,
          claimRoleId: old && old.taskCfgId === cfgId ? Number(old.claimRoleId) || 0 : 0,
          nextRefreshAfterMs: 0
        });
      }
    }
    if (!m.players || typeof m.players !== "object") m.players = {};
    if (!Number.isFinite(Number(m.guildScore))) m.guildScore = 0;
    if (!m.vault || typeof m.vault !== "object") m.vault = { assigned: {}, records: {} };
    if (!m.vault.assigned || typeof m.vault.assigned !== "object") m.vault.assigned = {};
    if (!m.vault.records || typeof m.vault.records !== "object") m.vault.records = {};
    return m;
  }

  function playerState(g, s, m) {
    const roleId = roleIdOf(s);
    const key = String(roleId);
    if (!m.players[key]) {
      m.players[key] = {
        score: 0,
        tasks: null,
        claimedStageIds: [],
        quotaDay: "",
        claimedToday: 0,
        boughtToday: 0
      };
    }
    const p = m.players[key];
    const day = C.dayKey(nowSec());
    if (p.quotaDay !== day) {
      p.quotaDay = day;
      p.claimedToday = 0;
      p.boughtToday = 0;
    }
    if (!Array.isArray(p.claimedStageIds)) p.claimedStageIds = [];
    if (!Number.isFinite(Number(p.score))) p.score = 0;
    if (!Array.isArray(p.tasks)) {
      p.tasks = [];
      const dayNum = activityDay();
      let uidBase = ((Number(g.id) || 1) * 100000) + 50000 + (roleId % 1000) * 100;
      const perPool = poolRow(2, dayNum) || poolRow(2, 1);
      const perTasks = perPool && Array.isArray(perPool.guild_task) ? perPool.guild_task : [];
      const personalCount = Math.min(personalTaskNum(), perTasks.length || personalTaskNum());
      for (let i = 0; i < personalCount; i++) {
        const cfgId = Number(perTasks[i]) || 0;
        const cfg = taskCfg(cfgId);
        if (!cfg) continue;
        p.tasks.push({
          taskUid: uidBase + i + 1,
          taskCfgId: cfgId,
          index: i,
          taskType: 2,
          state: SLOT_PENDING_CLAIM,
          progress: 0,
          deadlineMs: 0,
          claimRoleId: 0,
          nextRefreshAfterMs: 0
        });
      }
      // 第 4 天的协作/固定任务（当前活动日存在对应池配置时追加）
      [[3, 0], [4, 0]].forEach(function (pair, k) {
        const type = pair[0];
        const pr = poolRow(type, activityDay());
        if (!pr || !Array.isArray(pr.guild_task) || !pr.guild_task.length) return;
        const cfgId = Number(pr.guild_task[0]) || 0;
        const cfg = taskCfg(cfgId);
        if (!cfg) return;
        p.tasks.push({
          taskUid: uidBase + 500 + k,
          taskCfgId: cfgId,
          index: 0,
          taskType: type,
          state: SLOT_PENDING_CLAIM,
          progress: 0,
          deadlineMs: 0,
          claimRoleId: 0,
          nextRefreshAfterMs: 0
        });
      });
    }
    return p;
  }

  function totalQuota(p) {
    return initialQuota() + (Number(p.boughtToday) || 0);
  }
  function remainingQuota(p) {
    return Math.max(0, totalQuota(p) - (Number(p.claimedToday) || 0));
  }

  function autoAdvance(slot, now) {
    if (Number(slot.state) === SLOT_IN_PROGRESS && Number(slot.deadlineMs) > 0 && now >= Number(slot.deadlineMs)) {
      slot.state = SLOT_COMPLETE_PENDING_REWARD;
      slot.progress = 1;
      return true;
    }
    return false;
  }

  function slotsFor(g, s, m) {
    const p = playerState(g, s, m);
    const now = nowMs();
    m.commonTasks.forEach(function (slot) { autoAdvance(slot, now); });
    p.tasks.forEach(function (slot) { autoAdvance(slot, now); });
    return m.commonTasks.concat(p.tasks);
  }

  function slotObj(g, s, slot) {
    const cfg = taskCfg(slot.taskCfgId);
    return {
      TaskUid: Number(slot.taskUid) || 0,
      TaskCfgId: Number(slot.taskCfgId) || 0,
      Index: Number(slot.index) || 0,
      TaskType: Number(slot.taskType) || 0,
      State: Number(slot.state) || 0,
      Progress: Number(slot.progress) || 0,
      DeadlineMs: Number(slot.deadlineMs) || 0,
      ClaimRole: Number(slot.claimRoleId) > 0 ? C.memberSimple(g, slot.claimRoleId, s) : {},
      NextRefreshAfterMs: Number(slot.nextRefreshAfterMs) || 0,
      IsCrossDayDDL: false,
      _cfg: cfg
    };
  }

  function stripSlotPrivate(obj) {
    if (obj && obj._cfg) delete obj._cfg;
    return obj;
  }

  function nextPoolTask(type, day, currentCfgId, seed) {
    const poolType = type === 2 ? 2 : type || 1;
    const pr = poolRow(poolType, day) || poolRow(1, 1);
    const list = pr && Array.isArray(pr.guild_task) ? pr.guild_task : [];
    if (!list.length) return currentCfgId;
    let idx = list.findIndex(function (id) { return Number(id) === Number(currentCfgId); });
    idx = (idx + 1 + (Number(seed) % Math.max(1, list.length - 1))) % list.length;
    if (idx < 0) idx = 0;
    return Number(list[idx]) || currentCfgId;
  }

  function findSlot(g, s, m, body) {
    const ident = (body && body.Slot) || {};
    const uid = Number(ident.TaskUid) || 0;
    const type = Number(ident.TaskType) || 0;
    const index = Number(ident.Index);
    const all = m.commonTasks.concat(playerState(g, s, m).tasks);
    if (uid > 0) {
      const hit = all.find(function (sl) { return Number(sl.taskUid) === uid; });
      if (hit) return hit;
    }
    return all.find(function (sl) {
      if (type && Number(sl.taskType) !== type) return false;
      return Number(sl.index) === index;
    }) || null;
  }

  function grantToRole(roleId, items) {
    if (!roleId || !items || !items.length) return;
    const selfId = api.currentRoleId ? api.currentRoleId() : 0; // optional
    if (api.addItem && (api.currentState && false)) return;
    if (typeof api.applyToOtherPlayer === "function") {
      api.applyToOtherPlayer(roleId, function (st) {
        items.forEach(function (it) { if (api.addItem) api.addItem(st, it.ItemId, it.ItemNum); });
      });
    }
  }

  function grantRewardIdToPlayer(s, rewardId) {
    if (!(rewardId > 0)) return [];
    const items = C.config.rewardItems ? C.config.rewardItems(rewardId) : [];
    const granted = [];
    (items || []).forEach(function (it) {
      const iid = Number(it.ItemId);
      const num = Number(it.ItemNum);
      if (iid > 0 && num > 0) {
        if (api.addItem) api.addItem(s, iid, num);
        granted.push({ ItemId: iid, ItemNum: num });
      }
    });
    return granted;
  }

  function guildSimpleInfo(g, s, rank, score) {
    return {
      GuildId: Number(g.id) || 0,
      GuildName: g.name || "",
      GuildFlagId: Number(g.flag) || 1,
      GuildFlagColor: Number(g.flagColor) || 0,
      GuildSimpleName: g.simpleName || String(g.name || "").slice(0, 2),
      ServerId: Number(s && s.player && s.player.serverId) || 1,
      OrgServerId: Number(s && s.player && s.player.serverId) || 1,
      GuildLevel: Number(g.level) || 1,
      GuildSect: Number(g.sectId) || 0,
      GuildBannerColor: Number(g.bannerColor) || 0,
      CombatScore: Number(g.combat) || 0,
      Score: Number(score) || 0,
      Rank: Number(rank) || 1
    };
  }

  function mobilizeInfoObj(g, s, m, p) {
    const now = nowMs();
    const slots = slotsFor(g, s, m).map(function (sl) { return stripSlotPrivate(slotObj(g, s, sl)); });
    const members = membersOf(g, s);
    // 个人排行
    const personalRows = members.map(function (mm) {
      const rid = Number(mm.roleId) || 0;
      const ps = m.players[String(rid)];
      return { roleId: rid, score: ps ? Number(ps.score) || 0 : 0 };
    }).sort(function (a, b) { return b.score - a.score; });
    const personalRank = Math.max(1, personalRows.findIndex(function (r) { return r.roleId === roleIdOf(s); }) + 1);
    // 仙门排行
    const guilds = typeof api.allGuilds === "function" ? api.allGuilds() : [g];
    const guildRows = guilds.map(function (gg) {
      const mm = gg.mobilize || {};
      return { g: gg, score: Number(mm.guildScore) || 0 };
    }).sort(function (a, b) { return b.score - a.score; });
    const guildRank = Math.max(1, guildRows.findIndex(function (r) { return Number(r.g.id) === Number(g.id); }) + 1);
    const joinMs = (function () {
      const me = members.find(function (mm) { return Number(mm.roleId) === roleIdOf(s); });
      return me ? Number(me.joinTimestamp) || 0 : 0;
    })();
    const cdEndSec = joinMs > 0 ? Math.floor((joinMs + newMemberCdMs()) / 1000) : 0;
    const assignedAny = Object.keys(m.vault.assigned || {}).some(function (tierId) {
      return (m.vault.assigned[tierId] || []).indexOf(roleIdOf(s)) >= 0;
    });
    return {
      GuildUnlocked: true,
      JoinCooldownEndSec: cdEndSec,
      PersonalScore: Number(p.score) || 0,
      GuildScore: Number(m.guildScore) || 0,
      PersonalRank: personalRank,
      GuildRank: guildRank,
      RemainingClaimQuota: remainingQuota(p),
      BoughtQuotaToday: Number(p.boughtToday) || 0,
      Taskes: slots,
      ClaimedPersonalStageIds: p.claimedStageIds.slice(),
      VaultReceived: assignedAny,
      TotalClaimQuota: totalQuota(p)
    };
  }

  const handlers = {
    CSGuildMobilizeInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) {
        return [{
          name: "SCGuildMobilizeInfoResp",
          obj: {
            GuildUnlocked: false, JoinCooldownEndSec: 0, PersonalScore: 0, GuildScore: 0,
            PersonalRank: 0, GuildRank: 0, RemainingClaimQuota: 0, BoughtQuotaToday: 0,
            Taskes: [], ClaimedPersonalStageIds: [], VaultReceived: false, TotalClaimQuota: 0
          }
        }];
      }
      const m = ensureMobilize(g);
      const p = playerState(g, s, m);
      saveAll();
      return [{ name: "SCGuildMobilizeInfoResp", obj: mobilizeInfoObj(g, s, m, p) }];
    },

    CSGuildMobilizeTaskOpReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const op = Number(body && body.Op) || 0;
      if (!g) return [{ name: "SCGuildMobilizeTaskSlotNtf", obj: { TaskSlot: [], Op: op } }];
      const m = ensureMobilize(g);
      const p = playerState(g, s, m);
      const now = nowMs();
      const roleId = roleIdOf(s);
      const slot = findSlot(g, s, m, body);
      if (!slot) {
        // 没有任何可操作槽位，返回空更新保持客户端回调闭环
        return [{ name: "SCGuildMobilizeTaskSlotNtf", obj: { TaskSlot: [], Op: op } }];
      }
      autoAdvance(slot, now);
      const cfg = taskCfg(slot.taskCfgId);
      if (op === OP_CLAIM) {
        if (Number(slot.state) === SLOT_PENDING_CLAIM && remainingQuota(p) > 0) {
          if (Number(slot.taskType) !== 1 || !Number(slot.claimRoleId)) {
            slot.state = SLOT_IN_PROGRESS;
            slot.claimRoleId = roleId;
            slot.progress = 0;
            const dur = Math.max(1, Number(cfg && cfg.time) || 3600) * 1000;
            slot.deadlineMs = now + dur;
            slot.nextRefreshAfterMs = 0;
            p.claimedToday = (Number(p.claimedToday) || 0) + 1;
            saveAll();
          }
        }
      } else if (op === OP_ABANDON) {
        if (Number(slot.taskType) === 1 && Number(slot.claimRoleId) && Number(slot.claimRoleId) !== roleId) {
          // 他人的公共任务不能放弃
        } else if (Number(slot.state) === SLOT_PENDING_CLAIM || Number(slot.state) === SLOT_IN_PROGRESS || Number(slot.state) === SLOT_COMPLETE_PENDING_REWARD) {
          slot.state = SLOT_EMPTY;
          slot.claimRoleId = 0;
          slot.deadlineMs = 0;
          slot.progress = 0;
          slot.nextRefreshAfterMs = now + refreshTimeMs();
          saveAll();
        }
      } else if (op === OP_REFRESH) {
        if (Number(slot.state) === SLOT_EMPTY || Number(slot.state) === SLOT_FINISHED) {
          const cost = refreshCost();
          if (cost <= 0 || C.hasItems(s, 2, cost)) {
            if (cost > 0) C.consumeItems(s, 2, cost);
            const newCfgId = nextPoolTask(slot.taskType, activityDay(), slot.taskCfgId, now + slot.index);
            slot.taskCfgId = newCfgId;
            slot.state = SLOT_PENDING_CLAIM;
            slot.claimRoleId = 0;
            slot.deadlineMs = 0;
            slot.progress = 0;
            slot.nextRefreshAfterMs = 0;
            slot.taskUid = (Number(slot.taskUid) || 1) + 100000000;
            saveAll();
          }
        }
      } else if (op === OP_SPEED_UP) {
        if (Number(slot.state) === SLOT_IN_PROGRESS && Number(slot.deadlineMs) > now) {
          const cost = quickRefreshCost();
          if (cost <= 0 || C.hasItems(s, 2, cost)) {
            if (cost > 0) C.consumeItems(s, 2, cost);
            slot.deadlineMs = now;
            autoAdvance(slot, now);
            saveAll();
          }
        }
      } else if (op === OP_TASK_REWARD) {
        const canClaim = Number(slot.state) === SLOT_COMPLETE_PENDING_REWARD ||
          (Number(slot.state) === SLOT_IN_PROGRESS && Number(slot.deadlineMs) > 0 && now >= Number(slot.deadlineMs));
        if (canClaim) {
          if (Number(slot.taskType) === 1 && Number(slot.claimRoleId) && Number(slot.claimRoleId) !== roleId) {
            // 只能领取自己认领的公共任务奖励
          } else {
            const person = Number(cfg && cfg.person_point) || 0;
            const alliance = Number(cfg && cfg.alliance_point) || 0;
            p.score = (Number(p.score) || 0) + person;
            m.guildScore = (Number(m.guildScore) || 0) + alliance;
            slot.state = SLOT_FINISHED;
            slot.progress = 1;
            slot.claimRoleId = roleId;
            saveAll();
          }
        }
      }
      const out = {
        TaskSlot: [stripSlotPrivate(slotObj(g, s, slot))],
        Op: op
      };
      const frames = [{ name: "SCGuildMobilizeTaskSlotNtf", obj: out }];
      if (api.itemListPush) frames.push(api.itemListPush(s));
      return frames;
    },

    CSGuildMobilizeClaimStageRewardReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const stageId = Number(body && body.StageId) || 0;
      if (!g) return [{ name: "SCGuildMobilizeClaimStageRewardResp", obj: { ClaimedStageIds: [], Rewards: [] } }];
      const m = ensureMobilize(g);
      const p = playerState(g, s, m);
      const rows = C.table("guild_mobilize_tbguildmobilizestagereward");
      const row = rows.find(function (r) { return Number(r.id) === stageId; });
      let rewards = [];
      if (row && p.claimedStageIds.indexOf(stageId) < 0 && Number(p.score) >= Number(row.personal_point)) {
        rewards = grantRewardIdToPlayer(s, Number(row.personal_reward) || 0);
        p.claimedStageIds.push(stageId);
        saveAll();
      }
      const out = [{
        name: "SCGuildMobilizeClaimStageRewardResp",
        obj: { ClaimedStageIds: p.claimedStageIds.slice(), Rewards: rewards }
      }];
      if (rewards.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildMobilizeGuildRankReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const guilds = typeof api.allGuilds === "function" ? api.allGuilds() : [];
      const rows = guilds.map(function (gg) {
        const mm = ensureMobilize(gg);
        return { g: gg, score: Number(mm && mm.guildScore) || 0 };
      });
      rows.sort(function (a, b) { return b.score - a.score; });
      const list = rows.map(function (r, i) { return guildSimpleInfo(r.g, s, i + 1, r.score); });
      const selfRow = rows.find(function (r) { return g && Number(r.g.id) === Number(g.id); });
      return [{
        name: "SCGuildMobilizeGuildRankResp",
        obj: {
          RankList: list,
          SelfRank: selfRow ? guildSimpleInfo(selfRow.g, s, rows.indexOf(selfRow) + 1, selfRow.score) : {}
        }
      }];
    },

    CSGuildMobilizePersonalRankReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGuildMobilizePersonalRankResp", obj: { RankList: [], SelfRank: {} } }];
      const m = ensureMobilize(g);
      const members = membersOf(g, s);
      const rows = members.map(function (mm) {
        const rid = Number(mm.roleId) || 0;
        const ps = m.players[String(rid)];
        return { roleId: rid, score: ps ? Number(ps.score) || 0 : 0, simple: C.memberSimple(g, rid, s) };
      });
      rows.sort(function (a, b) { return b.score - a.score; });
      rows.forEach(function (r, i) {
        r.simple.Score = r.score;
        r.simple.Rank = i + 1;
      });
      const self = rows.find(function (r) { return r.roleId === roleIdOf(s); });
      return [{
        name: "SCGuildMobilizePersonalRankResp",
        obj: {
          RankList: rows.map(function (r) { return r.simple; }),
          SelfRank: self ? self.simple : C.memberSimple(g, roleIdOf(s), s)
        }
      }];
    },

    CSGuildMobilizeBuyQuotaReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const buyCount = Math.max(1, Math.min(dailyBuyLimit(), Number(body && body.BuyCount) || 1));
      if (!g) return [{ name: "SCGuildMobilizeBuyQuotaResp", obj: { RemainingClaimQuota: 0, BoughtQuotaToday: 0 } }];
      const m = ensureMobilize(g);
      const p = playerState(g, s, m);
      let bought = 0;
      for (let i = 0; i < buyCount; i++) {
        const nextIndex = (Number(p.boughtToday) || 0) + 1;
        if (nextIndex > dailyBuyLimit()) break;
        const cost = buyCostByIndex(nextIndex);
        if (cost < 0) break;
        if (cost > 0 && !C.hasItems(s, 2, cost)) break;
        if (cost > 0) C.consumeItems(s, 2, cost);
        p.boughtToday = (Number(p.boughtToday) || 0) + 1;
        bought++;
      }
      if (bought) saveAll();
      return [{
        name: "SCGuildMobilizeBuyQuotaResp",
        obj: {
          RemainingClaimQuota: remainingQuota(p),
          BoughtQuotaToday: Number(p.boughtToday) || 0
        }
      }];
    },

    // ---------------- 赏赐宝库 ----------------
    CSGuildMobilizeVaultDataReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const rows = C.table("guild_mobilize_tbguildmobilizetreasury");
      if (!g) return [{ name: "SCGuildMobilizeVaultDataResp", obj: { RemainingSlots: [] } }];
      const m = ensureMobilize(g);
      const remaining = rows.map(function (r) {
        const tid = Number(r.id) || 0;
        const used = (m.vault.assigned[String(tid)] || []).length;
        return { TierId: tid, RemainingSlots: Math.max(0, (Number(r.num) || 0) - used) };
      });
      saveAll();
      return [{ name: "SCGuildMobilizeVaultDataResp", obj: { RemainingSlots: remaining } }];
    },

    CSGuildMobilizeVaultQueryAssignInfoReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      if (!g) return [{ name: "SCGuildMobilizeVaultQueryAssignInfoResp", obj: { UnassignedRoles: [], AssignedRoles: [] } }];
      const m = ensureMobilize(g);
      const assignedSet = new Set();
      Object.keys(m.vault.assigned).forEach(function (tid) {
        (m.vault.assigned[tid] || []).forEach(function (rid) { assignedSet.add(Number(rid)); });
      });
      const members = membersOf(g, s);
      const unassigned = [];
      const assigned = [];
      members.forEach(function (mm) {
        const rid = Number(mm.roleId) || 0;
        const simple = C.memberSimple(g, rid, s);
        if (assignedSet.has(rid)) assigned.push(simple);
        else unassigned.push(simple);
      });
      return [{
        name: "SCGuildMobilizeVaultQueryAssignInfoResp",
        obj: { UnassignedRoles: unassigned, AssignedRoles: assigned }
      }];
    },

    CSGuildMobilizeVaultAssignReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const tierId = Number(body && body.TierId) || 0;
      const targets = Array.isArray(body && body.TargetRoleId) ? body.TargetRoleId.map(Number).filter(function (n) { return n > 0; }) : [];
      const fail = { TargetRoleId: [], TierId: tierId, RemainingSlots: 0 };
      if (!g || !tierId || !targets.length) {
        return [{ name: "SCGuildMobilizeVaultAssignResp", obj: fail }];
      }
      const m = ensureMobilize(g);
      const rows = C.table("guild_mobilize_tbguildmobilizetreasury");
      const row = rows.find(function (r) { return Number(r.id) === tierId; });
      if (!row) return [{ name: "SCGuildMobilizeVaultAssignResp", obj: fail }];
      const key = String(tierId);
      if (!Array.isArray(m.vault.assigned[key])) m.vault.assigned[key] = [];
      if (!Array.isArray(m.vault.records[key])) m.vault.records[key] = [];
      const maxNum = Math.max(0, Number(row.num) || 0);
      const accepted = [];
      const rewardItems = C.config.rewardItems ? C.config.rewardItems(Number(row.reward) || 0) : [];
      const roleId = roleIdOf(s);
      const selfAssigned = [];
      targets.forEach(function (rid) {
        if (m.vault.assigned[key].length >= maxNum) return;
        if (m.vault.assigned[key].indexOf(rid) >= 0) return;
        if (!membersOf(g, s).some(function (mm) { return Number(mm.roleId) === rid; })) return;
        m.vault.assigned[key].push(rid);
        m.vault.records[key].unshift({ roleId: rid, timeSec: nowSec() });
        accepted.push(rid);
        if (rid === roleId) {
          (rewardItems || []).forEach(function (it) {
            if (api.addItem) api.addItem(s, Number(it.ItemId), Number(it.ItemNum));
            selfAssigned.push({ ItemId: Number(it.ItemId), ItemNum: Number(it.ItemNum) });
          });
        } else if (typeof api.applyToOtherPlayer === "function") {
          api.applyToOtherPlayer(rid, function (st) {
            (rewardItems || []).forEach(function (it) {
              if (api.addItem) api.addItem(st, Number(it.ItemId), Number(it.ItemNum));
            });
            st.mobilizeVaultReward = { tierId: tierId, timeSec: nowSec() };
          });
        }
      });
      if (accepted.length) saveAll();
      const remaining = Math.max(0, maxNum - m.vault.assigned[key].length);
      const out = [{
        name: "SCGuildMobilizeVaultAssignResp",
        obj: { TargetRoleId: accepted, TierId: tierId, RemainingSlots: remaining }
      }];
      out.push({
        name: "SCGuildMobilizeVaultAssignNtf",
        obj: { TierId: tierId, Rewards: selfAssigned }
      });
      if (selfAssigned.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildMobilizeVaultAssignRecordReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const tierId = Number(body && body.TierId) || 0;
      if (!g) return [{ name: "SCGuildMobilizeVaultAssignRecordResp", obj: { Records: [] } }];
      const m = ensureMobilize(g);
      const list = m.vault.records[String(tierId)] || [];
      return [{
        name: "SCGuildMobilizeVaultAssignRecordResp",
        obj: {
          Records: list.map(function (r) {
            return {
              RewardedPlayerInfo: C.memberSimple(g, r.roleId, s),
              AssignTimeSec: Number(r.timeSec) || 0
            };
          })
        }
      }];
    }
  };

  return { handlers: handlers };
}

module.exports = createGuildMobilize;
