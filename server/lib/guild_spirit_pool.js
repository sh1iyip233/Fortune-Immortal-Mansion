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
    if (!st.takeDaily || typeof st.takeDaily !== "object") st.takeDaily = { day: "", counts: {} };
    if (!st.takeDaily.counts || typeof st.takeDaily.counts !== "object") st.takeDaily.counts = {};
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

  // alliancegift_tballiancegiftdroplv 的 exp 列本身就是累计阈值（10000/150000/250000...），
  // 不能再次累加，否则高等级阈值会被成倍放大导致池等级严重错后。
  function levelForExp(rows, exp) {
    const list = (Array.isArray(rows) ? rows : []).slice().sort(function (a, b) {
      return (Number(a.lv) || 0) - (Number(b.lv) || 0);
    });
    if (!list.length) return 1;
    const total = Math.max(0, Number(exp) || 0);
    let lv = Number(list[0].lv) || 1;
    for (let i = 0; i < list.length; i++) {
      const threshold = Number(list[i].exp) || 0;
      if (total >= threshold) lv = Number(list[i].lv) || lv;
      else break;
    }
    return lv;
  }

  function poolLevel(exp) {
    return levelForExp(dropLevels(), exp);
  }

  function constVal(key, fallback) {
    const rows = C.raw("constant_tbconstant");
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (row && row[key] !== undefined && row[key] !== null) return row[key];
    return fallback;
  }

  function callerRoleId(s) {
    return Number(s && s.player && s.player.roleId) || 0;
  }

  function isGuildMember(g, roleId) {
    if (!g || !(Number(roleId) > 0)) return false;
    const members = Array.isArray(g.members) ? g.members : [];
    return members.some(function (m) { return Number(m && m.roleId) === Number(roleId); });
  }

  function dailyTakeLimit() {
    return Math.max(1, Number(constVal("guild_lingchi_daily_take_limit", 300)) || 300);
  }

  function todayDayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  function takeDailyState(sp) {
    const day = todayDayKey();
    if (!sp.st.takeDaily || typeof sp.st.takeDaily !== "object") sp.st.takeDaily = { day: day, counts: {} };
    if (sp.st.takeDaily.day !== day) sp.st.takeDaily = { day: day, counts: {} };
    if (!sp.st.takeDaily.counts || typeof sp.st.takeDaily.counts !== "object") sp.st.takeDaily.counts = {};
    return sp.st.takeDaily;
  }

  function blessNotifyFrames() {
    return [
      { name: "SCGuildSpiritPoolNotifyResp", obj: {} },
      { name: "SCGuildSpiritPoolNotifyNewResp", obj: {} }
    ];
  }

  function blessingCost(s, cfg) {
    const type = Number(cfg && cfg.type) || 0;
    const chest = chestRow(cfg && cfg.id) || (type === 0 ? chestRow(10001) : null);
    // 未在 guild_lingchi_chest 配置消耗的档位（如 2731-2735 等付费档）一律禁止白嫖发送。
    if (!chest) return null;
    const itemId = Number(chest.count_item_id) || 0;
    if (!(itemId > 0)) return null;
    return { ItemId: itemId, Count: 1 };
  }

  function consumeBlessCost(s, cost) {
    if (!cost || !(cost.ItemId > 0) || !(cost.Count > 0)) return false;
    if (typeof api.consumeItems === "function") return !!api.consumeItems(s, cost.ItemId, cost.Count);
    const have = Number(s.items && s.items[String(cost.ItemId)]) || 0;
    if (have < cost.Count) return false;
    const left = have - cost.Count;
    if (left > 0) s.items[String(cost.ItemId)] = left;
    else delete s.items[String(cost.ItemId)];
    return true;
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
    const callerId = callerRoleId(s);
    const senderId = Number(roleId) > 0 ? Number(roleId) : callerId;
    // 强制校验调用者身份，禁止冒用他人 RoleId 发送赐福。
    if (!(callerId > 0) || senderId !== callerId) return null;
    if (!sp || !sp.g || !isGuildMember(sp.g, callerId)) return null;
    const cfg = giftConfig(cfgId);
    if (!cfg) return null;
    const cost = blessingCost(s, cfg);
    if (!cost || !consumeBlessCost(s, cost)) return null;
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
      RoleId: callerId,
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

  function takeOne(s, sp, b, callerId) {
    if (!b) return null;
    const cid = Number(callerId) || callerRoleId(s);
    if (!(cid > 0)) return null;
    // 不能领取自己发送的赐福。
    if (Number(b.RoleId) === cid) return null;
    // 每日一键/单次领取上限（默认 300 次/日，可由常量覆盖）。
    const dayState = takeDailyState(sp);
    const used = Number(dayState.counts[String(cid)]) || 0;
    if (used >= dailyTakeLimit()) return null;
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
    dayState.counts[String(cid)] = used + 1;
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

  // 对外暴露纯函数便于回归测试等级阈值计算。
  createSpiritPool.levelForExp = levelForExp;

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
      const out = [{
        name: "SCSpiritPoolAnonymousResp",
        obj: { RoleId: withRole(s, body), Anonymous: sp.st ? sp.st.anonymous : false }
      }];
      if (sp.st) out.push({ name: "SCGuildSpiritPoolNotifyResp", obj: {} });
      return out;
    },
    CSSpiritPoolAnonymousNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const anonymous = !!(body && body.Anonymous);
      if (sp.st) {
        sp.st.anonymous = anonymous;
        api.store.save();
      }
      const out = [{
        name: "SCSpiritPoolAnonymousNewResp",
        obj: { RoleId: withRole(s, body), Anonymous: sp.st ? sp.st.anonymous : false }
      }];
      if (sp.st) out.push({ name: "SCGuildSpiritPoolNotifyNewResp", obj: {} });
      return out;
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
      const callerId = callerRoleId(s);
      const reqRoleId = Number(body && body.RoleId) || 0;
      const cfgId = Number(body && body.CfgId) || 0;
      let created = null;
      // RoleId 为可选的调用者确认字段；若客户端传入他人 RoleId 直接拒绝。
      if (sp.g && cfgId > 0 && callerId > 0 && (!reqRoleId || reqRoleId === callerId)) {
        created = createBlessing(s, sp, cfgId, callerId);
        if (created) api.store.save();
      }
      const out = [{
        name: "SCSendBlessResp",
        obj: {
          RoleId: created ? created.RoleId : callerId,
          BlessingUniqueId: created ? created.UniqueId : 0
        }
      }];
      if (created) out.push.apply(out, blessNotifyFrames());
      return out;
    },
    CSBlessingTakeNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const callerId = callerRoleId(s);
      const uid = Number(body && body.BlessingUniqueId) || 0;
      const items = [];
      let taken = false;
      if (sp.st && isGuildMember(sp.g, callerId)) {
        const b = findActive(sp.st, uid);
        if (b) {
          const got = takeOne(s, sp, b, callerId);
          if (got) {
            got.forEach(function (it) { items.push(it); });
            taken = true;
            api.store.save();
          }
        }
      }
      const out = [{
        name: "SCBlessingTakeNewResp",
        obj: {
          RoleId: callerId,
          BlessingUniqueId: uid,
          Rewards: takeRewardsMap(items)
        }
      }];
      if (taken) out.push.apply(out, blessNotifyFrames());
      if (items.length) out.push(api.itemListPush(s));
      return out;
    },
    CSBlessingTakeBatchNewReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const callerId = callerRoleId(s);
      const chestType = Number(body && body.ChestType);
      const items = [];
      let count = 0;
      if (sp.st && isGuildMember(sp.g, callerId) && (chestType === 0 || chestType === 1)) {
        const dayState = takeDailyState(sp);
        const remain = Math.max(0, dailyTakeLimit() - (Number(dayState.counts[String(callerId)]) || 0));
        const targets = remain > 0 ? sp.st.blessings.filter(function (b) {
          if (Number(b.RoleId) === callerId) return false;
          const cfg = giftConfig(b.CfgId);
          return cfg ? Number(cfg.type) === chestType : false;
        }).slice(0, remain) : [];
        targets.forEach(function (b) {
          const got = takeOne(s, sp, b, callerId);
          if (!got) return;
          got.forEach(function (it) { items.push(it); });
          count += 1;
        });
        if (count > 0) api.store.save();
      }
      const out = [{
        name: "SCBlessingTakeBatchNewResp",
        obj: { GiftCount: count, Rewards: takeRewardsMap(items) }
      }];
      if (count > 0) out.push.apply(out, blessNotifyFrames());
      if (items.length) out.push(api.itemListPush(s));
      return out;
    },
    CSBlessingToLotusReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const uid = Number(body && body.BlessingUniqueId) || 0;
      let delta = {};
      let changed = false;
      if (sp.st) {
        const b = findActive(sp.st, uid);
        if (b && isGuildMember(sp.g, callerRoleId(s))) {
          delta = convertBlessingToLotus(s, sp, b);
          changed = true;
          api.store.save();
        }
      }
      const out = [{
        name: "SCBlessingToLotusResp",
        obj: {
          RoleId: withRole(s, body),
          BlessingUniqueId: uid,
          Lotus: sp.st ? C.countMapObj(sp.st.lotus) : {},
          DeltaLotus: C.countMapObj(delta)
        }
      }];
      if (changed) out.push.apply(out, blessNotifyFrames());
      return out;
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
      const batchOut = [{
        name: "SCBlessingToLotusBatchResp",
        obj: {
          Lotus: sp.st ? C.countMapObj(sp.st.lotus) : {},
          DeltaLotus: C.countMapObj(delta),
          ReqInfo: reqInfo
        }
      }];
      if (reqInfo.length) batchOut.push.apply(batchOut, blessNotifyFrames());
      return batchOut;
    },
    CSGetLotusReq: function (ctx, body) {
      const s = api.store.get();
      const sp = spiritState(s);
      const itemId = Number(body && body.ItemId) || 0;
      const count = Math.max(0, Number(body && body.Count) || 0);
      const delta = {};
      const items = [];
      let changed = false;
      if (sp.st && itemId > 0 && count > 0) {
        const have = Number(sp.st.lotus[String(itemId)]) || 0;
        if (have >= count) {
          const left = have - count;
          if (left > 0) sp.st.lotus[String(itemId)] = left; else delete sp.st.lotus[String(itemId)];
          delta[String(itemId)] = -count;
          api.addItem(s, itemId, count);
          items.push({ ItemId: itemId, ItemNum: count });
          changed = true;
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
      if (changed) out.push.apply(out, blessNotifyFrames());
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
