"use strict";
/* 丹房 / 炼丹整条链路 */

const progressTrack = require("./progress_track");

module.exports = function createAlchimiaHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function recipeRows() { return C.table("liandan_tbliandanrecipe"); }
  function productRows(recipeId) {
    return C.table("liandan_tbliandanproduct").filter(function (r) { return num(r.recipe) === num(recipeId); });
  }
  function findRecipe(groupId, lineType) {
    const rows = recipeRows();
    let row = rows.find(function (r) { return num(r.id) === num(groupId); });
    if (!row && lineType) {
      const byLine = rows.filter(function (r) { return num(r.line_type) === num(lineType); });
      row = byLine.find(function (r) { return num(r.id) === num(groupId); }) || byLine[0];
    }
    if (!row && rows.length) row = rows[0];
    return row || null;
  }
  function resourceItems(recipe, count) {
    return C.pairListToItems(recipe && recipe.resource).map(function (it) {
      return { ItemId: it.ItemId, ItemNum: it.ItemNum * Math.max(1, num(count, 1)) };
    });
  }
  function alchimiaLevelRows() { return C.table("liandan_tbliandanlevel"); }
  function levelExpNeed(level) {
    const row = alchimiaLevelRows().find(function (r) { return num(r.lvl) === num(level); });
    return row ? Math.max(1, num(row.exp, 1000)) : Math.max(1, num(level) * 1000);
  }
  function addAlchimiaExp(a, exp) {
    a.exp = num(a.exp) + Math.max(0, num(exp));
    const maxLv = alchimiaLevelRows().reduce(function (m, r) { return Math.max(m, num(r.lvl)); }, 1);
    while (num(a.level) < maxLv && num(a.exp) >= levelExpNeed(a.level)) {
      a.exp = num(a.exp) - levelExpNeed(a.level);
      a.level = num(a.level) + 1;
    }
  }

  function lineObj(s, lineType) {
    const a = C.alchimiaState(s);
    const line = a.lines[String(lineType)];
    if (!line) {
      return {
        StartTimeMs: 0,
        EndTimeMs: 0,
        ProduceSpeed: 1,
        Count: 0,
        FormulationList: [],
        RecieveCount: 0,
        FormulationGroupId: 0,
        SpeedUpTimeMs: 0,
        LineType: num(lineType, 1)
      };
    }
    return {
      StartTimeMs: num(line.startMs),
      EndTimeMs: num(line.endMs),
      ProduceSpeed: Math.max(1, num(line.produceSpeed, 1)),
      Count: num(line.count),
      FormulationList: Array.isArray(line.formulationList) ? line.formulationList.map(num) : [],
      RecieveCount: num(line.recieveCount),
      FormulationGroupId: num(line.formulationGroupId),
      SpeedUpTimeMs: num(line.speedUpTimeMs),
      LineType: num(lineType, 1)
    };
  }

  function infoObj(s) {
    const a = C.alchimiaState(s);
    const cd = {};
    Object.keys(a.cdEnd || {}).forEach(function (k) { cd[num(k)] = num(a.cdEnd[k]); });
    return {
      CurExp: num(a.exp),
      Level: num(a.level, 1),
      Data: lineObj(s, 1),
      DanXiuData: lineObj(s, 2),
      CdEndTimeMs: cd
    };
  }

  function infoV2Obj(s) {
    const a = C.alchimiaState(s);
    const groups = recipeRows().map(function (r) {
      return {
        FormulationGroupId: num(r.id),
        LeftTimes: 9999,
        TotalTimes: 9999
      };
    });
    return {
      CurExp: num(a.exp),
      Level: num(a.level, 1),
      AlchimiaFormulationGroupStructs: groups,
      IsBoom: false,
      IsAutoAlchRecoverPill: !!a.isAutoAlchRecoverPill,
      BoomReward: { FormulationGroupId: 0, Rewards: [] },
      attrAddAlchTimes: num(a.attrAddAlchTimes),
      attrPercentageAlchTimes: num(a.attrPercentageAlchTimes)
    };
  }

  function rollProducts(recipeId, count) {
    const rows = productRows(recipeId).filter(function (r) {
      return Array.isArray(r.product) && num(r.product[0]) > 0 && num(r.rate) > 0;
    });
    const failRows = productRows(recipeId).filter(function (r) {
      return (!Array.isArray(r.product) || !(num(r.product[0]) > 0)) && num(r.rate) > 0;
    });
    const all = rows.concat(failRows);
    const rewards = [];
    if (!rows.length) return rewards;
    for (let i = 0; i < Math.max(1, num(count, 1)); i++) {
      const total = all.reduce(function (sum, r) { return sum + num(r.rate); }, 0) || 100;
      let roll = Math.random() * total;
      let picked = null;
      for (let j = 0; j < all.length; j++) {
        roll -= num(all[j].rate);
        if (roll <= 0) { picked = all[j]; break; }
      }
      if (!picked) picked = all[all.length - 1];
      if (picked && Array.isArray(picked.product) && num(picked.product[0]) > 0) {
        const id = num(picked.product[0]);
        const n = Math.max(1, num(picked.product[1], 1));
        rewards.push({ ItemId: id, ItemNum: n });
      }
    }
    return rewards;
  }

  function grantRewards(s, rewards) {
    rewards.forEach(function (it) {
      if (it.ItemId > 0 && it.ItemNum > 0) {
        if (typeof api.addItem === "function") api.addItem(s, it.ItemId, it.ItemNum);
        else s.items[String(it.ItemId)] = num(s.items[String(it.ItemId)]) + it.ItemNum;
      }
    });
  }

  function resetLine(a, lineType) {
    delete a.lines[String(lineType)];
  }

  function execInstant(s, recipe, count) {
    const a = C.alchimiaState(s);
    const cnt = Math.max(1, Math.min(Math.max(1, num(recipe.once_maximum, 9999)), num(count, 1)));
    const costs = resourceItems(recipe, cnt);
    if (costs.length && !costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
      return { ok: false, rewards: [], exp: 0 };
    }
    costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
    const rewards = rollProducts(recipe.id, cnt);
    grantRewards(s, rewards);
    const exp = Math.max(0, num(recipe.exp, 1)) * cnt;
    addAlchimiaExp(a, exp);
    return { ok: true, rewards: rewards, exp: exp, count: cnt };
  }

  return {
    infoObj: infoObj,
    infoV2Obj: infoV2Obj,
    handlers: {
      CSQueryAlchimiaInfoReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCAlchimiaInfoResp", obj: infoObj(s) }];
      },

      CSQueryAlchimiaInfoReqV2: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCAlchimiaInfoRespV2", obj: infoV2Obj(s) }];
      },

      CSStartAlchimiaReq: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        const lineType = num(body && body.LineType, 1) || 1;
        const groupId = num(body && body.FormulationGroupId);
        const recipe = findRecipe(groupId, lineType);
        if (!recipe) {
          return [{ name: "SCAlchimiaInfoResp", obj: infoObj(s) }];
        }
        const maxCount = Math.max(1, num(recipe.once_maximum, 9999));
        const count = Math.max(1, Math.min(maxCount, num(body && body.Count, 1)));
        const costs = resourceItems(recipe, count);
        const affordable = costs.length === 0 || costs.every(function (it) {
          return C.hasItem(s, it.ItemId, it.ItemNum);
        });
        // 材料不足时不启动，返回当前状态；材料充足时扣除并写入炼丹队列。
        if (affordable) {
          costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
          const nowMs = Date.now();
          const durationMs = Math.max(1000, num(recipe.time, 5) * 1000 * count);
          a.lines[String(lineType)] = {
            startMs: nowMs,
            endMs: nowMs + durationMs,
            produceSpeed: 1,
            count: count,
            formulationList: [num(recipe.id)],
            recieveCount: 0,
            formulationGroupId: num(recipe.id),
            speedUpTimeMs: 0,
            lineType: lineType
          };
          store.save();
          const out = [
            { name: "SCAlchimiaInfoResp", obj: infoObj(s) },
            api.itemListPush(s)
          ];
          return out;
        }
        return [{ name: "SCAlchimiaInfoResp", obj: infoObj(s) }];
      },

      CSAlchimiaExecReq: function (ctx, body) {
        const s = store.get();
        const recipe = findRecipe(num(body && body.FormulationGroupId), 1) || recipeRows()[0];
        const res = recipe ? execInstant(s, recipe, num(body && body.Count, 1)) : { ok: false, rewards: [], exp: 0 };
        if (res.ok) {
          api.evaluateTasks(s);
          store.save();
        }
        const out = [{
          name: "SCAlchimiaExecResp",
          obj: {
            FormulationGroupId: recipe ? num(recipe.id) : num(body && body.FormulationGroupId),
            Rewards: res.rewards || [],
            ExpChange: res.exp || 0,
            SuccessTimes: res.ok ? (res.rewards || []).length : 0,
            FailTimes: res.ok ? 0 : 1,
            DoubleTimes: 0,
            ReturnTimes: 0,
            NewUnlockFormulationGroupIds: [],
            IsBoom: false
          }
        }];
        if (res.ok) C.pushItems(s, out);
        return out;
      },

      CSCancelAlchimiaReq: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        const lineType = num(body && body.LineType, 1) || 1;
        const line = a.lines[String(lineType)];
        const rewards = [];
        let resend = [];
        if (line) {
          const recipe = findRecipe(line.formulationGroupId, lineType);
          const costs = resourceItems(recipe, line.count);
          resend = costs;
          // 取消时退回 50% 已投入的炼制材料（至少退回 1 个），避免无限刷材料。
          costs.forEach(function (it) {
            const back = Math.floor(it.ItemNum * 0.5);
            if (back > 0) C.grantItems(s, [{ ItemId: it.ItemId, ItemNum: back }], rewards);
          });
          resetLine(a, lineType);
          store.save();
        }
        return [
          {
            name: "SCCancelAlchimiaResp",
            obj: {
              Rewards: rewards,
              ResendItems: resend,
              Exp: 0,
              TotalCount: 0,
              RecieveCount: 0,
              LineType: lineType
            }
          },
          api.itemListPush(s)
        ];
      },

      CSAlchimiaSpeedUpReq: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        const lineType = num(body && body.LineType, 1) || 1;
        const line = a.lines[String(lineType)];
        const leftItems = [];
        if (line) {
          const nowMs = Date.now();
          const oldEnd = num(line.endMs);
          let remain = Math.max(0, oldEnd - nowMs);
          let paid = false;
          const costItems = Array.isArray(body && body.CostItems) ? body.CostItems : [];
          if (costItems.length) {
            const consumed = C.consumeCostList(s, costItems);
            paid = consumed.ok;
            if (paid) {
              let gainMs = 0;
              consumed.items.forEach(function (it) {
                let per = num(C.speedupItemMs(it.ItemId));
                if (!(per > 0)) per = Math.max(1, num(C.itemParam(it.ItemId, 0)) || 1) * 1000;
                gainMs += per * it.ItemNum;
              });
              remain = Math.max(0, remain - gainMs);
              progressTrack.trackSpeedUpMs(s, gainMs);
            }
          }
          if (body && body.Lingyu && remain > 0) {
            const need = Math.max(1, Math.ceil(remain / 60000));
            if (C.hasItem(s, 2, need) && C.consumeItem(s, 2, need)) {
              paid = true;
              remain = 0;
            }
          }
          // 只有实际扣费成功时才推进计时；扣费失败不得硬减 60s。
          if (paid) {
            line.endMs = remain <= 0 ? nowMs : (nowMs + remain);
            line.speedUpTimeMs = num(line.speedUpTimeMs) + Math.max(0, oldEnd - line.endMs);
            store.save();
          }
        }
        const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
        if (changed.length) store.save();
        const out = [
          { name: "SCAlchimiaSpeedUpResp", obj: { LeftItems: leftItems } },
          { name: "SCAlchimiaInfoResp", obj: infoObj(s) }
        ];
        C.pushItems(s, out);
        const push = changed.length && typeof api.taskChangedPush === "function" ? api.taskChangedPush(s, changed) : null;
        if (push) out.push(push);
        return out;
      },

      CSRecieveAlchimiaRewardReq: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        const lineType = num(body && body.LineType, 1) || 1;
        const line = a.lines[String(lineType)];
        let rewards = [];
        let expChange = 0;
        let totalCount = 0;
        let recvCount = 0;
        if (line) {
          const recipe = findRecipe(line.formulationGroupId, lineType);
          const cnt = Math.max(1, num(line.count, 1));
          if (num(line.endMs) > 0 && Date.now() >= num(line.endMs)) {
            rewards = recipe ? rollProducts(recipe.id, cnt) : [];
            grantRewards(s, rewards);
            expChange = (recipe ? num(recipe.exp, 1) : 1) * cnt;
            addAlchimiaExp(a, expChange);
            totalCount = cnt;
            recvCount = cnt;
            resetLine(a, lineType);
            api.evaluateTasks(s);
            store.save();
          }
        }
        const out = [
          {
            name: "SCRecieveAlchimiaRewardResp",
            obj: {
              Rewards: rewards,
              ExpChange: expChange,
              TotalCount: totalCount,
              RecieveCount: recvCount,
              DoubleCount: 0,
              LineType: lineType
            }
          },
          { name: "SCAlchimiaInfoResp", obj: infoObj(s) }
        ];
        if (totalCount > 0) C.pushItems(s, out);
        return out;
      },

      CSUseFormulationItemReq: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        const itemId = num(body && body.ItemId);
        let ok = false;
        let groupId = 0;
        if (itemId > 0 && C.hasItem(s, itemId, 1)) {
          const cfg = C.itemCfg(itemId);
          const recipe = recipeRows().find(function (r) {
            return num(r.id) === itemId || (cfg && num(cfg.func_params && cfg.func_params[0]) === num(r.id));
          }) || null;
          if (recipe) {
            C.consumeItem(s, itemId, 1);
            groupId = num(recipe.id);
            a.unlocked[String(groupId)] = true;
            ok = true;
            store.save();
          }
        }
        const out = [
          { name: "SCUseFormulationItemResp", obj: { IsSuccess: ok, FormulationGroupId: groupId, Reward: [] } },
          { name: "SCAlchimiaInfoRespV2", obj: infoV2Obj(s) }
        ];
        if (ok) C.pushItems(s, out);
        return out;
      },


      CSSetAutoAlchRecoverPill: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        a.isAutoAlchRecoverPill = !!(body && body.IsOpen);
        store.save();
        return [
          { name: "SCAutoAlchClosedNtff", obj: {} },
          { name: "SCAlchimiaInfoRespV2", obj: infoV2Obj(s) }
        ];
      },

      CSNewbieFormulationGroupUnlockReq: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        const gid = num(body && body.FormulationGroupId);
        if (gid > 0) { a.unlocked[String(gid)] = true; store.save(); }
        return [{ name: "SCAlchimiaInfoRespV2", obj: infoV2Obj(s) }];
      },

      CSAlchimiaPreviewReq: function (ctx, body) {
        const s = store.get();
        const groupId = num(body && body.FormulationGroupId);
        const rows = productRows(groupId).length ? productRows(groupId) : productRows(recipeRows()[0] && recipeRows()[0].id);
        const colorProb = rows.map(function (r) {
          return {
            id: num(r.id),
            color: num(r.product_color),
            prob: Math.max(0, Math.min(10000, num(r.rate) * 100))
          };
        });
        return [{
          name: "SCAlchimiaPreviewResp",
          obj: {
            formPreviews: [{
              FormulationGroupId: groupId,
              ColorProb: colorProb,
              BoomProb: 0,
              DoubleProb: 0,
              ReturnProb: 0,
              OriginColorProb: colorProb,
              FormulationUnlockProb: []
            }]
          }
        }];
      },

      CSFixAlchimiaReq: function (ctx, body) {
        const s = store.get();
        const a = C.alchimiaState(s);
        const line = a.lines["1"] || a.lines["2"] || null;
        let rewards = [];
        let groupId = 0;
        let expChange = 0;
        let ok = false;
        if (line) {
          const lineType = line.lineType || 1;
          const recipe = findRecipe(line.formulationGroupId, lineType);
          groupId = recipe ? num(recipe.id) : num(line.formulationGroupId);
          if (num(line.endMs) > 0 && Date.now() >= num(line.endMs)) {
            const cnt = Math.max(1, num(line.count, 1));
            rewards = recipe ? rollProducts(recipe.id, cnt) : [];
            grantRewards(s, rewards);
            expChange = (recipe ? num(recipe.exp, 1) : 1) * cnt;
            addAlchimiaExp(a, expChange);
            resetLine(a, lineType);
            store.save();
            ok = true;
          }
        }
        const out = [{
          name: "SCFixAlchimiaResp",
          obj: {
            resp: {
              FormulationGroupId: groupId,
              Rewards: rewards,
              ExpChange: expChange,
              SuccessTimes: rewards.length,
              FailTimes: ok ? 0 : 1,
              DoubleTimes: 0,
              ReturnTimes: 0,
              NewUnlockFormulationGroupIds: [],
              IsBoom: false
            }
          }
        }];
        if (ok) C.pushItems(s, out);
        return out;
      }
    },
    responseNames: {
      CSQueryAlchimiaInfoReq: "SCAlchimiaInfoResp",
      CSQueryAlchimiaInfoReqV2: "SCAlchimiaInfoRespV2",
      CSStartAlchimiaReq: "SCAlchimiaInfoResp",
      CSSetAutoAlchRecoverPill: "SCAutoAlchClosedNtff",
      CSNewbieFormulationGroupUnlockReq: "SCAlchimiaInfoRespV2"
    }
  };
};
