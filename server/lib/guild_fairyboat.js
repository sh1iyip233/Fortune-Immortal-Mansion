"use strict";
/*
 * 仙门飞舟（Guild Fairy Boat）：守护者任命、船舱排队、刷新、祝贺、领取、
 * 掠夺预告/战斗/换阵、付费金舟。
 * 状态保存在 g.fairyBoat（仙门注册表对象内，跨账号共享）。
 */

function createGuildFairyBoat(api, C) {
  const store = api.store;
  const constVal = C.constVal;

  const DEFAULT_CARBINS = 5;
  const DEFAULT_TRIP_MS = 1800 * 1000; // 30 分钟航程
  const GUARD_WAIT_MS = 300 * 1000; // 任命守护者后的候船倒计时

  function nowMs() { return Date.now(); }
  function persist() {
    if (typeof api.persistGuildRegistry === "function") api.persistGuildRegistry();
  }
  function roleIdOf(s) { return C.roleIdOf(s); }

  function carbinNum() {
    const n = Number(constVal("train_carbin_num", DEFAULT_CARBINS)) || DEFAULT_CARBINS;
    return Math.max(1, Math.min(8, n));
  }
  function refreshItemId() {
    return Number(constVal("xianzhou_refresh_item", 87)) || 87;
  }
  function refreshCostPer() {
    return Math.max(1, Number(constVal("train_refresh_num", 5)) || 5);
  }
  function joinLimitHours() {
    const n = Number(constVal("train_limit_time", 4));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function cabinCapacity() {
    const n = Number(constVal("train_limit_people_client", 30)) || 30;
    return Math.max(1, n);
  }
  function extraTrainNum() {
    return Math.max(0, Number(constVal("extre_train_num", 2)) || 2);
  }
  function robLimit() {
    return Math.max(1, Number(constVal("xianzhou_robbed_num", 2)) || 2);
  }
  function dailyRobWinLimit() {
    return Math.max(1, Number(constVal("xianzhou_rob_num", 4)) || 4);
  }
  function paidBoatItemIds() {
    const rows = C.table("item_tbitems") || [];
    const ids = [];
    rows.forEach(function (r) {
      if (Number(r && r.func_type) === 34 || Number(r && r.quick_kind) === 8) {
        const id = Number(r.id) || 0;
        if (id > 0 && ids.indexOf(id) < 0) ids.push(id);
      }
    });
    return ids.length ? ids : [900, 901];
  }
  function thankChatMax() {
    const arr = constVal("thanks_bubble_content", []);
    return Array.isArray(arr) && arr.length ? arr.length : 3;
  }

  function rewardRows() { return C.table("xianzhou_tbxianzhoureward"); }
  function refreshRows() { return C.table("xianzhou_tbxianzhourefresh"); }
  function trainRewardRows() { return C.table("xianzhou_tbtrainreward"); }

  function seedRand(seed) {
    let x = (Number(seed) >>> 0) || 1;
    return function () {
      x ^= x << 13; x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5; x >>>= 0;
      return x / 4294967296;
    };
  }

  function weightedPick(weights, roll) {
    if (!Array.isArray(weights) || !weights.length) return 0;
    let total = 0;
    weights.forEach(function (p) { total += Math.max(0, Number(p[1]) || 0); });
    if (total <= 0) return Number(weights[0][0]) || 0;
    let r = roll * total;
    for (let i = 0; i < weights.length; i++) {
      r -= Math.max(0, Number(weights[i][1]) || 0);
      if (r <= 0) return Number(weights[i][0]) || 1;
    }
    return Number(weights[weights.length - 1][0]) || 1;
  }

  function pickCabinQuality(refreshCount, seed) {
    const rows = refreshRows();
    const freshTime = Math.max(1, Math.min(6, (Number(refreshCount) || 0) + 1));
    const row = rows.find(function (r) { return Number(r.fresh_time) === freshTime; }) || rows[0] || {};
    const w = row.quality_weight_train || row.quality_weight || [[1, 100]];
    return Math.max(1, Math.min(6, weightedPick(w, seedRand(seed)())));
  }

  function pickCfgId(golden, seed) {
    const rows = rewardRows();
    let pool = rows.filter(function (r) {
      const q = Number(r.quality);
      return golden ? q === 6 : (q >= 1 && q <= 5);
    });
    if (!pool.length) pool = rows;
    if (!pool.length) return golden ? 2001 : 1001;
    return Number(pool[Math.floor(seedRand(seed)() * pool.length) % pool.length].id) || (golden ? 2001 : 1001);
  }

  function cabinRewardPair(quality, pos, golden) {
    const rows = trainRewardRows();
    const row = golden && rows.length ? rows[rows.length - 1] : (rows[0] || {});
    const q = Math.max(1, Math.min(6, Number(quality) || 1));
    const arr = row["reward_" + q] || row.reward_1 || [];
    const itemId = Number(arr[pos % Math.max(1, arr.length)]) || Number(arr[0]) || 3001;
    return { ItemId: itemId, ItemNum: 1 };
  }

  function buildCabin(pos, quality, golden) {
    const pair = cabinRewardPair(quality, pos, golden);
    return {
      pos: pos,
      quality: quality,
      roleIds: [],
      curRewards: [{ ItemId: pair.ItemId, ItemNum: pair.ItemNum }],
      robRewards: [],
      totalRewards: [{ ItemId: pair.ItemId, ItemNum: pair.ItemNum, IsRobbed: false, Pos: pos }]
    };
  }

  function buildGuardRewards(golden) {
    const rows = trainRewardRows();
    const row = golden && rows.length ? rows[rows.length - 1] : (rows[0] || {});
    const arr = row.reward_6 || row.reward_1 || [];
    const itemId = Number(arr[0]) || 3007;
    return {
      guard: [{ ItemId: itemId, ItemNum: 1 }],
      guardRob: [{ ItemId: itemId, ItemNum: 1 }]
    };
  }

  function makeBoat(g, st, golden, immediate) {
    const uid = Number(st.nextUid) || 1;
    st.nextUid = uid + 1;
    const carbins = carbinNum();
    const gr = buildGuardRewards(!!golden);
    const boat = {
      uid: uid,
      guildId: Number(g.id) || 0,
      cfgId: pickCfgId(!!golden, uid * 7919 + 13),
      guardRoleId: 0,
      guardRewards: gr.guard,
      guardRobRewards: gr.guardRob,
      refreshCount: 0,
      robCount: 0,
      startTimeMs: 0,
      endTimeMs: 0,
      lastRobbedTimeMs: 0,
      guildBoatType: golden ? 2 : 1,
      cabins: [],
      thankList: [],
      fightRecords: [],
      roleRobMap: {},
      nextThankId: 1,
      worldId: Number(api.slg && 0) || 1,
      posX: 0,
      posY: 0
    };
    const seedBase = uid * 104729 + 17;
    for (let i = 0; i < carbins; i++) {
      const q = golden ? 6 : pickCabinQuality(0, seedBase + i * 31);
      boat.cabins.push(buildCabin(i, q, !!golden));
    }
    boat.posX = 200 + ((uid * 37) % 400);
    boat.posY = 200 + ((uid * 53) % 400);
    if (immediate) {
      boat.guardRoleId = 0;
      boat.startTimeMs = nowMs();
      boat.endTimeMs = nowMs() + DEFAULT_TRIP_MS;
    }
    return boat;
  }

  function ensureBoatState(g) {
    if (!g) return null;
    if (!g.fairyBoat || typeof g.fairyBoat !== "object") {
      g.fairyBoat = { boats: [], paidCount: 0, nextUid: 1 };
    }
    const st = g.fairyBoat;
    if (!Array.isArray(st.boats)) st.boats = [];
    if (!Number(st.nextUid)) st.nextUid = 1;
    if (!Number(st.paidCount)) st.paidCount = 0;
    const today = C.dayKey(Math.floor(nowMs() / 1000));
    if (st.paidDay !== today) {
      st.paidDay = today;
      st.paidCount = 0;
    }
    if (!st.boats.length) {
      st.boats.push(makeBoat(g, st, false, false));
    }
    st.boats.forEach(function (b) {
      if (!Array.isArray(b.cabins)) b.cabins = [];
      if (!Array.isArray(b.thankList)) b.thankList = [];
      if (!Array.isArray(b.fightRecords)) b.fightRecords = [];
      if (!b.roleRobMap || typeof b.roleRobMap !== "object") b.roleRobMap = {};
      if (!Array.isArray(b.guardRewards)) b.guardRewards = [];
      if (!Array.isArray(b.guardRobRewards)) b.guardRobRewards = [];
      if (!Number(b.nextThankId)) b.nextThankId = 1;
      while (b.cabins.length < carbinNum()) {
        b.cabins.push(buildCabin(b.cabins.length, 1, false));
      }
      b.cabins.forEach(function (c, idx) {
        if (!Number.isFinite(Number(c.pos))) c.pos = idx;
        if (!Array.isArray(c.roleIds)) c.roleIds = [];
        if (!Array.isArray(c.curRewards)) c.curRewards = [];
        if (!Array.isArray(c.robRewards)) c.robRewards = [];
        if (!Array.isArray(c.totalRewards)) c.totalRewards = [];
      });
    });
    return st;
  }

  // 推进时间：候船倒计时到点后出航；航程结束后换成新的未派遣飞舟。
  function clockBoats(g, st, now) {
    let changed = false;
    const out = [];
    st.boats.forEach(function (b) {
      if (b.endTimeMs > 0 && now >= b.endTimeMs) {
        out.push(makeBoat(g, st, false, false));
        changed = true;
        return;
      }
      if (b.guardRoleId > 0 && b.startTimeMs > 0 && b.endTimeMs <= 0 && now >= b.startTimeMs) {
        b.endTimeMs = now + DEFAULT_TRIP_MS;
        changed = true;
      }
      out.push(b);
    });
    if (!out.length) { out.push(makeBoat(g, st, false, false)); changed = true; }
    st.boats = out;
    return changed;
  }

  function findBoat(g, uid) {
    const st = ensureBoatState(g);
    if (!st) return null;
    return st.boats.find(function (b) { return Number(b.uid) === Number(uid); }) || null;
  }

  function roleSimpleFor(s) {
    if (typeof api.roleSimpleStruct === "function") {
      const rs = api.roleSimpleStruct(s, true);
      return rs;
    }
    return {
      RoleId: roleIdOf(s), Name: (s.player && s.player.name) || "道友",
      GuildId: s.guild ? Number(s.guild.id) || 0 : 0,
      GuildName: s.guild ? s.guild.name || "" : "",
      CombatScore: api.playerCombatScore ? api.playerCombatScore(s) : 1,
      ProfessionId: Number(s.player && s.player.professionId) || 1,
      Realm: 1, Sex: 1, ServerId: 1, IsOnline: true
    };
  }

  function placeholderRole(guildId, guildName, combat, roleId, name) {
    return {
      RoleId: Number(roleId) || (Number(guildId) * 100 + 1),
      Name: name || "仙门守护者",
      Icon: "",
      CombatScore: Number(combat) || 1,
      ProfessionId: 1,
      GuildId: Number(guildId) || 0,
      GuildName: guildName || "敌对仙门",
      GuildSimpleName: String(guildName || "敌对仙门").slice(0, 2),
      GuildPos: 10,
      Realm: 1,
      SkinList: [],
      Sex: 1,
      JuLingZhenLevel: 1,
      ServerId: 1,
      OrgServerId: 1,
      LikeCount: 0,
      Age: 18,
      LastLoginTimeSec: 0,
      IsOnline: false
    };
  }

  function fairyListFor(s) {
    const owned = Array.isArray(s.fairies) ? s.fairies : [];
    const out = owned.slice(0, 5).map(function (f) {
      return {
        Id: Number(f.cfgId) || 0,
        Lvl: Number(f.level) || 1,
        StarSmallLvl: Number(f.starStage) || 0,
        StarBigLvl: Number(f.star) || 0,
        Gears: [],
        HonorLvl: Number(f.honorLvl) || 0,
        FightPower: Math.max(1, Math.round((api.playerCombatScore ? api.playerCombatScore(s) : 1) / Math.max(1, owned.length || 1))),
        FairyRealm: Number(f.realm) || 1,
        FairyTalent: Number(f.talentTree) || 0,
        CurrentCamp: Number(f.camp) || 0
      };
    });
    if (!out.length) {
      out.push({
        Id: 81000, Lvl: 1, StarSmallLvl: 0, StarBigLvl: 0, Gears: [],
        HonorLvl: 0, FightPower: 100, FairyRealm: 1, FairyTalent: 0, CurrentCamp: 0
      });
    }
    return out;
  }

  function armyDetail(formationType, fairys, combat) {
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

  function selfArmyDetails(s) {
    const fairys = fairyListFor(s);
    const combat = Math.max(1, (api.playerCombatScore ? api.playerCombatScore(s) : 100) || 100);
    return [
      armyDetail(120001, fairys, combat),
      armyDetail(120002, fairys, Math.round(combat * 0.8)),
      armyDetail(120003, fairys, Math.round(combat * 0.6))
    ];
  }

  function enemyArmyDetails(g, boat, selfPower) {
    const combat = Math.max(1, Number(boat && boat.enemyCombat) || Math.round((Number(selfPower) || 100) * 0.6));
    const fairys = [{
      Id: 81000, Lvl: 1, StarSmallLvl: 0, StarBigLvl: 0, Gears: [],
      HonorLvl: 0, FightPower: combat, FairyRealm: 1, FairyTalent: 0, CurrentCamp: 0
    }];
    return [
      armyDetail(110001, fairys, combat),
      armyDetail(110002, fairys, Math.round(combat * 0.8)),
      armyDetail(110003, fairys, Math.round(combat * 0.6))
    ];
  }

  function enemyGuildBoat(targetGuildId, bootUid, s) {
    const gid = Number(targetGuildId) || 0;
    if (!(gid > 0)) return null;
    const targetGuild = typeof api.guildById === "function" ? api.guildById(gid) : null;
    // 禁止对不存在目标合成虚拟敌船，防止重复刷取掠夺奖励。
    if (!targetGuild) return null;
    const st = ensureBoatState(targetGuild);
    if (!st) return null;
    if (clockBoats(targetGuild, st, nowMs())) persist();
    const uid = Number(bootUid) || 0;
    const boat = uid > 0
      ? st.boats.find(function (b) { return Number(b.uid) === uid; })
      : st.boats[0];
    if (!boat) return null;
    const guardId = Number(boat.guardRoleId) || Number(targetGuild.presidentRoleId) || 0;
    return {
      guild: targetGuild,
      boat: boat,
      guardRole: guardId > 0
        ? C.memberSimple(targetGuild, guardId, s)
        : placeholderRole(gid, targetGuild.name, 100, gid * 100 + 1, "仙门守护者")
    };
  }

  function takeRobRewards(s, boat) {
    const items = [];
    if (!boat) return items;
    const pools = [];
    if (Array.isArray(boat.guardRobRewards)) pools.push(boat.guardRobRewards);
    (boat.cabins || []).forEach(function (c) {
      if (Array.isArray(c.curRewards)) pools.push(c.curRewards);
    });
    const source = pools.find(function (arr) {
      return arr.some(function (it) { return (Number(it && it.ItemId) || 0) > 0 && (Number(it && it.ItemNum) || 0) > 0; });
    });
    if (!source) return items;
    let taken = 0;
    for (let i = source.length - 1; i >= 0 && taken < 2; i--) {
      const it = source[i];
      const iid = Number(it && it.ItemId) || 0;
      const num = Number(it && it.ItemNum) || 0;
      if (!(iid > 0) || !(num > 0)) continue;
      const give = num;
      if (api.addItem) api.addItem(s, iid, give);
      items.push({ ItemId: iid, ItemNum: give });
      source.splice(i, 1);
      taken++;
    }
    return items;
  }

  function boatInfoObj(g, s, boat, opts) {
    opts = opts || {};
    const guardRole = Number(boat.guardRoleId) > 0 ? C.memberSimple(g, boat.guardRoleId, s) : null;
    const cabins = boat.cabins.map(function (c) {
      return {
        Pos: Number(c.pos) || 0,
        Quality: Number(c.quality) || 1,
        CurRewards: c.curRewards || [],
        RobRewards: c.robRewards || [],
        TotalRewards: c.totalRewards || [],
        RoleSimples: (c.roleIds || []).map(function (rid) { return C.memberSimple(g, rid, s); })
      };
    });
    const info = {
      GuildId: Number(g.id) || 0,
      UId: Number(boat.uid) || 0,
      CfgId: Number(boat.cfgId) || 1001,
      GuardRewards: boat.guardRewards || [],
      GuardRobRewards: boat.guardRobRewards || [],
      ParticipateInfos: cabins,
      RobCount: Number(boat.robCount) || 0,
      RefreshCount: Number(boat.refreshCount) || 0,
      StartTimeMs: Number(boat.startTimeMs) || 0,
      EndTimeMs: Number(boat.endTimeMs) || 0,
      LastRobbedTimeMs: Number(boat.lastRobbedTimeMs) || 0,
      ArmyDetails: buildArmyDetailsFor(g, s, boat),
      Position: { X: Number(boat.posX) || 0, Y: Number(boat.posY) || 0, Vwid: Number(boat.worldId) || 1 },
      TotalRewards: [],
      FabaoInfo: {},
      ThankInfoList: (boat.thankList || []).map(function (t) {
        return {
          Id: Number(t.id) || 0,
          RoleSimple: C.memberSimple(g, t.roleId, s),
          SendItemCount: Number(t.sendCount) || 0,
          IsRecieved: !!t.recieved,
          ChatCfgId: Number(t.chatCfgId) || 0,
          CreateTimeMs: Number(t.createTimeMs) || 0
        };
      }),
      FightRecords: (boat.fightRecords || []).map(function (fr) {
        return {
          roleSimple: fr.roleSimple,
          IsWin: !!fr.isWin,
          Rewards: fr.rewards || [],
          AttackTimeMs: Number(fr.attackTimeMs) || 0
        };
      }),
      RobLimit: robLimit(),
      IsFromShare: !!opts.fromShare,
      GuildBoatType: Number(boat.guildBoatType) || 1,
      RoleRobMap: boat.roleRobMap || {}
    };
    if (opts.enemyGuard) info.GuardRoleSimple = opts.enemyGuard;
    else if (guardRole) info.GuardRoleSimple = guardRole;
    return info;
  }

  function buildArmyDetailsFor(g, s, boat) {
    if (boat && boat.synthetic) {
      return enemyArmyDetails(g, boat, api.playerCombatScore ? api.playerCombatScore(s) : 100);
    }
    // 本盟飞舟阵型展示守护者阵容（缺省用当前玩家阵容占位保证非空）。
    const combat = Math.max(1, (api.playerCombatScore ? api.playerCombatScore(s) : 100) || 100);
    const fairys = fairyListFor(s);
    return [
      armyDetail(110001, fairys, combat),
      armyDetail(110002, fairys, Math.round(combat * 0.8)),
      armyDetail(110003, fairys, Math.round(combat * 0.6))
    ];
  }

  function queryResp(g, s) {
    const st = ensureBoatState(g);
    const changed = clockBoats(g, st, nowMs());
    if (changed) persist();
    return {
      name: "SCQueryGuildFairyBoatResp",
      obj: {
        Boat: st.boats.map(function (b) { return boatInfoObj(g, s, b, {}); }),
        SetOutPaidGuildFairyBoatCount: Number(st.paidCount) || 0
      }
    };
  }

  function detailResp(g, s, boat, opts) {
    return {
      name: "SCQueryGuildFairyBoatDetailResp",
      obj: { Boat: boat ? boatInfoObj(g, s, boat, opts) : {} }
    };
  }

  function guildMember(g, s, roleId) {
    const list = typeof api.guildMembers === "function" ? api.guildMembers(g, s) : (g.members || []);
    return list.find(function (m) { return Number(m.roleId) === Number(roleId); }) || null;
  }

  function canJoinLimit(g, s, roleId) {
    const lim = joinLimitHours();
    if (!(lim > 0)) return true;
    const m = guildMember(g, s, roleId);
    if (!m) return false;
    const joined = Number(m.joinTimestamp) || 0;
    if (!(joined > 0)) return true;
    return (nowMs() - joined) / 3600000 >= lim;
  }

  function currentGuild(s) { return C.ensureGuild(s); }

  const handlers = {
    CSQueryGuildFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const g = currentGuild(s);
      if (!g) return [{ name: "SCQueryGuildFairyBoatResp", obj: { Boat: [], SetOutPaidGuildFairyBoatCount: 0 } }];
      const resp = queryResp(g, s);
      store.save();
      return [resp];
    },

    CSQueryGuildFairyBoatDetailReq: function (ctx, body) {
      const s = store.get();
      const gid = Number(body && body.GuildId) || 0;
      const uid = Number(body && (body.NodeId || body.Id)) || 0;
      const own = currentGuild(s);
      if (own && (!gid || gid === Number(own.id))) {
        const st = ensureBoatState(own);
        if (clockBoats(own, st, nowMs())) persist();
        const boat = st.boats.find(function (b) { return Number(b.uid) === uid; }) || st.boats[0];
        store.save();
        return [detailResp(own, s, boat, {})];
      }
      const enemy = enemyGuildBoat(gid, uid, s);
      if (!enemy) return [{ name: "SCQueryGuildFairyBoatDetailResp", obj: { Boat: {} } }];
      return [detailResp(enemy.guild, s, enemy.boat, { fromShare: !!body.IsFromShare, enemyGuard: enemy.guardRole })];
    },

    CSQueryGuildFairyBoatFromShareReq: function (ctx, body) {
      const s = store.get();
      const gid = Number(body && body.GuildId) || 0;
      const uid = Number(body && (body.NodeId || body.Id)) || 0;
      const own = currentGuild(s);
      if (own && gid === Number(own.id)) {
        const st = ensureBoatState(own);
        clockBoats(own, st, nowMs());
        const boat = st.boats.find(function (b) { return Number(b.uid) === uid; }) || st.boats[0];
        store.save();
        return [detailResp(own, s, boat, { fromShare: true })];
      }
      const enemy = enemyGuildBoat(gid, uid, s);
      if (!enemy) return [{ name: "SCQueryGuildFairyBoatDetailResp", obj: { Boat: {} } }];
      return [detailResp(enemy.guild, s, enemy.boat, { fromShare: true, enemyGuard: enemy.guardRole })];
    },

    CSAssignGuildFairyBoatPreviewReq: function (ctx, body) {
      const s = store.get();
      const g = currentGuild(s);
      let list = [];
      if (g) {
        const members = typeof api.guildMembers === "function" ? api.guildMembers(g, s) : (g.members || []);
        list = members.filter(function (m) { return canJoinLimit(g, s, m.roleId) || Number(m.position) === 1; })
          .map(function (m) { return C.memberSimple(g, m.roleId, s); });
      }
      return [{ name: "SCAssignGuildFairyBoatPreviewResp", obj: { RoleSimpleStruct: list } }];
    },

    CSAssignGuildFairyBoatGuardReq: function (ctx, body) {
      const s = store.get();
      const g = currentGuild(s);
      const uid = Number(body && body.Id) || 0;
      const targetRoleId = Number(body && body.RoleId) || 0;
      if (!g) {
        return [{ name: "SCQueryGuildFairyBoatDetailResp", obj: { Boat: {} } }];
      }
      const st = ensureBoatState(g);
      clockBoats(g, st, nowMs());
      const boat = st.boats.find(function (b) { return Number(b.uid) === uid; }) || st.boats.find(function (b) { return b.endTimeMs <= 0; });
      const member = boat ? guildMember(g, s, targetRoleId) : null;
      if (boat && member && boat.endTimeMs <= 0 && (Number(boat.guardRoleId) === 0 || Number(boat.guardRoleId) === targetRoleId)) {
        if (Number(boat.guardRoleId) !== targetRoleId) {
          boat.guardRoleId = targetRoleId;
          boat.startTimeMs = nowMs() + GUARD_WAIT_MS;
          boat.endTimeMs = 0;
          const gr = buildGuardRewards(Number(boat.guildBoatType) === 2);
          boat.guardRewards = gr.guard;
          boat.guardRobRewards = gr.guardRob;
          // 守护者不占船舱
          boat.cabins.forEach(function (c) {
            c.roleIds = (c.roleIds || []).filter(function (rid) { return Number(rid) !== targetRoleId; });
          });
          persist();
          store.save();
        }
        return [detailResp(g, s, boat, {}), queryResp(g, s)];
      }
      store.save();
      return [detailResp(g, s, boat, {}), queryResp(g, s)];
    },

    CSQueryGuildFairyBoatArmyInfoReq: function (ctx, body) {
      const s = store.get();
      const g = currentGuild(s);
      const uid = Number(body && body.Id) || 0;
      let details = selfArmyDetails(s);
      if (g) {
        const st = ensureBoatState(g);
        const boat = st.boats.find(function (b) { return Number(b.uid) === uid; });
        if (boat) details = buildArmyDetailsFor(g, s, boat);
      }
      return [{
        name: "SCQueryGuildFairyBoatArmyInfoResp",
        obj: { ArmyDetails: details, FabaoInfo: {} }
      }];
    },

    CSAttackGuildFairyBoatPreviewReq: function (ctx, body) {
      const s = store.get();
      const uid = Number(body && (body.Id || body.UId || body.Uid)) || 0;
      const gid = Number(body && body.GuildId) || 0;
      const own = currentGuild(s);
      const selfPower = Math.max(1, (api.playerCombatScore ? api.playerCombatScore(s) : 100) || 100);
      const enemy = (own && Number(own.id) === gid) ? null : enemyGuildBoat(gid, uid, s);
      if (!enemy) {
        return [{
          name: "SCAttackGuildFairyBoatPreviewResp",
          obj: {
            SelfRoleSimple: roleSimpleFor(s),
            EnemyRoleSimple: {},
            SelfArmyDetail: selfArmyDetails(s),
            EnemyArmyDetail: []
          }
        }];
      }
      return [{
        name: "SCAttackGuildFairyBoatPreviewResp",
        obj: {
          SelfRoleSimple: roleSimpleFor(s),
          EnemyRoleSimple: enemy.guardRole,
          SelfArmyDetail: selfArmyDetails(s),
          EnemyArmyDetail: enemyArmyDetails(enemy.guild, enemy.boat, selfPower)
        }
      }];
    },

    CSAttackGuildFairyBoatSwitchFormationReq: function (ctx, body) {
      const s = store.get();
      const fromType = Number(body && body.FromType) || 0;
      const toType = Number(body && body.ToType) || 0;
      const details = selfArmyDetails(s);
      if (fromType > 0 && toType > 0 && fromType !== toType) {
        const a = details.find(function (d) { return Number(d.FormationType) === fromType; });
        const b = details.find(function (d) { return Number(d.FormationType) === toType; });
        if (a && b) {
          const tmp = a.FormationType;
          a.FormationType = b.FormationType;
          b.FormationType = tmp;
        }
      }
      return [{
        name: "SCAttackGuildFairyBoatSwitchFormationResp",
        obj: { SelfArmyDetail: details }
      }];
    },

    CSAttackGuildFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const roleId = roleIdOf(s);
      const uid = Number(body && (body.Id || body.UId || body.Uid)) || 0;
      const gid = Number(body && body.GuildId) || 0;
      const own = currentGuild(s);
      const selfPower = Math.max(1, (api.playerCombatScore ? api.playerCombatScore(s) : 100) || 100);
      const reject = function (errCode) {
        return [{
          name: "SCAttackGuildFairyBoatResp",
          obj: { Items: [], result: 2, ErrCode: errCode, SelfArmyDetail: [], EnemyArmyDetail: [], BattleResult: [], ReplayUrlList: [] }
        }];
      };
      if (!own || gid <= 0 || Number(own.id) === gid || !(uid > 0)) return reject(1);
      const enemy = enemyGuildBoat(gid, uid, s);
      if (!enemy || !enemy.guild || !enemy.boat) return reject(1);
      // 目标飞舟被掠夺次数上限（xianzhou_robbed_num）
      if ((Number(enemy.boat.robCount) || 0) >= robLimit()) return reject(3);
      const enemyCombat = Number(enemy.boat.enemyCombat) || Math.max(1, (Number(enemy.guardRole.CombatScore) || 1));
      // 攻击次数上限（按角色每日）与每日成功掠夺上限（xianzhou_rob_num）
      const today = C.dayKey(Math.floor(nowMs() / 1000));
      if (!s.guildBoatDaily || s.guildBoatDaily.day !== today) {
        s.guildBoatDaily = { day: today, attackCount: 0, robWinCount: 0 };
      }
      if (!Number.isFinite(Number(s.guildBoatDaily.robWinCount))) s.guildBoatDaily.robWinCount = 0;
      const attackMax = Math.max(1, Number(constVal("xianzhou_attack_limit", 10)) || 10);
      if (Number(s.guildBoatDaily.attackCount) >= attackMax) return reject(2);
      if (Number(s.guildBoatDaily.robWinCount) >= dailyRobWinLimit()) return reject(4);
      const win = selfPower >= enemyCombat;
      const items = win ? takeRobRewards(s, enemy.boat) : [];
      if (win) s.guildBoatDaily.robWinCount = Number(s.guildBoatDaily.robWinCount) + 1;
      s.guildBoatDaily.attackCount = Number(s.guildBoatDaily.attackCount) + 1;
      // 记录到真实目标仙门飞舟并落盘
      enemy.boat.robCount = (Number(enemy.boat.robCount) || 0) + (win ? 1 : 0);
      enemy.boat.lastRobbedTimeMs = nowMs();
      enemy.boat.roleRobMap = enemy.boat.roleRobMap || {};
      enemy.boat.roleRobMap[String(roleId)] = (Number(enemy.boat.roleRobMap[String(roleId)]) || 0) + 1;
      if (!Array.isArray(enemy.boat.fightRecords)) enemy.boat.fightRecords = [];
      enemy.boat.fightRecords.unshift({
        roleSimple: roleSimpleFor(s),
        isWin: win,
        rewards: items,
        attackTimeMs: nowMs()
      });
      if (enemy.boat.fightRecords.length > 50) enemy.boat.fightRecords.length = 50;
      persist();
      const battleResult = [120001, 120002, 120003].map(function (leftType, i) {
        const rightType = 110001 + i;
        return {
          LeftFormationType: leftType,
          RightFormationType: rightType,
          WinFormationType: win ? leftType : rightType
        };
      });
      store.save();
      const out = [{
        name: "SCAttackGuildFairyBoatResp",
        obj: {
          Items: items,
          result: win ? 1 : 2,
          ErrCode: 0,
          SelfArmyDetail: selfArmyDetails(s),
          EnemyArmyDetail: enemyArmyDetails(enemy.guild, enemy.boat, selfPower),
          BattleResult: battleResult,
          ReplayUrlList: []
        }
      }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGuildFairyBoatEnqueueReq: function (ctx, body) {
      const s = store.get();
      const roleId = roleIdOf(s);
      const g = currentGuild(s);
      const uid = Number(body && body.Uid) || 0;
      const pos = Number(body && body.Pos);
      if (!g) {
        return [
          { name: "SCQueryGuildFairyBoatDetailResp", obj: { Boat: {} } },
          { name: "SCQueryGuildFairyBoatResp", obj: { Boat: [], SetOutPaidGuildFairyBoatCount: 0 } }
        ];
      }
      const st = ensureBoatState(g);
      clockBoats(g, st, nowMs());
      const boat = st.boats.find(function (b) { return Number(b.uid) === uid; });
      const cabin = boat && Number.isFinite(pos) ? boat.cabins.find(function (c) { return Number(c.pos) === pos; }) : null;
      const canJoin = boat && cabin &&
        Number(boat.guardRoleId) > 0 &&
        Number(boat.guardRoleId) !== roleId &&
        (Number(boat.endTimeMs) <= 0 || nowMs() < Number(boat.endTimeMs)) &&
        canJoinLimit(g, s, roleId);
      if (canJoin) {
        // 先离开其它船舱
        if (boat.cabins.some(function (c) { return (c.roleIds || []).some(function (rid) { return Number(rid) === roleId; }); })) {
          boat.cabins.forEach(function (c) {
            if (Number(c.pos) !== pos) {
              c.roleIds = (c.roleIds || []).filter(function (rid) { return Number(rid) !== roleId; });
            }
          });
        }
        if (!cabin.roleIds || !cabin.roleIds.some(function (rid) { return Number(rid) === roleId; })) {
          if ((cabin.roleIds || []).length < cabinCapacity()) {
            if (!Array.isArray(cabin.roleIds)) cabin.roleIds = [];
            cabin.roleIds.push(roleId);
            persist();
          }
        }
      }
      store.save();
      return [detailResp(g, s, boat, {}), queryResp(g, s)];
    },

    CSRefreshGuildFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const g = currentGuild(s);
      const uid = Number(body && body.Id) || 0;
      if (!g) {
        return [
          { name: "SCQueryGuildFairyBoatDetailResp", obj: { Boat: {} } },
          { name: "SCQueryGuildFairyBoatResp", obj: { Boat: [], SetOutPaidGuildFairyBoatCount: 0 } }
        ];
      }
      const st = ensureBoatState(g);
      clockBoats(g, st, nowMs());
      const boat = st.boats.find(function (b) { return Number(b.uid) === uid; }) || st.boats.find(function (b) { return Number(b.endTimeMs) <= 0; });
      const cost = refreshCostPer();
      const itemId = refreshItemId();
      const isGold = Number(boat && boat.guildBoatType) === 2;
      if (boat && Number(boat.endTimeMs) <= 0 && (isGold || C.hasItems(s, itemId, cost))) {
        if (!isGold) C.consumeItems(s, itemId, cost);
        boat.refreshCount = (Number(boat.refreshCount) || 0) + 1;
        const frac = nowMs() - Math.floor(nowMs() / 1000) * 1000;
        boat.cabins.forEach(function (c, idx) {
          const q = isGold ? 6 : pickCabinQuality(boat.refreshCount, boat.uid * 3571 + boat.refreshCount * 7919 + idx * 131 + frac);
          c.quality = q;
          const pair = cabinRewardPair(q, idx, isGold);
          c.curRewards = [{ ItemId: pair.ItemId, ItemNum: pair.ItemNum }];
          c.totalRewards = [{ ItemId: pair.ItemId, ItemNum: pair.ItemNum, IsRobbed: false, Pos: idx }];
        });
        persist();
      }
      store.save();
      const out = [detailResp(g, s, boat, {}), queryResp(g, s)];
      if (api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSSetOutPaidGuildFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const g = currentGuild(s);
      if (!g) return [{ name: "SCSetOutPaidGuildFairyBoatResp", obj: {} }];
      const st = ensureBoatState(g);
      clockBoats(g, st, nowMs());
      if (Number(st.paidCount) < extraTrainNum()) {
        // 校验并消耗配置的玄金鲲鹏令（func_type=34 / quick_kind=8），不足或超次不发舟。
        const costIds = paidBoatItemIds();
        let costItem = 0;
        for (let i = 0; i < costIds.length; i++) {
          if (C.hasItems(s, costIds[i], 1)) { costItem = costIds[i]; break; }
        }
        if (costItem > 0 && C.consumeItems(s, costItem, 1)) {
          st.paidCount = (Number(st.paidCount) || 0) + 1;
          const gold = makeBoat(g, st, true, true);
          gold.guardRoleId = roleIdOf(s);
          gold.startTimeMs = nowMs();
          gold.endTimeMs = nowMs() + DEFAULT_TRIP_MS;
          st.boats.unshift(gold);
          persist();
        }
      }
      store.save();
      const paidOut = [
        { name: "SCSetOutPaidGuildFairyBoatResp", obj: {} },
        queryResp(g, s)
      ];
      if (api.itemListPush) paidOut.push(api.itemListPush(s));
      return paidOut;
    },

    CSThankGuildFairyBoatGuardReq: function (ctx, body) {
      const s = store.get();
      const roleId = roleIdOf(s);
      const g = currentGuild(s);
      const uid = Number(body && (body.UId || body.Uid)) || 0;
      let sendCount = Math.floor(Number(body && body.SendCount) || 0);
      if (sendCount > 3) sendCount = 3;
      if (!g) return [{ name: "SCQueryGuildFairyBoatResp", obj: { Boat: [], SetOutPaidGuildFairyBoatCount: 0 } }];
      const st = ensureBoatState(g);
      clockBoats(g, st, nowMs());
      const boat = st.boats.find(function (b) { return Number(b.uid) === uid; }) || st.boats.find(function (b) { return b.endTimeMs <= 0; });
      const itemId = refreshItemId();
      if (boat && Number(boat.guardRoleId) > 0 && Number(boat.guardRoleId) !== roleId &&
        sendCount > 0 && C.hasItems(s, itemId, sendCount)) {
        C.consumeItems(s, itemId, sendCount);
        const chatMax = thankChatMax();
        const chatIdx = ((Number(boat.nextThankId) || 1) * 7) % chatMax;
        if (!Array.isArray(boat.thankList)) boat.thankList = [];
        boat.thankList.unshift({
          id: Number(boat.nextThankId) || 1,
          roleId: roleId,
          sendCount: sendCount,
          recieved: false,
          chatCfgId: chatIdx,
          createTimeMs: nowMs()
        });
        boat.nextThankId = (Number(boat.nextThankId) || 1) + 1;
        persist();
      }
      store.save();
      const out = [queryResp(g, s)];
      if (api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSRecieveGuildFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const roleId = roleIdOf(s);
      const g = currentGuild(s);
      const uid = Number(body && (body.UId || body.Uid || body.Id)) || 0;
      let rewards = [];
      if (g) {
        const st = ensureBoatState(g);
        clockBoats(g, st, nowMs());
        const boat = st.boats.find(function (b) { return Number(b.uid) === uid; }) || st.boats.find(function (b) { return Number(b.guardRoleId) === roleId; });
        if (boat && Number(boat.guardRoleId) === roleId) {
          let total = 0;
          (boat.thankList || []).forEach(function (t) {
            if (!t.recieved && Number(t.sendCount) > 0) {
              total += Number(t.sendCount) || 0;
              t.recieved = true;
            }
          });
          if (total > 0) {
            const itemId = refreshItemId();
            if (api.addItem) api.addItem(s, itemId, total);
            rewards = [{ ItemId: itemId, ItemNum: total }];
            persist();
          }
        }
      }
      store.save();
      const out = [{ name: "SCRecieveGuildFairyBoatItemResp", obj: { Rewards: rewards } }];
      if (g) out.push(queryResp(g, s));
      if (rewards.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    }
  };

  return { handlers: handlers };
}

module.exports = createGuildFairyBoat;
