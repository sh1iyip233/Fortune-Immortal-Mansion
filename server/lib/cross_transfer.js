"use strict";
/*
 * 赛季转服（跨服迁移）。
 *
 * 覆盖协议：
 *   CSSeasonServerTransferMainInfoReq / ListForPresidentReq / ListNormalReq /
 *   SetConditionReq / DealApplyReq / InviteReq / AcceptInviteReq /
 *   RejectInviteReq / SendApplyReq / CSSeaonServerTransferConfirmReq
 *
 * 服务端权威维护迁移时间线、各服迁移条件与名额、邀请/申请状态机以及
 * 成功迁移记录（落在 world_state.json 的 transfer 区）；本地单机用 server 1 / 2
 * 的真实存档模拟不同服务器，迁移确认时按 season_tbgeneralconfig 的
 * migration_identity_*_cost 扣除对应道具。
 */

function createTransfer(api, C) {
  const store = api.store;

  const DEFAULT_LEFT = { 1: 20, 2: 50, 3: 100, 4: 200 };
  const APPLY_NORMAL = { pending: 1, joining: 2, joined: 2, rejected: 0, "": 0 };
  const APPLY_PRESIDENT = { pending: 1, joining: 2, joined: 3, rejected: 0, "": 0 };
  const INVITE_NORMAL = { invited: 1, joining: 2, joined: 3, rejected: 0, "": 0 };
  const INVITE_PRESIDENT = { invited: 1, joining: 3, joined: 2, rejected: 0, "": 0 };

  function transferWorld() {
    const w = C.world.data();
    if (!w.transfer || typeof w.transfer !== "object") w.transfer = {};
    const tr = w.transfer;
    if (!tr.servers || typeof tr.servers !== "object") tr.servers = {};
    if (!tr.invites || typeof tr.invites !== "object") tr.invites = {};
    if (!tr.applies || typeof tr.applies !== "object") tr.applies = {};
    if (!tr.transferred || typeof tr.transferred !== "object") tr.transferred = {};
    if (!tr.cooldowns || typeof tr.cooldowns !== "object") tr.cooldowns = {};
    if (!Array.isArray(tr.history)) tr.history = [];
    if (!tr.timeline || typeof tr.timeline !== "object") tr.timeline = null;
    return tr;
  }

  function generalConfigRow() {
    const rows = C.table("season_tbgeneralconfig");
    return (rows[0] || {});
  }

  function headCountFloors() {
    const row = generalConfigRow();
    const baseWan = C.num(row.migration_default_power_wan, 1000) || 1000;
    const floor1 = Math.max(1, baseWan * 10000);
    return { 1: floor1, 2: Math.floor(floor1 / 2), 3: Math.floor(floor1 / 4) };
  }

  function ensureServerState(sid) {
    const tr = transferWorld();
    const key = String(C.num(sid, 1) || 1);
    if (!tr.servers[key] || typeof tr.servers[key] !== "object") tr.servers[key] = {};
    const sv = tr.servers[key];
    if (typeof sv.autoApprove !== "boolean") sv.autoApprove = false;
    if (!Number.isFinite(Number(sv.julingZhenLvLimit))) sv.julingZhenLvLimit = 0;
    if (!Number.isFinite(Number(sv.powerLimit))) sv.powerLimit = 0;
    if (!sv.leftHeadCount || typeof sv.leftHeadCount !== "object") {
      sv.leftHeadCount = Object.assign({}, DEFAULT_LEFT);
    }
    [1, 2, 3, 4].forEach(function (t) {
      if (!Number.isFinite(Number(sv.leftHeadCount[t]))) sv.leftHeadCount[t] = DEFAULT_LEFT[t];
    });
    if (!sv.headCountFloor || typeof sv.headCountFloor !== "object") {
      sv.headCountFloor = headCountFloors();
    }
    const floors = headCountFloors();
    [1, 2, 3].forEach(function (t) {
      if (!Number.isFinite(Number(sv.headCountFloor[t])) || !(Number(sv.headCountFloor[t]) > 0)) {
        sv.headCountFloor[t] = floors[t];
      }
    });
    return sv;
  }

  function ensureTimeline() {
    const tr = transferWorld();
    const now = Date.now();
    const tl = tr.timeline;
    if (!tl || !(C.num(tl.actEndTimeMs) > now) || !(C.num(tl.actEndTimeMs) > C.num(tl.actTransferStartTimeMs))) {
      tr.timeline = {
        actStartTimeMs: now - 2 * 86400 * 1000,
        actTransferStartTimeMs: now - 3600 * 1000,
        actEndTimeMs: now + 7 * 86400 * 1000,
        periodId: (tl && C.num(tl.periodId)) + 1 || 1
      };
      C.saveWorld();
    }
    return tr.timeline;
  }

  function periodId() {
    return C.num(ensureTimeline().periodId, 1) || 1;
  }

  function presidentRoleSimple(sid) {
    const totals = C.serverTotals();
    const info = totals.byServer[C.num(sid, 1) || 1] || {};
    if (info.topRole && info.topRole.state) return C.roleSimpleOfState(info.topRole.state, false);
    if (info.topGuild && typeof api.guildById === "function") {
      const g = api.guildById(info.topGuild.guildId);
      const presId = g && C.num(g.presidentRoleId);
      if (presId) return C.realRoleSimple(presId);
      if (g && Array.isArray(g.members)) {
        const m = g.members.find(function (x) { return C.num(x.position) === 1; });
        if (m) return C.realRoleSimple(m.roleId);
      }
    }
    return C.placeholderSimple(0, "暂无天尊", { CombatScore: 1, ServerId: sid, OrgServerId: sid });
  }

  function isPresident(s) {
    const sid = C.serverIdOf(s);
    const pres = presidentRoleSimple(sid);
    return C.num(pres && pres.RoleId) === C.roleIdOf(s);
  }

  function headCountTypeForState(s, targetServerId) {
    const sv = ensureServerState(targetServerId);
    const power = Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1));
    const f1 = C.num(sv.headCountFloor[1]);
    const f2 = C.num(sv.headCountFloor[2]);
    const f3 = C.num(sv.headCountFloor[3]);
    if (power >= f1) return 1; // Hero
    if (power >= f2) return 2; // T0
    if (power >= f3) return 3; // T1
    return 4; // T2
  }

  function transferCostFor(s, headCountType) {
    const row = generalConfigRow();
    const tier = Math.max(1, Math.min(4, C.num(headCountType, 4) || 4));
    const key = "migration_identity_" + (tier - 1) + "_cost";
    const raw = row[key] || row.migration_identity_0_cost || [[71008, 2]];
    return C.pairsToItems(raw);
  }

  function serverInfoList(s) {
    const mySid = C.serverIdOf(s);
    return [1, 2].map(function (sid) {
      const sv = ensureServerState(sid);
      return {
        OrgServerId: sid,
        OrgServerLevel: sid === 1 ? 1 : 2,
        LeftHeadCount: Object.assign({}, sv.leftHeadCount),
        AutoApprove: !!sv.autoApprove,
        JulingZhenLvLimit: C.num(sv.julingZhenLvLimit),
        PowerLimit: C.num(sv.powerLimit),
        President: presidentRoleSimple(sid),
        AccountRoleCount: sid === mySid ? 1 : 0,
        AccountRoleCountLimit: 3,
        HeadCountFloor: Object.assign({}, sv.headCountFloor)
      };
    });
  }

  function hasTransferredRoleId(roleId) {
    const tr = transferWorld();
    const rec = tr.transferred[String(C.num(roleId))];
    return !!(rec && C.num(rec.periodId) === periodId());
  }

  function transferCooldownRemainMs(s) {
    const tr = transferWorld();
    const rid = C.roleIdOf(s);
    const cd = tr.cooldowns[String(rid)] || null;
    if (!cd) return 0;
    const until = C.num(cd.untilMs);
    const now = C.nowMs();
    return until > now ? (until - now) : 0;
  }

  function inTransferCooldown(s) {
    return transferCooldownRemainMs(s) > 0;
  }

  function leaveGuildSafely(ctx, s) {
    if (!s || !s.guild || typeof s.guild !== "object") return { left: false, guildId: 0 };
    const rid = C.roleIdOf(s);
    const gid = C.num(s.guild.id);
    const leaveTime = C.nowMs();
    let left = false;
    try {
      const handlersMod = require("./handlers");
      const ex = handlersMod && handlersMod.explicit;
      if (ex && typeof ex.CSGuildMainInfoReq === "function") {
        try { ex.CSGuildMainInfoReq(ctx || { log: function () {}, journal: function () {} }, {}); } catch (e) {}
      }
      const liveGuild = typeof api.guildById === "function" ? api.guildById(gid) : null;
      const g = liveGuild || s.guild;
      const members = (g && Array.isArray(g.members)) ? g.members : [];
      const me = members.find(function (m) { return C.num(m && m.roleId) === rid; }) || null;
      const others = members.filter(function (m) { return C.num(m && m.roleId) > 0 && C.num(m.roleId) !== rid; });
      const isPres = (me && C.num(me.position) === 1) || C.num(g && g.presidentRoleId) === rid;
      if (ex && typeof ex.CSGuildLeaveReq === "function") {
        if (isPres && others.length > 0 && typeof ex.CSGuildTransferPresidentReq === "function") {
          try { ex.CSGuildTransferPresidentReq(ctx || { log: function () {}, journal: function () {} }, { TargetPlayerId: C.num(others[0].roleId) }); } catch (e) {}
        }
        try {
          ex.CSGuildLeaveReq(ctx || { log: function () {}, journal: function () {} }, {});
        } catch (e) {}
      }
      if (!s.guild) {
        left = true;
      } else {
        // 兜底：直接同步仙门成员列表，避免幽灵成员残留
        const targetG = (typeof api.guildById === "function" ? api.guildById(gid) : null) || s.guild;
        if (targetG && Array.isArray(targetG.members)) {
          targetG.members = targetG.members.filter(function (m) { return C.num(m && m.roleId) !== rid; });
          if (targetG.members.length && C.num(targetG.presidentRoleId) === rid) {
            const nextPres = targetG.members.find(function (m) { return C.num(m.position) === 1; }) || targetG.members[0];
            targetG.presidentRoleId = C.num(nextPres.roleId);
            if (nextPres && typeof nextPres === "object") nextPres.position = 1;
          }
        }
        s.lastLeaveGuildId = gid;
        s.lastLeaveGuildTime = leaveTime;
        s.guild = null;
        left = true;
      }
    } catch (e) {
      const targetG = s.guild;
      if (targetG && Array.isArray(targetG.members)) {
        targetG.members = targetG.members.filter(function (m) { return C.num(m && m.roleId) !== rid; });
      }
      s.guild = null;
      left = true;
    }
    return { left: left, guildId: gid };
  }

  function hasTransferred(s) {
    const tr = transferWorld();
    const rec = tr.transferred[String(C.roleIdOf(s))];
    if (rec && C.num(rec.periodId) === periodId()) return true;
    const cs = C.ensureCross(s, "transfer", function () { return { hasTransfered: false, periodId: 0, targetServerId: 0, timeMs: 0 }; });
    return !!cs.hasTransfered && C.num(cs.periodId) === periodId();
  }

  function checkTransferConditions(s, targetSid) {
    const sv = ensureServerState(targetSid);
    const power = Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1));
    if (C.num(sv.julingZhenLvLimit) > 0) {
      const lv = typeof api.buildingLevel === "function" ? C.num(api.buildingLevel(s, 1001), 1) : 1;
      if (lv < C.num(sv.julingZhenLvLimit)) return errorResp(4, "聚灵阵等级不足");
    }
    if (C.num(sv.powerLimit) > 0 && power < C.num(sv.powerLimit)) {
      return errorResp(5, "战力不足");
    }
    return null;
  }

  function checkTransferQuota(s, targetSid) {
    const sv = ensureServerState(targetSid);
    const headType = headCountTypeForState(s, targetSid);
    if (C.num(sv.leftHeadCount[headType]) <= 0) return errorResp(7, "目标服名额已满");
    return null;
  }

  function mainInfoObj(s) {
    const sv = ensureServerState(C.serverIdOf(s));
    const timeline = ensureTimeline();
    return {
      TimeLine: {
        ActStartTimeMs: C.num(timeline.actStartTimeMs),
        ActTransferStartTimeMs: C.num(timeline.actTransferStartTimeMs),
        ActEndTimeMs: C.num(timeline.actEndTimeMs)
      },
      ServerInfoList: serverInfoList(s),
      SelfHeadCountType: headCountTypeForState(s, C.serverIdOf(s)),
      HasTransfered: hasTransferred(s),
      HeadCountFloor: Object.assign({}, sv.headCountFloor),
      RedPointUpdateTimeMs: C.nowMs(),
      GroupId: "1-2"
    };
  }

  function ensureSlotMap(root, serverId) {
    const key = String(C.num(serverId, 1) || 1);
    if (!root[key] || typeof root[key] !== "object") root[key] = {};
    return root[key];
  }

  function roleSnapshot(s) {
    return {
      roleId: C.roleIdOf(s),
      name: s.player.name || "道友",
      serverId: C.serverIdOf(s),
      combat: Math.max(1, C.num(api.playerCombatScore ? api.playerCombatScore(s) : 1, 1)),
      headCountType: headCountTypeForState(s, C.serverIdOf(s))
    };
  }

  function normalListObj(s) {
    const tr = transferWorld();
    const rid = C.roleIdOf(s);
    const mySid = C.serverIdOf(s);
    const invites = [];
    const applies = [];
    [1, 2].forEach(function (sid) {
      if (sid === mySid) return;
      const applyMap = tr.applies[String(sid)] || {};
      const applyRec = applyMap[String(rid)] || null;
      const inviteMap = tr.invites[String(sid)] || {};
      const inviteRec = inviteMap[String(rid)] || null;
      const applyStatus = applyRec ? C.num(APPLY_NORMAL[applyRec.status], 0) : 0;
      const inviteStatus = inviteRec ? C.num(INVITE_NORMAL[inviteRec.status], 0) : 0;
      const updateMs = Math.max(C.num(applyRec && applyRec.updateTimeMs), C.num(inviteRec && inviteRec.updateTimeMs));
      applies.push({ ServerId: sid, ApplyStatus: applyStatus, UpdateTimeMs: updateMs, InviteStatus: inviteStatus });
      invites.push({ ServerId: sid, ApplyStatus: applyStatus, UpdateTimeMs: updateMs, InviteStatus: inviteStatus });
    });
    return { InviteList: invites, ApplyList: applies };
  }

  function presidentListObj(s) {
    const tr = transferWorld();
    const mySid = C.serverIdOf(s);
    const inviteMap = tr.invites[String(mySid)] || {};
    const applyMap = tr.applies[String(mySid)] || {};
    const inviteList = [];
    const applyList = [];
    Object.keys(inviteMap).forEach(function (ridStr) {
      const rec = inviteMap[ridStr] || {};
      const entry = C.realRoleEntry(rec.roleId);
      const playerInfo = entry ? C.roleSimpleOfState(entry.state, false) : C.realRoleSimple(rec.roleId);
      inviteList.push({
        PlayerInfo: playerInfo,
        InviteStatus: C.num(INVITE_PRESIDENT[rec.status], 0),
        ApplyStatus: 0,
        UpdateTimeMs: C.num(rec.updateTimeMs),
        HeadCountType: C.num(rec.headCountType, 4) || 4
      });
    });
    Object.keys(applyMap).forEach(function (ridStr) {
      const rec = applyMap[ridStr] || {};
      if (!C.num(rec.roleId)) return;
      const entry = C.realRoleEntry(rec.roleId);
      const playerInfo = entry ? C.roleSimpleOfState(entry.state, false) :
        C.placeholderSimple(rec.roleId, rec.name || "道友", {
          CombatScore: C.num(rec.combat, 1),
          ServerId: C.num(rec.serverId, 1) || 1,
          OrgServerId: C.num(rec.serverId, 1) || 1
        });
      applyList.push({
        PlayerInfo: playerInfo,
        InviteStatus: 0,
        ApplyStatus: C.num(APPLY_PRESIDENT[rec.status], 0),
        UpdateTimeMs: C.num(rec.updateTimeMs),
        HeadCountType: C.num(rec.headCountType, 4) || 4
      });
    });
    inviteList.sort(function (a, b) { return b.UpdateTimeMs - a.UpdateTimeMs; });
    applyList.sort(function (a, b) { return b.UpdateTimeMs - a.UpdateTimeMs; });
    return { InviteList: inviteList, ApplyList: applyList };
  }

  function errorResp(code, msg) {
    return C.buildResponse("SCError", { ErrCode: code, ErrMessage: msg || "", DebugMessage: msg || "" });
  }

  function mainInfoResp(s) {
    return C.buildResponse("SCSeasonServerTransferMainInfoResp", mainInfoObj(s));
  }

  function normalResp(s) {
    return C.buildResponse("SCSeasonServerTransferListForNormalResp", normalListObj(s));
  }

  function presidentResp(s) {
    return C.buildResponse("SCSeasonServerTransferListForPresidentResp", presidentListObj(s));
  }

  const handlers = {
    CSSeasonServerTransferMainInfoReq: function (ctx, body) {
      const s = store.get();
      return [mainInfoResp(s)];
    },

    CSSeasonServerTransferListForPresidentReq: function (ctx, body) {
      const s = store.get();
      return [presidentResp(s)];
    },

    CSSeasonServerTransferListNormalReq: function (ctx, body) {
      const s = store.get();
      return [normalResp(s)];
    },

    CSSeasonServerTransferSetConditionReq: function (ctx, body) {
      const s = store.get();
      if (!isPresident(s)) return [errorResp(403, "仅本服天尊可设置转服条件")];
      const mySid = C.serverIdOf(s);
      const sv = ensureServerState(mySid);
      sv.autoApprove = !!(body && body.AutoApprove);
      sv.julingZhenLvLimit = Math.max(0, C.num(body && body.JulingZhenLvLimit));
      sv.powerLimit = Math.max(0, C.num(body && body.PowerLimit));
      C.saveWorld();
      return [mainInfoResp(s)];
    },

    CSSeasonServerTransferDealApplyReq: function (ctx, body) {
      const s = store.get();
      if (!isPresident(s)) return [errorResp(403, "仅本服天尊可审批转服申请")];
      const mySid = C.serverIdOf(s);
      const tr = transferWorld();
      const targetRoleId = C.num(body && body.RoleId);
      if (!(targetRoleId > 0)) return [errorResp(1, "目标角色无效")];
      const pass = !!(body && body.Pass);
      const applyMap = tr.applies && tr.applies[String(mySid)];
      const rec = applyMap && applyMap[String(targetRoleId)];
      if (!rec) return [errorResp(1, "申请不存在")];
      if (rec.status === "joined") return [errorResp(2, "该申请已完成迁移")];
      rec.status = pass ? "joining" : "rejected";
      rec.rejected = !pass;
      rec.updateTimeMs = C.nowMs();
      C.saveWorld();
      return [presidentResp(s)];
    },

    CSSeasonServerTransferInviteReq: function (ctx, body) {
      const s = store.get();
      if (!isPresident(s)) return [errorResp(403, "仅本服天尊可发送转服邀请")];
      const mySid = C.serverIdOf(s);
      const tr = transferWorld();
      const targetRoleId = C.num(body && body.RoleId);
      if (!(targetRoleId > 0)) return [errorResp(1, "目标角色无效")];
      const targetEntry = C.realRoleEntry(targetRoleId);
      if (!targetEntry) return [errorResp(1, "目标角色不存在")];
      const targetSid = C.num(targetEntry.serverId, 1) || 1;
      if (targetSid === mySid) return [errorResp(2, "不能邀请本服玩家")];
      if (hasTransferredRoleId(targetRoleId)) return [errorResp(3, "对方本期已迁移")];
      const inviteMap = ensureSlotMap(tr.invites, mySid);
      let headType = 4;
      if (targetEntry && targetEntry.state) headType = headCountTypeForState(targetEntry.state, mySid);
      inviteMap[String(targetRoleId)] = {
        roleId: targetRoleId,
        fromServerId: targetSid,
        targetServerId: mySid,
        status: "invited",
        headCountType: headType,
        updateTimeMs: C.nowMs()
      };
      C.saveWorld();
      return [presidentResp(s)];
    },

    CSSeasonServerTransferSendApplyReq: function (ctx, body) {
      const s = store.get();
      const mySid = C.serverIdOf(s);
      const targetSid = C.num(body && body.TargetServerId);
      if (!(targetSid > 0) || targetSid === mySid) return [errorResp(1, "目标服务器无效")];
      if (hasTransferred(s)) return [errorResp(3, "本期已迁移")];
      if (inTransferCooldown(s)) return [errorResp(10, "迁服冷却中")];
      const condErr = checkTransferConditions(s, targetSid);
      if (condErr) return [condErr];
      const sv = ensureServerState(targetSid);
      const tr = transferWorld();
      const applyMap = ensureSlotMap(tr.applies, targetSid);
      const snap = roleSnapshot(s);
      const auto = !!sv.autoApprove;
      const existing = applyMap[String(snap.roleId)];
      if (existing && (existing.status === "pending" || existing.status === "joining")) {
        // 幂等：保持原状态
      } else {
        applyMap[String(snap.roleId)] = {
          roleId: snap.roleId,
          name: snap.name,
          serverId: mySid,
          combat: snap.combat,
          headCountType: headCountTypeForState(s, targetSid),
          status: auto ? "joining" : "pending",
          rejected: false,
          updateTimeMs: C.nowMs()
        };
      }
      C.saveWorld();
      return [normalResp(s)];
    },

    CSSeasonServerTransferAcceptInviteReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const mySid = C.serverIdOf(s);
      const targetSid = C.num(body && body.TargetServerId);
      if (!(targetSid > 0)) return [errorResp(1, "目标服务器无效")];
      if (targetSid === mySid) return [errorResp(2, "无需迁移")];
      if (hasTransferred(s)) return [errorResp(3, "本期已迁移")];
      const tr = transferWorld();
      const inviteMap = tr.invites && tr.invites[String(targetSid)];
      const rec = inviteMap && inviteMap[String(rid)];
      if (!rec) return [errorResp(1, "邀请不存在")];
      if (inTransferCooldown(s)) return [errorResp(10, "迁服冷却中")];
      if (rec.status !== "invited" && rec.status !== "joining") {
        return [errorResp(2, "邀请已失效")];
      }
      const tl = ensureTimeline();
      const now = C.nowMs();
      if (now < C.num(tl.actTransferStartTimeMs) || now > C.num(tl.actEndTimeMs)) {
        return [errorResp(9, "转服活动未开启或已结束")];
      }
      const condErr = checkTransferConditions(s, targetSid);
      if (condErr) return [condErr];
      const quotaErr = checkTransferQuota(s, targetSid);
      if (quotaErr) return [quotaErr];
      rec.status = "joining";
      rec.updateTimeMs = now;
      const snap = roleSnapshot(s);
      const applyMap = ensureSlotMap(tr.applies, targetSid);
      applyMap[String(rid)] = {
        roleId: rid,
        name: snap.name,
        serverId: mySid,
        combat: snap.combat,
        headCountType: headCountTypeForState(s, targetSid),
        status: "joining",
        rejected: false,
        updateTimeMs: now
      };
      C.saveWorld();
      return [normalResp(s)];
    },

    CSSeasonServerTransferRejectInviteReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const targetSid = C.num(body && body.TargetServerId);
      if (!(targetSid > 0)) return [normalResp(s)];
      const tr = transferWorld();
      const inviteMap = tr.invites && tr.invites[String(targetSid)];
      const rec = inviteMap && inviteMap[String(rid)];
      if (rec) {
        rec.status = "rejected";
        rec.updateTimeMs = C.nowMs();
        const applyMap = tr.applies && tr.applies[String(targetSid)];
        if (applyMap && applyMap[String(rid)] && applyMap[String(rid)].status !== "joined") {
          delete applyMap[String(rid)];
        }
        C.saveWorld();
      }
      return [normalResp(s)];
    },

    CSSeaonServerTransferConfirmReq: function (ctx, body) {
      const s = store.get();
      const rid = C.roleIdOf(s);
      const mySid = C.serverIdOf(s);
      const targetSid = C.num(body && body.TargetServerId);
      if (!(targetSid > 0) || targetSid === mySid) return [errorResp(1, "目标服务器无效")];
      if (hasTransferred(s)) return [errorResp(3, "本期已迁移")];
      if (inTransferCooldown(s)) return [errorResp(10, "迁服冷却中")];
      const tr = transferWorld();
      const applyMap = ensureSlotMap(tr.applies, targetSid);
      const inviteMap = ensureSlotMap(tr.invites, targetSid);
      const applyRec = applyMap[String(rid)] || null;
      const inviteRec = inviteMap[String(rid)] || null;
      const waiting = (applyRec && applyRec.status === "joining") || (inviteRec && inviteRec.status === "joining");
      if (!waiting) return [errorResp(6, "尚未通过审核")];
      const condErr = checkTransferConditions(s, targetSid);
      if (condErr) return [condErr];
      const sv = ensureServerState(targetSid);
      const headType = headCountTypeForState(s, targetSid);
      if (C.num(sv.leftHeadCount[headType]) <= 0) return [errorResp(7, "目标服名额已满")];
      const cost = transferCostFor(s, headType);
      for (let i = 0; i < cost.length; i++) {
        if (C.itemCount(s, cost[i].ItemId) < cost[i].ItemNum) return [errorResp(8, "迁移道具不足")];
      }
      cost.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
      sv.leftHeadCount[headType] = C.num(sv.leftHeadCount[headType]) - 1;
      const now = C.nowMs();
      const per = periodId();
      if (applyRec) { applyRec.status = "joined"; applyRec.updateTimeMs = now; }
      if (inviteRec) { inviteRec.status = "joined"; inviteRec.updateTimeMs = now; }

      // 真实迁服：安全退出原仙门 -> 更新玩家服 ID -> 记录迁服历史与冷却
      const oldGuildId = s.guild ? C.num(s.guild.id) : 0;
      const leaveRes = leaveGuildSafely(ctx, s);
      if (!s.player || typeof s.player !== "object") s.player = {};
      s.player.serverId = targetSid;
      s.player.migratedServerId = targetSid;
      s.player.lastMigrateMs = now;
      s.player.originServerId = C.num(s.player.originServerId, mySid) || mySid;

      const cooldownDays = Math.max(1, C.num(generalConfigRow().migration_duration_days, 3) || 3);
      const cooldownUntilMs = now + cooldownDays * 86400 * 1000;
      const record = {
        roleId: rid,
        fromServerId: mySid,
        toServerId: targetSid,
        headCountType: headType,
        periodId: per,
        timeMs: now,
        leftGuildId: leaveRes.left ? leaveRes.guildId : 0
      };
      tr.transferred[String(rid)] = record;
      if (!Array.isArray(tr.history)) tr.history = [];
      tr.history.push(record);
      if (tr.history.length > 200) tr.history = tr.history.slice(-200);
      tr.cooldowns[String(rid)] = {
        untilMs: cooldownUntilMs,
        fromServerId: mySid,
        toServerId: targetSid,
        periodId: per,
        timeMs: now
      };

      const cs = C.ensureCross(s, "transfer", function () { return { hasTransfered: false, periodId: 0, targetServerId: 0, timeMs: 0 }; });
      cs.hasTransfered = true;
      cs.periodId = per;
      cs.fromServerId = mySid;
      cs.targetServerId = targetSid;
      cs.serverId = targetSid;
      cs.timeMs = now;
      cs.cooldownUntilMs = cooldownUntilMs;
      if (!Array.isArray(cs.history)) cs.history = [];
      cs.history.push(record);
      if (cs.history.length > 20) cs.history = cs.history.slice(-20);
      s.migrateHistory = Array.isArray(s.migrateHistory) ? s.migrateHistory : [];
      s.migrateHistory.push(record);
      if (s.migrateHistory.length > 20) s.migrateHistory = s.migrateHistory.slice(-20);
      if (typeof s.lastLeaveGuildId !== "number" && oldGuildId > 0 && !leaveRes.left) s.lastLeaveGuildId = oldGuildId;

      C.saveWorld();
      C.save(s);
      return [
        C.buildResponse("SCSeaonServerTransferConfirmResp", {}),
        mainInfoResp(s)
      ];
    }
  };

  function loginPushes(s) {
    const out = [];
    try {
      out.push(mainInfoResp(s));
      out.push(C.buildResponse("SCSeasonServerTransferListForNormalResp", normalListObj(s)));
      C.saveWorld();
    } catch (e) {
      console.warn("[cross_transfer] loginPushes failed:", e && e.message ? e.message : e);
    }
    return out;
  }

  return {
    handlers: handlers,
    mainInfoObj: mainInfoObj,
    loginPushes: loginPushes,
    responseNames: {
      CSSeasonServerTransferMainInfoReq: "SCSeasonServerTransferMainInfoResp",
      CSSeasonServerTransferListForPresidentReq: "SCSeasonServerTransferListForPresidentResp",
      CSSeasonServerTransferListNormalReq: "SCSeasonServerTransferListForNormalResp",
      CSSeasonServerTransferSetConditionReq: "SCSeasonServerTransferMainInfoResp",
      CSSeasonServerTransferDealApplyReq: "SCSeasonServerTransferListForPresidentResp",
      CSSeasonServerTransferInviteReq: "SCSeasonServerTransferListForPresidentResp",
      CSSeasonServerTransferSendApplyReq: "SCSeasonServerTransferListForNormalResp",
      CSSeasonServerTransferAcceptInviteReq: "SCSeasonServerTransferListForNormalResp",
      CSSeasonServerTransferRejectInviteReq: "SCSeasonServerTransferListForNormalResp",
      CSSeaonServerTransferConfirmReq: "SCSeaonServerTransferConfirmResp"
    }
  };
}

module.exports = createTransfer;
