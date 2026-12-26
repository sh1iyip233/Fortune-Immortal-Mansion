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

  return {
    fairyPbObj: fairyPbObj,
    handlers: {

      CSFairyInit: function (ctx, body) {
        const s = store.get();
        const cfgId = num(body && body.CfgId);
        const cfg = fairyCfg(cfgId);
        if (cfg && !findFairy(s, cfgId)) {
          s.fairies.push({ cfgId: cfgId, level: 1, star: num(cfg.init_star), starStage: 0 });
          ensureFairyExt(s.fairies[s.fairies.length - 1]);
          store.save();
        }
        const out = [{ name: "SCFairyInit", obj: {} }];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyActiveSkin: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.CfgId);
        if (f) {
          ensureFairyExt(f);
          const sid = num(body && body.SkinId);
          if (sid > 0 && f.skinIds.indexOf(sid) < 0) f.skinIds.push(sid);
          store.save();
        }
        const out = [{ name: "SCFairyActiveSkin", obj: {} }];
        fairyQueryPush(s, out);
        return out;
      },

      CSFairyUseSkin: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.CfgId);
        if (f) {
          ensureFairyExt(f);
          const sid = num(body && body.SkinId);
          if (sid > 0 && f.skinIds.indexOf(sid) < 0) f.skinIds.push(sid);
          f.currentSkinId = sid;
          store.save();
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

      CSFairyGearCraftSpeedUpReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCFairyGearCraftSpeedUpResp", obj: {} }];
      },

      CSFairyGearCraftGetReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCFairyGearCraftGetResp", obj: {} }];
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
        const cnt = Math.max(1, Math.min(10, num(body && body.Cnt, 1)));
        if (C.hasItem(s, 70, cnt)) C.consumeItem(s, 70, cnt);
        else if (C.hasItem(s, 2, 100 * cnt)) C.consumeItem(s, 2, 100 * cnt);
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
        api.evaluateTasks(s);
        store.save();
        const out = [
          { name: "SCFairyLotteryResp", obj: { RoleId: s.player.roleId, RewardIds: rewardIds } },
          { name: "SCFairyQuery", obj: { Fairies: (s.fairies || []).map(function (x) { return fairyPbObj(s, x); }) } },
          api.itemListPush(s)
        ];
        return out;
      },

      CSFairyLotteryChestOpenReq: function (ctx, body) {
        const s = store.get();
        return [{ name: "SCFairyLotteryChestOpenResp", obj: {} }];
      },

      // ---------------- 天赋 ----------------
      CSFairyTalentUpgradeReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && (body.FairyId || body.CfgId));
        if (f) {
          ensureFairyExt(f);
          const nodeId = num(body && body.NodeId);
          const treeType = num(body && body.TreeType) || 1;
          // 节点未配置时也允许记录，便于后续客户端 UI 正常回显。
          const groupId = nodeId > 0 ? nodeId : num(body && body.SkillId);
          if (groupId > 0) {
            const cur = f.talentNodes[String(groupId)];
            const curLv = typeof cur === "object" && cur ? num(cur.lv) : num(cur);
            const maxLv = maxTalentLevelFor(groupId);
            if (curLv < maxLv) {
              if (num(f.talentLeftTokens) <= 0) f.talentLeftTokens = 1;
              f.talentNodes[String(groupId)] = { lv: curLv + 1, skillId: num(body && body.SkillId) };
              f.talentUsedTokens = num(f.talentUsedTokens) + 1;
              f.talentLeftTokens = Math.max(0, num(f.talentLeftTokens) - 1);
              f.talentTree = treeType;
              store.save();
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
          let refund = 0;
          (ids.length ? ids : Object.keys(f.talentNodes).map(num)).forEach(function (id) {
            const cur = f.talentNodes[String(id)];
            if (!cur) return;
            refund += typeof cur === "object" && cur ? num(cur.lv, 1) : num(cur, 1);
            delete f.talentNodes[String(id)];
          });
          if (body && num(body.ItemCnt) > 0) {
            // 重置道具由客户端传入数量，有则扣除。
            const resetItem = 0;
            if (resetItem > 0 && C.hasItem(s, resetItem, num(body.ItemCnt))) C.consumeItem(s, resetItem, num(body.ItemCnt));
          }
          f.talentLeftTokens = num(f.talentLeftTokens) + refund;
          f.talentUsedTokens = Math.max(0, num(f.talentUsedTokens) - refund);
          store.save();
        }
        const out = [{ name: "SCFairyTalentNodeResetResp", obj: {} }];
        fairyQueryPush(s, out);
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
            const costs = C.pairListToItems(next.cost);
            if (costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
              costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
            }
            f.weaponEnhLevel = num(next.level, cur + 1);
            if (Array.isArray(next.weapon_skill1) && next.weapon_skill1.length) f.weaponSkill["1"] = num(next.weapon_skill1[1], num(next.weapon_skill1[0]));
            store.save();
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
            const costs = C.pairListToItems(next.cost);
            if (costs.every(function (it) { return C.hasItem(s, it.ItemId, it.ItemNum); })) {
              costs.forEach(function (it) { C.consumeItem(s, it.ItemId, it.ItemNum); });
            }
            f.skillLv[String(skillType)] = num(next.level, curLv + 1);
            up = true;
            api.evaluateTasks(s);
            store.save();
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
          if (next) {
            const need = Math.max(0, num(cur.exp, 0));
            const canFree = num(cur.dujie, 0) === 0;
            if (canFree || num(f.realmExp) >= need || num(f.pillBonusRate) > 0) {
              if (num(f.realmExp) >= need) f.realmExp = num(f.realmExp) - need;
              else if (need > 0) loss = Math.min(num(f.realmExp), need);
              f.realm = num(next.id);
              f.tuPoPillCnt = 0;
              f.pillBonusRate = 0;
              f.failBonusRate = 0;
              f.failCnt = 0;
              ok = true;
            } else {
              f.failCnt = num(f.failCnt) + 1;
              failBonus = Math.min(10000, num(f.failBonusRate) + num(cur.lose_add_rate, 1000));
              f.failBonusRate = failBonus;
              loss = Math.floor(num(f.realmExp) * Math.max(0, num(cur.fail_lose, 0)) / 10000);
              f.realmExp = Math.max(0, num(f.realmExp) - loss);
            }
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
            const consumed = C.hasItem(s, id, cnt) ? (C.consumeItem(s, id, cnt), cnt) : cnt;
            const val = Math.max(1, C.itemParam(id, 0) || 100);
            expRise += val * consumed;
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
            // 荣誉升级优先消耗荣誉道具，没有时仍允许提升一次。
            const candidateItems = [1901, 2301, 80005];
            for (let i = 0; i < candidateItems.length; i++) {
              if (C.hasItem(s, candidateItems[i], needCount)) {
                C.consumeItem(s, candidateItems[i], needCount);
                break;
              }
            }
            f.honorLvl = num(next.level, cur + 1);
            api.evaluateTasks(s);
            store.save();
          }
        }
        const out = [{
          name: "SCFairyHonorLvlUpgradeResp",
          obj: { RoleId: s.player.roleId, Fairy: f ? fairyPbObj(s, f) : {} }
        }];
        return out;
      },

      // ---------------- 阵营 ----------------
      CSFairyChangeCampReq: function (ctx, body) {
        const s = store.get();
        const f = findFairy(s, body && body.FairyId);
        if (f) {
          ensureFairyExt(f);
          const camp = num(body && body.Camp);
          f.camp = camp;
          if (!s.fairyUnlockedCamps || typeof s.fairyUnlockedCamps !== "object") s.fairyUnlockedCamps = {};
          s.fairyUnlockedCamps[String(camp)] = true;
          if (num(body && body.SkinId) > 0) f.currentSkinId = num(body.SkinId);
          store.save();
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
          f.camp = camp;
          if (!s.fairyUnlockedCamps || typeof s.fairyUnlockedCamps !== "object") s.fairyUnlockedCamps = {};
          s.fairyUnlockedCamps[String(camp)] = true;
          store.save();
        }
        const out = [{
          name: "SCFairyActiveCampResp",
          obj: { FairyUnlockedCamps: s.fairyUnlockedCamps || {} }
        }];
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
        // 免费次数不计消耗；非免费优先扣太虚引仙令/灵玉。
        const isFree = !!(body && body.isFreeSleepwalk);
        if (!isFree) {
          if (C.hasItem(s, 70, cnt)) C.consumeItem(s, 70, cnt);
          else if (C.hasItem(s, 2, 50 * cnt)) C.consumeItem(s, 2, 50 * cnt);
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
        if (!items.length) {
          C.grantItems(s, [{ ItemId: 2, ItemNum: 100 * cnt }], items);
          rewardIds.push(2);
        }
        const addSpirit = cnt * Math.max(1, num(sleepwalkPoolRows()[0] && sleepwalkPoolRows()[0].exp, 5));
        sw.spiritValue = num(sw.spiritValue) + addSpirit;
        const nowMs = Date.now();
        sw.lotteries[String(groupId)] = { lotteryId: groupId, startTime: nowMs, endTime: nowMs + 24 * 3600 * 1000 };
        sw.lastFreeAt = nowMs;
        sw.freeUsed = num(sw.freeUsed) + (isFree ? 1 : 0);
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
        if (C.hasItem(s, 70, 1)) C.consumeItem(s, 70, 1);
        else if (C.hasItem(s, 2, 100)) C.consumeItem(s, 2, 100);
        const items = [];
        const pool = sleepwalkRewardRows(groupId);
        const row = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
        if (row) C.grantItems(s, C.pairListToItems(row.reward_items), items);
        if (!items.length) C.grantItems(s, [{ ItemId: 2, ItemNum: 200 }], items);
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
