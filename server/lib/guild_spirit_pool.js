"use strict";
/*
 * 仙门灵池 / 赐福 / 莲花（GuildGift / SpiritPool）协议补齐。
 *
 * 覆盖：
 *   CSSpiritPoolInfoReq / CSSpiritPoolInfoNewReq
 *   CSSpiritPoolGetExpReq / CSSpiritPoolGetExpNewReq
 *   CSSpiritPoolAnonymousReq / CSSpiritPoolAnonymousNewReq
 *   CSSpiritPoolGetBlessingReq / CSSpiritPoolGetBlessingNewReq
 *   CSSpiritPoolGetPayRecordReq
 *   CSSendBlessReq
 *   CSBlessingTakeNewReq / CSBlessingTakeBatchNewReq
 *   CSBlessingToLotusReq / CSBlessingToLotusBatchReq
 *   CSGetLotusReq / CSGetBlessRecordsReq
 *
 * 状态存放在共享仙门对象 g.spiritPool（exp 使用既有 g.spiritPoolExp），
 * 与 guild_lingchi_* / alliancegift_* / reward_tbnewreward 配置表对应。
 */

const MAX_RECORDS = 100;

function createSpiritPool(api, C) {
  function spiritState(s) {
    const g = api.guildState(s);
    if (!g) return { g: null, st: null };
    if (!Number.isFinite(Number(g.spiritPoolExp))) g.spiritPoolExp = 0;
    if (!g.spiritPool || typeof g.spiritPool !== "object") g.spiritPool = {};
    const st = g.spiritPool;
    if (!Array.isArray(st.blessings)) st.blessings = [];
    if (!Array.isArray(st.records)) st.records = [];
    if (!Number.isFinite(Number(st.nextUid)) || Number(st.nextUid) <= 0) st.nextUid = 1;
    if (typeof st.anonymous !== "boolean") st.anonymous = false;
    if (!st.lotus || typeof st.lotus !== "object") st.lotus = {};
    st.blessings = st.blessings.filter(function (b) { return b && Number(b.UniqueId) > 0; }).map(function (b) {
      return {
        RoleId: Number(b.RoleId) || 0,
        UniqueId: Number(b.UniqueId) || 0,
        CfgId: Number(b.CfgId) || 0,
        Name: String(b.Name || ""),
        Content: Array.isArray(b.Content) ? b.Content.map(String) : [],
        SingleRewardId: Number(b.SingleRewardId) || 0,
        SingleRewardNum: Number(b.SingleRewardNum) || 0,
        CreateTimeMs: Number(b.CreateTimeMs) || 0,
        TakeTimeMs: Number(b.TakeTimeMs) || 0
      };
    });
    st.records = st.records.filter(function (b) { return b && Number(b.UniqueId) > 0; }).map(function (b) {
      return {
        RoleId: Number(b.RoleId) || 0,
        UniqueId: Number(b.UniqueId) || 0,
        CfgId: Number(b.CfgId) || 0,
        Name: String(b.Name || ""),
        Content: Array.isArray(b.Content) ? b.Content.map(String) : [],
        SingleRewardId: Number(b.SingleRewardId) || 0,
        SingleRewardNum: Number(b.SingleRewardNum) || 0,
        CreateTimeMs: Number(b.CreateTimeMs) || 0,
        TakeTimeMs: Number(b.TakeTimeMs) || 0
      };
    });
    return { g: g, st: st };
  }

  function giftConfig(cfgId) {
    return C.raw("alliancegift_tballiancegiftconfig").find(function (r) {
      return Number(r.id) === Number(cfgId);
    }) || null;
  }

  function chestRow(cfgId) {
    return C.raw("guild_lingchi_chest_tbguildlingchichest").find(function (r) {
      return Number(r.id) === Number(cfgId);
    }) || null;
  }

  function dropLevels() {
    return C.raw("alliancegift_tballiancegiftdroplv").slice().sort(function (a, b) {
      return Number(a.lv) - Number(b.lv);
    });
  }

  function poolLevel(exp) {
    const rows = dropLevels();
    if (!rows.length) return 1;
    let acc = 0;
    for (let i = 0; i < rows.length; i++) {
      const e = Number(rows[i].exp) || 0;
      if (acc + e >= exp) return Number(rows[i].lv) || 1;
      acc += e;
    }
    return Number(rows[rows.length - 1].lv) || 1;
  }

  function dropRowFor(cfgId, lv) {
    const rows = C.raw("alliancegift_tballiancegiftdrop").filter(function (r) {
      return Number(r.gift_id) === Number(cfgId);
    });
    return rows.find(function (r) { return Number(r.lv) === Number(lv); }) ||
      rows.find(function (r) { return Number(r.lv) === 1; }) || rows[0] || null;
  }

  function rewardRowById(rewardId) {
    return C.raw("reward_tbnewreward").find(function (r) {
      return Number(r.id) === Number(rewardId);
    }) || null;
  }

  function pickDropReward(drop) {
    if (!drop) return null;
    const row = rewardRowById(drop.drop_reward_id);
    if (!row) return null;
    const pairs = Array.isArray(row.item_id) ? row.item_id : [];
    const weights = Array.isArray(row.weight) ? row.weight : [];
    const count = Math.floor(pairs.length / 2);
    if (count <= 0) return null;
    const idx = C.weightedIndex(weights, count);
    if (idx < 0) return null;
    const itemId = Number(pairs[idx * 2]) || 0;
    const itemNum = Number(pairs[idx * 2 + 1]) || 0;
    if (itemId <= 0 || itemNum <= 0) return null;
    return { ItemId: itemId, ItemNum: itemNum };
  }

  function blessingObj(b) {
    return {
      RoleId: Number(b.RoleId) || 0,
      UniqueId: Number(b.UniqueId) || 0,
      CfgId: Number(b.CfgId) || 0,
      Name: String(b.Name || ""),
      Content: Array.isArray(b.Content) ? b.Content.slice() : [],
      SingleRewardId: Number(b.SingleRewardId) || 0,
      SingleRewardNum: Number(b.SingleRewardNum) || 0,
      CreateTimeMs: Number(b.CreateTimeMs) || 0,
      TakeTimeMs: Number(b.TakeTimeMs) || 0
    };
  }

  function listObj(st) {
    const active = st.blessings.slice().sort(function (a, b) {
      return (Number(a.CreateTimeMs) || 0) - (Number(b.CreateTimeMs) || 0);
    });
    const records = st.records.slice().sort(function (a, b) {
      return (Number(b.TakeTimeMs) || Number(b.CreateTimeMs) || 0) - (Number(a.TakeTimeMs) || Number(a.CreateTimeMs) || 0);
    });
    return {
      BlessingStructList: active.map(blessingObj),
      RecordBlessingStructList: records.map(blessingObj)
    };
  }

  function rewardConfig(exp) {
    let cfg = 0;
    (api.config.guildLingChiLevels ? api.config.guildLingChiLevels() : C.raw("guild_lingchi_level_tbguildlingchilevel"))
      .forEach(function (r) { if (exp >= (Number(r.exp) || 0)) cfg = Number(r.id) || 0; });
    return cfg;
  }

  function infoObj(s, roleId) {
    const rid = Number(roleId) || Number(s.player.roleId) || 0;
    const sp = spiritState(s);
    if (!sp.g) {
      return {
        RoleId: rid, RewardCfg: 0, Exp: 0,
        BlessingStructList: [], Lotus: {}, Anonymous: false, RecordBlessingStructList: []
      };
    }
    const exp = Number(sp.g.spiritPoolExp) || 0;
    const lists = listObj(sp.st);
    return {
      RoleId: rid,
      RewardCfg: rewardConfig(exp),
      Exp: exp,
      BlessingStructList: lists.BlessingStructList,
      Lotus: C.countMapObj(sp.st.lotus),
      Anonymous: !!sp.st.anonymous,
      RecordBlessingStructList: lists.RecordBlessingStructList
    };
  }

  function createBlessing(s, sp, cfgId, roleId) {
    const cfg = giftConfig(cfgId);
    if (!cfg) return null;
    const lv = poolLevel(Number(sp.g.spiritPoolExp) || 0);
    const drop = dropRowFor(cfgId, lv);
    let reward = pickDropReward(drop);
    if (!reward) {
      const chest = chestRow(cfgId);
      const actual = api.config.pairsToItems(chest && chest.actual_item_id ? chest.actual_item_id : []);
      reward = actual[0] ? { ItemId: actual[0].ItemId, ItemNum: actual[0].ItemNum } : { ItemId: 0, ItemNum: 0 };
    }
    const name = String(s.player.name || "道友");
    const desc = String(cfg.desc || cfg.name || "");
    const content = desc ? [desc.replace("%s", name).replace("%s", cfg.name || name)] : [];
    const b = {
      RoleId: Number(roleId) || Number(s.player.roleId) || 0,
      UniqueId: Number(sp.st.nextUid) || 1,
      CfgId: Number(cfgId) || 0,
      Name: name,
      Content: content,
      SingleRewardId: reward.ItemId,
      SingleRewardNum: reward.ItemNum,
      CreateTimeMs: Date.now(),
      TakeTimeMs: 0
    };
    sp.st.nextUid = (Number(sp.st.nextUid) || 1) + 1;
    sp.st.blessings.push(b);
    // 发送赐福同时为仙门灵池增加经验（alliancegift_tballiancegiftconfig.exp）。
    sp.g.spiritPoolExp = (Number(sp.g.spiritPoolExp) || 0) + Math.max(0, Number(cfg.exp) || 0);
    return b;
  }

  function findActive(st, uniqueId) {
    return st.blessings.find(function (b) { return Number(b.UniqueId) === Number(uniqueId); }) || null;
  }

  function takeOne(s, sp, b) {
    if (!b) return null;
    const items = [];
    if (Number(b.SingleRewardId) > 0 && Number(b.SingleRewardNum) > 0) {
      api.addItem(s, b.SingleRewardId, b.SingleRewardNum);
      items.push({ ItemId: b.SingleRewardId, ItemNum: b.SingleRewardNum });
    }
    b.TakeTimeMs = Date.now();
    const idx = sp.st.blessings.indexOf(b);
    if (idx >= 0) sp.st.blessings.splice(idx, 1);
    sp.st.records.push(b);
    if (sp.st.records.length > MAX_RECORDS) sp.st.records = sp.st.records.slice(-MAX_RECORDS);
    return items;
  }

  function takeRewardsMap(items) {
    const map = {};
    (items || []).forEach(function (it) { C.addToCountMap(map, it.ItemId, it.ItemNum); });
    return map;
  }

  function convertBlessingToLotus(s, sp, b) {
    if (!b) return {};
    const chest = chestRow(b.CfgId);
    let pairs = api.config.pairsToItems(chest && chest.actual_item_id ? chest.actual_item_id : []);
    if (!pairs.length && Number(b.SingleRewardId) > 0) {
      pairs = [{ ItemId: Number(b.SingleRewardId), ItemNum: Math.max(1, Number(b.SingleRewardNum) || 1) }];
    }
    const delta = {};
    pairs.forEach(function (it) {
      if (!(it.ItemId > 0) || !(it.ItemNum > 0)) return;
      C.addToCountMap(sp.st.lotus, it.ItemId, it.ItemNum);
      C.addToCountMap(delta, it.ItemId, it.ItemNum);
    });
    b.TakeTimeMs = Date.now();
    const idx = sp.st.blessings.indexOf(b);
    if (idx >= 0) sp.st.blessings.splice(idx, 1);
    sp.st.records.push(b);
    if (sp.st.records.length > MAX_RECORDS) sp.st.records = sp.st.records.slice(-MAX_RECORDS);
    return delta;
  }

  function withRole(s, body) {
    const rid = Number(body && body.RoleId);
    return rid > 0 ? rid : Number(s.player.roleId) || 0;
  }

  const handlers = {
    CSSpiritPoolInfoReq: function (ctx, body) {
      const s = api.store.get();
      return [{ name: "SCSpiritPoolInfoResp", obj: infoObj(s, withRole(s, body)) }];
    },
    CSSpiritPoolInfoNewReq: function (ctx, body) {
      const s = api.store.get();
      return [{ name: "SCSpiritPoolInfoNewResp", obj: infoObj(s, withRole(s, body)) }];
    },
    CSSpiritPoolGetExpReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      return [{
        name: "SCSpiritPoolGetExpResp",
        obj: { RoleId: withRole(s, body), Exp: sp.g ? (Number(sp.g.spiritPoolExp) || 0) : 0 }
      }];
    },
    CSSpiritPoolGetExpNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      return [{
        name: "SCSpiritPoolGetExpNewResp",
        obj: { RoleId: withRole(s, body), Exp: sp.g ? (Number(sp.g.spiritPoolExp) || 0) : 0 }
      }];
    },
    CSSpiritPoolAnonymousReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const anonymous = !!(body && body.Anonymous);
      if (sp.st) {
        sp.st.anonymous = anonymous;
        api.store.save();
      }
      return [{
        name: "SCSpiritPoolAnonymousResp",
        obj: { RoleId: withRole(s, body), Anonymous: sp.st ? sp.st.anonymous : false }
      }];
    },
    CSSpiritPoolAnonymousNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const anonymous = !!(body && body.Anonymous);
      if (sp.st) {
        sp.st.anonymous = anonymous;
        api.store.save();
      }
      return [{
        name: "SCSpiritPoolAnonymousNewResp",
        obj: { RoleId: withRole(s, body), Anonymous: sp.st ? sp.st.anonymous : false }
      }];
    },
    CSSpiritPoolGetBlessingReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const lists = sp.st ? listObj(sp.st) : { BlessingStructList: [], RecordBlessingStructList: [] };
      return [{
        name: "SCSpiritPoolGetBlessingResp",
        obj: { RoleId: withRole(s, body), BlessingStructList: lists.BlessingStructList, RecordBlessingStructList: lists.RecordBlessingStructList }
      }];
    },
    CSSpiritPoolGetBlessingNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const lists = sp.st ? listObj(sp.st) : { BlessingStructList: [], RecordBlessingStructList: [] };
      return [{
        name: "SCSpiritPoolGetBlessingNewResp",
        obj: { RoleId: withRole(s, body), BlessingStructList: lists.BlessingStructList, RecordBlessingStructList: lists.RecordBlessingStructList }
      }];
    },
    CSSpiritPoolGetPayRecordReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const cnt = Math.max(1, Number(body && body.Cnt) || 20);
      let rows = [];
      if (sp.st) {
        rows = sp.st.records.filter(function (b) {
          const cfg = giftConfig(b.CfgId);
          return cfg && Number(cfg.type) === 1;
        }).sort(function (a, b) { return (Number(b.TakeTimeMs) || Number(b.CreateTimeMs) || 0) - (Number(a.TakeTimeMs) || Number(a.CreateTimeMs) || 0); }).slice(0, cnt);
      }
      return [{
        name: "SCSpiritPoolGetPayRecordResp",
        obj: { RoleId: withRole(s, body), PayRecordList: rows.map(blessingObj) }
      }];
    },
    CSSendBlessReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const cfgId = Number(body && body.CfgId) || 0;
      let created = null;
      if (sp.g && cfgId > 0) {
        created = createBlessing(s, sp, cfgId, body && body.RoleId);
        if (created) api.store.save();
      }
      return [{
        name: "SCSendBlessResp",
        obj: {
          RoleId: created ? created.RoleId : withRole(s, body),
          BlessingUniqueId: created ? created.UniqueId : 0
        }
      }];
    },
    CSBlessingTakeNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const uid = Number(body && body.BlessingUniqueId) || 0;
      const items = [];
      if (sp.st) {
        const b = findActive(sp.st, uid);
        if (b) {
          const got = takeOne(s, sp, b);
          got.forEach(function (it) { items.push(it); });
          api.store.save();
        }
      }
      const out = [{
        name: "SCBlessingTakeNewResp",
        obj: {
          RoleId: withRole(s, body),
          BlessingUniqueId: uid,
          Rewards: takeRewardsMap(items)
        }
      }];
      if (items.length) out.push(api.itemListPush(s));
      return out;
    },
    CSBlessingTakeBatchNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const chestType = Number(body && body.ChestType);
      const items = [];
      let count = 0;
      if (sp.st) {
        const targets = sp.st.blessings.filter(function (b) {
          if (chestType !== 0 && chestType !== 1) return true;
          const cfg = giftConfig(b.CfgId);
          return cfg ? Number(cfg.type) === chestType : false;
        });
        targets.forEach(function (b) {
          const got = takeOne(s, sp, b);
          got.forEach(function (it) { items.push(it); });
          count += 1;
        });
        if (count > 0) api.store.save();
      }
      const out = [{
        name: "SCBlessingTakeBatchNewResp",
        obj: { GiftCount: count, Rewards: takeRewardsMap(items) }
      }];
      if (items.length) out.push(api.itemListPush(s));
      return out;
    },
    CSBlessingToLotusReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const uid = Number(body && body.BlessingUniqueId) || 0;
      let delta = {};
      if (sp.st) {
        const b = findActive(sp.st, uid);
        if (b) {
          delta = convertBlessingToLotus(s, sp, b);
          api.store.save();
        }
      }
      return [{
        name: "SCBlessingToLotusResp",
        obj: {
          RoleId: withRole(s, body),
          BlessingUniqueId: uid,
          Lotus: sp.st ? C.countMapObj(sp.st.lotus) : {},
          DeltaLotus: C.countMapObj(delta)
        }
      }];
    },
    CSBlessingToLotusBatchReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const ids = Array.isArray(body && body.BlessingUniqueIds) ? body.BlessingUniqueIds.map(Number) : [];
      const chestType = Number(body && body.ChestType);
      const delta = {};
      const reqInfo = [];
      if (sp.st) {
        let targets = [];
        if (ids.length) {
          ids.forEach(function (uid) {
            const b = findActive(sp.st, uid);
            if (b) targets.push(b);
          });
        } else {
          targets = sp.st.blessings.filter(function (b) {
            if (chestType !== 0 && chestType !== 1) return true;
            const cfg = giftConfig(b.CfgId);
            return cfg ? Number(cfg.type) === chestType : false;
          });
        }
        targets.forEach(function (b) {
          const d = convertBlessingToLotus(s, sp, b);
          Object.keys(d).forEach(function (k) { C.addToCountMap(delta, Number(k), d[k]); });
          reqInfo.push(Number(b.UniqueId) || 0);
        });
        if (reqInfo.length) api.store.save();
      }
      return [{
        name: "SCBlessingToLotusBatchResp",
        obj: {
          Lotus: sp.st ? C.countMapObj(sp.st.lotus) : {},
          DeltaLotus: C.countMapObj(delta),
          ReqInfo: reqInfo
        }
      }];
    },
    CSGetLotusReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const itemId = Number(body && body.ItemId) || 0;
      const count = Math.max(0, Number(body && body.Count) || 0);
      const delta = {};
      const items = [];
      if (sp.st && itemId > 0 && count > 0) {
        const have = Number(sp.st.lotus[String(itemId)]) || 0;
        if (have >= count) {
          const left = have - count;
          if (left > 0) sp.st.lotus[String(itemId)] = left; else delete sp.st.lotus[String(itemId)];
          delta[String(itemId)] = -count;
          api.addItem(s, itemId, count);
          items.push({ ItemId: itemId, ItemNum: count });
          api.store.save();
        }
      }
      const out = [{
        name: "SCGetLotusResp",
        obj: {
          RoleId: withRole(s, body),
          Lotus: sp.st ? C.countMapObj(sp.st.lotus) : {},
          DeltaLotus: C.countMapObj(delta)
        }
      }];
      if (items.length) out.push(api.itemListPush(s));
      return out;
    },
    CSGetBlessRecordsReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const blessType = Number(body && body.BlessType);
      const cnt = Math.max(1, Number(body && body.Cnt) || 20);
      let rows = [];
      if (sp.st) {
        rows = sp.st.records.filter(function (b) {
          if (blessType !== 0 && blessType !== 1) return true;
          const cfg = giftConfig(b.CfgId);
          return cfg ? Number(cfg.type) === blessType : false;
        }).sort(function (a, b) { return (Number(b.TakeTimeMs) || 0) - (Number(a.TakeTimeMs) || 0); }).slice(0, cnt);
      }
      return [{
        name: "SCGetBlessRecordsResp",
        obj: { RoleId: withRole(s, body), BlessType: blessType || 0, BlessingStructList: rows.map(blessingObj) }
      }];
    }
  };

  const responseNames = {
    CSSpiritPoolInfoReq: "SCSpiritPoolInfoResp",
    CSSpiritPoolInfoNewReq: "SCSpiritPoolInfoNewResp",
    CSSpiritPoolGetExpReq: "SCSpiritPoolGetExpResp",
    CSSpiritPoolGetExpNewReq: "SCSpiritPoolGetExpNewResp",
    CSSpiritPoolAnonymousReq: "SCSpiritPoolAnonymousResp",
    CSSpiritPoolAnonymousNewReq: "SCSpiritPoolAnonymousNewResp",
    CSSpiritPoolGetBlessingReq: "SCSpiritPoolGetBlessingResp",
    CSSpiritPoolGetBlessingNewReq: "SCSpiritPoolGetBlessingNewResp",
    CSSpiritPoolGetPayRecordReq: "SCSpiritPoolGetPayRecordResp",
    CSSendBlessReq: "SCSendBlessResp",
    CSBlessingTakeNewReq: "SCBlessingTakeNewResp",
    CSBlessingTakeBatchNewReq: "SCBlessingTakeBatchNewResp",
    CSBlessingToLotusReq: "SCBlessingToLotusResp",
    CSBlessingToLotusBatchReq: "SCBlessingToLotusBatchResp",
    CSGetLotusReq: "SCGetLotusResp",
    CSGetBlessRecordsReq: "SCGetBlessRecordsResp"
  };

  return {
    handlers: handlers,
    responseNames: responseNames
  };
}

module.exports = createSpiritPool;
