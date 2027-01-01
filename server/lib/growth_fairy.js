"use strict";
/* 仙友后续养成：天赋 / 武器 / 技能 / 境界 / 荣誉 / 阵营 / 梦游 / 重置 */

module.exports = function createFairyHandlers(api, C) {
  const store = C.store;
  const num = C.num;

  function fairyCfg(cfgId) {
    return api.fairyCfgById ? (api.fairyCfgById(cfgId) || null) : null;
  }
  function findFairy(s, rawId) {
    const id = num(rawId);
    return (s.fairies || []).find(function (f) { return num(f.cfgId) === id || num(f.id) === id; }) || null;
  }
  function ensureFairyExt(f) {
    if (!f) return null;
    if (!Number.isFinite(Number(f.honorLvl))) f.honorLvl = 0;
    if (!Number.isFinite(Number(f.realm)) || num(f.realm) <= 0) f.realm = 1;
    if (!Number.isFinite(Number(f.realmExp))) f.realmExp = 0;
    if (!Number.isFinite(Number(f.tuPoPillCnt))) f.tuPoPillCnt = 0;
    if (!Number.isFinite(Number(f.pillBonusRate))) f.pillBonusRate = 0;
    if (!Number.isFinite(Number(f.failBonusRate))) f.failBonusRate = 0;
    if (!Number.isFinite(Number(f.failCnt))) f.failCnt = 0;
    if (!Number.isFinite(Number(f.camp))) f.camp = 0;
    if (!Number.isFinite(Number(f.talentTree))) f.talentTree = 1;
    if (!Number.isFinite(Number(f.talentUsedTokens))) f.talentUsedTokens = 0;
    if (!Number.isFinite(Number(f.talentLeftTokens))) f.talentLeftTokens = 0;
    if (!f.talentNodes || typeof f.talentNodes !== "object") f.talentNodes = {};
    if (!Number.isFinite(Number(f.weaponCfgId))) f.weaponCfgId = 0;
    if (!Number.isFinite(Number(f.weaponEnhLevel)) || num(f.weaponEnhLevel) <= 0) f.weaponEnhLevel = f.weaponCfgId ? 1 : 0;
    if (!f.weaponSkill || typeof f.weaponSkill !== "object") f.weaponSkill = {};
    if (!f.skillLv || typeof f.skillLv !== "object") f.skillLv = {};
    if (!Number.isFinite(Number(f.currentSkinId))) f.currentSkinId = 0;
    if (!Array.isArray(f.skinIds)) f.skinIds = [];
    if (!Number.isFinite(Number(f.sleepwalkSpirit))) f.sleepwalkSpirit = 0;
    return f;
  }

  function weaponRowByCfg(cfgId) {
    return C.table("new_fairy_weapon_tbfairy_weapon").find(function (r) { return num(r.id) === num(cfgId); }) || null;
  }
  function weaponRowByFairy(fairyId) {
    return C.table("new_fairy_weapon_tbfairy_weapon").find(function (r) { return num(r.fairy_id) === num(fairyId); }) || null;
  }
  function weaponEnhRows(groupId) {
    return C.table("new_fairy_weapon_tbfairy_weapon_enhance")
      .filter(function (r) { return num(r.groupid) === num(groupId); })
      .sort(function (a, b) { return num(a.level) - num(b.level); });
  }
  function weaponEnhRow(groupId, level) {
    return weaponEnhRows(groupId).find(function (r) { return num(r.level) === num(level); }) || null;
  }
  function weaponObj(s, f) {
    if (!f || !(num(f.weaponCfgId) > 0)) return null;
    const row = weaponRowByCfg(f.weaponCfgId) || weaponRowByFairy(f.cfgId);
    const group = row ? num(row.enhanceGroup) : 0;
    const erow = group ? weaponEnhRow(group, num(f.weaponEnhLevel, 1)) : null;
    const combat = erow ? num(erow.attr && erow.attr.reduce ? 0 : 0) : 0;
    const skill = {};
    if (erow) {
      if (Array.isArray(erow.weapon_skill1) && erow.weapon_skill1.length) skill["1"] = num(erow.weapon_skill1[1], num(erow.weapon_skill1[0]));
      if (Array.isArray(erow.weapon_skill2) && erow.weapon_skill2.length) skill["2"] = num(erow.weapon_skill2[1], num(erow.weapon_skill2[0]));
      if (Array.isArray(erow.weapon_skill3) && erow.weapon_skill3.length) skill["3"] = num(erow.weapon_skill3[1], num(erow.weapon_skill3[0]));
    }
    let attrSum = 0;
    if (erow && Array.isArray(erow.attr)) {
      erow.attr.forEach(function (p) { if (Array.isArray(p)) attrSum += Math.abs(num(p[1])); });
    }
    return {
      CfgId: num(f.weaponCfgId),
      EnhLevel: num(f.weaponEnhLevel, 1),
      Combat: attrSum || combat,
      Skill: skill,
      BattleSkill: f.weaponSkill || {}
    };
  }

  function fairyPbObj(s, f) {
    ensureFairyExt(f);
    const base = api.fairyListObj(s).find(function (x) { return num(x.CfgId) === num(f.cfgId); }) || {};
    return Object.assign({}, base, {
      HonorLvl: num(f.honorLvl),
      FairyRealm: {
        Id: num(f.realm, 1),
        Exp: num(f.realmExp),
        TuPoPillCnt: num(f.tuPoPillCnt),
        PillBonusRate: num(f.pillBonusRate),
        FailBonusRate: num(f.failBonusRate),
        FailCnt: num(f.failCnt)
      },
      FairyTalent: {
        TreeType: num(f.talentTree, 1),
        UsedTokens: num(f.talentUsedTokens),
        LeftTokens: num(f.talentLeftTokens),
        TalentNodes: (function () {
          const m = {};
          Object.keys(f.talentNodes || {}).forEach(function (k) {
            const v = f.talentNodes[k];
            m[num(k)] = (typeof v === "object" && v) ? { Lv: num(v.lv), SkillId: num(v.skillId) } : { Lv: num(v), SkillId: 0 };
          });
          return m;
        })(),
        TalentCp: num(f.talentUsedTokens) * 1000
      },
      FairyWeapon: weaponObj(s, f) || {},
      CurrentSkinId: num(f.currentSkinId),
      SkinIds: Array.isArray(f.skinIds) ? f.skinIds.map(num) : [],
      CurrentCamp: num(f.camp)
    });
  }

  function fairyQueryPush(s, out) {
    out.push({ name: "SCFairyQuery", obj: { Fairies: (s.fairies || []).map(function (f) { return fairyPbObj(s, f); }) } });
  }

  function talentGroups() { return C.table("talent_tbtalent"); }
  function maxTalentLevelFor(groupId) {
    const rows = talentGroups().filter(function (r) { return num(r.group) === num(groupId) || num(r.id) === num(groupId); });
    return rows.reduce(function (m, r) { return Math.max(m, num(r.level, 1)); }, 1);
  }

  function realmRows() { return C.table("character_tbfairyrealm"); }
  function realmRow(id) { return realmRows().find(function (r) { return num(r.id) === num(id); }) || null; }

  function sleepwalkState(s) {
    if (!s.fairySleepwalk || typeof s.fairySleepwalk !== "object") {
      s.fairySleepwalk = { spiritValue: 0, lotteries: {}, lastFreeAt: 0, freeUsed: 0 };
    }
    const sw = s.fairySleepwalk;
    if (!sw.lotteries || typeof sw.lotteries !== "object") sw.lotteries = {};
    if (!Number.isFinite(Number(sw.spiritValue))) sw.spiritValue = 0;
    if (!Number.isFinite(Number(sw.lastFreeAt))) sw.lastFreeAt = 0;
    if (!Number.isFinite(Number(sw.freeUsed))) sw.freeUsed = 0;
    return sw;
  }
  function sleepwalkInfoObj(sw) {
    return Object.keys(sw.lotteries).map(function (k) {
      const l = sw.lotteries[k];
      return { LotteryId: num(l.lotteryId || k), RewardStartTime: num(l.startTime), RewardEndTime: num(l.endTime) };
    }).filter(function (x) { return x.LotteryId > 0; });
  }
  function sleepwalkPoolRows() { return C.table("new_shenyou_tbshenyou"); }
  function sleepwalkRewardRows(groupId) {
    const rows = C.table("new_shenyou_tbshenyoupool");
    const byGroup = rows.filter(function (r) { return num(r.group) === num(groupId); });
    return byGroup.length ? byGroup : rows.slice(0, 20);
  }

  // ---- 百炼坊打造队列 ----
  function gearCfgRow(cfgId) {
    if (typeof api.gearCfgById === "function") {
      const row = api.gearCfgById(cfgId);
      if (row) return row;
    }
    return C.table("fairygear_tbfairygear").find(function (r) { return num(r.id) === num(cfgId); }) || null;
  }
  function craftInfoObj(craft) {
    if (!craft || !(num(craft.cfgId) > 0)) return {};
    return {
      CfgId: num(craft.cfgId),
      BeginTime: num(craft.beginTime),
      EndTime: num(craft.endTime)
    };
  }
  function speedUpPriceForMs(ms) {
    const left = num(ms, 0);
    if (left <= 0) return 0;
    const constRows = C.table("constant_tbconstant");
    const constRow = Array.isArray(constRows) ? (constRows[0] || {}) : (constRows || {});
    const quickCost = Math.max(1, num(constRow.quick_cost, 1));
    const quickTime = Math.max(1, num(constRow.quick_time, 30000));
    const minFree = Math.max(0, num(constRow.min_free_upSpeedLv_time, 0));
    if (left <= minFree) return 0;
    return Math.max(1, Math.floor((left + quickTime - minFree) / quickTime * quickCost));
  }

  // ---- 仙友抽卡积分宝箱 ----
  function fairyLotteryChestState(s) {
    if (!s.fairyLotteryChest || typeof s.fairyLotteryChest !== "object") s.fairyLotteryChest = { opened: 0 };
    if (!Number.isFinite(Number(s.fairyLotteryChest.opened))) s.fairyLotteryChest.opened = 0;
    s.fairyLotteryChest.opened = Math.max(0, Math.floor(Number(s.fairyLotteryChest.opened)));
    return s.fairyLotteryChest;
  }
  function fairyLotteryChestInfo(s) {
    const score = Math.max(0, num(s.fairyLotterySum, 0));
    const per = 100;
    const opened = fairyLotteryChestState(s).opened;
    const total = Math.floor(score / per);
    return {
      Score: score,
      OpenableCount: Math.max(0, total - opened),
      Progress: score % per,
      ScorePerChest: per
    };
  }
  function fairyChestRewardRows() {
    const rows = C.table("godlottery_tbreward");
    const baseRows = C.table("constant_tbconstant");
    const baseConst = Array.isArray(baseRows) ? (baseRows[0] || {}) : (baseRows || {});
    let fshjConst = {};
    try {
      const fshjRows = C.table("constant_tbconstant_fshj");
      fshjConst = Array.isArray(fshjRows) ? (fshjRows[0] || {}) : (fshjRows || {});
    } catch (e) {}
    const fixedId = num(baseConst.god_lottery_chest_fixed_reward, 0) || num(fshjConst.god_lottery_chest_fixed_reward, 0) || 6;
    const randomId = num(baseConst.god_lottery_chest_id, 0) || num(fshjConst.god_lottery_chest_id, 0) || 5;
    let fixed = rows.filter(function (r) { return num(r.pool_id) === fixedId && num(r.weight, 1) > 0; });
    if (!fixed.length) fixed = rows.filter(function (r) { return num(r.group) === fixedId && num(r.weight, 1) > 0; });
    let random = rows.filter(function (r) { return num(r.pool_id) === randomId && num(r.weight, 1) > 0; });
    if (!random.length) random = rows.filter(function (r) { return num(r.group) === randomId && num(r.weight, 1) > 0; });
    return { fixed: fixed, random: random };
  }

  return {
    fairyPbObj: fairyPbObj,
    fairyListObj: function (s) {
      return (s.fairies || []).map(function (f) { return fairyPbObj(s, f); });
    },
    handlers: {

      CSFairyInit: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const cfg = fairyCfg(cfgId);
        if (cfg && !findFairy(s, cfgId)) {
          const debrisId = num(cfg.debris_id);
          const debrisNum = num(cfg.debris_num);
          const needDebris = !num(cfg.isMajor) && debrisId > 0 && debrisNum > 0;
          if (!needDebris || (C.hasItem(s, debrisId, debrisNum) && C.consumeItem(s, debrisId, debrisNum))) {
            s.fairies.push({ cfgId: cfgId, level: 1, star: num(cfg.init_star), starStage: 0 });
            ensureFairyExt(s.fairies[s.fairies.length - 1]);
            store.save();
          }
        }
        const out = [{ name: "SCFairyInit", obj: {} }, api.itemListPush(s)];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyActiveSkin: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.CfgId);
        if (f) {
          ensureFairyExt(f);
          const sid = num(body && body.SkinId);
          const cfg = fairyCfg(f.cfgId) || {};
          const validSkins = Array.isArray(cfg.skin_id) ? cfg.skin_id.map(num) : [];
          if (sid > 0 && validSkins.indexOf(sid) >= 0 && f.skinIds.indexOf(sid) < 0) {
            const skinRow = C.table("show_tbshowskin").find(function (r) { return num(r.id) === sid; }) || null;
            const unlockType = skinRow ? num(skinRow.unlock_type, 0) : 0;
            const params = skinRow && Array.isArray(skinRow.unlock_param) ? skinRow.unlock_param : [];
            let canUnlock = false;
            if (skinRow && unlockType === 1) {
              const itemId = num(params[0]);
              if (itemId > 0 && C.hasItem(s, itemId, 1) && C.consumeItem(s, itemId, 1)) canUnlock = true;
            } else if (skinRow && unlockType === 2) {
              const req = num(params[0]);
              if (req > 0 && (num(s.player.realm, 1) >= req || (typeof api.buildingLevel === "function" && api.buildingLevel(s, req) >= 1))) canUnlock = true;
            } else if (skinRow && unlockType === 3) {
              const stage = num(params[0]);
              if (stage > 0 && num(s.battle && s.battle.pass, 0) >= stage) canUnlock = true;
            }
            if (canUnlock) {
              f.skinIds.push(sid);
              store.save();
            }
          }
        }
        const out = [{ name: "SCFairyActiveSkin", obj: { FairyHaveSkin: f ? f.skinIds.map(num) : [] } }];
        fairyQueryPush(s, out);
        C.pushItems(s, out);
        return out;
      },

      CSFairyUseSkin: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.CfgId);
        if (f) {
          ensureFairyExt(f);
          const sid = num(body && body.SkinId);
          if (sid === 0 || f.skinIds.indexOf(sid) >= 0) {
            f.currentSkinId = sid;
            store.save();
          }
        }
        const out = [{ name: "SCFairyUseSkin", obj: {} }];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyLikeSkin: function (ctx, body) {
        const s = store.get();
        if (!s.fairyLikedSkins || typeof s.fairyLikedSkins !== "object") s.fairyLikedSkins = {};
        const sid = num(body && body.SkinId);
        if (sid > 0) { s.fairyLikedSkins[String(sid)] = true; store.save(); }
        return [{ name: "SCFairyLikeSkin", obj: {} }];
      },

      CSFairyMyLikeSkin: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCFairyMyLikeSkin", obj: { SkinIds: Object.keys(s.fairyLikedSkins || {}).map(num) } }];
      },

      CSFairyMatAssembleReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const rawNum = Math.floor(num(body && body.Num));
        // 百炼坊材料转化：CfgId 为源材料 ItemId(63..67)，Num 为消耗个数。
        // 规则按 fairygear_tbfairygearmaterial：create_cost 个源材料合成 1 个 quality+1。
        const matTable = C.table("fairygear_tbfairygearmaterial");
        const matRow = matTable.find(function (r) { return num(r.id) === cfgId; }) || null;
        if (matRow) {
          const quality = num(matRow.quality);
          const unit = num(matRow.create_cost);
          const target = matTable.find(function (r) { return num(r.quality) === quality + 1 && num(r.id) > 0; }) || null;
          let items = [];
          if (unit > 0 && quality < 5 && target && rawNum >= unit) {
            const need = Math.floor(rawNum / unit) * unit;
            if (C.hasItem(s, cfgId, need) && C.consumeItem(s, cfgId, need)) {
              items = C.grantItems(s, [{ ItemId: num(target.id), ItemNum: need / unit }]);
              store.save();
            }
          }
          return [
            { name: "SCFairyMatAssembleResp", obj: { Items: items } },
            api.itemListPush(s)
          ];
        }
        // 兼容旧语义：传入仙友 CfgId 时仍按仙友碎片合成（无其他调用方）。
        const count = Math.max(1, rawNum || 1);
        const row = fairyCfg(cfgId);
        if (row && num(row.debris_id) > 0) {
          const need = Math.max(1, num(row.debris_num, 10)) * count;
          if (C.hasItem(s, num(row.debris_id), need)) {
            C.consumeItem(s, num(row.debris_id), need);
            if (!findFairy(s, cfgId)) {
              s.fairies.push({ cfgId: cfgId, level: 1, star: num(row.init_star), starStage: 0 });
              ensureFairyExt(s.fairies[s.fairies.length - 1]);
            }
            store.save();
          }
        }
        const out = [{ name: "SCFairyMatAssembleResp", obj: {} }, api.itemListPush(s)];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyMatDisassembleReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const rawNum = Math.floor(num(body && body.Num));
        // 百炼坊材料分解：消耗 Num 个源材料，产出 Num * tanslate_item 个 quality-1。
        const matTable = C.table("fairygear_tbfairygearmaterial");
        const matRow = matTable.find(function (r) { return num(r.id) === cfgId; }) || null;
        if (matRow) {
          const quality = num(matRow.quality);
          const ratio = num(matRow.tanslate_item);
          const target = matTable.find(function (r) { return num(r.quality) === quality - 1 && num(r.id) > 0; }) || null;
          let items = [];
          const n = Math.max(1, rawNum);
          if (ratio > 0 && quality > 1 && target && C.hasItem(s, cfgId, n) && C.consumeItem(s, cfgId, n)) {
            items = C.grantItems(s, [{ ItemId: num(target.id), ItemNum: n * ratio }]);
            store.save();
          }
          return [
            { name: "SCFairyMatDisassembleResp", obj: { Items: items } },
            api.itemListPush(s)
          ];
        }
        // 兼容旧语义：传入仙友 CfgId 时仍按仙友分解（无其他调用方）。
        const count = Math.max(1, rawNum || 1);
        const row = fairyCfg(cfgId);
        const idx = (s.fairies || []).findIndex(function (f) { return num(f.cfgId) === cfgId; });
        if (row && idx >= 0 && (s.fairies || []).length > 1) {
          s.fairies.splice(idx, 1);
          if (num(row.debris_id) > 0) C.grantItems(s, [{ ItemId: num(row.debris_id), ItemNum: Math.max(1, num(row.debris_num, 10)) * count }]);
          store.save();
        }
        const out = [{ name: "SCFairyMatDisassembleResp", obj: {} }, api.itemListPush(s)];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyPutOnGearOneKey: function (ctx, body) {
        const s = store.get();
        const fairyCfgId = num(body && body.FairyCfgId);
        const f = findFairy(s, fairyCfgId);
        const uids = Array.isArray(body && body.GearUids) ? body.GearUids.map(num) : [];
        if (f) {
          uids.forEach(function (uid) {
            const g = (s.gears || []).find(function (x) { return num(x.uid) === uid; });
            if (!g) return;
            const gcfg = api.gearCfgById ? api.gearCfgById(g.cfgId) : null;
            const slot = gcfg ? num(gcfg.type) : 0;
            if (slot > 0) {
              (s.gears || []).forEach(function (other) {
                if (other === g || num(other.fairyCfgId) !== fairyCfgId) return;
                const ocfg = api.gearCfgById ? api.gearCfgById(other.cfgId) : null;
                if (ocfg && num(ocfg.type) === slot) other.fairyCfgId = 0;
              });
            }
            g.fairyCfgId = fairyCfgId;
          });
          store.save();
        }
        const out = [
          { name: "SCFairyPutOnGearOneKey", obj: {} },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          { name: "SCGearStructListResp", obj: { GearList: api.gear3ListObj(s) } }
        ];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyTakeOffGearOneKey: function (ctx, body) {
        const s = store.get();
        const ids = Array.isArray(body && body.FairyCfgIds) ? body.FairyCfgIds.map(num) : [];
        (s.gears || []).forEach(function (g) {
          if (!ids.length || ids.indexOf(num(g.fairyCfgId)) >= 0) g.fairyCfgId = 0;
        });
        store.save();
        const out = [
          { name: "SCFairyTakeOffGearOneKey", obj: {} },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          { name: "SCGearStructListResp", obj: { GearList: api.gear3ListObj(s) } }
        ];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyGearCraftReq: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const row = gearCfgRow(cfgId);
        const fail = function () {
          return [
            { name: "SCFairyGearCraftResp", obj: {} },
            { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
            C.api.itemListPush(s)
          ];
        };
        if (!row || !Number(row.is_craft)) return fail();
        const costs = C.pairListToItems(row.cost_item || []).concat(C.pairListToItems(row.cost_coin || []));
        if (!costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) return fail();
        const nowMs = Date.now();
        const createMs = Math.max(0, num(row.create_time, 0));
        if (createMs > 0) {
          if (s.fairyGearCraft && num(s.fairyGearCraft.cfgId) > 0 && num(s.fairyGearCraft.endTime) > nowMs) return fail();
          costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
          s.fairyGearCraft = { cfgId: cfgId, beginTime: nowMs, endTime: nowMs + createMs };
          store.save();
          return [
            { name: "SCFairyGearCraftResp", obj: {} },
            { name: "SCFairyGearCraftNotify", obj: { CraftInfo: craftInfoObj(s.fairyGearCraft) } },
            { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
            C.api.itemListPush(s)
          ];
        }
        costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
        const nextUid = (s.gears || []).reduce(function (m, g) { return Math.max(m, num(g.uid)); }, 0) + 1;
        s.gears.push({ uid: nextUid, cfgId: cfgId, level: 0, star: 0, stage: 0, fairyCfgId: 0 });
        api.evaluateTasks(s);
        store.save();
        return [
          { name: "SCFairyGearCraftResp", obj: {} },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          C.api.itemListPush(s)
        ];
      },

      CSFairyGearCraftSpeedUpReq: function (ctx, body) {
        const s = store.get();
        const craft = s.fairyGearCraft && typeof s.fairyGearCraft === "object" ? s.fairyGearCraft : null;
        const fail = function () {
          return [
            { name: "SCFairyGearCraftSpeedUpResp", obj: {} },
            { name: "SCFairyGearCraftNotify", obj: { CraftInfo: craftInfoObj(craft) } },
            C.api.itemListPush(s)
          ];
        };
        if (!craft || !(num(craft.cfgId) > 0) || !(num(craft.endTime) > 0)) return fail();
        const nowMs = Date.now();
        const oldEnd = num(craft.endTime);
        let remain = Math.max(0, oldEnd - nowMs);
        if (remain <= 0) {
          return [
            { name: "SCFairyGearCraftSpeedUpResp", obj: {} },
            { name: "SCFairyGearCraftNotify", obj: { CraftInfo: craftInfoObj(craft) } },
            C.api.itemListPush(s)
          ];
        }
        let paid = false;
        let gainMs = 0;
        const rawCosts = Array.isArray(body && body.CostItems) ? body.CostItems : [];
        const costItems = rawCosts.filter(function (it) {
          return it && num(it.ItemId) > 0 && num(it.Count !== undefined ? it.Count : it.ItemNum) > 0;
        });
        if (body && body.Lingyu) {
          const need = speedUpPriceForMs(remain);
          if (need > 0 && C.hasItem(s, 2, need) && C.consumeItem(s, 2, need)) {
            paid = true;
            gainMs = remain;
          }
        } else if (costItems.length) {
          const consumed = C.consumeCostList(s, costItems);
          if (consumed.ok) {
            paid = true;
            consumed.items.forEach(function (it) {
              let per = num(C.speedupItemMs(it.ItemId));
              if (!(per > 0)) per = Math.max(1, num(C.itemParam(it.ItemId, 0)) || 1) * 1000;
              gainMs += per * it.ItemNum;
            });
          }
        }
        if (!paid) return fail();
        remain = Math.max(0, remain - gainMs);
        craft.endTime = remain <= 0 ? nowMs : nowMs + remain;
        store.save();
        return [
          { name: "SCFairyGearCraftSpeedUpResp", obj: {} },
          { name: "SCFairyGearCraftNotify", obj: { CraftInfo: craftInfoObj(craft) } },
          C.api.itemListPush(s)
        ];
      },

      CSFairyGearCraftGetReq: function (ctx, body) {
        const s = store.get();
        const craft = s.fairyGearCraft && typeof s.fairyGearCraft === "object" ? s.fairyGearCraft : null;
        const fail = function () {
          return [
            { name: "SCFairyGearCraftGetResp", obj: { Items: [] } },
            { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
            C.api.itemListPush(s)
          ];
        };
        if (!craft || !(num(craft.cfgId) > 0) || !(num(craft.endTime) > 0) || Date.now() < num(craft.endTime)) return fail();
        const cfgId = num(craft.cfgId);
        const row = gearCfgRow(cfgId);
        if (!row || !Number(row.is_craft)) return fail();
        const nextUid = (s.gears || []).reduce(function (m, g) { return Math.max(m, num(g.uid)); }, 0) + 1;
        s.gears.push({ uid: nextUid, cfgId: cfgId, level: 0, star: 0, stage: 0, fairyCfgId: 0 });
        const items = [{ ItemId: cfgId, ItemNum: 1 }];
        delete s.fairyGearCraft;
        api.evaluateTasks(s);
        store.save();
        return [
          { name: "SCFairyGearCraftGetResp", obj: { Items: items } },
          { name: "SCFairyGearCraftNotify", obj: { CraftInfo: {} } },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          C.api.itemListPush(s)
        ];
      },

      CSFairyGearDisassembleReq: function (ctx, body) {
        const s = store.get();
        const uids = Array.isArray(body && body.GearUid) ? body.GearUid.map(num) : [];
        const rewards = [];
        s.gears = (s.gears || []).filter(function (g) {
          if (uids.indexOf(num(g.uid)) >= 0) {
            rewards.push({ ItemId: 3, ItemNum: Math.max(50, num(g.level, 0) * 30) });
            return false;
          }
          return true;
        });
        C.grantItems(s, rewards);
        store.save();
        return [
          { name: "SCFairyGearDisassembleResp", obj: {} },
          { name: "SCFairyGearListResp", obj: { Gears: api.gearListObj(s) } },
          api.itemListPush(s)
        ];
      },

      CSFairyLotteryReq: function (ctx, body) {
        const s = store.get();
        const multi = !!(body && body.Multi);
        const cnt = multi ? 10 : Math.max(1, Math.min(10, num(body && (body.Cnt !== undefined ? body.Cnt : body.Count), 1)));
        const canPay70 = C.hasItem(s, 70, cnt);
        const canPay2 = C.hasItem(s, 2, 100 * cnt);
        const fail = function () {
          return [
            { name: "SCFairyLotteryResp", obj: { RoleId: s.player.roleId, RewardIds: [], Lotterys: [] } },
            { name: "SCFairyQuery", obj: { Fairies: (s.fairies || []).map(function (x) { return fairyPbObj(s, x); }) } },
            api.itemListPush(s)
          ];
        };
        if (!canPay70 && !canPay2) return fail();
        if (canPay70) C.consumeItem(s, 70, cnt);
        else C.consumeItem(s, 2, 100 * cnt);
        const pool = C.table("character_tbfairy").filter(function (r) { return num(r.id) > 0; }).slice(0, 60);
        const rewardIds = [];
        for (let i = 0; i < cnt && pool.length; i++) {
          const row = pool[Math.floor(Math.random() * pool.length)];
          const fid = num(row.id);
          if (!findFairy(s, fid)) {
            s.fairies.push({ cfgId: fid, level: 1, star: num(row.init_star), starStage: 0 });
            ensureFairyExt(s.fairies[s.fairies.length - 1]);
          } else if (num(row.debris_id) > 0) {
            C.grantItems(s, [{ ItemId: num(row.debris_id), ItemNum: Math.max(1, num(row.debris_num, 10)) }]);
          }
          rewardIds.push(fid);
        }
        s.fairyLotterySum = num(s.fairyLotterySum) + cnt;
        api.evaluateTasks(s);
        store.save();
        const lotteryId = num(body && body.LotteryId) || 1;
        return [
          { name: "SCFairyLotteryResp", obj: { RoleId: s.player.roleId, RewardIds: rewardIds, Lotterys: [{ LotteryId: lotteryId, SumCnt: num(s.fairyLotterySum) }] } },
          { name: "SCFairyQuery", obj: { Fairies: (s.fairies || []).map(function (x) { return fairyPbObj(s, x); }) } },
          api.itemListPush(s)
        ];
      },

      CSFairyLotteryChestOpenReq: function (ctx, body) {
        const s = store.get();
        const chestState = fairyLotteryChestState(s);
        const infoBefore = fairyLotteryChestInfo(s);
        const fail = function () {
          return [
            { name: "SCFairyLotteryChestOpenResp", obj: { OpenCount: 0, FixedItems: [], RandomItems: [], ChestInfo: infoBefore } },
            api.itemListPush(s)
          ];
        };
        if (infoBefore.OpenableCount <= 0) return fail();
        const openCount = infoBefore.OpenableCount;
        const cfg = fairyChestRewardRows();
        const fixedItems = [];
        const randomItems = [];
        for (let c = 0; c < openCount; c++) {
          cfg.fixed.forEach(function (r) {
            C.grantItems(s, C.pairListToItems(r.reward_items || []), fixedItems);
          });
          const totalW = cfg.random.reduce(function (a, r) { return a + Math.max(1, num(r.weight, 1)); }, 0);
          for (let k = 0; k < 3 && cfg.random.length; k++) {
            let roll = Math.random() * (totalW || 1);
            let picked = cfg.random[cfg.random.length - 1];
            for (let ri = 0; ri < cfg.random.length; ri++) {
              roll -= Math.max(1, num(cfg.random[ri].weight, 1));
              if (roll <= 0) { picked = cfg.random[ri]; break; }
            }
            C.grantItems(s, C.pairListToItems(picked.reward_items || []), randomItems);
          }
        }
        chestState.opened += openCount;
        const infoAfter = fairyLotteryChestInfo(s);
        api.evaluateTasks(s);
        store.save();
        const out = [{
          name: "SCFairyLotteryChestOpenResp",
          obj: { OpenCount: openCount, FixedItems: fixedItems, RandomItems: randomItems, ChestInfo: infoAfter }
        }];
        if (fixedItems.length || randomItems.length) C.pushItems(s, out);
        return out;
      },

      // ---------------- 天赋 ----------------
      CSFairyTalentUpgradeReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && (body.FairyId || body.CfgId));
        if (f) {
          ensureFairyExt(f);
          const nodeId = num(body && body.NodeId);
          const treeType = num(body && body.TreeType) || 1;
          const groupId = nodeId > 0 ? nodeId : num(body && body.SkillId);
          const rows = groupId > 0 ? talentGroups().filter(function (r) {
            return num(r.group) === groupId || num(r.id) === groupId;
          }) : [];
          if (groupId > 0 && rows.length) {
            const cur = f.talentNodes[String(groupId)];
            const curLv = typeof cur === "object" && cur ? num(cur.lv) : num(cur);
            const maxLv = rows.reduce(function (m, r) { return Math.max(m, num(r.level, 1)); }, 1);
            const nextRow = rows.find(function (r) { return num(r.level) === curLv + 1; }) || null;
            if (curLv < maxLv && nextRow && num(f.talentLeftTokens) > 0) {
              let prereqOk = true;
              (Array.isArray(nextRow.unlock_talent) ? nextRow.unlock_talent : []).forEach(function (rawId) {
                const pre = talentGroups().find(function (r) { return num(r.id) === num(rawId); });
                if (!pre) return;
                if (num(pre.group) === groupId) {
                  if (curLv < num(pre.level, 0)) prereqOk = false;
                } else {
                  const raw = f.talentNodes[String(num(pre.group))];
                  const preLv = typeof raw === "object" && raw ? num(raw.lv) : num(raw);
                  if (preLv < num(pre.level, 0)) prereqOk = false;
                }
              });
              if (prereqOk) {
                f.talentNodes[String(groupId)] = { lv: curLv + 1, skillId: num(body && body.SkillId) || num(nextRow.id) };
                f.talentUsedTokens = num(f.talentUsedTokens) + 1;
                f.talentLeftTokens = Math.max(0, num(f.talentLeftTokens) - 1);
                f.talentTree = treeType;
                store.save();
              }
            }
          }
        }
        const out = [{ name: "SCFairyTalentUpgradeResp", obj: {} }];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyTalentFreeNodeChangeReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        if (f) {
          ensureFairyExt(f);
          const nodeId = num(body && body.NodeId);
          if (nodeId > 0 && f.talentNodes[String(nodeId)]) {
            const cur = f.talentNodes[String(nodeId)];
            const lv = typeof cur === "object" && cur ? num(cur.lv, 1) : num(cur, 1);
            f.talentNodes[String(nodeId)] = { lv: lv, skillId: num(body && body.ToSkillId) };
            store.save();
          }
        }
        const out = [{ name: "SCFairyTalentFreeNodeChangeResp", obj: {} }];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyTalentItemUseReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        const itemId = num(body && body.ItemId);
        const cnt = Math.max(1, num(body && body.ItemCnt, 1));
        let added = 0;
        if (f && itemId > 0) {
          ensureFairyExt(f);
          if (C.hasItem(s, itemId, cnt)) {
            C.consumeItem(s, itemId, cnt);
            added = cnt * Math.max(1, C.itemParam(itemId, 0) || 1);
            f.talentLeftTokens = num(f.talentLeftTokens) + added;
            store.save();
          }
        }
        return [
          { name: "SCFairyTalentItemUseResp", obj: {} },
          { name: "SCFairyQuery", obj: { Fairies: (s.fairies || []).map(function (x) { return fairyPbObj(s, x); }) } },
          api.itemListPush(s)
        ];
      },

      CSFairyTalentNodeResetReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        if (f) {
          ensureFairyExt(f);
          const ids = Array.isArray(body && body.ResetNodes) && body.ResetNodes.length
            ? body.ResetNodes.map(num)
            : [num(body && body.NodeId)].filter(function (n) { return n > 0; });
          const targets = ids.length ? ids : Object.keys(f.talentNodes).map(num);
          const validTargets = targets.filter(function (id) { return !!f.talentNodes[String(id)]; });
          const constRows = C.table("constant_tbconstant");
          const constRow = Array.isArray(constRows) ? (constRows[0] || {}) : (constRows || {});
          const resetItem = num(constRow.fairy_talent_reset_item, 0)
            || num(constRow.fairy_talent_reset_item_id, 0)
            || num(constRow.theurgy_reset_itemid, 0)
            || 128;
          const needCnt = Math.max(1, num(body && body.ItemCnt, 0));
          if (validTargets.length && C.hasItem(s, resetItem, needCnt)) {
            C.consumeItem(s, resetItem, needCnt);
            let refund = 0;
            validTargets.forEach(function (id) {
              const cur = f.talentNodes[String(id)];
              if (!cur) return;
              refund += typeof cur === "object" && cur ? num(cur.lv, 1) : num(cur, 1);
              delete f.talentNodes[String(id)];
            });
            f.talentLeftTokens = num(f.talentLeftTokens) + refund;
            f.talentUsedTokens = Math.max(0, num(f.talentUsedTokens) - refund);
            store.save();
          }
        }
        const out = [{ name: "SCFairyTalentNodeResetResp", obj: {} }];
        fairyQueryPush(s, out);
        C.pushItems(s, out);
        return out;
      },

      CSGMAddTalentTokensReq: function (ctx, body) {
        const s = store.get();
        const tokens = Math.max(0, num(body && body.Tokens, 10));
        (s.fairies || []).forEach(function (f) {
          ensureFairyExt(f);
          f.talentLeftTokens = num(f.talentLeftTokens) + tokens;
        });
        store.save();
        const out = [{ name: "SCFairyTalentItemUseResp", obj: {} }];
        fairyQueryPush(s, out);
        return out;
      },

      // ---------------- 武器 ----------------
      CSFairyWeaponQuery: function (ctx, body) {
        const s = store.get();
        const list = [];
        (s.fairies || []).forEach(function (f) {
          ensureFairyExt(f);
          const w = weaponObj(s, f);
          if (w) list.push(w);
        });
        return [{ name: "SCFairyWeaponQuery", obj: { FairyWeapons: list } }];
      },

      CSInitFairyWeapon: function (ctx, body) {
        const s = store.get();
        const raw = num(body && body.CfgId);
        let row = weaponRowByCfg(raw);
        let f = null;
        if (row) f = findFairy(s, row.fairy_id);
        if (!f) {
          // 也兼容直接传仙友 CfgId 的情况。
          f = findFairy(s, raw);
          if (f) row = weaponRowByFairy(f.cfgId);
        }
        if (!f && row) {
          f = findFairy(s, row.fairy_id);
        }
        if (f) {
          ensureFairyExt(f);
          if (row) {
            f.weaponCfgId = num(row.id);
            if (!(num(f.weaponEnhLevel) > 0)) f.weaponEnhLevel = 1;
          } else if (raw > 0) {
            f.weaponCfgId = raw;
            f.weaponEnhLevel = 1;
          }
          store.save();
        }
        const list = [];
        (s.fairies || []).forEach(function (x) { ensureFairyExt(x); const w = weaponObj(s, x); if (w) list.push(w); });
        const out = [{ name: "SCInitFairyWeapon", obj: {} }, { name: "SCFairyWeaponQuery", obj: { FairyWeapons: list } }];
        fairyQueryPush(s, out);
        return out;
      },

      CSEnhFairyWeapon: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const row = weaponRowByCfg(cfgId) || null;
        const f = (s.fairies || []).find(function (x) {
          ensureFairyExt(x);
          return num(x.weaponCfgId) === cfgId || (row && num(row.fairy_id) === num(x.cfgId) && num(x.weaponCfgId) === num(row.id));
        });
        if (f) {
          ensureFairyExt(f);
          const group = row ? num(row.enhanceGroup) : 0;
          const rows = group ? weaponEnhRows(group) : [];
          const cur = num(f.weaponEnhLevel, 1);
          const next = rows.find(function (r) { return num(r.level) === cur + 1; })
            || rows.find(function (r) { return num(r.level) > cur; });
          if (next) {
            const costs = C.pairListToItems(next.cost || []);
            if (costs.length && costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
              costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
              f.weaponEnhLevel = num(next.level, cur + 1);
              if (Array.isArray(next.weapon_skill1) && next.weapon_skill1.length) f.weaponSkill["1"] = num(next.weapon_skill1[1], num(next.weapon_skill1[0]));
              store.save();
            }
          } else if (num(f.weaponEnhLevel) <= 0) {
            f.weaponEnhLevel = 1;
            store.save();
          }
        }
        const list = [];
        (s.fairies || []).forEach(function (x) { ensureFairyExt(x); const w = weaponObj(s, x); if (w) list.push(w); });
        const out = [
          { name: "SCEnhFairyWeapon", obj: {} },
          { name: "SCFairyWeaponQuery", obj: { FairyWeapons: list } },
          api.itemListPush(s)
        ];
        fairyQueryPush(s, out);
        return out;
      },

      // ---------------- 技能 ----------------
      CSFairySkillUp: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const f = findFairy(s, cfgId);
        const skillType = num(body && body.SkillType, 1) || 1;
        let up = false;
        if (f) {
          ensureFairyExt(f);
          const cfg = fairyCfg(f.cfgId) || {};
          const group = num(cfg.skill_group);
          const rows = C.table("character_tbfairyskill").filter(function (r) {
            return num(r.group_id) === group && num(r.skill_loc) === skillType;
          }).sort(function (a, b) { return num(a.level) - num(b.level); });
          const curLv = Math.max(1, num(f.skillLv[String(skillType)], 1));
          const next = rows.find(function (r) { return num(r.level) === curLv + 1; });
          if (next) {
            const costs = C.pairListToItems(next.cost || []);
            if (costs.length && costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
              costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
              f.skillLv[String(skillType)] = num(next.level, curLv + 1);
              up = true;
              api.evaluateTasks(s);
              store.save();
            }
          }
        }
        const out = [
          { name: "SCFairySkillUp", obj: {} },
          { name: "SCFairyQuery", obj: { Fairies: (s.fairies || []).map(function (x) { return fairyPbObj(s, x); }) } },
          api.itemListPush(s)
        ];
        return out;
      },

      // ---------------- 境界 / 渡劫培养 ----------------
      CSFairyRealmUpgradeReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        let ok = false;
        let failBonus = 0;
        let loss = 0;
        if (f) {
          ensureFairyExt(f);
          const cur = realmRow(f.realm) || realmRow(1) || { id: 1, next_id: 5, exp: 100, dujie: 0 };
          const next = realmRow(cur.next_id);
          const need = Math.max(0, num(cur.exp, 0));
          if (next && num(f.realmExp) >= need) {
            if (need > 0) f.realmExp = num(f.realmExp) - need;
            f.realm = num(next.id);
            f.tuPoPillCnt = 0;
            f.pillBonusRate = 0;
            f.failBonusRate = 0;
            f.failCnt = 0;
            ok = true;
            api.evaluateTasks(s);
            store.save();
          }
        }
        const out = [{
          name: "SCFairyRealmUpgradeResp",
          obj: { FairyId: num(body && body.FairyId), IsSuccess: ok, FailBonusRate: failBonus, ExpLoss: loss }
        }];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyRealmTuPoFeedReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        const pills = Array.isArray(body && body.Pills) ? body.Pills : [];
        let rateRise = 0;
        let pillCnt = 0;
        if (f) {
          ensureFairyExt(f);
          pills.forEach(function (p) {
            const id = num(p && p.ItemId);
            const cnt = Math.max(0, num(p && p.Count));
            if (!(id > 0) || !(cnt > 0)) return;
            if (!C.hasItem(s, id, cnt)) return;
            C.consumeItem(s, id, cnt);
            const val = Math.max(1, C.itemParam(id, 0) || 100);
            rateRise += val * cnt;
            pillCnt += cnt;
          });
          f.pillBonusRate = Math.min(10000, num(f.pillBonusRate) + rateRise);
          f.tuPoPillCnt = num(f.tuPoPillCnt) + pillCnt;
          if (pillCnt) store.save();
        }
        const out = [
          { name: "SCFairyRealmTuPoFeedResp", obj: { FairyId: num(body && body.FairyId), RateRise: rateRise, PillCnt: pillCnt } },
          api.itemListPush(s)
        ];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyRealmXiuWeiFeedReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        const pills = Array.isArray(body && body.Pills) ? body.Pills : [];
        let expRise = 0;
        if (f) {
          ensureFairyExt(f);
          pills.forEach(function (p) {
            const id = num(p && p.ItemId);
            const cnt = Math.max(0, num(p && p.Count));
            if (!(id > 0) || !(cnt > 0)) return;
            if (!C.hasItem(s, id, cnt)) return;
            C.consumeItem(s, id, cnt);
            const val = Math.max(1, C.itemParam(id, 0) || 100);
            expRise += val * cnt;
          });
          f.realmExp = num(f.realmExp) + expRise;
          if (expRise) store.save();
        }
        const out = [
          { name: "SCFairyRealmXiuWeiFeedResp", obj: { FairyId: num(body && body.FairyId), ExpRise: expRise } },
          api.itemListPush(s)
        ];
        fairyQueryPush(s, out);
        return out;
      },

      // ---------------- 荣誉 ----------------
      CSFairyHonorLvlUpgradeReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        if (f) {
          ensureFairyExt(f);
          const cfg = fairyCfg(f.cfgId) || {};
          const group = num(cfg.honor_group);
          const rows = C.table("character_tbfairyhonor").filter(function (r) { return num(r.group_id) === group; })
            .sort(function (a, b) { return num(a.level) - num(b.level); });
          const cur = num(f.honorLvl);
          const next = rows.find(function (r) { return num(r.level) === cur + 1; });
          if (next) {
            const needCount = Math.max(1, num(next.num, 10));
            // 校验并消耗荣誉道具，材料不足时拒绝升级。
            const candidateItems = [1901, 2301, 80005];
            let paid = false;
            for (let i = 0; i < candidateItems.length; i++) {
              if (C.hasItem(s, candidateItems[i], needCount)) {
                C.consumeItem(s, candidateItems[i], needCount);
                paid = true;
                break;
              }
            }
            if (paid) {
              f.honorLvl = num(next.level, cur + 1);
              api.evaluateTasks(s);
              store.save();
            }
          }
        }
        const out = [
          {
            name: "SCFairyHonorLvlUpgradeResp",
            obj: { RoleId: s.player.roleId, Fairy: f ? fairyPbObj(s, f) : {} }
          },
          api.itemListPush(s)
        ];
        return out;
      },

      // ---------------- 阵营 ----------------
      CSFairyChangeCampReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        if (f) {
          ensureFairyExt(f);
          const camp = num(body && body.Camp);
          const campRows = C.table("show_tbshowcamp").filter(function (r) { return num(r.fairy) === num(f.cfgId); });
          const cfg = fairyCfg(f.cfgId) || {};
          const needUnlock = campRows.some(function (r) { return num(r.camp) === camp; });
          const unlocked = !!(s.fairyUnlockedCamps && s.fairyUnlockedCamps[String(camp)]);
          const allowed = needUnlock ? unlocked : (camp === num(cfg.camp) || (num(cfg.isMajor) > 0 && camp >= 1 && camp <= 3));
          if (allowed) {
            f.camp = camp;
            if (!s.fairyUnlockedCamps || typeof s.fairyUnlockedCamps !== "object") s.fairyUnlockedCamps = {};
            s.fairyUnlockedCamps[String(camp)] = true;
            const sid = num(body && body.SkinId);
            if (sid > 0 && f.skinIds.indexOf(sid) >= 0) f.currentSkinId = sid;
            store.save();
          }
        }
        const out = [{ name: "SCFairyChangeCampResp", obj: {} }];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyActiveCampReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        if (f) {
          ensureFairyExt(f);
          const camp = num(body && body.Camp);
          const campRow = C.table("show_tbshowcamp").find(function (r) {
            return num(r.fairy) === num(f.cfgId) && num(r.camp) === camp;
          }) || null;
          const cfg = fairyCfg(f.cfgId) || {};
          let canUnlock = false;
          if (campRow) {
            const unlockItem = num(campRow.unlock_item);
            if (!(unlockItem > 0)) canUnlock = true;
            else if (C.hasItem(s, unlockItem, 1) && C.consumeItem(s, unlockItem, 1)) canUnlock = true;
          } else if (num(cfg.isMajor) > 0 && camp >= 1 && camp <= 3) {
            canUnlock = true;
          }
          if (canUnlock) {
            f.camp = camp;
            if (!s.fairyUnlockedCamps || typeof s.fairyUnlockedCamps !== "object") s.fairyUnlockedCamps = {};
            s.fairyUnlockedCamps[String(camp)] = true;
            store.save();
          }
        }
        const out = [
          { name: "SCFairyActiveCampResp", obj: { FairyUnlockedCamps: s.fairyUnlockedCamps || {} } },
          api.itemListPush(s)
        ];
        fairyQueryPush(s, out);
        return out;
      },

      // ---------------- 梦游 ----------------
      CSFairySleepwalkGroupReq: function (ctx, body) {
        const s = store.get();
        const sw = sleepwalkState(s);
        const rows = sleepwalkPoolRows();
        const groupIds = [];
        rows.forEach(function (r) {
          const g = num(r.id);
          if (g > 0 && groupIds.length < 5) groupIds.push(g);
        });
        const groups = (groupIds.length ? groupIds : [1]).map(function (gid, idx) {
          const row = rows.find(function (r) { return num(r.id) === gid; }) || {};
          return {
            LotteryGroupId: gid,
            SpiritValue: num(sw.spiritValue),
            DragonLotteryThreshold: num(row.count, 10) * 10,
            NextFreeSleepwalkTime: 0,
            SleepwalkInfo: sleepwalkInfoObj(sw)
          };
        });
        return [{ name: "SCFairySleepwalkGroupResp", obj: { SleepwalkGroup: groups } }];
      },

      CSFairySleepwalkReq: function (ctx, body) {
        const s = store.get();
        const sw = sleepwalkState(s);
        const groupId = num(body && body.LotteryGroupId) || 1;
        const cnt = Math.max(1, Math.min(10, num(body && body.SleepwalkCnt, 1)));
        const day = C.dayKey();
        if (sw.freeDay !== day) { sw.freeDay = day; sw.freeUsed = 0; }
        const wantsFree = !!(body && body.isFreeSleepwalk);
        const freeLimit = 1;
        // 免费次数由服务端每日计数判定，且仅允许单抽，不盲信客户端 isFreeSleepwalk。
        const isFree = wantsFree && cnt === 1 && num(sw.freeUsed) < freeLimit;
        if (!isFree) {
          if (C.hasItem(s, 70, cnt)) {
            C.consumeItem(s, 70, cnt);
          } else if (C.hasItem(s, 2, 50 * cnt)) {
            C.consumeItem(s, 2, 50 * cnt);
          } else {
            return [
              {
                name: "SCFairySleepwalkResp",
                obj: {
                  SleepwalkCnt: 0,
                  SleepwalkInfo: { LotteryId: groupId, RewardStartTime: 0, RewardEndTime: 0 },
                  AddSpiritValue: 0,
                  RewardIds: [],
                  NextFreeSleepwalkTime: 0
                }
              },
              { name: "SCFairySleepwalkGroupResp", obj: { SleepwalkGroup: [] } },
              api.itemListPush(s)
            ];
          }
        }
        const rewardIds = [];
        const items = [];
        const pool = sleepwalkRewardRows(groupId);
        for (let i = 0; i < cnt; i++) {
          if (!pool.length) break;
          const row = pool[Math.floor(Math.random() * pool.length)];
          const rewards = C.pairListToItems(row.reward_items);
          rewards.forEach(function (it) {
            C.grantItems(s, [it], items);
            rewardIds.push(it.ItemId);
          });
          if (num(row.id) > 0) rewardIds.push(num(row.id));
        }
        const addSpirit = cnt * Math.max(1, num(sleepwalkPoolRows()[0] && sleepwalkPoolRows()[0].exp, 5));
        sw.spiritValue = num(sw.spiritValue) + addSpirit;
        const nowMs = Date.now();
        sw.lotteries[String(groupId)] = { lotteryId: groupId, startTime: nowMs, endTime: nowMs + 24 * 3600 * 1000 };
        sw.lastFreeAt = nowMs;
        if (isFree) sw.freeUsed = num(sw.freeUsed) + 1;
        api.evaluateTasks(s);
        store.save();
        return [
          {
            name: "SCFairySleepwalkResp",
            obj: {
              SleepwalkCnt: cnt,
              SleepwalkInfo: { LotteryId: groupId, RewardStartTime: nowMs, RewardEndTime: nowMs + 24 * 3600 * 1000 },
              AddSpiritValue: addSpirit,
              RewardIds: rewardIds,
              NextFreeSleepwalkTime: 0
            }
          },
          { name: "SCFairySleepwalkGroupResp", obj: { SleepwalkGroup: [] } },
          api.itemListPush(s)
        ];
      },

      CSFairyDragonSleepwalkReq: function (ctx, body) {
        const s = store.get();
        const sw = sleepwalkState(s);
        const groupId = num(body && body.LotteryGroupId) || 1;
        const lotteryId = num(body && body.LotteryId) || 1;
        const pay70 = C.hasItem(s, 70, 1);
        const pay2 = !pay70 && C.hasItem(s, 2, 100);
        if (!pay70 && !pay2) {
          return [
            { name: "SCFairyDragonSleepwalkResp", obj: { LotteryGroupId: groupId, LotteryId: lotteryId, SpiritValue: num(sw.spiritValue), Items: [] } },
            api.itemListPush(s)
          ];
        }
        if (pay70) C.consumeItem(s, 70, 1);
        else C.consumeItem(s, 2, 100);
        const items = [];
        const pool = sleepwalkRewardRows(groupId);
        const row = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
        if (row) C.grantItems(s, C.pairListToItems(row.reward_items), items);
        const spirit = Math.max(1, num(sleepwalkPoolRows()[0] && sleepwalkPoolRows()[0].exp, 10));
        sw.spiritValue = num(sw.spiritValue) + spirit;
        store.save();
        return [
          { name: "SCFairyDragonSleepwalkResp", obj: { LotteryGroupId: groupId, LotteryId: lotteryId, SpiritValue: num(sw.spiritValue), Items: items } },
          api.itemListPush(s)
        ];
      },

      // ---------------- 仙友重置 ----------------
      CSResetFairyReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        const rewards = [];
        if (f) {
          ensureFairyExt(f);
          const refund = Math.max(0, num(f.level, 1) - 1) * 50;
          if (refund > 0) C.grantItems(s, [{ ItemId: 80001, ItemNum: refund }], rewards);
          f.level = 1;
          f.star = 0;
          f.starStage = 0;
          f.honorLvl = 0;
          f.realm = 1;
          f.realmExp = 0;
          f.talentNodes = {};
          f.talentUsedTokens = 0;
          f.talentLeftTokens = 0;
          f.weaponEnhLevel = f.weaponCfgId ? 1 : 0;
          f.skillLv = {};
          store.save();
        }
        const out = [
          { name: "SCFariyResetRewardsNtf", obj: { RewardItems: rewards } },
          { name: "SCFairyQuery", obj: { Fairies: (s.fairies || []).map(function (x) { return fairyPbObj(s, x); }) } },
          api.itemListPush(s)
        ];
        return out;
      }
    },
    responseNames: {
      CSResetFairyReq: "SCFariyResetRewardsNtf",
      CSGMAddTalentTokensReq: "SCFairyTalentItemUseResp"
    }
  };
};
