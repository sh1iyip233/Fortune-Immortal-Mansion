"use strict";
/*
 * 仙舟深度交互与共享仙舟（LuckyBoat / Share FairyBoat）。
 * 状态分布：
 *   - 共享仙舟池：world_state.data().fairyShareBoats（跨账号可见）
 *   - 玩家侧记录：s.fairyBoatShare（出航记录、战报、通缉、每日攻击计数等）
 */

function createGuildFairyBoatShare(api, C) {
  const store = api.store;

  function nowMs() { return Date.now(); }
  function roleIdOf(s) { return C.roleIdOf(s); }
  function todayKey() { return C.dayKey(Math.floor(nowMs() / 1000)); }
  function rewardRows() { return C.table("xianzhou_tbxianzhoureward") || []; }
  function attackLimit() { return Math.max(1, Number(C.constVal("xianzhou_attack_limit", 10)) || 10); }
  function dailyRobWinLimit() { return Math.max(1, Number(C.constVal("xianzhou_rob_num", 4)) || 4); }
  function targetRobLimit() { return Math.max(1, Number(C.constVal("xianzhou_robbed_num", 2)) || 2); }
  function shareCapacity() { return Math.max(1, Number(C.constVal("xianzhou_pink_people_num", 10)) || 10); }
  function shareLaunchLimit() { return Math.max(1, Number(C.constVal("xianzhou_pink_launch_limit", 1)) || 1); }
  function wantedLimit() { return 5; }
  function robRewardCount() { return 2; }

  function worldState() {
    if (!api.world || typeof api.world.data !== "function") return null;
    const wd = api.world.data();
    if (!wd.fairyShareBoats || typeof wd.fairyShareBoats !== "object") wd.fairyShareBoats = { boats: {}, nextId: 900001 };
    const ws = wd.fairyShareBoats;
    if (!ws.boats || typeof ws.boats !== "object") ws.boats = {};
    if (!Number.isFinite(Number(ws.nextId)) || Number(ws.nextId) < 1) ws.nextId = 900001;
    return ws;
  }

  function saveWorld() {
    if (!api.world) return;
    if (typeof api.world.saveNow === "function") api.world.saveNow();
    else if (typeof api.world.save === "function") api.world.save();
  }

  function ensurePlayerShare(s) {
    if (!s.fairyBoatShare || typeof s.fairyBoatShare !== "object") {
      s.fairyBoatShare = {
        setOutRecords: [], fightRecords: [], wantedList: [], victimList: [],
        daily: { day: "", attackCount: 0, robWinCount: 0 },
        nextLogId: 1, setOutCount: 0, getInCount: 0, shareDay: ""
      };
    }
    const st = s.fairyBoatShare;
    if (!Array.isArray(st.setOutRecords)) st.setOutRecords = [];
    if (!Array.isArray(st.fightRecords)) st.fightRecords = [];
    if (!Array.isArray(st.wantedList)) st.wantedList = [];
    if (!Array.isArray(st.victimList)) st.victimList = [];
    if (!st.daily || typeof st.daily !== "object") st.daily = { day: "", attackCount: 0, robWinCount: 0 };
    const day = todayKey();
    if (st.daily.day !== day) {
      st.daily.day = day;
      st.daily.attackCount = 0;
      st.daily.robWinCount = 0;
    }
    if (!Number(st.nextLogId)) st.nextLogId = 1;
    if (!Number(st.setOutCount)) st.setOutCount = 0;
    if (!Number(st.getInCount)) st.getInCount = 0;
    return st;
  }

  function rewardRowFor(cfgId) {
    const rows = rewardRows();
    return rows.find(function (r) { return Number(r.id) === Number(cfgId); }) ||
      rows.find(function (r) { return Number(r.quality) === 1; }) || rows[0] || null;
  }

  function boatRewardsFor(cfgId) {
    const row = rewardRowFor(cfgId) || {};
    const basicId = Number(row.basic_reward) || 3001;
    const robbedNum = Math.max(1, Number(row.robbed_basic_reward) || 20);
    const ex = Array.isArray(row.ex_reward) ? row.ex_reward.map(Number).filter(function (n) { return n > 0; }) : [];
    return {
      rewards: [{ ItemId: basicId, ItemNum: 1 }],
      robRewards: [{ ItemId: basicId, ItemNum: robbedNum }],
      bigRewards: ex.slice(0, 2).map(function (id) { return { ItemId: id, ItemNum: 1 }; })
    };
  }

  function tripMsFor(cfgId) {
    const row = rewardRowFor(cfgId) || {};
    const mins = Math.max(1, Number(row.xianzhou_time) || 30);
    return mins * 60 * 1000;
  }

  function shareCodeOf(nodeId) {
    return ("XB" + Number(nodeId || 0).toString(36).toUpperCase()).slice(0, 10);
  }

  function roleSimpleOf(roleId, s, fallbackName) {
    const rid = Number(roleId) || 0;
    if (!rid) return {};
    if (rid === roleIdOf(s)) {
      const g = C.ensureGuild(s);
      if (g) return C.memberSimple(g, rid, s);
      return api.roleSimpleStruct ? api.roleSimpleStruct(s, true) : {
        RoleId: rid, Name: (s.player && s.player.name) || "道友",
        CombatScore: api.playerCombatScore ? api.playerCombatScore(s) : 1
      };
    }
    if (typeof api.offlinePlayerInfo === "function") {
      const info = api.offlinePlayerInfo(rid);
      if (info && info.state) {
        return api.roleSimpleStruct ? api.roleSimpleStruct(info.state, false) : C.memberSimple(null, rid, s);
      }
    }
    const g = C.ensureGuild(s);
    if (g) {
      const m = (g.members || []).find(function (x) { return Number(x.roleId) === rid; });
      if (m) return C.memberSimple(g, rid, s);
    }
    return { RoleId: rid, Name: fallbackName || ("道友" + rid), CombatScore: 1, GuildId: 0, GuildName: "" };
  }

  function stateOfRole(roleId, s) {
    const rid = Number(roleId) || 0;
    if (rid === roleIdOf(s)) return s;
    if (typeof api.offlinePlayerInfo === "function") {
      const info = api.offlinePlayerInfo(rid);
      if (info && info.state) return info.state;
    }
    return null;
  }

  function armyDetailForRole(roleId, s, formationType) {
    const target = stateOfRole(roleId, s) || s;
    const power = Math.max(1, (api.playerCombatScore ? api.playerCombatScore(target) : 100) || 100);
    const owned = Array.isArray(target.fairies) ? target.fairies : [];
    const fairys = owned.slice(0, 5).map(function (f) {
      return {
        Id: Number(f.cfgId) || 0,
        Lvl: Number(f.level) || 1,
        StarSmallLvl: Number(f.starStage) || 0,
        StarBigLvl: Number(f.star) || 0,
        Gears: [],
        HonorLvl: Number(f.honorLvl) || 0,
        FightPower: Math.max(1, Math.round(power / Math.max(1, owned.length || 1))),
        FairyRealm: Number(f.realm) || 1,
        FairyTalent: Number(f.talentTree) || 0,
        CurrentCamp: Number(f.camp) || 0
      };
    });
    if (!fairys.length) {
      fairys.push({
        Id: 81000, Lvl: 1, StarSmallLvl: 0, StarBigLvl: 0, Gears: [],
        HonorLvl: 0, FightPower: Math.max(1, power), FairyRealm: 1, FairyTalent: 0, CurrentCamp: 0
      });
    }
    return {
      Fairys: fairys,
      Sutras: [],
      Combat: power,
      FormationType: Number(formationType) || 130001,
      FaBaoId: 0,
      FaBaoSkinInUse: 0,
      FabaoInfo: {}
    };
  }

  function factionGuildName(s) {
    const g = C.ensureGuild(s);
    return g ? (g.name || "") : "";
  }

  function newShareBoat(s, ws, opts) {
    opts = opts || {};
    const g = C.ensureGuild(s);
    const rid = roleIdOf(s);
    let srcCfgId = Number(opts.cfgId) || 0;
    let guardId = 0;
    let initialRoles = [];
    if (!srcCfgId && g && g.fairyBoat && Array.isArray(g.fairyBoat.boats) && g.fairyBoat.boats.length) {
      const gb = g.fairyBoat.boats.find(function (b) { return Number(b.endTimeMs) <= 0 || Number(b.endTimeMs) > nowMs(); }) || g.fairyBoat.boats[0];
      srcCfgId = Number(gb.cfgId) || 0;
      guardId = Number(gb.guardRoleId) || 0;
      (gb.cabins || []).forEach(function (c) {
        (c.roleIds || []).forEach(function (x) {
          const n = Number(x) || 0;
          if (n > 0 && initialRoles.indexOf(n) < 0) initialRoles.push(n);
        });
      });
    }
    if (!srcCfgId) {
      const rows = rewardRows();
      const pick = rows.find(function (r) { return Number(r.quality) === 1 && Number(r.id) >= 1000; }) || rows[0];
      srcCfgId = Number(pick && pick.id) || 1001;
    }
    if (!guardId) guardId = rid;
    const nodeId = Number(ws.nextId) || 900001;
    ws.nextId = nodeId + 1;
    const rewards = boatRewardsFor(srcCfgId);
    const start = nowMs();
    const totalMs = tripMsFor(srcCfgId);
    const rec = {
      nodeId: nodeId,
      ownerRoleId: rid,
      ownerName: (s.player && s.player.name) || "道友",
      ownerGuildId: g ? Number(g.id) || 0 : 0,
      ownerGuildName: g ? (g.name || "") : "",
      cfgId: srcCfgId,
      guardRoleId: guardId,
      startTimeMs: start,
      totalTimeMs: totalMs,
      endTimeMs: start + totalMs,
      rewards: rewards.rewards,
      robRewards: rewards.robRewards,
      curRewards: rewards.rewards.map(function (it) { return { ItemId: it.ItemId, ItemNum: it.ItemNum }; }),
      bigRewards: rewards.bigRewards,
      bigRewardRoleId: 0,
      roles: initialRoles,
      receiveRoleIds: [],
      shareCode: shareCodeOf(nodeId),
      refreshCount: 0,
      robCount: 0,
      roleRobMap: {},
      fightRecords: [],
      lastRobberName: "",
      lastRobberGuildName: "",
      vwid: 1,
      posX: 200 + ((nodeId * 7) % 400),
      posY: 200 + ((nodeId * 11) % 400),
      resourceType: 1,
      type: 1,
      isDoubleReward: false,
      isReceived: false,
      createdAtMs: start
    };
    ws.boats[String(nodeId)] = rec;
    return rec;
  }

  function ensureActiveShareBoat(s, ws) {
    if (!ws) return null;
    const now = nowMs();
    const active = Object.values(ws.boats).find(function (b) {
      return Number(b.endTimeMs) > now;
    });
    if (active) return active;
    return newShareBoat(s, ws, {});
  }

  function boatFightRecordObj(r) {
    return {
      IsWin: !!r.IsWin,
      roleSimple: r.roleSimple || {},
      CreateTimeSec: Math.floor((Number(r.CreateTimeMs) || 0) / 1000),
      ReplayId: String(r.ReplayId || ""),
      Rewards: Array.isArray(r.Rewards) ? r.Rewards : [],
      IsAttack: !!r.IsAttack,
      ReplayIdList: [],
      ExtraArmyList: [],
      Summary: r.Summary || {},
      LogId: Number(r.LogId) || 0,
      HasSummary: !!r.Summary
    };
  }

  function setOutRecordObj(r, s) {
    return {
      LogId: Number(r.LogId) || 0,
      CfgId: Number(r.CfgId) || 0,
      SetOutTimeSec: Number(r.SetOutTimeSec) || 0,
      Rewards: Array.isArray(r.Rewards) ? r.Rewards : [],
      RobbedRewards: Array.isArray(r.RobbedRewards) ? r.RobbedRewards : [],
      OwnerArmyInfo: r.OwnerArmyInfo || {},
      FightRecords: (r.FightRecords || []).map(boatFightRecordObj),
      TotalTime: Number(r.TotalTime) || 0,
      IsMark: !!r.IsMark,
      OwnerRoleSimple: r.OwnerRoleSimple || {},
      GuardRoleSimple: r.GuardRoleSimple || {},
      Vwid: Number(r.Vwid) || 1,
      ExtraArmyInfo: [],
      IsDoubleReward: !!r.IsDoubleReward
    };
  }

  function pushSetOutRecord(s, st, rec) {
    const logId = Number(st.nextLogId) || 1;
    st.nextLogId = logId + 1;
    st.setOutCount = (Number(st.setOutCount) || 0) + 1;
    const recOut = {
      LogId: logId,
      CfgId: rec.cfgId,
      SetOutTimeSec: Math.floor((Number(rec.startTimeMs) || nowMs()) / 1000),
      Rewards: rec.rewards.slice(),
      RobbedRewards: [],
      OwnerArmyInfo: armyDetailForRole(rec.ownerRoleId, s),
      FightRecords: [],
      TotalTime: Number(rec.totalTimeMs) || 0,
      IsMark: false,
      OwnerRoleSimple: roleSimpleOf(rec.ownerRoleId, s, rec.ownerName),
      GuardRoleSimple: roleSimpleOf(rec.guardRoleId || rec.ownerRoleId, s),
      Vwid: 1,
      IsDoubleReward: false
    };
    st.setOutRecords.unshift(recOut);
    if (st.setOutRecords.length > 50) st.setOutRecords.length = 50;
    return recOut;
  }

  function boatToFairyBoatInfo(rec, s, idx) {
    const r = rec || {};
    const viewer = roleIdOf(s);
    const received = Array.isArray(r.receiveRoleIds) && r.receiveRoleIds.indexOf(viewer) >= 0;
    return {
      NodeId: Number(r.nodeId) || 0,
      EndTimeMs: Number(r.endTimeMs) || 0,
      CfgId: Number(r.cfgId) || 1001,
      Rewards: Array.isArray(r.rewards) ? r.rewards : [],
      RobCount: Number(r.robCount) || 0,
      OwnerRoleId: Number(r.ownerRoleId) || 0,
      Vwid: Number(r.vwid) || 1,
      BoatIdx: Number(idx) || 0,
      ArmyInfo: armyDetailForRole(r.ownerRoleId, s),
      ArmyId: Number(r.guardRoleId || r.ownerRoleId) || 0,
      RobRewards: Array.isArray(r.robRewards) ? r.robRewards : [],
      roleSimple: roleSimpleOf(r.ownerRoleId, s, r.ownerName),
      RefreshCount: Number(r.refreshCount) || 0,
      pos: { X: Number(r.posX) || 0, Y: Number(r.posY) || 0, Vwid: Number(r.vwid) || 1 },
      TotalTimeMs: Number(r.totalTimeMs) || 0,
      LastRobberName: r.lastRobberName || "",
      LastRobberGuildName: r.lastRobberGuildName || "",
      ArmyInfoV2: {},
      BoatType: Number(r.type) || 1,
      GuardRoleId: Number(r.guardRoleId) || 0,
      RoleList: (r.roles || []).map(function (rid) { return roleSimpleOf(rid, s); }),
      StartTimeMs: Number(r.startTimeMs) || 0,
      OwnGuildId: Number(r.ownerGuildId) || 0,
      IsFromShare: true,
      GuildId: Number(r.ownerGuildId) || 0,
      ResourceType: Number(r.resourceType) || 1,
      ShareCode: r.shareCode || "",
      RoleRobMap: r.roleRobMap || {},
      ArmyList: [],
      IsReceived: received || !!r.isReceived,
      IsDoubleReward: !!r.isDoubleReward
    };
  }

  function boatToShareLog(rec, s) {
    const r = rec || {};
    return {
      NodeId: Number(r.nodeId) || 0,
      EndTimeMs: Number(r.endTimeMs) || 0,
      StartTimeMs: Number(r.startTimeMs) || 0,
      GuardRoleId: Number(r.guardRoleId) || 0,
      RoleList: (r.roles || []).map(function (rid) { return roleSimpleOf(rid, s); }),
      CurRewards: Array.isArray(r.curRewards) ? r.curRewards : [],
      RobRewards: Array.isArray(r.robRewards) ? r.robRewards : [],
      BigRewards: Array.isArray(r.bigRewards) ? r.bigRewards : [],
      BigRewardRoleId: Number(r.bigRewardRoleId) || 0,
      RecieveRoleIdList: Array.isArray(r.receiveRoleIds) ? r.receiveRoleIds.map(Number) : [],
      OwnGuildId: Number(r.ownerGuildId) || 0,
      ShareCode: r.shareCode || "",
      Type: Number(r.type) || 1
    };
  }

  function boatToSimple(rec, s) {
    const roles = Array.isArray(rec.roles) ? rec.roles : [];
    return {
      roleSimple: roleSimpleOf(rec.ownerRoleId, s, rec.ownerName),
      ResourceType: Number(rec.resourceType) || 1,
      Vwid: Number(rec.vwid) || 1,
      NodeId: Number(rec.nodeId) || 0,
      IsFull: roles.length >= shareCapacity(),
      OnBoatRoleList: roles.map(Number)
    };
  }

  function guildBoatStruct(g, s) {
    if (!g || !g.fairyBoat || !Array.isArray(g.fairyBoat.boats) || !g.fairyBoat.boats.length) return {};
    const b = g.fairyBoat.boats[0] || {};
    const guard = Number(b.guardRoleId) > 0 ? roleSimpleOf(b.guardRoleId, s) : {};
    return {
      GuildId: Number(g.id) || 0,
      UId: Number(b.uid) || 0,
      GuardRoleSimple: guard,
      CfgId: Number(b.cfgId) || 1001,
      GuardRewards: b.guardRewards || [],
      ParticipateInfos: (b.cabins || []).map(function (c) {
        return {
          Pos: Number(c.pos) || 0,
          CurRewards: c.curRewards || [],
          RobRewards: c.robRewards || [],
          TotalRewards: c.totalRewards || [],
          RoleSimples: (c.roleIds || []).map(function (rid) { return roleSimpleOf(rid, s); }),
          Quality: Number(c.quality) || 1
        };
      }),
      RobCount: Number(b.robCount) || 0,
      RefreshCount: Number(b.refreshCount) || 0,
      StartTimeMs: Number(b.startTimeMs) || 0,
      EndTimeMs: Number(b.endTimeMs) || 0,
      LastRobbedTimeMs: Number(b.lastRobbedTimeMs) || 0,
      ArmyDetails: [],
      Position: { X: Number(b.posX) || 0, Y: Number(b.posY) || 0, Vwid: Number(b.worldId) || 1 },
      GuardRobRewards: b.guardRobRewards || [],
      TotalRewards: [],
      FabaoInfo: {},
      ThankInfoList: [],
      FightRecords: [],
      RobLimit: targetRobLimit(),
      IsFromShare: false,
      GuildBoatType: Number(b.guildBoatType) || 1,
      RoleRobMap: b.roleRobMap || {}
    };
  }

  function findBoat(ws, nodeId) {
    if (!ws || !nodeId) return null;
    return ws.boats[String(nodeId)] || ws.boats[String(Number(nodeId))] || null;
  }

  function playerOwnBoats(ws, roleId) {
    if (!ws) return [];
    return Object.values(ws.boats).filter(function (b) { return Number(b.ownerRoleId) === Number(roleId); })
      .sort(function (a, b) { return (Number(a.startTimeMs) || 0) - (Number(b.startTimeMs) || 0) || (Number(a.nodeId) - Number(b.nodeId)); });
  }

  function enemyPowerFor(rec, s) {
    const owner = stateOfRole(rec.ownerRoleId, s);
    if (owner && owner !== s) {
      return Math.max(1, (api.playerCombatScore ? api.playerCombatScore(owner) : 100) || 100);
    }
    // 守护者若为本仙门真实成员，则读取其战力
    if (rec.guardRoleId && rec.ownerGuildId && typeof api.guildById === "function") {
      const tg = api.guildById(rec.ownerGuildId);
      if (tg && Array.isArray(tg.members)) {
        const m = tg.members.find(function (x) { return Number(x.roleId) === Number(rec.guardRoleId); });
        if (m && Number(m.battleScore) > 0) return Number(m.battleScore);
      }
    }
    return 100;
  }

  function grantRewardList(s, list, out) {
    const granted = [];
    (list || []).forEach(function (it) {
      const iid = Number(it && it.ItemId) || 0;
      const num = Number(it && it.ItemNum) || 0;
      if (iid > 0 && num > 0) {
        if (api.addItem) api.addItem(s, iid, num);
        const item = { ItemId: iid, ItemNum: num };
        granted.push(item);
        if (out) out.push(item);
      }
    });
    return granted;
  }

  function takeBoatRobRewards(s, rec) {
    const items = [];
    if (!rec) return items;
    const pools = [];
    if (Array.isArray(rec.curRewards) && rec.curRewards.length) pools.push(rec.curRewards);
    if (Array.isArray(rec.robRewards) && rec.robRewards.length) pools.push(rec.robRewards);
    const pool = pools[0] || [];
    let taken = 0;
    for (let i = pool.length - 1; i >= 0 && taken < robRewardCount(); i--) {
      const it = pool[i];
      const iid = Number(it && it.ItemId) || 0;
      const num = Number(it && it.ItemNum) || 0;
      if (!(iid > 0) || !(num > 0)) continue;
      if (api.addItem) api.addItem(s, iid, num);
      items.push({ ItemId: iid, ItemNum: num });
      pool.splice(i, 1);
      taken += 1;
    }
    if (Array.isArray(rec.robRewards)) rec.robRewards = rec.robRewards;
    return items;
  }

  function summaryObj(rec, logId) {
    return {
      BattleResult: rec && rec.IsWin ? 1 : 2,
      BattleTs: Number((rec && (rec.CreateTimeMs || rec.AttackTimeMs)) || nowMs()),
      BatchId: Number(logId) || 0,
      HappenVwid: 1
    };
  }

  const handlers = {
    CSQueryShareFairyBoatListReq: function (ctx, body) {
      const s = store.get();
      ensurePlayerShare(s);
      const ws = worldState();
      ensureActiveShareBoat(s, ws);
      const boats = ws ? Object.values(ws.boats).sort(function (a, b) {
        return (Number(b.startTimeMs) || 0) - (Number(a.startTimeMs) || 0);
      }).map(function (b) { return boatToShareLog(b, s); }) : [];
      saveWorld();
      store.save();
      return [{ name: "SCQueryShareFairyBoatListResp", obj: { Boats: boats } }];
    },

    CSSetOutShareFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const ws = worldState();
      const day = todayKey();
      // 每日共享放舟次数上限（xianzhou_pink_launch_limit）
      if (st.shareDay === day && (Number(st.shareDayCount) || 0) >= shareLaunchLimit()) {
        const boats = ws ? Object.values(ws.boats).map(function (b) { return boatToShareLog(b, s); }) : [];
        return [{ name: "SCQueryShareFairyBoatListResp", obj: { Boats: boats } }];
      }
      const sourceNode = Number(body && body.NodeId) || 0;
      let rec = sourceNode > 0 ? findBoat(ws, sourceNode) : null;
      if (!rec || Number(rec.ownerRoleId) !== roleIdOf(s)) {
        rec = newShareBoat(s, ws, { nodeId: sourceNode || 0 });
      }
      st.shareDay = day;
      st.shareDayCount = (Number(st.shareDayCount) || 0) + 1;
      pushSetOutRecord(s, st, rec);
      saveWorld();
      store.save();
      const boats = ws ? Object.values(ws.boats).map(function (b) { return boatToShareLog(b, s); }) : [];
      return [{ name: "SCQueryShareFairyBoatListResp", obj: { Boats: boats } }];
    },

    CSQueryShareBoatByCodeReq: function (ctx, body) {
      const s = store.get();
      const ws = worldState();
      const code = String((body && body.Code) || "").trim().toUpperCase();
      const nodeId = Number(body && body.NodeId) || 0;
      const hits = [];
      if (ws) {
        Object.values(ws.boats).forEach(function (b) {
          const matchCode = code && String(b.shareCode || "").toUpperCase() === code;
          const matchNode = nodeId > 0 && Number(b.nodeId) === nodeId;
          if (matchCode || matchNode) hits.push(boatToSimple(b, s));
        });
      }
      return [{ name: "SCQueryGuildReadyShareBoatResp", obj: { Boats: hits } }];
    },

    CSQueryOtherFairyBoatInfoReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const ws = worldState();
      ensureActiveShareBoat(s, ws);
      const now = nowMs();
      const selfId = roleIdOf(s);
      const boats = [];
      if (ws) {
        Object.values(ws.boats).forEach(function (b, i) {
          if (Number(b.ownerRoleId) === selfId) return;
          if (Number(b.endTimeMs) <= now) return;
          boats.push(boatToFairyBoatInfo(b, s, i));
        });
      }
      const g = C.ensureGuild(s);
      saveWorld();
      store.save();
      return [{
        name: "SCQueryOtherFairyBoatInfoResp",
        obj: {
          Boats: boats,
          RobCount: Number(st.daily.attackCount) || 0,
          WantedList: st.wantedList.map(Number),
          VictimList: st.victimList.map(Number),
          ForbidSelfServer: !!(body && body.ForbidSelfServer),
          GuildBoat: guildBoatStruct(g, s)
        }
      }];
    },

    CSRefreshOtherFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const ws = worldState();
      ensureActiveShareBoat(s, ws);
      const now = nowMs();
      const selfId = roleIdOf(s);
      const boats = [];
      if (ws) {
        Object.values(ws.boats).forEach(function (b, i) {
          if (Number(b.endTimeMs) <= now) return;
          if (Number(b.ownerRoleId) === selfId && !body.IsGuide) return;
          boats.push(boatToFairyBoatInfo(b, s, i));
        });
      }
      const g = C.ensureGuild(s);
      saveWorld();
      store.save();
      return [{
        name: "SCRefreshOtherFairyBoatResp",
        obj: { Boats: boats, ForbidSelfServer: !!(body && body.ForbidSelfServer), GuildBoat: guildBoatStruct(g, s) }
      }];
    },

    CSGetFairyBoatRewardReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const ws = worldState();
      const idx = Number(body && body.BoatIdx) || 0;
      const own = playerOwnBoats(ws, roleIdOf(s));
      const rec = own[idx] || null;
      if (!rec) {
        return [{
          name: "SCGetFairyBoatRewardResp",
          obj: {
            Items: [],
            boat: { NodeId: 0, Rewards: [], RobRewards: [], RoleList: [], ArmyList: [], RoleRobMap: {} }
          }
        }];
      }
      const now = nowMs();
      const viewer = roleIdOf(s);
      const already = Array.isArray(rec.receiveRoleIds) && rec.receiveRoleIds.indexOf(viewer) >= 0;
      let items = [];
      if (!already && now >= Number(rec.endTimeMs)) {
        items = grantRewardList(s, rec.rewards, null);
        if (!Array.isArray(rec.receiveRoleIds)) rec.receiveRoleIds = [];
        rec.receiveRoleIds.push(viewer);
        rec.isReceived = true;
        // 附带将本次结算写入出航记录的 RobbedRewards
        const outRec = st.setOutRecords.find(function (r) { return Number(r.CfgId) === Number(rec.cfgId) && !r._settled; });
        if (outRec) outRec._settled = true;
        saveWorld();
        store.save();
      }
      const out = [{
        name: "SCGetFairyBoatRewardResp",
        obj: { Items: items, boat: boatToFairyBoatInfo(rec, s, idx) }
      }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSQueryFairyBoatDetailReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const ws = worldState();
      const nodeId = Number(body && body.NodeId) || 0;
      const rec = findBoat(ws, nodeId);
      if (!rec) {
        return [{
          name: "SCQueryFairyBoatDetailResp",
          obj: { Boat: { NodeId: 0, Rewards: [], RobRewards: [], RoleList: [], ArmyList: [], RoleRobMap: {} }, RobCount: Number(st.daily.attackCount) || 0, ShareBoatSetOutCount: Number(st.setOutCount) || 0, ShareBoatGetInCount: Number(st.getInCount) || 0 }
        }];
      }
      return [{
        name: "SCQueryFairyBoatDetailResp",
        obj: {
          Boat: boatToFairyBoatInfo(rec, s, 0),
          RobCount: Number(st.daily.attackCount) || 0,
          ShareBoatSetOutCount: Number(st.setOutCount) || 0,
          ShareBoatGetInCount: Number(st.getInCount) || 0
        }
      }];
    },

    CSQueryFairyBoatFightRecordReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      return [{
        name: "SCQueryFairyBoatFightRecordResp",
        obj: { Records: st.fightRecords.map(boatFightRecordObj) }
      }];
    },

    CSQueryFairyBoatFightRecordDetailReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const logId = Number(body && body.LogId) || 0;
      const rec = st.fightRecords.find(function (r) { return Number(r.LogId) === logId; }) || null;
      return [{
        name: "SCQueryFairyBoatFightRecordDetailResp",
        obj: { LogId: logId, Summary: rec ? summaryObj(rec, rec.LogId) : {} }
      }];
    },

    CSQueryFairyBoatSetOutRecordReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      return [{
        name: "SCQueryFairyBoatSetOutRecordResp",
        obj: { Records: st.setOutRecords.map(function (r) { return setOutRecordObj(r, s); }) }
      }];
    },

    CSQueryFairyBoatSetOutMarkReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      return [{
        name: "SCQueryFairyBoatSetOutMark",
        obj: { Records: st.setOutRecords.filter(function (r) { return !!r.IsMark; }).map(function (r) { return setOutRecordObj(r, s); }) }
      }];
    },

    CSMarkFairyBoatSetOutRecordReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const id = Number(body && body.Id) || 0;
      const rec = st.setOutRecords.find(function (r) { return Number(r.LogId) === id; });
      if (rec) { rec.IsMark = true; store.save(); }
      return [{ name: "SCMarkFairyBoatSetOutRecordResp", obj: {} }];
    },

    CSUnMarkFairyBoatSetOutRecordReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const id = Number(body && body.Id) || 0;
      const rec = st.setOutRecords.find(function (r) { return Number(r.LogId) === id; });
      if (rec) { rec.IsMark = false; store.save(); }
      return [{ name: "SCUnMarkFairyBoatSetOutRecordResp", obj: {} }];
    },

    CSSetFairyBoatWantedRoleReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const target = Number(body && body.WantedRoleId) || 0;
      let exists = false;
      if (target > 0) {
        if (target === roleIdOf(s)) exists = true;
        else if (typeof api.offlinePlayerInfo === "function") {
          const info = api.offlinePlayerInfo(target);
          if (info && info.state && info.state.player) exists = true;
        }
        const g = C.ensureGuild(s);
        if (!exists && g && (g.members || []).some(function (m) { return Number(m.roleId) === target; })) exists = true;
      }
      if (exists && st.wantedList.indexOf(target) < 0 && st.wantedList.length < wantedLimit()) {
        st.wantedList.push(target);
        store.save();
      }
      return [{ name: "SCSetFairyBoatWantedRoleResp", obj: { WantedList: st.wantedList.map(Number) } }];
    },

    CSQueryFairyBoatSetOutRecordDetailReq: function (ctx, body) {
      const s = store.get();
      const targetRoleId = Number(body && body.TargetRoleId) || roleIdOf(s);
      const nodeId = Number(body && body.NodeId) || 0;
      const ws = worldState();
      let record = {};
      let wanted = [];
      const target = stateOfRole(targetRoleId, s);
      if (!target) {
        return [{ name: "SCQueryFairyBoatSetOutRecordDetailResp", obj: { record: {}, WantedList: [] } }];
      }
      const tst = ensurePlayerShare(target);
      wanted = tst.wantedList.map(Number);
      const found = tst.setOutRecords.find(function (r) {
        if (nodeId > 0) {
          const rec = findBoat(ws, nodeId);
          return rec && Number(rec.ownerRoleId) === targetRoleId && Number(r.CfgId) === Number(rec.cfgId);
        }
        return false;
      }) || tst.setOutRecords[0] || null;
      if (found) record = setOutRecordObj(found, s);
      else if (nodeId > 0) {
        const rec = findBoat(ws, nodeId);
        if (rec) {
          record = {
            LogId: Number(rec.nodeId) || 0,
            CfgId: Number(rec.cfgId) || 0,
            SetOutTimeSec: Math.floor((Number(rec.startTimeMs) || 0) / 1000),
            Rewards: rec.rewards || [],
            RobbedRewards: rec.robRewards || [],
            OwnerArmyInfo: armyDetailForRole(rec.ownerRoleId, s),
            FightRecords: (rec.fightRecords || []).map(boatFightRecordObj),
            TotalTime: Number(rec.totalTimeMs) || 0,
            IsMark: false,
            OwnerRoleSimple: roleSimpleOf(rec.ownerRoleId, s, rec.ownerName),
            GuardRoleSimple: roleSimpleOf(rec.guardRoleId || rec.ownerRoleId, s),
            Vwid: 1,
            ExtraArmyInfo: [],
            IsDoubleReward: !!rec.isDoubleReward
          };
        }
      }
      return [{ name: "SCQueryFairyBoatSetOutRecordDetailResp", obj: { record: record, WantedList: wanted } }];
    },

    CSGetShareFairyBoatRewardsReq: function (ctx, body) {
      const s = store.get();
      const ws = worldState();
      const nodeId = Number(body && body.NodeId) || 0;
      const rec = findBoat(ws, nodeId);
      if (!rec) {
        return [{ name: "SCGetShareFairyBoatRewardsResp", obj: { Rewards: [], RobRewards: [], BigRewards: [], Boat: {} } }];
      }
      const viewer = roleIdOf(s);
      if (!Array.isArray(rec.receiveRoleIds)) rec.receiveRoleIds = [];
      const already = rec.receiveRoleIds.indexOf(viewer) >= 0;
      let rewards = [];
      let bigRewards = [];
      if (!already && (rec.ownerRoleId === viewer || (rec.roles || []).indexOf(viewer) >= 0 || rec.ownerRoleId > 0)) {
        // 允许持有链接/代码的玩家领取分享仙舟基础奖励；已领则不可重复领
        rewards = grantRewardList(s, rec.rewards, null);
        if (Number(rec.bigRewardRoleId) === viewer) {
          bigRewards = grantRewardList(s, rec.bigRewards, null);
        }
        rec.receiveRoleIds.push(viewer);
        saveWorld();
        store.save();
      }
      const out = [{
        name: "SCGetShareFairyBoatRewardsResp",
        obj: {
          Rewards: rewards,
          RobRewards: rec.robRewards || [],
          BigRewards: bigRewards,
          Boat: boatToShareLog(rec, s)
        }
      }];
      if (rewards.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    },

    CSGetInShareBoatReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const ws = worldState();
      const nodeId = Number(body && body.NodeId) || 0;
      const rec = findBoat(ws, nodeId);
      const viewer = roleIdOf(s);
      if (!rec || Number(rec.endTimeMs) <= nowMs()) {
        return [{ name: "SCGetInShareBoatResp", obj: { Boat: {} } }];
      }
      if (!Array.isArray(rec.roles)) rec.roles = [];
      const full = rec.roles.length >= shareCapacity();
      if (!full && rec.roles.indexOf(viewer) < 0) {
        rec.roles.push(viewer);
        st.getInCount = (Number(st.getInCount) || 0) + 1;
        saveWorld();
        store.save();
      }
      return [{ name: "SCGetInShareBoatResp", obj: { Boat: full && rec.roles.indexOf(viewer) < 0 ? {} : boatToFairyBoatInfo(rec, s, 0) } }];
    },

    CSQueryFairyBoatTargetRoleFormationDetailReq: function (ctx, body) {
      const s = store.get();
      const targetRoleId = Number(body && body.TargetRoleId) || roleIdOf(s);
      const formationType = Number(body && body.FormationType) || 130001;
      const target = stateOfRole(targetRoleId, s);
      if (!target) {
        return [{ name: "SCQueryFairyBoatTargetRoleFormationDetailResp", obj: { ArmyDetail: {}, roleSimple: {} } }];
      }
      return [{
        name: "SCQueryFairyBoatTargetRoleFormationDetailResp",
        obj: {
          ArmyDetail: armyDetailForRole(targetRoleId, s, formationType),
          roleSimple: roleSimpleOf(targetRoleId, s)
        }
      }];
    },

    CSQueryGuildReadyShareBoatReq: function (ctx, body) {
      const s = store.get();
      const g = C.ensureGuild(s);
      const ws = worldState();
      const list = [];
      if (g && g.fairyBoat && Array.isArray(g.fairyBoat.boats)) {
        g.fairyBoat.boats.forEach(function (b) {
          const roles = [];
          (b.cabins || []).forEach(function (c) {
            (c.roleIds || []).forEach(function (rid) { if (roles.indexOf(Number(rid)) < 0) roles.push(Number(rid)); });
          });
          list.push({
            roleSimple: roleSimpleOf(Number(b.guardRoleId) || roleIdOf(s), s),
            ResourceType: 1,
            Vwid: Number(b.worldId) || 1,
            NodeId: Number(b.uid) || 0,
            IsFull: roles.length >= shareCapacity() * Math.max(1, (b.cabins || []).length),
            OnBoatRoleList: roles
          });
        });
      }
      if (ws) {
        Object.values(ws.boats).forEach(function (b) {
          if (Number(b.endTimeMs) <= nowMs()) return;
          list.push(boatToSimple(b, s));
        });
      }
      return [{ name: "SCQueryGuildReadyShareBoatResp", obj: { Boats: list } }];
    },

    CSAttackFairyBoatReq: function (ctx, body) {
      const s = store.get();
      const st = ensurePlayerShare(s);
      const ws = worldState();
      const nodeId = Number(body && body.NodeId) || 0;
      const rec = findBoat(ws, nodeId);
      const viewer = roleIdOf(s);
      const reject = function (errCode, result) {
        return [{
          name: "SCAttackFairyBoatWinResp",
          obj: { Items: [], result: result || 2, BattleReportUrl: "", RespV2: {}, ErrCode: errCode, ProtectedRewards: [], FightRespList: [], Summary: {} }
        }];
      };
      if (!rec) return reject(1);
      if (Number(rec.ownerRoleId) === viewer) return reject(1);
      const now = nowMs();
      if (Number(rec.endTimeMs) <= now) return reject(3);
      if ((Number(rec.robCount) || 0) >= targetRobLimit()) return reject(4);
      if (Number(st.daily.attackCount) >= attackLimit()) return reject(2);
      const selfPower = Math.max(1, (api.playerCombatScore ? api.playerCombatScore(s) : 100) || 100);
      const enemyCombat = enemyPowerFor(rec, s);
      const win = selfPower >= enemyCombat;
      if (body && body.Query) {
        return [{
          name: "SCAttackFairyBoatWinResp",
          obj: {
            Items: [], result: win ? 1 : 2, BattleReportUrl: "", RespV2: {},
            ErrCode: 0, ProtectedRewards: [], FightRespList: [],
            Summary: { BattleResult: win ? 1 : 2, BattleTs: now, BatchId: 0, HappenVwid: Number(rec.vwid) || 1 }
          }
        }];
      }
      if (win && Number(st.daily.robWinCount) >= dailyRobWinLimit()) return reject(4);
      st.daily.attackCount = (Number(st.daily.attackCount) || 0) + 1;
      const items = [];
      const logId = Number(st.nextLogId) || 1;
      st.nextLogId = logId + 1;
      const summary = { BattleResult: win ? 1 : 2, BattleTs: now, BatchId: logId, HappenVwid: Number(rec.vwid) || 1 };
      const roleSim = roleSimpleOf(viewer, s);
      if (win) {
        st.daily.robWinCount = (Number(st.daily.robWinCount) || 0) + 1;
        takeBoatRobRewards(s, rec).forEach(function (it) { items.push({ ItemId: it.ItemId, ItemNum: it.ItemNum }); });
        rec.robCount = (Number(rec.robCount) || 0) + 1;
        if (!rec.roleRobMap || typeof rec.roleRobMap !== "object") rec.roleRobMap = {};
        rec.roleRobMap[String(viewer)] = (Number(rec.roleRobMap[String(viewer)]) || 0) + 1;
        rec.lastRobberName = (s.player && s.player.name) || "道友";
        rec.lastRobberGuildName = factionGuildName(s);
        if (st.victimList.indexOf(Number(rec.ownerRoleId)) < 0) st.victimList.push(Number(rec.ownerRoleId));
        // 目标船被掠夺扣减 curRewards/RobRewards 已在 takeBoatRobRewards 中扣除
        rec.robRewards = rec.robRewards || [];
      }
      if (!Array.isArray(rec.fightRecords)) rec.fightRecords = [];
      rec.fightRecords.unshift({
        IsWin: win, roleSimple: roleSim, CreateTimeSec: Math.floor(now / 1000),
        ReplayId: String(logId), Rewards: items, IsAttack: true, IsBaseAttack: false,
        LogId: logId, CreateTimeMs: now, Summary: summary
      });
      if (rec.fightRecords.length > 50) rec.fightRecords.length = 50;
      st.fightRecords.unshift({
        IsWin: win, roleSimple: roleSim, CreateTimeSec: Math.floor(now / 1000),
        ReplayId: String(logId), Rewards: items, IsAttack: true,
        LogId: logId, CreateTimeMs: now, Summary: summary
      });
      if (st.fightRecords.length > 50) st.fightRecords.length = 50;
      // 写入对手（被掠夺船主）战报
      const ownerState = stateOfRole(rec.ownerRoleId, s);
      if (ownerState && ownerState !== s) {
        const ost = ensurePlayerShare(ownerState);
        ost.fightRecords.unshift({
          IsWin: !win, roleSimple: roleSim, CreateTimeSec: Math.floor(now / 1000),
          ReplayId: String(logId), Rewards: items, IsAttack: false,
          LogId: logId, CreateTimeMs: now, Summary: summary
        });
        if (ost.fightRecords.length > 50) ost.fightRecords.length = 50;
        if (typeof api.applyToOtherPlayer === "function") {
          api.applyToOtherPlayer(Number(rec.ownerRoleId), function (other) {
            const ost2 = ensurePlayerShare(other);
            if (!ost2.fightRecords.some(function (r) { return Number(r.LogId) === logId && !r.IsAttack; })) {
              ost2.fightRecords.unshift({
                IsWin: !win, roleSimple: roleSim, CreateTimeSec: Math.floor(now / 1000),
                ReplayId: String(logId), Rewards: items, IsAttack: false,
                LogId: logId, CreateTimeMs: now, Summary: summary
              });
            }
          });
        }
      }
      saveWorld();
      store.save();
      const out = [{
        name: "SCAttackFairyBoatWinResp",
        obj: {
          Items: items,
          result: win ? 1 : 2,
          BattleReportUrl: "",
          RespV2: {},
          ErrCode: 0,
          ProtectedRewards: [],
          FightRespList: [],
          Summary: summary
        }
      }];
      if (items.length && api.itemListPush) out.push(api.itemListPush(s));
      return out;
    }
  };

  const responseNames = {
    CSQueryShareFairyBoatListReq: "SCQueryShareFairyBoatListResp",
    CSSetOutShareFairyBoatReq: "SCQueryShareFairyBoatListResp",
    CSQueryShareBoatByCodeReq: "SCQueryGuildReadyShareBoatResp",
    CSQueryOtherFairyBoatInfoReq: "SCQueryOtherFairyBoatInfoResp",
    CSRefreshOtherFairyBoatReq: "SCRefreshOtherFairyBoatResp",
    CSGetFairyBoatRewardReq: "SCGetFairyBoatRewardResp",
    CSQueryFairyBoatDetailReq: "SCQueryFairyBoatDetailResp",
    CSQueryFairyBoatFightRecordReq: "SCQueryFairyBoatFightRecordResp",
    CSQueryFairyBoatFightRecordDetailReq: "SCQueryFairyBoatFightRecordDetailResp",
    CSQueryFairyBoatSetOutRecordReq: "SCQueryFairyBoatSetOutRecordResp",
    CSQueryFairyBoatSetOutMarkReq: "SCQueryFairyBoatSetOutMark",
    CSMarkFairyBoatSetOutRecordReq: "SCMarkFairyBoatSetOutRecordResp",
    CSUnMarkFairyBoatSetOutRecordReq: "SCUnMarkFairyBoatSetOutRecordResp",
    CSSetFairyBoatWantedRoleReq: "SCSetFairyBoatWantedRoleResp",
    CSQueryFairyBoatSetOutRecordDetailReq: "SCQueryFairyBoatSetOutRecordDetailResp",
    CSGetShareFairyBoatRewardsReq: "SCGetShareFairyBoatRewardsResp",
    CSGetInShareBoatReq: "SCGetInShareBoatResp",
    CSQueryFairyBoatTargetRoleFormationDetailReq: "SCQueryFairyBoatTargetRoleFormationDetailResp",
    CSQueryGuildReadyShareBoatReq: "SCQueryGuildReadyShareBoatResp",
    CSAttackFairyBoatReq: "SCAttackFairyBoatWinResp"
  };

  return { handlers: handlers, responseNames: responseNames };
}

module.exports = createGuildFairyBoatShare;
