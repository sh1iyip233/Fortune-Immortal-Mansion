"use strict";
/* 主角成长线 + 弟子养成扩展 */

const progressTrack = require("./progress_track");

module.exports = function createRoleHandlers(api, C) {
  const config = C.config;
  const store = C.store;
  const num = C.num;

  function maxRoleRealm() {
    const rows = C.table("newrolev2_tbrolerealm");
    const max = rows.reduce(function (m, r) { return Math.max(m, num(r.id)); }, 0);
    return max || 33;
  }

  function roleLevelRow(level) {
    const rows = C.table("major_tbmajorlevel").filter(function (r) { return num(r.level) === num(level); });
    return rows[0] || null;
  }

  function maxRoleLevel() {
    const rows = C.table("major_tbmajorlevel");
    return rows.reduce(function (m, r) { return Math.max(m, num(r.level)); }, 1);
  }

  function roleCombatMap(s) {
    if (typeof api.roleCombatMap === "function") return api.roleCombatMap(s);
    const combat = Math.max(1, Math.round(api.playerCombatScore(s)));
    // 200 Other is part of the client's DisplayCombatSet.
    return { 200: combat };
  }

  function realmRow(id) {
    return C.table("newrolev2_tbrolerealm").find(function (r) { return num(r.id) === num(id); }) || null;
  }

  function unlockRealmShentong(s, realmRow) {
    if (!realmRow || !Array.isArray(realmRow.unlock_shentong)) return [];
    const st = api.ensureShentong(s);
    const added = [];
    realmRow.unlock_shentong.forEach(function (raw) {
      const id = num(raw);
      if (id > 0 && !st.list.some(function (x) { return num(x.shenTongId) === id; })) {
        st.list.push({ shenTongId: id, level: 1 });
        added.push(id);
      }
    });
    return added;
  }

  function apprenticeRealmRows() { return C.table("disciple_tbdisciplejingjie"); }

  function pickDisciplePoolQuality(s) {
    const pool = C.table("disciple_tbdisciplepool");
    let lv = 0;
    if (typeof api.buildingLevel === "function") lv = Math.max(0, num(api.buildingLevel(s, 8001)));
    const maxLv = pool.reduce(function (m, r) { return Math.max(m, num(r.building_lv)); }, 0);
    const useLv = Math.max(0, Math.min(maxLv, lv));
    let rows = pool.filter(function (r) {
      return num(r.version) === 2 && num(r.building_lv) === useLv && num(r.pool_weight) > 0;
    });
    if (!rows.length) {
      const lower = pool.filter(function (r) {
        return num(r.version) === 2 && num(r.building_lv) <= useLv && num(r.pool_weight) > 0;
      }).sort(function (a, b) { return num(b.building_lv) - num(a.building_lv); });
      const topLv = lower.length ? num(lower[0].building_lv) : -1;
      rows = lower.filter(function (r) { return num(r.building_lv) === topLv; });
    }
    if (!rows.length) {
      rows = pool.filter(function (r) {
        return num(r.version) === 1 && num(r.building_lv) === 0 && num(r.pool_weight) > 0;
      });
    }
    if (!rows.length) return 1;
    const total = rows.reduce(function (a, r) { return a + num(r.pool_weight, 1); }, 0) || 1;
    let roll = Math.random() * total;
    for (let i = 0; i < rows.length; i++) {
      roll -= num(rows[i].pool_weight, 1);
      if (roll <= 0) return Math.max(1, num(rows[i].pool_quality, 1));
    }
    return Math.max(1, num(rows[rows.length - 1].pool_quality, 1));
  }

  function tryApprenticeRealmUp(s, a) {
    if (!a) return false;
    C.apprenticeExt(s, a);
    const rows = apprenticeRealmRows();
    const cur = rows.find(function (r) { return num(r.id) === num(a.realm); });
    if (!cur) return false;
    const needExp = num(cur.exp, 0);
    if (num(a.exp) < needExp) return false;
    const next = rows.find(function (r) {
      return num(r.jingjie_group) === num(cur.jingjie_group) && num(r.lvl) === num(cur.lvl) + 1;
    });
    if (!next) return false;
    const oldRealm = num(a.realm);
    a.realm = num(next.id);
    a.exp = Math.max(0, num(a.exp) - needExp);
    a.pillBonusRate = 0;
    a.tuPoEatCnt = 0;
    if (!Array.isArray(s.apprenticeRealmChanges)) s.apprenticeRealmChanges = [];
    s.apprenticeRealmChanges.push({ ApprenticeId: num(a.id), OldRealm: oldRealm, NewRealm: a.realm });
    if (s.apprenticeRealmChanges.length > 100) s.apprenticeRealmChanges = s.apprenticeRealmChanges.slice(-100);
    return true;
  }

  function applyPillToRole(s, costList) {
    const p = C.roleGrowth(s);
    const consumed = C.consumeCostList(s, costList);
    if (!consumed.ok) return null;
    let expGain = 0;
    let breakGain = 0;
    consumed.items.forEach(function (it) {
      const ft = C.itemFuncType(it.ItemId);
      const val = C.itemParam(it.ItemId, 0) || (ft === 106 ? 100 : 0);
      if (ft === 100 || ft === 106 || ft === 113) {
        expGain += val * it.ItemNum;
      } else if (ft === 101 || ft === 107) {
        breakGain += val * it.ItemNum;
      }
    });
    p.exp = num(p.exp) + expGain;
    p.realmExp = num(p.realmExp) + expGain;
    p.pillBonus = num(p.pillBonus) + breakGain;
    return { expGain: expGain, breakGain: breakGain };
  }

  function applyPillToApprentice(s, a, costList, actionType) {
    C.apprenticeExt(s, a);
    const consumed = C.consumeCostList(s, costList);
    if (!consumed.ok) return null;
    let expGain = 0;
    let breakGain = 0;
    consumed.items.forEach(function (it) {
      const ft = C.itemFuncType(it.ItemId);
      const val = C.itemParam(it.ItemId, 0) || (ft === 100 ? 10 : 0);
      if (ft === 100 || ft === 106) expGain += val * it.ItemNum;
      else if (ft === 101 || ft === 107) breakGain += val * it.ItemNum;
    });
    a.exp = num(a.exp) + expGain;
    if (breakGain > 0) {
      a.pillBonusRate = num(a.pillBonusRate) + breakGain;
      a.tuPoEatCnt = num(a.tuPoEatCnt) + consumed.items.reduce(function (n, it) { return n + it.ItemNum; }, 0);
    }
    return { expGain: expGain, breakGain: breakGain, actionType: num(actionType) };
  }

  return {
    handlers: {
      // ---------------- 主角成长 ----------------
      CSRoleRealmUpReq: function (ctx, body) {
        const s = store.get();
        const p = C.roleGrowth(s);
        const cur = num(p.realm, 1);
        const curRow = realmRow(cur);
        const nextId = curRow ? num(curRow.next_id) : (cur < maxRoleRealm() ? cur + 1 : 0);
        const needRow = roleLevelRow(cur);
        const needExp = needRow ? Math.max(0, num(needRow.need_exp, 0)) : cur * 5000;
        const haveExp = Math.max(0, num(p.realmExp)) + Math.max(0, num(p.pillBonus));
        if (curRow && nextId > cur && nextId <= maxRoleRealm() && haveExp >= needExp) {
          p.realm = nextId;
          p.realmExp = 0;
          p.pillBonus = 0;
          p.realmStage = num(p.realmStage, 1) + 1;
          const added = unlockRealmShentong(s, realmRow(nextId));
          // 法宝突破：仅在当前法宝阶段已满级且进度达到当前行 schedule 时，
          // 随主角境界突破推进到下一 stage 首行并清零进度，保证客户端突破后能继续祭炼。
          const fb = C.fabaoState(s);
          const fbRows = C.table("majorrole_tbmrolelevel");
          const curFb = fbRows.find(function (r) { return num(r.id) === num(fb.cfgId); }) || null;
          if (curFb) {
            const stage = num(curFb.stage);
            const stageRows = fbRows.filter(function (r) { return num(r.stage) === stage; });
            const stageMax = stageRows.reduce(function (m, r) { return Math.max(m, num(r.level)); }, 0);
            const reachMax = num(curFb.level) >= stageMax && num(fb.schedule, 0) >= num(curFb.schedule);
            if (reachMax) {
              const nextStageRow = fbRows.filter(function (r) { return num(r.stage) > stage; })
                .sort(function (a, b) { return num(a.stage) - num(b.stage) || num(a.level) - num(b.level); })[0] || null;
              if (nextStageRow) {
                fb.cfgId = num(nextStageRow.id);
                fb.schedule = 0;
              }
            }
          }
          api.evaluateTasks(s);
          store.save();
          const out = [
            { name: "SCRoleRealmUpResp", obj: {} },
            { name: "SCRoleInfoUpdate", obj: { Role: api.roleInfo(p, s) } },
            { name: "SCPropUpdate", obj: { Props: api.rolePropsObj(s) } },
            { name: "SCRoleCombatResp", obj: { CombatDic: roleCombatMap(s) } }
          ];
          if (typeof api.faBaoInfoObj === "function") {
            try { out.push({ name: "SCFaBaoInfoResp", obj: api.faBaoInfoObj(s) }); } catch (e) {}
          }
          if (added.length) {
            const st = api.ensureShentong(s);
            out.push({
              name: "SCRoleShenTongUpdate",
              obj: {
                ShenTongs: added.map(function (id) { return { ShenTongId: id, Level: 1 }; }),
                EquippedShenTongs: st.equipped.map(num)
              }
            });
          }
          return out;
        }
        return [{ name: "SCRoleRealmUpResp", obj: {} }];
      },

      CSRoleLevelUp: function (ctx, body) {
        const s = store.get();
        const p = C.roleGrowth(s);
        const maxLv = maxRoleLevel();
        let leveled = false;
        for (let guard = 0; guard < 100; guard++) {
          const lv = num(p.level, 1);
          if (lv >= maxLv) break;
          const row = roleLevelRow(lv);
          const need = row ? num(row.need_exp, 0) : 1000;
          if (num(p.exp) < need) break;
          p.exp = num(p.exp) - need;
          p.level = lv + 1;
          leveled = true;
        }
        const out = [{ name: "SCPropUpdate", obj: { Props: api.rolePropsObj(s) } }];
        if (leveled) {
          api.evaluateTasks(s);
          store.save();
          out.push({ name: "SCRoleInfoUpdate", obj: { Role: api.roleInfo(p, s) } });
          out.push({ name: "SCRoleCombatResp", obj: { CombatDic: roleCombatMap(s) } });
        }
        return out;
      },

      CSMainRoleEatPillReq: function (ctx, body) {
        const s = store.get();
        const cost = Array.isArray(body && body.CostItems) ? body.CostItems : [];
        const res = applyPillToRole(s, cost);
        const out = [{ name: "SCPropUpdate", obj: { Props: api.rolePropsObj(s) } }];
        if (res) {
          api.evaluateTasks(s);
          store.save();
          C.pushItems(s, out);
          C.pushTasks(s, out);
          out.push({ name: "SCRoleInfoUpdate", obj: { Role: api.roleInfo(s.player, s) } });
        }
        return out;
      },

      CSAppRealmCdSpeedUpReq: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.ApprenticeId);
        const a = (s.apprentices || []).find(function (x) { return num(x.id) === id; });
        if (a) {
          C.apprenticeExt(s, a);
          const nowMs = Date.now();
          const left = Math.max(0, num(a.nextTryRealmUpTime) - nowMs);
          let paid = false;
          if (left > 0) {
            const costList = Array.isArray(body && body.CostItems) ? body.CostItems : [];
            if (costList.length) {
              const consumed = C.consumeCostList(s, costList);
              paid = consumed.ok;
              if (paid) {
                let gainMs = 0;
                (consumed.items || []).forEach(function (it) {
                  gainMs += num(C.speedupItemMs(it.ItemId)) * it.ItemNum;
                });
                if (gainMs > 0) progressTrack.trackSpeedUpMs(s, gainMs);
              }
            } else if (body && body.Lingyu) {
              const cost = Math.max(1, Math.ceil(left / 3600000));
              paid = C.consumeItem(s, 2, cost);
            }
          }
          // 没有冷却时也允许客户端完成一次加速请求；有冷却时仅在付费后清除。
          if (left <= 0 || paid) {
            a.nextTryRealmUpTime = 0;
            store.save();
          }
        }
        const changed = typeof api.evaluateTasks === "function" ? api.evaluateTasks(s) : [];
        if (changed.length) store.save();
        const out = [
          { name: "SCAppRealmCdSpeedUpResp", obj: { ApprenticeId: id } },
          { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) },
          C.api.itemListPush(s)
        ];
        const push = changed.length && typeof api.taskChangedPush === "function" ? api.taskChangedPush(s, changed) : null;
        if (push) out.push(push);
        return out;
      },

      CSRoleCombat: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCRoleCombatResp", obj: { CombatDic: roleCombatMap(s) } }];
      },

      CSRoleZongMenRealmLevelUpReq: function (ctx, body) {
        const s = store.get();
        const p = C.roleGrowth(s);
        const jjRows = C.table("buildingv2_tbbuildingv2jingjie");
        const cur = Math.max(1, num(p.zongMenRealm, 1));
        p.zongMenRealm = cur;
        if (!Array.isArray(p.zongMenRealmRewarded)) p.zongMenRealmRewarded = [];
        const roleRealmRow = realmRow(p.realm);
        const jjByRealm = roleRealmRow
          ? Math.max(1, num(roleRealmRow.buildingV2_jingjie, num(p.realm, 1)))
          : Math.max(1, num(p.realm, 1));
        const clubLv = typeof api.buildingLevel === "function" ? Math.max(0, num(api.buildingLevel(s, 1001))) : 0;
        const cap = Math.max(jjByRealm, clubLv);
        const maxJj = jjRows.reduce(function (m, r) { return Math.max(m, num(r.id)); }, 0);
        const nextId = cur + 1;
        const nextRow = jjRows.find(function (r) { return num(r.id) === nextId; }) || null;
        const rewards = [];
        let newRealm = cur;
        if (nextRow && nextId <= cap && nextId <= maxJj) {
          newRealm = nextId;
          p.zongMenRealm = newRealm;
          if (p.zongMenRealmRewarded.indexOf(newRealm) < 0 && Array.isArray(nextRow.jingjie_reward) && nextRow.jingjie_reward.length) {
            C.grantItems(s, C.pairListToItems(nextRow.jingjie_reward), rewards);
            p.zongMenRealmRewarded.push(newRealm);
            if (p.zongMenRealmRewarded.length > 100) p.zongMenRealmRewarded = p.zongMenRealmRewarded.slice(-100);
          }
          if (typeof api.evaluateTasks === "function") {
            try { api.evaluateTasks(s); } catch (e) {}
          }
          store.save();
        }
        const out = [{
          name: "SCRoleZongMenRealmLevelUpResp",
          obj: { ZongMenRealm: newRealm, Rewards: rewards }
        }];
        if (rewards.length) C.pushItems(s, out);
        return out;
      },

      // ---------------- 弟子养成扩展 ----------------
      CSApprenticeEatPillReq: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.ApprenticeId);
        const a = (s.apprentices || []).find(function (x) { return num(x.id) === id; });
        let res = null;
        if (a) {
          res = applyPillToApprentice(s, a, Array.isArray(body && body.CostItems) ? body.CostItems : [], body && body.ActionType);
          if (res) {
            api.evaluateTasks(s);
            store.save();
          }
        }
        const out = [
          { name: "SCApprenticeEatPillResp", obj: { ApprenticeId: id } },
          { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) }
        ];
        C.pushItems(s, out);
        return out;
      },

      CSApprenticeEatPillOneKeyReq: function (ctx, body) {
        const s = store.get();
        const actionType = num(body && body.ActionType);
        const isBreak = actionType === 2 || actionType === 3;
        const pillTypes = isBreak ? [101, 107] : [100, 106];
        const candidates = (s.apprentices || []).map(function (a) { C.apprenticeExt(s, a); return a; });
        const ids = [];
        const consumedAny = { ok: false };
        candidates.forEach(function (a) {
          // 每个弟子每次一键服用最多消耗 10 颗对应类型丹药。
          let used = 0;
          const keys = Object.keys(s.items || {});
          for (let i = 0; i < keys.length && used < 10; i++) {
            const itemId = Number(keys[i]);
            const cnt = num(s.items[keys[i]]);
            if (!(cnt > 0)) continue;
            const ft = C.itemFuncType(itemId);
            if (pillTypes.indexOf(ft) < 0) continue;
            const take = Math.min(cnt, 10 - used);
            if (!C.consumeItem(s, itemId, take)) continue;
            const val = C.itemParam(itemId, 0) || (ft === 100 ? 10 : 0);
            if (ft === 100 || ft === 106) a.exp = num(a.exp) + val * take;
            else {
              a.pillBonusRate = num(a.pillBonusRate) + val * take;
              a.tuPoEatCnt = num(a.tuPoEatCnt) + take;
            }
            used += take;
            consumedAny.ok = true;
          }
          if (used > 0) ids.push(num(a.id));
        });
        if (consumedAny.ok) {
          api.evaluateTasks(s);
          store.save();
        }
        const out = [
          { name: "SCApprenticeEatPillOneKeyResp", obj: { ApprenticeIds: ids, ActionType: actionType } },
          { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) }
        ];
        C.pushItems(s, out);
        return out;
      },

      CSApprenticeBatchRealmUpReq: function (ctx, body) {
        const s = store.get();
        const reqs = Array.isArray(body && body.Reqs) ? body.Reqs : [];
        const resps = [];
        let any = false;
        reqs.forEach(function (req) {
          const id = num(req && req.ApprenticeId);
          const a = (s.apprentices || []).find(function (x) { return num(x.id) === id; });
          const ok = a ? tryApprenticeRealmUp(s, a) : false;
          if (ok) any = true;
          resps.push({ ApprenticeId: id, Succeed: ok });
        });
        // 空 Reqs 时按“全部可突破弟子”批量执行，方便一键突破按钮。
        if (!reqs.length) {
          (s.apprentices || []).forEach(function (a) {
            const ok = tryApprenticeRealmUp(s, a);
            if (ok) {
              any = true;
              resps.push({ ApprenticeId: num(a.id), Succeed: true });
            }
          });
        }
        if (any) {
          api.evaluateTasks(s);
          store.save();
        }
        return [
          { name: "SCApprenticeBatchRealmUpResp", obj: { Resps: resps } },
          { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) }
        ];
      },

      CSApprenticeExtendLifeReq: function (ctx, body) {
        const s = store.get();
        const infos = Array.isArray(body && body.ExtendLifeInfos) ? body.ExtendLifeInfos : [];
        const tconst = config.constant ? config.constant() : {};
        const timeRatio = num(tconst && tconst.disciple_time_ratio, 60);
        let changed = false;
        infos.forEach(function (info) {
          const id = num(info && info.ApprenticeId);
          const itemId = num(info && info.ItemId);
          const amount = Math.max(0, Math.floor(num(info && info.Amount)));
          const a = (s.apprentices || []).find(function (x) { return num(x.id) === id; });
          if (!a || !(amount > 0) || !(itemId > 0)) return;
          if (!C.consumeItem(s, itemId, amount)) return;
          const per = Math.max(1, C.itemParam(itemId, 0) || 10);
          const years = amount * per;
          a.lifetime = num(a.lifetime, 100) + years;
          if (!(num(a.deathTime) > 0)) a.deathTime = Date.now();
          a.deathTime = num(a.deathTime) + years * 60 * timeRatio * 1000;
          changed = true;
        });
        if (changed) store.save();
        const out = [
          { name: "SCApprenticeExtendLifeResp", obj: {} },
          { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) }
        ];
        C.pushItems(s, out);
        return out;
      },


      CSApprenticeLotteryReq: function (ctx, body) {
        const s = store.get();
        const cnt = Math.max(1, Math.min(10, num(body && body.Cnt, 1)));
        const canPay70 = C.hasItem(s, 70, cnt);
        const canPay2 = C.hasItem(s, 2, 100 * cnt);
        const items = [];
        if (canPay70) {
          C.consumeItem(s, 70, cnt);
        } else if (canPay2) {
          C.consumeItem(s, 2, 100 * cnt);
        } else {
          return [
            { name: "SCApprenticeLotteryResp", obj: { Items: [] } },
            { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) },
            C.api.itemListPush(s)
          ];
        }
        if (!Array.isArray(s.buildingApprentices)) s.buildingApprentices = [];
        const pool = C.table("disciple_tbdisciple").filter(function (r) {
          const hasAttrCfg = num(r.attr_num) > 0 ||
            (Array.isArray(r.special_attr) && r.special_attr.length > 0) ||
            (Array.isArray(r.normal_attr) && r.normal_attr.length > 0) ||
            (Array.isArray(r.attr_pool) && r.attr_pool.length > 0);
          return num(r.id) > 0 && !r.only && num(r.jingjie_initial) > 0 && hasAttrCfg;
        });
        const usedIds = new Set();
        (s.apprentices || []).forEach(function (a) { usedIds.add(num(a.id)); });
        s.buildingApprentices.forEach(function (a) { usedIds.add(num(a.id)); });
        const usedCfgIds = new Set();
        const usedNames = new Set();
        const usedSigs = new Set();
        const avoidNameIds = new Set();
        const avoidOutwards = new Set();
        (s.apprentices || []).concat(s.buildingApprentices).forEach(function (a) {
          if (!a) return;
          if (num(a.nameId) > 0) avoidNameIds.add(num(a.nameId));
          if (num(a.outward) > 0) avoidOutwards.add(num(a.outward));
        });
        s.buildingApprentices.forEach(function (a) {
          if (!a) return;
          const row = typeof api.discipleConfigById === "function" ? api.discipleConfigById(a.configId) : null;
          usedCfgIds.add(num(a.configId));
          if (typeof api.recruitCandidateNameKey === "function") usedNames.add(api.recruitCandidateNameKey(a, row));
          if (typeof api.recruitCandidateAttrSignature === "function") usedSigs.add(api.recruitCandidateAttrSignature(a));
        });
        let seq = Math.max(50000, num(s.counters && s.counters.candidateSeq, 50000));
        usedIds.forEach(function (id) { if (id > seq) seq = id; });
        const evaluateRows = function (rows, ts, slotIdx) {
          const order = rows.slice();
          for (let k = order.length - 1; k > 0; k--) {
            const j = Math.floor(Math.random() * (k + 1));
            const tmp = order[k]; order[k] = order[j]; order[j] = tmp;
          }
          let fallback = null;
          for (let k = 0; k < order.length; k++) {
            const row = order[k];
            const cfgId = num(row.id);
            if (!(cfgId > 0) || usedCfgIds.has(cfgId)) continue;
            const trial = api.buildDiscipleFromConfig
              ? api.buildDiscipleFromConfig(s, cfgId, ts, {
                id: seq,
                avoidNameIds: avoidNameIds,
                avoidOutwards: avoidOutwards
              })
              : null;
            if (!trial || !Array.isArray(trial.attrs) || !trial.attrs.length || !(num(trial.lingGen) > 0)) continue;
            const nk = typeof api.recruitCandidateNameKey === "function"
              ? api.recruitCandidateNameKey(trial, row)
              : ("name:" + (trial.nameId || trial.name || cfgId));
            const sk = typeof api.recruitCandidateAttrSignature === "function"
              ? api.recruitCandidateAttrSignature(trial)
              : JSON.stringify((trial.attrs || []).map(Number).sort(function (a, b) { return a - b; }));
            const entry = { row: row, cand: trial, cfgId: cfgId, nameKey: nk, sigKey: sk };
            if (!fallback) fallback = entry;
            if (!usedNames.has(nk) && !usedSigs.has(sk)) return entry;
          }
          return fallback;
        };
        for (let i = 0; i < cnt; i++) {
          if (!pool.length) break;
          const quality = pickDisciplePoolQuality(s);
          const remaining = pool.filter(function (r) { return !usedCfgIds.has(num(r.id)); });
          const qRows = remaining.filter(function (r) { return num(r.color) === quality; });
          const oRows = remaining.filter(function (r) { return num(r.color) !== quality; });
          const ts = Date.now() + i;
          while (usedIds.has(seq)) seq += 1;
          const picked = evaluateRows(qRows, ts, i) || evaluateRows(oRows, ts, i);
          if (!picked) break;
          const d = picked.cand;
          d.id = seq;
          d.buildingId = 0;
          d.createTime = Date.now();
          usedIds.add(seq);
          usedCfgIds.add(picked.cfgId);
          usedNames.add(picked.nameKey);
          usedSigs.add(picked.sigKey);
          if (num(d.nameId) > 0) avoidNameIds.add(num(d.nameId));
          if (num(d.outward) > 0) avoidOutwards.add(num(d.outward));
          items.push(d);
          seq += 1;
        }
        items.forEach(function (d) { s.buildingApprentices.push(d); });
        if (s.counters) s.counters.candidateSeq = Math.max(num(s.counters.candidateSeq, 50000), seq - 1);
        if (items.length && typeof api.normalizeRecruitSchedule === "function") {
          api.normalizeRecruitSchedule(s, Date.now());
        }
        if (items.length) store.save();
        return [
          { name: "SCApprenticeLotteryResp", obj: { Items: items.map(api.apprenticeObj) } },
          { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) },
          C.api.itemListPush(s)
        ];
      },

      CSApprenticeDismissSpecialReq: function (ctx, body) {
        const s = store.get();
        const scheduleChanged = typeof api.normalizeRecruitSchedule === "function"
          ? api.normalizeRecruitSchedule(s, Date.now())
          : false;
        const cfgIds = Array.isArray(body && body.ConfigID) ? body.ConfigID.map(num) : [];
        const removed = [];
        s.apprentices = (s.apprentices || []).filter(function (a) {
          if (cfgIds.indexOf(num(a.configId)) >= 0) { removed.push(num(a.id)); return false; }
          return true;
        });
        if (removed.length) {
          const removedSet = new Set(removed);
          (s.buildings || []).forEach(function (b) {
            if (!Array.isArray(b.apprentices)) return;
            // 保留槽位下标（0 表示空槽），只做尾部裁剪，避免 WorkingPosIndex 前移错位。
            b.apprentices = b.apprentices.map(function (id) {
              return removedSet.has(num(id)) ? 0 : id;
            });
            while (b.apprentices.length > 0 && num(b.apprentices[b.apprentices.length - 1]) === 0) b.apprentices.pop();
          });
        }
        if (removed.length || scheduleChanged) store.save();
        const out = [
          { name: "SCApprenticeDismissSpecialResp", obj: { ApprenticeId: removed } },
          { name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) }
        ];
        if (removed.length) {
          const deadline = typeof api.recruitDeadlineForOutput === "function"
            ? api.recruitDeadlineForOutput(s)
            : num(s.buildingLastCreateTime);
          out.push({
            name: "SCApprenticeUpdate",
            obj: {
              Apprentices: [],
              Removed: removed.slice(),
              BuildingLastCreateTime: deadline,
              BuildingApprentices: [],
              RemovedBuildingApprentice: [],
              RebirthApprentices: [],
              RumoApprentices: [],
              RadarApprentices: []
            }
          });
          if (typeof api.buildingInfoObj === "function") {
            out.push({ name: "SCBuildingInfoV2", obj: api.buildingInfoObj(s) });
          }
        }
        return out;
      },

      CSApprenticeGetLvUpItemReq: function (ctx, body) {
        const s = store.get();
        const id = num(body && body.ApprenticeId);
        const a = (s.apprentices || []).find(function (x) { return num(x.id) === id; });
        const out = [];
        let items = [];
        if (a) {
          C.apprenticeExt(s, a);
          // 每个弟子每个境界段只能领取一次升级道具奖励。
          const realmKey = String(num(a.realm));
          let taken = a.lvRewardTaken;
          if (typeof taken !== "number") { taken = 0; a.lvRewardTaken = taken; }
          if (!Number.isFinite(taken)) taken = 0;
          const seen = a.lvRewardRealm === undefined ? null : String(a.lvRewardRealm);
          if (seen !== realmKey) {
            const jrow = apprenticeRealmRows().find(function (r) { return num(r.id) === num(a.realm); });
            const lv = jrow ? num(jrow.lvl, 1) : 1;
            items = [
              { ItemId: 3, ItemNum: 100 * lv },
              { ItemId: 80001, ItemNum: 50 * lv }
            ];
            C.grantItems(s, items);
            a.lvRewardTaken = 1;
            a.lvRewardRealm = realmKey;
            api.evaluateTasks(s);
            store.save();
          }
        }
        out.push({ name: "SCApprenticeGetLvUpItemResp", obj: { Items: items } });
        out.push({ name: "SCApprenticeInfo", obj: api.apprenticeInfoObj(s) });
        C.pushItems(s, out);
        return out;
      }
    },
    responseNames: {
      CSMainRoleEatPillReq: "SCPropUpdate",
      CSRoleLevelUp: "SCPropUpdate"
    }
  };
};
