"use strict";
/* 渡劫链路 */

module.exports = function createDujieHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function dujieRows() { return C.table("first_dujie_tbeasyreward"); }
  function activeRow(s) {
    const d = C.dujieState(s);
    const rows = dujieRows();
    const id = d.active && num(d.active.duJieId);
    return rows.find(function (r) { return num(r.id) === num(id); }) || rows[0] || null;
  }

  function selfInfoObj(s) {
    const d = C.dujieState(s);
    const helpers = [];
    if (Array.isArray(d.helpers)) {
      d.helpers.forEach(function (h) {
        if (!h) return;
        if (typeof h === "object") helpers.push(h);
        else helpers.push(C.roleSimple(s, h));
      });
    }
    const code = d.active && d.active.code ? String(d.active.code) : ("DJ" + num(s.player.roleId));
    return {
      WhoHelpedBuildingDuJie: helpers,
      BuildingDuJieCode: code,
      DuJieRoleInfo: C.roleSimple(s),
      DuJieRoleType: num(d.active && d.active.duJieType, 1)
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
        const fail = function () {
          return [
            { name: "SCDuJieWorldStartResp", obj: { DuJieId: requestedId } },
            { name: "SCQuerySingleBuildingDuJieResp", obj: { SelfInfo: selfInfoObj(s) } }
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
        d.duJieStatus = 1;
        d.helpers = [];
        store.save();
        return [
          { name: "SCDuJieWorldStartResp", obj: { DuJieId: duJieId } },
          { name: "SCQuerySingleBuildingDuJieResp", obj: { SelfInfo: selfInfoObj(s) } }
        ];
      },

      CSDuJieFinishedReq: function (ctx, body) {
        const s = store.get();
        const d = ensureDujieTrack(C.dujieState(s));
        const rewards = [];
        const nowMs = Date.now();
        const active = d.active && typeof d.active === "object" ? d.active : null;
        const reject = function () {
          return [
            { name: "SCDuJieFinishedResp", obj: {} },
            { name: "SCQueryBuildingDuJieReward", obj: { DuJieRewardCntUsed: num(d.rewardCntUsed), DuJieStatus: num(d.duJieStatus) } }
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
        d.duJieStatus = 2;
        grantDujieRewards(s, row.dujie_reward, rewards);
        d.completedIds.push(duJieId);
        d.lastFinishedAt = nowMs;
        d.cooldownEnd = nowMs + Math.max(0, num(row.dujie_cd, 0));
        d.claimedRewardIds[String(duJieId)] = true;
        d.lastRewardClaimId = duJieId;
        d.history.push({
          duJieId: duJieId,
          finishedAt: active.finishedAt,
          rewards: rewards
        });
        if (d.history.length > 30) d.history = d.history.slice(-30);
        api.evaluateTasks(s);
        store.save();
        const out = [
          { name: "SCDuJieFinishedResp", obj: {} },
          { name: "SCQueryBuildingDuJieReward", obj: { DuJieRewardCntUsed: num(d.rewardCntUsed), DuJieStatus: num(d.duJieStatus) } }
        ];
        if (rewards.length) C.pushItems(s, out);
        return out;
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
        const target = {
          WhoHelpedBuildingDuJie: [C.roleSimple(s)],
          BuildingDuJieCode: code || ("DJ" + targetRole),
          DuJieRoleInfo: C.roleSimple(s, targetRole, { Name: "渡劫道友", CombatScore: Math.max(1, num(body && body.DuJieRoleMainCityLv, 1)) * 1000 }),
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
        // 只有完成渡劫且该境界奖励未领过时才发放，避免重复领取或领取未完成档位。
        if (num(d.duJieStatus) === 2 && row && !d.claimedRewardIds[String(num(row.id))]) {
          grantDujieRewards(s, row.dujie_reward, rewards);
          d.claimedRewardIds[String(num(row.id))] = true;
          d.rewardCntUsed = num(d.rewardCntUsed) + 1;
          d.lastRewardClaimId = num(row.id);
          store.save();
        }
        return [
          { name: "SCGetBuildingDuJieReward", obj: { Rewards: rewards } },
          api.itemListPush(s)
        ];
      },

      CSGuildBuildingDuJieListReq: function (ctx, body) {
        const s = store.get();
        return [{
          name: "SCGuildBuildingDuJieListResp",
          obj: { Infos: [selfInfoObj(s)] }
        }];
      }
    },
    responseNames: {
      CSQuerySelfBuildingDuJieReq: "SCQuerySingleBuildingDuJieResp"
    }
  };
};
