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

  return {
    selfInfoObj: selfInfoObj,
    handlers: {
      CSDuJieWorldStartReq: function (ctx, body) {
        const s = store.get();
        const d = C.dujieState(s);
        const rows = dujieRows();
        let duJieId = num(body && body.DuJieId);
        if (!rows.some(function (r) { return num(r.id) === duJieId; })) {
          duJieId = rows.length ? num(rows[0].id) : 1;
        }
        const nowMs = Date.now();
        d.active = {
          duJieId: duJieId,
          code: "DJ" + num(s.player.roleId) + "-" + duJieId,
          startAt: nowMs,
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
        const d = C.dujieState(s);
        const row = activeRow(s);
        const rewards = [];
        if (!d.active) {
          d.active = {
            duJieId: row ? num(row.id) : 1,
            code: "DJ" + num(s.player.roleId),
            startAt: Date.now(),
            duJieType: num(body && body.DuJieType, 1)
          };
        }
        if (!d.active.finished) {
          d.active.finished = true;
          d.active.finishedAt = Date.now();
          d.duJieStatus = 2;
          if (row) grantDujieRewards(s, row.dujie_reward, rewards);
          d.history.push({
            duJieId: num(d.active.duJieId),
            finishedAt: d.active.finishedAt,
            rewards: rewards
          });
          if (d.history.length > 30) d.history = d.history.slice(-30);
          api.evaluateTasks(s);
          store.save();
        }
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
        const d = C.dujieState(s);
        const rewards = [];
        const rows = dujieRows();
        const row = rows[Math.min(num(d.rewardCntUsed) % Math.max(1, rows.length), Math.max(0, rows.length - 1))] || rows[0];
        // 每个账号最多领取一次该阶段的渡劫奖励，重复请求不再发放。
        if (d.lastRewardClaimId !== num(row && row.id)) {
          if (row) grantDujieRewards(s, row.dujie_reward, rewards);
          d.rewardCntUsed = num(d.rewardCntUsed) + 1;
          d.lastRewardClaimId = num(row && row.id);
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
