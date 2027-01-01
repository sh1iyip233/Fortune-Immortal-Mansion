"use strict";
/*
 * Shared state helpers for the growth / progression handler modules.
 *
 * Every subsystem stores its data inside the existing per-role save object so
 * that persistence, multi-account isolation and reload behaviour keep working
 * without extra files.  Helpers are intentionally defensive: old saves may not
 * have the new fields yet.
 */

const progressTrack = require("./progress_track");

function createCommon(api) {
  const config = api.config;
  const store = api.store;

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : (fallback || 0);
  }

  function clamp(v, min, max) {
    const n = num(v, min);
    return Math.max(min, Math.min(max, n));
  }

  function now() { return Date.now(); }

  function table(name, fallback) {
    try {
      const rows = config.rawTable(name);
      return Array.isArray(rows) ? rows : (fallback || []);
    } catch (e) {
      return fallback || [];
    }
  }

  function itemCfg(itemId) {
    if (!itemId) return null;
    if (typeof api.itemConfigById === "function") {
      const row = api.itemConfigById(Number(itemId));
      if (row) return row;
    }
    return table("item_tbitems").find(function (r) { return Number(r.id) === Number(itemId); }) || null;
  }

  function itemFuncType(itemId) {
    const row = itemCfg(itemId);
    return row ? num(row.func_type) : 0;
  }

  function itemParam(itemId, index) {
    const row = itemCfg(itemId);
    const p = row && Array.isArray(row.func_params) ? row.func_params : [];
    return num(p[index || 0]);
  }

  // Speed-up item duration (ms) from constant_tbconstant.speedup_map_id_time.
  function speedupItemMs(itemId) {
    const rows = table("constant_tbconstant") || [];
    const row = Array.isArray(rows) ? rows[0] : rows;
    const map = row && (row.speedup_map_id_time || row.speedupMapIdTime);
    if (Array.isArray(map)) {
      for (let i = 0; i < map.length; i++) {
        if (Array.isArray(map[i]) && num(map[i][0]) === num(itemId)) return num(map[i][1]);
      }
    }
    return 0;
  }

  function pairs(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i + 1 < list.length; i += 2) {
      const id = num(list[i]);
      const n = num(list[i + 1]);
      if (id > 0 && n > 0) out.push({ ItemId: id, ItemNum: n });
    }
    return out;
  }

  function pairListToItems(list) {
    if (!Array.isArray(list)) return [];
    if (list.length && Array.isArray(list[0])) {
      return list.map(function (p) { return { ItemId: num(p[0]), ItemNum: num(p[1]) }; })
        .filter(function (x) { return x.ItemId > 0 && x.ItemNum > 0; });
    }
    return pairs(list);
  }

  function rewardItems(rewardId) {
    try {
      const rows = config.rewardItems(Number(rewardId));
      if (Array.isArray(rows) && rows.length) return rows.map(function (r) {
        return { ItemId: num(r.ItemId), ItemNum: num(r.ItemNum || r.ItemId) };
      });
    } catch (e) {}
    const rows = table("reward_tbnewreward").find(function (r) { return num(r.id) === num(rewardId); });
    return rows ? pairListToItems(rows.item_id) : [];
  }

  function hasItem(s, itemId, count) {
    return num(s.items && s.items[String(itemId)]) >= num(count);
  }

  function consumeItem(s, itemId, count) {
    const id = num(itemId);
    const n = num(count);
    if (!(id > 0) || !(n > 0)) return false;
    const have = num(s.items && s.items[String(id)]);
    if (have < n) return false;
    const left = have - n;
    if (left > 0) s.items[String(id)] = left; else delete s.items[String(id)];
    progressTrack.trackItemSpent(s, id, n);
    return true;
  }

  function consumeCostList(s, list) {
    if (!Array.isArray(list) || !list.length) return { ok: false, empty: true, items: [] };
    const need = {};
    for (let i = 0; i < list.length; i++) {
      const it = list[i] || {};
      const id = num(it.ItemId);
      const n = Math.floor(num(it.Count !== undefined ? it.Count : it.ItemNum));
      if (!(id > 0) || !(n > 0)) return { ok: false, items: [] };
      need[id] = (need[id] || 0) + n;
    }
    const keys = Object.keys(need);
    for (let i = 0; i < keys.length; i++) {
      if (!hasItem(s, Number(keys[i]), need[keys[i]])) return { ok: false, items: [] };
    }
    keys.forEach(function (k) { consumeItem(s, Number(k), need[k]); });
    return { ok: true, items: Object.keys(need).map(function (k) { return { ItemId: Number(k), ItemNum: need[k] }; }) };
  }

  function consumeItemMap(s, map) {
    if (!map || typeof map !== "object") return { ok: false, items: [] };
    const keys = Object.keys(map).filter(function (k) { return num(map[k]) > 0; });
    if (!keys.length) return { ok: false, items: [] };
    for (let i = 0; i < keys.length; i++) {
      if (!hasItem(s, Number(keys[i]), num(map[keys[i]]))) return { ok: false, items: [] };
    }
    keys.forEach(function (k) { consumeItem(s, Number(k), num(map[k])); });
    return { ok: true, items: keys.map(function (k) { return { ItemId: Number(k), ItemNum: num(map[k]) }; }) };
  }

  // Accepts [{ItemId, ItemNum}] (RewardItemStruct), [[id,count], ...] or flat
  // [id,count,...] and applies them through the server's addItem (auto-convert
  // items still turn into disciples/fairies/pets).
  function grantItems(s, items, out) {
    const list = Array.isArray(items) ? items : [];
    const granted = [];
    if (!list.length) return granted;
    const flat = Array.isArray(list[0]) ? null : (!(list[0] && typeof list[0] === "object") ? list : null);
    const norm = flat ? pairs(flat) : list.map(function (it) {
      if (Array.isArray(it)) return { ItemId: num(it[0]), ItemNum: num(it[1]) };
      return { ItemId: num(it.ItemId), ItemNum: num(it.ItemNum !== undefined ? it.ItemNum : it.Count) };
    });
    norm.forEach(function (it) {
      if (!(it.ItemId > 0) || !(it.ItemNum > 0)) return;
      if (typeof api.addItem === "function") api.addItem(s, it.ItemId, it.ItemNum);
      else s.items[String(it.ItemId)] = num(s.items[String(it.ItemId)]) + it.ItemNum;
      granted.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
      if (out) out.push({ ItemId: it.ItemId, ItemNum: it.ItemNum });
    });
    return granted;
  }

  function nextSeq(s, key) {
    if (!s.extras || typeof s.extras !== "object") s.extras = {};
    const k = "seq_" + key;
    s.extras[k] = num(s.extras[k]) + 1;
    return s.extras[k];
  }

  function bumpCounter(key, delta) {
    if (typeof api.bumpCounter === "function") api.bumpCounter(store.get(), key, delta || 1);
  }

  function dayKey(ts) {
    const d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  // ---- shared response/push helpers ----
  function pushItems(s, out) { out.push(api.itemListPush(s)); }
  function pushProps(s, out) { out.push({ name: "SCPropInfo", obj: { Props: api.rolePropsObj(s) } }); }
  function pushTasks(s, out) {
    const changed = api.evaluateTasks(s);
    const p = api.taskChangedPush(s, changed);
    if (p) out.push(p);
    return changed;
  }

  function roleSimple(s, roleId, extra) {
    const p = (s && s.player) || {};
    return Object.assign({
      RoleId: num(roleId || p.roleId),
      Name: p.name || "道友",
      Icon: "",
      CombatScore: Math.round(api.playerCombatScore ? api.playerCombatScore(s) : 0),
      ProfessionId: num(p.professionId),
      GuildId: s && s.guild ? num(s.guild.id) : 0,
      GuildName: s && s.guild ? (s.guild.name || "") : "",
      GuildPos: 0,
      Realm: num(p.realm, 1),
      SkinList: [],
      Sex: num(p.sex),
      JuLingZhenLevel: api.buildingLevel ? api.buildingLevel(s, 1001) : 1,
      ServerId: num(p.serverId, 1),
      GuildSimpleName: s && s.guild ? (s.guild.simpleName || s.guild.name || "") : "",
      OrgServerId: num(p.serverId, 1)
    }, extra || {});
  }

  // ---- state containers ----
  function roleGrowth(s) {
    const p = s.player;
    if (!Number.isFinite(Number(p.exp))) p.exp = 0;
    if (!Number.isFinite(Number(p.realmExp))) p.realmExp = 0;
    if (!Number.isFinite(Number(p.realmCdEnd))) p.realmCdEnd = 0;
    if (!Number.isFinite(Number(p.pillBonus))) p.pillBonus = 0;
    if (!Number.isFinite(Number(p.realmStage))) p.realmStage = 1;
    return p;
  }

  function apprenticeExt(s, a) {
    if (!a) return null;
    if (!Number.isFinite(Number(a.exp))) a.exp = 0;
    if (!Number.isFinite(Number(a.pillBonusRate))) a.pillBonusRate = 0;
    if (!Number.isFinite(Number(a.tuPoEatCnt))) a.tuPoEatCnt = 0;
    if (!Number.isFinite(Number(a.nextTryRealmUpTime)) || Number(a.nextTryRealmUpTime) < 0) a.nextTryRealmUpTime = 0;
    if (!Number.isFinite(Number(a.lvRewardTaken))) a.lvRewardTaken = 0;
    if (!Number.isFinite(Number(a.realmFailCnt))) a.realmFailCnt = 0;
    return a;
  }

  function playerPath(s) {
    if (!s.playerPath || typeof s.playerPath !== "object") s.playerPath = {};
    const pp = s.playerPath;
    if (!Array.isArray(pp.paths)) pp.paths = [];
    if (!(num(pp.curPathId) > 0)) pp.curPathId = 1;
    if (!(num(pp.level) > 0)) pp.level = 1;
    if (!Number.isFinite(Number(pp.exp))) pp.exp = 0;
    if (!Number.isFinite(Number(pp.firstRechooseExpireTimeSec))) pp.firstRechooseExpireTimeSec = 0;
    pp.isFirstRechooseUsed = !!pp.isFirstRechooseUsed;
    if (!Number.isFinite(Number(pp.totalRechooseCount))) pp.totalRechooseCount = 0;
    if (!Number.isFinite(Number(pp.sendPillCount))) pp.sendPillCount = 0;
    if (!Number.isFinite(Number(pp.changePathCdEndTimeSec))) pp.changePathCdEndTimeSec = 0;
    if (!pp.skillCdMap || typeof pp.skillCdMap !== "object") pp.skillCdMap = {};
    if (pp.curTalentPoint === undefined) pp.curTalentPoint = 5;
    if (pp.maxTalentPoint === undefined) pp.maxTalentPoint = 5;
    if (!Number.isFinite(Number(pp.curTalentPoint))) pp.curTalentPoint = 5;
    if (!Number.isFinite(Number(pp.maxTalentPoint))) pp.maxTalentPoint = 5;
    if (!pp.formulationUsedTimes || typeof pp.formulationUsedTimes !== "object") pp.formulationUsedTimes = {};
    if (!Number.isFinite(Number(pp.receivePillCount))) pp.receivePillCount = 0;
    if (!Number.isFinite(Number(pp.maxLevel))) pp.maxLevel = 30;
    if (!pp.talentTrees || typeof pp.talentTrees !== "object") pp.talentTrees = {};
    if (!Number.isFinite(Number(pp.talentResetCdEndTimeSec))) pp.talentResetCdEndTimeSec = 0;
    return pp;
  }

  function pathTree(s, pathId) {
    const pp = playerPath(s);
    const id = String(num(pathId) || pp.curPathId);
    if (!pp.talentTrees[id] || typeof pp.talentTrees[id] !== "object") {
      pp.talentTrees[id] = { nodes: {}, points: 0 };
    }
    if (!pp.talentTrees[id].nodes || typeof pp.talentTrees[id].nodes !== "object") {
      pp.talentTrees[id].nodes = {};
    }
    return pp.talentTrees[id];
  }

  function sutraState(s) {
    if (!s.sutra || typeof s.sutra !== "object") s.sutra = {};
    const st = s.sutra;
    if (!Array.isArray(st.list)) st.list = [{ id: 821001, starLvl: 1 }];
    if (!Array.isArray(st.books)) st.books = [{ bookId: 201, lvl: 1 }];
    if (!Array.isArray(st.wears)) st.wears = [];
    if (!Array.isArray(st.lotterys)) st.lotterys = [];
    if (!st.lotteryInfo || typeof st.lotteryInfo !== "object") {
      st.lotteryInfo = { level: 1, levelCount: 0, totalCount: 0 };
    }
    if (!Array.isArray(st.slots)) st.slots = [1];
    if (!st.claimedDebris || typeof st.claimedDebris !== "object") st.claimedDebris = {};
    return st;
  }

  function vinculoState(s) {
    if (!s.vinculo || typeof s.vinculo !== "object") s.vinculo = {};
    if (!s.vinculo.map || typeof s.vinculo.map !== "object") s.vinculo.map = {};
    return s.vinculo;
  }

  function alchimiaState(s) {
    if (!s.alchimia || typeof s.alchimia !== "object") s.alchimia = {};
    const a = s.alchimia;
    if (!(num(a.level) > 0)) a.level = 1;
    if (!Number.isFinite(Number(a.exp))) a.exp = 0;
    if (!a.lines || typeof a.lines !== "object") a.lines = {};
    if (!a.unlocked || typeof a.unlocked !== "object") a.unlocked = {};
    if (!a.cdEnd || typeof a.cdEnd !== "object") a.cdEnd = {};
    if (!Number.isFinite(Number(a.attrAddAlchTimes))) a.attrAddAlchTimes = 0;
    if (!Number.isFinite(Number(a.attrPercentageAlchTimes))) a.attrPercentageAlchTimes = 0;
    a.isAutoAlchRecoverPill = !!a.isAutoAlchRecoverPill;
    return a;
  }

  function dujieState(s) {
    if (!s.dujie || typeof s.dujie !== "object") s.dujie = {};
    const d = s.dujie;
    if (!Number.isFinite(Number(d.rewardCntUsed))) d.rewardCntUsed = 0;
    if (!Number.isFinite(Number(d.duJieStatus))) d.duJieStatus = 0;
    if (!Array.isArray(d.helpers)) d.helpers = [];
    if (!d.helped || typeof d.helped !== "object") d.helped = {};
    if (!d.active || typeof d.active !== "object") d.active = null;
    if (!Number.isFinite(Number(d.startTime))) d.startTime = 0;
    if (!Array.isArray(d.history)) d.history = [];
    let migrated = false;
    if (d.active) {
      const status = num(d.duJieStatus);
      if (!d.active.finished && status <= 1) {
        d.duJieStatus = 2;
        migrated = true;
      } else if (d.active.finished && status <= 2) {
        const claimed = d.claimedRewardIds && typeof d.claimedRewardIds === "object" ? d.claimedRewardIds : {};
        d.duJieStatus = claimed[String(num(d.active.duJieId))] ? 4 : 3;
        migrated = true;
      }
    }
    if (migrated && store && typeof store.save === "function") {
      try { store.save(); } catch (e) {}
    }
    return d;
  }

  function formationsState(s) {
    if (!s.formations || typeof s.formations !== "object") s.formations = {};
    const f = s.formations;
    if (!f.byType || typeof f.byType !== "object") f.byType = {};
    if (!Number.isFinite(Number(f.defenceOrder))) f.defenceOrder = [];
    if (!Array.isArray(f.defenceOrder) || !f.defenceOrder.length) f.defenceOrder = [1, 2, 3, 4, 5];
    if (!f.inDefence || typeof f.inDefence !== "object") f.inDefence = {};
    if (!f.forbidOffline || typeof f.forbidOffline !== "object") f.forbidOffline = {};
    f.disableAutoJoinNormalRallyNpc = !!f.disableAutoJoinNormalRallyNpc;
    f.disableAutoJoinSpecialRallyNpc = !!f.disableAutoJoinSpecialRallyNpc;
    f.allowAutoRallyWhenHospitalLow = !!f.allowAutoRallyWhenHospitalLow;
    f.disableAutoJoinFrostSuanniRallyNpc = !!f.disableAutoJoinFrostSuanniRallyNpc;
    return f;
  }

  function fightQueueState(s) {
    if (!s.fightQueue || typeof s.fightQueue !== "object") {
      s.fightQueue = { energy: 100, last: now() };
    }
    const fq = s.fightQueue;
    if (!Number.isFinite(Number(fq.energy))) fq.energy = 100;
    if (!Number.isFinite(Number(fq.last))) fq.last = now();
    if (!fq.queues || typeof fq.queues !== "object") fq.queues = {};
    if (!fq.editor || typeof fq.editor !== "object") fq.editor = { fairies: [], sutraIds: [], soldiers: {} };
    if (!Array.isArray(fq.editor.fairies)) fq.editor.fairies = [];
    if (!Array.isArray(fq.editor.sutraIds)) fq.editor.sutraIds = [];
    if (!fq.editor.soldiers || typeof fq.editor.soldiers !== "object") fq.editor.soldiers = {};
    if (!Number.isFinite(Number(fq.nextQueueId))) fq.nextQueueId = 1;
    return fq;
  }

  function fabaoState(s) {
    if (!s.fabao || typeof s.fabao !== "object") s.fabao = {};
    const f = s.fabao;
    if (!(num(f.cfgId) > 0) || num(f.cfgId) <= 1) f.cfgId = 100001;
    // 客户端通过 FaBaoSt.Schedule < e.schedule 判断是否可继续祭炼；初值 0 才能
    // 让 100001（stage1 schedule=2）显示祭炼按钮，而不是直接进入突破态。
    if (f.schedule === undefined || f.schedule === null || f.schedule === "" || !Number.isFinite(Number(f.schedule))) f.schedule = 0;
    else f.schedule = Number(f.schedule);
    if (!Number.isFinite(Number(f.skinInUse))) f.skinInUse = 0;
    if (!Number.isFinite(Number(f.refineCntLeft))) f.refineCntLeft = 0;
    if (!Array.isArray(f.diamonds)) f.diamonds = [];
    if (!f.skins || typeof f.skins !== "object") f.skins = {};
    if (!f.selectedDiamonds || !Array.isArray(f.selectedDiamonds)) f.selectedDiamonds = [];
    return f;
  }

  function zhibaoState(s) {
    if (!Array.isArray(s.zhibaos)) s.zhibaos = [];
    if (!s.zhibaoLottery || typeof s.zhibaoLottery !== "object") {
      s.zhibaoLottery = { cfgId: 0, startTime: 0, freeCnt: 0 };
    }
    if (s.showZhiBao === undefined) s.showZhiBao = false;
    return s.zhibaos;
  }

  function petExtra(s) {
    if (!s.petExtra || typeof s.petExtra !== "object") s.petExtra = {};
    const pe = s.petExtra;
    if (!Array.isArray(pe.patrols)) pe.patrols = [];
    if (!pe.patrolDay) pe.patrolDay = dayKey();
    if (!Number.isFinite(Number(pe.dispatched))) pe.dispatched = 0;
    if (!Array.isArray(pe.patrolTasks)) pe.patrolTasks = [];
    if (!Array.isArray(pe.guildTreasures)) pe.guildTreasures = [];
    if (!pe.treasureClaims || typeof pe.treasureClaims !== "object") pe.treasureClaims = {};
    if (!Number.isFinite(Number(pe.dailyClaimCount))) pe.dailyClaimCount = 0;
    if (pe.claimDay !== dayKey()) { pe.claimDay = dayKey(); pe.dailyClaimCount = 0; }
    return pe;
  }

  function discipleSocialState(s) {
    if (!s.discipleSocial || typeof s.discipleSocial !== "object") s.discipleSocial = {};
    const ds = s.discipleSocial;
    if (!Array.isArray(ds.letters)) ds.letters = [];
    if (!Array.isArray(ds.helps)) ds.helps = [];
    if (!Array.isArray(ds.friends)) ds.friends = [];
    if (!Array.isArray(ds.collectionClaimed)) ds.collectionClaimed = [];
    if (!Array.isArray(ds.collectionAttrs)) ds.collectionAttrs = [];
    if (!Number.isFinite(Number(ds.nextLetterId))) ds.nextLetterId = 1;
    if (!Number.isFinite(Number(ds.nextHelpId))) ds.nextHelpId = 1;
    if (!ds.loyalty || typeof ds.loyalty !== "object") {
      ds.loyalty = { loyaltyMilli: 80000, settleTime: now(), strikeEndTime: 0 };
    }
    if (!Number.isFinite(Number(ds.loyalty.loyaltyMilli))) ds.loyalty.loyaltyMilli = 80000;
    if (!Number.isFinite(Number(ds.loyalty.settleTime))) ds.loyalty.settleTime = now();
    return ds;
  }

  return {
    api: api,
    config: config,
    store: store,
    num: num,
    clamp: clamp,
    now: now,
    table: table,
    itemCfg: itemCfg,
    itemFuncType: itemFuncType,
    itemParam: itemParam,
    speedupItemMs: speedupItemMs,
    pairs: pairs,
    pairListToItems: pairListToItems,
    rewardItems: rewardItems,
    hasItem: hasItem,
    consumeItem: consumeItem,
    consumeCostList: consumeCostList,
    consumeItemMap: consumeItemMap,
    grantItems: grantItems,
    nextSeq: nextSeq,
    bumpCounter: bumpCounter,
    dayKey: dayKey,
    pushItems: pushItems,
    pushProps: pushProps,
    pushTasks: pushTasks,
    roleSimple: roleSimple,
    roleGrowth: roleGrowth,
    apprenticeExt: apprenticeExt,
    playerPath: playerPath,
    pathTree: pathTree,
    sutraState: sutraState,
    vinculoState: vinculoState,
    alchimiaState: alchimiaState,
    dujieState: dujieState,
    formationsState: formationsState,
    fightQueueState: fightQueueState,
    fabaoState: fabaoState,
    zhibaoState: zhibaoState,
    petExtra: petExtra,
    discipleSocialState: discipleSocialState
  };
}

module.exports = createCommon;
