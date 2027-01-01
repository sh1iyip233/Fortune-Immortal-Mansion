"use strict";
/* 渡劫链路 */

module.exports = function createDujieHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  // 对齐客户端 pb.PbDuJieStatusEnum。
  const DUJIE_STATUS = {
    NONE: 0,
    NOT_DUJIE: 1,
    IN_DUJIE: 2,
    SUCCESS: 3,
    REWARD_RECEIVED: 4
  };

  function dujieRows() { return C.table("first_dujie_tbeasyreward"); }
  function activeRow(s) {
    const d = C.dujieState(s);
    const active = d.active && typeof d.active === "object" ? d.active : null;
    if (!active) return null;
    const id = num(active.duJieId);
    return dujieRows().find(function (r) { return num(r.id) === num(id); }) || null;
  }
  function hasActiveDujie(d) {
    return !!(d && d.active && typeof d.active === "object" && !d.active.finished);
  }
  function rewardStateObj(d) {
    return {
      DuJieRewardCntUsed: num(d && d.rewardCntUsed),
      DuJieStatus: num(d && d.duJieStatus)
    };
  }
  function rewardStateFrame(d) {
    return { name: "SCQueryBuildingDuJieReward", obj: rewardStateObj(d) };
  }

  function selfInfoObj(s) {
    const d = C.dujieState(s);
    const active = d.active && typeof d.active === "object" ? d.active : null;
    const helpers = [];
    if (Array.isArray(d.helpers)) {
      d.helpers.forEach(function (h) {
        if (!h) return;
        if (typeof h === "object") helpers.push(h);
        else helpers.push(C.roleSimple(s, h));
      });
    }
    const row = activeRow(s);
    const roleInfo = C.roleSimple(s);
    // 渡劫分享弹窗按 JuLingZhenLevel 查 first_dujie_tbeasyreward.dujie_time；
    // 有 active 渡劫时以对应档位为准，避免建筑等级与渡劫档位不一致导致查表失败。
    if (row && num(row.dujie_time) > 0) roleInfo.JuLingZhenLevel = num(row.dujie_time);
    // 只在真实渡劫中提供分享码，不要用 "DJ"+roleId 伪造无效渡劫数据。
    const code = active && active.code ? String(active.code) : "";
    // num(null, 1) 对 null 返回 0；无 active 渡劫时应回落到类型 1。
    const duJieType = active && num(active.duJieType) > 0 ? num(active.duJieType) : 1;
    return {
      WhoHelpedBuildingDuJie: helpers,
      BuildingDuJieCode: code,
      DuJieRoleInfo: roleInfo,
      DuJieRoleType: duJieType
    };
  }

  function grantDujieRewards(s, pairs, out) {
    if (!Array.isArray(pairs) || !pairs.length) return [];
    return C.grantItems(s, C.pairListToItems(pairs), out);
  }

  function ensureDujieTrack(d) {
    if (!Array.isArray(d.completedIds)) d.completedIds = [];
    if (!d.claimedRewardIds || typeof d.claimedRewardIds !== "object") d.claimedRewardIds = {};
    if (!Number.isFinite(Number(d.cooldownEnd))) d.cooldownEnd = 0;
    if (!Number.isFinite(Number(d.lastFinishedAt))) d.lastFinishedAt = 0;
    return d;
  }

  function dujieRequirementMet(s, row) {
    if (!row) return false;
    const needLv = num(row.dujie_time, 0);
    if (needLv <= 0) return true;
    const clubLv = typeof api.buildingLevel === "function" ? num(api.buildingLevel(s, 1001)) : 0;
    const realmLv = num(s.player && s.player.realm, 1);
    return Math.max(clubLv, realmLv) >= needLv;
  }

  return {
    selfInfoObj: selfInfoObj,
    handlers: {
      CSDuJieWorldStartReq: function (ctx, body) {
        const s = store.get();
        const d = ensureDujieTrack(C.dujieState(s));
        const rows = dujieRows();
        const requestedId = num(body && body.DuJieId);
        const row = rows.find(function (r) { return num(r.id) === requestedId; }) || null;
        const nowMs = Date.now();
        // SCDuJieWorldStartResp 不是分享查询响应；无论成功/失败都只同步状态帧，
        // 避免客户端 SCQuerySingleBuildingDuJieResp 处理器无条件弹出分享弹窗。
        const fail = function () {
          return [
            { name: "SCDuJieWorldStartResp", obj: { DuJieId: requestedId } },
            rewardStateFrame(d)
          ];
        };
        if (!row) return fail();
        if (!dujieRequirementMet(s, row)) return fail();
        if (d.active && !d.active.finished) return fail();
        if (num(d.cooldownEnd) > nowMs) return fail();
        const duJieId = num(row.id);
        if (d.completedIds.indexOf(duJieId) >= 0) return fail();
        const durationMs = Math.max(0, num(row.dujie_cd, 0));
        d.active = {
          duJieId: duJieId,
          code: "DJ" + num(s.player.roleId) + "-" + duJieId,
          startAt: nowMs,
          endAt: nowMs + durationMs,
          duJieType: 1,
          finished: false
        };
        d.startTime = nowMs;
        d.duJieStatus = DUJIE_STATUS.IN_DUJIE;
        d.helpers = [];
        store.save();
        return [
          { name: "SCDuJieWorldStartResp", obj: { DuJieId: duJieId } },
          rewardStateFrame(d)
        ];
      },

      CSDuJieFinishedReq: function (ctx, body) {
        const s = store.get();
        const d = ensureDujieTrack(C.dujieState(s));
        const nowMs = Date.now();
        const active = d.active && typeof d.active === "object" ? d.active : null;
        const reject = function () {
          return [
            { name: "SCDuJieFinishedResp", obj: {} },
            rewardStateFrame(d)
          ];
        };
        if (!active || active.finished) return reject();
        const duJieId = num(active.duJieId);
        const row = dujieRows().find(function (r) { return num(r.id) === duJieId; }) || null;
        // 必须先由 Start 发起并等待 CD 到期，且同一境界渡劫奖励只能领取一次。
        if (!row || !dujieRequirementMet(s, row) || num(active.endAt) > nowMs || d.completedIds.indexOf(duJieId) >= 0) {
          return reject();
        }
        active.finished = true;
        active.finishedAt = nowMs;
        // 渡劫完成先进入 DuJieSuccess(3)，奖励由 CSGetBuildingDuJieReward 领取后置 4。
        d.duJieStatus = DUJIE_STATUS.SUCCESS;
        d.completedIds.push(duJieId);
        d.lastFinishedAt = nowMs;
        d.cooldownEnd = nowMs + Math.max(0, num(row.dujie_cd, 0));
        d.history.push({
          duJieId: duJieId,
          finishedAt: active.finishedAt,
          rewards: []
        });
        if (d.history.length > 30) d.history = d.history.slice(-30);
        api.evaluateTasks(s);
        store.save();
        return [
          { name: "SCDuJieFinishedResp", obj: {} },
          rewardStateFrame(d)
        ];
      },

      CSQuerySelfBuildingDuJieReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCQuerySingleBuildingDuJieResp", obj: { SelfInfo: selfInfoObj(s) } }];
      },

      CSHelpBuidlingDuJieReq: function (ctx, body) {
        const s = store.get();
        const d = C.dujieState(s);
        const targetRole = num(body && body.DuJieRole);
        const code = String((body && body.Code) || "");
        const key = String(targetRole || code || "unknown");
        const rewards = [];
        if (!d.helped[key]) {
          d.helped[key] = { roleId: targetRole, code: code, at: Date.now() };
          const row = dujieRows()[0];
          if (row) grantDujieRewards(s, row.zhuli_reward, rewards);
          api.evaluateTasks(s);
          store.save();
        }
        const targetMainLv = Math.max(1, num(body && body.DuJieRoleMainCityLv, 1));
        const target = {
          WhoHelpedBuildingDuJie: [C.roleSimple(s)],
          BuildingDuJieCode: code || ("DJ" + targetRole),
          DuJieRoleInfo: C.roleSimple(s, targetRole, {
            Name: "渡劫道友",
            CombatScore: targetMainLv * 1000,
            JuLingZhenLevel: targetMainLv
          }),
          DuJieRoleType: 1
        };
        const out = [{
          name: "SCHelpBuidlingDuJieResp",
          obj: { TargetRoleDuJieInfo: target }
        }];
        if (rewards.length) C.pushItems(s, out);
        return out;
      },

      CSGetBuildingDuJieReward: function (ctx, body) {
        const s = store.get();
        const d = ensureDujieTrack(C.dujieState(s));
        const rewards = [];
        const rows = dujieRows();
        const completedId = Array.isArray(d.completedIds) && d.completedIds.length
          ? num(d.completedIds[d.completedIds.length - 1])
          : 0;
        const row = completedId > 0 ? (rows.find(function (r) { return num(r.id) === completedId; }) || null) : null;
        // 只有完成渡劫（DuJieSuccess）且该境界奖励未领过时才发放，避免重复领取或领取未完成档位。
        if (num(d.duJieStatus) === DUJIE_STATUS.SUCCESS && row && !d.claimedRewardIds[String(num(row.id))]) {
          grantDujieRewards(s, row.dujie_reward, rewards);
          d.claimedRewardIds[String(num(row.id))] = true;
          d.rewardCntUsed = num(d.rewardCntUsed) + 1;
          d.lastRewardClaimId = num(row.id);
          d.duJieStatus = DUJIE_STATUS.REWARD_RECEIVED;
          store.save();
        }
        return [
          { name: "SCGetBuildingDuJieReward", obj: { Rewards: rewards } },
          rewardStateFrame(d),
          api.itemListPush(s)
        ];
      },

      CSGuildBuildingDuJieListReq: function (ctx, body) {
        const s = store.get();
        const d = C.dujieState(s);
        return [{
          name: "SCGuildBuildingDuJieListResp",
          obj: { Infos: hasActiveDujie(d) ? [selfInfoObj(s)] : [] }
        }];
      }
    },
    responseNames: {
      CSQuerySelfBuildingDuJieReq: "SCQuerySingleBuildingDuJieResp"
    }
  };
};
