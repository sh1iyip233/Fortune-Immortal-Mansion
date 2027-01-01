"use strict";
/*
 * 魔灾（GvG 除魔 / 魔灾妖兽 / 仙门讨伐）核心协议实现。
 *
 * 覆盖协议：
 *   CSGvgMoZaiInfoReq / CSGvgMoZaiRoleSelfInfoQueryReq / CSGvgMoZaiGuildInfoQueryReq /
 *   CSGvgMoZaiNestChooseLevelReq / CSGvgMoZaiNestTryRefreshReq /
 *   CSGvgMoZaiNestClaimRewardReq / CSGvgMoZaiBossSpawnReq /
 *   CSGvgMoZaiBossPreConditionInfoQueryReq
 *
 * 配置表：gvg_monster_invasion_tbbosscfg / tbmonsterinvasionclientreward /
 *        tbmonsterinvasionconstant / tbmonsterinvasionrankreward
 * 跨账号状态落在 world_state.mozai；角色个人进度落在 s.cross.mozai。
 */

function createMozai(api, C) {
  const store = api.store;
  const BOSS_TTL_MS = 24 * 3600 * 1000;

  function mozaiWorld() {
    const w = C.world.data();
    if (!w.mozai || typeof w.mozai !== "object") {
      w.mozai = { id: 1, startTimeMs: Math.floor(Date.now() / 1000), roles: {}, guilds: {} };
    }
    const mz = w.mozai;
    if (!Number.isFinite(Number(mz.id)) || Number(mz.id) <= 0) mz.id = 1;
    if (!Number.isFinite(Number(mz.startTimeMs)) || Number(mz.startTimeMs) <= 0) mz.startTimeMs = Math.floor(Date.now() / 1000);
    if (!mz.roles || typeof mz.roles !== "object") mz.roles = {};
    if (!mz.guilds || typeof mz.guilds !== "object") mz.guilds = {};
    return mz;
  }

  function bossRows() {
    return C.table("gvg_monster_invasion_tbbosscfg").slice().sort(function (a, b) { return C.num(a.id) - C.num(b.id); });
  }

  function clientRewardRows() {
    return C.table("gvg_monster_invasion_tbmonsterinvasionclientreward").slice().sort(function (a, b) { return C.num(a.key) - C.num(b.key); });
  }

  function invasionConst() {
    const rows = C.table("gvg_monster_invasion_tbmonsterinvasionconstant");
    return rows[0] || {};
  }

  function bossRowByIdOrLv(idOrLv) {
    const v = C.num(idOrLv);
    if (!(v > 0)) return null;
    const rows = bossRows();
    return rows.find(function (r) { return C.num(r.id) === v; }) ||
      rows.find(function (r) { return C.num(r.monster_lv) === v; }) || null;
  }

  function roleState(s) {
    const st = C.ensureCross(s, "mozai", function () { return {}; });
    if (!Number.isFinite(Number(st.passedLevel)) || Number(st.passedLevel) < 0) st.passedLevel = 0;
    if (!Number.isFinite(Number(st.curHardLevel)) || Number(st.curHardLevel) < 1) st.curHardLevel = 1;
    if (!Array.isArray(st.gainedRewardIds)) st.gainedRewardIds = [];
    if (!Array.isArray(st.cleanedSeqIds)) st.cleanedSeqIds = [];
    if (!Number.isFinite(Number(st.chosenLevel))) st.chosenLevel = 0;
    if (!st.nestDay) st.nestDay = "";
    if (!Number.isFinite(Number(st.nestRefreshCount))) st.nestRefreshCount = 0;
    if (!st.lastNest || typeof st.lastNest !== "object") st.lastNest = null;
    return st;
  }

  function ensureRoleDaily(st, nowMs) {
    const day = C.todayKey(nowMs);
    if (st.nestDay !== day) {
      st.nestDay = day;
      st.nestRefreshCount = 0;
      return true;
    }
    return false;
  }

  function syncRoleToWorld(s, st) {
    const mz = mozaiWorld();
    const rid = C.roleIdOf(s);
    if (!(rid > 0)) return;
    mz.roles[String(rid)] = {
      roleId: rid,
      name: (s.player && s.player.name) || ("道友" + rid),
      serverId: C.serverIdOf(s),
      guildId: s.guild ? C.num(s.guild.id) : 0,
      passedLevel: C.num(st.passedLevel),
      curHardLevel: C.num(st.curHardLevel, 1) || 1,
      chosenLevel: C.num(st.chosenLevel),
      gainedRewardIds: st.gainedRewardIds.map(C.num),
      cleanedSeqIds: st.cleanedSeqIds.map(C.num),
      updatedAtMs: C.nowMs()
    };
  }

  function roleStateFromEntry(entry) {
    if (!entry || !entry.state) return null;
    const cross = entry.state.cross;
    return cross && cross.mozai && typeof cross.mozai === "object" ? cross.mozai : null;
  }

  function guildMemberPositions(s) {
    const map = {};
    const g = s.guild || (s.guild && s.guild.id && typeof api.guildById === "function" ? api.guildById(s.guild.id) : null);
    if (!g) return map;
    if (Array.isArray(g.members)) {
      g.members.forEach(function (m) {
        const rid = C.num(m && m.roleId);
        if (rid > 0) map[rid] = C.num(m.position);
      });
    }
    if (C.num(g.presidentRoleId) > 0) map[C.num(g.presidentRoleId)] = 1;
    return map;
  }

  function canManageGuild(s) {
    if (!s.guild) return false;
    const rid = C.roleIdOf(s);
    const live = typeof api.guildById === "function" && C.num(s.guild.id) ? api.guildById(C.num(s.guild.id)) : null;
    const g = live || s.guild;
    if (C.num(g.presidentRoleId) === rid) return true;
    const posMap = guildMemberPositions(s);
    const pos = C.num(posMap[String(rid)]);
    return pos === 1 || pos === 5;
  }

  function guildStateFor(s) {
    const mz = mozaiWorld();
    const gid = s.guild ? C.num(s.guild.id) : 0;
    if (!(gid > 0)) return null;
    const key = String(gid);
    if (!mz.guilds[key] || typeof mz.guilds[key] !== "object") {
      mz.guilds[key] = {
        guildId: gid,
        passedLevel: 0,
        curHardLevel: 1,
        finishedNum: 0,
        openedBossLevels: [],
        finishedBossLevels: [],
        spawned: [],
        leftBloodPercent: 100,
        hideTimeMs: 0,
        bossGridX: 0,
        bossGridY: 0,
        bossLevel: 0
      };
    }
    const gs = mz.guilds[key];
    if (!Array.isArray(gs.openedBossLevels)) gs.openedBossLevels = [];
    if (!Array.isArray(gs.finishedBossLevels)) gs.finishedBossLevels = [];
    if (!Array.isArray(gs.spawned)) gs.spawned = [];
    if (!Number.isFinite(Number(gs.passedLevel)) || Number(gs.passedLevel) < 0) gs.passedLevel = 0;
    if (!Number.isFinite(Number(gs.curHardLevel)) || Number(gs.curHardLevel) < 1) gs.curHardLevel = 1;
    if (!Number.isFinite(Number(gs.finishedNum)) || Number(gs.finishedNum) < 0) gs.finishedNum = 0;
    if (!Number.isFinite(Number(gs.leftBloodPercent))) gs.leftBloodPercent = 100;
    return gs;
  }

  function guildSummaryFor(s) {
    const gs = guildStateFor(s);
    if (!gs) return null;
    const now = C.nowMs();
    // 清理已消失的仙门魔灾 Boss
    gs.spawned = gs.spawned.filter(function (b) { return b && C.num(b.hideTimeMs) > now; });
    const gid = C.num(gs.guildId);
    const counts = {};
    const rows = bossRows();
    const ridSelf = C.roleIdOf(s);
    const positions = guildMemberPositions(s);
    const roleFinishes = {};

    const addRoleFinish = function (rid, info) {
      if (!(rid > 0) || !info) return;
      if (gid > 0 && positions && Object.keys(positions).length > 0) {
        if (positions[String(rid)] === undefined && rid !== ridSelf) return;
      }
      const seqs = Array.isArray(info.cleanedSeqIds) ? info.cleanedSeqIds.map(C.num) : [];
      const passed = C.num(info.passedLevel);
      const maxSeq = passed > 0 ? passed : (seqs.length ? Math.max.apply(null, seqs) : 0);
      if (maxSeq > 0) roleFinishes[String(rid)] = maxSeq;
    };

    // 读取本机角色存档中的魔灾进度
    C.realRoles().forEach(function (r) {
      const rSt = roleStateFromEntry(r);
      if (!rSt) return;
      if (C.num(r.guildId) !== gid) return;
      addRoleFinish(C.num(r.roleId), rSt);
    });
    // 合并世界镜像进度（优先使用角色真实当前仙门归属，避免迁服/退盟后的陈旧镜像）
    Object.keys(mozaiWorld().roles).forEach(function (ridKey) {
      const info = mozaiWorld().roles[ridKey];
      if (!info) return;
      const realEntry = typeof api.realRoleById === "function" ? api.realRoleById(C.num(ridKey)) : null;
      const actualGuildId = realEntry && realEntry.state
        ? (realEntry.state.guild ? C.num(realEntry.state.guild.id) : 0)
        : C.num(info.guildId);
      if (actualGuildId !== gid) return;
      const prev = roleFinishes[ridKey] || 0;
      const val = Math.max(C.num(info.passedLevel), prev);
      if (val > 0) roleFinishes[ridKey] = val;
    });
    if (s.guild && ridSelf > 0) {
      const selfSt = roleState(s);
      const val = Math.max(C.num(selfSt.passedLevel), 0);
      if (val > 0) roleFinishes[String(ridSelf)] = Math.max(val, roleFinishes[String(ridSelf)] || 0);
    }

    let totalFinished = 0;
    Object.keys(roleFinishes).forEach(function (rk) {
      const lv = roleFinishes[rk];
      totalFinished += 1;
      rows.forEach(function (row) {
        const bid = C.num(row.id);
        if (lv >= bid) counts[String(bid)] = C.num(counts[String(bid)]) + 1;
      });
    });
    gs.finishedNum = totalFinished;
    if (totalFinished > gs.passedLevel && rows.length) {
      let maxPassed = 0;
      Object.keys(roleFinishes).forEach(function (rk) { maxPassed = Math.max(maxPassed, roleFinishes[rk]); });
      gs.passedLevel = Math.min(C.num(rows[rows.length - 1].id, maxPassed), maxPassed);
    }
    const activeBoss = gs.spawned.length ? gs.spawned[gs.spawned.length - 1] : null;
    if (activeBoss) {
      gs.leftBloodPercent = C.num(activeBoss.leftBloodPercent, 100);
      gs.hideTimeMs = C.num(activeBoss.hideTimeMs);
      gs.bossGridX = C.num(activeBoss.posX);
      gs.bossGridY = C.num(activeBoss.posY);
      gs.bossLevel = C.num(activeBoss.level);
    }
    return {
      OpenedBossLevels: gs.openedBossLevels.map(C.num),
      FinishedBossLevels: gs.finishedBossLevels.map(C.num),
      SpawnedPosX: gs.spawned.map(function (b) { return C.num(b.posX); }),
      SpawnedPosY: gs.spawned.map(function (b) { return C.num(b.posY); }),
      BossMatchCondRoleCount: counts,
      PassedLevel: C.num(gs.passedLevel),
      CurHardLevel: C.num(gs.curHardLevel, 1) || 1,
      FinishedNum: C.num(gs.finishedNum),
      LeftBloodPercent: C.num(gs.leftBloodPercent, 100),
      HideTimeMs: C.num(gs.hideTimeMs),
      BossGridX: C.num(gs.bossGridX),
      BossGridY: C.num(gs.bossGridY)
    };
  }

  function selfInfoObj(s) {
    const st = roleState(s);
    if (C.num(st.chosenLevel) > 0) st.curHardLevel = C.num(st.chosenLevel);
    return {
      PassedLevel: C.num(st.passedLevel),
      CurHardLevel: C.num(st.curHardLevel, 1) || 1,
      GainedRewardIds: st.gainedRewardIds.map(C.num),
      CleanedSeqIds: st.cleanedSeqIds.map(C.num)
    };
  }

  function guildCleanedCountForLevel(s, level) {
    const gid = s.guild ? C.num(s.guild.id) : 0;
    if (!(gid > 0)) return 0;
    const summary = guildSummaryFor(s);
    if (!summary) return 0;
    return C.num(summary.BossMatchCondRoleCount[String(C.num(level))]);
  }

  const handlers = {
    CSGvgMoZaiInfoReq: function (ctx, body) {
      const mz = mozaiWorld();
      return [C.buildResponse("SCGvgMoZaiInfoResp", {
        Id: C.num(mz.id, 1) || 1,
        StartTime: C.num(mz.startTimeMs)
      })];
    },

    CSGvgMoZaiRoleSelfInfoQueryReq: function (ctx, body) {
      const s = store.get();
      const st = roleState(s);
      ensureRoleDaily(st, C.nowMs());
      if (C.num(st.chosenLevel) > 0) st.curHardLevel = C.num(st.chosenLevel);
      syncRoleToWorld(s, st);
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCGvgMoZaiRoleSelfInfoNtf", selfInfoObj(s))];
    },

    CSGvgMoZaiGuildInfoQueryReq: function (ctx, body) {
      const s = store.get();
      const summary = guildSummaryFor(s);
      if (!summary) {
        return [C.buildResponse("SCGvgMoZaiGuildInfoNtf", {
          OpenedBossLevels: [],
          FinishedBossLevels: [],
          SpawnedPosX: [],
          SpawnedPosY: [],
          BossMatchCondRoleCount: {},
          PassedLevel: 0,
          CurHardLevel: 1,
          FinishedNum: 0,
          LeftBloodPercent: 100,
          HideTimeMs: 0,
          BossGridX: 0,
          BossGridY: 0
        })];
      }
      syncRoleToWorld(s, roleState(s));
      C.saveWorld();
      return [C.buildResponse("SCGvgMoZaiGuildInfoNtf", summary)];
    },

    CSGvgMoZaiNestChooseLevelReq: function (ctx, body) {
      const s = store.get();
      const st = roleState(s);
      const row = bossRowByIdOrLv(body && body.Level);
      const out = [C.buildResponse("SCGvgMoZaiNestChooseLevelResp", {})];
      if (!row) {
        out.push(C.buildResponse("SCGvgMoZaiRoleSelfInfoNtf", selfInfoObj(s)));
        return out;
      }
      const levelId = C.num(row.id, 1) || 1;
      // 每次活动仅可选择 1 次难度，选后不可更换
      if (C.num(st.chosenLevel) === 0) {
        st.chosenLevel = levelId;
        st.curHardLevel = levelId;
        syncRoleToWorld(s, st);
        C.saveWorld();
        C.save(s);
      } else if (C.num(st.chosenLevel) !== levelId) {
        // 已选择过，拒绝换难度
        out.push(C.buildResponse("SCError", { ErrCode: 101, ErrMessage: "本次魔灾难度已锁定，无法更换", DebugMessage: "" }));
      }
      out.push(C.buildResponse("SCGvgMoZaiRoleSelfInfoNtf", selfInfoObj(s)));
      return out;
    },

    CSGvgMoZaiNestTryRefreshReq: function (ctx, body) {
      const s = store.get();
      const nowMs = C.nowMs();
      const st = roleState(s);
      ensureRoleDaily(st, nowMs);
      const constRow = invasionConst();
      const maxRefresh = Math.max(1, C.num(constRow.boss_present_num, 10) || 10);
      let seqId = C.num(body && body.MonsterSeqId);
      const row = seqId > 0 ? bossRowByIdOrLv(seqId) : (bossRowByIdOrLv(C.num(st.curHardLevel, 1)) || bossRows()[0] || null);
      if (!row) {
        return [C.buildResponse("SCGvgMoZaiNestTryRefreshResp", { PosX: 0, PosY: 0 })];
      }
      const resolvedSeq = C.num(row.id, 1) || 1;
      if (C.num(st.nestRefreshCount) >= maxRefresh) {
        const last = st.lastNest || { posX: 0, posY: 0 };
        return [C.buildResponse("SCGvgMoZaiNestTryRefreshResp", { PosX: C.num(last.posX), PosY: C.num(last.posY) })];
      }
      const range = Math.max(20, C.num(constRow.search_max_range, 200) || 200);
      const rid = C.roleIdOf(s);
      const cnt = C.num(st.nestRefreshCount);
      const posX = 10 + (((rid % 97) + resolvedSeq * 17 + cnt * 29) % range);
      const posY = 10 + ((((rid * 3) % 89) + resolvedSeq * 31 + cnt * 13) % range);
      st.nestRefreshCount = cnt + 1;
      st.lastNest = { seqId: resolvedSeq, posX: posX, posY: posY, atMs: nowMs };
      syncRoleToWorld(s, st);
      C.saveWorld();
      C.save(s);
      return [C.buildResponse("SCGvgMoZaiNestTryRefreshResp", { PosX: posX, PosY: posY })];
    },

    CSGvgMoZaiNestClaimRewardReq: function (ctx, body) {
      const s = store.get();
      const st = roleState(s);
      const rewardId = C.num(body && body.RewardId);
      const out = [];
      if (!(rewardId > 0)) {
        return [C.buildResponse("SCGvgMoZaiNestClaimRewardResp", { RewardId: 0 })];
      }
      if (st.gainedRewardIds.indexOf(rewardId) >= 0) {
        return [
          C.buildResponse("SCGvgMoZaiNestClaimRewardResp", { RewardId: 0 }),
          C.buildResponse("SCGvgMoZaiRoleSelfInfoNtf", selfInfoObj(s))
        ];
      }
      const cRows = clientRewardRows();
      const cRow = cRows.find(function (r) { return C.num(r.key) === rewardId; }) || null;
      const bRows = bossRows();
      const bRow = bRows.find(function (r) { return C.num(r.id) === rewardId; }) || null;
      if (!cRow && !bRow) {
        return [C.buildResponse("SCGvgMoZaiNestClaimRewardResp", { RewardId: 0 })];
      }
      let pairs = [];
      if (bRow && Array.isArray(bRow.find_reward) && bRow.find_reward.length) pairs = bRow.find_reward;
      else if (cRow && bRow && Array.isArray(bRow.find_reward)) pairs = bRow.find_reward;
      if (!pairs.length) {
        const idx = cRow ? Math.max(0, (C.num(cRow.key, 1) - 1)) : 0;
        const fallbackBoss = bRows[idx % Math.max(1, bRows.length)] || null;
        if (fallbackBoss && Array.isArray(fallbackBoss.find_reward)) pairs = fallbackBoss.find_reward;
      }
      if (!pairs.length && Array.isArray(invasionConst().invasion_reward)) pairs = invasionConst().invasion_reward;
      const items = C.pairsToItems(pairs);
      if (!items.length) {
        return [C.buildResponse("SCGvgMoZaiNestClaimRewardResp", { RewardId: 0 })];
      }
      C.grantItems(s, items);
      st.gainedRewardIds.push(rewardId);
      const seqId = cRow ? C.num(cRow.key, rewardId) : C.num(bRow.id, rewardId);
      if (st.cleanedSeqIds.indexOf(seqId) < 0) st.cleanedSeqIds.push(seqId);
      if (bRow) st.passedLevel = Math.max(C.num(st.passedLevel), C.num(bRow.id, 0));
      else if (cRow) st.passedLevel = Math.max(C.num(st.passedLevel), Math.min(C.num(cRow.key, 1), C.num(bRows.length, 1)));
      syncRoleToWorld(s, st);
      C.saveWorld();
      C.save(s);
      out.push(C.buildResponse("SCGvgMoZaiNestClaimRewardResp", { RewardId: rewardId }));
      C.pushItems(s, out);
      out.push(C.buildResponse("SCGvgMoZaiRoleSelfInfoNtf", selfInfoObj(s)));
      return out;
    },

    CSGvgMoZaiBossSpawnReq: function (ctx, body) {
      const s = store.get();
      const now = C.nowMs();
      if (!s.guild) {
        return [
          C.buildResponse("SCGvgMoZaiBossSpawnResp", { PosX: 0, PosY: 0 }),
          C.buildResponse("SCError", { ErrCode: 403, ErrMessage: "请先加入仙门，才能发起魔灾讨伐", DebugMessage: "" })
        ];
      }
      if (!canManageGuild(s)) {
        return [
          C.buildResponse("SCGvgMoZaiBossSpawnResp", { PosX: 0, PosY: 0 }),
          C.buildResponse("SCError", { ErrCode: 403, ErrMessage: "仅掌门和副掌门可以开启魔灾挑战", DebugMessage: "" })
        ];
      }
      const row = bossRowByIdOrLv(body && body.BossLevel);
      if (!row) {
        return [
          C.buildResponse("SCGvgMoZaiBossSpawnResp", { PosX: 0, PosY: 0 }),
          C.buildResponse("SCError", { ErrCode: 401, ErrMessage: "魔灾 Boss 等级无效", DebugMessage: "" })
        ];
      }
      const bossLevel = C.num(row.id, 1) || 1;
      const summary = guildSummaryFor(s);
      const gs = guildStateFor(s);
      if (!summary || !gs) {
        return [C.buildResponse("SCGvgMoZaiBossSpawnResp", { PosX: 0, PosY: 0 })];
      }
      // 前置条件：高级难度需仙门内已达成前置除魔人数（由小妖清理进度决定）
      if (bossLevel > 1) {
        const need = Math.max(1, Math.ceil(bossLevel / 2));
        const havePrev = C.num(summary.BossMatchCondRoleCount[String(bossLevel - 1)]);
        const prevBossFinished = gs.finishedBossLevels.indexOf(bossLevel - 1) >= 0;
        if (!prevBossFinished && havePrev < need) {
          return [
            C.buildResponse("SCGvgMoZaiBossSpawnResp", { PosX: 0, PosY: 0 }),
            C.buildResponse("SCError", { ErrCode: 402, ErrMessage: "击败前置难度小妖的仙门人数不足，暂不能开启", DebugMessage: "" })
          ];
        }
      }
      // 同等级 Boss 已存在未消失则禁止重复开启
      const existing = gs.spawned.find(function (b) { return b && C.num(b.level) === bossLevel && C.num(b.hideTimeMs) > now; });
      if (existing) {
        return [
          C.buildResponse("SCGvgMoZaiBossSpawnResp", { PosX: C.num(existing.posX), PosY: C.num(existing.posY) }),
          C.buildResponse("SCGvgMoZaiGuildInfoNtf", summary)
        ];
      }
      const gid = C.num(gs.guildId) || 1;
      const size = typeof api.config.slgMapSize === "function" ? api.config.slgMapSize(2) : { width: 300, height: 300 };
      const w = Math.max(20, C.num(size.width, 300) || 300);
      const h = Math.max(20, C.num(size.height, 300) || 300);
      const posX = Math.max(1, Math.min(w - 1, 40 + ((gid + bossLevel * 17) % Math.max(1, w - 80))));
      const posY = Math.max(1, Math.min(h - 1, 40 + (((gid * 3) + bossLevel * 29) % Math.max(1, h - 80))));
      const boss = {
        level: bossLevel,
        posX: posX,
        posY: posY,
        spawnedAtMs: now,
        hideTimeMs: now + BOSS_TTL_MS,
        leftBloodPercent: 100
      };
      gs.spawned.push(boss);
      if (gs.openedBossLevels.indexOf(bossLevel) < 0) gs.openedBossLevels.push(bossLevel);
      gs.curHardLevel = Math.max(C.num(gs.curHardLevel, 1) || 1, bossLevel);
      gs.bossLevel = bossLevel;
      gs.bossGridX = posX;
      gs.bossGridY = posY;
      gs.hideTimeMs = boss.hideTimeMs;
      gs.leftBloodPercent = 100;
      C.saveWorld();
      return [
        C.buildResponse("SCGvgMoZaiBossSpawnResp", { PosX: posX, PosY: posY }),
        C.buildResponse("SCGvgMoZaiGuildInfoNtf", guildSummaryFor(s)),
        C.buildResponse("SCGvgMozaiGuildLeftBloodNtf", { LeftBloodPercent: 100, BossLevel: bossLevel })
      ];
    },

    CSGvgMoZaiBossPreConditionInfoQueryReq: function (ctx, body) {
      const s = store.get();
      const mz = mozaiWorld();
      const map = {};
      const seen = {};
      const pushRole = function (rid, info) {
        const id = C.num(rid);
        if (!(id > 0) || !info) return;
        const key = id + ":" + C.num(info.passedLevel) + ":" + (Array.isArray(info.cleanedSeqIds) ? info.cleanedSeqIds.join(",") : "");
        if (seen[key]) return;
        seen[key] = true;
        const lv = C.num(info.passedLevel) > 0 ? C.num(info.passedLevel)
          : (Array.isArray(info.cleanedSeqIds) && info.cleanedSeqIds.length ? Math.max.apply(null, info.cleanedSeqIds.map(C.num)) : 0);
        if (!(lv > 0)) return;
        const k = String(lv);
        if (!map[k]) map[k] = { RoleInfoList: [] };
        map[k].RoleInfoList.push({
          FinishedSeqId: lv,
          RoleInfo: C.realRoleSimple(id)
        });
      };
      C.realRoles().forEach(function (r) {
        const info = roleStateFromEntry(r);
        if (info) pushRole(C.num(r.roleId), info);
      });
      Object.keys(mz.roles || {}).forEach(function (ridKey) {
        pushRole(C.num(ridKey), mz.roles[ridKey]);
      });
      return [C.buildResponse("SCGvgMoZaiBossPreConditionInfoQueryResp", {
        RoleFinishInfoMap: map
      })];
    }
  };

  function loginPushes(s) {
    const out = [];
    try {
      const mz = mozaiWorld();
      out.push(C.buildResponse("SCGvgMoZaiInfoResp", { Id: C.num(mz.id, 1) || 1, StartTime: C.num(mz.startTimeMs) }));
      const st = roleState(s);
      ensureRoleDaily(st, C.nowMs());
      out.push(C.buildResponse("SCGvgMoZaiRoleSelfInfoNtf", selfInfoObj(s)));
      const summary = guildSummaryFor(s);
      if (summary) out.push(C.buildResponse("SCGvgMoZaiGuildInfoNtf", summary));
    } catch (e) {
      console.warn("[cross_mozai] loginPushes failed:", e && e.message ? e.message : e);
    }
    return out;
  }

  return {
    handlers: handlers,
    loginPushes: loginPushes,
    responseNames: {
      CSGvgMoZaiRoleSelfInfoQueryReq: "SCGvgMoZaiRoleSelfInfoNtf",
      CSGvgMoZaiGuildInfoQueryReq: "SCGvgMoZaiGuildInfoNtf"
    }
  };
}

module.exports = createMozai;
